import type { IncomingMessage, ServerResponse } from 'node:http'
import type { User } from './auth.ts'
import { HttpError, json, readJson } from './http.ts'
import { openaiChatAccess as access } from './agentOpenAI.ts'
import { privateFetch as fetch } from './privateRequest.ts'
import { readState } from './state.ts'
import { bumpTerms, listTerms } from './dictationTerms.ts'
import { speechConfigured, speechHealth, transcribeFile } from './speech.ts'
import { inTurn, keepForDebug, sttConfig, transcribeSelfHosted } from './stt.ts'
import { buildPrompt, correctTranscript, whisperLanguage } from '../src/data/vocabulary.ts'

// Dictation that the server writes down: the page records the microphone and sends the recording
// here. The backend, in order:
//   1. the speech service of voice calls (server/speech.ts; SPEECH_SOCKET), for the languages its
//      models know, or when the language is detected: fast, and the audio stays on our servers. It
//      takes no words as a hint. Not there, busy or failing: the next one, for this recording;
//   2. self-hosted Whisper (server/stt.ts; STT_URL or Settings → Users), for every language: the audio
//      stays on our servers here too;
//   3. OpenAI's transcription API with the account's own OpenAI API key (Settings → Agents →
//      Images), which never leaves the server;
//   4. none: unavailable (the page falls back to the browser's own speech recognition).
// The account's vocabulary (server/dictationTerms.ts) goes along to 2 and 3 as Whisper's prompt (and
// hotwords, self-hosted), and every transcript is corrected with it (src/data/vocabulary.ts).
// One recording at a time per account, at most MAX_BYTES (about two minutes; the page stops
// recording there too, src/data/dictation.ts). Audio is held in memory only, never written to disk
// (except STT_DEBUG_KEEP_AUDIO, server/stt.ts). OPENAI_URL points at a stand-in for tests.
//
//   GET  /api/agents/transcribe  { available, backend: 'speech' | 'self-hosted' | 'openai' | null }
//   POST /api/agents/transcribe  { audio: base64, mime, language? }
//        → { text, corrections: [{ from, to, termId, kind }], language, backend }

const MAX_BYTES = 10 * 1024 * 1024
const MODEL = process.env.OPENAI_TRANSCRIBE_MODEL || 'gpt-4o-mini-transcribe'
/** The recordings browsers make, and the file name the backend wants to see for each. */
const TYPES: Record<string, string> = { 'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'mp4', 'audio/x-m4a': 'm4a', 'audio/aac': 'aac', 'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav' }
const busy = new Set<number>()

export type Backend = 'speech' | 'self-hosted' | 'openai'

/**
 * What the speech service writes down: Parakeet TDT 0.6b v3's 25 European languages, and SenseVoice's
 * Japanese, Chinese, Cantonese and Korean. As Whisper names them; '' finds out which it is.
 */
export const SPEECH_LANGUAGES: ReadonlySet<string> = new Set(['', ...'bg hr cs da nl en et fi fr de el hu it lv lt mt pl pt ro ru sk sl es sv uk'.split(' '), ...'ja zh yue ko'.split(' ')])

/** Whether it answers and has its models, looked at now and then: a page asks before it records. */
let looked: { at: number; ok: Promise<boolean> } | null = null
function speechThere(): Promise<boolean> {
  if (!speechConfigured()) return Promise.resolve(false)
  if (!looked || Date.now() - looked.at > 15_000) looked = { at: Date.now(), ok: speechHealth().then((h) => h.ok && !h.missing, () => false) }
  return looked.ok
}

/** What can write this account's recordings down, in the order it is tried. */
async function backendsFor(user: User, language: string): Promise<Backend[]> {
  return [...(SPEECH_LANGUAGES.has(language) && (await speechThere()) ? ['speech' as const] : []), ...(sttConfig() ? ['self-hosted' as const] : []), ...(access.apiKey(user) ? ['openai' as const] : [])]
}

/** The account's default dictation language (Settings → Agents → Dictation), checked against Whisper's: '' detects it. */
export function defaultLanguage(user: User): string {
  const v = readState(user).agents?.value as { dictationLanguage?: unknown } | undefined
  return whisperLanguage(v?.dictationLanguage)
}

export async function handleTranscribeApi(req: IncomingMessage, res: ServerResponse, method: string, user: User): Promise<boolean> {
  if (method === 'GET' || method === 'HEAD') {
    // `?language=`: the one just picked in Settings, which may not have reached the account's settings yet.
    const asked = new URL(req.url ?? '/', 'http://localhost').searchParams.get('language')
    const backend = (await backendsFor(user, asked === null ? defaultLanguage(user) : whisperLanguage(asked)))[0] ?? null
    return json(res, 200, { available: !!backend, backend }), true
  }
  if (method !== 'POST') return false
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
    const backends = await backendsFor(user, language)
    if (!backends.length) throw new HttpError(409, speechConfigured() && SPEECH_LANGUAGES.has(language) ? 'Dictation is not available now: the speech service does not answer' : 'Dictation here needs an OpenAI API key: add one in Settings → Agents → Images')
    const terms = listTerms(user)
    let backend = backends[0]
    let out: { text: string; language: string | null } | null = null
    if (backend !== 'openai') keepForDebug(user, audio, ext)
    if (backend === 'speech') {
      try {
        const heard = await transcribeFile(audio, language)
        out = { text: heard.text, language: heard.language || null }
      } catch (e) {
        if (backends.length === 1) throw e
        looked = null
        backend = backends[1]
      }
    }
    if (!out) {
      const stt = backend === 'self-hosted' ? sttConfig() : null
      const { prompt, hotwords } = buildPrompt(terms, Date.now(), { hotwords: !!stt?.hotwords })
      out = stt ? await inTurn(() => transcribeSelfHosted(stt, audio, mime, ext, { prompt, hotwords, language })) : await openai(user, audio, mime, ext, prompt, language)
    }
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
