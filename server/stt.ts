import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { User } from './auth.ts'
import { appSetting, dataDir, decrypt, encrypt, setAppSetting } from './db.ts'
import { HttpError } from './http.ts'
import { WHISPER_LANGUAGES } from '../src/data/vocabulary.ts'

// Self-hosted speech-to-text for dictation: an OpenAI-compatible transcription server (Speaches,
// faster-whisper; the `stt` service in compose.yml), reached on the compose network or over
// NetBird. Site configuration, never the user's:
//
//   STT_URL               the server (http://stt:8000); unset, there is no self-hosted backend
//   STT_MODEL             the model (default Systran/faster-whisper-small)
//   STT_API_KEY           optional bearer key
//   STT_HOTWORDS          on unless "0": also send the top terms as `hotwords` (Speaches 0.8.3 has it)
//   STT_CONCURRENCY       recordings written down at once (default 1: a CPU host); others queue
//                         for up to QUEUE_MS, then get 503 "busy"
//   STT_DEBUG_KEEP_AUDIO  "1": admins' recordings are also kept in DATA_DIR/stt-debug/ for 24 hours
//
// An admin can override the address, model and key in Settings → Users (app_settings; the key
// encrypted). It is trusted server configuration, so it may be a private or NetBird address: a
// plain fetch with a timeout, not guardedFetch. There is never a per-user address.

export const DEFAULT_MODEL = 'Systran/faster-whisper-small'
const QUEUE_MS = 20_000
const TIMEOUT_MS = 120_000
const DEBUG_KEEP_MS = 24 * 3600_000

export type SttConfig = { url: string; model: string; key: string; hotwords: boolean }

const envUrl = () => (process.env.STT_URL ?? '').trim().replace(/\/+$/, '')
const envModel = () => (process.env.STT_MODEL ?? '').trim()
const setting = (name: string) => appSetting(name) ?? ''
function storedKey(): string {
  const sealed = setting('stt_key')
  if (!sealed) return ''
  try {
    return decrypt(sealed)
  } catch {
    return ''
  }
}

/** The self-hosted backend, or null when none is configured. */
export function sttConfig(): SttConfig | null {
  const url = setting('stt_url') || envUrl()
  if (!url) return null
  return { url, model: setting('stt_model') || envModel() || DEFAULT_MODEL, key: storedKey() || (process.env.STT_API_KEY ?? '').trim(), hotwords: process.env.STT_HOTWORDS !== '0' }
}

const concurrency = () => Math.max(1, Math.min(16, Math.floor(Number(process.env.STT_CONCURRENCY) || 1)))
export const debugKeep = () => process.env.STT_DEBUG_KEEP_AUDIO === '1'

// --- Admin settings (Settings → Users → Speech to text) -------------------------------------

export function sttAdminView() {
  const c = sttConfig()
  return {
    url: setting('stt_url'),
    model: setting('stt_model'),
    hasKey: !!setting('stt_key'),
    env: { url: envUrl(), model: envModel() || DEFAULT_MODEL, hasKey: !!(process.env.STT_API_KEY ?? '').trim() },
    active: c ? { url: c.url, model: c.model } : null,
    hotwords: process.env.STT_HOTWORDS !== '0',
    concurrency: concurrency(),
    debugKeep: debugKeep(),
  }
}

export function setSttAdmin(body: { url?: unknown; model?: unknown; key?: unknown }) {
  if (body.url !== undefined) {
    const url = typeof body.url === 'string' ? body.url.trim().replace(/\/+$/, '') : ''
    if (url) {
      let u: URL
      try {
        u = new URL(url)
      } catch {
        throw new HttpError(400, 'The address is a URL, like http://stt:8000')
      }
      if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new HttpError(400, 'The address starts with http:// or https://')
      if (u.username || u.password) throw new HttpError(400, 'Put the key in its own field, not in the address')
      if (url.length > 300) throw new HttpError(400, 'The address is too long')
    }
    setAppSetting('stt_url', url)
  }
  if (body.model !== undefined) {
    const model = typeof body.model === 'string' ? body.model.trim() : ''
    if (model && !/^[\w.-]+(?:\/[\w.-]+)?$/.test(model)) throw new HttpError(400, 'A model id looks like Systran/faster-whisper-small')
    setAppSetting('stt_model', model.slice(0, 200))
  }
  if (body.key !== undefined) {
    const key = typeof body.key === 'string' ? body.key.trim() : ''
    if (key.length > 500) throw new HttpError(400, 'The key is too long')
    setAppSetting('stt_key', key ? encrypt(key) : '')
  }
  ready.clear()
  return sttAdminView()
}

/** Settings → Users: can the server reach it, and is the model there? */
export async function testStt(): Promise<{ ok: boolean; message: string }> {
  const c = sttConfig()
  if (!c) return { ok: false, message: 'No address set' }
  try {
    await ensureModel(c, true)
    return { ok: true, message: `Reached, ${c.model} ready` }
  } catch (e) {
    return { ok: false, message: (e as Error).message }
  }
}

// --- The model: Speaches 0.8 downloads one only when asked (POST /v1/models/<id>) --------------

const ready = new Map<string, Promise<void>>()
const auth = (c: SttConfig): Record<string, string> => (c.key ? { Authorization: `Bearer ${c.key}` } : {})

