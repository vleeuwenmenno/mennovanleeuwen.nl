// Checks what the Agents page's account menu says is left of each provider (src/data/agentUsage.ts,
// src/apps/agentsPage/usage.tsx): first the wording on its own, then the menu in headless Chromium
// against a Vite dev server with a scratch DATA_DIR and a stand-in ollama.com
// (scripts/ollama-fake-net.ts). Made-up accounts and numbers only.
//
//   - which window counts, a window that has reset, what is high and what is used up, low credit,
//     no numbers, old numbers, one provider failing while the others answer
//   - the menu with none, all four and long numbers, on a desktop and a phone: nothing is wider or
//     moves when the numbers arrive, rows go to Settings → Providers, the keyboard works
//   - a slow and a failing Ollama; one question a minute; again after a reply ends; the account's dot;
//     the server's own Ollama key, which only admins see
//
//   pnpm check:agents-usage-menu        (PORT=5291 by default; SHOTS=<folder> keeps screenshots)
//
// Exits 1 on any failure. Nothing outside this machine is asked.

import { randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PlanUsage, PlanWindow, ProviderSpend, Spend } from '../src/data/agentStats.ts'
import { lowCredit, NO_NUMBERS, nextReset, noOllamaPlan, usageRows, windowShort, type Connected, type UsageNumbers, type UsageRow } from '../src/data/agentUsage.ts'

let failed = 0
const check = (what: string, ok: boolean, extra?: unknown) => {
  console.log(ok ? 'PASS' : 'FAIL', what, ok || extra === undefined ? '' : JSON.stringify(extra))
  if (!ok) failed++
}

