// The Bank app and its settings card in a real browser, on a desktop and a phone: the app is only there
// for an account with a bank linked (dock, All apps, Spotlight, terminal), opened without one it is
// the set-up guide, nothing of the bank gets into the browser's storage, caches or the window's
// title, amounts can be hidden, another account in the same browser sees none of it, and a thread
// matches a payment with a bill, first asking for each change, then with the bills app trusted with
// bank data (its switch, the question, what runs and what still asks). Against stand-ins for Enable Banking (scripts/bank-mock.ts), a model
// and a bills app over MCP; every name and amount is made up. Muted, isolated profile, scratch account.
//
//   node scripts/bank-ui-e2e.ts        PORT overrides the dev server's; SHOTS=<dir> keeps screenshots
//                                      there (never in the repo)

import { randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { BankMock, day, sampleAccounts } from './bank-mock.ts'

type J = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
const PORT = Number(process.env.PORT ?? 5288)
const SHOTS = process.env.SHOTS
const PUBLIC = 'https://desk.example.com'
const data = mkdtempSync('/tmp/mvlos-bank-ui-')
const mock = new BankMock()
mock.pageSize = 20
await mock.start()
process.env.DATA_DIR = data
process.env.PUBLIC_URL = PUBLIC
process.env.ENABLE_BANKING_URL = mock.url
const { database, encrypt, sha256 } = await import('../server/db.ts')
const { launch, newPage, sleep } = await import('./perf/cdp.ts')
if (SHOTS) mkdirSync(SHOTS, { recursive: true })
let failed = 0
const check = (what: string, ok: boolean, extra?: unknown) => {
  console.log(ok ? 'PASS' : 'FAIL', what, ok || extra === undefined ? '' : JSON.stringify(extra))
  if (!ok) failed++
}

// --- a bills app over MCP, and a model that reconciles -------------------------------------------------

const bills = [
  { id: 'b1', name: 'Spotify', amount: '11.99', currency: 'EUR', due: day(3), paid: false },
  { id: 'b2', name: 'Hosting Example', amount: '15.00', currency: 'USD', due: day(5), paid: false },
  { id: 'b3', name: 'Library card', amount: '24.00', currency: 'EUR', due: day(1), paid: false },
]
const listen = async (s: Server) => (await new Promise<void>((r) => s.listen(0, '127.0.0.1', r)), `http://127.0.0.1:${(s.address() as { port: number }).port}`)
const body = async (req: AsyncIterable<unknown>) => { let raw = ''; for await (const d of req) raw += d; return raw }
const mcp = createServer(async (req, res) => {
  if (req.method !== 'POST') return void res.writeHead(405).end()
  const m = JSON.parse(await body(req)) as J
  if (m.id === undefined) return void res.writeHead(202).end()
  const text = (v: unknown) => ({ content: [{ type: 'text', text: JSON.stringify(v) }] })
  const result =
    m.method === 'initialize' ? { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'bills', version: '1' } }
    : m.method === 'tools/list' ? { tools: [
        { name: 'list_open_items', description: 'Bills that are not paid yet', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } },
        { name: 'mark_paid', description: 'Marks a bill as paid', inputSchema: { type: 'object', properties: { id: { type: 'string' }, paid_on: { type: 'string' } }, required: ['id', 'paid_on'] } },
        { name: 'add_bill', description: 'Adds a bill', inputSchema: { type: 'object', properties: { name: { type: 'string' } } } },
        { name: 'update_account_balance', description: 'Sets what an account holds', inputSchema: { type: 'object', properties: { balance: { type: 'string' } } }, annotations: { destructiveHint: true } },
        { name: 'send_reminder', description: 'Mails someone about a bill', inputSchema: { type: 'object', properties: { id: { type: 'string' } } } },
        { name: 'set_account_archived', description: 'Puts an account away', inputSchema: { type: 'object', properties: { id: { type: 'string' } } } },
        { name: 'delete_bill', description: 'Deletes a bill', inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } },
      ] }
    : m.method === 'tools/call' && m.params.name === 'mark_paid' ? (bills.find((b) => b.id === m.params.arguments.id)!.paid = true, text({ ok: true }))
    : m.method === 'tools/call' ? text(bills.filter((b) => !b.paid)) : {}
  res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }))
})
const nice = (ago: number) => new Date(Date.now() - ago * 864e5).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })
const REPORT = [
  'I matched your three open bills with your booked payments.\n',
  '| Bill | Due | Bank | |',
  '|---|---|---|---|',
  `| Spotify, €11.99 | ${nice(3)} | €11.99 to Spotify AB on ${nice(2)} | **Sure** |`,
  `| Hosting Example, $15.00 | ${nice(5)} | €14.21 to Hosting Example Inc on ${nice(5)}, charged as $15.00 | **Sure** (converted) |`,
  `| Library card, €24.00 | ${nice(1)} | nothing from ${nice(11)} until today | **No payment found** |`,
  '\nShall I mark Spotify and Hosting Example as paid? I leave the library card open.',
].join('\n')
const model = createServer(async (req, res) => {
  if (new URL(req.url ?? '/', 'http://x').pathname.endsWith('/models')) return void res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ data: [{ id: 'home-model', context_length: 131072 }] }))
  const b = JSON.parse(await body(req)) as J
  const messages = b.messages as J[]
  const at = messages.findLastIndex((m) => m.role === 'user' && !String(m.content).startsWith('(A note from the app'))
  const round = messages.slice(at + 1).filter((m) => m.role === 'assistant').length
  const said = String(messages[at]?.content)
  const T = (name: string, args: J = {}) => ({ name, args })
  const plan: { calls?: { name: string; args: J }[]; text?: string } = !b.tools
    ? { text: '{"title":"Bills paid this month"}' }
    : /^Delete/.test(said)
      ? [{ calls: [T('load_tools', { names: ['bills__delete_bill'] })] }, { calls: [T('bills__delete_bill', { id: 'b3' })] }, { text: 'I left the library card.' }][round] ?? { text: 'Done.' }
    : /^Update/.test(said)
      ? [{ calls: [T('bills__list_open_items', { due: 'this month' }), T('bills__mark_paid', { id: 'b2', paid_on: day(5) })] }, { text: 'I marked Hosting Example as paid.' }][round] ?? { text: 'Done.' }
    : /yes/i.test(said)
      ? [{ calls: [T('bills__mark_paid', { id: 'b1', paid_on: day(2) })] }, { text: 'Spotify is marked as paid.' }][round] ?? { text: 'Done.' }
      : [
          { calls: [T('use_skill', { name: 'reconcile-payments' }), T('load_tools', { names: ['bills__list_open_items', 'bills__mark_paid'] })] },
          { calls: [T('bills__list_open_items')] },
          { calls: [T('bank_transactions', { text: 'spotify', from: day(13), to: day(0), direction: 'out' }), T('bank_transactions', { text: 'hosting', from: day(15), to: day(0), direction: 'out' }), T('bank_transactions', { text: 'library', from: day(11), to: day(0), direction: 'out' })] },
          { text: REPORT },
        ][round] ?? { text: 'Done.' }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  const chunk = (o: J) => res.write(`data: ${JSON.stringify(o)}\n\n`)
  chunk({ choices: [{ delta: plan.calls ? { tool_calls: plan.calls.map((c, i) => ({ index: i, id: `c${round}${i}`, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) } })) } : { content: plan.text } }] })
  chunk({ choices: [{ delta: {}, finish_reason: plan.calls ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 900, completion_tokens: 60, total_tokens: 960 } })
  res.end('data: [DONE]\n\n')
})
const [mcpUrl, modelUrl] = await Promise.all([listen(mcp), listen(model)])

