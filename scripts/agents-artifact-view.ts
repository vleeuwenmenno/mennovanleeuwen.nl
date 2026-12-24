// Checks artifact_view's site side (server/agentArtifactView.ts, its wiring in server/agents.ts and
// the admin switch in server/admin.ts), with no Docker: a stand-in sidecar on a Unix socket speaks
// browser/server.ts's protocol and stand-in CDNs answer the library requests.
//
// 1. The tool exists only with BROWSER_SOCKET, for admins and switched-on accounts, with the
//    Artifacts group on; in Plan mode too (it only looks); never in task runs.
// 2. Only the account's own artifacts, checked again on every call; the version's files and the
//    render route's policy reach the sidecar, and no session, cookie or render token.
// 3. Library requests: the CDNs and Google Fonts only, redirects followed only within them, sizes
//    and counts capped.
// 4. What comes back is bounded; arguments and steps are checked; budget and one at a time.
// 5. In a turn (the real server, a stand-in Ollama): a model that sees gets the screenshots, one
//    that cannot gets a vision model's description, or is told it got none.
//
//   node scripts/agents-artifact-view.ts
//
// Exits 1 on any failure.

import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import type { User } from '../server/auth.ts'
import { Server, fail, finish, ok as pass } from './empires-harness.ts'
import { asPage } from './as-page.ts'

type J = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
const check = (name: string, good: boolean, detail?: unknown) => (good ? pass(name) : fail(`${name}${detail === undefined ? '' : ` — ${JSON.stringify(detail)?.slice(0, 1500)}`}`))

const sockets = mkdtempSync(join(tmpdir(), 'bv-'))
const socket = join(sockets, 'b.sock')

// --- the stand-in sidecar --------------------------------------------------------------------------

/** A 1×1 PNG: what the stand-in calls a screenshot. */
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
const views: J[] = []
/** Library addresses the stand-in's page "asks for" on the next view, and what it was answered. */
let wants: string[] = []
let answers: J[] = []
let hold: Promise<void> | null = null
let result: (request: J) => J = (q) => ({ title: 'A game', text: 'Score 0', console: [{ level: 'error', text: 'sprite.png failed', count: 2 }], exceptions: [], failed: [], screenshots: [{ label: 'start', mime: 'image/png', data: PNG, size: q.size, width: q.width, height: q.height, image_width: q.width, image_height: q.height, content_width: 900, content_height: q.height }], failed_step: null, notes: [], viewport: { width: q.width, height: q.height, touch: q.touch } })
const waiting = new Map<number, (v: J) => void>()
const sidecar = createServer(async (req: IncomingMessage, res: ServerResponse) => {
  const chunks: Buffer[] = []
  for await (const c of req) chunks.push(c as Buffer)
  const body = JSON.parse(Buffer.concat(chunks).toString() || '{}') as J
  if (req.url === '/health') return void res.end(JSON.stringify({ ok: true, chromium: 'Stand-in/1' }))
  if (req.url === '/fetched') {
    waiting.get(body.id)?.(body)
    return void res.end('{}')
  }
  views.push({ ...body, headersSent: req.headers })
  if (hold) await hold
  res.writeHead(200, { 'Content-Type': 'application/x-ndjson' })
  answers = []
  for (const [id, url] of wants.entries()) {
    const got = new Promise<J>((r) => waiting.set(id, r))
    res.write(`${JSON.stringify({ fetch: { job: 'j', id, url } })}\n`)
    answers.push(await got)
  }
  res.end(`${JSON.stringify({ result: result(body) })}\n`)
})
await new Promise<void>((r) => sidecar.listen(socket, r))

// --- the stand-in Ollama ---------------------------------------------------------------------------