/** Makes sure the model is on the STT server (downloading it the first time), once per address and model. */
export function ensureModel(c: SttConfig, fresh = false): Promise<void> {
  const id = `${c.url} ${c.model}`
  if (fresh) ready.delete(id)
  let p = ready.get(id)
  if (!p) {
    p = (async () => {
      const r = await fetch(`${c.url}/v1/models/${c.model.split('/').map(encodeURIComponent).join('/')}`, { method: 'POST', headers: auth(c), signal: AbortSignal.timeout(15 * 60_000) }).catch((e: Error) => {
        throw new Error(`The speech-to-text server did not answer (${e.name === 'TimeoutError' ? 'timed out' : 'unreachable'})`)
      })
      // 200/201: downloaded now; 409: there already (older versions).
      if (!r.ok && r.status !== 409) throw new Error(r.status === 401 || r.status === 403 ? 'The speech-to-text server refused the key' : `The speech-to-text server could not get ${c.model} (${r.status})`)
      await r.body?.cancel().catch(() => {})
    })()
    ready.set(id, p)
    p.catch(() => ready.get(id) === p && ready.delete(id))
  }
  return p
}

/** At startup: fetch the model in the background, so the first recording doesn't wait for it. Never blocks or fails startup. */
export function startStt() {
  if (debugKeep()) console.warn('stt: STT_DEBUG_KEEP_AUDIO=1: admins’ dictation recordings are kept in DATA_DIR/stt-debug/ for 24 hours')
  const c = sttConfig()
  if (!c) return
  ensureModel(c).then(
    () => console.log(`stt: ${c.model} ready`),
    (e: Error) => console.warn(`stt: ${e.message}; trying again on the first recording`),
  )
}

// --- Taking turns ---------------------------------------------------------------------------

let active = 0
const waiting: (() => void)[] = []

/** Runs `fn` when a slot is free; waits up to QUEUE_MS for one, then says busy. */
export async function inTurn<T>(fn: () => Promise<T>, wait = QUEUE_MS): Promise<T> {
  if (active >= concurrency()) {
    await new Promise<void>((resolve, reject) => {
      const go = () => {
        clearTimeout(timer)
        resolve()
      }
      const timer = setTimeout(() => {
        const i = waiting.indexOf(go)
        if (i >= 0) waiting.splice(i, 1)
        reject(new HttpError(503, 'Dictation is busy: try again in a moment'))
      }, wait)
      waiting.push(go)
    })
  } else active++
  try {
    return await fn()
  } finally {
    const next = waiting.shift()
    if (next) next() // the slot passes on
    else active--
  }
}

// --- Writing it down ------------------------------------------------------------------------

/** A language code from what the server said (a code, or a name like "dutch"). */
function languageOf(v: unknown): string | null {
  if (typeof v !== 'string' || !v) return null
  const s = v.trim().toLowerCase()
  if (Object.hasOwn(WHISPER_LANGUAGES, s)) return s
  return Object.entries(WHISPER_LANGUAGES).find(([, name]) => name.toLowerCase() === s)?.[0] ?? null
}

export async function transcribeSelfHosted(c: SttConfig, audio: Buffer, mime: string, ext: string, opts: { prompt: string; hotwords: string; language: string }): Promise<{ text: string; language: string | null }> {
  await ensureModel(c).catch((e: Error) => {
    throw new HttpError(502, e.message)
  })
  const form = new FormData()
  form.append('file', new Blob([new Uint8Array(audio)], { type: mime }), `dictation.${ext}`)
  form.append('model', c.model)
  form.append('response_format', 'verbose_json')
  if (opts.prompt) form.append('prompt', opts.prompt)
  if (c.hotwords && opts.hotwords) form.append('hotwords', opts.hotwords)
  if (opts.language) form.append('language', opts.language)
  const r = await fetch(`${c.url}/v1/audio/transcriptions`, { method: 'POST', headers: auth(c), body: form, signal: AbortSignal.timeout(TIMEOUT_MS) }).catch((e: Error) => {
    throw new HttpError(502, e.name === 'TimeoutError' ? 'Writing it down took too long' : 'The speech-to-text server did not answer')
  })
  if (r.status === 404) ready.delete(`${c.url} ${c.model}`)
  if (!r.ok) throw new HttpError(502, `The speech-to-text server could not write it down (${r.status})`)
  const out = (await r.json().catch(() => null)) as { text?: unknown; language?: unknown } | null
  return { text: typeof out?.text === 'string' ? out.text.slice(0, 20_000) : '', language: languageOf(out?.language) }
}

// --- Debugging: keeping recordings (off unless STT_DEBUG_KEEP_AUDIO=1, admins only) ----------

let lastSweep = 0
export function keepForDebug(user: User, audio: Buffer, ext: string) {
  if (!debugKeep() || !user.admin) return
  try {
    const dir = join(dataDir(), 'stt-debug')
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    writeFileSync(join(dir, `${Date.now()}-${user.id}.${ext}`), audio, { mode: 0o600 })
    if (Date.now() - lastSweep > 3600_000) {
      lastSweep = Date.now()
      for (const f of readdirSync(dir)) {
        const p = join(dir, f)
        if (Date.now() - statSync(p).mtimeMs > DEBUG_KEEP_MS) rmSync(p, { force: true })
      }
    }
  } catch (e) {
    console.warn('stt: could not keep the recording:', (e as Error).message)
  }
}
