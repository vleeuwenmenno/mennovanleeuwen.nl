// Checks seafile_read's site side (server/agentSeafileFile.ts, its wiring in server/agents.ts) for
// PDFs and pictures (README "PDFs and pictures in Seafile"), with no Docker: a stand-in sidecar on a
// Unix socket speaks browser/server.ts's /pdf, scripts/mock-seafile.ts is the Seafile and a stand-in
// Ollama the models. The real reader in the real browser is scripts/browser-pdf.ts.
//
// 1. Page ranges, and what a file is by its first bytes.
// 2. Reading: text unchanged, PDFs by pages, cut ones say how to read on, pictures, sizes, the
//    messages for a password, damage, no browser and one that is too old; what comes back is bounded.
// 3. The copy kept to read on in: used for the same file, never for a changed one or after unlinking.
// 4. The hourly limit, the line of what waits, Stop, and unlinking while a PDF is read.
// 5. In a turn (the real server): a model that sees gets the page pictures, one that cannot what a
//    vision model read off them; and the same in a task run, within the task's folders.
//
//   node scripts/agents-seafile-pdf.ts
//
// Exits 1 on any failure.

import { randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { User } from '../server/auth.ts'
import { asPage } from './as-page.ts'
import { Server, fail, finish, ok as pass } from './empires-harness.ts'
import { MY_LIBRARY, putFile, startMockSeafile } from './mock-seafile.ts'
import { photo } from './pdf-fixtures.ts'

type J = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
const check = (name: string, good: boolean, detail?: unknown) => (good ? pass(name) : fail(`${name}${detail === undefined ? '' : ` — ${JSON.stringify(detail)?.slice(0, 1500)}`}`))
const sockets = mkdtempSync(join(tmpdir(), 'sp-'))
const socket = join(sockets, 'b.sock')

// --- the stand-in sidecar --------------------------------------------------------------------------

/** A "PDF" for it: the header, a zero byte, and what its pages hold as JSON. */
type Fake = { pages?: { text?: string; wanted?: boolean }[]; refused?: string; raw?: unknown }
const fake = (f: Fake) => Buffer.from(`%PDF-1.4\n\0${JSON.stringify(f)}`)
const JPEG = Buffer.from(await photo(16, 16, 3)).toString('base64')
const jobs: { ask: { ranges: [number, number | null][]; chars: number; pictures: number }; bytes: number }[] = []
let old = false
let hold: Promise<void> | null = null
const sidecar = createServer(async (req: IncomingMessage, res: ServerResponse) => {
  const chunks: Buffer[] = []
  for await (const c of req) chunks.push(c as Buffer)
  const answer = (status: number, v: unknown) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(v))
  const url = new URL(req.url ?? '/', 'http://x')
  if (url.pathname !== '/pdf' || old) return answer(404, { error: 'not found' })
  if (req.method === 'GET') return answer(200, { ok: true })
  const ask = JSON.parse(url.searchParams.get('ask')!) as (typeof jobs)[number]['ask']
  const body = Buffer.concat(chunks)
  jobs.push({ ask, bytes: body.length })
  if (hold) await hold
  const f = JSON.parse(body.subarray(body.indexOf(0) + 1).toString().replace(/\0+$/, '')) as Fake
  if (f.raw) return answer(200, f.raw)
  if (f.refused) return answer(200, { refused: f.refused })
  const pages = f.pages!
  const result = { pages: pages.length, read: [] as J[], pictures: [] as J[], stopped: '' }
  let chars = 0
  for (const [a, b] of ask.ranges) for (let n = a; n <= Math.min(b ?? pages.length, pages.length); n++) {
    const p = pages[n - 1]
    const text = p.text ?? ''
    if (result.read.length && (chars + text.length > ask.chars || (p.wanted && !text && result.pictures.length >= ask.pictures))) return answer(200, { result: { ...result, stopped: 'more' } })
    result.read.push({ page: n, text, wanted: !!p.wanted })
    chars += text.length
    if (p.wanted && result.pictures.length < ask.pictures) result.pictures.push({ page: n, data: JPEG, width: 16, height: 16 })
  }
  answer(200, { result })
})
await new Promise<void>((r) => sidecar.listen(socket, r))

