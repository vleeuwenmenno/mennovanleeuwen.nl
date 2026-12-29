import { chime, CHIME_MS } from './callSounds'
import { setCall, setControls, type CallPhase } from './callState'
import { detector, loadDetector } from './voice/detect'
import captureUrl from './voice/capture.js?url&no-inline'

// A voice call in the page (server/agentCall.ts has the other half, and the list of messages between
// them). What has to be quick is decided here, without asking the server:
//
//   - somebody speaks: the voice goes silent at the first voiced frame (32 ms), stops for good after
//     three, and comes back when it was only a noise;
//   - what is said goes out as it is said, with the 0.7 s before it; after a moment of silence the
//     server is told, which decides whether that was all;
//   - the voice is played as it comes. How far ahead it is kept starts small and grows when the
//     connection stalls.
//
// Everything measured is a duration on this page's own clock (src/data/callStats.ts).

/** A frame counts as a voice from here; once somebody speaks, less will do to go on. */
const VOICED = 0.5
const STILL_VOICED = 0.35
/** Voiced frames in a row that are somebody speaking, not a noise. */
const SURE = 3
/** Calm frames after which a noise is over and the voice comes back. */
const CALM = 6
/** Silent frames after which the server hears that there is a silence. */
const SILENT = 6
/** What was before the first voiced frame goes along: a word starts softly. */
const BEFORE = 22
/** Seconds the voice is kept ahead: at first, and at most after stalls. */
const LEAD = 0.04
const LEAD_MOST = 0.5
const PING_MS = 2000
const DEAD_MS = 12_000

type Line = { id: number; text: string; measure: boolean; at: number | null; end: number; whole: boolean; playing: number; told: boolean }
type Message = { type: string; [k: string]: unknown }

const MIC = { audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }
function micProblem(e: unknown): string {
  const name = (e as Error)?.name
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'The microphone is blocked. Allow this site to use it in the browser (the icon in the address bar), then call again.'
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No microphone was found.'
  if (name === 'NotReadableError') return 'The microphone is in use by something else.'
  return (e as Error)?.message || 'The microphone could not be opened.'
}

/** The id of the last call: one that dropped may still hold its place on the server for a moment. */
let last = ''