type Message = { role: string; content: string; images?: string[]; tool_name?: string }
type ChatBody = { model: string; messages: Message[]; stream?: boolean; tools?: { function: { name: string } }[] }
const SEES = 'view-vision'
const BLIND = 'view-blind'
const mains: ChatBody[] = []
const described: ChatBody[] = []
let artifactId = ''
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
    if (body.stream === false) return void json(res, { model: body.model, message: { role: 'assistant', content: '{"title":"View check"}' }, done: true })
    if (body.messages[0]?.content.startsWith('You describe a screenshot')) {
      described.push(body)
      return stream(res, body.model, { content: 'A SPRITE in the middle.' })
    }
    mains.push(body)
    if (body.messages.at(-1)?.role === 'user' && !body.messages.some((m) => m.role === 'tool')) return stream(res, body.model, { tool_calls: [{ function: { name: 'artifact_view', arguments: { id: artifactId, steps: [{ action: 'press', key: 'ArrowRight' }] } } }] })
    return stream(res, body.model, { content: 'ANSWER' })
  })
})
await new Promise<void>((r) => ollama.listen(0, '127.0.0.1', r))

const server = new Server({ OLLAMA_URL: `http://127.0.0.1:${(ollama.address() as { port: number }).port}`, OLLAMA_API_KEY: 'fake-key', GITHUB_CLIENT_ID: 'x', GITHUB_CLIENT_SECRET: 'x', ADMIN_GITHUB_IDS: '1', BROWSER_SOCKET: socket })
process.env.DATA_DIR = server.data
process.env.SESSION_SECRET ||= randomBytes(32).toString('hex')
process.env.BROWSER_VIEWS_PER_HOUR = '11'

