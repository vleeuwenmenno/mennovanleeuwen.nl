// A thread's subagents as the user sees them (src/apps/AgentsSubagents.tsx), end to end in the
// repository's muted headless Chromium against its own Vite dev server, with a scratch DATA_DIR, a
// test account (no GitHub) and a stand-in for the model whose subagents work until they are let go:
//
//   pnpm check:agents-subagents-ui        (AGENTS_SUBAGENTS_UI_PORT=5247 by default)
//
// AGENTS_SUBAGENTS_SHOTS=<folder outside the repo> saves screenshots.
//
// On phones (320 and 390 px, touch, with and without the keyboard) and on the desktop (the Agents
// page and the window in MvL OS): the card above the message box (one, four, one asking, all done,
// dismissed, gone with the next message), the top bar's button, the home (list, one with its work, a
// question answered there, going on with one), giving a task yourself from +, the button and
// /subagent (also when it cannot start), and that a step does not render the conversation again.

import { randomBytes, randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const WT = process.cwd()
const PORT = Number(process.env.AGENTS_SUBAGENTS_UI_PORT ?? 5247)
if (PORT < 5170 || PORT > 5299) throw new Error('Use a port in 5170–5299')
const SHOTS = process.env.AGENTS_SUBAGENTS_SHOTS
const data = mkdtempSync(join(tmpdir(), 'mvlos-agt-subs-'))
process.env.DATA_DIR = data
const { database, encrypt, sha256 } = await import(`${WT}/server/db.ts`)
const { launch, newPage, sleep } = await import(`${WT}/scripts/perf/cdp.ts`)

type J = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
let failed = 0
const check = (what: string, ok: boolean, extra?: unknown) => {
  console.log(ok ? 'PASS' : 'FAIL', what, ok || extra === undefined ? '' : JSON.stringify(extra))
  if (!ok) failed++
}

// --- the stand-in model: "WORK <name>" searches the notes, then waits to be let go; "ASK" wants to remember ---

const gates = new Map<string, () => void>()
const free = new Set<string>()
const letGo = (name: string) => (free.add(name), gates.get(name)?.())
const ANSWER = (name: string) => `## ${name} lineup, December 2026\n\nThe **${name}** costs *about* €600 and lasts [four hours](https://example.com/a).\n\n| A | B |\n|---|---|\n| 1 | 2 |`
const ollama = createServer(async (req, res) => {
  const path = new URL(req.url ?? '/', 'http://x').pathname
  const json = (body: unknown) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))
  if (path === '/api/tags') return json({ models: [{ name: 'fixture' }, { name: 'fixture-two' }] })
  if (path === '/api/show') return json({ capabilities: ['completion', 'tools'], model_info: { 'x.context_length': 100000 } })
  if (path !== '/api/chat') return json({ ok: true })
  let raw = ''
  for await (const chunk of req) raw += chunk
  const body = JSON.parse(raw) as J
  const reply = (message: J) => {
    if (body.stream === false) return json({ message, done: true })
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson' })
    res.end(`${JSON.stringify({ message, done: false })}\n${JSON.stringify({ message: { role: 'assistant', content: '' }, done: true, prompt_eval_count: 1200, eval_count: 80 })}\n`)
  }
  const call = (name: string, args: J) => reply({ role: 'assistant', content: '', tool_calls: [{ function: { name, arguments: args } }] })
  const say = (content: string) => reply({ role: 'assistant', content })
  if (body.stream === false) return say('{"title":"Made up title"}')
  const msgs = body.messages as J[]
  const child = String(msgs[0]?.content ?? '').includes('You are a subagent called')
  const at = msgs.findLastIndex((m) => m.role === 'user' && !String(m.content).startsWith('(A note from the app'))
  const text = String(msgs[at]?.content ?? '')
  const round = msgs.slice(at + 1).filter((m) => m.role === 'assistant').length
  if (!child) {
    const spawnIt = /SPAWN (.+)/.exec(text)
    return spawnIt && !round ? call('spawn_agent', { name: spawnIt[1], instruction: `WORK ${spawnIt[1]}` }) : say(`The agent answers: ${text.slice(0, 40)}`)
  }
  const agents = msgs.map((m) => /<from_parent_agent>\n([\s\S]*?)\n<\//.exec(String(m.content))?.[1]).filter(Boolean).at(-1)
  const job = agents ?? text
  const [, verb, name] = /(WORK|ASK) ([\w ]+)/.exec(job) ?? [null, 'SAY', '']
  if (verb === 'SAY') return say(`More about it: ${job.slice(0, 60)}`)
  const rounds = agents ? msgs.filter((m) => m.role === 'assistant').length : round
  if (verb === 'ASK' && !rounds) return call('remember', { text: `${name} is the favourite` })
  if (verb === 'WORK' && !rounds) return call('search_notes', { query: `${name} prices` })
  if (!free.has(name)) await new Promise<void>((go) => (gates.set(name, go), req.on('close', go), res.on('close', go)))
  return say(ANSWER(name))
})
await new Promise<void>((r) => ollama.listen(0, '127.0.0.1', r))

