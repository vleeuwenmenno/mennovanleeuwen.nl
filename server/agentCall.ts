import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'
import { callCanGoOn, callGoOn, callHeard, callHush, callJoin, callSay, callState, getThread, type CallEar, type TurnEvent } from './agents.ts'
import { bindConnection, currentUser, requireAdmin, type User } from './auth.ts'
import { finished, hasWords, heardPart, phrase, Speakable, sureTongue, tongue } from './callSpeech.ts'
import { database } from './db.ts'
import { HttpError, json, readJson, sameOrigin, SECURITY } from './http.ts'
import { isShuttingDown, onShutdown } from './shutdown.ts'
import { openCall, RATE_IN, RATE_OUT, speak, speechConfigured, speechHealth, transcribe, type Heard } from './speech.ts'
import { readState } from './state.ts'
import { acceptWebSocket, refuse, type WsConnection } from './ws.ts'
import { CALL_LANGUAGES, CALL_SAMPLE, callPrefsOf, CALLS_KEY, UNFINISHED_PAUSE, type CallLanguage, type CallPrefs } from '../src/data/callPrefs.ts'
import type { CallNumbers, CallTiming } from '../src/data/callStats.ts'

// Voice calls in Agents (README "Voice calls"): for admins, where the server has the speech service
// (SPEECH_SOCKET). One WebSocket per call, between the page and here:
//
//   the page   listens (its own voice detection says when somebody speaks, and it goes silent by
//              itself when the user talks over the voice), sends what is said as sound, plays what it
//              gets and measures what the user goes through;
//   here       the sound is written down, the end of a turn decided, the words sent into the thread
//              as an ordinary message (callSay in server/agents.ts), and the answer read aloud,
//              sentence by sentence, while the model writes it.
//
// The page never talks to the speech service. Nothing said or spoken is written to disk or logged
// here: the words are in the thread like typed ones, and the call leaves numbers (src/data/callStats.ts).
//
// From the page (JSON, and binary messages with 16 kHz PCM while somebody speaks):
//   speech { at }       somebody speaks; `at`: { line, part, since } where the voice was when it stopped for it, or null
//   quiet { since, n }  silence for a moment, `since` ms after the last voiced sound; `n` counts them
//   heard { line } · played {}      a sentence was played whole · everything was
//   sound { line, total, buffer }   the first sound of a sentence that asked for it (`measure`)
//   stat { cut, stop, alarm, stall } · ping { n, rtt } · stay {} · bye { at }
// To the page (JSON, and binary messages: the sentence's number as an int32, then 24 kHz PCM):
//   state { state: 'loading' | 'ready' } · turn {} · you { text, n } · thinking {} · nothing { n }
//   hush {}             it knows that somebody speaks: what it sent before this is of no use any more
//   line { id, text, own, measure } · line-end { id } · idle {} · stop {}
//   waiting { on } · warn { seconds } · error { text } · pong { n } · over { why, text }

export const CALL_PATH = '/api/agents/call'

const MAX_MESSAGE = 64 * 1024
/** Without a word from the page for this long, the line is dead (it pings every 2 s). */
const DEAD_MS = 12_000
/** The voice is sent at most this far ahead of what is being heard: enough for a stall, and little to wait for when it is cut off. */
const AHEAD_MS = 2500
/** What is said right as an answer starts still belongs to the message before it. */
const SOON_MS = 1200
/** What is said in one go, and what of the message before is written down again with its continuation. */
const MAX_SPEECH_S = 60
const REHEAR_S = 20
/** Tools that take longer than this get a "one moment", once per thing said. */
const FILLER_MS = 2200
const silenceMs = () => Math.max(2, Number(process.env.CALL_SILENCE_S) || 180) * 1000
const WARN_MS = () => Math.min(30_000, silenceMs() / 2)