// --- the wording ------------------------------------------------------------------------------------
const H = 3600_000
{
  const now = Date.now()
  const paid = (month: number, credit: Partial<NonNullable<ProviderSpend['credit']>> | null = null): ProviderSpend => ({ today: 0, month, total: month, since: '2026-01-01', unpriced: 0, credit: credit && { balance: 20, left: 20, unpriced: 0, at: now, low: null, ...credit } })
  const spend = (more: Partial<Spend> = {}): Spend => ({ anthropic: paid(0), openai: paid(0), chatgpt: null, ...more })
  const five = (used: number, reset = 2 * H): PlanWindow => ({ used, minutes: 300, resetAt: now + reset })
  const week = (used: number, reset = 90 * H): PlanWindow => ({ used, minutes: 10_080, resetAt: now + reset })
  const plan = (windows: PlanWindow[], at = now): PlanUsage => ({ at, windows })
  const none: Connected = { claude: false, chatgpt: false, openai: false, ollama: false }
  const row = (id: keyof Connected, n: Partial<UsageNumbers>): UsageRow => usageRows({ ...none, [id]: true }, { ...NO_NUMBERS, ...n }, now)[0]
  const chatgpt = (windows: PlanWindow[], at?: number) => row('chatgpt', { spend: spend({ chatgpt: plan(windows, at) }) })
  const claude = (p: ProviderSpend) => row('claude', { spend: spend({ anthropic: p }) })

  check('none connected: no rows', usageRows(none, NO_NUMBERS, now).length === 0)
  check('all connected, nothing known yet: every row is there already', usageRows({ claude: true, chatgpt: true, openai: true, ollama: true }, NO_NUMBERS, now).map((r) => `${r.name} ${r.kind} ${r.note}`).join() === 'Claude key …,ChatGPT plan …,OpenAI key …,Ollama plan …')

  const calm = chatgpt([five(24), week(8)])
  check('both windows, short', calm.bars.map((b) => `${b.label} ${b.text}`).join(' · ') === '5h 24% · week 8%' && calm.note === '' && !calm.alert, calm)
  check('and in full for a screen reader', /^ChatGPT: 5-hour limit 24 percent used, resets .+; weekly limit 8 percent used, resets .+$/.test(calm.spoken), calm.spoken)
  check('from 80% the reset of the fullest window shows', !chatgpt([five(79.9), week(8)]).note && chatgpt([five(80), week(8)]).note.startsWith('resets ') && chatgpt([five(81), week(95)]).note !== chatgpt([five(95), week(81)]).note)
  check('two as full: the later reset', chatgpt([five(100), week(100)]).note === chatgpt([five(1), week(100)]).note)
  check('high from 90%, used up at 100%, 99.6% is not all', chatgpt([five(89.9), week(90)]).bars.map((b) => b.tone).join() === 'normal,high' && chatgpt([five(99.6), week(100)]).bars.map((b) => b.tone + b.text).join() === 'high99%,out100%')
  check('attention from 90% only', !chatgpt([five(89.9), week(8)]).alert && chatgpt([five(90), week(100)]).alert === 'ChatGPT: 5-hour limit 90 percent used, weekly limit used up')
  const past = chatgpt([five(97, -60_000), week(40)], now - 5 * H)
  check('a window that has reset: no old percentage, no alarm', past.bars[0].used === null && past.bars[0].text === 'reset' && !past.spoken.includes('97') && !past.alert && past.bars[1].text === '40%', past)
  check('old numbers say from when they are', past.note.startsWith('as of ') && past.spoken.includes('; as of '))
  check('no reset known: still the percentage', chatgpt([{ used: 95, minutes: null, resetAt: null }]).bars[0].text === '95%' && chatgpt([{ used: 95, minutes: null, resetAt: null }]).note === '')
  check('signed in, no reply yet', row('chatgpt', { spend: spend() }).note === 'known after a reply')
  check('window names in a word', [300, 10_080, 1440, 90].map((minutes) => windowShort({ used: 1, minutes, resetAt: null })).join() === '5h,week,1d,90m')

  check('Claude: the credit left when a balance was entered', claude(paid(3.1, { left: 12.4 })).note === 'about $12.40 left' && !claude(paid(3.1, { left: 12.4 })).alert)
  check('Claude: else this month', claude(paid(3.1)).note === 'about $3.10 this month' && claude(paid(0)).note === '$0.00 this month' && claude(paid(0.042)).note === 'about $0.042 this month' && claude(paid(1234.56)).note === 'about $1235 this month')
  const low = claude(paid(3, { left: 4.99, low: 5 }))
  check('low by the account’s own threshold', low.tone === 'high' && low.alert === 'Claude: credit low, about $4.99 left' && !claude(paid(3, { left: 5, low: 5 })).alert && !claude(paid(3, { left: 0.01 })).alert)
  check('used up, with or without one', [0, -2].every((left) => claude(paid(3, { left })).tone === 'out' && claude(paid(3, { left })).note === 'credit used up'))
  check('an OpenAI key gets the same line', row('openai', { spend: spend({ openai: paid(1, { left: 7 }) }) }).note === 'about $7.00 left' && lowCredit(spend({ openai: paid(1, { left: 0 }) }), 'openai'))

  const ollama = (usage: PlanUsage | null, more: Partial<UsageNumbers> = {}) => row('ollama', { ollama: { usage }, ...more })
  const credit = (used: number, of: number, purchased?: number) => ollama({ at: now, windows: [{ name: 'Monthly credit', used: Math.min(100, (used / of) * 100), minutes: null, resetAt: now + 400 * H, credit: { used, of } }], ...(purchased ? { purchased } : {}) })
  check('Ollama: session and week', ollama(plan([{ name: 'Session limit', used: 25, minutes: null, resetAt: now + H }, { name: 'Weekly limit', used: 60, minutes: null, resetAt: now + 9 * H }])).bars.map((b) => `${b.label} ${b.text}`).join() === 'session 25%,week 60%')
  check('Ollama: monthly credit in dollars', credit(27.5, 100).bars.map((b) => `${b.label} ${b.text}`).join() === 'month $27.50 of $100.00' && credit(27.5, 100).note === '')
  check('used up, with purchased credit left', credit(100, 100, 25).note === '$25.00 extra left' && credit(90, 100, 25).note.startsWith('resets ') && !!credit(100, 100, 25).alert)
  check('only purchased credit', ollama({ at: now, windows: [], purchased: 3 }).note === '$3.00 left')

  const partly = usageRows({ claude: true, chatgpt: false, openai: false, ollama: true }, { ...NO_NUMBERS, spend: spend({ anthropic: paid(2) }), ollamaFailed: true }, now)
  check('Ollama fails: the others stay', partly.map((r) => r.note).join() === 'about $2.00 this month,not available' && partly[1].spoken === 'Ollama: not available')
  const reverse = usageRows({ claude: true, chatgpt: true, openai: false, ollama: true }, { spend: null, spendFailed: true, ollama: { usage: plan([five(10)]) }, ollamaFailed: false }, now)
  check('and the other way round', reverse.map((r) => r.note).join() === 'not available,not available,' && reverse[2].bars.length === 1)
  check('a failure keeps the last numbers, dated', ollama(plan([five(30)]), { ollamaFailed: true }).bars[0].text === '30%' && ollama(plan([five(30)]), { ollamaFailed: true }).note.startsWith('as of '))
  check('an Ollama of one’s own has no plan to show', noOllamaPlan({ ...NO_NUMBERS, ollama: { usage: null } }) && !noOllamaPlan({ ...NO_NUMBERS, ollamaFailed: true }) && !noOllamaPlan(NO_NUMBERS))
  check('the next reset', nextReset({ ...NO_NUMBERS, spend: spend({ chatgpt: plan([five(1, -5), week(1, H)]) }), ollama: { usage: plan([five(1, 2 * H)]) } }, now) === now + H && nextReset(NO_NUMBERS, now) === null)
}

