// The stand-in world for trying the desktop app (desktop/test/run.sh): the real server
// (server/index.ts, with the built dist/) at https://mvl.test, artifacts at https://artifacts.test,
// another site at https://other.test, and fake GitHub, Claude and speech-to-text. Fake data only.
//
//   node desktop/test/server.ts <folder with cert.pem and key.pem>     (from the repository's root)

import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { createServer, request, type ServerResponse } from 'node:http'
import { createServer as createTls } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const json = (res: ServerResponse, body: unknown) => void res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const FENCE = '```'
const ANSWERS: Record<string, string> = {
  code: `Here is a function:\n\n${FENCE}ts\nexport function add(a: number, b: number): number {\n  // both are numbers\n  return a + b\n}\n${FENCE}\n\nAnd [another site](https://other.test/page) with \`inline\` code.\n`,
  visual: `A chart:\n\n${FENCE}visual\n{"type":"chart","chart":"bar","title":"Hours","data":[{"label":"Mon","value":3},{"label":"Tue","value":5},{"label":"Wed","value":2}],"unit":"h"}\n${FENCE}\n\nAnd the steps:\n\n${FENCE}visual\n{"type":"flow","direction":"right","nodes":[{"id":"a","label":"Start"},{"id":"b","label":"OK?","shape":"diamond"},{"id":"c","label":"Done"}],"edges":["a -> b","b -> c"]}\n${FENCE}\n`,
  long: Array.from({ length: 250 }, (_, i) => `### Part ${i + 1}\n\nA paragraph with **bold** words, some \`code\` and a list to give the page something to lay out.\n\n- one\n- two\n- three\n\n${i % 10 ? '' : `${FENCE}js\nconst part = ${i + 1}\nconsole.log(part)\n${FENCE}\n`}`).join('\n'),
}

/** GitHub, Claude's API and speech-to-text, on one port. */
const fakes = createServer(async (req, res) => {
  const url = new URL(req.url!, 'http://x')
  const body = await new Promise<Buffer>((r) => {
    const parts: Buffer[] = []
    req.on('data', (d) => parts.push(d)).on('end', () => r(Buffer.concat(parts)))
  })
  if (url.pathname === '/login/oauth/authorize') {
    const back = new URL(url.searchParams.get('redirect_uri')!)
    back.search = String(new URLSearchParams({ code: 'fake', state: url.searchParams.get('state')! }))
    return void res.writeHead(302, { Location: String(back) }).end()
  }
  if (url.pathname === '/login/oauth/access_token') return json(res, { access_token: 'fake', scope: 'read:user', token_type: 'bearer' })
  if (url.pathname === '/user') return json(res, { id: 1, login: 'tester', name: 'Test Person', avatar_url: '' })
  if (url.pathname === '/v1/audio/transcriptions') {
    console.log(`dictation: ${body.length} bytes, ${/filename="([^"]+)"/.exec(body.toString('latin1'))?.[1]}`)
    return json(res, { text: 'words from the microphone' })
  }
  // Speaches is asked to fetch its model first.
  if (url.pathname.startsWith('/v1/models/')) return json(res, {})
  if (url.pathname === '/v1/models')
    return json(res, {
      data: ['claude-opus-9', 'claude-haiku-9'].map((id) => ({ id, display_name: id, max_input_tokens: 200_000, max_tokens: 32_000, capabilities: { image_input: { supported: true }, thinking: { supported: false }, effort: { supported: false } } })),
      has_more: false,
    })
  if (url.pathname !== '/v1/messages') return void res.writeHead(404).end()
  const ask = JSON.parse(String(body)) as { system?: { text: string }[]; messages: { role: string; content: { type: string; text?: string }[] }[] }
  const question = (ask.messages.at(-1)?.content ?? []).map((c) => c.text ?? `[${c.type}]`).join(' ')
  const title = /title of a chat thread/i.test(ask.system?.[0]?.text.slice(0, 200) ?? '')
  const kind = Object.keys(ANSWERS).find((k) => question.includes(`SHOW ${k}`))
  const text = title ? '{"title":"A test thread"}' : kind ? ANSWERS[kind] : `You said: ${question.slice(0, 200)}. This is a streamed answer, one word at a time, so there is something to watch.`
  if (question.includes('LATER')) await sleep(4000)
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  const event = (e: Record<string, unknown>) => res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`)
  event({ type: 'message_start', message: { id: 'msg', role: 'assistant', content: [], usage: { input_tokens: 100, output_tokens: 1 } } })
  event({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
  const words = text.match(/\S+\s*/g) ?? []
  const step = kind === 'long' ? 20 : 1
  for (let i = 0; i < words.length; i += step) {
    event({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: words.slice(i, i + step).join('') } })
    if (!title) await sleep(15)
  }
  event({ type: 'content_block_stop', index: 0 })
  event({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 50 } })
  event({ type: 'message_stop' })
  res.end()
}).listen(8901, '127.0.0.1')

const FAKE = 'http://127.0.0.1:8901'
spawn(process.execPath, ['server/index.ts'], {
  stdio: 'inherit',
  env: {
    ...process.env,
    PORT: '8900', DATA_DIR: mkdtempSync(join(tmpdir(), 'mvl-desktop-')), NODE_ENV: 'production', MC_WATCH: 'off', NOTIFY_WATCH: 'off',
    PUBLIC_URL: 'https://mvl.test', ARTIFACTS_ORIGIN: 'https://artifacts.test',
    GITHUB_CLIENT_ID: 'x', GITHUB_CLIENT_SECRET: 'x', GITHUB_WEB_URL: FAKE, GITHUB_API_URL: FAKE, ADMIN_GITHUB_IDS: '1',
    ANTHROPIC_URL: FAKE, ANTHROPIC_API_KEY: 'fake', STT_URL: FAKE,
  },
})

const certs = process.argv[2]
createTls({ cert: readFileSync(join(certs, 'cert.pem')), key: readFileSync(join(certs, 'key.pem')) }, (req, res) => {
  const host = req.headers.host ?? ''
  if (host === 'other.test') {
    console.log(`other.test: ${req.url}`)
    if (req.url === '/to-agents') return void res.writeHead(302, { Location: 'https://mvl.test/agents' }).end()
    return void res.writeHead(200, { 'Content-Type': 'text/html' }).end('<title>Other site</title><h1>Another site</h1>')
  }
  // Artifacts and the site: the real server, which tells them apart by Host.
  const up = request({ host: '127.0.0.1', port: 8900, method: req.method, path: req.url, headers: { ...req.headers, 'x-forwarded-proto': 'https', 'x-forwarded-for': '127.0.0.1' } }, (r) => {
    res.writeHead(r.statusCode!, r.headers)
    r.pipe(res)
  })
  up.on('error', () => res.destroy())
  res.on('close', () => up.destroy())
  req.pipe(up)
}).listen(443)