/** Where the voice was when the user talked over it: the sentence, how far into it, and how long the answer had been heard. */
type At = { line: number; part: number; since: number } | null
type Line = { id: number; text: string; language: CallLanguage; /** The reply it is in, once that is saved */ message: number | null; /** The call's own words ("One moment"), not the model's */ own: boolean; /** Played whole */ done: boolean; part: number; /** Its end was not written yet when the turn was stopped */ half: boolean }
type Speech = { chunks: Buffer[]; bytes: number; /** Counts the silences in it: a newer one makes an older's plans void */ turn: number; quiet: boolean; /** It carries on the message before, whose answer had not begun */ goesOn: boolean; /** The turn that was at work was stopped for it: when nothing was said, that goes on */ stopped: boolean; /** The model was writing when it began */ writing: boolean; /** Its words so far, when its sound is too long to hear again */ before: string; /** The page's number for the silence that ended it */ n: number }
type Marks = { since: number; heardAt: number; dueAt: number; sentAt: number; transcribed: number; firstAsk: number; ask: number; token: number; sentence: number; audio: number; line: number | null; filler: number | null; fillerTotal?: number }

const byAccount = new Map<number, Call>()

class Call {
  readonly id = randomUUID()
  private ws: WsConnection
  private user: User
  private thread: string
  private zone: string | null
  private live: { check: (fresh?: boolean) => boolean; stop: () => void } | null = null
  private leave: (() => void) | null = null
  private lease: { end: () => void } | null = null
  private opening = new AbortController()
  private over = false
  private ready = false
  private timers = new Set<ReturnType<typeof setTimeout>>()

  private speech: Speech | null = null
  /** The last thing said: its message once it is saved, its words and sound. */
  private said: { id: number | null; text: string; chunks: Buffer[]; bytes: number } | null = null
  /** An answer to it is still to come, or being heard. */
  private awaiting = false
  private hushing: Promise<void> = Promise.resolve()
  private language: CallLanguage = 'en'

  /** The sentences of the answer, in order, and those still to be read aloud. */
  private lines: Line[] = []
  private queue: Line[] = []
  private speakable = new Speakable()
  private fed = 0
  private lineId = 0
  /** Counts what cut the voice off: a sentence under way from before is let go. */
  private take = 0
  private pumping = false
  private voice: AbortController | null = null
  private playEnd = 0
  private working = false
  private cards = new Set<string>()
  private filler: ReturnType<typeof setTimeout> | null = null
  private fillerSaid = false

  private rtt = 0
  private rtts: number[] = []
  private lastWord = Date.now()
  private lastActive = Date.now()
  private warned = false
  private started = Date.now()
  private marks: Marks | null = null
  private numbers: CallNumbers = { answers: [], cuts: [], stops: [], falseAlarms: 0, nothing: 0, rtt: [], stalls: [] }

  constructor(ws: WsConnection, user: User, thread: string, zone: string | null) {
    this.ws = ws
    this.user = user
    this.thread = thread
    this.zone = zone
    ws.onMessage = (text) => this.guard(() => this.hear(JSON.parse(text) as Record<string, unknown>))
    ws.onBinary = (data) => this.guard(() => this.sound(data))
    ws.onClose = () => this.end('gone')
  }

  /** What goes wrong in one message ends the call, not the server; never with what was said in the log. */
  private guard(work: () => void) {
    this.lastWord = Date.now()
    try {
      work()
    } catch (e) {
      console.error('agents: a call failed:', (e as Error).name)
      this.end('failed', 'Something went wrong')
    }
  }

  private get prefs(): CallPrefs {
    return callPrefsOf(readState(this.user)[CALLS_KEY]?.value)
  }

  private send(m: Record<string, unknown> & { type: string }) {
    if (!this.over) this.ws.send(JSON.stringify(m))
  }

  private later(ms: number, work: () => void) {
    const t = setTimeout(() => (this.timers.delete(t), !this.over && work()), ms)
    this.timers.add(t)
    return t
  }

  async start(live: Call['live']) {
    this.live = live
    const watch = setInterval(() => this.watch(), 1000)
    this.timers.add(watch)
    try {
      this.leave = callJoin(this.user, this.thread, this.ear)
    } catch (e) {
      return this.end('failed', e instanceof HttpError ? e.message : 'Something went wrong')
    }
    if (!this.leave) return this.end('busy', 'This chat is in a call already, in another window')
    this.send({ type: 'state', state: 'loading', id: this.id })
    try {
      this.lease = await openCall(this.prefs.voice, this.opening.signal, () => this.end('lost', 'The speech service stopped'))
    } catch (e) {
      const busy = e instanceof HttpError && e.status === 409
      return this.end(busy ? 'busy' : 'failed', e instanceof HttpError ? (busy ? 'Another call is going on. Try again when it is over.' : e.message) : 'The speech service failed')
    }
    if (this.over) return this.lease.end()
    this.language = this.chatLanguage()
    this.ready = true
    this.lastActive = Date.now()
    this.working = callState(this.thread).running
    this.send({ type: 'state', state: 'ready' })
  }

