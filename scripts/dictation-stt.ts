// Dictation against a real speech-to-text server (Speaches), through the real MvL OS server: the
// committed clip (scripts/fixtures/dictation/clip.wav, "Please deploy Net Bird on Hetzner today.")
// goes to POST /api/agents/transcribe with a vocabulary of NetBird and Hetzner, and must come back
// with both spelled right. Prints how long it took (the first call includes fetching the model).
//
//   STT_TEST_URL=http://127.0.0.1:8000 [STT_TEST_MODEL=Systran/faster-whisper-small] node scripts/dictation-stt.ts
//   (pnpm check:dictation-stt; skipped without STT_TEST_URL)
//
// A local Speaches for this:
//   docker run -d --name stt -p 127.0.0.1:8000:8000 -e WHISPER__INFERENCE_DEVICE=cpu \
//     -e WHISPER__COMPUTE_TYPE=int8 ghcr.io/speaches-ai/speaches:0.8.3-cpu

import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { Server, check, finish } from './empires-harness.ts'
import { asPage } from './as-page.ts'

const URL_ = process.env.STT_TEST_URL
if (!URL_) {
  console.log('skipped: set STT_TEST_URL to a Speaches server (see the top of scripts/dictation-stt.ts)')
  process.exit(0)
}
const MODEL = process.env.STT_TEST_MODEL || 'Systran/faster-whisper-small'
const server = new Server({ STT_URL: URL_, STT_MODEL: MODEL, GITHUB_CLIENT_ID: 'x', GITHUB_CLIENT_SECRET: 'x' })
process.env.DATA_DIR = server.data
const { database, encrypt, sha256 } = await import('../server/db.ts')
const now = Date.now()
const sid = randomBytes(24).toString('hex')
database().prepare('INSERT INTO users (id, github_id, login, github_token, created_at, updated_at) VALUES (1, 1, ?, ?, ?, ?)').run('stt-check', encrypt('none'), now, now)
database().prepare('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, 1, ?, ?)').run(sha256(sid), now, now + 86400_000)
await server.start()
const call = async (method: string, path: string, body?: unknown) => {
  const r = await fetch(`${server.origin}${path}`, { method, headers: { Cookie: `mvlos_sid=${sid}`, ...(await asPage(sid)), 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: r.status, body: (await r.json().catch(() => null)) as any }
}
try {
  const info = await call('GET', '/api/agents/transcribe')
  check('the self-hosted backend is offered', info.body?.available === true && info.body?.backend === 'self-hosted')
  for (const term of ['NetBird', 'Hetzner']) check(`term ${term} added`, (await call('POST', '/api/agents/dictation/terms', { term })).status === 200)
  const audio = readFileSync(new URL('./fixtures/dictation/clip.wav', import.meta.url)).toString('base64')
  const times: number[] = []
  let last: any = null
  for (let i = 0; i < 3; i++) {
    const t0 = performance.now()
    const r = await call('POST', '/api/agents/transcribe', { audio, mime: 'audio/wav' })
    times.push(performance.now() - t0)
    last = r.body
    check(`transcription ${i + 1} answered (${r.status})`, r.status === 200)
  }
  console.log(`transcript: ${JSON.stringify(last?.text)} (language ${last?.language}, corrections ${JSON.stringify(last?.corrections)})`)
  console.log(`latency for a ${(readFileSync(new URL('./fixtures/dictation/clip.wav', import.meta.url)).length / 32000).toFixed(1)} s clip with ${MODEL}: first ${Math.round(times[0])} ms (includes fetching the model), then ${times.slice(1).map((t) => Math.round(t)).join(' ms, ')} ms`)
  check('the transcript spells NetBird and Hetzner', /NetBird/.test(last?.text ?? '') && /Hetzner/.test(last?.text ?? ''))
  check('the language was detected as English', last?.language === 'en')
} finally {
  await server.stop()
}
finish()
