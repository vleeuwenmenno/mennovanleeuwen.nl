// The artifact panel beside an Agents chat, and Back from an artifact to its chat, end to end in
// the repository's muted headless Chromium against its own Vite dev server, with a scratch
// DATA_DIR, a test account (no GitHub), made-up chats and a stand-in model:
//
//   pnpm check:agents-artifact-panel          (ARTIFACT_PANEL_PORT=5283 by default)
//
// ARTIFACT_PANEL_SHOTS=<folder outside the repo> saves screenshots. `--files` stops after the first
// part: the files a Python run made, the card's icon and what is rounded, on the page and in the window.
//
// The artifact's own page reports, through the storage messages it saves with, when it was born
// (a new value means it loaded again), a counter, and its innerWidth and innerHeight.

import { randomBytes, randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const WT = process.env.WT ?? process.cwd()
const PORT = Number(process.env.ARTIFACT_PANEL_PORT ?? 5283)
if (PORT < 5170 || PORT > 5299) throw new Error('Use a port in 5170–5299')
const SHOTS = process.env.ARTIFACT_PANEL_SHOTS
const data = mkdtempSync(join(tmpdir(), 'mvlos-art-panel-'))
process.env.DATA_DIR = data
const { database, encrypt, sha256 } = await import(`${WT}/server/db.ts`)
const { launch, newPage, sleep } = await import(`${WT}/scripts/perf/cdp.ts`)

let failed = 0
const check = (what: string, ok: boolean, extra?: unknown) => {
  console.log(ok ? 'PASS' : 'FAIL', what, ok || extra === undefined ? '' : JSON.stringify(extra))
  if (!ok) failed++
}

const page1 = (label: string) => `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><body style="margin:0;font:16px sans-serif;background:#246;color:#fff"><h1>${label}</h1><p id="s"></p><script>
const born = Math.random().toString(36).slice(2); let ticks = 0
function report() { const s = { born, ticks: ++ticks, w: innerWidth, h: innerHeight, label: ${JSON.stringify(label)} }; document.getElementById('s').textContent = s.w + ' × ' + s.h + ' · tick ' + s.ticks; parent.postMessage({ mvl: 'storage', op: 'set', key: 'state', value: JSON.stringify(s) }, '*') }
setInterval(report, 100); addEventListener('resize', report)
</script>`

// --- the stand-in model: "UPDATE <id> <label>" changes that artifact, anything else is answered slowly
type Msg = { role: string; content: string }
const ollama = createServer((req, res) => {
  let raw = ''
  req.on('data', (d) => (raw += d))
  req.on('end', async () => {
    const path = new URL(req.url ?? '/', 'http://x').pathname
    const json = (body: unknown) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))
    if (path === '/api/me') return json({ ok: true })
    if (path === '/api/tags') return json({ models: [{ name: 'fixture' }] })
    if (path === '/api/show') return json({ capabilities: ['completion', 'tools'], model_info: { 'x.context_length': 100000 } })
    if (path !== '/api/chat') return res.writeHead(404).end()
    const body = JSON.parse(raw) as { stream?: boolean; messages: Msg[] }
    const last = body.messages.map((m) => m.role).lastIndexOf('user')
    const asked = body.messages[last]?.content ?? ''
    const update = /UPDATE ([0-9a-f]{16}) (\w+)/.exec(asked)
    if (!body.stream) return json({ message: { role: 'assistant', content: 'A title' }, done: true })
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson' })
    const say = (message: unknown, done = false) => res.write(JSON.stringify({ message, done, ...(done ? { prompt_eval_count: 10, eval_count: 10 } : {}) }) + '\n')
    if (update && !body.messages.slice(last).some((m) => m.role === 'tool')) {
      say({ role: 'assistant', content: '', tool_calls: [{ function: { name: 'artifact_update', arguments: { id: update[1], files: [{ path: 'index.html', content: page1(update[2]) }] } } }] })
    } else if (asked.startsWith('STREAM')) {
      for (let i = 0; i < 40; i++) {
        say({ role: 'assistant', content: `Streamed paragraph ${i + 1}, long enough to wrap onto more than one line in a narrow chat beside the panel.\n\n` })
        await sleep(100)
      }
    } else say({ role: 'assistant', content: 'Done.' })
    say({ role: 'assistant', content: '' }, true)
    res.end()
  })
})
await new Promise<void>((r) => ollama.listen(0, '127.0.0.1', r))