  /** The language of the chat's latest messages. */
  private chatLanguage(): CallLanguage {
    const rows = database().prepare("SELECT content FROM agent_messages WHERE thread_id = ? AND role IN ('user', 'assistant') AND content != '' ORDER BY id DESC LIMIT 6").all(this.thread) as { content: string }[]
    return tongue(rows.map((r) => r.content.slice(0, 1500)).join(' '), this.language)
  }

  // --- from the page ------------------------------------------------------------------------------------

  private hear(m: Record<string, unknown>) {
    const num = (v: unknown, most = 600_000) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(most, v)) : 0)
    const keep = (list: number[], v: unknown) => void (typeof v === 'number' && list.length < 500 && list.push(Math.round(num(v))))
    if (m.type === 'ping') {
      this.send({ type: 'pong', n: num(m.n, 1e9) })
      if (typeof m.rtt === 'number') {
        keep(this.numbers.rtt, m.rtt)
        // The middle one of the latest: one that got stuck says nothing about the next.
        this.rtts = [...this.rtts.slice(-4), num(m.rtt, 5000)]
        this.rtt = [...this.rtts].sort((a, b) => a - b)[this.rtts.length >> 1]
      }
      return
    }
    if (m.type === 'bye') return this.interrupted(atOf(m.at)), this.end('bye')
    if (!this.ready) return
    if (m.type === 'speech') this.begin(atOf(m.at))
    else if (m.type === 'quiet') void this.quiet(num(m.since, 5000), num(m.n, 1e9))
    else if (m.type === 'heard') {
      const l = this.lines.find((x) => x.id === m.line)
      if (l) l.done = true
    } else if (m.type === 'played') this.played()
    else if (m.type === 'sound') this.measured(Number(m.line), num(m.total), num(m.buffer))
    else if (m.type === 'stay') this.active(true)
    else if (m.type === 'stat') {
      keep(this.numbers.cuts, m.cut)
      keep(this.numbers.stops, m.stop)
      keep(this.numbers.stalls, m.stall)
      if (m.alarm) this.numbers.falseAlarms++
    }
  }

  private sound(data: Buffer) {
    const s = this.speech
    if (!s || !this.ready) return
    s.chunks.push(data)
    s.bytes += data.length
    // Nobody talks this long without a breath: a fan, a television. What there is goes.
    if (s.bytes > MAX_SPEECH_S * RATE_IN * 2 && !s.quiet) void this.quiet(this.prefs.pause * 1000)
  }

  /** Somebody speaks (or goes on, within the silence that would have ended it). */
  private begin(at: At) {
    if (!this.live?.check()) return
    this.send({ type: 'hush' })
    this.active(true)
    if (this.speech) {
      this.speech.turn++
      this.speech.quiet = false
      return
    }
    this.interrupted(at)
    const state = callState(this.thread)
    const said = this.said
    const begun = this.lines.some((l) => !l.own && (l.done || l.part > 0))
    // Nothing of an answer yet, or only just: what is said now belongs to the message before.
    const goesOn = !!said && this.awaiting && !state.tools && !state.waits && (!begun || (!!at && at.since < SOON_MS)) && (said.id === null ? state.running : callCanGoOn(this.thread, said.id))
    const again = goesOn && said.bytes <= REHEAR_S * RATE_IN * 2
    this.speech = { chunks: again ? [...said.chunks] : [], bytes: again ? said.bytes : 0, turn: 0, quiet: false, goesOn, stopped: false, writing: state.running && !state.tools && !state.waits, before: goesOn && !again ? said.text : '', n: 0 }
    // The model is writing: stopped now, not when the user has finished. What was heard of it stays.
    const keep = !goesOn && this.lines.some((l) => l.message === null && !l.own && (l.done || l.part > 0))
    const s = this.speech
    this.hushing = callHush(this.thread, { keep, forget: goesOn }).then((was) => void (s.stopped = was), () => {})
  }

  /** The voice stops here, and how far it got is known. */
  private interrupted(at: At) {
    if (at) {
      for (const l of this.lines) {
        if (l.id < at.line) l.done = true
        else if (l.id === at.line && !l.done) l.part = at.part
      }
    }
    this.hushVoice()
  }

  private hushVoice() {
    this.take++
    this.queue = []
    this.voice?.abort()
    this.voice = null
    this.playEnd = 0
    this.clearFiller()
  }

  /** A moment of silence: what was said is written down already, while it is decided whether it is over. */
  private async quiet(since: number, n = 0) {
    const s = this.speech
    if (!s || s.quiet) return
    s.quiet = true
    s.n = n
    const turn = ++s.turn
    const heardAt = performance.now()
    const stale = () => this.speech !== s || s.turn !== turn
    let heard: Heard
    try {
      heard = await transcribe(Buffer.concat(s.chunks))
    } catch (e) {
      if (stale()) return
      this.speech = null
      this.trouble(e instanceof HttpError ? e.message : 'The speech service failed')
      return this.goOnAfterNothing(s)
    }
    const transcribed = performance.now() - heardAt
    // The silence so far: until the page said so, and until that got here.
    const already = since + Math.min(200, this.rtt / 2)
    const pause = this.prefs.pause * 1000
    let dueAt = heardAt + Math.max(0, pause - already)
    const until = async (t: number) => {
      const wait = t - performance.now()
      if (wait > 0) await new Promise((r) => setTimeout(r, wait))
    }
    await until(dueAt)
    if (stale()) return
    if (hasWords(heard.text) && !finished(heard.text)) {
      dueAt = heardAt + Math.max(0, Math.max(pause, UNFINISHED_PAUSE * 1000) - already)
      await until(dueAt)
      if (stale()) return
    }
    await this.done(s, heard, { since, heardAt, dueAt, sentAt: performance.now(), transcribed, firstAsk: 0, ask: 0, token: 0, sentence: 0, audio: 0, line: null, filler: null })
  }

  /** The user has finished: their words go into the thread. */
  private async done(s: Speech, heard: Heard, marks: Marks) {
    this.speech = null
    if (!hasWords(heard.text)) {
      this.numbers.nothing++
      return this.goOnAfterNothing(s)
    }
    const text = [s.before, heard.text.replace(/^\/+/, '').trim()].filter(Boolean).join(' ')
    this.language = heard.language === 'ja' ? 'ja' : tongue(text, this.language)
    this.send({ type: 'you', text, n: s.n })
    if (!(await this.settled(s))) return
    this.marks = marks
    this.deliver(text, s)
  }

  /** The turn that was talked over has ended. False when the user speaks again by now: then this is the start of that. */
  private async settled(s: Speech): Promise<boolean> {
    await this.hushing
    if (this.over && !this.leaving) return false
    const now = this.speech
    if (!now) return true
    now.chunks = [...s.chunks, ...now.chunks]
    now.bytes += s.bytes
    now.goesOn ||= s.goesOn
    now.stopped ||= s.stopped
    now.before ||= s.before
    return false
  }

  private deliver(text: string, s: Speech) {
    if (this.live && !this.live.check(true)) return
    // Kept with the replies before the model is asked again: what of them was heard.
    this.keepHeard()
    const goesOn = s.goesOn && this.said?.id ? this.said.id : undefined
    this.lines = []
    this.fillerSaid = false
    this.said = { id: null, text, chunks: s.chunks, bytes: s.bytes }
    this.awaiting = true
    this.send({ type: 'thinking' })
    try {
      const how = callSay(this.user, this.thread, { text, zone: this.zone, goesOn })
      if (goesOn) this.said.id = goesOn
      if (how === 'waits' && callState(this.thread).waits) this.own(this.cardPhrase())
      else if (how === 'waits') this.fillLater()
    } catch (e) {
      this.awaiting = false
      this.trouble(e instanceof HttpError ? e.message : 'Something went wrong')
    }
  }

  /** It was only a sound: the answer it cut off goes on, from the sentence it was in. */
  private async goOnAfterNothing(s: Speech) {
    this.send({ type: 'nothing', n: s.n })
    if (!(await this.settled(s))) return
    if (s.goesOn && this.said) return this.deliver(this.said.text, { ...s, chunks: this.said.chunks, bytes: this.said.bytes })
    if (s.stopped) {
      // The model was at work: it goes on too, and writes the sentence it was in again.
      this.lines = this.lines.filter((l) => !l.half)
      try {
        this.before = callGoOn(this.user, this.thread, this.zone) ?? ''
      } catch (e) {
        this.trouble(e instanceof HttpError ? e.message : 'Something went wrong')
      }
    }
    this.queue = this.lines.filter((l) => !l.done)
    for (const l of this.queue) l.part = 0
    if (this.queue.length) void this.pump()
    else this.rest()
  }

  // --- from the thread ------------------------------------------------------------------------------------

  private ear: CallEar = {
    event: (e) => this.follow(e),
    chain: (at) => {
      if (at === 'start') {
        this.working = true
        this.fresh()
        this.send({ type: 'turn' })
      } else {
        this.working = false
        this.clearFiller()
        this.cards.clear()
        this.send({ type: 'waiting', on: false })
        this.rest()
      }
    },
    round: (at) => {
      const k = this.marks
      if (at === 'ask' && k && !k.sentence) {
        k.ask = performance.now()
        k.firstAsk ||= k.ask
        k.token = 0
      }
      if (at === 'tools') this.fillLater()
      if (at === 'tooled') this.clearFiller()
    },
    note: () => ({ ...(this.prefs.chatLanguage ? { language: this.chatLanguage() } : { spoke: this.said && sureTongue(this.said.text) }), waiting: this.cards.size > 0 }),
    gone: () => this.end('deleted', 'This chat was deleted'),
  }

  private follow(e: TurnEvent) {
    if (this.over) return
    if (e.type === 'delta') {
      if (this.marks && !this.marks.token && (e.content || e.thinking || e.writing)) this.marks.token = performance.now()
      if (e.content) {
        this.fed += e.content.length
        for (const s of this.speakable.feed(e.content)) this.say(s)
      }
    } else if (e.type === 'message' && e.message.role === 'assistant') {
      // A provider that sends its answer whole streams nothing.
      if (!this.fed && e.message.content) for (const s of this.speakable.feed(e.message.content)) this.say(s)
      // (Stopped for what is being said now: what is left is half a sentence.)
      for (const s of this.speakable.end()) this.say(s, false, !!this.speech?.writing)
      this.fed = 0
      for (const l of this.lines) if (l.message === null && !l.own) l.message = e.message.id
    } else if (e.type === 'message' && e.message.role === 'user') {
      this.fresh()
      if (e.message.voice?.spoken) {
        if (this.said && e.message.content === this.said.text) this.said.id = e.message.id
      } else {
        // Typed during the call: the answer to it is read aloud, not the rest of the one before.
        this.active(true)
        if (this.queue.length || this.voice || this.playEnd > Date.now()) this.send({ type: 'stop' })
        this.hushVoice()
        this.keepHeard()
        this.lines = []
        this.fillerSaid = false
        this.marks = null
        this.said = null
        this.awaiting = true
        this.send({ type: 'thinking' })
      }
    } else if (e.type === 'approval' || e.type === 'question') this.card(e.callId, e.type)
    else if (e.type === 'approved' || e.type === 'answered') this.cardDone(e.callId)
    else if (e.type === 'child' && e.event.type === 'approval') this.card(e.event.callId, 'approval')
    else if (e.type === 'child' && e.event.type === 'approved') this.cardDone(e.event.callId)
    else if (e.type === 'error') this.trouble(e.error)
    else if (e.type === 'done') this.fresh()
  }

  private before = ''
  /** What a turn that was cut short left half written is not the start of the next answer. */
  private fresh() {
    this.speakable = new Speakable()
    // A reply that goes on after a noise: past its line `---`, or in its code, nothing is read aloud.
    if (this.before) this.speakable.feed(`${this.before}\n`)
    this.before = ''
    this.fed = 0
  }

  private asked: 'approval' | 'question' = 'approval'
  private cardPhrase = () => phrase(this.asked === 'question' ? 'form' : 'card', this.language)
  /** Something waits for a tap or a key: the voice only says so. */
  private card(id: string, kind: 'approval' | 'question') {
    this.clearFiller()
    if (!this.cards.size) (this.asked = kind), this.own(this.cardPhrase())
    this.cards.add(id)
    this.send({ type: 'waiting', on: true })
  }
  private cardDone(id: string) {
    this.cards.delete(id)
    if (this.cards.size) return
    this.active(false)
    this.send({ type: 'waiting', on: false })
    if (callState(this.thread).tools) this.fillLater()
  }

  private fillLater() {
    this.clearFiller()
    if (this.fillerSaid || this.lines.length) return
    this.filler = this.later(FILLER_MS, () => {
      if (this.speech || this.cards.size || this.lines.length) return
      this.fillerSaid = true
      this.own(phrase('wait', this.language))
    })
  }
  private clearFiller() {
    if (this.filler) (clearTimeout(this.filler), this.timers.delete(this.filler))
    this.filler = null
  }

  private trouble(text: string) {
    this.send({ type: 'error', text })
    if (!this.speech) this.own(phrase('error', this.language))
  }

  // --- the voice ----------------------------------------------------------------------------------------

  private own(text: string) {
    this.say(text, true)
  }

  private say(text: string, own = false, half = false) {
    const language = tongue(text, this.lines.filter((l) => !l.own).at(-1)?.language ?? this.language)
    const line: Line = { id: ++this.lineId, text, language, message: null, own, done: false, part: 0, half }
    if (!own && this.marks && !this.marks.sentence) (this.marks.sentence = performance.now()), (this.marks.line = line.id)
    if (own && this.marks && this.marks.line === null) this.marks.filler = line.id
    if (!own) this.clearFiller()
    // The call's own words are said now or never; the answer's wait for the user to finish.
    if (!own || !this.speech) this.lines.push(line)
    if (this.speech) return
    this.queue.push(line)
    void this.pump()
  }

  /** Reads the queue aloud, a sentence at a time, never far ahead of what is heard. */
  private async pump() {
    if (this.pumping) return
    this.pumping = true
    while (!this.over && this.queue.length) {
      const line = this.queue.shift()!
      const take = this.take
      const ctl = (this.voice = new AbortController())
      const k = this.marks
      this.send({ type: 'line', id: line.id, text: line.text, own: line.own, measure: !!k && (k.line === line.id || k.filler === line.id) })
      try {
        for await (const pcm of speak(line.text, line.language, this.prefs.voice, ctl.signal)) {
          if (take !== this.take || this.over) break
          if (k && k.line === line.id && !k.audio) k.audio = performance.now()
          const head = Buffer.alloc(4)
          head.writeInt32LE(line.id)
          this.ws.sendBinary(Buffer.concat([head, pcm]))
          this.playEnd = Math.max(Date.now(), this.playEnd) + (pcm.length / 2 / RATE_OUT) * 1000
          while (take === this.take && !this.over && (this.playEnd - Date.now() > AHEAD_MS || this.ws.backlog > 128 * 1024)) await new Promise((r) => setTimeout(r, 40))
        }
        if (take === this.take) this.send({ type: 'line-end', id: line.id })
      } catch (e) {
        if (take === this.take && !this.over) {
          this.queue = []
          this.send({ type: 'error', text: e instanceof HttpError ? e.message : 'The voice failed: the answer is in the chat' })
        }
      }
      if (this.voice === ctl) this.voice = null
    }
    this.pumping = false
    this.rest()
  }

  /** Nothing more to say: the page says when it has all been heard. */
  private rest() {
    if (!this.working && !this.queue.length && !this.pumping && !this.speech) this.send({ type: 'idle' })
  }

  private played() {
    if (this.working || this.queue.length || this.pumping || this.speech) return
    this.awaiting = false
    for (const l of this.lines) l.done = true
    if (!this.warned) this.active(false)
  }

  /** What was heard of each reply that was not heard whole. */
  private keepHeard() {
    const replies = new Map<number, Line[]>()
    for (const l of this.lines) if (l.message !== null && !l.own) replies.set(l.message, [...(replies.get(l.message) ?? []), l])
    for (const [message, lines] of replies)
      if (lines.some((l) => !l.done))
        callHeard(
          this.thread,
          message,
          lines
            .map((l) => (l.done ? l.text : heardPart(l.text, l.part)))
            .filter(Boolean)
            .join(' '),
        )
  }

  /** The first sound came out of the speaker: how long it took, and where. */
  private measured(line: number, total: number, buffer: number) {
    const k = this.marks
    if (k && line === k.filler) return void (k.fillerTotal = Math.round(total))
    if (!k || line !== k.line || !k.audio) return
    this.marks = null
    const r = (n: number) => Math.max(0, Math.round(n))
    const t: CallTiming = {
      message: this.lines.find((l) => l.id === line)?.message ?? null,
      total: r(total),
      pause: r(k.since + (k.dueAt - k.heardAt)),
      hearing: r(k.sentAt - k.dueAt),
      prepare: r(k.firstAsk - k.sentAt),
      tools: r(k.ask - k.firstAsk),
      token: r((k.token || k.sentence) - k.ask),
      sentence: r(k.token ? k.sentence - k.token : 0),
      voice: r(k.audio - k.sentence),
      network: r(total - k.since - (k.audio - k.heardAt) - buffer),
      buffer: r(buffer),
      transcribed: r(k.transcribed),
      ...(k.fillerTotal ? { filler: k.fillerTotal } : {}),
    }
    if (this.numbers.answers.length < 1000) this.numbers.answers.push(t)
    // The reply it is in may still be being written: its number is filled in when the call is saved.
    if (t.message === null) this.unnamed.push({ t, line: this.lines.find((l) => l.id === line) })
    this.save()
  }
  private unnamed: { t: CallTiming; line: Line | undefined }[] = []

  // --- the end ------------------------------------------------------------------------------------------

  private active(user: boolean) {
    this.lastActive = Date.now()
    if (user && this.warned) (this.warned = false), this.send({ type: 'warn', seconds: 0 })
  }

  private watch() {
    const now = Date.now()
    if (now - this.lastWord > DEAD_MS) return this.end('gone')
    if (this.live && !this.live.check()) return
    if (!this.ready) return
    if (this.speech || (this.working && !this.cards.size) || (!this.warned && this.playEnd > now)) this.lastActive = now
    const left = silenceMs() - (now - this.lastActive)
    if (left <= 0) return this.end('silence', 'The call ended after a few minutes of silence')
    if (left <= WARN_MS() && !this.warned) {
      this.warned = true
      this.send({ type: 'warn', seconds: Math.round(left / 1000) })
      this.own(phrase('still', this.language))
    }
  }

  private save() {
    this.unnamed = this.unnamed.filter(({ t, line }) => ((t.message = line?.message ?? null), t.message === null))
    const n = this.numbers
    if (!n.answers.length && !n.cuts.length && !n.falseAlarms) return
    try {
      database()
        .prepare('INSERT INTO agent_calls (id, user_id, thread_id, started_at, ended_at, stats) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET ended_at = excluded.ended_at, stats = excluded.stats')
        .run(this.id, this.user.id, this.thread, this.started, Date.now(), JSON.stringify(n))
    } catch {
      /* the thread or the account is gone */
    }
  }

  private leaving = false
  /** Ends the call, whatever ended it. A turn at work goes on, as when a window is closed: its answer is in the chat. */
  end(why: 'bye' | 'gone' | 'lost' | 'busy' | 'silence' | 'signed-out' | 'deleted' | 'failed' | 'restart', text = '') {
    if (this.over) return
    this.send({ type: 'over', why, text })
    this.over = true
    this.opening.abort()
    this.hushVoice()
    for (const t of this.timers) clearTimeout(t)
    this.timers.clear()
    if (why !== 'deleted' && why !== 'restart') {
      // What was read aloud up to here; and nothing that was said is lost with the line.
      this.keepHeard()
      const s = this.speech
      const said = this.said
      this.speech = null
      if (s?.goesOn && said) {
        this.leaving = true
        void this.hushing.then(() => {
          try {
            callSay(this.user, this.thread, { text: said.text, zone: this.zone, goesOn: said.id ?? undefined })
          } catch {
            /* the thread is gone, or can't answer now: the message is in it */
          }
        })
      }
    }
    this.save()
    this.leave?.()
    this.lease?.end()
    this.live?.stop()
    if (byAccount.get(this.user.id) === this) byAccount.delete(this.user.id)
    this.ws.close(1000, why)
  }
}

