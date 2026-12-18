import type { IncomingMessage, ServerResponse } from 'node:http'
import type { User } from './auth.ts'
import { HttpError, json, readJson } from './http.ts'
import { openaiChatAccess as access } from './agentOpenAI.ts'
import { privateFetch as fetch } from './privateRequest.ts'
import { readState } from './state.ts'
import { bumpTerms, listTerms } from './dictationTerms.ts'
import { inTurn, keepForDebug, sttConfig, transcribeSelfHosted } from './stt.ts'
import { buildPrompt, correctTranscript, whisperLanguage } from '../src/data/vocabulary.ts'

// Dictation that the server writes down: the page records the microphone and sends the recording
// here. The backend, in order:
//   1. self-hosted speech-to-text (server/stt.ts; STT_URL or Settings → Users), for every signed-in
//      account: the audio stays on our servers;
//   2. OpenAI's transcription API with the account's own OpenAI API key (Settings → Agents →
//      Images), which never leaves the server;
//   3. neither: unavailable (the page falls back to the browser's own speech recognition).
// Either way the account's vocabulary (server/dictationTerms.ts) goes along as Whisper's prompt
// (and hotwords, self-hosted), and the transcript is corrected with it (src/data/vocabulary.ts).
// One recording at a time per account, at most MAX_BYTES (about two minutes; the page stops
// recording there too, src/data/dictation.ts). Audio is held in memory only, never written to disk
// (except STT_DEBUG_KEEP_AUDIO, server/stt.ts). OPENAI_URL points at a stand-in for tests.
//
//   GET  /api/agents/transcribe  { available, backend: 'self-hosted' | 'openai' | null }
//   POST /api/agents/transcribe  { audio: base64, mime, language? }
//        → { text, corrections: [{ from, to, termId, kind }], language, backend }

const MAX_BYTES = 10 * 1024 * 1024
const MODEL = process.env.OPENAI_TRANSCRIBE_MODEL || 'gpt-4o-mini-transcribe'
/** The recordings browsers make, and the file name the backend wants to see for each. */
const TYPES: Record<string, string> = { 'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'mp4', 'audio/x-m4a': 'm4a', 'audio/aac': 'aac', 'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav' }
const busy = new Set<number>()

export type Backend = 'self-hosted' | 'openai'
export const backendFor = (user: User): Backend | null => (sttConfig() ? 'self-hosted' : access.apiKey(user) ? 'openai' : null)

/** The account's default dictation language (Settings → Agents → Dictation), checked against Whisper's: '' detects it. */
export function defaultLanguage(user: User): string {
  const v = readState(user).agents?.value as { dictationLanguage?: unknown } | undefined
  return whisperLanguage(v?.dictationLanguage)
}

export async function handleTranscribeApi(req: IncomingMessage, res: ServerResponse, method: string, user: User): Promise<boolean> {
  if (method === 'GET' || method === 'HEAD') {
    const backend = backendFor(user)
    return json(res, 200, { available: !!backend, backend }), true
  }
  if (method !== 'POST') return false
  const backend = backendFor(user)
  if (!backend) throw new HttpError(409, 'Dictation here needs an OpenAI API key: add one in Settings → Agents → Images')
  if (busy.has(user.id)) throw new HttpError(429, 'Still writing down the last recording')
  busy.add(user.id)
  try {
    const body = await readJson<{ audio?: unknown; mime?: unknown; language?: unknown }>(req, Math.ceil((MAX_BYTES * 4) / 3) + 4096)
    if (typeof body.audio !== 'string' || !body.audio) throw new HttpError(400, 'No recording')
    const mime = typeof body.mime === 'string' ? body.mime.split(';')[0].trim().toLowerCase() : ''
    const ext = TYPES[mime]
    if (!ext) throw new HttpError(415, 'Unsupported recording type')
    const audio = Buffer.from(body.audio, 'base64')
    if (!audio.length) throw new HttpError(400, 'Empty recording')
    if (audio.length > MAX_BYTES) throw new HttpError(413, 'Recording too long')
    const language = whisperLanguage(body.language) || defaultLanguage(user)
    const terms = listTerms(user)
    const stt = sttConfig()
    const { prompt, hotwords } = buildPrompt(terms, Date.now(), { hotwords: backend === 'self-hosted' && !!stt?.hotwords })
    let out: { text: string; language: string | null }
    if (backend === 'self-hosted' && stt) {
      keepForDebug(user, audio, ext)
      out = await inTurn(() => transcribeSelfHosted(stt, audio, mime, ext, { prompt, hotwords, language }))
    } else out = await openai(user, audio, mime, ext, prompt, language)
    const fixed = correctTranscript(out.text.trim(), terms)
    if (fixed.corrections.length) bumpTerms(user, fixed.corrections.map((c) => c.termId))
    return json(res, 200, { text: fixed.text, corrections: fixed.corrections, language: out.language ?? (language || null), backend }), true
  } finally {
    busy.delete(user.id)
  }
}

async function openai(user: User, audio: Buffer, mime: string, ext: string, prompt: string, language: string): Promise<{ text: string; language: string | null }> {
  const key = access.apiKey(user)
  if (!key) throw new HttpError(409, 'Dictation here needs an OpenAI API key: add one in Settings → Agents → Images')
  const form = new FormData()
  form.append('file', new Blob([new Uint8Array(audio)], { type: mime }), `dictation.${ext}`)
  form.append('model', MODEL)
  if (prompt) form.append('prompt', prompt)
  if (language) form.append('language', language)
  const answer = await fetch(`${access.openaiUrl()}/v1/audio/transcriptions`, { method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: form, signal: AbortSignal.timeout(90_000) }).catch(() => {
    throw new HttpError(502, 'OpenAI did not answer')
  })
  if (answer.status === 401 || answer.status === 403) throw new HttpError(409, 'OpenAI refused the API key: set it again in Settings → Agents → Images')
  if (!answer.ok) throw new HttpError(502, `OpenAI could not write it down (${answer.status})`)
  const out = (await answer.json().catch(() => null)) as { text?: unknown } | null
  return { text: typeof out?.text === 'string' ? out.text.slice(0, 20_000) : '', language: null }
}