// --- two accounts ----------------------------------------------------------------------------------------

const db = database()
const now = Date.now()
const people = [1, 2].map((id) => {
  const sid = randomBytes(24).toString('hex')
  db.prepare('INSERT INTO users (id, github_id, login, name, github_token, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, id, `bank-ui-${id}`, id === 1 ? 'Sam Example' : 'Robin Example', encrypt('none'), now, now)
  db.prepare('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(sha256(sid), id, now, now + 864e5)
  return { id, sid, login: `bank-ui-${id}` }
})
const [sam, robin] = people
const vite = spawn(`${process.cwd()}/node_modules/.bin/vite`, ['--port', String(PORT), '--strictPort'], { env: { ...process.env, DATA_DIR: data, GITHUB_CLIENT_ID: 'x', GITHUB_CLIENT_SECRET: 'x', ADMIN_GITHUB_IDS: '1', MC_WATCH: 'off', NOTIFY_WATCH: 'off', MODELS_DEV_URL: 'off' }, stdio: ['ignore', 'pipe', 'pipe'] })
const browsers: { close: () => Promise<void> }[] = []
const stop = async () => {
  for (const b of browsers) await b.close().catch(() => {})
  vite.kill()
  mock.stop()
  for (const s of [mcp, model]) s.closeAllConnections(), s.close()
  rmSync(data, { recursive: true, force: true })
}
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(sig, () => void stop().finally(() => process.exit(1)))
let log = ''
vite.stdout.on('data', (d) => (log += d))
vite.stderr.on('data', (d) => (log += d))
for (let i = 0; i < 150 && !log.includes('ready') && vite.exitCode === null; i++) await sleep(200)
if (!log.includes('ready')) throw new Error(`vite did not start:\n${log}`)
const origin = `http://127.0.0.1:${PORT}`
const api = async (who: typeof sam, method: string, path: string, json?: unknown): Promise<J> => {
  const res = await fetch(`${origin}${path}`, { method, redirect: 'manual', headers: { Cookie: `mvlos_sid=${who.sid}`, 'X-MvL-Account': String(who.id), 'Content-Type': 'application/json', 'X-Forwarded-For': '8.8.4.4' }, body: json === undefined ? undefined : JSON.stringify(json) })
  const text = await res.text()
  if (res.status >= 400) throw new Error(`${method} ${path}: ${res.status} ${text}`)
  try { return JSON.parse(text) as J } catch { return {} }
}

type Page = Awaited<ReturnType<typeof newPage>>
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'
const last: Page[] = []
const owner = new Map<Page, { close: () => Promise<void> }>()
/** These are looked at: a browser each is a lot to keep open. */
const done = async (...pages: Page[]) => { for (const p of pages) await owner.get(p)?.close().catch(() => {}) }
async function open(kind: 'desktop' | 'phone', theme: 'dark' | 'light', path: string, who = sam, ready = /open=bank/.test(path) ? `document.querySelector('.bk-app :is(.bk-guide, .bk-bar)')` : /sub=bank/.test(path) ? `document.querySelector('.bk')` : `document.querySelector('.dock')`): Promise<Page> {
  const [w, h] = kind === 'phone' ? [390, 844] : [1280, 860]
  const b = await launch(w, h)
  browsers.push(b)
  const page = await newPage(b, w, h, '')
  last.splice(0, 1, page)
  owner.set(page, b)
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }, { name: 'prefers-reduced-motion', value: 'reduce' }] })
  if (kind === 'phone') {
    await page.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile: true })
    await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await page.send('Emulation.setUserAgentOverride', { userAgent: IPHONE })
  }
  await page.send('Network.setExtraHTTPHeaders', { headers: { 'X-Forwarded-For': '8.8.4.4' } })
  await be(page, who)
  // A browser that is new to an account takes its saved layout first; the app is opened once that is there.
  if (kind === 'desktop' && path.startsWith('/?')) {
    await page.send('Page.navigate', { url: `${origin}/` })
    await page.waitFor(`!!document.querySelector('.dock')`, 90_000)
    await sleep(2500)
  }
  await page.send('Page.navigate', { url: `${origin}${path}` })
  await page.waitFor(`!!(${ready})`, 90_000)
  await sleep(1600)
  await quiet(page)
  return page
}
const be = async (p: Page, who: typeof sam) => {
  await p.send('Network.clearBrowserCookies')
  for (const [name, value] of [['mvlos_sid', who.sid], ['mvlos_login', who.login], ['mvlos_uid', String(who.id)]]) await p.send('Network.setCookie', { name, value, url: origin })
}
const quiet = (p: Page) => p.eval(`document.querySelectorAll('.toast, [class*="notif-pop"]').forEach((e) => e.remove())`)
const shot = async (p: Page, name: string) => {
  if (!SHOTS) return
  await quiet(p)
  const { data: png } = await p.send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(`${SHOTS}/${name}.png`, Buffer.from(png, 'base64'))
}
const press = (p: Page, text: string, within = 'body') => p.eval<boolean>(`(() => { const e = [...document.querySelectorAll(${JSON.stringify(`${within} button`)})].filter((e) => e.getClientRects().length && !e.disabled).find((e) => (e.getAttribute('aria-label') ?? e.textContent).includes(${JSON.stringify(text)})); e?.scrollIntoView({ block: 'nearest' }); e?.click(); return !!e })()`)
const text = (p: Page, sel: string) => p.eval<string>(`[...document.querySelectorAll(${JSON.stringify(sel)})].map((e) => e.innerText).join('\\n')`)
const scrollTo = (p: Page, sel: string) => p.eval(`document.querySelector(${JSON.stringify(sel)})?.scrollIntoView({ block: 'start' })`)
/** Whether the app can be found: on the dock, and in Spotlight (Ctrl+Space) and All apps (Ctrl+K). */
async function whereIsBank(p: Page) {
  const dock = await p.eval<boolean>(`!!document.querySelector('.dock [aria-label*="Bank"], .dock [title*="Bank"]')`)
  const found: boolean[] = []
  for (const [k, code, vk, list] of [[' ', 'Space', 32, '.sp-results'], ['k', 'KeyK', 75, '.om-list']] as const) {
    await p.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers: 2 })
    await p.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers: 2 })
    await sleep(500)
    await p.send('Input.insertText', { text: 'bank' })
    await sleep(900)
    const seen = await text(p, list)
    // Settings has an entry with the word too: only the app itself counts.
    found.push(list === '.sp-results' ? /Your own bank accounts, read only/.test(seen) : /(^|\n)Bank($|\n)/.test(seen))
    for (let i = 0; i < 2; i++) await p.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }), await sleep(250)
  }
  return { dock, spotlight: found[0], allApps: found[1] }
}
/** Everything the browser keeps for this site. */
const kept = (p: Page) => p.eval<string>(`(async () => {
  const out = [JSON.stringify(localStorage), JSON.stringify(sessionStorage), document.title]
  for (const k of await caches.keys()) for (const r of await (await caches.open(k)).keys()) { out.push(r.url); if (/json/.test((await (await caches.open(k)).match(r))?.headers.get('content-type') ?? '')) out.push(await (await (await caches.open(k)).match(r)).text()) }
  for (const d of (await indexedDB.databases?.()) ?? []) out.push(d.name)
  return out.join('\\n')
})()`)
const PRIVATE = /Spotify AB|Example Works|1843|1,843|1830|Daily account|Testbank|48200|Noodle House/