const now = Date.now()
const U = { id: 1, login: 'art-panel', sid: randomBytes(24).toString('hex') }
const db = database()
db.prepare('INSERT INTO users (id, github_id, login, github_token, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(U.id, U.id, U.login, encrypt('none'), now, now)
db.prepare('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(sha256(U.sid), U.id, now, now + 86400_000)
db.prepare('INSERT INTO integrations (user_id, name, secret, created_at) VALUES (?, ?, ?, ?)').run(U.id, 'ollama', encrypt('fixture-key'), now)

const vite = spawn(`${WT}/node_modules/.bin/vite`, ['--port', String(PORT), '--strictPort'], {
  cwd: WT,
  env: { ...process.env, DATA_DIR: data, GITHUB_CLIENT_ID: 'x', GITHUB_CLIENT_SECRET: 'x', ADMIN_GITHUB_IDS: String(U.id), MC_WATCH: 'off', OLLAMA_URL: `http://127.0.0.1:${(ollama.address() as { port: number }).port}` },
  stdio: ['ignore', 'pipe', 'pipe'],
  detached: true,
})
const stopVite = () => {
  try {
    process.kill(-vite.pid!, 'SIGTERM')
  } catch {
    vite.kill()
  }
}
let log = ''
vite.stdout.on('data', (d) => (log += d))
vite.stderr.on('data', (d) => (log += d))
const origin = `http://127.0.0.1:${PORT}`
for (let i = 0; i < 150 && !log.includes('ready') && vite.exitCode === null; i++) await sleep(200)
if (!log.includes('ready') || vite.exitCode !== null) {
  stopVite()
  throw new Error(`vite did not start:\n${log}`)
}
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(sig, () => (stopVite(), process.exit(1)))

const api = (p: string, init: { method?: string; json?: unknown } = {}) =>
  fetch(origin + p, { method: init.method ?? 'GET', headers: { Cookie: `mvlos_sid=${U.sid}`, Origin: origin, 'Content-Type': 'application/json', 'X-MvL-Account': String(U.id) }, body: init.json === undefined ? undefined : JSON.stringify(init.json) }).then(async (r) => {
    const body = await r.json()
    if (!r.ok) throw new Error(`${p}: ${r.status} ${JSON.stringify(body)}`)
    return body
  })

/** What every page starts with: it remembers what the artifact's page last said. */
const INJECT = `
window.__page = null; window.__borns = new Set()
try { Object.defineProperty(document, 'cookie', { configurable: true, get: () => 'mvlos_login=art-panel; mvlos_uid=1', set: () => {} }) } catch {}
addEventListener('message', (e) => {
  if (e.data?.mvl !== 'storage' || e.data.op !== 'set' || e.data.key !== 'state') return
  window.__page = JSON.parse(e.data.value); window.__borns.add(window.__page.born)
})
document.addEventListener('DOMContentLoaded', () => { const s = document.createElement('style'); s.textContent = '.notices{display:none!important}'; document.head.append(s) })
`

const FILES_ONLY = new Error('stopped after the files')
let browser: Awaited<ReturnType<typeof launch>> | null = null
try {
  browser = await launch(1440, 900)
  const clock: string = (await api('/api/artifacts', { method: 'POST', json: { title: 'Bouncing clock', files: [{ path: 'index.html', text: page1('V1') }] } })).id

  // One that is hard on the bar: a long title and a three-digit version.
  const LONG = 'Harbour tides, moon phases and ferry departures for the whole of next summer'
  const longOne: string = (await api('/api/artifacts', { method: 'POST', json: { title: LONG, files: [{ path: 'index.html', text: page1('L') }] } })).id
  db.exec('PRAGMA foreign_keys = OFF')
  for (const [table, column, key] of [['artifacts', 'current_version', 'id'], ['artifact_versions', 'version', 'artifact_id'], ['artifact_files', 'version', 'artifact_id']]) db.prepare(`UPDATE ${table} SET ${column} = 123 WHERE ${key} = ?`).run(longOne)

  const seed = (title: string, withArtifact: boolean, artifact = clock, name = 'Bouncing clock') => {
    const id = randomUUID()
    db.prepare("INSERT INTO agent_threads (id, user_id, title, mode, model, archived, quick, created_at, updated_at, tools, title_source) VALUES (?, ?, ?, 'quick', 'fixture', 0, 0, ?, ?, ?, 'user')").run(id, U.id, title, now, now, JSON.stringify(['artifacts']))
    const add = db.prepare('INSERT INTO agent_messages (thread_id, role, content, tool_calls, tool_name, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    const talk = (n: number, from: number) => {
      for (let i = from; i < from + n; i++) {
        add.run(id, 'user', `Question ${i}: tell me more`, null, null, now)
        add.run(id, 'assistant', `Answer ${i}.\n\nA paragraph that is long enough to take a couple of lines in any width, so the chat has something to scroll through.\n\nAnd a second one.`, null, null, now)
      }
    }
    talk(6, 1)
    if (withArtifact) {
      add.run(id, 'user', 'Make me a clock', null, null, now)
      add.run(id, 'assistant', '', JSON.stringify([{ name: 'artifact_create', arguments: { title: name } }]), null, now)
      add.run(id, 'tool', JSON.stringify({ id: artifact, version: 1, title: name }), null, 'artifact_create', now)
      add.run(id, 'assistant', `Here it is, or [open it](/?open=artifacts&artifact=${artifact}).`, null, null, now)
    }
    talk(6, 7)
    return id
  }
  const thread = seed('The clock', true)
  const other = seed('Something else', false)
  const long = seed('The ferries', true, longOne, LONG)
  const artifact = clock

  // A thread of Python runs, old results and new, and cards with every kind of icon.
  const SVG = (extra = '') => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="5" fill="teal"/>${extra}</svg>`
  const FARM = ['css/style.css', 'icon.svg', 'index.html', ...['audio', 'core', 'data', 'guide', 'input', 'main', 'render', 'save', 'sim', 'state', 'ui', 'world'].map((n) => `js/${n}.js`)]
  const LONG_FILE = `js/${'a-folder-with-a-rather-long-name/'.repeat(3)}${'and-a-file-with-a-longer-one-'.repeat(3)}.js`
  const farm: string = (await api('/api/artifacts', { method: 'POST', json: { title: 'Little Moon Farm', icon: 'icon.svg', files: [...FARM, LONG_FILE].map((path, i) => ({ path, text: path === 'icon.svg' ? SVG() : path === 'index.html' ? page1('F') : `// ${path}\n${'x'.repeat(700 * i)}` })) } })).id
  db.prepare("INSERT INTO agent_icons (user_id, slug, prompt, body, created_at, updated_at) VALUES (?, 'moon', '', ?, ?, ?)").run(U.id, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'), now, now)
  const iconed: string[] = []
  for (const [title, icon, files] of [['Library icon', 'icon:moon', []], ['Emoji icon', '🌙', []], ['Broken icon', 'icon.png', [{ path: 'icon.png', text: 'not a picture' }]]] as const) iconed.push((await api('/api/artifacts', { method: 'POST', json: { title, icon, files: [{ path: 'index.html', text: page1('I') }, ...files] } })).id)
  const runs = randomUUID()
  {
    db.prepare("INSERT INTO agent_threads (id, user_id, title, mode, model, archived, quick, created_at, updated_at, tools, title_source) VALUES (?, ?, 'The farm', 'quick', 'fixture', 0, 0, ?, ?, ?, 'user')").run(runs, U.id, now, now, JSON.stringify(['artifacts']))
    const add = db.prepare('INSERT INTO agent_messages (thread_id, role, content, tool_calls, tool_name, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    const step = (name: string, args: unknown, result: unknown) => {
      add.run(runs, 'assistant', '', JSON.stringify([{ name, arguments: args }]), null, now)
      add.run(runs, 'tool', JSON.stringify(result), null, name, now)
    }
    const ran = (description: string, more: object) => step('python_run', { description, code: 'print(1)' }, { exit_code: 0, timed_out: false, duration_ms: 164, stdout: '1\n', stderr: '', artifact: { id: farm, version: 1, title: 'Little Moon Farm' }, ...more })
    add.run(runs, 'user', 'Fix the farm', null, null, now)
    ran('Fix state references', { files: FARM.map((path, i) => ({ path, size: 700 * i + 100 })) })
    ran('Change one file', { files: [{ path: 'js/core.js', size: 731, status: 'changed' }], unchanged: 15 })
    ran('Split the rendering', { files: [{ path: 'js/render.js', size: 5000, status: 'changed' }, { path: 'js/ui.js', size: 60000, status: 'changed' }, { path: LONG_FILE, size: 900, status: 'new' }], removed: ['js/old.js'], unchanged: 13 })
    ran('Only make a chart', { files: [{ path: 'index.html', size: 30, status: 'new' }] })
    add.run(runs, 'assistant', 'Fixed 8 more spread cases. Testing the game again.\n\n```js\nconst a = 1\n```', null, null, now)
    for (const id of iconed) step('artifact_create', { title: 'x' }, { id, version: 1 })
    step('artifact_view', { id: farm }, { error: 'The browser did not answer' })
    add.run(runs, 'assistant', 'All done.', null, null, now)
  }

  type P = Awaited<ReturnType<typeof newPage>>
  async function open(path: string, width = 1440, height = 900, phone = false) {
    const page = await newPage(browser!, width, height, INJECT)
    if (phone) {
      await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: true })
      await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    }
    // The session goes with every request and the page reads who it is, whatever the cookie jar
    // does: some headless builds empty it half a minute in.
    await page.send('Network.setExtraHTTPHeaders', { headers: { Cookie: `mvlos_sid=${U.sid}; mvlos_login=${U.login}; mvlos_uid=${U.id}; mvlos_cache_purge=2` } })
    await page.send('Page.navigate', { url: `${origin}${path}` })
    await ready(page)
    return page
  }
  async function ready(page: P) {
    await page.waitFor(`document.readyState === 'complete' && !!document.querySelector('.desktop, .phone, #root > *')`, 90_000)
    for (let i = 0; i < 40 && (await page.eval(`!!document.querySelector('.boot')`)); i++) {
      for (const type of ['keyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
      await sleep(250)
    }
    await page.waitFor(`import('/src/os/account.ts').then(m => m.getAccount().status === 'user')`, 30_000)
  }
  const reload = async (page: P) => {
    await page.eval(`window.__old = true`)
    await page.send('Page.reload')
    await page.waitFor(`!window.__old`, 30_000)
    await ready(page)
  }
  const shot = async (page: P, name: string) => {
    if (!SHOTS) return
    mkdirSync(SHOTS, { recursive: true })
    await sleep(400)
    const { data: png } = await page.send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(png, 'base64'))
  }
  const SCROLL = `document.querySelector('.agt-chat .agt-scroll')`
  const top = (page: P) => page.eval<number>(`Math.round(${SCROLL}.scrollTop)`)
  const atEnd = (page: P) => page.eval<boolean>(`(() => { const s = ${SCROLL}; return s.scrollHeight - s.clientHeight - s.scrollTop < 4 })()`)
  const chatReady = async (page: P) => {
    await page.waitFor(`!!${SCROLL} && !!document.querySelector('.agt-art-head')`, 30_000)
    await sleep(600)
  }
  /** Scrolls up to the artifact's card, as someone reading would. */
  const toCard = async (page: P) => {
    await page.eval(`document.querySelector('.agt-art').scrollIntoView({ block: 'center' })`)
    await sleep(500)
    return top(page)
  }
  const type = async (page: P, text: string) => {
    await page.eval(`document.querySelector('.agt-composer textarea').focus()`)
    await page.send('Input.insertText', { text })
  }
  const box = (page: P) => page.eval<string>(`document.querySelector('.agt-composer textarea').value`)
  const openFull = async (page: P) => {
    await page.clickText('.agt-art-menu')
    await page.waitFor(`!!document.querySelector('.ctx-menu')`)
    await page.clickText('.ctx-item', 'Open in Artifacts')
    await page.waitFor(`!!document.querySelector('.art-viewer iframe')`, 20_000)
  }
  const inApp = (page: P) => page.clickText('.art-viewer .art-bar button[aria-label="Back"]')
  const browserBack = (page: P) => page.eval(`history.back()`)
  const backInChat = async (page: P) => {
    await page.waitFor(`!document.querySelector('.art-viewer, .art-gallery') && !!${SCROLL} && getComputedStyle(${SCROLL}).visibility === 'visible' && !!document.querySelector('.agt-art-head')`, 20_000)
    await sleep(700)
  }
  const near = (a: number, b: number) => Math.abs(a - b) <= 2

  // --- a run's files, the card's icon, what is rounded ----------------------------------------------
  type FileCard = { open: boolean | null; sum: string; rows: string[]; dirs: string[]; more: string; tall: number; wide: boolean }
  const filesOf = (page: P) => page.eval<FileCard[]>(`[...document.querySelectorAll('.agt-pyfiles')].map((c) => {
    const text = (s) => [...c.querySelectorAll(s)].filter((e) => e.checkVisibility()).map((e) => [...e.children].length && !e.matches('summary') ? [...e.children].map((x) => x.textContent).join(' ') : e.textContent.trim())
    const taps = [...c.querySelectorAll('summary, button.agt-pyfiles-row')].filter((e) => e.checkVisibility()).map((e) => e.getBoundingClientRect().height)
    return { open: c.querySelector('details')?.open ?? null, sum: c.querySelector('.agt-pyfiles-sum')?.textContent ?? '', rows: text('.agt-pyfiles-row'), dirs: text('.agt-pyfiles-dir'), more: text('.agt-pyfiles-more').join(), tall: Math.min(...taps), wide: c.scrollWidth <= c.clientWidth && [...c.querySelectorAll('*')].every((e) => !e.checkVisibility() || e.getBoundingClientRect().right <= c.getBoundingClientRect().right) }
  })`)
  const pageFits = (page: P) => page.eval<boolean>(`${SCROLL}.scrollWidth <= ${SCROLL}.clientWidth && document.documentElement.scrollWidth <= innerWidth`)
  const radii = (page: P, sels: string[]) => page.eval<Record<string, string>>(`Object.fromEntries(${JSON.stringify(sels)}.map((s) => [s, getComputedStyle(document.querySelector(s)).borderTopLeftRadius]))`)
  const SURFACES = ['.agt-pyfiles', '.agt-art', '.agt-art .btn', '.agt-tool-body', '.agt-chat .agt-answer pre']
  const theme = (page: P) => page.eval(`import('/src/os/theme.ts').then((m) => m.toggleMode())`)
  const runFiles = async (page: P, where: string, touch: boolean, rounded: boolean) => {
    await page.waitFor(`document.querySelectorAll('.agt-pyfiles').length === 4 && document.querySelectorAll('.agt-art-title').length === 7 && document.querySelectorAll('.agt-art-icon img').length === 5`, 30_000)
    await sleep(500)
    let cards = await filesOf(page)
    check(`${where}: an old result of 15 files is one line`, cards[0].open === false && /^15 files · \d+ KB$/.test(cards[0].sum) && !cards[0].rows.length, cards[0])
    check(`${where}: one changed file is shown at once, with how many stayed`, cards[1].open === null && cards[1].rows.join() === 'core.js changed 731 B ↓' && cards[1].dirs.join() === 'js/' && cards[1].more === '+15 unchanged', cards[1])
    check(`${where}: the line of a larger change says what kind`, cards[2].open === false && cards[2].sum === '3 files · 64 KB · 2 changed · 1 new · 1 removed', cards[2])
    check(`${where}: a new artifact’s file has no mark`, cards[3].rows.join() === 'index.html 30 B ↓', cards[3])
    const icons = await page.eval<string[]>(`[...document.querySelectorAll('.agt-art-icon')].map((e) => { const i = e.querySelector('img'); return i ? (i.naturalWidth > 0 ? 'picture' : 'broken') : e.textContent })`)
    check(`${where}: the card’s icon is the picture, the library’s, the emoji, or the default mark`, icons.join() === 'picture,picture,picture,picture,picture,🌙,◈', icons)
    await shot(page, `files-${where.replace(/\W+/g, '-')}-closed`)

    // Opened from the keyboard, then every file is a button that says what it does.
    await page.eval(`document.querySelectorAll('.agt-pyfiles summary').forEach((s, i) => { if (i) s.click() })`)
    await page.eval(`document.querySelector('.agt-pyfiles summary').focus()`)
    for (const type of ['keyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(type === 'keyDown' ? { text: '\r' } : {}) })
    await sleep(300)
    cards = await filesOf(page)
    check(`${where}: Enter opens it: the files in their folders`, cards[0].open === true && cards[0].rows.length === 15 && cards[0].dirs.join() === 'css/,js/' && cards[0].rows[0].startsWith('icon.svg ') && cards[0].rows[2].startsWith('style.css '), cards[0])
    check(`${where}: new, changed and removed are words`, cards[2].rows.some((r) => / new 900 B ↓$/.test(r)) && cards[2].rows.includes('old.js removed') && cards[2].rows.includes('ui.js changed 59 KB ↓'), cards[2])
    check(`${where}: rows are ${touch ? 'at least 40 px' : 'compact'}, long names stay inside`, cards.every((c) => (touch ? c.tall >= 40 : c.tall < 32) && c.wide) && (await pageFits(page)), [cards.map((c) => [c.tall, c.wide]), await pageFits(page)])
    await page.eval(`document.querySelector('.agt-pyfiles').scrollIntoView({ block: 'start' })`)
    await shot(page, `files-${where.replace(/\W+/g, '-')}-open`)
    await page.eval(`document.querySelectorAll('.agt-pyfiles')[2].scrollIntoView({ block: 'start' })`)
    await shot(page, `files-${where.replace(/\W+/g, '-')}-changed`)

    // The row downloads that version's file under its own name.
    await page.eval(`(() => { window.__got = null; const click = HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click = function () { if (!this.download) return click.call(this); const name = this.download; fetch(this.href).then((r) => r.text()).then((t) => (window.__got = [name, t.split('\\n')[0]])) } })()`)
    await page.eval(`document.querySelector('.agt-pyfiles button[aria-label^="Download js/core.js,"]').click()`)
    await page.waitFor(`!!window.__got`, 10_000)
    check(`${where}: a row downloads its file`, (await page.eval<string>(`window.__got.join()`)) === 'core.js,// js/core.js', await page.eval(`window.__got`))
    await page.eval(`document.querySelectorAll('.agt-tool').forEach((d) => (d.open = true))`)
    await sleep(300)
    const r = await radii(page, SURFACES)
    check(`${where}: ${rounded ? 'files, cards, buttons and code are rounded' : 'everything stays square'}`, Object.values(r).every((v) => (parseFloat(v) >= 8) === rounded), r)
    await page.eval(`document.querySelectorAll('.agt-tool').forEach((d) => (d.open = false))`)
    await page.eval(`document.querySelectorAll('.agt-art')[4].scrollIntoView({ block: 'center' })`)
    await shot(page, `files-${where.replace(/\W+/g, '-')}-cards`)
    // On touch, Options keeps a 40 px target that covers nothing around it.
    const options = await page.eval<{ min: number; over: number }>(`(() => {
      const hosts = [...document.querySelectorAll('.agt-scroll .agt-act-host')], b = hosts.map((h) => h.querySelector('.agt-act:last-child').getBoundingClientRect())
      const next = hosts.map((h) => { const n = h.nextElementSibling; return n?.matches('.agt-act-host') && n.getBoundingClientRect().top })
      return { min: Math.min(...b.map((x) => x.height)), over: Math.max(...b.map((x, i) => (next[i] ? x.bottom - next[i] : 0)), ...hosts.map((h, i) => (h.querySelector('.agt-actions').previousElementSibling?.getBoundingClientRect().bottom ?? 0) - b[i].top)) }
    })()`)
    if (touch) check(`${where}: Options is a 40 px target over nothing else`, options.min >= 40 && options.over <= 0.5, options)
    // While its menu is open, its highlight is around the word, not the whole target, and it goes with the menu.
    if (touch) {
      const at = await page.eval<{ x: number; y: number }>(`(() => { const b = [...document.querySelectorAll('.agt-scroll .agt-act:last-child')].find((x) => { const r = x.getBoundingClientRect(); return r.top > 150 && r.bottom < innerHeight - 250 }); window.__opt = b; const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + 12 } })()`)
      const look = () => page.eval<{ on: boolean; pill: number; off: number; round: number; button: string }>(`(() => { const p = getComputedStyle(__opt, '::before'), b = getComputedStyle(__opt), t = document.createRange(); t.selectNodeContents(__opt); const w = t.getBoundingClientRect(), top = __opt.getBoundingClientRect().top; const h = parseFloat(p.height); return { on: p.content !== 'none', pill: h, off: Math.abs(w.top + w.height / 2 - top - h / 2), round: parseFloat(p.borderRadius), button: b.backgroundColor } })()`)
      await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] })
      await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await page.waitFor(`!!document.querySelector('.ctx-menu')`, 5000)
      await sleep(300)
      const down = await look()
      await shot(page, `files-${where.replace(/\W+/g, '-')}-options`)
      await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 3, y: 130 }] })
      await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await page.waitFor(`!document.querySelector('.ctx-menu')`, 5000)
      await sleep(300)
      const up = await look()
      check(`${where}: with its menu open, the highlight is a pill around the word`, down.on && down.pill < 32 && down.off <= 1.5 && down.round >= 6 && down.button === 'rgba(0, 0, 0, 0)', down)
      check(`${where}: and nothing stays highlighted after that`, !up.on && up.button === 'rgba(0, 0, 0, 0)', up)
    }
    check(`${where}: no page errors`, page.errors.length === 0, page.errors)
  }
  for (const [where, w, h] of [['phone 320', 320, 700], ['phone 390', 390, 844], ['page', 1280, 900]] as const) {
    const page = await open(`/agents/${runs}`, w, h, w < 700)
    await runFiles(page, where, w < 700, true)
    if (w !== 320 && SHOTS) {
      await theme(page)
      await page.eval(`document.querySelectorAll('.agt-pyfiles')[2].scrollIntoView({ block: 'start' })`)
      await shot(page, `files-${where.replace(/\W+/g, '-')}-light`)
      await theme(page)
    }
    await page.close()
  }
  const win = await open('/', 1440, 900)
  await win.eval(`window.dispatchEvent(new CustomEvent('mvlos:open', { detail: { app: 'agents', props: { thread: ${JSON.stringify(runs)}, t: String(Date.now()) } } }))`)
  await runFiles(win, 'window', false, false)
  await win.close()
  // The share dialog on the page.
  await api(`/api/artifacts/${farm}/shares`, { method: 'POST', json: { kind: 'latest', expiresIn: null } })
  for (const [where, w, h] of [['phone', 390, 844], ['desktop', 1280, 900]] as const) {
    const page = await open(`/agents/${runs}`, w, h, w < 700)
    await page.waitFor(`!!document.querySelector('.agt-art-menu')`, 30_000)
    await page.eval(`document.querySelector('.agt-art').scrollIntoView({ block: 'center' })`)
    await sleep(500)
    await page.eval(`document.querySelector('.agt-art-menu').click()`)
    await page.waitFor(`[...document.querySelectorAll('.ctx-item')].some((e) => e.textContent.startsWith('Share'))`)
    await page.eval(`[...document.querySelectorAll('.ctx-item')].find((e) => e.textContent.startsWith('Share')).click()`)
    await page.waitFor(`!!document.querySelector('.dlg .art-share-link')`)
    const r = await radii(page, ['.dlg', '.dlg .art-share-kinds label', '.dlg .art-share-link', '.dlg .art-share-link .dlg-input', '.dlg .btn'])
    check(`share dialog, ${where}: its options, links and buttons are rounded`, Object.values(r).every((v) => parseFloat(v) >= 10), r)
    await shot(page, `share-${where}-dark`)
    await theme(page)
    await shot(page, `share-${where}-light`)
    await theme(page)
    await page.close()
  }
  if (process.argv.includes('--files')) throw FILES_ONLY

  // --- Back from the Artifacts view ---------------------------------------------------------------
  async function backs(page: P, where: string, pageMode: boolean, restart: () => Promise<void>) {
    for (const how of ['button', 'browser back', 'reload, then the button', 'reload, then browser back'] as const) {
      const reloads = how.startsWith('reload')
      await chatReady(page)
      const was = await toCard(page)
      if (!reloads) await type(page, 'half written')
      await openFull(page)
      if (reloads) await restart()
      if (how.endsWith('button')) await inApp(page)
      else await browserBack(page)
      await backInChat(page)
      const at = await top(page)
      check(`${where}: ${how} returns to the chat where it was`, near(at, was) && (await page.eval<string>(`document.querySelector('.agt-title').textContent`)).includes('The clock'), { was, at })
      if (!reloads) check(`${where}: ${how} keeps the message box`, (await box(page)) === 'half written', await box(page))
      if (pageMode) check(`${where}: ${how} is at the chat's address`, (await page.eval<string>(`location.pathname`)) === `/agents/${thread}`, await page.eval(`location.pathname`))
      await page.eval(`(() => { const t = document.querySelector('.agt-composer textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, ''); t.dispatchEvent(new Event('input', { bubbles: true })) })()`)
    }
  }
  const agents = await open(`/agents/${thread}`)
  await backs(agents, 'page', true, async () => {
    await reload(agents)
    await agents.waitFor(`!!document.querySelector('.art-viewer iframe')`, 20_000)
  })
  // From the gallery, Back still goes to the gallery.
  await chatReady(agents)
  await agents.clickText('.agp-nav button', 'Artifacts')
  await agents.waitFor(`!!document.querySelector('.art-card')`)
  await agents.clickText('.art-card')
  await agents.waitFor(`!!document.querySelector('.art-viewer iframe')`)
  await inApp(agents)
  await agents.waitFor(`!!document.querySelector('.art-gallery')`)
  check('opened from the gallery, Back goes to the gallery', true)

  // --- the panel ----------------------------------------------------------------------------------
  await agents.send('Page.navigate', { url: `${origin}/agents/${thread}` })
  await ready(agents)
  await chatReady(agents)
  await agents.eval(`localStorage.removeItem('mvlos.agents.artifactWidth')`)
  const PANEL = `document.querySelector('.agt-artpanel')`
  const pageState = () => agents.eval<{ born: string; ticks: number; w: number; h: number; label: string }>(`window.__page`)
  const settle = () => sleep(600)
  const chatWas = await toCard(agents)
  await agents.clickText('.agt-art-head .btn', 'Open')
  await agents.waitFor(`!!${PANEL}?.querySelector('iframe') && !!window.__page`, 20_000)
  await settle()
  const rects = await agents.eval<{ chat: number; panel: number; left: number; chatRight: number }>(`(() => { const c = ${SCROLL}.getBoundingClientRect(), p = ${PANEL}.getBoundingClientRect(); return { chat: c.width, panel: p.width, left: p.left, chatRight: c.right } })()`)
  check('Open shows the artifact beside the chat', rects.chat >= 320 && rects.panel >= 300 && rects.chatRight <= rects.left + 1, rects)
  check('the chat keeps its place as the panel opens (scrolled up)', Math.abs((await top(agents)) - chatWas) < 200 && !(await atEnd(agents)), { chatWas, at: await top(agents) })
  await type(agents, 'still typing')
  check('the chat stays usable', (await box(agents)) === 'still typing')
  const born = (await pageState()).born
  const same = async (what: string) => {
    await settle()
    const s = await pageState()
    check(`${what}: the page did not load again`, s.born === born && (await agents.eval<number>(`window.__borns.size`)) === 1, { born, s, borns: await agents.eval(`[...window.__borns]`) })
    return s
  }
  const readout = () => agents.eval<string>(`document.querySelector('.agt-artpanel-dims').textContent`)
  let s = await pageState()
  check('the size shown is the page’s', (await readout()) === `${s.w} × ${s.h}`, { shown: await readout(), s })
  await shot(agents, 'desktop-side-by-side-dark')

  // Drag the edge, over the frame, with the mouse.
  const handle = () => agents.eval<{ x: number; y: number }>(`(() => { const r = document.querySelector('.agt-artpanel-resize').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`)
  const width = () => agents.eval<number>(`Math.round(${PANEL}.getBoundingClientRect().width)`)
  const mouse = (t: string, x: number, y: number, buttons: number) => agents.send('Input.dispatchMouseEvent', { type: t, x, y, button: 'left', buttons, clickCount: 1 })
  let at = await handle()
  let w = await width()
  await mouse('mouseMoved', at.x, at.y, 0)
  await mouse('mousePressed', at.x, at.y, 1)
  for (const dx of [40, 120, 200]) await mouse('mouseMoved', at.x + dx, at.y, 1)
  await mouse('mouseReleased', at.x + 200, at.y, 0)
  await settle()
  check('mouse drag to the right, over the frame, narrows the panel', Math.abs((await width()) - Math.max(300, w - 200)) <= 2, { w, now: await width() })
  at = await handle()
  w = await width()
  await mouse('mousePressed', at.x, at.y, 1)
  for (const dx of [-60, -150, -250]) await mouse('mouseMoved', at.x + dx, at.y, 1)
  await mouse('mouseReleased', at.x - 250, at.y, 0)
  await settle()
  check('and to the left widens it', Math.abs((await width()) - (w + 250)) <= 2, { w, now: await width() })
  s = await same('mouse drag')
  check('the page saw the new width', (await readout()) === `${s.w} × ${s.h}` && Math.abs(s.w - (await width())) <= 2, { s, w: await width() })

  // The same with a finger.
  await agents.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
  at = await handle()
  w = await width()
  await agents.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: at.x, y: at.y }] })
  for (const dx of [30, 80, 140]) await agents.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: at.x + dx, y: at.y }] })
  await agents.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await settle()
  check('touch drag resizes too', Math.abs((await width()) - (w - 140)) <= 2, { w, now: await width() })
  await agents.send('Emulation.setTouchEmulationEnabled', { enabled: false })
  await same('touch drag')

  // Keyboard.
  const key = async (k: string, vk: number) => {
    for (const t of ['keyDown', 'keyUp']) await agents.send('Input.dispatchKeyEvent', { type: t, key: k, code: k, windowsVirtualKeyCode: vk })
  }
  await agents.eval(`document.querySelector('.agt-artpanel-resize').focus()`)
  w = await width()
  await key('ArrowLeft', 37)
  check('Arrow Left widens by a step', (await width()) === w + 16, { w, now: await width() })
  await key('ArrowRight', 39)
  await key('ArrowRight', 39)
  check('Arrow Right narrows', (await width()) === w - 16, { w, now: await width() })
  await key('Home', 36)
  const aria = () => agents.eval<{ min: number; max: number; now: number }>(`(() => { const e = document.querySelector('.agt-artpanel-resize'); return { min: +e.getAttribute('aria-valuemin'), max: +e.getAttribute('aria-valuemax'), now: +e.getAttribute('aria-valuenow') } })()`)
  check('Home: the narrowest, told in aria values', (await width()) === (await aria()).min && (await aria()).now === (await aria()).min, await aria())
  await key('End', 35)
  check('End: the widest leaves the chat its minimum', (await width()) === (await aria()).max && (await agents.eval<number>(`${SCROLL}.getBoundingClientRect().width`)) >= 319, await aria())
  await key('Enter', 13)
  const usual = await width()
  await key('ArrowLeft', 37)
  at = await handle()
  for (const t of ['mousePressed', 'mouseReleased', 'mousePressed', 'mouseReleased'].entries())
    await agents.send('Input.dispatchMouseEvent', { type: t[1], x: at.x, y: at.y, button: 'left', clickCount: t[0] < 2 ? 1 : 2 })
  await sleep(300)
  check('double click: the usual width', (await width()) === usual, { usual, now: await width() })
  await same('keyboard and double click')

  // Presets.
  const preset = async (id: string) => {
    await agents.eval(`(() => { const e = document.querySelector('.agt-artpanel-preset'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(e, ${JSON.stringify(id)}); e.dispatchEvent(new Event('change', { bubbles: true })) })()`)
    await settle()
  }
  const inStage = () => agents.eval<boolean>(`(() => { const a = document.querySelector('.agt-artpanel-stage').getBoundingClientRect(), b = document.querySelector('.agt-artpanel-page').getBoundingClientRect(); return b.left >= a.left - 1 && b.right <= a.right + 1 && b.top >= a.top - 1 && b.bottom <= a.bottom + 1 })()`)
  for (const [id, pw, ph] of [['phone', 390, 844], ['tablet', 820, 1180], ['desktop', 1440, 900], ['square', 1000, 1000]] as const) {
    await preset(id)
    s = await same(`${id} preset`)
    check(`${id}: the page is ${pw} × ${ph}`, s.w === pw && s.h === ph, s)
    const text = await readout()
    check(`${id}: says its size${text.includes('%') ? ' and scale' : ''}, and fits the panel`, text.startsWith(`${pw} × ${ph}`) && (await inStage()), text)
    if (id === 'phone') await shot(agents, 'panel-phone-preset')
  }
  check('the desktop preset is scaled down', await preset('desktop').then(readout).then((t) => /· \d+%$/.test(t)), await readout())
  await agents.clickText('.agt-artpanel-bar button[aria-label="Rotate"]')
  s = await same('rotate')
  check('rotate swaps width and height', s.w === 900 && s.h === 1440, s)
  await agents.clickText('.agt-artpanel-bar button[aria-label="Rotate"]')
  await preset('fit')

  // Full screen and back.
  const sideWidth = await width()
  await agents.clickText('.agt-artpanel-bar button[aria-label="Full screen"]')
  s = await same('full screen')
  check('full screen fills the app', s.w === 1440, { s, width: await width() })
  await shot(agents, 'full-screen')
  await key('Escape', 27)
  await settle()
  check('Escape leaves it', (await width()) === sideWidth, { sideWidth, now: await width() })
  await agents.clickText('.agt-artpanel-bar button[aria-label="Full screen"]')
  await sleep(300)
  await agents.clickText('.agt-artpanel-bar button[aria-label="Leave full screen"]')
  await same('full screen and back')
  check('the button leaves it too', (await width()) === sideWidth)
  check('the counter kept going', (await pageState()).ticks > 50, await pageState())

  // Saves work from the panel.
  let saved: unknown = null
  for (let i = 0; i < 40 && !saved; i++, await sleep(500)) saved = (await api(`/api/artifacts/${artifact}/saves`)).saves?.length ? true : null
  check('what the page saves reaches the server', !!saved)

  // A chat at its end stays there: open, resize, close, and while an answer streams.
  await agents.eval(`${SCROLL}.scrollTop = ${SCROLL}.scrollHeight`)
  await sleep(400)
  await type(agents, ' STREAM')
  await agents.eval(`(() => { const t = document.querySelector('.agt-composer textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, 'STREAM please'); t.dispatchEvent(new Event('input', { bubbles: true })) })()`)
  await sleep(200)
  await agents.clickText('.agt-send')
  await agents.waitFor(`document.querySelector('.agt-chat').textContent.includes('Streamed paragraph 3')`, 20_000)
  await agents.eval(`document.querySelector('.agt-artpanel-resize').focus()`)
  await key('End', 35)
  await sleep(500)
  check('streaming: at the end after widening the panel', await atEnd(agents))
  await key('Home', 36)
  await sleep(500)
  check('streaming: at the end after narrowing it', await atEnd(agents))
  await agents.clickText('.agt-artpanel-bar button[aria-label="Close the artifact"]')
  await sleep(500)
  check('streaming: at the end after closing it', await atEnd(agents))
  await agents.waitFor(`document.querySelector('.agt-chat').textContent.includes('Streamed paragraph 40') && !document.querySelector('.agt-send.is-stop')`, 30_000)
  await sleep(500)
  check('and when the answer is in', await atEnd(agents))

  // Scrolled up: resizing and closing leave the reader where they are.
  await toCard(agents)
  await agents.clickText('.agt-art-head .btn', 'Open')
  await agents.waitFor(`!!${PANEL}?.querySelector('iframe')`)
  await settle()
  const firstShown = () => agents.eval<string>(`(() => { const s = ${SCROLL}, t = s.getBoundingClientRect().top; const e = [...s.querySelectorAll('.agt-user-wrap, .agt-art, .agt-answer')].find((e) => e.getBoundingClientRect().bottom > t + 40); return e?.textContent.slice(0, 40) })()`)
  const reading = await firstShown()
  await agents.eval(`document.querySelector('.agt-artpanel-resize').focus()`)
  await key('End', 35)
  await settle()
  await key('Enter', 13)
  await settle()
  check('scrolled up: resizing does not jump to the end', !(await atEnd(agents)) && (await firstShown()) === reading, { reading, now: await firstShown() })

  // Closing: the panel goes, focus returns to what opened it.
  await agents.clickText('.agt-artpanel-bar button[aria-label="Close the artifact"]')
  await sleep(400)
  check('Close removes the panel', !(await agents.eval<boolean>(`!!${PANEL}`)))
  check('and gives focus back to Open', (await agents.eval<string>(`document.activeElement?.textContent`)) === 'Open', await agents.eval(`document.activeElement?.outerHTML.slice(0, 80)`))
  check('no history entry is left behind', !(await agents.eval<unknown>(`history.state?.agArt`)) && (await agents.eval<string>(`location.pathname`)) === `/agents/${thread}`)

  // The browser's Back closes the panel.
  await agents.clickText('.agt-art-head .btn', 'Open')
  await agents.waitFor(`!!${PANEL}`)
  await sleep(300)
  await browserBack(agents)
  await agents.waitFor(`!${PANEL}`, 5000)
  check('browser Back closes the panel, on the same chat', (await agents.eval<string>(`location.pathname`)) === `/agents/${thread}`)

  // A link in an answer opens the panel too.
  await agents.clickText('.agt-answer a', 'open it')
  await agents.waitFor(`!!${PANEL}?.querySelector('iframe')`, 10_000)
  check('a link to the artifact opens it in the panel', true)

  // Each chat keeps its own panel; a reload keeps it.
  await agents.clickText('.agp-side .agp-item', 'Something else')
  await agents.waitFor(`document.querySelector('.agt-title')?.textContent.includes('Something else')`)
  await sleep(500)
  check('another chat has no panel', !(await agents.eval<boolean>(`!!${PANEL}`)) && (await agents.eval<string>(`location.pathname`)) === `/agents/${other}`)
  await agents.clickText('.agp-side .agp-item', 'The clock')
  await agents.waitFor(`!!${PANEL}?.querySelector('iframe')`, 10_000)
  check('coming back has it again', true)
  await reload(agents)
  await agents.waitFor(`!!${PANEL}?.querySelector('iframe')`, 20_000)
  check('a reload keeps the panel', true)

  // Open in Artifacts from the panel, and back to chat and panel.
  await chatReady(agents)
  await agents.clickText('.agt-artpanel-bar button[aria-label="Menu"]')
  await agents.clickText('.ctx-item', 'Open in Artifacts')
  await agents.waitFor(`!!document.querySelector('.art-viewer iframe') && !${PANEL}`, 10_000)
  await inApp(agents)
  await agents.waitFor(`!!${PANEL}?.querySelector('iframe') && !document.querySelector('.art-viewer')`, 10_000)
  check('Open in Artifacts from the panel, and Back: chat and panel again', true)

  // A new version from an agent turn shows by itself.
  const ask = async (text: string) => {
    await agents.waitFor(`!document.querySelector('.agt-send.is-stop')`, 30_000)
    await type(agents, text)
    await sleep(200)
    await agents.clickText('.agt-send')
  }
  await ask(`UPDATE ${artifact} V2`)
  await agents.waitFor(`window.__page?.label === 'V2'`, 30_000).catch(async (e) => {
    console.log('DBG', (await api(`/api/artifacts/${artifact}`)).currentVersion, db.prepare('SELECT role, substr(content,1,200) c, tool_name FROM agent_messages WHERE thread_id = ? ORDER BY id DESC LIMIT 5').all(thread), await agents.eval(`JSON.stringify([location.pathname, window.__page, !!document.querySelector('.agt-artpanel'), document.querySelector('.agt-artpanel .art-version')?.textContent, document.querySelector('.agt-composer textarea')?.value])`))
    throw e
  })
  await agents.waitFor(`document.querySelector('.agt-artpanel-note').textContent === 'Updated to v2'`, 5000)
  check('a new version shows by itself, and says so', (await agents.eval<string>(`${PANEL}.querySelector('.art-version:has([aria-label="Version"])').textContent`)).startsWith('v2'))
  // An older version the user picked stays.
  await agents.eval(`(() => { const e = ${PANEL}.querySelector('select[aria-label="Version"]'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(e, '1'); e.dispatchEvent(new Event('change', { bubbles: true })) })()`)
  await agents.waitFor(`window.__page?.label === 'V1'`, 10_000)
  const pickedBorn = (await pageState()).born
  await ask(`UPDATE ${artifact} V3`)
  await agents.waitFor(`[...${PANEL}.querySelectorAll('select[aria-label="Version"] option')].length === 3`, 30_000)
  await sleep(1000)
  s = await pageState()
  check('a picked older version stays when a new one is made', s.label === 'V1' && s.born === pickedBorn && (await agents.eval<string>(`${PANEL}.querySelector('.art-version:has([aria-label="Version"])').textContent`)).startsWith('v1'), s)

  // Light theme.
  await agents.eval(`import('/src/os/theme.ts').then((m) => m.toggleMode())`)
  await sleep(600)
  await shot(agents, 'desktop-side-by-side-light')
  await agents.eval(`import('/src/os/theme.ts').then((m) => m.toggleMode())`)
  check('no page errors (page)', agents.errors.length === 0, agents.errors)
  await agents.close()

  // --- phone --------------------------------------------------------------------------------------
  const phone = await open(`/agents/${thread}`, 390, 844, true)
  await backs(phone, 'phone', true, async () => {
    await reload(phone)
    await phone.waitFor(`!!document.querySelector('.art-viewer iframe')`, 20_000)
  })
  await chatReady(phone)
  const phoneWas = await toCard(phone)
  await type(phone, 'on the phone')
  await phone.clickText('.agt-art-head .btn', 'Open')
  await phone.waitFor(`!!document.querySelector('.agt-artpanel.is-cover iframe') && window.__page?.w === 390`, 20_000)
  check('phone: the panel covers the chat full width', (await phone.eval<number>(`document.querySelector('.agt-artpanel').getBoundingClientRect().width`)) === 390 && !(await phone.eval<boolean>(`!!document.querySelector('.agt-artpanel-resize')`)))
  const targets = await phone.eval<number[]>(`[...document.querySelectorAll('.agt-artpanel-bar button, .agt-artpanel-bar label')].map((e) => Math.round(e.getBoundingClientRect().height)).filter(Boolean)`)
  check('phone: touch-sized controls, all on screen', Math.min(...targets) >= 40 && (await phone.eval<boolean>(`[...document.querySelectorAll('.agt-artpanel-bar > *')].every((e) => { const r = e.getBoundingClientRect(); return r.right <= 391 && r.left >= -1 })`)), targets)
  await shot(phone, 'phone-panel')
  await phone.clickText('.agt-artpanel-back')
  await sleep(500)
  check('phone: Back to the chat keeps place and text', near(await top(phone), phoneWas) && (await box(phone)) === 'on the phone' && !(await phone.eval<boolean>(`!!document.querySelector('.agt-artpanel')`)), { phoneWas, now: await top(phone), box: await box(phone) })
  await shot(phone, 'phone-chat')
  await phone.clickText('.agt-art-head .btn', 'Open')
  await phone.waitFor(`!!document.querySelector('.agt-artpanel')`)
  await sleep(300)
  await browserBack(phone)
  await phone.waitFor(`!document.querySelector('.agt-artpanel')`, 5000)
  check('phone: the browser’s Back closes the panel too', near(await top(phone), phoneWas))
  await phone.eval(`(() => { const t = document.querySelector('.agt-composer textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, ''); t.dispatchEvent(new Event('input', { bubbles: true })) })()`)
  check('no page errors (phone)', phone.errors.length === 0, phone.errors)
  await phone.close()

  // --- the bar: one row at every width --------------------------------------------------------------
  type Bar = { height: number; w: number; bad: string[]; title: number; fromRight: Record<string, number>; shown: string[] }
  /** What is wrong with the bar right now: more than one row, or something overlapping or cut off. */
  const BAR = `(() => {
    const panel = document.querySelector('.agt-artpanel'), bar = panel.querySelector('.agt-artpanel-bar'), b = bar.getBoundingClientRect(), stage = panel.querySelector('.agt-artpanel-stage').getBoundingClientRect(), bad = [], fromRight = {}
    const name = (e) => e.matches('h2') ? 'title' : e.matches('.agt-artpanel-dims') ? 'dims' : (e.getAttribute('aria-label') ?? e.querySelector('select')?.getAttribute('aria-label') ?? e.className)
    const all = [...bar.children].map((e) => ({ e, n: name(e), r: e.getBoundingClientRect() })).filter((x) => x.r.width || x.r.height)
    if (panel.querySelectorAll('.agt-artpanel-bar').length !== 1 || Math.abs(stage.top - b.bottom) > 1) bad.push('more than one bar')
    for (const [i, x] of all.entries()) {
      if (x.r.left < b.left - 0.5 || x.r.right > b.right + 0.5 || x.r.top < b.top || x.r.bottom > b.bottom) bad.push(x.n + ' outside')
      if (Math.abs((x.r.top + x.r.bottom) / 2 - (b.top + b.bottom) / 2) > 2) bad.push(x.n + ' not on the row')
      if (i && x.r.left < all[i - 1].r.right) bad.push(x.n + ' over ' + all[i - 1].n)
      if (x.n !== 'title' && x.e.scrollWidth > x.e.clientWidth + 1) bad.push(x.n + ' cut off')
      const hit = document.elementFromPoint((x.r.left + x.r.right) / 2, (x.r.top + x.r.bottom) / 2)
      if (!x.e.contains(hit)) bad.push(x.n + ' not reachable')
      if (['Version', 'Full screen', 'Menu', 'Close the artifact'].includes(x.n)) fromRight[x.n] = Math.round(b.right - x.r.right)
      if (matchMedia('(pointer: coarse)').matches && x.e.matches('button, label') && (x.r.height < 40 || x.r.width < 40)) bad.push(x.n + ' too small for a finger')
    }
    const note = panel.querySelector('.agt-artpanel-note')
    if (note.textContent) { const n = note.getBoundingClientRect(); if (n.left < stage.left || n.right > stage.right || n.top < stage.top || note.scrollWidth > note.clientWidth + 1) bad.push('note cut off') }
    return { height: b.height, w: Math.round(panel.getBoundingClientRect().width), bad, title: Math.round(all.find((x) => x.n === 'title').r.width), fromRight, shown: all.map((x) => x.n) }
  })()`
  const tap = async (page: P, sel: string, text?: string) => {
    const at = await page.eval<{ x: number; y: number } | null>(`(() => { const e = [...document.querySelectorAll(${JSON.stringify(sel)})].find((e) => e.getBoundingClientRect().width && ${text ? `e.textContent.includes(${JSON.stringify(text)})` : 'true'}); if (!e) return null; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`)
    if (!at) throw new Error(`Nothing to tap: ${sel} ${text ?? ''}`)
    await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] })
    await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await sleep(250)
  }
  const MENU = '.agt-artpanel button[aria-label="Menu"]'
  /** A page size from the menu, by touch. */
  const tapSize = async (page: P, label: string) => {
    await tap(page, MENU)
    await tap(page, '.ctx-item', 'Page size')
    await tap(page, '.ctx-menu ~ .ctx-menu .ctx-item', label)
    await sleep(400)
  }
  const openLong = async (page: P) => {
    await chatReady(page)
    await toCard(page)
    await page.clickText('.agt-art-head .btn', 'Open')
    await page.waitFor(`!!document.querySelector('.agt-artpanel iframe') && window.__page?.label === 'L'`, 20_000)
    await sleep(500)
    return page.eval<string>(`window.__page.born`)
  }
  const light = (page: P) => page.eval(`import('/src/os/theme.ts').then((m) => m.toggleMode())`)

  const small = await open(`/agents/${long}`, 390, 844, true)
  let first = await openLong(small)
  const at390 = (width: number) => small.send('Emulation.setDeviceMetricsOverride', { width, height: 844, deviceScaleFactor: 2, mobile: true })
  const phones = async (what: string) => {
    for (const width of [320, 390, 440]) {
      await at390(width)
      await sleep(what.includes('note') ? 100 : 350)
      const bar = await small.eval<Bar>(BAR)
      check(`${width}px, ${what}: one row of ${bar.height}px, nothing overlapping or cut off (title ${bar.title}px)`, !bar.bad.length && bar.height <= 48 && bar.title >= 40 && bar.w === width, bar)
    }
    await at390(390)
    await sleep(300)
  }
  await phones('Fit')
  await shot(small, 'bar-390-dark')
  await tap(small, MENU)
  check('phone menu: Page size comes first and says the size', (await small.eval<string>(`document.querySelector('.ctx-item').textContent`)).startsWith('Page sizeFit · 390 × '), await small.eval(`document.querySelector('.ctx-item').textContent`))
  check('phone menu: under its button', await small.eval<boolean>(`Math.abs(document.querySelector('.ctx-menu').getBoundingClientRect().right - document.querySelector(${JSON.stringify(MENU)}).getBoundingClientRect().right) <= 4`))
  await shot(small, 'bar-390-menu-dark')
  await tap(small, '.ctx-item', 'Page size')
  check('phone menu: the sizes open by touch, the current one marked, all on screen', await small.eval<boolean>(`(() => { const m = [...document.querySelectorAll('.ctx-menu')].at(-1), r = m.getBoundingClientRect(); const on = [...m.querySelectorAll('.ctx-item')].filter((e) => e.textContent.startsWith('✓')); return m.querySelectorAll('.ctx-item').length === 6 && on.length === 1 && on[0].textContent.includes('Fit') && r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight })()`))
  await shot(small, 'bar-390-sizes-dark')
  await tap(small, '.ctx-menu ~ .ctx-menu .ctx-item', 'Desktop')
  await sleep(400)
  let page390 = await small.eval<{ born: string; w: number; h: number }>(`window.__page`)
  check('phone: Desktop from the menu gives 1440 × 900, the page not loaded again', page390.w === 1440 && page390.h === 900 && page390.born === first, page390)
  await phones('Desktop')
  await shot(small, 'bar-390-preset-dark')
  await tapSize(small, 'Rotate')
  page390 = await small.eval(`window.__page`)
  check('phone: Rotate from the menu', page390.w === 900 && page390.h === 1440 && page390.born === first, page390)
  await tap(small, '.agt-artpanel-chip')
  await sleep(500)
  page390 = await small.eval(`window.__page`)
  check('phone: a tap on the size in the bar goes back to Fit', page390.w === 390 && page390.born === first && !(await small.eval<boolean>(`!!document.querySelector('.agt-artpanel-chip')`)), page390)
  await tap(small, '.agt-artpanel button[aria-label="Full screen"]')
  const fullBar = await small.eval<Bar>(BAR)
  check('phone: one row in full screen too', !fullBar.bad.length && fullBar.height <= 48, fullBar)
  await tap(small, '.agt-artpanel button[aria-label="Leave full screen"]')
  check('phone: never loaded again', (await small.eval<number>(`window.__borns.size`)) === 1)
  await light(small)
  await sleep(500)
  await shot(small, 'bar-390-light')
  await tap(small, MENU)
  await shot(small, 'bar-390-menu-light')
  await small.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await light(small)
  await sleep(300)
  // A new version while it is open: the note, at every phone width, moves nothing.
  const newVersion = async (page: P, label: string, n: number) => {
    await api(`/api/artifacts/${longOne}/versions`, { method: 'POST', json: { files: [{ path: 'index.html', text: page1(label) }] } })
    await page.eval(`import('/src/data/artifactfs.ts').then((m) => m.loadArtifactList(true)).then(() => {})`)
    await page.waitFor(`document.querySelector('.agt-artpanel-note').textContent === 'Updated to v${n}'`, 5000)
  }
  const beforeNote = await small.eval<Bar>(BAR)
  await newVersion(small, 'L', 124)
  const withNote = await small.eval<Bar>(BAR)
  check('phone: “Updated to v124” shows without moving the bar or the page', JSON.stringify(beforeNote) === JSON.stringify(withNote), { beforeNote, withNote })
  await shot(small, 'bar-390-note-dark')
  await phones('note shown')
  check('phone: the note was still there', await small.eval<boolean>(`!!document.querySelector('.agt-artpanel-note').textContent`))
  check('no page errors (phone bar)', small.errors.length === 0, small.errors)
  // The Artifacts app's own viewer has one row already.
  await tap(small, MENU)
  await tap(small, '.ctx-item', 'Open in Artifacts')
  await small.waitFor(`!!document.querySelector('.art-viewer .art-bar')`, 10_000)
  await sleep(500)
  const viewer = await small.eval<{ height: number; rows: number }>(`(() => { const b = document.querySelector('.art-viewer .art-bar'); return { height: b.getBoundingClientRect().height, rows: new Set([...b.children].map((e) => { const r = e.getBoundingClientRect(); return Math.round((r.top + r.bottom) / 2) })).size } })()`)
  check(`phone: the Artifacts viewer’s bar is one row (${viewer.height}px)`, viewer.height <= 56 && viewer.rows <= 2, viewer)
  await shot(small, 'viewer-390-dark')
  await small.close()

  // Beside the chat, from 300 px to over 900, with the keys that resize it.
  const beside = await open(`/agents/${long}`, 1640, 900)
  first = await openLong(beside)
  const press = async (k: string, vk: number, modifiers = 0) => {
    for (const t of ['keyDown', 'keyUp']) await beside.send('Input.dispatchKeyEvent', { type: t, key: k, code: k, windowsVirtualKeyCode: vk, modifiers, ...(k === 'Enter' && t === 'keyDown' ? { text: '\r' } : {}) })
    await sleep(60)
  }
  const pick = async (id: string) => {
    await beside.eval(`(() => { const e = document.querySelector('.agt-artpanel-preset'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(e, ${JSON.stringify(id)}); e.dispatchEvent(new Event('change', { bubbles: true })) })()`)
    await sleep(300)
  }
  for (const touch of [false, true]) {
    await beside.send('Emulation.setDeviceMetricsOverride', { width: 1640, height: 900, deviceScaleFactor: 1, mobile: touch })
    await beside.send('Emulation.setTouchEmulationEnabled', { enabled: touch, maxTouchPoints: 5 })
    await sleep(500)
    const coarse = await beside.eval<boolean>(`matchMedia('(pointer: coarse)').matches`)
    if (touch !== coarse) check(`the pointer is ${touch ? 'coarse' : 'fine'}`, false)
    for (const id of ['fit', 'desktop']) {
      await pick(id)
      await beside.eval(`document.querySelector('.agt-artpanel-resize').focus()`)
      await press('Home', 36)
      const seen: Bar[] = [await beside.eval<Bar>(BAR)]
      while (seen.at(-1)!.w < 900 && seen.length < 60) {
        await press('ArrowLeft', 37)
        seen.push(await beside.eval<Bar>(BAR))
      }
      const wrong = seen.filter((x) => x.bad.length || x.height !== seen[0].height || x.height > 48 || x.title < 40)
      const what = `${touch ? 'touch' : 'mouse'}, ${id}`
      check(`${seen[0].w} to ${seen.at(-1)!.w}px beside the chat (${what}): one row of ${seen[0].height}px at ${seen.length} widths, narrowest title ${Math.min(...seen.map((x) => x.title))}px`, seen[0].w === 300 && seen.at(-1)!.w >= 900 && !wrong.length, wrong.slice(0, 5))
      check(`${what}: version, full screen, menu and close never move`, new Set(seen.map((x) => JSON.stringify(x.fromRight))).size === 1 && Object.keys(seen[0].fromRight).length === 4, seen.map((x) => x.fromRight).slice(0, 3))
      const turns = seen.map((x) => x.shown.includes('Rotate'))
      check(`${what}: the size is inline from one width up`, turns.lastIndexOf(false) + 1 === turns.indexOf(true) && turns.at(-1)! && seen.every((x) => x.shown.includes('Rotate') === x.shown.includes('dims') && x.shown.includes('Page size: Desktop. Back to Fit') === (id === 'desktop' && !x.shown.includes('Rotate'))))
    }
    await pick('fit')
  }
  await beside.send('Emulation.setTouchEmulationEnabled', { enabled: false })
  await beside.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
  await sleep(500)
  check('beside the chat: never loaded again', (await beside.eval<number>(`window.__borns.size`)) === 1 && (await beside.eval<string>(`window.__page.born`)) === first)

  // By keyboard: the menu, the sizes, one of them, and focus back on the menu button.
  await beside.eval(`document.querySelector('.agt-artpanel-resize').focus()`)
  await press('Home', 36)
  await beside.eval(`document.querySelector(${JSON.stringify(MENU)}).focus()`)
  const focused = () => beside.eval<string>(`document.activeElement.getAttribute('aria-label') ?? document.activeElement.textContent`)
  await press('Enter', 13)
  await sleep(200)
  check('keyboard: the menu opens on Page size', (await focused()).startsWith('Page size'), await focused())
  await press('Enter', 13)
  await sleep(200)
  check('keyboard: and then on the first size', (await focused()).includes('Fills the panel'), await focused())
  await press('Tab', 9)
  await press('Enter', 13)
  await sleep(500)
  check('keyboard: Phone is chosen, focus is on the menu button', (await beside.eval<number>(`window.__page.w`)) === 390 && (await focused()) === 'Menu', await focused())
  await shot(beside, 'bar-beside-300-preset-dark')
  await beside.eval(`document.querySelector('.agt-artpanel-chip').focus()`)
  await press('Enter', 13)
  await sleep(300)
  check('keyboard: Back to Fit, focus is on the menu button', (await beside.eval<number>(`window.__page.w`)) === 299 && (await focused()) === 'Menu', [await focused(), await beside.eval(`window.__page.w`)])
  await beside.eval(`document.querySelector('.agt-artpanel-resize').focus()`)
  await press('Enter', 13)
  await newVersion(beside, 'L', 125)
  const noted = await beside.eval<Bar>(BAR)
  check('beside the chat: the note fits', !noted.bad.length, noted)
  await shot(beside, 'bar-beside-note-dark')
  await beside.waitFor(`!document.querySelector('.agt-artpanel-note').textContent`, 8000)
  for (const mode of ['dark', 'light']) {
    await shot(beside, `bar-beside-${mode}`)
    await beside.clickText(MENU)
    await beside.clickText('.ctx-item', 'Page size')
    await shot(beside, `bar-beside-menu-${mode}`)
    await beside.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    await light(beside)
    await sleep(500)
  }
  check('no page errors (bar beside the chat)', beside.errors.length === 0, beside.errors)
  await beside.close()

  // --- the window on the desktop ------------------------------------------------------------------
  const desk = await open('/')
  const openAgents = () => desk.eval(`window.dispatchEvent(new CustomEvent('mvlos:open', { detail: { app: 'agents', props: { thread: ${JSON.stringify(thread)}, t: String(Date.now()) } } }))`)
  await openAgents()
  await chatReady(desk)
  // A real click first: the guard that catches the browser's Back is armed by one.
  await desk.clickText('.window[data-app="agents"] .agt-toolbar')
  await backs(desk, 'window', false, async () => {
    await sleep(1500)
    await reload(desk)
    await desk.waitFor(`!!document.querySelector('.art-viewer iframe')`, 30_000)
    await desk.clickText('.window[data-app="artifacts"], .window[data-app="agents"] .art-title')
  })
  await chatReady(desk)
  await desk.clickText('.agt-art-head .btn', 'Open')
  await desk.waitFor(`!!document.querySelector('.window[data-app="agents"] .agt-artpanel iframe') && !!window.__page`, 20_000)
  await sleep(600)
  check('window: the panel is beside the chat at the usual window size', await desk.eval<boolean>(`!!document.querySelector('.agt-artpanel:not(.is-cover)')`))
  check('window: the sidebar stays beside it', await desk.eval<boolean>(`document.querySelector('.window[data-app="agents"] .agt-side').offsetWidth > 100`))
  await shot(desk, 'window-side-by-side')
  for (const id of ['desktop', 'fit']) {
    await desk.eval(`(() => { const e = document.querySelector('.agt-artpanel-preset'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(e, '${id}'); e.dispatchEvent(new Event('change', { bubbles: true })) })()`)
    await sleep(300)
    const bar = await desk.eval<Bar>(BAR)
    check(`window, ${id}: the bar is one row of ${bar.height}px at ${bar.w}px`, !bar.bad.length && bar.height <= 48, bar)
  }
  const winBorn = await desk.eval<string>(`window.__page.born`)
  await browserBack(desk)
  await desk.waitFor(`!document.querySelector('.agt-artpanel')`, 5000)
  check('window: the browser’s Back closes the panel', true)
  await desk.clickText('.agt-art-head .btn', 'Open')
  await desk.waitFor(`!!document.querySelector('.agt-artpanel iframe') && window.__page.born !== ${JSON.stringify(winBorn)}`, 20_000)
  await sleep(500)
  const born2 = await desk.eval<string>(`window.__page.born`)
  // A window too narrow for both: the panel covers the chat, and widening it again does not reload.
  const resizeWindow = async (by: number) => {
    const at = await desk.eval<{ x: number; y: number }>(`(() => { const r = document.querySelector('.window[data-app="agents"] .rz-e').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`)
    const send = (t: string, x: number, buttons: number) => desk.send('Input.dispatchMouseEvent', { type: t, x, y: at.y, button: 'left', buttons, clickCount: 1 })
    await send('mouseMoved', at.x, 0)
    await send('mousePressed', at.x, 1)
    for (const k of [0.3, 0.7, 1]) await send('mouseMoved', at.x + by * k, 1)
    await send('mouseReleased', at.x + by, 0)
    await sleep(700)
  }
  await resizeWindow(-400)
  const narrowOk = await desk.eval<boolean>(`(() => { const p = document.querySelector('.agt-artpanel.is-cover'); const w = document.querySelector('.window[data-app="agents"] .agt'); return !!p && Math.abs(p.getBoundingClientRect().width - w.getBoundingClientRect().width) <= 2 })()`)
  check('window: narrowed, the panel covers the chat', narrowOk, await desk.eval(`document.querySelector('.window[data-app="agents"] .agt').getBoundingClientRect().width`))
  await shot(desk, 'window-narrow')
  await resizeWindow(400)
  check('window: widened again, side by side, the page not loaded again', (await desk.eval<boolean>(`!!document.querySelector('.agt-artpanel:not(.is-cover)')`)) && (await desk.eval<string>(`window.__page.born`)) === born2)
  check('no page errors (window)', desk.errors.length === 0, desk.errors)
  await desk.close()
} catch (e) {
  if (e !== FILES_ONLY) {
    failed++
    console.log('FAIL', (e as Error).message)
  }
} finally {
  await browser?.close()
  stopVite()
  ollama.close()
  rmSync(data, { recursive: true, force: true })
}
if (failed) {
  console.log(`\n${failed} failed`)
  process.exit(1)
}
console.log('\nagents artifact panel: all passed')
process.exit(0)