// --- the page ---------------------------------------------------------------------------------------
const PORT = Number(process.env.PORT ?? 5291)
const SHOTS = process.env.SHOTS
const data = mkdtempSync(join(tmpdir(), 'mvlos-usage-menu-'))
process.env.DATA_DIR = data
const { database, encrypt, sha256 } = await import('../server/db.ts')
const { launch, newPage, sleep } = await import('./perf/cdp.ts')
type Page = Awaited<ReturnType<typeof newPage>>

const now = Date.now()
const iso = (ms: number) => new Date(now + ms).toISOString()
const limits = (session: number, weekly: number) => ({ included: { session: { remaining_percent: 100 - session, resets_at: iso(2 * H) }, weekly: { remaining_percent: 100 - weekly, resets_at: iso(90 * H) } } })
const monthly = (used: number, of: number, purchased = 0) => ({ included: { balance_usd: of - used, allowance_usd: of, period: { until: iso(420 * H) } }, purchased: { balance_usd: purchased } })
/** What each Ollama key's balance is; the key says which test it is. */
const plans: Record<string, unknown> = { calm: limits(25, 6), month: monthly(27.5, 100), long: monthly(18_765.43, 20_000, 1234.56), slow: limits(33, 44), server: limits(12, 34) }
const asked: string[] = []
let slowly: (() => void)[] = []
const json = (res: ServerResponse, status: number, body: unknown) => void res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))
const fake = createServer(async (req, res) => {
  const key = (req.headers.authorization ?? '').replace('Bearer ', '')
  let raw = ''
  for await (const c of req) raw += c
  if (req.url === '/api/balance') {
    asked.push(key)
    if (key === 'slow') return void slowly.push(() => json(res, 200, plans.slow))
    return plans[key] ? json(res, 200, plans[key]) : json(res, 503, { error: 'x' })
  }
  if (req.url === '/api/tags') return json(res, 200, { models: [{ name: 'made-up' }] })
  if (req.url === '/api/show') return json(res, 200, { capabilities: ['completion'], model_info: { 'x.context_length': 131072 } })
  if (req.url !== '/api/chat') return json(res, 404, {})
  if (JSON.parse(raw).stream === false) return json(res, 200, { message: { role: 'assistant', content: '{"title":"A made-up thread"}' }, done: true })
  res.writeHead(200, { 'Content-Type': 'application/x-ndjson' })
  setTimeout(() => res.end(`${JSON.stringify({ message: { role: 'assistant', content: 'Made-up answer.' }, done: false })}\n${JSON.stringify({ message: { role: 'assistant', content: '' }, done: true, prompt_eval_count: 5, eval_count: 3 })}\n`), 1500)
})
await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r))