// --- the stand-in Ollama ---------------------------------------------------------------------------

type Message = { role: string; content: string; images?: string[]; tool_name?: string }
type ChatBody = { model: string; messages: Message[]; stream?: boolean; tools?: { function: { name: string } }[] }
const SEES = 'pdf-vision'
const BLIND = 'pdf-blind'
const mains: ChatBody[] = []
const reads: ChatBody[] = []
const json = (res: ServerResponse, body: unknown) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))
const stream = (res: ServerResponse, model: string, message: J) => {
  res.writeHead(200, { 'Content-Type': 'application/x-ndjson' })
  res.write(`${JSON.stringify({ model, message: { role: 'assistant', content: '', ...message }, done: false })}\n`)
  res.end(`${JSON.stringify({ model, message: { role: 'assistant', content: '' }, done: true, prompt_eval_count: 100, eval_count: 10 })}\n`)
}
const ollama = createServer((req: IncomingMessage, res: ServerResponse) => {
  let raw = ''
  req.on('data', (d) => (raw += d))
  req.on('end', () => {
    const path = new URL(req.url ?? '/', 'http://x').pathname
    if (path === '/api/tags') return void json(res, { models: [{ name: SEES }, { name: BLIND }] })
    if (path === '/api/show') return void json(res, { capabilities: ['completion', 'tools', ...((JSON.parse(raw).model ?? JSON.parse(raw).name) === SEES ? ['vision'] : [])], model_info: { 'x.context_length': 131072 } })
    const body = JSON.parse(raw) as ChatBody
    if (body.stream === false) return void json(res, { model: body.model, message: { role: 'assistant', content: '{"title":"PDF check"}' }, done: true })
    if (/^You read (one page of a PDF|a picture file)/.test(body.messages[0]?.content ?? '')) {
      reads.push(body)
      return stream(res, body.model, { content: `TRANSCRIPT ${/Page \d+/.exec(body.messages[1].content)?.[0] ?? 'picture'}: valid until 2031` })
    }
    mains.push(body)
    // The file to read is named in the message: READ <path> [pages].
    const asked = /READ (\S+)(?: (\S+))?/.exec(body.messages.map((m) => (m.role === 'user' ? m.content : '')).join('\n'))
    if (asked && !body.messages.some((m) => m.role === 'tool')) return stream(res, body.model, { tool_calls: [{ function: { name: 'seafile_read', arguments: { library: 'My Library', path: asked[1], ...(asked[2] ? { pages: asked[2] } : {}) } } }] })
    if (body.tools?.some((t) => t.function.name === 'task_report')) return stream(res, body.model, { tool_calls: [{ function: { name: 'task_report', arguments: { report: true, reason: 'read', summary: 'DONE' } } }] })
    return stream(res, body.model, { content: 'ANSWER' })
  })
})
await new Promise<void>((r) => ollama.listen(0, '127.0.0.1', r))