export async function runCall(ctx: AudioContext, thread: string) {
  let over = false
  let ws: WebSocket | null = null
  let mic: MediaStream | null = null
  let lock: { release: () => Promise<void> } | null = null
  const gain = ctx.createGain()
  gain.connect(ctx.destination)

  // --- how it looks ---------------------------------------------------------------------------------
  let ready = false
  let talking = false
  let thinking = false
  let card = false
  const phase = (): CallPhase => (!ready ? 'connecting' : talking ? 'hearing' : sounding() ? 'speaking' : card ? 'card' : thinking ? 'thinking' : 'listening')
  const show = () => {
    const p = phase()
    setCall((v) => (v.phase === p || v.phase === 'ended' ? v : { ...v, phase: p }))
  }
  const words = (by: 'you' | 'voice', text: string) => setCall((v) => ({ ...v, words: { by, text } }))

  // --- the end ----------------------------------------------------------------------------------------
  const end = (note: string | null) => {
    if (over) return
    over = true
    clearInterval(timer)
    silence()
    if (ws) {
      ws.onclose = ws.onmessage = null
      try {
        ws.close()
      } catch {
        /* not open yet */
      }
    }
    mic?.getTracks().forEach((t) => t.stop())
    // A call that never connected has no end to hear.
    if (ready) chime(ctx, 'down')
    setTimeout(() => void ctx.close().catch(() => {}), ready ? CHIME_MS + 200 : 0)
    void lock?.release().catch(() => {})
    window.removeEventListener('pagehide', leave)
    setControls(null)
    if (note) setCall((v) => ({ ...v, phase: 'ended', note, words: null, warn: null }))
    else setCall(null)
  }
  const send = (m: Message) => {
    if (ws?.readyState === 1) ws.send(JSON.stringify(m))
  }
  const leave = () => {
    send({ type: 'bye', at: where() })
    end(null)
  }

  // --- the voice --------------------------------------------------------------------------------------
  let lines: Line[] = []
  let sources: AudioBufferSourceNode[] = []
  /** Until when there is sound, on the audio clock. */
  let until = 0
  let lead = LEAD
  let idle = false
  /** What still comes from before the server knew that somebody speaks is not played. */
  let deaf = false
  let answerAt: number | null = null
  const sounding = () => sources.length > 0
  const latency = () => (ctx.outputLatency || ctx.baseLatency || 0) * 1000

  const volume = (v: number, time: number) => {
    gain.gain.cancelScheduledValues(ctx.currentTime)
    gain.gain.setTargetAtTime(v, ctx.currentTime, time)
  }
  /** Where the voice is: the sentence, how far into it, and how long this answer has been heard. */
  function where() {
    const t = ctx.currentTime
    const l = [...lines].reverse().find((x) => x.at !== null && x.at <= t)
    return l && sounding() ? { line: l.id, part: Math.min(1, (t - l.at!) / Math.max(0.01, l.end - l.at!)), since: answerAt === null ? 0 : (t - answerAt) * 1000 } : null
  }
  function silence() {
    for (const s of sources) {
      s.onended = null
      try {
        s.stop()
      } catch {
        /* it had not started */
      }
    }
    sources = []
    lines = []
    until = 0
    idle = false
    answerAt = null
    gain.gain.cancelScheduledValues(0)
    gain.gain.value = 1
  }
  function rested() {
    for (const l of lines) if (l.whole && !l.playing && l.at !== null && !l.told) (l.told = true), send({ type: 'heard', line: l.id })
    if (!sounding() && idle) {
      idle = false
      thinking = false
      answerAt = null
      send({ type: 'played' })
    }
    show()
  }
  function play(data: ArrayBuffer) {
    const l = lines.find((x) => x.id === new DataView(data).getInt32(0, true))
    if (!l) return
    const pcm = new Int16Array(data, 4)
    if (!pcm.length) return
    const buffer = ctx.createBuffer(1, pcm.length, 24_000)
    const f = buffer.getChannelData(0)
    for (let i = 0; i < pcm.length; i++) f[i] = pcm[i] / 32768
    const now = ctx.currentTime
    if (l.at !== null && until < now) {
      // It ran dry in the middle of a sentence: kept further ahead from now on.
      lead = Math.min(LEAD_MOST, Math.max(0.12, lead * 2))
      send({ type: 'stat', stall: Math.round((now + lead - until) * 1000) })
    }
    const at = Math.max(until, now + (l.at === null && until > now ? 0 : lead))
    const s = ctx.createBufferSource()
    s.buffer = buffer
    s.connect(gain)
    s.start(at)
    if (l.at === null) {
      l.at = at
      answerAt ??= at
      if (!low) volume(1, 0.01)
      const wait = (at - now) * 1000 + latency()
      if (l.measure) send({ type: 'sound', line: l.id, total: performance.now() + wait - lastVoice, buffer: wait })
      setTimeout(() => !over && lines.includes(l) && words('voice', l.text), Math.max(0, (at - now) * 1000))
    }
    until = l.end = at + buffer.duration
    l.playing++
    sources.push(s)
    s.onended = () => {
      sources = sources.filter((x) => x !== s)
      l.playing--
      rested()
    }
    show()
  }

  // --- listening -------------------------------------------------------------------------------------
  let muted = false
  let held = false
  /** The voice is silent for a sound that may be the user. */
  let low = false
  let sure = 0
  let calm = 0
  let quiet = 99
  let firstAt = 0
  let lastVoice = 0
  /** The silence the server was told of, while nobody speaks again. */
  let told = false
  let silences = 0
  let recent: ArrayBuffer[] = []

  const speech = (at: ReturnType<typeof where>) => {
    talking = true
    told = false
    quiet = 0
    deaf = true
    silence()
    send({ type: 'speech', at })
    for (const f of recent.splice(0)) ws?.readyState === 1 && ws.send(f)
    setCall((v) => (v.warn === null && !v.note ? v : { ...v, warn: null, note: null }))
    show()
  }
  const forget = () => {
    talking = told = low = false
    sure = calm = 0
    quiet = 99
    recent = []
  }

  async function hear(piece: ArrayBuffer, came: number) {
    if (!ready || over || muted || held) return
    const p = await detect(new Int16Array(piece))
    if (over || muted || held) return
    const on = p > VOICED
    quiet = on || (talking && p > STILL_VOICED) ? 0 : quiet + 1
    if (quiet === 0) lastVoice = came
    if (talking && !told) {
      if (ws?.readyState === 1 && ws.bufferedAmount < 256_000) ws.send(piece)
      if (quiet === SILENT) {
        told = true
        recent = []
        send({ type: 'quiet', since: Math.round(performance.now() - lastVoice), n: ++silences })
      }
      return
    }
    recent.push(piece)
    if (recent.length > BEFORE) recent.shift()
    if (talking) {
      // It went on before the server said that was all.
      if (on) {
        send({ type: 'speech', at: null })
        deaf = true
        told = false
        for (const f of recent.splice(0)) ws?.readyState === 1 && ws.send(f)
      }
      return
    }
    if (!on) {
      if (low && ++calm >= CALM) {
        low = false
        sure = 0
        if (sounding()) (volume(1, 0.05), send({ type: 'stat', alarm: true }))
      } else if (!low && quiet > 8) sure = 0
      return
    }
    calm = 0
    if (!sure) firstAt = came
    sure++
    if (sounding() && !low) {
      low = true
      volume(0, 0.008)
      // Three time constants: 5% of it is left.
      send({ type: 'stat', cut: Math.round(performance.now() - came + 24) })
    }
    if (sure < SURE) return
    const at = where()
    if (at) send({ type: 'stat', stop: Math.round(performance.now() - firstAt) })
    low = false
    sure = 0
    speech(at)
  }

  // --- the server --------------------------------------------------------------------------------------
  let heardFrom = performance.now()
  let pinged = 0
  let pings = 0
  const sent = new Map<number, number>()
  let rtt: number | null = null
  const beat = () => {
    const now = performance.now()
    if (ws?.readyState !== 1 || now - pinged < PING_MS) return
    pinged = now
    sent.set(++pings, now)
    if (sent.size > 20) sent.delete(sent.keys().next().value!)
    send({ type: 'ping', n: pings, ...(rtt === null ? {} : { rtt }) })
    if (now - heardFrom > DEAD_MS) end('The connection was lost. What was said is in the chat.')
  }
  const take = (m: Message) => {
    heardFrom = performance.now()
    if (m.type === 'pong') {
      const at = sent.get(Number(m.n))
      if (at !== undefined) (rtt = Math.round(performance.now() - at)), sent.delete(Number(m.n))
      return
    }
    if (m.type === 'hush') return void (deaf = false)
    if (deaf && ['line', 'line-end', 'idle', 'stop'].includes(m.type)) return
    if (m.type === 'state') {
      if (typeof m.id === 'string') last = m.id
      if (m.state === 'ready') {
        served = true
        begin()
      }
    } else if (m.type === 'turn') setCall((v) => ({ ...v, turns: v.turns + 1 }))
    else if (m.type === 'you' || m.type === 'nothing') {
      // That silence was the end of it, unless somebody speaks again already.
      // (0: it had heard enough without one.)
      if (m.n === 0 || (told && m.n === silences)) forget()
      if (m.type === 'you') words('you', String(m.text ?? ''))
    } else if (m.type === 'thinking') thinking = true
    else if (m.type === 'line') {
      idle = false
      lines.push({ id: Number(m.id), text: String(m.text ?? ''), measure: m.measure === true, at: null, end: 0, whole: false, playing: 0, told: false })
    } else if (m.type === 'line-end') {
      const l = lines.find((x) => x.id === m.id)
      if (l) l.whole = true
      rested()
    } else if (m.type === 'idle') {
      idle = true
      rested()
    } else if (m.type === 'stop') silence()
    else if (m.type === 'waiting') card = m.on === true
    else if (m.type === 'warn') setCall((v) => ({ ...v, warn: Number(m.seconds) || null }))
    else if (m.type === 'error') setCall((v) => ({ ...v, note: String(m.text ?? '') }))
    else if (m.type === 'over') return end(m.why === 'bye' ? null : String(m.text || 'The call ended.'))
    show()
  }

  // --- the start ----------------------------------------------------------------------------------------
  let served = false
  let detect: (f: Int16Array) => Promise<number> = async () => 0
  let listening = false
  const begin = () => {
    if (ready || !served || !listening || over) return
    ready = true
    chime(ctx, 'up')
    setCall((v) => ({ ...v, since: Date.now() }))
    show()
  }
  const setMuted = () => {
    const off = muted || held
    mic?.getAudioTracks().forEach((t) => (t.enabled = !off))
    if (!off) return
    if (talking && !told) send({ type: 'quiet', since: Math.round(performance.now() - lastVoice), n: ++silences }), (told = true)
    else if (low) (low = false), volume(1, 0.05)
    recent = []
    sure = 0
  }
  setControls({
    hangUp: leave,
    mute: (on) => ((muted = on), setMuted(), setCall((v) => ({ ...v, muted: on }))),
    hold: (on) => ((held = on), setMuted()),
    stay: () => send({ type: 'stay' }),
  })
  window.addEventListener('pagehide', leave)
  // Sound from the microphone keeps the beat too: a page in the background has slow timers.
  const timer = setInterval(beat, 1000)

  try {
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) throw new Error('Calls only work on a secure (https) address, or on localhost.')
    // All at once: the microphone's question, the voice detection and the server's models.
    const opened = navigator.mediaDevices.getUserMedia(MIC).then(
      (s) => {
        if (over) s.getTracks().forEach((t) => t.stop())
        return (mic = s)
      },
      (e) => Promise.reject(new Error(micProblem(e))),
    )
    const url = new URL('/api/agents/call', location.href)
    url.protocol = url.protocol.replace('http', 'ws')
    url.searchParams.set('thread', thread)
    url.searchParams.set('zone', Intl.DateTimeFormat().resolvedOptions().timeZone)
    if (last) url.searchParams.set('was', last)
    // The server only starts loading once there is a microphone to listen to.
    const stream = await opened
    if (over) return
    ws = new WebSocket(url)
    ws.binaryType = 'arraybuffer'
    ws.onmessage = (e) => {
      if (over) return
      if (typeof e.data === 'string') return take(JSON.parse(e.data) as Message)
      heardFrom = performance.now()
      if (!deaf) play(e.data as ArrayBuffer)
    }
    ws.onclose = () => end(served ? 'The connection was lost. What was said is in the chat.' : 'The call could not be connected.')
    const [session] = await Promise.all([loadDetector(), ctx.audioWorklet.addModule(captureUrl)])
    if (over) return
    detect = detector(session)
    const capture = new AudioWorkletNode(ctx, 'voice-capture')
    ctx.createMediaStreamSource(stream).connect(capture)
    // Nothing of the microphone is played, but a node only runs when it leads somewhere.
    const nowhere = ctx.createGain()
    nowhere.gain.value = 0
    capture.connect(nowhere).connect(ctx.destination)
    let queue = Promise.resolve()
    capture.port.onmessage = (e: MessageEvent<ArrayBuffer>) => {
      const came = performance.now()
      beat()
      queue = queue.then(() => hear(e.data, came)).catch(() => {})
    }
    stream.getAudioTracks()[0]?.addEventListener('ended', () => end('The microphone was disconnected.'))
    // A phone interrupts the sound for a call of its own; it comes back with the page.
    ctx.onstatechange = () => void (!over && ctx.state !== 'running' && ctx.state !== 'closed' && ctx.resume().catch(() => {}))
    if (ctx.state !== 'running') await ctx.resume().catch(() => {})
    listening = true
    begin()
    lock = (await (navigator as { wakeLock?: { request: (t: 'screen') => Promise<{ release: () => Promise<void> }> } }).wakeLock?.request('screen').catch(() => null)) ?? null
    if (over) void lock?.release().catch(() => {})
  } catch (e) {
    end((e as Error).message || 'The call could not be started.')
  }
}
