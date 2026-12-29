// The speech service for real (speech/, README "Voice calls"): it reads sentences aloud and writes its own
// voice down again, in every voice and language, and says how long that takes. Skipped without
// SPEECH_TEST_SOCKET, the socket of a running service with its models:
//
//   SPEECH_TEST_SOCKET=/run/user/1000/mvlos-voice/speech.sock pnpm check:speech
//   [STT_TEST_URL=http://127.0.0.1:8000]   also dictates to Whisper (see scripts/dictation-stt.ts), and compares
//   [SPEECH_TEST_CLIPS=<folder of .wav>]   writes these down too (what they say is printed: your own terminal only)
//
// Checks: each voice in Dutch, English and Japanese is understood; Dutch and English are not taken for
// Japanese; a sentence that is stopped makes room for the next at once; a second call is refused; dictation
// goes on while a call listens, and lets it go first; names from a vocabulary. Exits 1 on any failure.

import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { openCall, RATE_IN, RATE_OUT, speak, speechHealth, transcribe, transcribeFile } from '../server/speech.ts'
import { CALL_VOICES, type CallLanguage, type CallVoice } from '../src/data/callPrefs.ts'
import { buildPrompt, correctTranscript, type Term } from '../src/data/vocabulary.ts'

if (!process.env.SPEECH_TEST_SOCKET) {
  console.log('skipped: set SPEECH_TEST_SOCKET to the socket of a running speech service (see the top of scripts/speech-check.ts)')
  process.exit(0)
}
process.env.SPEECH_SOCKET = process.env.SPEECH_TEST_SOCKET
let failed = 0
const check = (what: string, ok: boolean, extra?: unknown) => {
  console.log(ok ? 'PASS' : 'FAIL', what, ok || extra === undefined ? '' : JSON.stringify(extra).slice(0, 500))
  if (!ok) failed++
}
const since = (t: number) => Math.round(performance.now() - t)
const median = (l: number[]) => [...l].sort((a, b) => a - b)[Math.floor(l.length / 2)]

/** 16-bit mono at one rate, at another. */
function resample(pcm: Buffer, from: number, to: number): Buffer {
  const n = Math.floor(((pcm.length / 2) * to) / from)
  const out = Buffer.alloc(n * 2)
  const at = (i: number) => (i * 2 + 1 < pcm.length ? pcm.readInt16LE(i * 2) : 0)
  for (let i = 0; i < n; i++) {
    const x = (i * from) / to
    const a = Math.floor(x)
    // Averaged over the samples it stands for, as the page does.
    const b = Math.max(a + 1, Math.floor(x + from / to))
    let sum = 0
    for (let k = a; k < b; k++) sum += at(k)
    out.writeInt16LE(Math.round(sum / (b - a)), i * 2)
  }
  return out
}
const wavOf = (pcm: Buffer, rate: number) => {
  const h = Buffer.alloc(44)
  h.write('RIFF', 0, 'latin1'), h.writeUInt32LE(36 + pcm.length, 4), h.write('WAVEfmt ', 8, 'latin1'), h.writeUInt32LE(16, 16), h.writeUInt16LE(1, 20), h.writeUInt16LE(1, 22)
  h.writeUInt32LE(rate, 24), h.writeUInt32LE(rate * 2, 28), h.writeUInt16LE(2, 32), h.writeUInt16LE(16, 34), h.write('data', 36, 'latin1'), h.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([h, pcm])
}
const say = async (text: string, language: CallLanguage, voice: CallVoice) => {
  const t = performance.now()
  let first = 0
  const parts: Buffer[] = []
  for await (const p of speak(text, language, voice)) (first ||= since(t)), parts.push(p)
  const pcm = Buffer.concat(parts)
  return { pcm, first, all: since(t), seconds: pcm.length / 2 / RATE_OUT }
}
const plain = (s: string) => s.toLowerCase().normalize('NFD').replace(/[^\p{L}\p{N}]/gu, '')
/** How much of two texts is the same, by pairs of letters (0 to 1). */
const alike = (a: string, b: string) => {
  const pairs = (s: string) => Array.from({ length: Math.max(1, s.length - 1) }, (_, i) => s.slice(i, i + 2))
  const x = pairs(plain(a))
  const y = pairs(plain(b))
  const both = x.filter((p) => { const i = y.indexOf(p); return i >= 0 && y.splice(i, 1) }).length
  return (2 * both) / (x.length + pairs(plain(b)).length)
}

const TEXTS: Record<CallLanguage, string> = {
  nl: 'Je hebt morgen drie afspraken, en de eerste is om tien uur in Utrecht.',
  en: 'You have three meetings tomorrow, and the first one is at ten in the morning.',
  ja: '明日は予定が三つあります。最初は十時からです。',
}

const before = await speechHealth()
check('it answers, with all its models', before.ok && !before.missing, before)
const t0 = performance.now()
const call = await openCall('jane', new AbortController().signal, () => check('the call stays', false))
console.log(`     models loaded in ${since(t0)} ms (${before.loaded.length ? 'some were there' : 'from nothing'})`)
await openCall('jane', new AbortController().signal, () => {}).then(
  (c) => (c.end(), check('a second call is refused', false)),
  (e: Error & { status?: number }) => check('a second call is refused', e.status === 409, e.message),
)
await say('はい。', 'ja', 'jane')

const firsts: Record<string, number[]> = { nl: [], en: [], ja: [] }
const hears: number[] = []
for (const { id } of CALL_VOICES)
  for (const [language, text] of Object.entries(TEXTS) as [CallLanguage, string][]) {
    const s = await say(text, language, id)
    firsts[language].push(s.first)
    const t = performance.now()
    const h = await transcribe(resample(s.pcm, RATE_OUT, RATE_IN))
    hears.push(since(t))
    check(`${id} in ${language}: understood (${s.seconds.toFixed(1)} s, first sound ${s.first} ms, all ${s.all} ms, written down in ${hears.at(-1)} ms)`, alike(h.text, text) > 0.75 && (h.language === 'ja') === (language === 'ja'), h)
  }