// --- accounts, one per situation ----------------------------------------------------------------------
const db = database()
type Paid = { month: number; left?: number; low?: number }
type Setup = { ollama?: string; claude?: Paid; openai?: Paid; chatgpt?: PlanWindow[]; custom?: boolean }
const accounts = new Map<string, { id: number; login: string; sid: string }>()
function account(login: string, s: Setup) {
  const id = accounts.size + 1
  const sid = randomBytes(24).toString('hex')
  db.prepare('INSERT INTO users (id, github_id, login, github_token, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, id, login, encrypt('none'), now, now)
  db.prepare('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(sha256(sid), id, now, now + 24 * H)
  const secret = (name: string, value: string) => db.prepare('INSERT INTO integrations (user_id, name, secret, created_at) VALUES (?, ?, ?, ?)').run(id, name, encrypt(value), now)
  if (s.ollama) secret('ollama', s.ollama)
  if (s.custom) secret('agents-custom-openai', JSON.stringify({ endpoints: [{ id: 'e00000001', name: 'Made up', url: 'http://127.0.0.1:9/v1', apiKey: '', customModels: [{ id: 'made-up' }] }] }))
  for (const [name, provider, p, value] of [['anthropic', 'anthropic', s.claude, JSON.stringify({ key: 'made-up' })], ['openai', 'openai', s.openai, JSON.stringify({ key: 'made-up' })]] as const) {
    if (!p) continue
    secret(name, value)
    db.prepare('INSERT INTO agent_spend (user_id, provider, model, day, micro, calls) VALUES (?, ?, ?, ?, ?, 1)').run(id, provider, 'made-up', new Date(now).toISOString().slice(0, 10), Math.round(p.month * 1e6))
    if (p.left !== undefined) db.prepare('INSERT INTO agent_credit (user_id, provider, balance, spent, unpriced, low, at) VALUES (?, ?, ?, ?, 0, ?, ?)').run(id, provider, Math.round((p.left + p.month) * 1e6), 0, p.low === undefined ? null : Math.round(p.low * 1e6), now)
  }
  if (s.chatgpt) {
    secret('openai-chatgpt', JSON.stringify({ access: 'a', refresh: 'r', accountId: 'x', email: 'demo@example.test', plan: 'plus', expires: now + 24 * H }))
    if (s.chatgpt.length) db.prepare('INSERT INTO agent_plan_usage (user_id, data, at) VALUES (?, ?, ?)').run(id, JSON.stringify(s.chatgpt), now)
  }
  accounts.set(login, { id, login, sid })
}
const win = (used: number, minutes: number, reset: number): PlanWindow => ({ used, minutes, resetAt: now + reset })
account('admin', {})
account('demo-all', { ollama: 'calm', claude: { month: 3.1, left: 12.4, low: 5 }, openai: { month: 3.1 }, chatgpt: [win(24, 300, 2 * H), win(8, 10_080, 90 * H)] })
account('demo-high', { ollama: 'month', claude: { month: 16.2, left: 3.8, low: 5 }, openai: { month: 20, left: 0 }, chatgpt: [win(100, 300, 2 * H), win(94, 10_080, 90 * H)] })
account('demo-long', { ollama: 'long', claude: { month: 123_456.78 }, openai: { month: 5, left: 987_654.32 }, chatgpt: [win(97, 300, -H), win(83, 10_080, 90 * H)] })
account('demo-slow', { ollama: 'slow', claude: { month: 1.5 } })
account('demo-error', { ollama: 'broken', claude: { month: 1.5 }, chatgpt: [] })
// A provider to use the page with, but none that has a limit or credit to show.
account('demo-none', { custom: true })

// --- dev server ----------------------------------------------------------------------------------------
const nowhere = 'http://127.0.0.1:9'
const vite = spawn('./node_modules/.bin/vite', ['--port', String(PORT), '--strictPort'], {
  env: { ...process.env, DATA_DIR: data, GITHUB_CLIENT_ID: 'x', GITHUB_CLIENT_SECRET: 'x', ADMIN_GITHUB_IDS: '1', MC_WATCH: 'off', MODELS_DEV_URL: 'off', OPENAI_URL: nowhere, CHATGPT_CODEX_URL: nowhere, OPENAI_AUTH_URL: nowhere, ANTHROPIC_URL: nowhere, ANTHROPIC_API_KEY: '', OPENAI_API_KEY: '', OLLAMA_URL: '', OLLAMA_API_KEY: 'server', OLLAMA_FAKE_CLOUD: `http://127.0.0.1:${(fake.address() as { port: number }).port}`, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import ./scripts/ollama-fake-net.ts` },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let log = ''
vite.stdout.on('data', (d) => (log += d))
vite.stderr.on('data', (d) => (log += d))
const origin = `http://127.0.0.1:${PORT}`

// Counts the page's questions, can make /spend fail, and can put its clock forward a minute.
const INJECT = `(() => {
  window.__asked = []; window.__skew = 0; window.__failSpend = false
  const real = fetch, clock = performance.now.bind(performance)
  performance.now = () => clock() + window.__skew
  window.fetch = (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input, location.href).pathname
    if (path === '/api/agents/spend' || path === '/api/agents/spend/ollama') window.__asked.push(path)
    if (window.__failSpend && path === '/api/agents/spend') return Promise.resolve(new Response('{"error":"x"}', { status: 500 }))
    return real(input, init)
  }
})()`
const LIVE = `import('/src/data/agentUsageLive.ts')`
type Kind = 'desktop' | 'phone'
let browser: Awaited<ReturnType<typeof launch>> | null = null
async function open(login: string, kind: Kind = 'desktop', mode: 'dark' | 'light' = 'dark'): Promise<Page> {
  const [w, h] = kind === 'phone' ? [390, 844] : [1200, 800]
  const page = await newPage(browser!, w, h, INJECT)
  const who = accounts.get(login)!
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: mode }] })
  if (kind === 'phone') {
    await page.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile: true })
    await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
  }
  for (const [name, value] of [['mvlos_sid', who.sid], ['mvlos_login', who.login], ['mvlos_uid', String(who.id)]]) await page.send('Network.setCookie', { name, value, url: origin })
  await page.send('Page.navigate', { url: `${origin}/agents` })
  await page.waitFor(`!!document.querySelector('.agp-main textarea')`, 90_000)
  if (kind === 'phone') await page.eval(`document.querySelector('[aria-label="Open the sidebar"]').click()`)
  await page.waitFor(`!!document.querySelector('.agp-account-chip')`, 10_000)
  return page
}
const settle = (page: Page) => page.waitFor(`window.__asked.length > 0 && ${LIVE}.then((m) => !m.getUsage().busy)`, 15_000)
async function press(page: Page, sel: string, kind: Kind) {
  const p = await page.eval<{ x: number; y: number }>(`(() => { const b = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 } })()`)
  if (kind === 'desktop') return page.click(p.x, p.y)
  await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [p] })
  await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}