const atOf = (v: unknown): At => {
  const a = v as { line?: unknown; part?: unknown; since?: unknown } | null | undefined
  return a && typeof a === 'object' && typeof a.line === 'number' && typeof a.part === 'number' && typeof a.since === 'number' ? { line: a.line, part: Math.max(0, Math.min(1, a.part)), since: Math.max(0, a.since) } : null
}

onShutdown('calls', () => {
  for (const c of [...byAccount.values()]) c.end('restart', 'The server is restarting')
})

/** Whether calls are offered to this account. */
export const callsFor = (user: Pick<User, 'admin'> | null) => !!user?.admin && speechConfigured()

/** The call's WebSocket: `?thread=…&zone=…`, and `was` (a call that dropped, whose place this one takes). */
export function callUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): boolean {
  let url: URL
  try {
    url = new URL(req.url ?? '/', 'http://localhost')
  } catch {
    return false
  }
  if (url.pathname !== CALL_PATH) return false
  socket.on('error', () => socket.destroy())
  const no = (status: number, text: string) => (refuse(socket, status, text), true)
  if (isShuttingDown()) return no(503, 'Service Unavailable')
  // Only this site's pages: the sign-in cookie rides along with any page's request.
  if (!req.headers.origin || !sameOrigin(req)) return no(403, 'Forbidden')
  const user = currentUser(req)
  if (!user) return no(401, 'Unauthorized')
  if (!user.admin) return no(403, 'Forbidden')
  if (!speechConfigured()) return no(503, 'Service Unavailable')
  let thread: string
  try {
    thread = getThread(user, url.searchParams.get('thread') ?? '', { tail: 1, lean: true }).thread.id
  } catch {
    return no(404, 'Not Found')
  }
  const ws = acceptWebSocket(req, socket, head, { maxMessage: MAX_MESSAGE })
  if (!ws) return true
  const call = new Call(ws, user, thread, url.searchParams.get('zone'))
  const other = byAccount.get(user.id)
  if (other && other.id === url.searchParams.get('was')) other.end('gone')
  if (byAccount.has(user.id)) return call.end('busy', 'You are in a call already, in another window'), true
  byAccount.set(user.id, call)
  const live = bindConnection(req, user.id, () => call.end('signed-out', 'You are signed out'))
  if (!live) return call.end('signed-out', 'You are signed out'), true
  void call.start(live)
  return true
}