for (const [l, v] of Object.entries(firsts)) console.log(`     first sound in ${l}: median ${median(v)} ms`)
console.log(`     writing down 4 to 6 s: median ${median(hears)} ms`)

{
  const stop = new AbortController()
  setTimeout(() => stop.abort(), 250)
  const t = performance.now()
  await (async () => { for await (const _ of speak(`${TEXTS.en} ${TEXTS.en}`, 'en', 'jane', stop.signal)); })().catch(() => {})
  const cut = since(t)
  const s = await say('Yes, of course.', 'en', 'jane')
  check(`a sentence that is stopped makes room at once (stopped after ${cut} ms, the next sounds after ${s.first} ms)`, cut < 400 && s.first < 400)
}

{
  const long = Buffer.concat(await Promise.all([0, 1, 2, 3, 4, 5, 6, 7].map(async (i) => resample((await say(i % 2 ? TEXTS.en : TEXTS.nl, i % 2 ? 'en' : 'nl', 'george')).pcm, RATE_OUT, RATE_IN))))
  const short = resample((await say(TEXTS.en, 'en', 'eve')).pcm, RATE_OUT, RATE_IN)
  const t = performance.now()
  let done = 0
  const file = transcribeFile(wavOf(long, RATE_IN), '').then((h) => ((done = since(t)), h))
  await new Promise((r) => setTimeout(r, 100))
  const t2 = performance.now()
  const h = await transcribe(short)
  const waited = since(t2)
  const f = await file
  check(`dictating ${Math.round(long.length / 2 / RATE_IN)} s (${done} ms) during a call: the call's words are there after ${waited} ms`, alike(h.text, TEXTS.en) > 0.75 && waited < 2000 && /Utrecht/.test(f.text) && /meetings/.test(f.text), [h, f.text.slice(0, 200)])
}

// --- dictation, against Whisper --------------------------------------------------------------------------
const term = (id: number, t: string, variants: string[] = []) => ({ id, term: t, variants, source: 'manual', useCount: 0, lastUsed: null, origin: null }) as unknown as Term
const TERMS = ['NetBird', 'Hetzner', 'Savuvo', 'Boltwarden', 'Omarchy', 'Kubernetes'].map((t, i) => term(i + 1, t, t === 'NetBird' ? ['net bird'] : []))
const whisper = process.env.STT_TEST_URL?.replace(/\/+$/, '')
const MODEL = process.env.STT_TEST_MODEL || 'Systran/faster-whisper-small'
const byWhisper = async (wav: Buffer, language: string) => {
  const { prompt, hotwords } = buildPrompt(TERMS, Date.now(), { hotwords: true })
  const form = new FormData()
  form.append('file', new Blob([new Uint8Array(wav)], { type: 'audio/wav' }), 'a.wav')
  for (const [k, v] of Object.entries({ model: MODEL, response_format: 'verbose_json', prompt, hotwords, ...(language ? { language } : {}) })) form.append(k, v)
  const r = await fetch(`${whisper}/v1/audio/transcriptions`, { method: 'POST', body: form })
  return ((await r.json()) as { text: string }).text.trim()
}
const NAMED: [string, CallLanguage, CallVoice][] = [
  ['Please deploy NetBird on Hetzner today.', 'en', 'eve'],
  ['Can you check whether Savuvo and Boltwarden still build on Omarchy?', 'en', 'michael'],
  ['Zet NetBird op de server van Hetzner en herstart Kubernetes.', 'nl', 'daan'],
  ['Maak een afspraak met de tandarts voor volgende week dinsdag.', 'nl', 'anna'],
  ['明日の会議は十時からです。', 'ja', 'jane'],
]
console.log('\nDictation, with a vocabulary')
if (whisper) await fetch(`${whisper}/v1/models/${MODEL}`, { method: 'POST' }).then((r) => r.body?.cancel(), () => {})
const clips: [string, Buffer][] = [['the clip (“Please deploy Net Bird on Hetzner today.”)', readFileSync(new URL('./fixtures/dictation/clip.wav', import.meta.url))]]
for (const [text, language, voice] of NAMED) clips.push([`${voice}: “${text}”`, wavOf(resample((await say(text, language, voice)).pcm, RATE_OUT, RATE_IN), RATE_IN)])
if (process.env.SPEECH_TEST_CLIPS) for (const f of readdirSync(process.env.SPEECH_TEST_CLIPS).filter((x) => x.endsWith('.wav'))) clips.push([f, readFileSync(join(process.env.SPEECH_TEST_CLIPS, f))])
for (const [name, wav] of clips) {
  const t = performance.now()
  const raw = (await transcribeFile(wav, '')).text
  const ms = since(t)
  console.log(`  ${name}\n     service ${String(ms).padStart(5)} ms: ${correctTranscript(raw, TERMS).text}${correctTranscript(raw, TERMS).text === raw ? '' : `   (heard: ${raw})`}`)
  if (whisper) {
    const t2 = performance.now()
    const w = await byWhisper(wav, '')
    console.log(`     Whisper ${String(since(t2)).padStart(5)} ms: ${correctTranscript(w, TERMS).text}`)
  }
}

call.end()
await new Promise((r) => setTimeout(r, 300))
check('hanging up frees the place', (await speechHealth()).calls === 0)
console.log(failed ? `\n${failed} FAILED` : '\nall passed')
process.exit(failed ? 1 : 0)
