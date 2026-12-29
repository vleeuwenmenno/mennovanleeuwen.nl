// What the voice call checks share (agents-call.ts, agents-call-ui.ts): a stand-in for the speech
// service (speech/server.py) that needs no models, a caller that talks to the server as the page does,
// and a proxy that makes the way to the server long, uneven and now and then stuck.
//
// The stand-in's sound carries its words: each byte of the text is one sample, so what is "said" can
// be written down again exactly, also when pieces of it are put together.

import { createServer, type ServerResponse } from 'node:http'
import { connect, createServer as createTcp, type Socket } from 'node:net'
import { rmSync } from 'node:fs'

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

const BASE = 1000
/** Where words begin and end in it: a real recording has numbers like the letters', but not these around them. */
const FROM = 31_000
const TO = 31_001
/** Text as the stand-in hears it: 16-bit samples, padded to `frames` of 32 ms. */
export function saying(text: string, frames = 1): Buffer {
  const bytes = Buffer.from(text, 'utf8')
  const out = Buffer.alloc(Math.max(frames * 1024, Math.ceil((bytes.length * 2 + 4) / 1024) * 1024))
  ;[FROM, ...[...bytes].map((b) => BASE + b), TO].forEach((v, i) => out.writeInt16LE(v, i * 2))
  return out
}
const heard = (pcm: Buffer) => {
  const bytes: number[] = []
  let words = false
  for (let i = 0; i + 1 < pcm.length; i += 2) {
    const v = pcm.readInt16LE(i)
    if (v === FROM || v === TO) words = v === FROM
    else if (words && v >= BASE && v < BASE + 256) bytes.push(v - BASE)
  }
  return Buffer.from(bytes).toString('utf8')
}

/** `hears`: what any other sound is taken for (a real recording, in the browser check). */
export type SpeechStub = { spoken: { text: string; language: string; voice: string; whole: boolean }[]; files: { language: string; bytes: number }[]; calls: number; most: number; hears: string[]; hearMs: number; voiceMs: number; msPerChar: number; down: boolean; close: () => void }
export async function speechStub(socket: string): Promise<SpeechStub> {
  const s: SpeechStub = { spoken: [], files: [], calls: 0, most: 1, hears: [], hearMs: 60, voiceMs: 50, msPerChar: 25, down: false, close: () => {} }
  const json = (res: ServerResponse, status: number, body: unknown) => void res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))
  const server = createServer((req, res) => {
    const parts: Buffer[] = []
    req.on('data', (d: Buffer) => parts.push(d))
    req.on('end', async () => {
      const url = new URL(req.url ?? '/', 'http://x')
      const body = Buffer.concat(parts)
      if (s.down) return void req.socket.destroy()
      if (url.pathname === '/health') return json(res, 200, { ok: true, missing: 0, loaded: [], calls: s.calls, max_calls: s.most })
      if (url.pathname === '/call') {
        if (s.calls >= s.most) return json(res, 409, { error: 'another call is going on' })
        s.calls++
        res.on('close', () => s.calls--)
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson' })
        res.write('{"state": "loading"}\n')
        await sleep(80)
        return void res.write('{"state": "ready"}\n')
      }
      if (url.pathname === '/transcribe') {
        await sleep(s.hearMs)
        if (url.searchParams.has('file')) {
          s.files.push({ language: url.searchParams.get('language') ?? '', bytes: body.length })
          return json(res, 200, { text: s.hears[0] ?? '', language: '' })
        }
        const text = heard(body) || (s.hears.shift() ?? '')
        return json(res, 200, { text, language: /[぀-ヿ]/.test(text) ? 'ja' : '' })
      }
      if (url.pathname === '/speak') {
        const b = JSON.parse(body.toString()) as { text: string; language: string; voice: string }
        const said = { ...b, whole: false }
        s.spoken.push(said)
        let gone = false
        res.on('close', () => (gone = !said.whole))
        await sleep(s.voiceMs)
        if (gone) return
        res.writeHead(200, { 'Content-Type': 'audio/pcm' })
        // A quiet tone, in pieces of 80 ms, made four times faster than it plays.
        for (let ms = b.text.length * s.msPerChar; ms > 0 && !gone; ms -= 80) {
          const piece = Buffer.alloc(Math.round((Math.min(80, ms) / 1000) * 24000) * 2)
          for (let i = 0; i < piece.length / 2; i++) piece.writeInt16LE(Math.round(3000 * Math.sin(i / 12)), i * 2)
          if (!res.write(piece)) await new Promise<void>((r) => (res.once('drain', r), res.once('close', r)))
          await sleep(20)
        }
        said.whole = !gone
        return void res.end()
      }
      json(res, 404, { error: 'not found' })
    })
  })
  rmSync(socket, { force: true })
  await new Promise<void>((r) => server.listen(socket, r))
  s.close = () => (server.closeAllConnections(), server.close())
  return s
}