async function menu(page: Page, kind: Kind = 'desktop') {
  await sleep(400) // the drawer slides in
  await press(page, '.agp-account-chip', kind)
  await page.waitFor(`!!document.querySelector('.ctx-menu')`, 3000)
  await sleep(150)
}
type Seen = { rows: string[]; spoken: string[]; items: string[]; width: number; box: number[]; heights: number[]; cut: string[]; onScreen: boolean }
const look = (page: Page) =>
  page.eval<Seen>(`(() => {
    const m = document.querySelector('.ctx-menu'), r = m.getBoundingClientRect(), agu = [...m.querySelectorAll('.agu')]
    return {
      rows: agu.map((e) => e.querySelector('.agu-seen').innerText.trim().replace(/\\s+/g, ' ')),
      spoken: agu.map((e) => e.querySelector('.agu-spoken').textContent),
      items: [...m.querySelectorAll('[role=menuitem]')].map((e) => e.innerText.split('\\n')[0]),
      width: m.offsetWidth, box: [r.x, r.y, r.width, r.height].map(Math.round),
      heights: agu.map((e) => Math.round(e.closest('.ctx-item').offsetHeight)),
      cut: [...m.querySelectorAll('.agu-note, .agu-bars, .agu-name')].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.innerText),
      onScreen: r.x >= 0 && r.y >= 0 && r.right <= innerWidth && r.bottom <= innerHeight && document.documentElement.scrollWidth <= innerWidth,
    }
  })()`)