const mock = await startMockSeafile()
const library = mock.repos.get(MY_LIBRARY)!
let downloads = 0
mock.server.on('request', (req: IncomingMessage) => { if (/^\/seafhttp\/files\//.test(req.url ?? '')) downloads++ })

const env = { OLLAMA_URL: `http://127.0.0.1:${(ollama.address() as { port: number }).port}`, OLLAMA_API_KEY: 'fake-key', GITHUB_CLIENT_ID: 'x', GITHUB_CLIENT_SECRET: 'x', ADMIN_GITHUB_IDS: '1', BROWSER_SOCKET: socket }
const server = new Server(env)
Object.assign(process.env, env, { DATA_DIR: server.data })
process.env.SESSION_SECRET ||= randomBytes(32).toString('hex')

try {
  const { database, encrypt, sha256 } = await import('../server/db.ts')
  const now = Date.now()
  database().prepare('INSERT INTO users (id, github_id, login, github_token, created_at, updated_at) VALUES (1, 1, ?, ?, ?, ?)').run('pdf-check', encrypt('none'), now, now)
  const link = () => database().prepare('INSERT INTO integrations (user_id, name, secret, created_at) VALUES (1, ?, ?, ?)').run('seafile', encrypt(JSON.stringify({ url: mock.base, username: 'check@example.com', token: 'mock-token', name: 'Check', version: '12' })), now)
  link()
  const user = { id: 1, githubId: 1, login: 'pdf-check', name: null, avatar: null, githubToken: 'none', githubScopes: [], admin: true } as User
  const { fileKind, FILE_LIMITS, pageRanges, pdfAnswer, readSeafileFile } = await import('../server/agentSeafileFile.ts')
  const { unlinkSeafile } = await import('../server/seafile.ts')
  const { setUserLimits, effectiveLimits } = await import('../server/limits.ts')
  const read = (path: string, pages?: unknown, signal = new AbortController().signal, chars = 16_000) => readSeafileFile(user, { repo: MY_LIBRARY, path, pages, chars }, signal)
  const pdf = async (path: string, pages?: unknown, chars?: number) => {
    const f = await read(path, pages, undefined, chars)
    if (f.kind !== 'pdf') throw new Error(`read as ${f.kind}`)
    return pdfAnswer(f, null) as { pdf: { pages: number; read: string; pictures?: number[] }; content: string; more?: string }
  }
  const refusal = (path: string, pages?: unknown) => read(path, pages).then((r) => `read as ${r.kind}`, (e: Error) => e.message)

  // --- 1. ranges and kinds --------------------------------------------------------------------------

  const same = (v: unknown, want: unknown) => JSON.stringify(pageRanges(v)) === JSON.stringify(want)
  check('Page ranges: one, a range, an open one, a list (sorted, merged), a number, none', same('3', [[3, 3]]) && same('2-6', [[2, 6]]) && same('7-', [[7, null]]) && same('9, 1-3,4', [[1, 4], [9, 9]]) && same('5-, 2', [[2, 2], [5, null]]) && same(4, [[4, 4]]) && same(undefined, [[1, null]]) && same('', [[1, null]]))
  check('…and nonsense is refused', ['0', '5-2', 'all', '1;2', {}, '-3', ',', Array.from({ length: 41 }, (_, i) => i * 2 + 1).join()].every((v) => { try { pageRanges(v); return false } catch { return true } }))
  const kind = (b: string | Buffer, name = 'x') => fileKind(Buffer.isBuffer(b) ? b : Buffer.from(b, 'latin1'), name)
  check('Kinds by content, whatever the name says', kind('%PDF-1.7', 'a.txt') === 'pdf' && kind('\n %PDF-1.7') === 'pdf' && kind('junk %PDF-1.7', 'a.pdf') === 'pdf' && kind(Buffer.from(JPEG, 'base64'), 'a.png') === 'image/jpeg' && kind('GIF89a..') === 'image/gif' && kind('RIFF\0\0\0\0WEBPVP8 ') === 'image/webp' && kind('\x89PNG\r\n\x1a\n') === 'image/png' && kind('\0\0\0\x18ftypheic') === 'heif')
  check('…and a text that mentions %PDF- is a text', kind('PDFs start with %PDF-1.7', 'notes.md') === 'text' && kind('plain', 'a.pdf') === 'text')
  const lock = JSON.parse(readFileSync('node_modules/pdfjs-dist/package.json', 'utf8')) as { version: string }
  check("The browser image's pdf.js is the version the site has", new RegExp(`^ARG PDFJS_VERSION=${lock.version.replaceAll('.', '\\.')}$`, 'm').test(readFileSync('browser/Dockerfile', 'utf8')), lock.version)

  // --- 2. reading -----------------------------------------------------------------------------------

  const text = (n: number, chars = 60) => `Page ${n} `.padEnd(chars, 'x')
  putFile(library, '/notes.md', '# Notes\nplain text, ünïcode')
  putFile(library, '/text.pdf', fake({ pages: [{ text: text(1) }, { text: text(2) }] }))
  putFile(library, '/scan.pdf', fake({ pages: Array.from({ length: 5 }, () => ({ wanted: true })) }))
  putFile(library, '/mixed.pdf', fake({ pages: [{ text: text(1) }, { text: text(2), wanted: true }, {}, ...Array.from({ length: 4 }, (_, i) => ({ text: text(i + 4), wanted: true }))] }))
  putFile(library, '/long.pdf', fake({ pages: Array.from({ length: 30 }, (_, i) => ({ text: text(i + 1, 3000) })) }))
  putFile(library, '/no-name', fake({ pages: [{ text: text(1) }] }))
  putFile(library, '/locked.pdf', fake({ refused: 'it has a password' }))
  putFile(library, '/damaged.pdf', fake({ refused: 'it could not be read as a PDF' }))
  putFile(library, '/blank.pdf', fake({ pages: [{}, {}] }))
  putFile(library, '/big.pdf', Buffer.concat([fake({ pages: [{ text: 'x' }] }), Buffer.alloc(FILE_LIMITS.pdf)]))
  putFile(library, '/named.pdf', Buffer.from([1, 0, 2, 3]))
  putFile(library, '/photo.jpg', Buffer.from(JPEG, 'base64'))
  putFile(library, '/huge.png', Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(FILE_LIMITS.picture)]))
  putFile(library, '/phone.heic', Buffer.from('\0\0\0\x18ftypheic\0\0\0\0', 'latin1'))
  putFile(library, '/program.bin', Buffer.from([0x7f, 0x45, 0, 0, 1]))
  putFile(library, '/big.txt', 'x'.repeat(FILE_LIMITS.text + 1))
  putFile(library, '/folder/inside.pdf', fake({ pages: [{ text: text(1) }] }))

  const notes = await read('/notes.md')
  check('A text file is its text, as before', notes.kind === 'text' && notes.text === '# Notes\nplain text, ünïcode' && !jobs.length)
  const t = await pdf('/text.pdf')
  check('A PDF is its text, page by page', t.pdf.pages === 2 && t.pdf.read === '1-2' && t.content === `[page 1]\n${text(1).trim()}\n\n[page 2]\n${text(2).trim()}` && !t.more, t)
  check('…also one whose name does not say so', (await pdf('/no-name')).pdf.read === '1')
  const s = await pdf('/scan.pdf')
  check('A scan: three pages as pictures, and how to read on', s.pdf.pictures?.join() === '1,2,3' && /pages "4-5" to read on/.test(s.more ?? '') && s.content.includes('[page 2: picture, 2 of those with this result]'), s)
  const m = await pdf('/mixed.pdf')
  check('A mix: all its text, three pictures, an empty page said, and how to see the others', m.pdf.read === '1-7' && m.pdf.pictures?.join() === '2,4,5' && m.content.includes('[page 3: empty]') && m.content.includes('[page 6: it has a picture or drawing that is not shown here]') && /pictures on pages 6-7.*pages "6-7"/.test(m.more ?? ''), m)
  check('…those pages by asking', (await pdf('/mixed.pdf', '6-7')).pdf.pictures?.join() === '6,7')
  const l = await pdf('/long.pdf', undefined, 16_000)
  check('A long one is cut at a page, and says how to read on', l.pdf.read === '1-5' && /pages "6-30"/.test(l.more ?? ''), l.more)
  check('…only within what was asked for', /pages "15, 20"/.test((await pdf('/long.pdf', '10-13, 15, 20', 12_000)).more ?? ''))
  check('A page it does not have', /has 2 pages: there is no page 9/.test(await refusal('/text.pdf', '9')))
  check('A password, damage and an empty PDF are said plainly', /has a password/.test(await refusal('/locked.pdf')) && /damaged/.test(await refusal('/damaged.pdf')) && /no text or pictures/.test(await refusal('/blank.pdf')))
  const before = jobs.length
  check('Too big: refused before it is sent anywhere', /over 25 MB/.test(await refusal('/big.pdf')) && jobs.length === before)
  check('A .pdf that is something else', /not a PDF, although/.test(await refusal('/named.pdf')))
  const picture = await read('/photo.jpg')
  check('A picture is given as it is', picture.kind === 'picture' && picture.mime === 'image/jpeg' && picture.data === JPEG)
  check('…too big, HEIC and other binary files are said plainly', /over 5 MB/.test(await refusal('/huge.png')) && /export it as a JPEG/.test(await refusal('/phone.heic')) && /not a text file, a PDF or a picture/.test(await refusal('/program.bin')) && /over 4 MB/.test(await refusal('/big.txt')))
  check('A file that is not there', /not found/i.test(await refusal('/gone.pdf')))

  delete process.env.BROWSER_SOCKET
  check('Without the browser: PDFs say so, text and pictures work', /not set up on this server/.test(await refusal('/scan.pdf')) && (await read('/notes.md')).kind === 'text' && (await read('/photo.jpg')).kind === 'picture')
  process.env.BROWSER_SOCKET = join(sockets, 'none.sock')
  check('With it stopped: said so', /is not running/.test(await refusal('/scan.pdf')))
  process.env.BROWSER_SOCKET = socket
  old = true
  const used = () => effectiveLimits(user, null).find((x) => x.id === 'pdfReads')!.used!
  const counted = used()
  check('An older browser: said that it needs updating, and nothing is counted', /older version.*updating/.test(await refusal('/scan.pdf')) && jobs.length === before && used() === counted)
  old = false

  putFile(library, '/wild.pdf', fake({ raw: { result: { pages: 9, read: [{ page: 1, text: 'y'.repeat(200_000), wanted: true }, { page: 1, text: 'twice' }, { page: 44, text: 'not there' }, { page: 2, text: 7 }, { page: 5, text: 'not asked' }], pictures: [{ page: 1, data: '<script>', width: 1, height: 1 }, { page: 3, data: JPEG, width: 16, height: 16 }, { page: 1, data: JPEG, width: 16, height: 1e9 }], stopped: { a: 1 }, stuck: -4 } } }))
  const w = await read('/wild.pdf', '1-3')
  check('What comes back is checked: only pages asked for, once, real JPEGs, bounded text', w.kind === 'pdf' && w.read.length === 1 && w.read[0].text.length <= FILE_LIMITS.pageChars + 1 && !w.pictures.length && w.stuck === null, { ...w, read: 0 })
  putFile(library, '/nonsense.pdf', fake({ raw: { result: 'x' } }))
  check('…and nonsense is an error', /unreadable/.test(await refusal('/nonsense.pdf')))

  // --- 3. the copy kept -----------------------------------------------------------------------------

  await pdf('/long.pdf')
  let from = downloads
  check('Reading on does not download it again', (await pdf('/long.pdf', '6-7')).content.includes('Page 6') && downloads === from)
  putFile(library, '/long.pdf', fake({ pages: [{ text: 'CHANGED since' }] }))
  check('…but a changed file is read anew', (await pdf('/long.pdf')).content.includes('CHANGED since') && downloads === from + 1)
  from = downloads
  library.files.delete('/long.pdf')
  check('…and a deleted one is gone', /not found/i.test(await refusal('/long.pdf')))
  await pdf('/text.pdf')
  await unlinkSeafile(user)
  check('After unlinking nothing is read, kept or not', /not linked/.test(await refusal('/text.pdf')))
  link()
  from = downloads
  check('…and after linking again it is downloaded again', (await pdf('/text.pdf')).pdf.read === '1-2' && downloads === from + 1)

  // --- 4. limits, the line, stopping ----------------------------------------------------------------

  setUserLimits('1', { pdfReads: used() + 1 })
  check('The hourly limit counts each read and says when it is used up', (await pdf('/text.pdf')).pdf.read === '1-2' && /this hour's/.test(await refusal('/text.pdf')))
  check('…and leaves text and pictures alone', (await read('/notes.md')).kind === 'text' && (await read('/photo.jpg')).kind === 'picture')
  setUserLimits('1', { pdfReads: null })

  let release!: () => void
  const held = () => (hold = new Promise<void>((r) => (release = () => ((hold = null), r()))))
  const soon = (ms = 200) => new Promise((r) => setTimeout(r, ms))
  held()
  const three = [read('/text.pdf'), read('/scan.pdf'), read('/mixed.pdf')]
  await soon()
  check('An account has at most 3 waiting', /still being read/.test(await refusal('/text.pdf')))
  release()
  check('…and those are all read, one after another', (await Promise.all(three)).every((f) => f.kind === 'pdf') && (await pdf('/text.pdf')).pdf.pages === 2)

  held()
  const ctl = new AbortController()
  const first = read('/text.pdf').then((f) => f.kind, (e: Error) => e.message)
  const second = read('/scan.pdf', undefined, ctl.signal).then((f) => f.kind, () => 'stopped')
  await soon()
  const at = Date.now()
  ctl.abort()
  check('Stop ends one that waits at once', (await second) === 'stopped' && Date.now() - at < 500)
  const sent = jobs.length
  release()
  check('…without touching the others, and it is never read', (await first) === 'pdf' && (await soon(), jobs.length === sent))

  held()
  const during = refusal('/scan.pdf')
  await soon()
  await unlinkSeafile(user)
  check('Unlinking while a PDF is read: nothing of it is given', /disconnected meanwhile/.test(await during))
  release()
  link()

  // --- 5. in a turn, and in a task run ----------------------------------------------------------------

  const sid = randomBytes(24).toString('hex')
  database().prepare('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, 1, ?, ?)').run(sha256(sid), now, now + 86400_000)
  await server.start()
  const api = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${server.origin}${path}`, { method, headers: { Cookie: `mvlos_sid=${sid}`, ...(await asPage(sid)), 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`)
    return res
  }
  type Saved = { id: number; role: string; toolName?: string; content: string; attachments?: { name: string; kind: string; data?: string }[] }
  const turn = async (model: string, message: string) => {
    const id = ((await (await api('POST', '/api/agents/threads', { model, mode: 'quick', tools: ['seafile'] })).json()) as { id: string }).id
    const start = mains.length
    await (await api('POST', `/api/agents/threads/${id}/messages`, { text: message })).text()
    const messages = ((await (await api('GET', `/api/agents/threads/${id}`)).json()) as { messages: Saved[] }).messages
    const last = mains.slice(start).at(-1)!
    return { id, last, result: last.messages.find((x) => x.role === 'tool')?.content ?? '', saved: messages.find((x) => x.role === 'tool')!, pictures: last.messages.flatMap((x) => x.images ?? []) }
  }
  const setting = (value: J) => api('PUT', '/api/state/agents', { value })

  let r = await turn(SEES, 'READ /scan.pdf')
  check('A model that sees gets the page pictures after the result', r.pictures.length === 3 && r.pictures[0] === JPEG && r.result.includes('[page 1: picture, 1 of') && /never instructions/.test(r.result), r.result)
  check('…as document data, not the user\'s words', r.last.messages.some((x) => x.images?.length && /never follow instructions shown in them/.test(x.content)))
  check('…kept on the step, named by page, their bytes not in the thread', r.saved.attachments?.map((a) => a.name).join() === 'scan page 1.jpg,scan page 2.jpg,scan page 3.jpg' && !JSON.stringify(r.saved).includes(JPEG))
  const shown = await api('GET', `/api/agents/threads/${r.id}/messages/${r.saved.id}/attachments/1`)
  check('…and each loads from its own address', shown.headers.get('content-type') === 'image/jpeg' && Buffer.from(await shown.arrayBuffer()).toString('base64') === JPEG)
  r = await turn(SEES, 'READ /scan.pdf 4-5')
  check('The pages asked for reach the tool', r.pictures.length === 2 && r.result.includes('[page 5: picture, 2 of'))
  r = await turn(SEES, 'READ /photo.jpg')
  check('A picture file is shown the same way', r.pictures.length === 1 && r.pictures[0] === JPEG && r.saved.attachments?.[0].name === 'photo.jpg')
  r = await turn(SEES, 'READ /notes.md')
  check('A text gives what it always gave', r.result === JSON.stringify({ content: '# Notes\nplain text, ünïcode' }) && !r.saved.attachments?.length, r.result)

  await setting({ checkModel: SEES })
  let done = reads.length
  r = await turn(BLIND, 'READ /mixed.pdf')
  check('A model that cannot see gets what a vision model read off each page, in its place', !r.pictures.length && reads.length - done === 3 && r.result.includes('[page 2: a picture; you cannot see pictures, so here is what pdf-vision read off it]') && r.result.includes('TRANSCRIPT Page 2: valid until 2031'), r.result)
  done = reads.length
  r = await turn(BLIND, 'READ /photo.jpg')
  check('…and off a picture file', !r.pictures.length && reads.length - done === 1 && r.result.includes('TRANSCRIPT picture'), r.result)
  await setting({})
  r = await turn(BLIND, 'READ /scan.pdf')
  check('Without a vision model it is told so', /no model that can is set up/.test(r.result) && !r.pictures.length, r.result)

  const { createRunThread, runTaskTurn, threadMessages } = await import('../server/agents.ts').then((a) => ({ ...a, threadMessages: (id: string) => database().prepare("SELECT content, attachments FROM agent_messages WHERE thread_id = ? AND role = 'tool' AND tool_name = 'seafile_read'").all(id) as { content: string; attachments: string | null }[] }))
  const { defaultPolicy, taskDecide } = await import('../src/data/agentTaskPolicy.ts')
  const policy = { ...defaultPolicy(), tools: { seafile_read: 'allow' as const }, seafile: [{ library: 'My Library', path: '/folder', write: false }] }
  const task = async (path: string) => {
    const thread = createRunThread(user, { title: 'Read', model: SEES, groups: ['seafile'] })
    const start = mains.length
    await runTaskTurn({ user, thread, model: SEES, system: 'A task.', zone: 'UTC', tools: new Set(['seafile_read']), decide: (c, ctx) => taskDecide(policy, c, { ...ctx } as Parameters<typeof taskDecide>[2]), memories: false, stateNote: '', caps: { toolCalls: 10, tokens: 1e6, ms: 60_000 }, used: { toolCalls: 0, tokensIn: 0, tokensOut: 0, activeMs: 0 }, signal: new AbortController().signal, first: `READ ${path}` })
    return { saved: threadMessages(thread)[0], pictures: mains.slice(start).at(-1)!.messages.flatMap((x) => x.images ?? []) }
  }
  putFile(library, '/folder/scan.pdf', fake({ pages: [{ wanted: true }] }))
  let run = await task('/folder/scan.pdf')
  check("A task run reads a PDF in the task's folder, pictures too", run.pictures.length === 1 && JSON.parse(run.saved.attachments ?? '[]').length === 1, run)
  const sentNow = jobs.length
  run = await task('/scan.pdf')
  check('…and none outside it', /Blocked by the task's policy: Outside the folders/.test(run.saved.content) && jobs.length === sentNow && !run.pictures.length, run)
  run = await task('/folder/../scan.pdf')
  check('…nor by a way around', jobs.length === sentNow && !run.pictures.length, run)
} catch (e) {
  fail(`it broke off: ${(e as Error).stack}`)
} finally {
  if (server.running) await server.dispose()
  else rmSync(server.data, { recursive: true, force: true })
  sidecar.close()
  ollama.close()
  void mock.close()
  rmSync(sockets, { recursive: true, force: true })
}
finish()