/** A line to the server that takes `ms` (± `jitter`) each way, in order as TCP is; `stall(ms)` holds everything back for a while. */
export async function slowLine(port: number, ms: number, jitter = 0) {
  let blocked = 0
  const open = new Set<Socket>()
  const pipe = (from: Socket, to: Socket) => {
    let last = 0
    // One at a time, in the order they came: timers alone do not keep it.
    const waiting: { at: number; data: Buffer }[] = []
    let timer = false
    const next = () => {
      const now = Date.now()
      for (let x = waiting[0]; x && x.at <= now; x = waiting[0]) (waiting.shift(), to.writable && to.write(x.data))
      if ((timer = waiting.length > 0)) setTimeout(next, Math.max(1, waiting[0].at - now))
    }
    from.on('data', (data) => {
      waiting.push({ at: (last = Math.max(last, blocked, Date.now() + ms + (Math.random() * 2 - 1) * jitter)), data })
      if (!timer) next()
    })
    const end = () => setTimeout(() => to.destroy(), Math.max(0, last - Date.now()) + ms)
    from.on('close', end)
    from.on('error', () => {})
  }
  const server = createTcp((a) => {
    const b = connect(port, '127.0.0.1')
    a.setNoDelay(true)
    b.setNoDelay(true)
    for (const x of [a, b]) (open.add(x), x.on('close', () => open.delete(x)))
    pipe(a, b)
    pipe(b, a)
  })
  await new Promise<void>((r) => server.listen(Number(process.env.SLOW_PORT) || 0, '127.0.0.1', r))
  return {
    port: (server.address() as { port: number }).port,
    stall: (for_: number) => void (blocked = Date.now() + for_),
    /** The line is cut. */
    cut: () => open.forEach((s) => s.destroy()),
    close: () => (open.forEach((s) => s.destroy()), server.close()),
  }
}

export type Said = { type: string; [k: string]: unknown }
type Playing = { id: number; text: string; at: number | null; end: number; told: boolean; whole: boolean }

/** A caller, as src/data/voiceCall.ts is one: it plays what it gets (on the clock, not aloud) and reports the same things. */
export class Caller {
  ws: WebSocket
  got: Said[] = []
  closed: { code: number; reason: string } | null = null
  lines: Playing[] = []
  private playEnd = 0
  private idle = false
  /** What still comes from before the server knew that somebody speaks. */
  private deaf = false
  private lastWord = 0
  private firstAt = 0
  private timer: ReturnType<typeof setInterval>
  private pings = new Map<number, number>()
  private n = 0
  rtts: number[] = []
  totals: number[] = []