/** GET: whether this account can call. POST …/sample: a voice's few words, as a WAV file. */
export async function handleCallApi(req: IncomingMessage, res: ServerResponse, path: string, method: string): Promise<boolean> {
  if (path === CALL_PATH && (method === 'GET' || method === 'HEAD')) {
    const user = currentUser(req)
    return json(res, 200, { available: callsFor(user) }), true
  }
  if (path === `${CALL_PATH}/health` && method === 'GET') {
    requireAdmin(req)
    if (!speechConfigured()) return json(res, 200, { configured: false }), true
    return json(res, 200, await speechHealth().then((h) => ({ configured: true, ok: true, missing: h.missing }), (e: Error) => ({ configured: true, ok: false, error: e instanceof HttpError ? e.message : 'The speech service failed' }))), true
  }
  if (path === `${CALL_PATH}/sample` && method === 'POST') {
    requireAdmin(req)
    const body = await readJson<{ voice?: unknown; language?: unknown }>(req, 1024)
    const { voice } = callPrefsOf({ voice: body.voice })
    const language = (Object.keys(CALL_LANGUAGES) as CallLanguage[]).find((l) => l === body.language) ?? 'en'
    const parts: Buffer[] = []
    for await (const pcm of speak(CALL_SAMPLE[language], language, voice, AbortSignal.timeout(60_000))) parts.push(pcm)
    const pcm = Buffer.concat(parts)
    const head = Buffer.alloc(44)
    head.write('RIFF', 0, 'latin1')
    head.writeUInt32LE(36 + pcm.length, 4)
    head.write('WAVEfmt ', 8, 'latin1')
    head.writeUInt32LE(16, 16)
    head.writeUInt16LE(1, 20)
    head.writeUInt16LE(1, 22)
    head.writeUInt32LE(RATE_OUT, 24)
    head.writeUInt32LE(RATE_OUT * 2, 28)
    head.writeUInt16LE(2, 32)
    head.writeUInt16LE(16, 34)
    head.write('data', 36, 'latin1')
    head.writeUInt32LE(pcm.length, 40)
    res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': String(44 + pcm.length), 'Cache-Control': 'private, no-store', ...SECURITY })
    res.end(Buffer.concat([head, pcm]))
    return true
  }
  return false
}