try {
  // --- before: no bank ------------------------------------------------------------------------------
  const desk = await open('desktop', 'dark', '/')
  let seen = await whereIsBank(desk)
  check('without a bank the app is nowhere', !seen.dock && !seen.spotlight && !seen.allApps, seen)
  const direct = await open('desktop', 'dark', '/?open=bank')
  check('opened anyway, it is the set-up guide', /Step 1 of 6/.test(await text(direct, '.bk-app')) && /does not keep them/.test(await text(direct, '.bk-facts')))
  await shot(direct, 'app-empty-desktop-dark')
  const guide = await open('phone', 'light', '/?open=bank')
  await scrollTo(guide, '.bk-guide')
  await shot(guide, 'guide-1-phone-light')
  for (let i = 2; i <= 6; i++) {
    await press(guide, 'Done, next', '.bk-guide')
    await sleep(250)
    await scrollTo(guide, '.bk-guide')
    if (i === 3) check('the redirect URL and privacy page of this server are there to copy', (await text(guide, '.bk-step')).includes(`${PUBLIC}/api/bank/callback`) && (await text(guide, '.bk-step')).includes(`${PUBLIC}/privacy.html`))
    if (i === 5) check('it says which button, and that unlinked accounts stay away', /Activate by linking accounts/.test(await text(guide, '.bk-step')) && /Not “Request activation”/.test(await text(guide, '.bk-step')) && /will not show up/.test(await text(guide, '.bk-step')))
    await shot(guide, `guide-${i}-phone-light`)
  }
  check('no sideways scrolling on a phone', await guide.eval<boolean>(`[...document.querySelectorAll('.bk-setup, .bk')].every((e) => e.scrollWidth <= e.clientWidth + 1)`))
  await done(desk, direct, guide)
  const card0 = await open('desktop', 'light', '/?open=settings&section=integrations&sub=bank')
  await shot(card0, 'card-setup-desktop-light')

  // --- the application, and connecting ----------------------------------------------------------------
  const app = mock.addApp([`${PUBLIC}/api/bank/callback`], sampleAccounts())
  await card0.eval(`(() => { const b = [...document.querySelectorAll('.bk-guide button')].find((e) => /I have the id/.test(e.textContent)); b.click() })()`)
  await sleep(300)
  await press(card0, 'Paste it instead')
  await sleep(200)
  await card0.eval(`(() => { const set = (e, v) => { Object.getOwnPropertyDescriptor(e.constructor.prototype, 'value').set.call(e, v); e.dispatchEvent(new Event('input', { bubbles: true })) }; set(document.querySelector('.bk-form input:not([type=file])'), ${JSON.stringify(app.id)}); set(document.querySelector('.bk-pem'), ${JSON.stringify(app.pem)}) })()`)
  await sleep(200)
  await press(card0, 'Save', '.bk-form')
  await card0.waitFor(`document.querySelectorAll('.bk-banks button').length > 0`, 15_000)
  // The Bank window behind shows the same list: the one in front is last.
  await card0.eval(`[...document.querySelectorAll('.bk-banks button')].filter((e) => /Testbank/.test(e.textContent)).at(-1).click()`)
  await sleep(200)
  await shot(card0, 'card-connect-desktop-light')
  check('the key is not on the page or in storage any more', !(await card0.eval<string>('document.documentElement.outerHTML')).includes(app.pem.slice(60, 100)) && !(await kept(card0)).includes('PRIVATE KEY'))
  // Through the bank's page, coming back to this server's own address (here instead of the public one).
  const { url } = await api(sam, 'POST', '/api/bank/connect', { country: 'NL', bank: 'Testbank', back: 'desktop' })
  const yes = mock.approve(url as string)
  // A bank can take a minute to read the first time: that must not lock the rest of the card.
  let release = () => {}
  mock.hold = { path: /transactions/, until: new Promise((r) => (release = r)) }
  await card0.send('Page.navigate', { url: `${origin}/api/bank/callback?${new URLSearchParams({ state: yes.state, code: yes.code })}` })
  await card0.waitFor(`document.querySelectorAll('.bk-account').length === 2`, 60_000)
  await sleep(1200)
  check('back from the bank: said, on the same card', /^Connected\./.test(await text(card0, '.bk-notice')))
  await press(card0, 'Agents may see Daily account')
  await card0.waitFor(`[...document.querySelectorAll('.bk-account button')].some((b) => b.textContent.trim() === 'Reading…')`, 8000)
  check('while one account is read, only its own Refresh waits', await card0.eval<boolean>(`(() => { const rows = [...document.querySelectorAll('.bk-account')]; return rows.length === 2 && rows.every((r) => !r.querySelector('[role=switch]').disabled) && rows.filter((r) => [...r.querySelectorAll('button')].some((b) => b.textContent === 'Reading…' && b.disabled)).length === 1 })()`))
  mock.hold = null
  release()
  await card0.waitFor(`/Read just now/.test(document.querySelector('.bk').innerText)`, 15_000)
  await shot(card0, 'card-connected-desktop-light')
  await scrollTo(card0, '.bk-more')
  await sleep(200)
  await shot(card0, 'card-models-desktop-light')

  await done(card0)

  // --- the app ----------------------------------------------------------------------------------------
  const bank = await open('desktop', 'dark', '/?open=bank')
  await bank.waitFor(`document.querySelectorAll('.bk-tx').length > 20`, 20_000)
  await sleep(1500)
  const shown = await text(bank, '.bk-app')
  check('accounts, balances and transactions by day', /€1,830\.87/.test(shown) && /JP¥48,200|¥48,200/.test(shown) && /Yesterday/i.test(shown) && /Pending/.test(shown) && /Spotify AB/.test(shown))
  check('money in and out per currency, not added together', /IN, EUR/i.test(shown) && /IN, JPY/i.test(shown))
  await shot(bank, 'app-desktop-dark')
  await press(bank, 'Hide amounts')
  await sleep(200)
  check('hidden amounts are really gone from the page', !/1,830|11\.99|48,200/.test(await text(bank, '.bk-app')))
  await shot(bank, 'app-hidden-desktop-dark')
  await press(bank, 'Show amounts')
  check('nothing of the bank in storage, caches or the title', !PRIVATE.test(await kept(bank)), (PRIVATE.exec(await kept(bank)) ?? [])[0])
  seen = await whereIsBank(bank)
  check('with a bank it is in Spotlight and All apps', seen.spotlight && seen.allApps, seen)
  await press(bank, 'Spotify AB')
  const phone = await open('phone', 'dark', '/?open=bank')
  await phone.waitFor(`document.querySelectorAll('.bk-tx').length > 20`, 20_000)
  await shot(phone, 'app-phone-dark')
  check('the app fits a phone', await phone.eval<boolean>(`document.querySelector('.bk-app').scrollWidth <= document.querySelector('.bk-app').clientWidth + 1 && document.querySelector('.bk-body').scrollWidth <= document.querySelector('.bk-body').clientWidth + 1`))
  const phoneLight = await open('phone', 'light', '/?open=bank')
  await phoneLight.waitFor(`document.querySelectorAll('.bk-tx').length > 20`, 20_000)
  await press(phoneLight, 'Spotify AB')
  await sleep(200)
  await phoneLight.eval(`document.querySelector('.bk-list').scrollIntoView({ block: 'start' })`)
  await shot(phoneLight, 'app-list-phone-light')
  // Agents needs a model before it shows its settings on the page.
  const { endpoint } = await api(sam, 'POST', '/api/agents/custom-openai', { name: 'Home', url: `${modelUrl}/v1` })
  const MODEL = `custom/${endpoint.id}/home-model`
  await api(sam, 'PUT', '/api/state/agents', { value: { quickModel: MODEL, replySuggestions: false, titleRefresh: false } })
  await api(sam, 'POST', '/api/agents/plugins', { url: mcpUrl, name: 'bills' })
  const cardPhone = await open('phone', 'dark', '/agents/settings/bank', sam, `document.querySelector('.bk-account')`)
  await shot(cardPhone, 'card-agents-page-phone-dark')
  check('the card is on the Agents page too, and fits', await cardPhone.eval<boolean>(`document.querySelector('.bk').scrollWidth <= document.querySelector('.bk').clientWidth + 1`))

  await done(phone, phoneLight, cardPhone)

  // --- a thread that matches bills ----------------------------------------------------------------------
  await bank.send('Page.navigate', { url: `${origin}/?open=bank` })
  await bank.waitFor(`document.querySelectorAll('.bk-tx').length > 20`, 60_000)
  await press(bank, 'Ask an agent')
  await bank.waitFor(`!!document.querySelector('.agt-composer textarea')`, 20_000)
  const threads = (await api(sam, 'GET', '/api/agents/threads')) as unknown as J[]
  check('Ask an agent opens a thread with the bank tools on, on an allowed model', threads[0]?.tools.includes('bank') && threads[0].model === MODEL)
  const id = threads[0].id as string
  const chat = await open('desktop', 'light', `/agents/${id}`, sam, `document.querySelector('.agt-composer textarea')`)
  const send = async (p: Page, say: string) => {
    await p.eval(`document.querySelector('.agt-composer textarea').focus()`)
    await p.send('Input.insertText', { text: say })
    await sleep(200)
    await p.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' })
    await p.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
  }
  await send(chat, 'Which of my open bills were paid from my bank account? Spotify should be one of them.')
  await chat.waitFor(`/No payment found/.test(document.body.innerText)`, 30_000)
  await sleep(900)
  check('the thread says it has bank data in it', /Bank data/.test(await text(chat, '.agt-chip-bank')))
  await shot(chat, 'thread-matched-desktop-light')
  await send(chat, 'Yes, mark Spotify as paid.')
  await chat.waitFor(`!!document.querySelector('.agt-tool.is-asking')`, 20_000)
  await sleep(500)
  await shot(chat, 'thread-asks-desktop-light')
  check('its card says where that can be changed', /Trust with bank data/.test(await text(chat, '.agt-tool.is-asking')))
  check('marking it paid waits for a yes', !bills[0].paid)
  await chat.eval(`[...document.querySelectorAll('.agt-tool.is-asking button')].find((e) => /^Allow/.test(e.textContent.trim())).click()`)
  await chat.waitFor(`/is marked as paid/.test(document.body.innerText)`, 20_000)
  check('and then it is', bills[0].paid && !bills[2].paid)
  const chatPhone = await open('phone', 'dark', `/agents/${id}`, sam, `/is marked as paid/.test(document.body.innerText)`)
  await shot(chatPhone, 'thread-phone-dark')
  // The same thread on a model that may not see it.
  await api(sam, 'PUT', '/api/bank/settings', { models: { own: false, models: [] } })
  await chat.send('Page.reload')
  await chat.waitFor(`!!document.querySelector('.agt-chip-bank.is-blocked')`, 30_000)
  await sleep(600)
  await send(chat, 'And the library card?')
  await chat.waitFor(`/see this thread.s bank data/.test(document.body.innerText)`, 10_000)
  await sleep(300)
  await shot(chat, 'thread-model-not-allowed-desktop-light')
  await press(chat, 'Cancel', '.dlg')
  await sleep(200)
  check('Cancel keeps the message in the box, unsent', (await chat.eval<string>(`document.querySelector('.agt-composer textarea').value`)) === 'And the library card?')
  await api(sam, 'PUT', '/api/bank/settings', { models: { own: true, models: [] } })
  check('nothing of the bank in the browser after the thread either', !/Example Works|1843|48200|Noodle House/.test(await kept(chat)))

  // --- the bills app trusted with bank data -------------------------------------------------------------
  const plugin = async () => ((await api(sam, 'GET', '/api/agents/plugins')).plugins as J[]).find((p) => p.name === 'bills')!
  const row = `document.querySelector('.plg-trust-row')`
  const settings = async (kind: 'desktop' | 'phone', theme: 'dark' | 'light') => {
    const p = await open(kind, theme, '/agents/settings/plugins', sam, `document.querySelector('.plg-more summary')`)
    await p.eval(`document.querySelector('.plg-more summary').click()`)
    await p.waitFor(`!!${row}`, 10_000)
    await p.eval(`${row}.scrollIntoView({ block: 'center' })`)
    await sleep(400)
    return p
  }
  const looks: Page[] = []
  for (const [kind, theme] of [['desktop', 'dark'], ['desktop', 'light'], ['phone', 'light'], ['phone', 'dark']] as const) {
    const p = await settings(kind, theme)
    looks.push(p)
    const at = `${kind}-${theme}`
    await shot(p, `trust-off-${at}`)
    await press(p, 'Trust bills with bank data')
    await p.waitFor(`document.querySelectorAll('.plg-trust-tools li').length === 7`, 10_000)
    await sleep(400)
    await shot(p, `trust-question-${at}`)
    check(`${at}: the question says what it means, and fits`, /goes to bills/.test(await text(p, '.dlg')) && /written by others/.test(await text(p, '.dlg')) && /Deleting always asks/.test(await text(p, '.dlg')) && await p.eval<boolean>(`(() => { const d = document.querySelector('.dlg'), b = document.querySelector('.dlg-body'), r = d.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth && b.scrollWidth <= b.clientWidth + 1 })()`), await p.eval(`JSON.stringify(document.querySelector('.dlg').getBoundingClientRect())`))
    check(`${at}: Cancel has the focus, and leaves it off`, (await p.eval<string>(`document.activeElement.textContent`)) === 'Cancel' && await press(p, 'Cancel', '.dlg') && (await sleep(300), (await plugin()).bankTrust === null))
    await press(p, 'Trust bills with bank data')
    await p.waitFor(`document.querySelectorAll('.plg-trust-tools li').length === 7`, 10_000)
    await p.eval(`document.querySelector('.dlg-body').scrollTo(0, 9999)`)
    await sleep(300)
    await shot(p, `trust-question-end-${at}`)
    if (kind === 'desktop' && theme === 'dark') {
      check('deleting cannot be switched on', await p.eval<boolean>(`document.querySelector('[aria-label="delete_bill runs without asking"]').disabled`))
      // The name works as well as the switch, once.
      await p.eval(`[...document.querySelectorAll('.plg-trust-tools label')].find((l) => /update_account_balance/.test(l.textContent)).querySelector('code').click()`)
      await sleep(200)
      check('a tool can be switched, by its name too', await p.eval<boolean>(`document.querySelector('[aria-label="update_account_balance runs without asking"]').getAttribute('aria-checked') === 'true'`))
    }
    await press(p, 'Trust with bank data', '.dlg')
    await p.waitFor(`/without asking and/.test(${row}.innerText)`, 10_000)
    await sleep(300)
    await shot(p, `trust-on-${at}`)
    const t = (await plugin()).bankTrust
    check(`${at}: on, with what was picked (${t?.run}, ${t?.ask})`, t?.run === (theme === 'dark' && kind === 'desktop' ? 4 : 3))
    check(`${at}: the page does not scroll sideways`, await p.eval<boolean>(`document.documentElement.scrollWidth <= innerWidth && ${row}.scrollWidth <= ${row}.clientWidth + 1`))
    if (p !== looks[3]) {
      await press(p, 'Trust bills with bank data')
      await p.waitFor(`!/without asking and/.test(${row}.innerText)`, 10_000)
      check(`${at}: off again without a question`, (await plugin()).bankTrust === null)
    }
  }
  const perms = await open('phone', 'dark', '/agents/settings/permissions', sam, `/trusted with bank data/.test(document.body.innerText)`)
  await perms.eval(`[...document.querySelectorAll('.set-row strong')].find((e) => /trusted with bank data/.test(e.textContent)).scrollIntoView({ block: 'center' })`)
  await sleep(300)
  await shot(perms, 'trust-permissions-phone-dark')
  await chat.send('Page.reload')
  await chat.waitFor(`!!document.querySelector('.agt-composer textarea')`, 30_000)
  await sleep(1200)
  await chat.eval(`(() => { const e = document.querySelector('.agt-composer textarea'); e.focus(); e.select() })()`)
  await send(chat, 'Update the bills app with the hosting payment.')
  await chat.waitFor(`/marked Hosting Example as paid/.test(document.body.innerText)`, 30_000)
  await sleep(600)
  check('trusted: the change ran without a card, and the chat says so on both steps', bills[1].paid && !(await chat.eval<boolean>(`!!document.querySelector('.agt-tool.is-asking')`)) && (await chat.eval<number>(`[...document.querySelectorAll('.agt-tool-checked')].filter((e) => /Allowed: trusted with bank data/.test(e.textContent)).length`)) === 2)
  await shot(chat, 'trust-ran-desktop-light')
  await send(chat, 'Delete the library card bill.')
  await chat.waitFor(`!!document.querySelector('.agt-tool.is-asking')`, 20_000)
  await sleep(500)
  check('deleting still asks, and says why', /deleting always asks/.test(await text(chat, '.agt-tool.is-asking')))
  await shot(chat, 'trust-delete-asks-desktop-light')
  const askPhone = await open('phone', 'dark', `/agents/${id}`, sam, `document.querySelector('.agt-tool.is-asking')`)
  await shot(askPhone, 'trust-delete-asks-phone-dark')
  await press(chat, 'Decline', '.agt-tool.is-asking')
  await chat.waitFor(`/left the library card/.test(document.body.innerText)`, 20_000)
  await askPhone.waitFor(`/left the library card/.test(document.body.innerText)`, 20_000)
  await askPhone.eval(`[...document.querySelectorAll('.agt-tool-checked')].at(-1).scrollIntoView({ block: 'center' })`)
  await sleep(500)
  await shot(askPhone, 'trust-ran-phone-dark')
  // Not trusted again: the card with the pointer, on a phone.
  await api(sam, 'DELETE', `/api/agents/plugins/${(await plugin()).id}/bank-trust`)
  bills[1].paid = false
  await send(chat, 'Update the bills app with the hosting payment.')
  await chat.waitFor(`!!document.querySelector('.agt-tool.is-asking')`, 20_000)
  await askPhone.send('Page.reload')
  await askPhone.waitFor(`!!document.querySelector('.agt-tool.is-asking')`, 30_000)
  await sleep(1200)
  await askPhone.eval(`document.querySelector('.agt-tool.is-asking').scrollIntoView({ block: 'end' })`)
  await sleep(300)
  await shot(askPhone, 'trust-pointer-phone-dark')
  await shot(chat, 'trust-pointer-desktop-light')
  await askPhone.eval(`document.querySelector('.agt-tool.is-asking .link-btn').click()`)
  await askPhone.waitFor(`!!document.querySelector('.plg-list')`, 10_000)
  check('the pointer opens the plugins', !bills[1].paid)
  await done(...looks, perms, askPhone)

  await done(bank, chat, chatPhone)

  // --- ending soon, over -----------------------------------------------------------------------------------
  db.prepare('UPDATE bank_connections SET valid_until = ?').run(Date.now() + 4 * 864e5)
  const soon = await open('phone', 'dark', '/?open=bank')
  await soon.waitFor(`!!document.querySelector('.bk-ending')`, 20_000)
  await shot(soon, 'app-ending-phone-dark')
  db.prepare('UPDATE bank_connections SET valid_until = ?').run(Date.now() - 1000)
  const over = await open('desktop', 'light', '/?open=bank')
  await over.waitFor(`!!document.querySelector('.bk-ending.is-over')`, 20_000)
  check('over: says so, offers Renew, keeps what was read', /Renew/.test(await text(over, '.bk-ending')) && (await over.eval<number>(`document.querySelectorAll('.bk-tx').length`)) > 20)
  await shot(over, 'app-expired-desktop-light')
  const cardOver = await open('phone', 'light', '/agents/settings/bank', sam, `document.querySelector('.bk-account')`)
  await shot(cardOver, 'card-expired-phone-light')

  await done(soon, over, cardOver)

  // --- somebody else in the same browser --------------------------------------------------------------------
  // The dock and the open window are saved with the account: pin it, leave it open.
  await api(sam, 'PUT', '/api/state/dock', { value: { order: ['terminal', 'files', 'bank'], removed: [] } })
  const mine = await open('desktop', 'dark', '/?open=bank')
  await mine.waitFor(`document.querySelectorAll('.bk-tx').length > 20`, 20_000)
  check('pinned, it is on the dock', (await whereIsBank(mine)).dock)
  await be(mine, robin)
  await mine.send('Page.navigate', { url: `${origin}/` })
  await mine.waitFor(`!!document.querySelector('.dock')`, 60_000)
  await sleep(2500)
  seen = await whereIsBank(mine)
  check('another account in this browser: no app, no window, no data', !seen.dock && !seen.spotlight && !seen.allApps && !(await mine.eval<boolean>(`!!document.querySelector('.bk-app')`)) && !PRIVATE.test(await text(mine, 'body')) && !PRIVATE.test(await kept(mine)), seen)
  // Even with the first one's dock in its own settings.
  await api(robin, 'PUT', '/api/state/dock', { value: { order: ['terminal', 'bank'], removed: [] } })
  await mine.send('Page.reload')
  await mine.waitFor(`!!document.querySelector('.dock')`, 60_000)
  await sleep(2500)
  check('nor with a dock that names it', !(await whereIsBank(mine)).dock)
  await be(mine, sam)
  await mine.send('Page.navigate', { url: `${origin}/` })
  await mine.waitFor(`!!document.querySelector('.dock')`, 60_000)
  await sleep(2500)
  seen = await whereIsBank(mine)
  check('and it is back for the first', seen.dock && seen.spotlight, seen)
  // Signed out in the tab that shows it. (Set again: this browser drops cookies set by hand between the two pages.)
  await be(mine, sam)
  await mine.send('Page.navigate', { url: `${origin}/?open=bank` })
  await mine.waitFor(`document.querySelectorAll('.bk-tx').length > 20`, 20_000)
  await mine.eval(`fetch('/api/auth/logout', { method: 'POST', headers: { 'X-MvL-Account': '1' } }).then(() => 1)`)
  await mine.send('Page.reload')
  await sleep(4000)
  check('signed out, nothing of it is on screen or kept', !PRIVATE.test(await text(mine, 'body')) && !PRIVATE.test(await kept(mine)))
  const errors = [desk, direct, guide, card0, bank, phone, chat, over, mine].flatMap((p) => p.errors)
  check('no errors in any page', !errors.length, errors.slice(0, 5))
  check('every request to the bank was as documented', !mock.broken.length, mock.broken.slice(0, 3))
} catch (e) {
  for (const [i, b] of last.entries()) await shot(b, `failed-${i}`).catch(() => {})
  console.log(last[0]?.errors.slice(0, 5), await last[0]?.eval('[location.href, document.readyState, document.documentElement.outerHTML.slice(0, 300)]').catch(String), log.slice(-600))
  check(`it ran to its end (${(e as Error).stack})`, false)
} finally {
  await stop()
}
console.log(failed ? `${failed} FAILED` : 'all passed')
process.exit(failed ? 1 : 0)