  constructor(url: string, headers: Record<string, string>) {
    this.ws = new WebSocket(url, { headers } as unknown as string[])
    this.ws.binaryType = 'arraybuffer'
    this.ws.onmessage = (e) => this.take(e.data as string | ArrayBuffer)
    this.ws.onclose = (e) => (this.closed = { code: e.code, reason: e.reason })
    this.timer = setInterval(() => this.tick(), 20)
  }
  send(m: Said) {
    if (this.ws.readyState === 1) this.ws.send(JSON.stringify(m))
  }
  private tick() {
    const now = performance.now()
    if (this.closed) return clearInterval(this.timer)
    if (++this.n % 20 === 0) (this.pings.set(this.n, now), this.send({ type: 'ping', n: this.n, ...(this.rtts.length ? { rtt: this.rtts.at(-1) } : {}) }))
    for (const l of this.lines) if (l.whole && !l.told && l.at !== null && now >= l.end) (l.told = true), this.send({ type: 'heard', line: l.id })
    if (this.idle && now >= this.playEnd && !this.lines.some((l) => !l.whole)) (this.idle = false), this.send({ type: 'played' })
  }
  private take(data: string | ArrayBuffer) {
    const now = performance.now()
    if (typeof data !== 'string') {
      if (this.deaf) return
      const l = this.lines.find((x) => x.id === new DataView(data).getInt32(0, true))
      if (!l) return
      const start = Math.max(this.playEnd, now + 60)
      if (l.at === null) {
        l.at = start
        if (!this.firstAt) this.firstAt = start
        if (this.measure.has(l.id)) {
          const total = start - this.lastWord
          this.totals.push(total)
          this.send({ type: 'sound', line: l.id, total, buffer: start - now })
        }
      }
      this.playEnd = l.end = start + (data.byteLength - 4) / 48
      return
    }
    const m = JSON.parse(data) as Said
    this.got.push(m)
    if (m.type === 'hush') this.deaf = false
    if (this.deaf && ['line', 'line-end', 'idle', 'stop'].includes(m.type)) return
    if (m.type === 'pong') {
      const at = this.pings.get(m.n as number)
      if (at) this.rtts.push(now - at)
    } else if (m.type === 'line') {
      this.idle = false
      this.lines.push({ id: m.id as number, text: m.text as string, at: null, end: 0, told: false, whole: false })
      if (m.measure) this.measure.add(m.id as number)
    } else if (m.type === 'line-end') this.lines.forEach((l) => l.id === m.id && (l.whole = true))
    else if (m.type === 'idle') this.idle = true
    else if (m.type === 'stop') this.silence()
  }
  private measure = new Set<number>()
  /** What is playing, as the page would say where it stopped. */
  where() {
    const now = performance.now()
    const l = this.lines.findLast((x) => x.at !== null && x.at <= now)
    return l && now < this.playEnd ? { line: l.id, part: Math.min(1, (now - l.at!) / Math.max(1, l.end - l.at!)), since: now - this.firstAt } : null
  }
  private silence() {
    this.lines = []
    this.playEnd = 0
    this.idle = false
  }
  /** Starts to speak: the voice stops, and the words go out as they come. */
  begin(text = '', frames = 4) {
    const at = this.where()
    this.send({ type: 'speech', at })
    this.deaf = true
    this.silence()
    this.firstAt = 0
    if (text) this.more(text, frames)
    return at
  }
  more(text: string, frames = 4) {
    const all = saying(text, frames)
    for (let i = 0; i < all.length; i += 1024) this.ws.send(all.subarray(i, i + 1024))
  }
  /** Stops speaking: the page says so after 0.22 s. */
  async quiet() {
    this.lastWord = performance.now()
    await sleep(224)
    this.send({ type: 'quiet', since: 224 })
  }
  async say(text: string) {
    this.begin(text)
    await sleep(60)
    await this.quiet()
  }
  of(type: string) {
    return this.got.filter((m) => m.type === type)
  }
  async wait(what: string, ok: () => boolean, ms = 8000) {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(10)) if (ok()) return
    throw new Error(`waited too long: ${what}; got ${this.got.filter((m) => m.type !== 'pong').slice(-12).map((m) => JSON.stringify(m).slice(0, 90)).join(' ')}`)
  }
  close() {
    clearInterval(this.timer)
    this.ws.close()
  }
}