const now = Date.now()
const U = { id: 1, login: 'helpers', sid: randomBytes(24).toString('hex') }
const db = database()
db.prepare('INSERT INTO users (id, github_id, login, github_token, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(U.id, U.id, U.login, encrypt('none'), now, now)
db.prepare('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(sha256(U.sid), U.id, now, now + 86400_000)
db.prepare('INSERT INTO integrations (user_id, name, secret, created_at) VALUES (?, ?, ?, ?)').run(U.id, 'ollama', encrypt('fixture-key'), now)
const seed = (title: string, permission = 'default') => {
  const id = randomUUID()
  db.prepare("INSERT INTO agent_threads (id, user_id, title, mode, model, archived, quick, created_at, updated_at, title_source, permission, tools) VALUES (?, ?, ?, 'quick', 'fixture', 0, 0, ?, ?, 'user', ?, ?)").run(id, U.id, title, now, now, permission, JSON.stringify(['notes', 'memory']))
  const add = db.prepare('INSERT INTO agent_messages (thread_id, role, content, created_at) VALUES (?, ?, ?, ?)')
  for (let i = 0; i < 6; i++) (add.run(id, 'user', `Question ${i} about handheld consoles and what they cost`, now - 1000), add.run(id, 'assistant', `Answer ${i}. ${'Some words that fill a paragraph of the answer. '.repeat(8)}`, now - 900))
  return id
}

const vite = spawn(`${WT}/node_modules/.bin/vite`, ['--port', String(PORT), '--strictPort'], {
  cwd: WT,
  env: { ...process.env, DATA_DIR: data, GITHUB_CLIENT_ID: 'x', GITHUB_CLIENT_SECRET: 'x', ADMIN_USERS: 'nobody', MC_WATCH: 'off', AGENT_TASKS: 'off', OLLAMA_URL: `http://127.0.0.1:${(ollama.address() as { port: number }).port}` },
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

const api = async (method: string, path: string, body?: unknown): Promise<{ status: number; body: J }> => {
  const r = await fetch(`${origin}/api/agents/threads${path}`, { method, headers: { Cookie: `mvlos_sid=${U.sid}`, Origin: origin, 'Content-Type': 'application/json', 'X-MvL-Account': String(U.id) }, body: body === undefined ? undefined : JSON.stringify(body) })
  const text = await r.text()
  try {
    return { status: r.status, body: JSON.parse(text) as J }
  } catch {
    return { status: r.status, body: { text } }
  }
}
const start = async (thread: string, task: string) => {
  const r = await api('POST', `/${thread}/subagents`, { task })
  if (r.status !== 200) throw new Error(`not started: ${JSON.stringify(r.body)}`)
  return r.body.id as string
}
const subs = async (thread: string) => (await api('GET', `/${thread}/subagents`)).body.subagents as J[]
const until = async (what: string, test: () => Promise<boolean>, ms = 15_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await test()) return
  throw new Error(`Timed out: ${what}`)
}

let browser: Awaited<ReturnType<typeof launch>> | null = null
try {
  browser = await launch(1440, 900)
  type P = Awaited<ReturnType<typeof newPage>>
  const INJECT = `
try { Object.defineProperty(document, 'cookie', { configurable: true, get: () => 'mvlos_login=${U.login}; mvlos_uid=1', set: () => {} }) } catch {}
document.addEventListener('DOMContentLoaded', () => { const s = document.createElement('style'); s.textContent = '.notices{display:none!important}'; document.head.append(s) })`
  const open = async (path: string, width: number, height: number, phone: boolean): Promise<P> => {
    const page = await newPage(browser!, width, height, INJECT)
    if (phone) {
      await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: true })
      await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    }
    await page.send('Network.setExtraHTTPHeaders', { headers: { Cookie: `mvlos_sid=${U.sid}; mvlos_login=${U.login}; mvlos_uid=${U.id}; mvlos_cache_purge=2` } })
    await page.send('Page.navigate', { url: `${origin}${path}` })
    await page.waitFor(`document.readyState === 'complete' && !!document.querySelector('.desktop, .phone, #root > *')`, 90_000)
    for (let i = 0; i < 40 && (await page.eval(`!!document.querySelector('.boot')`)); i++) {
      for (const type of ['keyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
      await sleep(250)
    }
    await page.waitFor(`import('/src/os/account.ts').then(m => m.getAccount().status === 'user')`, 30_000)
    return page
  }
  const shot = async (page: P, name: string) => {
    if (!SHOTS) return
    mkdirSync(SHOTS, { recursive: true })
    await sleep(350)
    const { data: png } = await page.send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(png, 'base64'))
  }
  const light = (page: P) => page.eval(`import('/src/os/theme.ts').then((m) => m.toggleMode())`)
  const ready = (page: P) => page.waitFor(`document.querySelectorAll('.agt-chat .agt-answer').length > 3`, 30_000)
  const click = (page: P, sel: string) => page.eval(`document.querySelector(${JSON.stringify(sel)}).click()`)
  const has = (page: P, sel: string) => page.eval<boolean>(`!!document.querySelector(${JSON.stringify(sel)})?.getClientRects().length`)
  const text = (page: P, sel: string) => page.eval<string>(`document.querySelector(${JSON.stringify(sel)})?.innerText ?? ''`)
  const type = (page: P, sel: string, value: string) => page.eval(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.focus(); Object.getOwnPropertyDescriptor(e.constructor.prototype, 'value').set.call(e, ${JSON.stringify(value)}); e.dispatchEvent(new Event('input', { bubbles: true })) })()`)
  const key = async (page: P, k: string) => {
    for (const t of ['keyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', { type: t, key: k, code: k, windowsVirtualKeyCode: { Enter: 13, Escape: 27 }[k] ?? 0, ...(k === 'Enter' ? { text: '\r' } : {}) })
  }
  /** Nothing off the screen's sides, and everything to tap at least 40 px (touch). */
  const fits = async (page: P, where: string) => {
    const bad = await page.eval<string[]>(`(() => {
      const w = document.documentElement.clientWidth, out = []
      if (document.scrollingElement.scrollWidth > w) out.push('the page scrolls sideways')
      const bar = [...document.querySelectorAll('.agt-toolbar > *')].filter((e) => e.getClientRects().length).map((e) => e.getBoundingClientRect())
      if (new Set(bar.map((r) => Math.round((r.top + r.bottom) / 2 / 12))).size > 2) out.push('the top bar wraps')
      for (const e of document.querySelectorAll('.agt-toolbar button, .agt-sub-card-now, .agt-sub-card-now button, .agt-home, .agt-home button, .agt-home input, .agt-home textarea')) {
        const r = e.getBoundingClientRect(), name = e.className + ' ' + (e.innerText ?? '').slice(0, 20)
        if (!r.width) continue
        if (r.left < -1 || r.right > w + 1) out.push('off the side: ' + name)
        if (e.matches('.agt-sub-btn, .agt-sub-card-now button, .agt-home button:not(.set-toggle, .agt-sub-link, .agt-tool button, .zed-preview button, .btn-copy, .md-code button), .agt-home > * > input') && r.height < 39.5) out.push('small (' + Math.round(r.height) + '): ' + name)
      }
      return out
    })()`)
    check(`${where}: nothing off the sides, one top bar, thumb-sized`, bad.length === 0, bad)
  }
  const keyboard = async (page: P, width: number, up: boolean) => {
    await page.eval(up ? `document.querySelector('.agt-composer textarea').focus()` : `document.activeElement.blur()`)
    await page.send('Emulation.setDeviceMetricsOverride', { width, height: up ? 460 : 844, deviceScaleFactor: 2, mobile: true })
    await page.waitFor(`${up ? '' : '!'}document.documentElement.classList.contains('keyboard-open')`, 5000)
    await sleep(300)
  }

  // --- a phone: from none to four, one asking, all done -------------------------------------------
  for (const width of [390, 320]) {
    const w = `phone ${width}`
    const n = (s: string) => `${s} ${width}`
    const T = seed('Gaming Handhelds Comparison')
    const page = await open(`/agents/${T}`, width, 844, true)
    await ready(page)
    check(`${w}: none ever: no button, no card`, !(await has(page, '.agt-sub-btn')) && !(await has(page, '.agt-sub-card-now')))
    if (width === 390) await shot(page, 'phone-390-dark-0-none')

    // From +: the message box's text is the task.
    await type(page, '.agt-composer textarea', `WORK ${n('Legion Go')}`)
    await click(page, '.agt-plus')
    await page.waitFor(`!!document.querySelector('.ash-menu')`)
    await page.eval(`[...document.querySelectorAll('.ash-item')].find((b) => b.innerText.includes('Give to a subagent')).click()`)
    await page.waitFor(`!!document.querySelector('.agt-give')`)
    check(`${w}: + → Give to a subagent… takes the text in the box as the task`, (await page.eval(`document.querySelector('.agt-give textarea').value`)) === `WORK ${n('Legion Go')}`)
    await fits(page, `${w}, giving a task`)
    await shot(page, `phone-${width}-dark-give`)
    await click(page, '.agt-give-go')
    await page.waitFor(`!!document.querySelector('.agt-sub-card-now .agt-sub-row')`)
    check(`${w}: it started: the box is empty, the form gone`, (await page.eval(`document.querySelector('.agt-composer textarea').value`)) === '' && !(await has(page, '.agt-give')))
    await page.waitFor(`document.querySelector('.agt-sub-card-now .agt-sub-line').innerText.includes('Searching notes') || document.querySelector('.agt-sub-card-now .agt-sub-line').innerText.includes('Thinking')`)
    await page.waitFor(`/^\\d+s$/.test(document.querySelector('.agt-sub-card-now .agt-sub-time')?.innerText ?? '')`)
    const one = await page.eval<number>(`document.querySelector('.agt-sub-card-now').getBoundingClientRect().height`)
    check(`${w}: one at work is one row, with what it does and for how long`, one < 60, one)
    check(`${w}: the top bar says one works`, (await text(page, '.agt-sub-btn')) === '1' && /1 working/.test(await page.eval(`document.querySelector('.agt-sub-btn').getAttribute('aria-label')`)))
    await fits(page, `${w}, one at work`)
    await shot(page, `phone-${width}-dark-1-working`)

    // /subagent <task>, while nothing else is touched.
    await type(page, '.agt-composer textarea', `/subagent WORK ${n('ROG Ally')}`)
    await click(page, '.agt-send')
    await until('the second starts', async () => (await subs(T)).length === 2)
    await start(T, `WORK ${n('Steam Deck')}`)
    await start(T, `ASK ${n('MSI Claw')}`)
    await page.waitFor(`document.querySelectorAll('.agt-sub-card-now .agt-sub-row').length === 4 && !!document.querySelector('.agt-sub-card-now .is-asking')`)
    const four = await page.eval<number>(`document.querySelector('.agt-sub-card-now').getBoundingClientRect().height`)
    check(`${w}: four take no more room than about three rows`, four < 215, four)
    check(`${w}: the one that asks stands first and says so`, /Asks you/.test(await text(page, '.agt-sub-card-now .agt-sub-row')) && /1 asks you/.test(await text(page, '.agt-sub-head')) && (await has(page, '.agt-sub-btn.is-ask')))
    check(`${w}: a screen reader hears that it asks`, /MSI Claw \d+ asks you something/.test(await text(page, '.agt-sub-news')) || /asks you something/.test(await page.eval(`document.querySelector('.agt-sub-news').textContent`)))
    await fits(page, `${w}, four with one asking`)
    await shot(page, `phone-${width}-dark-4-asking`)
    if (width === 390) (await light(page), await shot(page, 'phone-390-light-4-asking'), await light(page))

    // The keyboard: one line, the message box and the conversation stay.
    await keyboard(page, width, true)
    const kb = await page.eval<{ card: number; chat: number; box: boolean }>(`(() => { const c = document.querySelector('.agt-sub-card-now').getBoundingClientRect(), s = document.querySelector('.agt-scroll').getBoundingClientRect(), t = document.querySelector('.agt-composer textarea').getBoundingClientRect(); return { card: c.height, chat: s.height, box: t.bottom <= innerHeight && t.top >= 0 } })()`)
    check(`${w}, keyboard up: the card is one line, the box and the conversation stay`, kb.card < 48 && kb.chat > 120 && kb.box, kb)
    await shot(page, `phone-${width}-dark-keyboard`)
    await keyboard(page, width, false)

    // The home: the list, the question answered there.
    await click(page, '.agt-sub-btn')
    await page.waitFor(`document.querySelectorAll('.ash .agt-sub-row').length === 4`)
    check(`${w}: the button opens all of them in a sheet, working ones under Working`, /Working/.test(await text(page, '.agt-home-group')) && (await has(page, '.ash .agt-home-new')))
    await fits(page, `${w}, the list`)
    await shot(page, `phone-${width}-dark-list`)
    await click(page, '.ash .agt-sub-row.is-asking')
    await page.waitFor(`!!document.querySelector('.ash .agt-sub-card .btn-primary')`)
    await fits(page, `${w}, one that asks`)
    await shot(page, `phone-${width}-dark-ask`)
    await click(page, '.ash .agt-sub-card .btn-primary')
    await page.waitFor(`!document.querySelector('.ash .agt-sub-card')`)
    await until('the allowed one goes on', async () => (await subs(T)).some((s) => s.name.includes('MSI') && s.toolCalls === 1))
    await click(page, '.ash .agt-home-x')

    // All done: one line, plain words, a ×.
    for (const k of ['Legion Go', 'ROG Ally', 'Steam Deck', 'MSI Claw']) letGo(n(k))
    await page.waitFor(`!!document.querySelector('.agt-sub-card-now.is-rest')`, 20_000)
    await sleep(600)
    const rest = await page.eval<number>(`document.querySelector('.agt-sub-card-now').getBoundingClientRect().height`)
    check(`${w}: all done: folded to one line that says so, with a ×`, rest < 48 && /4 done/.test(await text(page, '.agt-sub-head')) && (await has(page, '.agt-sub-x')), rest)
    check(`${w}: their answers are in the chat, open, and no turn of the agent started`, (await page.eval(`document.querySelectorAll('.agt-sub-result.is-mine details[open]').length`)) === 4 && (await page.eval(`document.querySelectorAll('.agt-user-wrap').length`)) === 6 && !(await page.eval(`document.querySelector('.agt-scroll').innerText.includes('The agent answers')`)))
    await fits(page, `${w}, all done`)
    await shot(page, `phone-${width}-dark-finished`)
    if (width === 390) (await light(page), await shot(page, 'phone-390-light-finished'), await light(page))
    await click(page, '.agt-sub-btn')
    await page.waitFor(`document.querySelectorAll('.ash .agt-sub-row').length === 4`)
    const gist = await text(page, '.ash .agt-sub-row .agt-sub-line')
    check(`${w}: a finished row says its first sentence in plain words`, /^The [\w ]+ costs about €600 and lasts four hours\.$/.test(gist), gist)
    check(`${w}: … under Earlier`, /Earlier/.test(await text(page, '.agt-home-group')))
    await shot(page, `phone-${width}-dark-list-earlier`)
    await click(page, '.ash .agt-sub-row')
    await page.waitFor(`!!document.querySelector('.ash .agt-sub-say') && document.querySelectorAll('.ash .agt-tk-msg').length > 1`)
    await fits(page, `${w}, a finished one`)
    await shot(page, `phone-${width}-dark-one`)
    check(`${w}: it says what each way to go on means`, /comes back to this chat/.test(await text(page, '.agt-sub-ways')) && /goes its own way/.test(await text(page, '.agt-sub-ways')))
    if (width === 390) {
      // Go on with it here: its new answer lands in the chat too.
      await type(page, '.agt-sub-say input', 'and the colours?')
      await click(page, '.agt-sub-say .btn-primary')
      await page.waitFor(`document.querySelectorAll('.agt-sub-result.is-mine').length === 5`, 15_000)
      check(`${w}: going on with one here: its new answer lands in the chat`, true)
    }
    await click(page, '.ash .agt-home-x')

    // × puts it away for good; the button stays. A new one brings back only itself.
    await page.waitFor(`!!document.querySelector('.agt-sub-x')`)
    await click(page, '.agt-sub-x')
    await page.waitFor(`!document.querySelector('.agt-sub-card-now')`)
    check(`${w}: × takes the card away, the button at the top stays`, await has(page, '.agt-sub-btn'))
    await page.send('Page.reload')
    await ready(page)
    await page.waitFor(`!!document.querySelector('.agt-sub-btn')`)
    check(`${w}: still gone after a reload`, !(await has(page, '.agt-sub-card-now')))
    await start(T, `WORK ${n('Zeenix')}`)
    await page.waitFor(`document.querySelectorAll('.agt-sub-card-now .agt-sub-row').length === 1`)
    check(`${w}: a new one brings the card back with only itself`, true)
    letGo(n('Zeenix'))
    await page.waitFor(`!!document.querySelector('.agt-sub-card-now.is-rest')`)
    await type(page, '.agt-composer textarea', 'thanks, go on')
    await click(page, '.agt-send')
    await page.waitFor(`document.querySelector('.agt-scroll').innerText.includes('The agent answers')`, 15_000)
    await page.waitFor(`!document.querySelector('.agt-sub-card-now')`)
    check(`${w}: gone by itself with the next message`, true)
    check(`${w}: no page errors`, page.errors.length === 0, page.errors)
    await page.close()
  }

  // --- the desktop: the Agents page and MvL OS's window --------------------------------------------
  {
    const T = seed('Gaming Handhelds Comparison')
    const page = await open(`/agents/${T}`, 1280, 860, false)
    await ready(page)
    // The agent starts one: a step with a readable name, which opens it.
    await type(page, '.agt-composer textarea', 'SPAWN Legion Go')
    await click(page, '.agt-send')
    await page.waitFor(`!!document.querySelector('.agt-sub-open')`, 20_000)
    check('a step says what it started, in words', /Started subagent Legion Go/.test(await page.eval(`document.querySelector('.agt-tool:has(.agt-sub-open) .agt-tool-label').innerText`)))
    await page.waitFor(`document.querySelector('.agt-sub-card-now .agt-sub-line')?.innerText.includes('Searching notes') || true`)
    await click(page, '.agt-sub-open')
    await page.waitFor(`!!document.querySelector('.agt-sub-pop .agt-sub-say')`)
    check('… and opens it, in a panel beside the chat', (await text(page, '.agt-sub-pop .ash-title')) === 'Legion Go' && !(await page.eval(`document.querySelector('.agt-tool:has(.agt-sub-open)').open`)))
    await page.waitFor(`document.querySelectorAll('.agt-sub-pop .agt-tk-msg').length > 1`)
    await shot(page, 'desktop-dark-one-working')
    await key(page, 'Escape')
    await page.waitFor(`!document.querySelector('.agt-sub-pop')`)
    check('Escape closes it', true)
    // The sidebar says the thread works while its agent rests.
    await page.waitFor(`!!document.querySelector('.agp-running')`, 10_000)
    check('the thread list shows it working while its agent rests', /Subagents working/.test(await page.eval(`document.querySelector('.agp-running').getAttribute('aria-label')`)))
    await start(T, 'ASK Steam Deck')
    await page.waitFor(`!!document.querySelector('.agt-sub-card-now .agt-sub-card .btn-primary')`)
    check('a question stands whole above the message box on a wide screen', true)
    await shot(page, 'desktop-dark-asking')
    await light(page)
    await shot(page, 'desktop-light-asking')
    await light(page)
    // Steps and seconds do not render the conversation again.
    const redrawn = await page.eval<number>(`(async () => { let n = 0; const o = new MutationObserver((l) => (n += l.length)); o.observe(document.querySelector('.agt-scroll'), { subtree: true, childList: true, characterData: true, attributes: true }); await new Promise((r) => setTimeout(r, 2500)); o.disconnect(); return n })()`)
    check('seconds passing touch nothing in the conversation', redrawn === 0, redrawn)
    await click(page, '.agt-sub-card-now .btn-primary')
    // It cannot start: what was typed stays, and it says why.
    for (const k of ['A one', 'A two']) await start(T, `WORK ${k}`)
    await type(page, '.agt-composer textarea', 'WORK too many')
    await click(page, '.agt-sub-btn')
    await page.waitFor(`!!document.querySelector('.agt-home-new')`)
    await shot(page, 'desktop-dark-list')
    await click(page, '.agt-home-new')
    await page.waitFor(`!!document.querySelector('.agt-give-go')`)
    await shot(page, 'desktop-dark-give')
    await click(page, '.agt-give-go')
    await page.waitFor(`/At most 4 subagents/.test(document.querySelector('.agt-give [role=alert]')?.innerText ?? '')`)
    check('one too many says why, and keeps the task', (await page.eval(`document.querySelector('.agt-give textarea').value + '|' + document.querySelector('.agt-composer textarea').value`)) === 'WORK too many|WORK too many')
    await key(page, 'Escape')
    await type(page, '.agt-composer textarea', '')
    for (const k of ['Legion Go', 'Steam Deck', 'A one', 'A two']) letGo(k)
    await page.waitFor(`!!document.querySelector('.agt-sub-card-now.is-rest')`, 30_000)
    await until('the agent has gone on', async () => !(await api('GET', `/${T}`)).body.thread.running)
    await sleep(500)
    await shot(page, 'desktop-dark-finished')
    await light(page)
    await shot(page, 'desktop-light-finished')
    await light(page)
    check("the agent's own lands folded, the user's open", (await page.eval(`document.querySelectorAll('.agt-sub-result:not(.is-mine) details[open]').length`)) === 0 && (await page.eval(`document.querySelectorAll('.agt-sub-result.is-mine details[open]').length`)) === 3)
    check('desktop: no page errors', page.errors.length === 0, page.errors)
    await page.close()

    const W = seed('In a window', 'plan')
    const desk = await open('/', 1280, 860, false)
    await desk.eval(`window.dispatchEvent(new CustomEvent('mvlos:open', { detail: { app: 'agents', props: { thread: ${JSON.stringify(W)}, t: String(Date.now()) } } }))`)
    await ready(desk)
    await type(desk, '.agt-composer textarea', '/subagent')
    await key(desk, 'Escape')
    await click(desk, '.agt-send')
    await desk.waitFor(`!!document.querySelector('.agt-give')`)
    check('/subagent without a task asks for one; Plan mode says what that means', /Plan mode/.test(await text(desk, '.agt-give')))
    await type(desk, '.agt-give textarea', 'WORK In a window')
    await shot(desk, 'window-dark-give-plan')
    await click(desk, '.agt-give-go')
    await desk.waitFor(`!!document.querySelector('.agt-sub-card-now .agt-sub-row')`)
    await click(desk, '.agt-sub-card-now .agt-sub-row')
    await desk.waitFor(`!!document.querySelector('.agt-sub-pop .agt-sub-say')`)
    const corners = await desk.eval<string[]>(`['.agt-sub-pop', '.agt-sub-card-now .agt-tk-chip', '.agt-sub-say input'].map((s) => getComputedStyle(document.querySelector(s)).borderTopLeftRadius)`)
    check('the window in MvL OS stays square', corners[0] === '0px' && corners[1] === '0px', corners)
    const inside = await desk.eval<boolean>(`(() => { const p = document.querySelector('.agt-sub-pop').getBoundingClientRect(), w = document.querySelector('.window[data-app="agents"]').getBoundingClientRect(); return p.left >= w.left && p.right <= w.right && p.bottom <= w.bottom && p.top >= w.top })()`)
    check('its panel stays inside the window', inside)
    await shot(desk, 'window-dark-one')
    letGo('In a window')
    await desk.waitFor(`!!document.querySelector('.agt-sub-card-now.is-rest')`, 15_000)
    check('window: no page errors', desk.errors.length === 0, desk.errors)
    await desk.close()
  }
} catch (e) {
  failed++
  console.log('FAIL', (e as Error).stack)
} finally {
  await browser?.close()
  stopVite()
  ollama.close()
  ollama.closeAllConnections()
  db.close()
  rmSync(data, { recursive: true, force: true })
}
console.log(failed ? `${failed} failed` : 'all passed')
process.exit(failed ? 1 : 0)
