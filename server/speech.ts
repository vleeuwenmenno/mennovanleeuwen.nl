import { Agent, request, type IncomingMessage } from 'node:http'
import { HttpError } from './http.ts'
import type { CallLanguage, CallVoice } from '../src/data/callPrefs.ts'

// Talking to the speech service (speech/server.py; README "Voice calls"): HTTP over its Unix socket.
// It writes down what is said and reads text aloud, for calls (server/agentCall.ts) and, when an
// admin picks it, for dictation (server/agentTranscribe.ts). SPEECH_SOCKET says where it is; without
// that there are no calls. No database here, so scripts/speech-check.ts can use it alone.

export const speechSocket = () => (process.env.SPEECH_SOCKET ?? '').trim()
export const speechConfigured = () => !!speechSocket()

/** The sound both ways is 16-bit mono PCM: what is said at this rate, what is read aloud at the other. */
export const RATE_IN = 16_000
export const RATE_OUT = 24_000

const NOT_RUNNING = 'The speech service is not running'
const MAX_JSON = 1 << 20
// Connections are kept: a call makes a request for every sentence.
const agent = new Agent({ keepAlive: true, maxSockets: 32, timeout: 60_000 })

type Ask = { method?: 'GET' | 'POST'; path: string; json?: unknown; body?: Buffer; timeoutMs?: number; signal?: AbortSignal; /** A connection of its own, closed after it */ own?: boolean }

/** One request; answers when the response starts. Errors of the service come as HttpError with its words. */
function ask(o: Ask): Promise<IncomingMessage> {
  const socketPath = speechSocket()
  if (!socketPath) return Promise.reject(new HttpError(503, 'Calls are not set up on this server'))
  const payload = o.body ?? (o.json === undefined ? undefined : Buffer.from(JSON.stringify(o.json)))
  return new Promise((resolve, reject) => {
    const req = request(
      { socketPath, path: o.path, method: o.method ?? 'POST', agent: o.own ? false : agent, signal: o.signal, headers: { 'Content-Length': String(payload?.length ?? 0), ...(o.json === undefined ? {} : { 'Content-Type': 'application/json' }) } },
      (res) => {
        clearTimeout(timer)
        if (res.statusCode === 200) return resolve(res)
        read(res).then(
          (text) => {
            let said = ''
            try {
              said = String((JSON.parse(text) as { error?: unknown }).error ?? '')
            } catch {
              /* not the service's own words */
            }
            reject(new HttpError([400, 409, 413, 503].includes(res.statusCode ?? 0) ? res.statusCode! : 502, said ? said[0].toUpperCase() + said.slice(1) : `The speech service failed (${res.statusCode})`))
          },
          reject,
        )
      },
    )
    const timer = setTimeout(() => req.destroy(new HttpError(504, 'The speech service did not answer in time')), o.timeoutMs ?? 30_000)
    req.on('error', (e: NodeJS.ErrnoException) => {
      clearTimeout(timer)
      reject(e.code === 'ENOENT' || e.code === 'ECONNREFUSED' || e.code === 'EACCES' ? new HttpError(503, NOT_RUNNING) : e.code === 'ECONNRESET' || e.code === 'EPIPE' ? new HttpError(502, 'The speech service stopped') : e)
    })
    req.end(payload)
  })
}

async function read(res: IncomingMessage): Promise<string> {
  const parts: Buffer[] = []
  let size = 0
  for await (const c of res as AsyncIterable<Buffer>) {
    if ((size += c.length) > MAX_JSON) throw new HttpError(502, 'The speech service sent back too much')
    parts.push(c)
  }
  return Buffer.concat(parts).toString('utf8')
}

export type SpeechHealth = { ok: boolean; /** Model files still to come */ missing: number; loaded: string[]; calls: number; max_calls: number }
export const speechHealth = async (): Promise<SpeechHealth> => JSON.parse(await read(await ask({ method: 'GET', path: '/health', timeoutMs: 3000 }))) as SpeechHealth

/**
 * Takes one of the places for a call, and keeps it until `end` (or until this process goes). Answers
 * when the models are loaded; `onGone` when the service stops in the middle of it.
 */
export async function openCall(voice: CallVoice, signal: AbortSignal, onGone: () => void): Promise<{ end: () => void }> {
  const res = await ask({ path: '/call', json: { voice }, signal, own: true, timeoutMs: 10_000 })
  let over = false
  const end = () => {
    over = true
    res.destroy()
  }
  return new Promise((resolve, reject) => {
    let text = ''
    let settled = false
    const fail = (e: Error) => {
      if (settled) return void (over || ((over = true), onGone()))
      settled = true
      end()
      reject(signal.aborted ? new HttpError(499, 'Stopped') : e)
    }
    const timer = setTimeout(() => fail(new HttpError(504, 'The speech models took too long to load')), 180_000)
    res.on('data', (c: Buffer) => {
      if (settled) return
      text += c.toString('utf8')
      for (let at = text.indexOf('\n'); at >= 0; at = text.indexOf('\n')) {
        const line = JSON.parse(text.slice(0, at)) as { state: string; error?: string }
        text = text.slice(at + 1)
        if (line.state === 'error') return clearTimeout(timer), fail(new HttpError(503, line.error ?? 'The speech models could not be loaded'))
        if (line.state === 'ready') {
          clearTimeout(timer)
          settled = true
          return resolve({ end })
        }
      }
    })
    const gone = () => (clearTimeout(timer), fail(new HttpError(502, 'The speech service stopped')))
    res.on('error', gone)
    res.on('close', gone)
  })
}

/** `language`: ja, zh, yue or ko when it is one of those, else '' (a language with letters: which one is not said). */
export type Heard = { text: string; language: string }
const heardOf = (r: Partial<Heard>): Heard => ({ text: typeof r.text === 'string' ? r.text.trim().slice(0, 20_000) : '', language: typeof r.language === 'string' ? r.language : '' })
/** What was said (16 kHz PCM), written down. */
export async function transcribe(pcm: Buffer, signal?: AbortSignal): Promise<Heard> {
  return heardOf(JSON.parse(await read(await ask({ path: '/transcribe', body: pcm, signal }))) as Partial<Heard>)
}

/** A recording as a browser made it, for dictation; `language` ('' finds out). */
export async function transcribeFile(audio: Buffer, language: string): Promise<Heard> {
  return heardOf(JSON.parse(await read(await ask({ path: `/transcribe?file=1${language ? `&language=${encodeURIComponent(language)}` : ''}`, body: audio, timeoutMs: 120_000 }))) as Partial<Heard>)
}

/** Reads a sentence aloud: 24 kHz PCM as it is made. Stopping (the signal, or leaving the loop) stops the voice. */
export async function* speak(text: string, language: CallLanguage, voice: CallVoice, signal?: AbortSignal): AsyncGenerator<Buffer> {
  const res = await ask({ path: '/speak', json: { text, language, voice }, signal, timeoutMs: 60_000 })
  let odd: Buffer = Buffer.alloc(0)
  try {
    for await (const c of res as AsyncIterable<Buffer>) {
      // Whole samples only: a chunk of the response can end in the middle of one.
      const all = odd.length ? Buffer.concat([odd, c]) : c
      const even = all.length - (all.length % 2)
      odd = all.subarray(even)
      if (even) yield all.subarray(0, even)
    }
  } finally {
    if (!res.complete) res.destroy()
  }
}