const dot = (page: Page) => page.eval<{ dot: string | null; label: string }>(`(() => { const d = document.querySelector('.agp-account-dot'); return { dot: d ? d.className : null, label: document.querySelector('.agp-account-chip').getAttribute('aria-label') } })()`)
async function shot(page: Page, name: string) {
  if (!SHOTS) return
  await sleep(200)
  writeFileSync(join(SHOTS, `${name}.png`), Buffer.from((await page.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
}
const CODES: Record<string, number> = { Enter: 13, Escape: 27, ArrowDown: 40, ArrowUp: 38, End: 35, Tab: 9 }
async function key(page: Page, k: string) {
  const about = { key: k, code: k, windowsVirtualKeyCode: CODES[k] }
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', ...about, ...(k === 'Enter' ? { text: '\r' } : {}) })
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...about })
  await sleep(100)
}
const focused = (page: Page) => page.eval<string>(`(document.activeElement.querySelector('.agu-spoken')?.textContent ?? document.activeElement.innerText).split('\\n')[0]`)
const reaches = (page: Page, expr: string, ms = 8000) => page.waitFor(expr, ms).then(() => true, () => false)

try {
  for (let i = 0; i < 150 && !log.includes('ready'); i++) await sleep(200)
  if (!log.includes('ready')) throw new Error('vite did not start')

  for (const kind of ['desktop', 'phone'] as Kind[]) {
    const [w, h] = kind === 'phone' ? [390, 844] : [1200, 800]
    browser = await launch(w, h)

    const bare = await open('demo-none', kind)
    await menu(bare, kind)
    const plain = await look(bare)
    check(`${kind}: none connected, no block and no line above Settings`, plain.rows.length === 0 && plain.items[0] === 'Settings' && (await bare.eval(`!document.querySelector('.ctx-menu').firstElementChild.matches('.ctx-sep')`)), plain)
    check(`${kind}: and nothing asked, no dot`, (await bare.eval<string[]>('window.__asked')).length === 0 && (await dot(bare)).dot === null)
    await shot(bare, `${kind}-dark-none`)
    await bare.close()

    const all = await open('demo-all', kind)
    await settle(all)
    await menu(all, kind)
    const seen = await look(all)
    check(`${kind}: all four, in order`, seen.rows.join(' | ') === 'Claude about $12.40 left | ChatGPT 5h 24% week 8% | OpenAI about $3.10 this month | Ollama session 25% week 6%', seen.rows)
    check(`${kind}: no wider than without (${seen.width} px)`, seen.width === plain.width, [seen.width, plain.width])
    check(`${kind}: compact rows, big enough for a finger (${seen.heights})`, seen.heights.every((x) => (kind === 'phone' ? x >= 40 && x <= 44 : x >= 28 && x <= 36)), seen.heights)
    check(`${kind}: nothing cut off, on screen`, !seen.cut.length && seen.onScreen, seen)
    check(`${kind}: no dot while all is well`, (await dot(all)).dot === null)
    await shot(all, `${kind}-dark-all`)
    await press(all, '.ctx-item:nth-child(2)', kind)
    check(`${kind}: a row opens Settings → Providers`, await reaches(all, `!document.querySelector('.ctx-menu') && location.pathname === '/agents/settings/providers' && !!document.querySelector('.agt-provs')`))
    check(`${kind}: no errors in the page`, !all.errors.length, all.errors)
    await all.close()

    const high = await open('demo-high', kind)
    await settle(high)
    const d = await dot(high)
    check(`${kind}: the dot, in words too`, !!d.dot?.includes('is-out') && d.label === 'demo-high: account and settings. Claude: credit low, about $3.80 left. ChatGPT: 5-hour limit used up, weekly limit 94 percent used. OpenAI API: credit used up', d)
    await menu(high, kind)
    const hs = await look(high)
    check(`${kind}: high and used up`, /^Claude about \$3\.80 left \| ChatGPT resets .+ 5h 100% week 94% \| OpenAI credit used up \| Ollama month \$27\.50 of \$100\.00$/.test(hs.rows.join(' | ')) && !hs.cut.length && hs.onScreen, hs)
    await shot(high, `${kind}-dark-high`)
    await high.close()

    const long = await open('demo-long', kind)
    await settle(long)
    await menu(long, kind)
    const ls = await look(long)
    check(`${kind}: long numbers fit, a window that has reset says so`, !ls.cut.length && ls.onScreen && ls.width === plain.width && ls.rows[1]?.includes('5h reset week 83%') && ls.rows[3]?.includes('$18765.43 of $20000.00'), ls)
    await shot(long, `${kind}-dark-long`)
    await long.close()

    if (SHOTS)
      for (const who of ['demo-all', 'demo-high']) {
        const light = await open(who, kind, 'light')
        await settle(light)
        await menu(light, kind)
        await shot(light, `${kind}-light-${who.slice(5)}`)
        await light.close()
      }

    // A slow Ollama: the menu is there at once with the rest, and nothing moves when it answers.
    slowly = []
    const slow = await open('demo-slow', kind)
    await slow.waitFor(`${LIVE}.then((m) => !!m.getUsage().spend)`, 10_000)
    await menu(slow, kind)
    const before = await look(slow)
    await shot(slow, `${kind}-dark-loading`)
    // The server keeps an answer for a minute, so the second round finds the first one's.
    if (kind === 'desktop') {
      check('a slow Ollama holds up nothing', before.rows.join(' | ') === 'Claude about $1.50 this month | Ollama …' && before.spoken[1] === 'Ollama: loading', before.rows)
      for (const go of slowly) go()
      await slow.waitFor(`${LIVE}.then((m) => !m.getUsage().busy)`, 8000)
      await sleep(100)
      const after = await look(slow)
      check('its numbers land in the open menu, nothing moves', after.rows[1] === 'Ollama session 33% week 44%' && String(after.box) === String(before.box) && String(after.heights) === String(before.heights), [before, after])
    }
    await slow.close()

    const bad = await open('demo-error', kind)
    await settle(bad)
    await menu(bad, kind)
    const bs = await look(bad)
    check(`${kind}: a failing Ollama is one quiet row`, bs.rows.join(' | ') === 'Claude about $1.50 this month | ChatGPT known after a reply | Ollama not available' && (await dot(bad)).dot === null, bs.rows)
    await shot(bad, `${kind}-dark-error`)
    await bad.close()
    await browser.close()
    browser = null
  }

  browser = await launch(1200, 800)
  // --- the keyboard --------------------------------------------------------------------------------------
  const kb = await open('demo-all')
  await settle(kb)
  await kb.eval(`document.querySelector('.agp-account-chip').focus()`)
  await key(kb, 'Enter')
  check('Enter on the account: the first row has focus', (await focused(kb)) === 'Claude: about $12.40 left of the credit', await focused(kb))
  await shot(kb, 'desktop-dark-keyboard')
  await key(kb, 'ArrowDown')
  check('the arrows step on', /^ChatGPT: 5-hour limit 24 percent used, resets .+; weekly limit 8 percent used/.test(await focused(kb)), await focused(kb))
  const tree = (await kb.send('Accessibility.getFullAXTree')).nodes as { role?: { value: string }; name?: { value: string } }[]
  const names = tree.filter((n) => n.role?.value === 'menuitem').map((n) => n.name?.value)
  check('a screen reader hears each row once, in full', names[0] === 'Claude: about $12.40 left of the credit' && !!names[1]?.startsWith('ChatGPT: 5-hour limit') && !names[1].includes('24%') && !!names[4]?.startsWith('Settings'), names)
  await key(kb, 'End')
  check('End goes to the last', (await focused(kb)) === 'Sign out')
  await key(kb, 'Escape')
  check('Esc closes it and gives focus back', await kb.eval(`!document.querySelector('.ctx-menu') && document.activeElement.className === 'agp-account-chip'`))
  await key(kb, 'Enter')
  await key(kb, 'ArrowDown')
  await key(kb, 'Enter')
  check('Enter on a row opens Providers', await reaches(kb, `location.pathname === '/agents/settings/providers'`))

  // --- how often it asks -----------------------------------------------------------------------------------
  const count = () => kb.eval<number>(`window.__asked.filter((p) => p === '/api/agents/spend/ollama').length`)
  await sleep(500)
  const n0 = await count()
  await menu(kb)
  await key(kb, 'Escape')
  await menu(kb)
  await key(kb, 'Escape')
  check('opening it again within a minute asks nothing', (await count()) === n0, [n0, await count()])
  await kb.eval(`fetch('/api/agents/spend/credit/openai', { method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-MvL-Account': '${accounts.get('demo-all')!.id}' }, body: '{"balance":42}' }).then((r) => r.json()).then((s) => ${LIVE}.then((m) => m.noteSpend(s)))`)
  await menu(kb)
  check('a new balance shows without waiting for the minute', (await look(kb)).rows[2] === 'OpenAI about $42.00 left', (await look(kb)).rows)
  await key(kb, 'Escape')
  await kb.eval(`(window.__skew += 61e3, window.__failSpend = true, 1)`)
  await menu(kb)
  await settle(kb)
  check('after a minute it asks once more', (await count()) === n0 + 1, [n0, await count()])
  check('and keeps the last numbers when that fails', (await look(kb)).rows[0] === 'Claude about $12.40 left', (await look(kb)).rows)
  await key(kb, 'Escape')

  // A reply that ends asks again.
  await kb.eval(`(window.__failSpend = false, [...document.querySelectorAll('.agp-nav button')].find((b) => b.textContent.includes('New chat')).click(), 1)`)
  await kb.waitFor(`!!document.querySelector('.agp-main textarea')`, 5000)
  // On the made-up Ollama model, whatever the account's default would be.
  await kb.eval(`import('/src/data/agents.ts').then((m) => (m.setAgentSettings({ quickModel: 'made-up' }), 1))`)
  await sleep(1500)
  await kb.eval(`document.querySelector('.agp-main textarea').focus()`)
  await kb.send('Input.insertText', { text: 'Hello' })
  const n1 = await count()
  await kb.eval(`(window.__skew += 61e3, 1)`)
  await key(kb, 'Enter')
  const replied = await reaches(kb, `document.querySelector('.agp-main').innerText.includes('Made-up answer.')`, 20_000)
  await sleep(2500)
  check('a reply that ends asks again, once', replied && (await count()) === n1 + 1, [replied, n1, await count(), replied ? '' : await kb.eval(`document.querySelector('.agp-main').innerText`)])

  // --- another account, or none: nothing stays ----------------------------------------------------------------
  const left = await kb.eval<string>(`${LIVE}.then(async (m) => { const a = await import('/src/os/account.ts'); const had = !!m.getUsage().spend; const changed = new Promise((r) => a.subscribeAccount(() => r(JSON.stringify([had, m.getUsage().spend, m.getUsage().ollama])))); void a.loadAccount(); return changed })`)
  check('a change of account or keys forgets the numbers', left === '[true,null,null]', left)
  check('nothing of it is kept in the browser', await kb.eval(`!/12\\.4|"windows"/.test(JSON.stringify({ ...localStorage, ...sessionStorage }))`))
  check('no errors in the page', !kb.errors.length, kb.errors)
  await kb.close()

  // --- the server's own Ollama key --------------------------------------------------------------------------
  const admin = await open('admin')
  await settle(admin)
  await menu(admin)
  check('the server’s Ollama key: an admin sees it', (await look(admin)).rows.join() === 'Ollama session 12% week 34%', (await look(admin)).rows)
  await admin.close()
  check('and it is asked for no one else', asked.filter((k) => k === 'server').length === 1, asked)
} catch (e) {
  console.log(log.slice(-1500))
  console.error(e)
  failed++
} finally {
  await browser?.close().catch(() => {})
  vite.kill()
  fake.closeAllConnections()
  fake.close()
  await sleep(300)
  rmSync(data, { recursive: true, force: true })
}
console.log(failed ? `${failed} FAILED` : 'all passed')
process.exit(failed ? 1 : 0)
