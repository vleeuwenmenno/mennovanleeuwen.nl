// Opening an existing Agents thread on a slow connection, in the repository's muted headless
// Chromium against its own Vite dev server, with a scratch DATA_DIR, a test account and made-up
// threads:
//
//   pnpm check:agents-thread-open                  (THREAD_OPEN_PORT=5276 by default)
//   node scripts/agents-thread-open.ts --measure   only times opening the big thread, per connection
//                                                  (with --built: of the build in dist/)
//
// THREAD_OPEN_SHOTS=<folder outside the repo> saves screenshots.

import { randomBytes, randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const PORT = Number(process.env.THREAD_OPEN_PORT ?? 5276)
if (PORT < 5170 || PORT > 5299) throw new Error('Use a port in 5170–5299')
const SHOTS = process.env.THREAD_OPEN_SHOTS
const MEASURE = process.argv.includes('--measure')
const data = mkdtempSync(join(tmpdir(), 'mvlos-thread-open-'))
process.env.DATA_DIR = data
const { database, encrypt, sha256 } = await import('../server/db.ts')
const { launch, newPage, sleep } = await import('./perf/cdp.ts')

let failed = 0
const check = (what: string, ok: boolean, extra?: unknown) => {
  console.log(ok ? 'PASS' : 'FAIL', what, ok || extra === undefined ? '' : JSON.stringify(extra))
  if (!ok) failed++
}

const now = Date.now()
const U = { id: 1, login: 'thread-open', sid: randomBytes(24).toString('hex') }
const db = database()
db.prepare('INSERT INTO users (id, github_id, login, github_token, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(U.id, U.id, U.login, encrypt('none'), now, now)
db.prepare('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(sha256(U.sid), U.id, now, now + 86400_000)
db.prepare('INSERT INTO integrations (user_id, name, secret, created_at) VALUES (?, ?, ?, ?)').run(U.id, 'ollama', encrypt('fixture-key'), now)

// A stand-in model: it says "Streamed 1" to "Streamed 20", a few a second.
const ollama = createServer((req, res) => {
  let raw = ''
  req.on('data', (d) => (raw += d))
  req.on('end', async () => {
    const path = new URL(req.url ?? '/', 'http://x').pathname
    const json = (body: unknown) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))
    if (path === '/api/me') return json({ ok: true })
    if (path === '/api/tags') return json({ models: [{ name: 'fixture' }, { name: 'fixture-two' }] })
    if (path === '/api/show') return json({ capabilities: ['completion', 'tools'], model_info: { 'x.context_length': 1000000 } })
    if (path !== '/api/chat') return res.writeHead(404).end()
    if (!(JSON.parse(raw) as { stream?: boolean }).stream) return json({ message: { role: 'assistant', content: 'A title' }, done: true })
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson' })
    for (let i = 1; i <= 20 && !res.destroyed; i++) {
      res.write(`${JSON.stringify({ message: { role: 'assistant', content: `Streamed ${i}.\n\n` }, done: false })}\n`)
      await sleep(150)
    }
    res.end(`${JSON.stringify({ message: { role: 'assistant', content: '' }, done: true, prompt_eval_count: 10, eval_count: 10 })}\n`)
  })
})
await new Promise<void>((r) => ollama.listen(0, '127.0.0.1', r))

// --- made-up threads -------------------------------------------------------------------------------
const WORDS = 'garden lantern river bicycle marble window kettle violin harbour orchard thimble compass ladder willow copper meadow pepper saddle ribbon walnut'.split(' ')
let dice = 7
const roll = (n: number) => (dice = (dice * 48271) % 2147483647) % n
const prose = (chars: number) => {
  let s = ''
  while (s.length < chars) s += `${WORDS[roll(WORDS.length)]}${roll(12) ? ' ' : '.\n'}`
  return s.slice(0, chars)
}
const addMessage = db.prepare('INSERT INTO agent_messages (thread_id, role, content, thinking, tool_calls, tool_name, attachments, stats, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
const by = (model: string) => JSON.stringify({ provider: 'ollama', model, ms: 900, input: 9000, output: 300 })
type Extra = { thinking?: string; calls?: unknown[]; tool?: string; files?: unknown[]; model?: string }
const add = (thread: string, role: string, content: string, at: number, x: Extra = {}) =>
  Number(addMessage.run(thread, role, content, x.thinking ?? null, x.calls ? JSON.stringify(x.calls) : null, x.tool ?? null, x.files ? JSON.stringify(x.files) : null, role === 'assistant' ? by(x.model ?? 'fixture') : null, at).lastInsertRowid)
let listed = 0
const newThread = (title: string) => {
  const id = randomUUID()
  const at = now - 60_000 * ++listed
  db.prepare("INSERT INTO agent_threads (id, user_id, title, mode, model, archived, quick, created_at, updated_at, tools, title_source) VALUES (?, ?, ?, 'quick', 'fixture', 0, 0, ?, ?, ?, 'user')").run(id, U.id, title, at, at, JSON.stringify(['web', 'terminal', 'artifacts']))
  return id
}
const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
/** 40 turns, 8 or 10 messages each: long thoughts, big tool answers, whole pages written into artifacts, pictures. */
function bigThread(title: string) {
  const id = newThread(title)
  db.exec('BEGIN')
  for (let t = 0; t < 40; t++) {
    const at = now - (41 - t) * 3600_000
    add(id, 'user', `Question ${t}: ${prose(140)}`, at, t % 5 === 2 ? { files: [{ name: `picture-${t}.png`, source: 'This device', kind: 'image', mime: 'image/png', size: 70, data: PIXEL }] } : {})
    add(id, 'assistant', '', at, { thinking: prose(4000), calls: [{ name: 'terminal', arguments: { command: `cat log-${t}.txt`, description: `Read log ${t}` } }] })
    add(id, 'tool', JSON.stringify({ exit_code: 0, stdout: prose(t % 4 ? 20_000 : 100_000), stderr: '', duration_ms: 40 }), at, { tool: 'terminal' })
    add(id, 'assistant', `Looking further into ${t}.`, at, { thinking: prose(1500), calls: [{ name: 'web_fetch', arguments: { url: `https://example.org/page/${t}` } }, { name: 'web_search', arguments: { query: `${WORDS[t % 20]} ${t}` } }] })
    add(id, 'tool', JSON.stringify({ title: `Page ${t}`, content: prose(30_000) }), at, { tool: 'web_fetch' })
    add(id, 'tool', JSON.stringify([1, 2, 3, 4, 5].map((n) => ({ title: `Result ${n}`, url: `https://example.org/${t}/${n}`, snippet: prose(500) }))), at, { tool: 'web_search' })
    if (t % 6 === 3 || t === 39) {
      add(id, 'assistant', '', at, { calls: [{ name: 'artifact_update', arguments: { id: '0123456789abcdef', files: [{ path: 'index.html', content: prose(t === 39 ? 200_000 : 120_000) }] } }] })
      add(id, 'tool', JSON.stringify({ error: 'No such artifact' }), at, { tool: 'artifact_update' })
    }
    add(id, 'assistant', `Answer ${t}. ${prose(900)}`, at, { model: t < 20 ? 'fixture' : 'fixture-two' })
  }
  db.exec('COMMIT')
  return id
}
const BIG = bigThread('The big thread')
const OTHER = bigThread('The other long one')
const small = ['Alpha', 'Bravo', 'Charlie'].map((name) => {
  const id = newThread(`${name} thread`)
  for (let i = 0; i < 3; i++) add(id, 'user', `${name} question ${i}`, now), add(id, 'assistant', `${name} answer ${i}. ${prose(300)}`, now)
  return { id, name }
})
// One step of each kind whose name comes from what it was given or answered.
const LABELS = newThread('Steps')
{
  const long = prose(9000)
  const steps: [string, Record<string, unknown>, unknown][] = [
    ['write_file', { path: 'a.txt', content: long }, { ok: true }],
    ['seafile_write', { library: 'Docs', path: '/a.txt', content: `${long}é` }, { ok: true }],
    ['multi_edit', { path: 'a.txt', edits: Array.from({ length: 30 }, (_, i) => ({ old_string: long.slice(i, i + 900), new_string: 'x' })) }, { ok: true }],
    ['python_run', { code: `import os\n${'import sys\n'.repeat(12)}# Draws the yearly chart\n${long}` }, { exit_code: 0, timed_out: false, duration_ms: 5, stdout: long, stderr: '', files: [] }],
    ['terminal', { command: `echo one two\n${long}` }, { exit_code: 0, stdout: long, stderr: '' }],
    ['artifact_read', { id: '0123456789abcdef', path: 'index.html' }, { path: 'index.html', size: 9000, version: 2, firstLine: 10, lastLine: 90, text: long }],
    ['artifact_view', { id: '0123456789abcdef' }, { artifact: { id: '0123456789abcdef', title: 'A “quoted” clock' }, screenshots: [], log: long }],
    ['read_thread', { thread_id: 'x' }, { title: 'Earlier plans', messages: Array.from({ length: 60 }, () => ({ text: prose(400) })) }],
    ['update_todos', { items: Array.from({ length: 40 }, (_, i) => ({ text: prose(60), status: i < 9 ? 'done' : 'pending' })) }, { ok: true }],
    ['mail_update', { action: 'archive', message_ids: Array.from({ length: 70 }, (_, i) => `message-${i}`) }, { ok: true }],
    ['model_details', { query: 'wood' }, { matches: Array.from({ length: 33 }, (_, i) => ({ name: `${i}`, note: prose(300) })) }],
    ['calendar_create_event', { title: 'Lunch', description: long }, { created: { title: 'Lunch', when: 'Tue 12:00' }, note: long }],
    ['web_fetch', { url: `https://example.org/?q=${'a'.repeat(900)}` }, { title: 'T', content: long }],
    ['remember', { items: Array.from({ length: 25 }, () => prose(200)) }, { ok: true }],
  ]
  add(LABELS, 'user', 'All of them', now)
  for (const [name, args, result] of steps) add(LABELS, 'assistant', '', now, { calls: [{ name, arguments: args }] }), add(LABELS, 'tool', JSON.stringify(result), now, { tool: name })
}

// --- the server and the browser ---------------------------------------------------------------------
// (--built: the production server with the build in dist/, as the app is really served.)
const BUILT = process.argv.includes('--built')
const vite = spawn(BUILT ? process.execPath : './node_modules/.bin/vite', BUILT ? ['server/index.ts'] : ['--port', String(PORT), '--strictPort'], {
  env: { ...process.env, ...(BUILT ? { PORT: String(PORT), MODELS_DEV_URL: 'off', NODE_ENV: 'test' } : {}), DATA_DIR: data, GITHUB_CLIENT_ID: 'x', GITHUB_CLIENT_SECRET: 'x', ADMIN_USERS: 'nobody', MC_WATCH: 'off', OLLAMA_URL: `http://127.0.0.1:${(ollama.address() as { port: number }).port}` },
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
for (let i = 0; i < 150 && !/ready|on :\d/.test(log) && vite.exitCode === null; i++) await sleep(200)
if (!/ready|on :\d/.test(log) || vite.exitCode !== null) {
  stopVite()
  throw new Error(`vite did not start:\n${log}`)
}
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(sig, () => (stopVite(), process.exit(1)))

const INJECT = `
document.addEventListener('DOMContentLoaded', () => { const s = document.createElement('style'); s.textContent = '.notices{display:none!important}'; document.head.append(s) })
`
/** Chrome DevTools' presets: bits a second down and up, and the round trip in ms. */
const NET = {
  'Slow 3G': [400_000, 2000],
  'Fast 3G': [1_440_000, 562],
  '4G': [8_100_000, 165],
} as const

let browser: Awaited<ReturnType<typeof launch>> | null = null
try {
  browser = await launch(1440, 900)
  const open = async (path: string, width: number, height: number, touch = false, inject = '') => {
    const page = await newPage(browser!, width, height, INJECT + inject)
    for (const [name, value] of [['mvlos_sid', U.sid], ['mvlos_login', U.login], ['mvlos_uid', String(U.id)], ['mvlos_cache_purge', '2']]) await page.send('Network.setCookie', { name, value, url: origin })
    await page.send('Network.setBypassServiceWorker', { bypass: true })
    if (touch) {
      await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: true })
      await page.send('Emulation.setTouchEmulationEnabled', { enabled: true })
    }
    await page.send('Page.navigate', { url: origin + path })
    return page
  }
  type Page = Awaited<ReturnType<typeof open>>
  /** The page's sidebar shows the threads. */
  const ready = async (page: Page) => {
    try {
      await page.waitFor(`!!document.querySelector('.agt-composer textarea')`, 40_000)
    } catch (e) {
      await shot(page, 'not-ready')
      throw new Error(`${(e as Error).message}\n${page.errors.join('\n')}\n${await page.eval('document.body.innerText.slice(0, 500)')}\n${log.slice(-1500)}`)
    }
  }
  const net = (page: Page, kind: keyof typeof NET | 'full' | 'offline') =>
    page.send('Network.emulateNetworkConditions', kind === 'full' ? { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 } : kind === 'offline' ? { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 } : { offline: false, latency: NET[kind][1], downloadThroughput: NET[kind][0] / 8, uploadThroughput: NET[kind][0] / 8 })
  const shot = async (page: Page, name: string) => {
    if (!SHOTS) return
    mkdirSync(SHOTS, { recursive: true })
    const { data } = await page.send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(data, 'base64'))
  }
  /** Taps a thread in the sidebar. */
  const tap = (page: Page, title: string) => page.eval(`(() => { const e = [...document.querySelectorAll('.agt-item')].find((e) => e.textContent.includes(${JSON.stringify(title)})); if (!e) throw new Error('no row'); (e.matches('button') ? e : e.querySelector('button') ?? e).click() })()`)
  /** The phone's sidebar, opened. */
  const drawer = async (page: Page) => {
    for (let i = 0; i < 20; i++) {
      if (await page.eval(`!!document.querySelector('.agt-item')`)) return
      await page.eval(`document.querySelector('.agp.is-phone .agp-conv .agt-toolbar button')?.click()`)
      await sleep(700)
    }
    await shot(page, 'no-list')
    throw new Error(`no thread list: ${await page.eval('document.body.innerText.slice(0, 500)')}`)
  }

  if (MEASURE) {
    for (const kind of (Object.keys(NET) as (keyof typeof NET)[]).reverse()) {
      const page = await open('/agents', 390, 844, true)
      await ready(page)
      await sleep(1500)
      await drawer(page)
      await page.waitFor(`[...document.querySelectorAll('.agt-item')].some((e) => e.textContent.includes('The big thread'))`, 20_000).catch(async (e) => {
        await shot(page, 'no-row')
        throw new Error(`${e.message} ${await page.eval('document.body.innerText.slice(0, 500)')} ${log.slice(-800)}`)
      })
      await sleep(1500)
      let bytes = 0
      const ids = new Map<string, string>()
      const all: string[] = []
      browser.on((m) => {
        const p = m.params as { requestId?: string; request?: { url: string }; encodedDataLength?: number }
        if (m.method === 'Network.requestWillBeSent' && p.request) ids.set(p.requestId!, p.request.url), all.push(p.request.url.replace(origin, ''))
        if (m.method === 'Network.loadingFinished' && ids.get(p.requestId!)?.includes(`/threads/${BIG}`)) bytes += p.encodedDataLength ?? 0
      })
      await net(page, kind)
      await page.eval(`(() => { window.__t0 = performance.now(); window.__first = 0; window.__fresh = 0; const s = () => document.querySelector('.agt-scroll'); new MutationObserver(() => {
        if (!window.__first && s()?.querySelector('[data-msg]')) window.__first = performance.now() - window.__t0
        if (!window.__first && s()?.querySelector('.agt-empty')) window.__fresh = performance.now() - window.__t0
      }).observe(document.body, { childList: true, subtree: true }) })()`)
      await tap(page, 'The big thread')
      await sleep(400)
      await shot(page, `measure-${kind.replace(' ', '-')}-400ms`)
      await page.waitFor(`window.__first > 0`, 400_000)
      const first = await page.eval<number>('window.__first')
      await sleep(kind === 'Slow 3G' ? 6000 : 2000)
      console.log(`${kind}: first message after ${(first / 1000).toFixed(1)} s, ${(bytes / 1024).toFixed(0)} KB for the thread, new-thread screen seen: ${(await page.eval<number>('window.__fresh')) > 0}`)
      if (kind === 'Slow 3G') console.log([...new Set(all)].join('\n'))
      await page.close()
    }
  } else {
    const rows = db.prepare('SELECT id, role FROM agent_messages WHERE thread_id = ? ORDER BY id').all(BIG) as { id: number; role: string }[]
    const S = `document.querySelector('.agt-chat .agt-scroll')`
    const T = `document.querySelector('.agt-chat .agt-title')?.textContent`
    /** What is on screen: ids in order, title, loader, new-thread screen. */
    const state = (page: Page) =>
      page.eval<{ ids: number[]; title: string; busy: boolean; loader: boolean; fresh: boolean; failed: string; active: string }>(`(() => { const s = ${S}; return {
        ids: [...new Set([...s.querySelectorAll('[data-msg],[data-tool]')].map((e) => Number(e.dataset.msg ?? e.dataset.tool.split(':')[0])))],
        title: ${T} ?? '', busy: s.getAttribute('aria-busy') === 'true', loader: !!s.querySelector('.agt-skeleton'), fresh: !!document.querySelector('.agt-empty, .agp-suggest, .agp-conv.is-empty'),
        failed: s.querySelector('.agt-opening.is-failed')?.textContent ?? '', active: document.querySelector('.agt-item.is-active, .is-active .agt-item, .agt-item[aria-current]')?.textContent ?? '' } })()`)
    const type = (page: Page, text: string) => page.eval(`(() => { const t = document.querySelector('.agt-chat .agt-composer textarea'); t.focus(); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, ${JSON.stringify(text)}); t.dispatchEvent(new Event('input', { bubbles: true })) })()`)
    const box = (page: Page) => page.eval<string>(`document.querySelector('.agt-chat .agt-composer textarea').value`)
    const enter = async (page: Page) => {
      for (const t of ['keyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', { type: t, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: t === 'keyDown' ? '\r' : undefined })
    }
    const said = (id: string) => (db.prepare("SELECT COUNT(*) AS n FROM agent_messages WHERE thread_id = ? AND role = 'user'").get(id) as { n: number }).n
    /** Holds back (or fails) the requests whose address matches, until let go. */
    const hold = async (page: Page, pattern: string) => {
      const held: string[] = []
      const heard = (m: { method?: string; params?: Record<string, unknown> }) => void (m.method === 'Fetch.requestPaused' && held.push(m.params!.requestId as string))
      browser!.on(heard)
      await page.send('Fetch.enable', { patterns: [{ urlPattern: pattern }] })
      return {
        held,
        async letGo(how: 'on' | 'fail' = 'on') {
          for (const requestId of held.splice(0)) await page.send(how === 'on' ? 'Fetch.continueRequest' : 'Fetch.failRequest', how === 'on' ? { requestId } : { requestId, errorReason: 'ConnectionReset' }).catch(() => {})
          await page.send('Fetch.disable')
        },
      }
    }

    for (const where of ['phone', 'desktop', 'safari'] as const) {
      if (process.env.THREAD_OPEN_ONLY && !process.env.THREAD_OPEN_ONLY.includes(where)) continue
      const phone = where === 'phone'
      // The desktop window; the page on a phone; and the page as in a browser with no scroll anchoring.
      const page = await open(where === 'desktop' ? '/?open=agents' : '/agents', phone ? 390 : 1280, phone ? 844 : 860, phone, where === 'safari' ? `const s = CSS.supports.bind(CSS); CSS.supports = (...a) => a[0] !== 'overflow-anchor' && s(...a); document.addEventListener('DOMContentLoaded', () => { const e = document.createElement('style'); e.textContent = '*{overflow-anchor:none!important}'; document.head.append(e) })` : '')
      await ready(page)
      await page.waitFor(`import('/src/os/account.ts').then((m) => m.getAccount().status === 'user')`, 30_000)
      await sleep(1500)
      const to = async (title: string) => {
        if (phone) await drawer(page)
        await tap(page, title)
      }
      if (phone) await drawer(page)
      await page.waitFor(`[...document.querySelectorAll('.agt-item')].some((e) => e.textContent.includes('The big thread'))`, 30_000)

      // 1. The loader, the title, never the new-thread screen; then the latest messages.
      const held = await hold(page, `*/threads/${BIG}?tail*`)
      await to('The big thread')
      await sleep(60)
      let s = await state(page)
      check(`${where}: straight after the tap, its title and row, no new-thread screen and no loader yet`, s.title === 'The big thread' && !s.fresh && s.busy && (phone || s.active.includes('The big thread')), s)
      await sleep(400)
      s = await state(page)
      check(`${where}: then the loader`, s.loader && !s.fresh && s.busy && !s.ids.length, s)
      await shot(page, `${where}-1-loading`)
      const before = said(BIG)
      await type(page, 'written while it opens')
      await enter(page)
      await sleep(300)
      check(`${where}: what you type meanwhile is kept, and Enter sends nothing`, (await box(page)) === 'written while it opens' && said(BIG) === before && (await page.eval<boolean>(`document.querySelector('.agt-send-wait')?.textContent.includes('still opening')`)))
      if (phone) {
        await sleep(8000)
        check(`${where}: after 8 seconds it says it takes long`, await page.eval(`${S}.querySelector('.agt-opening-slow')?.textContent.includes('longer than usual')`))
        await shot(page, `${where}-2-slow`)
      }
      await held.letGo()
      await page.waitFor(`!!${S}.querySelector('[data-msg]')`, 20_000)
      s = await state(page)
      const shownIds = rows.filter((r) => r.id >= s.ids[0] && r.role !== 'tool').map((r) => r.id)
      check(`${where}: the latest messages come first (${s.ids.length} of ${rows.length}), at the end`, s.ids.at(-1) === rows.at(-1)!.id && s.ids.length < 60 && JSON.stringify(s.ids) === JSON.stringify(shownIds) && !s.busy && (await page.eval<boolean>(`${S}.scrollHeight - ${S}.scrollTop - ${S}.clientHeight < 4`)), s)
      await shot(page, `${where}-3-open`)
      await type(page, '')

      // 2. Earlier messages come by themselves, and what is being read stays where it is.
      await net(page, 'Fast 3G')
      await page.eval(`(() => { window.__worst = 0; window.__reads = []; const f = window.fetch; window.fetch = (...a) => { if (String(a[0]).includes('before=')) window.__reads.push(String(a[0])); return f(...a) } })()`)
      let worst = 0
      for (let n = 0; n < 40 && (await page.eval(`!!${S}.querySelector('.agt-older')`)); n++) {
        const have = (await state(page)).ids.length
        const moved = await page.eval<number>(`(async () => {
          const s = ${S}
          s.scrollTop = Math.min(s.scrollTop, 500)
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
          const edge = s.getBoundingClientRect().top
          const m = [...s.querySelectorAll('[data-msg],[data-tool]')].find((e) => e.getBoundingClientRect().bottom > edge)
          const at = m.getBoundingClientRect().top
          const count = () => s.querySelectorAll('[data-msg],[data-tool]').length
          const n = count(), end = Date.now() + 15000
          let far = 0
          while (count() === n && Date.now() < end) await new Promise((r) => requestAnimationFrame(r))
          for (let i = 0; i < 12; i++) { far = Math.max(far, Math.abs(m.getBoundingClientRect().top - at)); await new Promise((r) => requestAnimationFrame(r)) }
          return far
        })()`)
        worst = Math.max(worst, moved)
        if (n === 0) await shot(page, `${where}-4-earlier`)
        if ((await state(page)).ids.length === have) break
      }
      s = await state(page)
      const reads = await page.eval<string[]>('window.__reads')
      check(`${where}: scrolling up reaches every message once, in order (${reads.length} reads)`, JSON.stringify(s.ids) === JSON.stringify(rows.filter((r) => r.role !== 'tool').map((r) => r.id)) && new Set(reads).size === reads.length, { shown: s.ids.length, reads: reads.length })
      check(`${where}: what was being read never moved (${worst.toFixed(1)} px)`, worst <= 1.5)
      await net(page, 'full')
      // A picture or card further up that grows later moves nothing either.
      const grown = await page.eval<number>(`(async () => {
        const s = ${S}, wait = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
        s.scrollTop = 6000
        await wait()
        const edge = s.getBoundingClientRect().top
        const m = [...s.querySelectorAll('[data-msg],[data-tool]')].find((e) => e.getBoundingClientRect().bottom > edge)
        const at = m.getBoundingClientRect().top
        s.querySelectorAll('[data-msg]')[3].append(Object.assign(document.createElement('div'), { style: 'height:300px' }))
        await wait(); await wait()
        return Math.abs(m.getBoundingClientRect().top - at)
      })()`)
      check(`${where}: nor does it when something above grows (${grown.toFixed(1)} px)`, grown <= 1.5)

      // 3. A step opens in full; labels, and the thread as Markdown, are as if nothing was short.
      const stdout = await page.eval<number>(`(async () => { const s = ${S}; const d = [...s.querySelectorAll('details.agt-tool')].find((e) => e.textContent.includes('Read log 39')); d.open = true; const end = Date.now() + 8000; while (!d.querySelector('pre') && Date.now() < end) await new Promise((r) => setTimeout(r, 50)); return d.querySelector('pre')?.textContent.length ?? 0 })()`)
      check(`${where}: an opened step has its full text`, stdout > 5900, stdout)
      const thoughts = await page.eval<string>(`(async () => { const d = [...${S}.querySelectorAll('details.agt-think')].at(-2); d.open = true; const end = Date.now() + 8000; while (!d.querySelector(':scope > p:not(.agt-whole)') && Date.now() < end) await new Promise((r) => setTimeout(r, 50)); return d.querySelector('summary').textContent + '|' + d.querySelector(':scope > p')?.textContent.trim().split(/\\s+/).length })()`)
      check(`${where}: so do thoughts, and their word count was right before`, /(\d+) words\|\1$/.test(thoughts), thoughts)

      // 4. Fast switching: only the last one tapped shows, whatever comes back when.
      const slow = await hold(page, '*/threads/*?tail*')
      for (const x of small) await to(`${x.name} thread`), await sleep(40)
      await sleep(300)
      await slow.letGo()
      await page.waitFor(`!!${S}.querySelector('[data-msg]')`, 20_000)
      await sleep(500)
      const text = await page.eval<string>(`${S}.textContent`)
      s = await state(page)
      check(`${where}: switching quickly ends at the last one, with its own messages only`, s.title === 'Charlie thread' && text.includes('Charlie answer') && !/Alpha|Bravo/.test(text), { title: s.title })

      // 5. Back to one opened before: at once, though nothing comes from the server.
      await type(page, 'a draft for Charlie')
      const none = await hold(page, '*/threads/*?tail*')
      await to('The big thread')
      await sleep(120)
      s = await state(page)
      check(`${where}: a thread opened before shows at once, from its end`, s.title === 'The big thread' && s.ids.at(-1) === rows.at(-1)!.id && !s.busy && !s.loader && (await page.eval<boolean>(`${S}.scrollHeight - ${S}.scrollTop - ${S}.clientHeight < 4`)), s)
      check(`${where}: …and the box is its own`, (await box(page)) === '')
      await none.letGo('fail')
      await page.waitFor(`!!${S}.querySelector('.agt-notfresh')`, 10_000)
      check(`${where}: when reading it again fails, the messages stay and it says so`, (await state(page)).ids.length > 5)
      await page.eval(`${S}.querySelector('.agt-notfresh button').click()`)
      await page.waitFor(`!${S}.querySelector('.agt-notfresh')`, 10_000)
      await to('Charlie thread')
      await sleep(300)
      check(`${where}: a draft is still in its own thread`, (await box(page)) === 'a draft for Charlie')
      await type(page, '')

      // 6. Offline: a clear message with Retry, and it opens by itself once there is a connection.
      await page.eval(`import('/src/data/agentWindows.ts').then((m) => { window.dispatchEvent(new Event('mvlos:agents-assistant-fresh')); return m.lastWindow(${JSON.stringify(BIG)}) === null })`)
      await net(page, 'offline')
      await to('The big thread')
      await page.waitFor(`!!${S}.querySelector('.agt-opening.is-failed')`, 10_000)
      s = await state(page)
      check(`${where}: offline, it says so, with Retry, under the right title`, /offline/i.test(s.failed) && s.failed.includes('Retry') && s.title === 'The big thread' && !s.fresh, s)
      await shot(page, `${where}-5-offline`)
      await page.eval(`${S}.querySelector('.agt-opening button').click()`)
      await sleep(400)
      check(`${where}: Retry while still offline says it again`, (await state(page)).failed !== '')
      await net(page, 'full')
      await page.waitFor(`!!${S}.querySelector('[data-msg]')`, 10_000)
      check(`${where}: back online it opens by itself`, (await state(page)).ids.at(-1) === rows.at(-1)!.id)

      // 7. Earlier messages that fail say so, and Retry brings them.
      const broken = await hold(page, '*before=*')
      await page.eval(`${S}.scrollTop = 0`)
      await sleep(500)
      const asks = broken.held.length
      await broken.letGo('fail')
      await page.waitFor(`${S}.querySelector('.agt-older')?.textContent.includes('could not be loaded')`, 10_000)
      check(`${where}: earlier messages are asked for once, and a failure says so`, asks === 1, asks)
      const had = (await state(page)).ids.length
      await page.eval(`${S}.querySelector('.agt-older button').click()`)
      await page.waitFor(`document.querySelectorAll('.agt-chat [data-msg]').length > 0 && !${S}.querySelector('.agt-older')?.textContent.includes('could not')`, 10_000)
      await sleep(800)
      check(`${where}: …with a Retry that brings them`, (await state(page)).ids.length > had)

      // 8. The chat found again at an old message after a reload (Back from an artifact).
      if (where !== 'desktop') {
        const old = rows.filter((r) => r.role === 'user')[6].id
        await page.eval(`(() => { history.replaceState({ ...history.state, agScroll: { top: 0, pinned: false, at: { msg: ${old}, off: 40 }, thread: ${JSON.stringify(BIG)} } }, ''); window.__old = true })()`)
        await page.send('Page.reload')
        await page.waitFor(`!window.__old && !!${S}?.querySelector('[data-msg="${old}"]')`, 60_000)
        await sleep(1500)
        const off = await page.eval<number>(`${S}.querySelector('[data-msg="${old}"]').getBoundingClientRect().top - ${S}.getBoundingClientRect().top`)
        check(`${where}: an old message is found again where it was (${off.toFixed(0)} px)`, Math.abs(off - 40) < 3, off)
        await shot(page, `${where}-6-old-message`)
      }

      // 9. A turn, with earlier messages on screen: they stay, and the reply follows them.
      const x = small[where === 'phone' ? 0 : where === 'desktop' ? 1 : 2]
      await to(`${x.name} thread`)
      await page.waitFor(`${S}.textContent.includes('${x.name} answer 2')`, 10_000)
      await type(page, 'say something')
      await enter(page)
      await page.waitFor(`${S}.textContent.includes('Streamed 3')`, 20_000)
      // Away and back while it answers: the turn is joined, nothing is there twice.
      await to('The big thread')
      await sleep(300)
      await to(`${x.name} thread`)
      await page.waitFor(`${S}.textContent.includes('Streamed 20')`, 20_000)
      await sleep(1500)
      s = await state(page)
      const mine = (db.prepare("SELECT id FROM agent_messages WHERE thread_id = ? AND role != 'tool' ORDER BY id").all(x.id) as { id: number }[]).map((r) => r.id)
      check(`${where}: a turn joined on the way back shows every message once`, JSON.stringify(s.ids) === JSON.stringify(mine) && (await page.eval<string>(`${S}.textContent`)).split('Streamed 20.').length === 2, { shown: s.ids, mine })
      check(`${where}: no errors on the page`, page.errors.length === 0, page.errors)
      await page.close()
    }

    // 10. The same words in every label, and in the thread as Markdown, from short texts as from whole ones.
    const page = await open('/agents', 1280, 860)
    await ready(page)
    const labels = await page.eval<{ calls: number; wrong: string[] }>(`(async () => {
      const { getThread, toolLabel } = await import('/src/data/agents.ts')
      const [full, lean] = await Promise.all([getThread(${JSON.stringify(LABELS)}), getThread(${JSON.stringify(LABELS)}, { lean: true })])
      const all = (r) => r.messages.flatMap((m, i) => (m.toolCalls ?? []).map((c, j) => toolLabel(c, r.messages[i + 1 + j]?.content)))
      const a = all(full), b = all(lean)
      return { calls: a.length, wrong: a.filter((x, i) => x !== b[i]).map((x) => x + ' / ' + b[a.indexOf(x)]) }
    })()`)
    check(`every step is called the same from its short text (${labels.calls} steps)`, labels.calls > 10 && !labels.wrong.length, labels.wrong)
    // A subagent's or task run's transcript: every message, its long texts in full once opened.
    const run = await page.eval<{ messages: number; short: number; full: number }>(`(async () => {
      const [React, { createRoot }, { Transcript }, { getThread }] = await Promise.all([import('/node_modules/.vite/deps/react.js').then((m) => m.default), import('/node_modules/.vite/deps/react-dom_client.js').then((m) => m.default), import('/src/apps/AgentsTasks.tsx'), import('/src/data/agents.ts')])
      const { messages } = await getThread(${JSON.stringify(BIG)}, { lean: true })
      const at = document.body.appendChild(document.createElement('div'))
      createRoot(at).render(React.createElement(Transcript, { thread: ${JSON.stringify(BIG)}, messages, live: null }))
      const wait = async (f) => { const end = Date.now() + 8000; while (!f() && Date.now() < end) await new Promise((r) => setTimeout(r, 50)); return f() }
      const d = await wait(() => at.querySelector('details.agt-tool'))
      d.open = true
      const pre = await wait(() => d.querySelector('pre'))
      const out = { messages: messages.length, short: JSON.stringify(messages).length, full: pre?.textContent.length ?? 0 }
      at.remove()
      return out
    })()`)
    check(`a transcript has every message (${run.messages}, ${Math.round(run.short / 1024)} KB), a step's full text once opened`, run.messages === (db.prepare('SELECT COUNT(*) AS n FROM agent_messages WHERE thread_id = ?').get(BIG) as { n: number }).n && run.full > 5900 && run.short < 600_000, run)

    // 11. What works on the end of a thread, with its beginning not loaded.
    await page.waitFor(`import('/src/os/account.ts').then((m) => m.getAccount().status === 'user')`, 30_000)
    await tap(page, 'The other long one')
    await page.waitFor(`!!${S}.querySelector('[data-msg]')`, 20_000)
    await sleep(500)
    const ends = () => db.prepare('SELECT id, role FROM agent_messages WHERE thread_id = ? ORDER BY id').all(OTHER) as { id: number; role: string }[]
    const press = (text: string) => page.eval(`(() => { const b = [...document.querySelectorAll('button, [role=menuitem]')].filter((e) => e.offsetParent && e.textContent.trim().startsWith(${JSON.stringify(text)})).at(-1); if (!b) throw new Error('no ' + ${JSON.stringify(text)}); b.click() })()`)
    const menuOn = (id: number) => page.eval(`(() => { const e = ${S}.querySelector('[data-msg="${id}"]'); const b = e.getBoundingClientRect(); e.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: b.x + 20, clientY: Math.max(100, b.y + 10) })) })()`)
    const shown = (rows: { id: number; role: string }[], ids: number[]) => ids.length > 3 && JSON.stringify(ids) === JSON.stringify(rows.filter((r) => r.role !== 'tool' && r.id >= ids[0]).map((r) => r.id))
    const user = (n: number) => ends().filter((r) => r.role === 'user').at(n)!.id
    const target = user(-2)
    const goes = ends().filter((r) => r.id > target).length
    await menuOn(target)
    await sleep(200)
    await press('Rewind to here')
    await sleep(400)
    check('rewind says how many messages go', await page.eval(`document.body.textContent.includes('and the ${goes} after it')`), goes)
    await press('Rewind')
    await sleep(1500)
    let s = await state(page)
    check('…and takes exactly those', ends().every((r) => r.id < target) && shown(ends(), s.ids) && !s.fresh, s.ids)
    await type(page, '')
    await page.eval(`${S}.scrollTop = ${S}.scrollHeight`)
    await sleep(300)
    const kept0 = ends().filter((r) => r.role === 'user').length
    await press('Retry')
    await page.waitFor(`${S}.textContent.includes('Streamed 20.')`, 20_000)
    await sleep(1500)
    s = await state(page)
    check('retry runs the last message again, once', ends().filter((r) => r.role === 'user').length === kept0 && shown(ends(), s.ids), s.ids)
    await page.waitFor(`!!document.querySelector('.agt-chat .agt-send[aria-label=Send]')`, 20_000)
    await sleep(500)
    await menuOn(user(-1))
    await sleep(200)
    await press('Branch off from here')
    await page.waitFor(`(${T} ?? '').includes('— from')`, 10_000).catch(async (e) => {
      await shot(page, 'no-branch')
      throw e
    })
    await page.waitFor(`!!${S}.querySelector('[data-msg]')`, 10_000)
    await sleep(500)
    const branch = (db.prepare("SELECT id FROM agent_threads WHERE title LIKE 'The other long one — from%'").get() as { id: string }).id
    s = await state(page)
    const copies = db.prepare('SELECT id, role FROM agent_messages WHERE thread_id = ? ORDER BY id').all(branch) as { id: number; role: string }[]
    check('a branch opens with its own messages, under its own title', copies.length > 100 && s.ids.at(-1) === copies.at(-1)!.id && shown(copies, s.ids), { ids: s.ids, last: copies.at(-1) })
    await page.eval(`(async () => { window.__copied = null; navigator.clipboard.write = async ([i]) => { window.__copied = await (await i.getType('text/plain')).text() }; navigator.clipboard.writeText = async (t) => { window.__copied = t } })()`)
    await menuOn(s.ids.at(-1)!)
    await sleep(200)
    await press('Copy thread as Markdown')
    await page.waitFor(`!!window.__copied`, 10_000)
    const md = await page.eval<string>('window.__copied')
    check('Copy thread as Markdown has every message', (md.match(/## You/g) ?? []).length === copies.filter((r) => r.role === 'user').length && md.includes('Question 0:'), md.length)

    // 12. A new thread still starts from the new-thread screen, and says so there only.
    await press('New chat')
    await page.waitFor(`!!document.querySelector('.agp-conv.is-empty .agt-empty')`, 10_000)
    await type(page, 'a first message')
    await enter(page)
    await page.waitFor(`${S}.textContent.includes('Streamed 20.')`, 20_000)
    await sleep(1500)
    s = await state(page)
    check('a new thread starts, streams and stays', s.ids.length === 2 && !s.fresh && !s.busy && !s.failed, s)

    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
    await hold(page, '*/threads/*?tail*')
    await tap(page, 'The big thread')
    await sleep(400)
    check('with reduced motion the loader is still', await page.eval(`getComputedStyle(document.querySelector('.agt-skeleton')).animationName === 'none'`))
    const kept = await page.eval<boolean>(`(async () => { const m = await import('/src/data/agentWindows.ts'); const t = { id: 'x' }; const msg = { id: 1, role: 'user', content: 'hi', createdAt: 1 }; m.keepWindow({ thread: t, messages: [msg], older: null }); const had = !!m.lastWindow('x'); window.dispatchEvent(new Event('mvlos:forget')); const gone = m.lastWindow('x') === null; m.keepWindow({ thread: t, messages: [msg], older: null }); return had && gone && m.lastWindow('x') === null })()`)
    check('signing out clears the threads kept in memory, and keeps no more', kept)
    check('nothing of a thread is in the browser’s storage', !(await page.eval<string>(`JSON.stringify({ ...localStorage, ...sessionStorage })`)).includes('Question 39'))
  }
} catch (e) {
  check('it ran through', false, String((e as Error).stack ?? e))
} finally {
  await browser?.close()
  stopVite()
  ollama.close()
  await sleep(300)
  rmSync(data, { recursive: true, force: true })
}
if (!MEASURE) console.log(failed ? `${failed} failed` : 'All good')
process.exit(failed ? 1 : 0)