try {
  const { database, encrypt, sha256 } = await import('../server/db.ts')
  const now = Date.now()
  for (const [id, login] of [[1, 'view-admin'], [2, 'view-user']] as const) database().prepare('INSERT INTO users (id, github_id, login, github_token, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, id, login, encrypt('none'), now, now)
  const base = { avatar: null, githubToken: 'none', githubScopes: [], name: null }
  const admin = { ...base, id: 1, githubId: 1, login: 'view-admin', admin: true } as User
  const user = { ...base, id: 2, githubId: 2, login: 'view-user', admin: false } as User

  const { TOOL_GROUPS, decide, offeredToolNames } = await import('../server/agents.ts')
  const { runViewTool, setLibraryFetcher, viewerEnabled, VIEW_LIMITS } = await import('../server/agentArtifactView.ts')
  const { setArtifactViewer, adminUser } = await import('../server/admin.ts')
  const { createArtifact } = await import('../server/artifactStore.ts')
  const { TASK_TOOLS } = await import('../src/data/agentTaskPolicy.ts')

  // --- 1. offered or not ----------------------------------------------------------------------------

  const all = [...TOOL_GROUPS]
  delete process.env.BROWSER_SOCKET
  check('Without BROWSER_SOCKET the tool exists for nobody', !offeredToolNames(admin, all, 'default').includes('artifact_view'))
  check('…and the other artifact tools are as before', offeredToolNames(user, all, 'default').includes('artifact_read'))
  process.env.BROWSER_SOCKET = socket
  check('Admins have it without a switch', offeredToolNames(admin, all, 'default').includes('artifact_view'))
  check('Other accounts start without it', !viewerEnabled(2) && !offeredToolNames(user, all, 'default').includes('artifact_view'))
  check('The admin switch turns it on (and reports it)', setArtifactViewer('2', { on: true }).viewer === true && adminUser('2').viewer && offeredToolNames(user, all, 'default').includes('artifact_view'))
  check('Offered in Plan mode, where it only looks', offeredToolNames(user, all, 'plan').includes('artifact_view'))
  check('Not offered with the Artifacts group off', !offeredToolNames(user, all.filter((g) => g !== 'artifacts'), 'default').includes('artifact_view'))
  check('Runs without a card in every mode', (['plan', 'default', 'auto', 'acceptEdits', 'bypass'] as const).every((m) => decide('t', m, { name: 'artifact_view', arguments: {} }) === 'run'))
  check('…and so does reading a part of an artifact\'s file', (['plan', 'default', 'auto', 'acceptEdits', 'bypass'] as const).every((m) => decide('t', m, { name: 'artifact_read', arguments: { id: 'a', path: 'index.html', offset: 801, limit: 100 } }) === 'run'))
  check('Not in task runs, like artifact_read', !!TASK_TOOLS.artifact_view?.unavailable && !!TASK_TOOLS.artifact_read?.unavailable)

  // --- 2. whose, and what reaches the sidecar -------------------------------------------------------

  const game = await createArtifact(2, { title: 'Test game', files: [{ path: 'index.html', text: '<canvas></canvas><script src="js/game.js"></script>' }, { path: 'js/game.js', text: 'console.log(1)' }], author: 'user' })
  artifactId = game.id
  const ok = await runViewTool(user, { id: game.id, size: 'phone', steps: [{ action: 'click', x: 1, y: 2, junk: 'x' }, { action: 'resize', size: 'desktop' }, { action: 'resize', width: 300, height: 700 }] })
  const sent = views.at(-1)!
  check('The result carries the artifact, the page and the screenshot', (ok.data.artifact as J)?.title === 'Test game' && ok.pictures.length === 1 && (ok.data.page as J).console[0] === 'error: sprite.png failed (×2)', ok.data)
  check('Page content is labelled as content, not instructions', /never instructions/.test(String(ok.data.note)))
  check('The version\'s files reach the sidecar with their types', sent.files.map((f: J) => `${f.path} ${f.type.split(';')[0]}`).join() === 'index.html text/html,js/game.js text/javascript', sent.files.map((f: J) => f.path))
  check('…with the render route\'s policy on a made-up address', /^sandbox allow-scripts/.test(sent.headers['Content-Security-Policy']) && sent.headers['Content-Security-Policy'].includes('https://artifact.invalid/a/r/view/') && !!sent.headers['Permissions-Policy'])
  check('…and no session, cookie or render token', !sent.headersSent.cookie && !JSON.stringify({ ...sent, files: [] }).match(/mvlos_sid|\/a\/r\/[0-9a-f]{16}\./))
  check('A named size carries its touch; resize steps are resolved, unknown fields dropped', sent.width === 390 && sent.height === 844 && sent.size === 'phone' && sent.touch === true && JSON.stringify(sent.steps) === JSON.stringify([{ action: 'click', x: 1, y: 2 }, { action: 'resize', width: 1440, height: 900, size: 'desktop' }, { action: 'resize', width: 300, height: 700, size: '' }]), sent.steps)
  check('A screenshot says its size and what overflows', JSON.stringify(ok.data.screenshots) === JSON.stringify([{ n: 1, size: 'phone, 390 × 844', label: 'start', overflows: 'sideways (content 900 px wide)' }]) && ok.pictures[0].name === 'phone, 390 x 844.png', ok.data.screenshots)
  const other = await runViewTool(admin, { id: game.id })
  check('Another account\'s artifact is not found, admins included', /not found/i.test(String(other.data.error)) && other.pictures.length === 0, other.data)
  const before = views.length
  setArtifactViewer('2', { on: false })
  check('A call is refused once switched off', /not available/.test(String((await runViewTool(user, { id: game.id })).data.error)) && views.length === before)
  setArtifactViewer('2', { on: true })
  for (const [name, args] of [['an unknown action', { steps: [{ action: 'eval', text: '1' }] }], ['too many steps', { steps: Array.from({ length: 21 }, () => ({ action: 'wait' })) }], ['a long text', { steps: [{ action: 'type', text: 'x'.repeat(201) }] }], ['a version that is not there', { version: 9 }], ['an unknown size', { size: 'watch' }], ['a size too wide', { width: 5000, height: 800 }], ['too many pixels', { width: 3840, height: 2160 }], ['a size and a width', { size: 'phone', width: 500 }], ['too many sizes', { sizes: ['phone', 'tablet', 'desktop', 'square'] }], ['sizes with a size', { sizes: ['phone'], size: 'desktop' }], ['sizes with a resize step', { sizes: ['phone'], steps: [{ action: 'resize', size: 'desktop' }] }], ['a resize to nowhere', { steps: [{ action: 'resize' }] }]] as const) {
    const r = await runViewTool(user, { id: game.id, ...args })
    check(`Refused: ${name}`, typeof r.data.error === 'string' && views.length === before, r.data)
  }

  const from = views.length
  const three = await runViewTool(user, { id: game.id, sizes: ['phone', 'desktop', '2560x1080'], steps: [{ action: 'press', key: 'a' }] })
  const runs = views.slice(from)
  check('sizes: a fresh load at each, with the same steps', runs.map((v) => `${v.width}x${v.height} ${v.touch}`).join() === '390x844 true,1440x900 false,2560x1080 false' && runs.every((v) => v.steps.length === 1), runs.map((v) => [v.width, v.height, v.touch]))
  check('…one labelled screenshot per size', three.pictures.length === 3 && (three.data.screenshots as J[]).map((s) => s.size).join('; ') === 'phone, 390 × 844; desktop, 1440 × 900; 2560 × 1080', three.data.screenshots)

  // --- 3. the library CDNs ----------------------------------------------------------------------------

  const fetched: { url: string; init: RequestInit }[] = []
  setLibraryFetcher(async (url, init) => {
    fetched.push({ url, init })
    const path = new URL(url).pathname
    if (path === '/redirect') return new Response(null, { status: 302, headers: { Location: '/lib.js' } })
    if (path === '/redirect-away') return new Response(null, { status: 302, headers: { Location: 'http://10.0.0.1/secret' } })
    if (path === '/big') return new Response(Buffer.alloc(VIEW_LIMITS.fileBytes + 1))
    if (path === '/zipped') return new Response(gzipSync('unzipped!'), { headers: { 'Content-Encoding': 'gzip', 'Content-Type': 'text/javascript' } })
    return new Response('export const x = 1', { headers: { 'Content-Type': 'text/javascript', 'Set-Cookie': 'a=b' } })
  })
  wants = [
    'https://cdn.jsdelivr.net/lib.js', 'https://fonts.googleapis.com/css?family=X', 'https://unpkg.com/redirect', 'https://esm.sh/redirect-away', 'https://cdnjs.cloudflare.com/big', 'https://unpkg.com/zipped',
    'https://evil.example/lib.js', 'http://cdn.jsdelivr.net/lib.js', 'https://cdn.jsdelivr.net.evil.example/x', 'https://user:pw@unpkg.com/x', 'https://unpkg.com:444/x', 'http://127.0.0.1/x', 'file:///etc/passwd',
  ]
  await runViewTool(user, { id: game.id })
  const [lib, font, redirect, away, big, zipped, ...blocked] = answers
  check('A library is fetched and passed on', lib.status === 200 && Buffer.from(lib.data, 'base64').toString() === 'export const x = 1' && lib.headers['Access-Control-Allow-Origin'] === '*', lib)
  check('…without its cookies', !JSON.stringify(lib.headers).includes('a=b'))
  check('Google Fonts too', font.status === 200)
  check('A redirect within the list goes back to the browser, not followed here', redirect.status === 302 && redirect.headers.Location === 'https://unpkg.com/lib.js', redirect)
  check('A redirect off the list is refused', /redirected off/.test(away.error ?? ''), away)
  check('A too large file is refused', /too large/.test(big.error ?? ''), big)
  check('A compressed answer is unpacked', Buffer.from(zipped.data ?? '', 'base64').toString() === 'unzipped!', zipped)
  check('Other hosts, plain http, user names, ports and files are never fetched', blocked.length === 7 && blocked.every((b) => /not a library CDN/.test(b.error ?? '')) && fetched.length === 6, { blocked, urls: fetched.map((f) => f.url) })
  check('GET only, no redirects followed, no cookie or authorization', fetched.every((f) => f.init.method === 'GET' && f.init.redirect === 'manual' && !Object.keys(f.init.headers as J).some((h) => /cookie|authorization|referer/i.test(h))))
  wants = Array.from({ length: VIEW_LIMITS.requests + 1 }, (_, i) => `https://unpkg.com/n${i}`)
  await runViewTool(user, { id: game.id })
  check('The number of library requests is capped', answers.at(-2)!.status === 200 && /more than 100/.test(answers.at(-1)!.error ?? ''), answers.at(-1))
  wants = []

  // --- 4. bounds, budget, one at a time ---------------------------------------------------------------

  const normal = result
  result = () => ({ title: 'x'.repeat(5000), text: 'y'.repeat(50_000), console: Array.from({ length: 200 }, () => ({ level: 'error', text: 'z'.repeat(9000) })), exceptions: Array(99).fill('e'.repeat(9000)), failed: Array(99).fill({ url: 'u'.repeat(9000), reason: 'r'.repeat(9000) }), screenshots: [...Array(9).fill({ mime: 'image/png', data: PNG }), { mime: 'text/html', data: '<script>' }], notes: Array(99).fill('n'.repeat(999)), viewport: {} })
  const huge = await runViewTool(user, { id: game.id })
  check('Everything that comes back is bounded', huge.pictures.length === 3 && JSON.stringify(huge.data).length < 80_000, { pictures: huge.pictures.length, chars: JSON.stringify(huge.data).length })
  result = () => ({ screenshots: [{ mime: 'image/png', data: 'not base64 <' }] })
  check('A screenshot that is not base64 is dropped', (await runViewTool(user, { id: game.id })).pictures.length === 0)
  result = normal
  // The refused calls took nothing from the budget; each size of a comparison counts.
  let release!: () => void
  hold = new Promise<void>((r) => (release = r))
  const slow = runViewTool(user, { id: game.id })
  await new Promise((r) => setTimeout(r, 50))
  check('A second view while one is under way is refused', /already under way/.test(String((await runViewTool(user, { id: game.id })).data.error)))
  release()
  hold = null
  await slow
  let over = await runViewTool(user, { id: game.id })
  for (let i = 0; i < 11 && !over.data.error; i++) over = await runViewTool(user, { id: game.id })
  check('Past the hourly budget a view is refused', /this hour's 11 artifact views.*in about 60 minutes.*Don't retry/.test(String(over.data.error)), over.data)

  // The limit is the account's (server/limits.ts): env, then tier, then override; no restart.
  const { setLimitDefaults, setUserLimits, effectiveLimits } = await import('../server/limits.ts')
  const look = async (args: J = {}) => String((await runViewTool(user, { id: game.id, ...args })).data.error ?? '')
  const used = () => effectiveLimits(user, null).find((l) => l.id === 'artifactViews')!
  check('The environment variable is the default', used().value === 11 && used().used === 11, used())
  setLimitDefaults({ user: { artifactViews: 12 } })
  check('A tier value applies at once', (await look()) === '' && /this hour's 12 /.test(await look()))
  setUserLimits('2', { artifactViews: 14 })
  check('An account override wins, and each size counts', /needs 3 .* 2 are left/.test(await look({ sizes: ['phone', 'tablet', 'desktop'] })) && (await look({ sizes: ['phone', 'desktop'] })) === '')
  setUserLimits('2', { artifactViews: 2 })
  check('A call bigger than the whole limit says so', /more than this hour's limit of 2/.test(await look({ sizes: ['phone', 'tablet', 'desktop'] })))
  setUserLimits('2', { artifactViews: null })
  check('Unlimited looks on', (await look({ sizes: ['phone', 'tablet', 'desktop'] })) === '' && used().value === null && used().used === 17, used())

  // --- 5. in a turn -----------------------------------------------------------------------------------

  const mine = await createArtifact(1, { title: 'Admin game', files: [{ path: 'index.html', text: '<canvas></canvas>' }], author: 'user' })
  artifactId = mine.id
  const sid = randomBytes(24).toString('hex')
  database().prepare('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, 1, ?, ?)').run(sha256(sid), now, now + 86400_000)
  await server.start()
  const api = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${server.origin}${path}`, { method, headers: { Cookie: `mvlos_sid=${sid}`, ...(await asPage(sid)), 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`)
    return res
  }
  type Saved = { id: number; role: string; content: string; toolName?: string; attachments?: { name: string; kind: string }[] }
  const run = async (model: string, check_: string) => {
    await api('PUT', '/api/state/agents', { value: { checkModel: check_ } })
    const id = ((await (await api('POST', '/api/agents/threads', { model, mode: 'quick', tools: ['artifacts'] })).json()) as { id: string }).id
    const from = mains.length
    await (await api('POST', `/api/agents/threads/${id}/messages`, { text: 'Check my game' })).text()
    const messages = ((await (await api('GET', `/api/agents/threads/${id}`)).json()) as { messages: Saved[] }).messages
    return { id, tool: messages.find((m) => m.role === 'tool')!, first: mains[from], last: mains.at(-1)! }
  }

  const seeing = await run(SEES, '')
  check('The tool is offered and the prompt says to look once', !!seeing.first.tools?.some((t) => t.function.name === 'artifact_view') && /look at it once with artifact_view/.test(seeing.first.messages[0].content))
  check('The screenshot is kept on the tool message', seeing.tool?.attachments?.length === 1 && seeing.tool.attachments[0].kind === 'image', seeing.tool)
  const note = seeing.last.messages.find((m) => m.images?.length)
  check('A model that sees gets the screenshot, labelled as page content', note?.images?.[0] === PNG && /Screenshots of an artifact are what its page showed/.test(note.content), note?.content)
  const picture = await api('GET', `/api/agents/threads/${seeing.id}/messages/${seeing.tool.id}/attachments/0`)
  check('The app can show it', picture.headers.get('content-type') === 'image/png')

  const blind = await run(BLIND, SEES)
  check('A model that cannot see gets the vision model\'s description', JSON.parse(blind.tool.content).pictures?.descriptions?.[0] === '1: A SPRITE in the middle.' && described.length === 1 && described[0].model === SEES && described[0].messages[1].images?.[0] === PNG, blind.tool.content)
  check('…and no pictures', !blind.last.messages.some((m) => m.images?.length))

  const none = await run(BLIND, '')
  check('Without a vision model it is told it got no picture, and still has the errors', /no picture could be shown/.test(JSON.parse(none.tool.content).pictures ?? '') && /sprite\.png failed/.test(none.tool.content) && described.length === 1 && !none.last.messages.some((m) => m.images?.length), none.tool.content)

  const health = (await (await api('GET', '/api/admin/browser')).json()) as J
  check('Settings → Users hears whether the browser answers', health.ok === true && /Stand-in/.test(health.message), health)

  // Without the browser: no tool, and the prompt says not to ask for a public link instead.
  await server.stop()
  server['env'].BROWSER_SOCKET = ''
  await server.start()
  const without = (await run(SEES, '')).first
  check('Without the browser the prompt says so, with where an admin sets it up', !without.tools?.some((t) => t.function.name === 'artifact_view') && /never ask the user for a public share link/.test(without.messages[0].content) && /As an admin the user can set this up: Settings → Users/.test(without.messages[0].content))
} finally {
  if (server.running) await server.stop()
  sidecar.close()
  ollama.close()
  rmSync(sockets, { recursive: true, force: true })
  rmSync(server.data, { recursive: true, force: true })
}

finish()
