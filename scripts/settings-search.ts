// The search in Settings and in the Agents settings (src/data/settingsSearch.ts, settingsIndex.ts,
// src/apps/SettingsSearch.tsx, revealSetting.ts):
//
//   - the matching, on made-up settings: names before other words before descriptions, words in any
//     order, case, accents, typos, what is marked
//   - end to end in the repository's muted headless Chromium, against its own Vite dev server with a
//     scratch DATA_DIR: opens every pane of Settings, every service in Integrations and every section
//     of the Agents settings, for an admin with everything linked, for a plain account and for a
//     visitor. A setting on screen that the index doesn't have fails, and so does an entry that is
//     nowhere. Then what is found, the keys, going to a setting, and that nobody but an admin is
//     shown an admin's settings
//
//   pnpm check:settings-search      SETTINGS_SEARCH_PORT=5283 by default
//
// SETTINGS_SEARCH_SHOTS=<folder outside the repo> saves screenshots. When it says a setting is
// missing: add it to src/data/settingsIndex.ts. Everything linked is made up, in the page.

import { randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { searchSettings, type Setting } from '../src/data/settingsSearch.ts'

const WT = process.cwd()
const PORT = Number(process.env.SETTINGS_SEARCH_PORT ?? 5283)
if (PORT < 5170 || PORT > 5299) throw new Error('Use a port in 5170–5299')
const SHOTS = process.env.SETTINGS_SEARCH_SHOTS

let failed = 0
const check = (what: string, ok: boolean, extra?: unknown) => {
  console.log(ok ? 'PASS' : 'FAIL', what, ok || extra === undefined ? '' : JSON.stringify(extra))
  if (!ok) failed++
}

// --- the matching ----------------------------------------------------------------------------------

const made = (name: string, extra: Partial<Setting> = {}): Setting => ({ id: name, pane: 'x', name, ...extra })
const SAMPLE: Setting[] = [
  made('Terminal colours', { text: 'Follows the theme of the desktop.' }),
  made('Look', { words: 'theme skin', text: 'How it looks.' }),
  made('Theme', { text: 'Which colours are used.', options: ['Light', 'Café crème'] }),
  made('Step limit', { group: 'Long jobs', text: 'How many times the agent may use its tools for one message.', options: ['Short', 'Very long'], words: 'rounds tool budget' }),
  made('Check-in', { text: `${'Nothing here to see. '.repeat(12)}The needle is far along in it, and then some more words follow it.` }),
]
const names = (q: string) => searchSettings(q, SAMPLE).map((h) => h.setting.name)
check('a name comes before another word for it, and that before a description', names('theme').join() === 'Theme,Look,Terminal colours', names('theme'))
check('words match in any order, and all of them', names('budget tool').join() === 'Step limit' && names('budget theme').length === 0, [names('budget tool'), names('budget theme')])
check('the start of a word is enough', names('ste lim').join() === 'Step limit', names('ste lim'))
check('case and accents do not matter', names('CAFE creme').join() === 'Theme' && names('café').join() === 'Theme', names('CAFE creme'))
check('a choice is found', names('very long').join() === 'Step limit', names('very long'))
check('a small typo still finds it', names('stpe limit')[0] === 'Step limit' && names('thmee')[0] === 'Theme' && names('buget').includes('Step limit'), [names('stpe limit'), names('thmee'), names('buget')])
check('a hyphen may be left out', names('checkin').join() === 'Check-in' && names('check-in').join() === 'Check-in', names('checkin'))
check('one or many is the same', names('themes')[0] === 'Theme' && names('budgets').join() === 'Step limit' && names('job')[0] === 'Step limit', [names('themes'), names('budgets')])
check('small words are left out when nothing has them', names('how do I change the theme')[0] === 'Theme', names('how do I change the theme'))
check('nonsense finds nothing', !names('qqzzyx').length && !names('   ').length && !names('?!').length)
const hit = searchSettings('needle', SAMPLE)[0]
check('the matching part of a long description is shown, and marked', !!hit?.snippet && hit.snippet.text.length < 140 && hit.snippet.ranges.map(([a, b]) => hit.snippet!.text.slice(a, b)).join() === 'needle', hit)
const marked = searchSettings('step', SAMPLE)[0]
check('the match in a name is marked', marked.name.map(([a, b]) => marked.setting.name.slice(a, b)).join() === 'Step', marked)
const choice = searchSettings('creme', SAMPLE)[0]
check('a choice that matched is named, and marked', !!choice?.snippet && choice.snippet.ranges.map(([a, b]) => choice.snippet!.text.slice(a, b)).join() === 'crème', choice)

// --- made-up accounts --------------------------------------------------------------------------------

const data = mkdtempSync(join(tmpdir(), 'mvlos-settings-search-'))
process.env.DATA_DIR = data
const { database, encrypt, sha256 } = await import('../server/db.ts')
const { launch, newPage, sleep } = await import('./perf/cdp.ts')
const now = Date.now()
const db = database()
const ADMIN = { id: 1, login: 'made-up-admin', sid: randomBytes(24).toString('hex') }
const PLAIN = { id: 2, login: 'made-up-user', sid: randomBytes(24).toString('hex') }
for (const u of [ADMIN, PLAIN]) {
  db.prepare('INSERT INTO users (id, github_id, login, github_token, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(u.id, u.id, u.login, encrypt('none'), now, now)
  db.prepare('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(sha256(u.sid), u.id, now, now + 86400_000)
}

type J = Record<string, unknown>
const model = (name: string) => ({ name, label: name, thinking: true, vision: true, contextLength: 100_000, provider: 'ollama', efforts: ['low', 'high'] })
const spend = { today: 1, month: 2, total: 3, since: '2026-01-01', unpriced: 0, credit: null, included: null }
const openai = (linked: boolean) => ({ provider: linked ? 'apikey' : 'off', model: 'gpt-image-1', models: ['gpt-image-1'], apiKey: linked ? 'settings' : null, chatgpt: null, signingIn: false, usage: { today: 0, limit: 50 }, ready: linked })
const search = (provider: string) => ({ provider, searxng: { url: 'https://search.example.com', auth: false }, brave: { key: true }, kagi: { key: false }, tavily: { key: false }, custom: { url: 'https://api.example.com/?q={query}', method: 'POST', body: '{}', headers: [{ name: 'X-Key', set: true }], map: { results: 'items', title: 'title', url: 'url', snippet: 'text' } } })
const comfy = (linked: boolean) => ({ url: linked ? 'https://comfy.example.com' : '', token: false, hosts: linked ? [{ id: 'h1', name: 'GPU', url: 'https://comfy.example.com', token: false, default: true }] : [], defaultHost: linked ? 'h1' : '', preset: linked ? 'z_image' : 'sdxl', model: '', clip: '', vae: '', askBeforeGenerate: false, askBeforeSavingObservations: false, saveImageLearnings: true, civitaiLookup: true, civitaiKey: false, qualityCheck: true, prediction: {} })
const bankView = (linked: boolean) => ({
  app: linked ? { fingerprint: 'aa:bb', sandbox: false, countries: ['NL'] } : null, callback: 'https://desk.example.com/api/bank/callback', origin: 'https://desk.example.com', addressProblem: null, now,
  connections: linked ? [{ id: 'c1', bank: 'Made-up Bank', country: 'NL', status: 'active', validUntil: now + 9e9, soon: false }] : [],
  accounts: linked ? [{ id: 'a1', name: 'Made-up account', label: '', bank: 'Made-up Bank', number: '•• 1234', currency: 'EUR', agents: true, balances: [], balancesAt: now, transactionsAt: now, coversFrom: null, problem: null, connection: 'c1', status: 'active', readable: true, refreshAt: 0 }] : [],
  models: { own: true, models: [] }, retention: 90,
})
const family = { ok: true, error: '' }
const picks = { model: '', clip: '', videoVae: '', audioVae: '', turboLora: '', latentUpscaler: '' }
const tool = { name: 'list_things', exposed: 'plugin__list_things', description: 'Lists things', readOnly: true, destructive: false, learnable: true }
const plugin = { id: 'p1', kind: 'mcp', name: 'Made-up server', url: 'https://mcp.example.com', transport: 'streamable', enabled: true, status: 'connected', auth: 'none', scopes: [], headerSet: false, headerName: null, stdio: null, tools: [tool], server: null, lastError: null, learnTool: null, learnedAt: null, bankTrust: null, createdAt: now, updatedAt: now }

/** What /api/me says on top of the server's own answer, and answers of the made-up services. */
const FULL = {
  me: {
    googleEnabled: true, google: { email: 'someone@example.com', canWrite: true }, caldav: [{ id: 1, label: 'Made-up account', url: 'https://caldav.example.com', username: 'someone' }],
    integrations: { updown: null, ollama: 'settings', openai: true, openaiKey: true, claude: 'settings', customOpenAI: 0, bank: true },
    seafile: { url: 'https://files.example.com', username: 'someone@example.com', name: 'Made-up person', version: '12', office: { url: 'https://office.example.com' } },
    signIn: { github: true, google: true },
  },
  user: { python: true, githubScopes: ['read:user', 'repo', 'read:org'] },
  get: {
    '/api/seafile/libraries': [{ id: '00000000-0000-4000-8000-000000000001', name: 'Made-up library', type: 'mine', owner: null, encrypted: false, permission: 'rw', size: 1, mtime: 1 }],
    '/api/bank': bankView(true), '/api/bank/banks': { banks: [{ name: 'Made-up Bank', beta: false, days: 180 }] },
    '/api/agents/websearch': search('custom'), '/api/agents/openai': openai(true), '/api/agents/images/settings': comfy(true),
    '/api/agents/images/hosts': { hosts: [{ id: 'h1', name: 'GPU', default: true, reachable: true }] }, '/api/agents/images/catalog': { checkpoints: [], diffusionModels: ['z.safetensors'], clips: ['c.safetensors'], vaes: ['v.safetensors'], clipTypes: [], samplers: ['euler'], schedulers: ['simple'], loras: [] },
    '/api/video/catalog': { catalog: { families: { minimax_h3: family, ltx25: family }, models: [], clips: [], vaes: [], loras: [], latentUpscalers: [], samplers: [], schedulers: [] }, chosen: { minimax_h3: picks, ltx25: picks }, resolved: { minimax_h3: picks, ltx25: picks } },
    '/api/agents/models': [model('made-up-one'), model('made-up-two')], '/api/agents/defaults': { quick: 'made-up-one', deep: 'made-up-two', title: 'made-up-one', check: 'made-up-one' },
    '/api/agents/plugins': { plugins: [plugin], stdio: true, max: 50 }, '/api/agents/plugins/p1/calls': { calls: [] },
    '/api/agents/plugin-grants': { bank: [], always: [{ pluginId: 'p1', server: 'Made-up server', tool: 'made-up-one', since: now }, { pluginId: 'p1', server: 'Made-up server', tool: 'made-up-two', since: now }], timed: [] },
    '/api/agents/spend': { anthropic: spend, openai: spend, chatgpt: null },
    '/api/agents/projects': [{ id: 1, name: 'Made-up project', sort: 0, createdAt: now }],
    '/api/agents/checkin': { status: { zone: 'Europe/Amsterdam', last: null, blocked: null, quieter: false }, ends: [{ id: 'e1', what: 'Made-up end', why: '', kind: 'task', source: { kind: 'todo', id: 'x', title: 'Made up' }, when: null, state: 'open', until: null, createdAt: now, updatedAt: now }] },
    '/api/agents/dictation/terms': { terms: [{ id: 1, term: 'Made-up word', variants: [], source: 'manual', origin: null, useCount: 0 }] },
    '/api/mail/accounts': { accounts: [{ id: 1, label: 'Made-up mail', username: 'someone@example.com', url: 'https://mail.example.com' }, { id: 2, label: 'Made-up mail two', username: 'other@example.com', url: 'https://mail.example.com' }] },
    '/api/mail/1/bootstrap': { mailboxes: [], identities: [{ id: 'i1', name: 'Made-up person', email: 'someone@example.com', replyTo: null, bcc: null, textSignature: '' }, { id: 'i2', name: 'Made-up person', email: 'alias@example.com', replyTo: null, bcc: null, textSignature: '' }], maxSizeUpload: 1, canSend: true, username: 'someone' },
    '/api/mail/2/bootstrap': { mailboxes: [], identities: [], maxSizeUpload: 1, canSend: true, username: 'other' },
    '/api/calendar/calendars': { calendars: [{ id: 'cal1', name: 'Made-up calendar', color: '#888', primary: true, writable: true, source: 'Google', selected: true }], errors: [] },
    '/api/contacts': { books: [{ id: 'local', name: 'On this site', source: 'MvL OS', writable: true }, { id: 'b2', name: 'Fastmail', source: 'Fastmail', writable: true, account: 1 }], contacts: [], groups: [], errors: [] },
    '/api/contacts/accounts': { accounts: [{ id: 1, label: 'Made-up account', url: 'https://carddav.example.com', username: 'someone' }], reusable: [] },
    '/api/code/orgs': { orgs: [], canListOrgs: true, clientId: 'x', error: null },
  } as J,
}
/** Has a key for models, and nothing else. */
const LITTLE = { me: { integrations: { updown: null, ollama: 'settings', customOpenAI: 0 }, signIn: { github: true, google: true } }, user: {}, get: { '/api/agents/websearch': search('searxng'), '/api/agents/openai': openai(false), '/api/agents/images/settings': comfy(false), '/api/bank': bankView(false), '/api/agents/models': FULL.get['/api/agents/models'], '/api/agents/defaults': FULL.get['/api/agents/defaults'] } as J }
const inject = (who: typeof ADMIN | null, mock: J) => `
try { Object.defineProperty(document, 'cookie', { configurable: true, get: () => ${JSON.stringify(who ? `mvlos_login=${who.login}; mvlos_uid=${who.id}` : '')}, set: () => {} }) } catch {}
document.addEventListener('DOMContentLoaded', () => { const s = document.createElement('style'); s.textContent = '.notices{display:none!important}'; document.head.append(s) })
window.__mock = ${JSON.stringify(mock)}
const real = window.fetch.bind(window)
window.fetch = async (input, init) => {
  const path = new URL(typeof input === 'string' ? input : input.url ?? String(input), location.href).pathname
  const m = window.__mock
  if ((init?.method ?? 'GET') !== 'GET') return real(input, init)
  if (m.get && path in m.get) return new Response(JSON.stringify(m.get[path]), { headers: { 'Content-Type': 'application/json' } })
  if (path !== '/api/me' || !m.me) return real(input, init)
  const res = await real(input, init)
  const body = await res.json()
  return new Response(JSON.stringify({ ...body, ...m.me, user: body.user && { ...body.user, ...m.user } }), { status: res.status, headers: { 'Content-Type': 'application/json' } })
}
`

const vite = spawn(`${WT}/node_modules/.bin/vite`, ['--port', String(PORT), '--strictPort'], { cwd: WT, env: { ...process.env, DATA_DIR: data, GITHUB_CLIENT_ID: 'x', GITHUB_CLIENT_SECRET: 'x', ADMIN_GITHUB_IDS: String(ADMIN.id), MC_WATCH: 'off' }, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
const stopVite = () => {
  try {
    process.kill(-vite.pid!, 'SIGTERM')
  } catch {
    vite.kill()
  }
}
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(sig, () => (stopVite(), process.exit(1)))
let log = ''
vite.stdout.on('data', (d) => (log += d))
vite.stderr.on('data', (d) => (log += d))
const origin = `http://127.0.0.1:${PORT}`
// One browser each: accounts in the same browser would sign each other out.
const browsers = new Map<string, Awaited<ReturnType<typeof launch>>>()
type P = Awaited<ReturnType<typeof newPage>>
const pages: P[] = []
async function shotOf(page: P | undefined, name: string) {
  if (!SHOTS || !page) return
  mkdirSync(SHOTS, { recursive: true })
  await sleep(250)
  const { data: png } = await page.send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(png, 'base64'))
}

try {
  for (let i = 0; i < 150 && !log.includes('ready') && vite.exitCode === null; i++) await sleep(200)
  if (!log.includes('ready') || vite.exitCode !== null) throw new Error(`vite did not start:\n${log}`)

  async function open(path: string, who: typeof ADMIN | null, mock: J, o: { width?: number; height?: number; phone?: boolean; light?: boolean; calm?: boolean; agent?: string } = {}): Promise<P> {
    const { width = 1440, height = 1000, phone = false } = o
    const name = who?.login ?? ''
    if (!browsers.has(name)) browsers.set(name, await launch(1440, 1000))
    const page = await newPage(browsers.get(name)!, width, height, inject(who, mock))
    pages.push(page)
    if (phone) {
      await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: true })
      await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    }
    if (o.agent) await page.send('Emulation.setUserAgentOverride', { userAgent: o.agent })
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: o.light ? 'light' : 'dark' }, { name: 'prefers-reduced-motion', value: o.calm ? 'reduce' : 'no-preference' }] })
    if (who) await page.send('Network.setExtraHTTPHeaders', { headers: { Cookie: `mvlos_sid=${who.sid}; mvlos_login=${who.login}; mvlos_uid=${who.id}; mvlos_cache_purge=2` } })
    await page.send('Page.navigate', { url: `${origin}${path}` })
    await page.waitFor(`document.readyState === 'complete' && !!document.querySelector('#root > *')`, 90_000)
    for (let i = 0; i < 40 && (await page.eval(`!!document.querySelector('.boot')`)); i++) {
      await key(page, 'Escape')
      await sleep(250)
    }
    await page.waitFor(`import('/src/os/account.ts').then(m => m.getAccount().status === '${who ? 'user' : 'anon'}')`, 30_000)
    return page
  }
  const CODES: Record<string, number> = { Escape: 27, Enter: 13, ArrowDown: 40, ArrowUp: 38, Tab: 9, '/': 191 }
  async function key(page: P, k: string, modifiers = 0) {
    const code = k === '/' ? 'Slash' : k.length === 1 ? `Key${k.toUpperCase()}` : k
    const vk = CODES[k] ?? k.toUpperCase().charCodeAt(0)
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers, ...(k.length === 1 && !modifiers ? { text: k } : k === 'Enter' ? { text: '\r' } : {}) })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers })
  }
  const shot = shotOf

  // --- every setting on screen is in the index, and the other way round ----------------------------

  /** What a page has that the index doesn't, and which entries are on it. Runs in the page. */
  const LOOK = `window.__look = async (place, extra) => {
    const { titlesIn, isTitleOf, findSetting } = await import('/src/apps/revealSetting.ts')
    const { SETTINGS } = await import('/src/data/settingsIndex.ts')
    const { foldText } = await import('/src/data/settingsSearch.ts')
    const scope = document.querySelector(extra ?? (place.section ? '.agt-set-body' : '.settings .set-body'))
    const here = SETTINGS.filter((s) => s.pane === place.pane && s.sub === place.sub && s.section === place.section)
    const many = new Set(here.filter((s) => s.many).map((s) => (s.heading ? foldText(s.name) : s.group ? foldText(s.group) : '')))
    const missing = []
    for (const t of titlesIn(scope)) {
      if (!t.title || t.kind === 'button') continue
      if (here.some((s) => isTitleOf(t, s))) continue
      // The user's own things: what is made up here, and rows under a heading (or above the first)
      // that stands for them. Settings → Calendar has a heading per account.
      if (/made-up|example\\.com/.test(t.title) || (['row', 'fold'].includes(t.kind) && many.has(t.group))) continue
      if (place.pane === 'calendar' && ['google', 'contacts', 'tasks'].includes(t.group)) continue
      missing.push(t.kind + ': ' + (t.group ? t.group + ' › ' : '') + t.title)
    }
    const found = here.filter((s) => {
      const t = findSetting(scope, s)
      return t && (!s.group || !!s.find || t.group === foldText(s.group) || !SETTINGS.some((o) => o !== s && o.pane === s.pane && o.section === s.section && o.sub === s.sub && o.name === s.name))
    }).map((s) => s.id)
    return { missing, found }
  }`
  const seen = new Set<string>()
  const settled = async (page: P) => {
    let last = ''
    for (let i = 0; i < 40; i++) {
      await sleep(120)
      const is = await page.eval<string>(`(() => { const b = document.querySelector('.settings .set-body, .agt-set-body'); return b ? b.innerHTML.length + '|' + /(loading|checking|reading)…/i.test(b.textContent) : '' })()`)
      if (is && is === last && (is.endsWith('false') || i > 25)) return
      last = is
    }
  }
  const look = async (page: P, who: string, place: { pane: string; sub?: string; section?: string }, extra = '') => {
    await settled(page)
    const r = await page.eval<{ missing: string[]; found: string[] }>(`window.__look(${JSON.stringify(place)})`)
    r.found.forEach((id) => seen.add(id))
    check(`${who}: every setting in ${[place.pane, place.sub ?? place.section].filter(Boolean).join(' › ')}${extra} is in the index`, !r.missing.length, r.missing)
  }
  const SUBS = ['updown', 'ollama', 'customOpenAI', 'seafile', 'onlyoffice', 'mail', 'immich', 'calendars', 'contacts', 'bank']
  /** Opens what folds in the pane on screen: rows' Choose…, details, and the forms behind these buttons. */
  const unfold = (page: P) =>
    page.eval(`(async () => {
      const body = document.querySelector('.settings .set-body')
      body.querySelectorAll('details:not([open])').forEach((d) => (d.open = true))
      for (const b of body.querySelectorAll('.set-fold[aria-expanded="false"], .set-row > button.btn[aria-expanded="false"]')) b.click()
      for (const b of body.querySelectorAll('button.btn')) if (['Add server', 'Add endpoint', 'I have the id and key', 'Connect another bank…', 'Monthly credit from my Claude plan…'].includes(b.textContent.trim())) b.click()
      await new Promise((r) => setTimeout(r, 250))
      body.querySelectorAll('details:not([open])').forEach((d) => (d.open = true))
    })()`)

  async function crawl(page: P, who: string) {
    await page.eval(LOOK)
    const panes = await page.eval<string[]>(`[...document.querySelectorAll('.set-nav button')].map((b) => b.textContent.trim())`)
    const ids = await page.eval<Record<string, string>>(`(async () => { const out = {}; const wait = () => new Promise((r) => setTimeout(r, 60)); for (const b of document.querySelectorAll('.set-profile, .set-nav button')) { const name = b.className.includes('set-profile') ? 'Account' : b.textContent.trim(); b.click(); await wait(); if (!document.querySelector('.set-body')) throw new Error('The pane ' + name + ' broke'); out[b.className.includes('set-profile') ? 'Account' : b.textContent.trim()] = document.querySelector('.set-body').dataset.pane } return out })()`)
    for (const label of ['Account', ...panes]) {
      const pane = ids[label]
      const go = () => page.eval(`(${JSON.stringify(label)} === 'Account' ? document.querySelector('.set-profile') : [...document.querySelectorAll('.set-nav button')].find((b) => b.textContent.trim() === ${JSON.stringify(label)})).click()`)
      await go()
      if (pane === 'agents') {
        const sections = await page.eval<string[]>(`[...document.querySelectorAll('.agt-ov-card strong')].length ? import('/src/data/settingsIndex.ts').then((m) => [...new Set(m.SETTINGS.map((s) => s.section).filter(Boolean))]) : []`)
        for (const section of sections) {
          await page.eval(`import('/src/apps/AgentsSettings.tsx').then((m) => m.showAgentsSection('${section}'))`)
          await page.waitFor(`document.querySelector('.agt-set-body')?.dataset.section === '${section}'`)
          await look(page, who, { pane, section })
          await unfold(page)
          await look(page, who, { pane, section }, ', unfolded,')
        }
        continue
      }
      await look(page, who, { pane })
      await unfold(page)
      await look(page, who, { pane }, ', unfolded,')
      if (pane === 'integrations') {
        for (const sub of SUBS) {
          await go()
          await page.eval(`document.querySelector('.set-up')?.click()`)
          await page.waitFor(`document.querySelectorAll('.set-row-link').length === ${SUBS.length}`)
          const on = await page.eval<boolean>(`(() => { const b = document.querySelectorAll('.set-row-link button')[${SUBS.indexOf(sub)}]; b.click(); return !b.disabled })()`)
          if (!on) continue
          await page.waitFor(`document.querySelector('.set-detail-head')?.dataset.sub === '${sub}'`)
          await look(page, who, { pane, sub })
          await unfold(page)
          await look(page, who, { pane, sub }, ', unfolded,')
        }
      }
      if (pane === 'users') {
        await page.waitFor(`document.querySelectorAll('.set-row-link button').length > 1`)
        await page.eval(`[...document.querySelectorAll('.set-row-link button')].find((b) => b.textContent.includes('made-up-user')).click()`)
        await page.waitFor(`!!document.querySelector('.usr-user-limits')`)
        await page.eval(`document.querySelector('.set-body h4').scrollIntoView()`)
        await look(page, who, { pane }, ', on an account’s page,')
      }
    }
  }

  const admin = await open('/?open=settings', ADMIN, FULL)
  await admin.waitFor(`document.querySelectorAll('.set-nav button').length > 20`, 30_000)
  // Preferences that show what depends on them: the delay before mail counts as read, furigana's size.
  await admin.eval(`(async () => { (await import('/src/data/mail.ts')).setMailPrefs({ markRead: 'after' }); (await import('/src/data/appPrefs.ts')).filesPrefs.patch({ preview: true }); (await import('/src/data/furigana.ts')).setFurigana('always') })()`)
  await crawl(admin, 'admin')
  const plain = await open('/?open=settings', PLAIN, LITTLE)
  await plain.waitFor(`document.querySelectorAll('.set-nav button').length > 20`, 30_000)
  await crawl(plain, 'account')
  await plain.eval(`window.__mock.get['/api/agents/websearch'] = ${JSON.stringify(search('brave'))}`)
  await plain.eval(`import('/src/apps/AgentsSettings.tsx').then((m) => (m.showAgentsSection('overview'), [...document.querySelectorAll('.set-nav button')].find((b) => b.textContent.trim() === 'Agents').click()))`)
  await sleep(300)
  await plain.eval(`import('/src/apps/AgentsSettings.tsx').then((m) => m.showAgentsSection('search'))`)
  await plain.waitFor(`document.querySelector('.agt-set-body')?.dataset.section === 'search'`)
  await look(plain, 'account', { pane: 'agents', section: 'search' }, ' with a key')
  await plain.eval(`(async () => { window.__mock.me.seafile = ${JSON.stringify({ ...FULL.me.seafile, office: null })}; await (await import('/src/os/account.ts')).loadAccount(); [...document.querySelectorAll('.set-nav button')].find((b) => b.textContent.trim() === 'Integrations').click() })()`)
  await sleep(300)
  await plain.eval(`document.querySelector('.set-up')?.click()`)
  await plain.waitFor(`!!document.querySelector('.set-row-link')`)
  await plain.eval(`document.querySelectorAll('.set-row-link button')[4].click()`)
  await plain.waitFor(`document.querySelector('.set-detail-head')?.dataset.sub === 'onlyoffice'`)
  await look(plain, 'account with Seafile', { pane: 'integrations', sub: 'onlyoffice' })
  const cv = await open('/cv?open=settings&section=notifications', null, { get: {} })
  await cv.waitFor(`!!document.querySelector('.set-body[data-pane="notifications"]')`, 30_000)
  await cv.eval(LOOK)
  await unfold(cv)
  await look(cv, 'on the CV page', { pane: 'notifications' })
  await cv.close()
  const visitor = await open('/?open=settings', null, { get: {} })
  await visitor.waitFor(`document.querySelectorAll('.set-nav button').length > 10`, 30_000)
  await crawl(visitor, 'visitor')
  const phone = await open('/?open=settings&section=windows', PLAIN, LITTLE, { width: 390, height: 844, phone: true, agent: 'Mozilla/5.0 (Linux; Android 15) Chrome/140 Mobile MvLOSApp/1.0' })
  await phone.waitFor(`!!document.querySelector('.set-body[data-pane="windows"] .set-section')`, 30_000)
  await phone.eval(LOOK)
  await look(phone, 'phone', { pane: 'windows' })
  await phone.eval(`(() => { document.querySelector('.set-back').click(); [...document.querySelectorAll('.set-nav button')].find((b) => b.textContent.trim() === 'About').click() })()`)
  await phone.waitFor(`document.querySelector('.set-body').dataset.pane === 'about'`)
  await look(phone, 'phone app', { pane: 'about' })
  await phone.eval(`(document.querySelector('.set-back').click(), document.querySelector('.set-profile').click())`)
  await phone.waitFor(`document.querySelector('.set-body').dataset.pane === 'account'`)
  await look(phone, 'phone app', { pane: 'account' })
  await phone.close()
  const app = await open('/agents/settings/overview', PLAIN, LITTLE, { width: 390, height: 844, phone: true, agent: 'Mozilla/5.0 (Linux; Android 15) Chrome/140 Mobile MvLAgentsApp/1.0' })
  await app.waitFor(`!!document.querySelector('.agt-set-body .agt-ov')`, 30_000)
  await app.eval(LOOK)
  await look(app, 'Agents app', { pane: 'agents', section: 'overview' })
  await app.close()

  const all = await admin.eval<{ id: string; many?: true; on?: string; group?: string; heading?: true }[]>(`import('/src/data/settingsIndex.ts').then((m) => m.SETTINGS.map(({ id, many, on, group, heading }) => ({ id, many, on, group, heading })))`)
  const ids = all.map((s) => s.id)
  check(`${ids.length} settings are in the index, each once`, new Set(ids).size === ids.length, ids.filter((x, i) => ids.indexOf(x) !== i))
  // One that stands for the user's own things may have no title of its own: it goes to the list.
  const lost = all.filter((s) => !seen.has(s.id) && !(s.many && !s.heading && !s.group))
  // On the page of something in a list (an account, a server): it says where to land instead.
  check('every entry is somewhere', !lost.length, lost.map((s) => s.id))

  // --- finding and going there ----------------------------------------------------------------------

  const BOX = { os: '.set-find .sfind-box input', agents: '.agt-set-search .sfind-box input' }
  const type = async (page: P, box: string, text: string) => {
    await page.eval(`(() => { const i = document.querySelector('${box}'); i.focus(); i.select() })()`)
    await page.send('Input.insertText', { text })
    await page.waitFor(`document.querySelector('${box}').value === ${JSON.stringify(text)} && (!!document.querySelector('.sfind-item') || /Nothing matches/.test(document.querySelector('.sfind-note')?.textContent ?? ''))`)
    await sleep(60)
  }
  type R = { title: string; path: string; snippet: string; marks: string[]; group: string; on: boolean }
  const results = (page: P) => page.eval<R[]>(`[...document.querySelectorAll('.sfind-item')].map((e) => ({ title: e.querySelector('strong').textContent, path: e.querySelector('.sfind-path')?.textContent ?? '', snippet: e.querySelector('.sfind-snippet')?.textContent ?? '', marks: [...e.querySelectorAll('mark')].map((m) => m.textContent), group: e.parentElement.getAttribute('aria-label'), on: e.getAttribute('aria-selected') === 'true' }))`)
  /** Where a jump landed, once it is there. */
  const landed = async (page: P) => {
    await page.waitFor(`!!document.querySelector('[data-found]')`, 12_000)
    await sleep(900)
    return page.eval<{ title: string; seen: boolean; focus: string; inside: boolean }>(`(() => {
      const e = document.querySelector('[data-found]'), r = e.getBoundingClientRect(), a = document.activeElement
      let box = e.parentElement
      while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement
      const b = (box ?? document.documentElement).getBoundingClientRect()
      const at = document.elementFromPoint(r.left + Math.min(20, r.width / 2), Math.max(r.top + 6, 0))
      return { title: (e.querySelector('strong') ?? e.querySelector('h4') ?? e).textContent.trim(), seen: r.top >= b.top - 1 && r.top < Math.min(b.bottom, innerHeight) && !!at && (e.contains(at) || at.contains(e)), focus: a.getAttribute('aria-label') ?? a.className, inside: e.contains(a) || a.contains(e) }
    })()`)
  }
  const choose = async (page: P, box: string, query: string, title: string, path?: string) => {
    await type(page, box, query)
    const i = await page.eval<number>(`(() => { const all = [...document.querySelectorAll('.sfind-item')]; const i = all.findIndex((e) => e.querySelector('strong').textContent === ${JSON.stringify(title)} && ${path ? `e.querySelector('.sfind-path')?.textContent === ${JSON.stringify(path)}` : 'true'}); all[i]?.scrollIntoView({ block: 'center' }); all[i]?.click(); return i })()`)
    if (i < 0) throw new Error(`“${query}” did not find ${title}: ${JSON.stringify((await results(page)).slice(0, 8))}`)
  }
  const jump = async (page: P, box: string, query: string, title: string, want: string | RegExp, path?: string) => {
    try {
      await choose(page, box, query, title, path)
      const r = await landed(page)
      check(`“${query}” goes to ${title}`, (typeof want === 'string' ? r.title.startsWith(want) : want.test(r.title)) && r.seen && r.inside, r)
      return r
    } catch (e) {
      check(`“${query}” goes to ${title}`, false, (e as Error).message)
      return null
    }
  }

  // The Agents page, wide.
  const agents = await open('/agents/settings/models', PLAIN, LITTLE, { width: 1280, height: 820 })
  await agents.waitFor(`!!document.querySelector('.agt-set-body[data-section="models"] .set-row')`, 30_000)
  await sleep(500)
  await agents.eval(`document.querySelector('.agt-set-body').scrollTop = 300`)
  await key(agents, '/')
  check('/ focuses the box', (await agents.eval(`document.activeElement === document.querySelector('${BOX.agents}')`)) === true)
  await type(agents, BOX.agents, 'tool budget')
  let r = await results(agents)
  check('“tool budget” finds the step limit first, with its place', r[0]?.title === 'Step limit' && r[0].path === 'New threads › Long jobs' && r[0].on, r.slice(0, 4))
  check('the page itself is out of the way while searching', await agents.eval(`!document.querySelector('.agt-set-body').getClientRects().length`))
  await shot(agents, 'agents-page-desktop-dark-results')
  await key(agents, 'Escape')
  await sleep(150)
  check('Esc clears it and goes back to where the page was', await agents.eval(`document.querySelector('${BOX.agents}').value === '' && document.querySelector('.agt-set-body').dataset.section === 'models' && document.querySelector('.agt-set-body').scrollTop === 300`), await agents.eval(`document.querySelector('.agt-set-body').scrollTop`))
  const finds: [string, string][] = [['very long', 'Step limit'], ['steer', 'While it works'], ['lean', 'Keep after compacting'], ['compaction', 'Compact by itself'], ['whisper', 'Written down by'], ['mcp token', 'Header value'], ['gpt key', 'OpenAI API key'], ['weekend', 'Days'], ['steps', 'Step limit'], ['stpe limit', 'Step limit'], ['civitai', 'Civitai API key'], ['Compact density', 'Sidebar style'], ['caveman', 'Your skills']]
  for (const [q, title] of finds) {
    await type(agents, BOX.agents, q)
    r = await results(agents)
    check(`“${q}” finds ${title}`, r.slice(0, 3).some((x) => x.title === title), r.slice(0, 4))
  }
  await type(agents, BOX.agents, 'read at its next step')
  r = await results(agents)
  check('a description that matched is shown with the match marked', r[0]?.title === 'While it works' && r[0].marks.join(' ').includes('next'), r[0])
  await type(agents, BOX.agents, 'qqzzyx')
  check('nothing found says so', (await agents.eval<string>(`document.querySelector('.sfind-note').textContent`)) === 'Nothing matches “qqzzyx”.')
  await type(agents, BOX.agents, 'agents')
  r = await results(agents)
  check('no admin’s setting, and none of the Settings app, in the Agents settings', r.length > 5 && !r.some((x) => /^Users|Python/.test(x.path + x.title)), r.map((x) => `${x.path}: ${x.title}`))
  // Arrows and Enter, and what a screen reader is told.
  await type(agents, BOX.agents, 'model')
  await key(agents, 'ArrowDown')
  await key(agents, 'ArrowDown')
  await key(agents, 'ArrowUp')
  const aria = await agents.eval<{ role: string; active: string; selected: string; expanded: string; list: string }>(`(() => { const i = document.querySelector('${BOX.agents}'); return { role: i.getAttribute('role'), active: i.getAttribute('aria-activedescendant'), selected: document.querySelector('.sfind-item[aria-selected="true"]').id, expanded: i.getAttribute('aria-expanded'), list: document.getElementById(i.getAttribute('aria-controls'))?.getAttribute('role') } })()`)
  r = await results(agents)
  check('the arrows move through the results, and say so', r[1].on && aria.role === 'combobox' && aria.active === aria.selected && aria.expanded === 'true' && aria.list === 'listbox', aria)
  await type(agents, BOX.agents, 'step limit')
  // Held down for a while: only the first press counts, not its repeats on what gets the focus.
  const enter = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' }
  await agents.send('Input.dispatchKeyEvent', { type: 'keyDown', ...enter })
  for (let i = 0; i < 15; i++) (await sleep(40), await agents.send('Input.dispatchKeyEvent', { type: 'keyDown', autoRepeat: true, ...enter }))
  await agents.send('Input.dispatchKeyEvent', { type: 'keyUp', ...enter })
  const step = await landed(agents)
  check('holding Enter doesn’t press the setting it lands on', !(await agents.eval(`!!document.querySelector('.ctx-menu')`)))
  check('Enter opens the section at the setting, in view, with its control focused', step.title === 'Step limit' && step.seen && /steps/.test(step.focus) && (await agents.eval(`location.pathname`)) === '/agents/settings/threads', step)
  await shot(agents, 'agents-page-desktop-dark-jump')
  await sleep(2500)
  check('the mark goes away again', !(await agents.eval(`!!document.querySelector('[data-found]')`)))
  await jump(agents, BOX.agents, 'needs you', 'Needs you', 'Needs you')
  await jump(agents, BOX.agents, 'custom base url', 'Base URL', 'Base URL')
  await jump(agents, BOX.agents, 'backup model', 'Backup model', 'Backup model')
  await jump(agents, BOX.agents, 'install skill github', 'Repository', 'Repository')
  await jump(agents, BOX.agents, 'style profile', 'Style profiles', 'Style profiles')
  await jump(agents, BOX.agents, 'brave kagi key', 'API key', 'Provider', 'Web search')
  await jump(agents, BOX.agents, 'learn names', 'Learn names for dictation', 'MCP servers')
  await jump(agents, BOX.agents, 'claude credit', 'Monthly credit from my Claude plan', /Claude/)
  await agents.close()

  // The OS Settings app, as an admin.
  await admin.eval(`document.querySelector('.set-profile').click()`)
  await admin.eval(`document.activeElement?.blur()`)
  await key(admin, 'f', 2)
  await sleep(100)
  check('Ctrl+F focuses the box in the Settings app', await admin.eval(`document.activeElement === document.querySelector('${BOX.os}')`))
  await type(admin, BOX.os, 'dock')
  r = await results(admin)
  check('a pane that matches by name is first, its settings after it', r[0]?.title === 'Dock' && r[0].group === 'Panes' && r.some((x) => x.group === 'Settings' && x.title === 'Show the dock'), r.slice(0, 5))
  await type(admin, BOX.os, 'dark')
  r = await results(admin)
  check('“dark” finds the theme and the mode', ['Dark theme', 'Mode'].every((t) => r.some((x) => x.title === t && x.path === 'Appearance')), r.slice(0, 6))
  await type(admin, BOX.os, 'font size')
  await shot(admin, 'settings-desktop-dark-results')
  r = await results(admin)
  check('“font size” finds the UI scale and the terminal’s text size', ['UI scale', 'Desktop'].every((t) => r.some((x) => x.title === t)), r.slice(0, 6))
  await jump(admin, BOX.os, 'step limit', 'Step limit', 'Step limit', 'Agents › New threads › Long jobs')
  // The Agents settings' own box, inside the Settings app.
  await type(admin, BOX.agents, 'mail')
  const inner = await admin.eval<{ all: boolean; room: number }>(`(() => { const f = document.querySelector('.agt-set .sfind'); return { all: [...f.querySelectorAll('.sfind-path')].every((e) => !e.textContent.startsWith('Agents')), room: f.scrollWidth - f.clientWidth } })()`)
  check('the Agents settings have their own search inside the Settings app', inner.all && inner.room <= 0, inner)
  await shot(admin, 'settings-agents-desktop-dark-results')
  await jump(admin, BOX.agents, 'runs kept', 'Runs kept per task', 'Runs kept per task', 'Tasks')
  await jump(admin, BOX.os, 'encrypted libraries', 'Encrypted libraries', 'Encrypted libraries', 'Integrations › Seafile')
  await shot(admin, 'settings-desktop-dark-jump')
  await jump(admin, BOX.os, 'updown key', 'Read-only API key', 'Read-only API key', 'Integrations › updown.io')
  await jump(admin, BOX.os, 'onlyoffice', 'OnlyOffice', 'OnlyOffice', 'Integrations')
  await jump(admin, BOX.os, 'unpacking', 'Unpacking', 'Unpacking', 'Notifications › Files')
  await jump(admin, BOX.os, 'edge scrolling', 'Edge scrolling', 'Edge scrolling', 'Games › Empires At War')
  await jump(admin, BOX.os, 'gladiator music', 'Music', 'Music', 'Games › Gladiator')
  await jump(admin, BOX.os, 'transactions keep', 'Keep transactions for', 'Keep transactions for', 'Agents › Bank accounts › Kept on this server')
  await jump(admin, BOX.os, 'python runner', 'Python runner', 'Accounts', 'Users › Accounts')
  await type(admin, BOX.os, 'sign up')
  check('an admin finds the admin’s settings', (await results(admin)).some((x) => x.title === 'Open for new accounts'))
  await admin.close()
  for (const [page, who] of [[plain, 'a plain account'], [visitor, 'a visitor']] as const) {
    let leak = 0
    for (const q of ['sign up', 'limits', 'ban', 'users', 'python runner', 'speech to text', 'admin', 'quota']) {
      await type(page, BOX.os, q)
      leak += (await results(page)).filter((x) => x.path.startsWith('Users') || x.title === 'Users').length
    }
    check(`${who} never sees an admin’s setting`, leak === 0, leak)
  }
  await type(visitor, BOX.os, 'step limit')
  check('a visitor is not shown settings that need an account', !(await results(visitor)).some((x) => x.path.startsWith('Agents')), await results(visitor))
  await jump(visitor, BOX.os, 'wiggle notes', 'Notes and widgets wiggle while you drag them', 'Notes and widgets wiggle')
  await visitor.close()
  await plain.close()

  // Phones, and the light theme.
  const fits = (page: P) => page.eval<{ room: number; box: number; font: string; low: number }>(`(() => { const i = document.querySelector('.agt-set-search input, .set-find input'); const rows = [...document.querySelectorAll('.sfind-item')].map((e) => e.getBoundingClientRect().height); const f = document.querySelector('.sfind'); return { room: Math.max(document.scrollingElement.scrollWidth - innerWidth, f ? f.scrollWidth - f.clientWidth : 0), box: i.getBoundingClientRect().height, font: getComputedStyle(i).fontSize, low: rows.length ? Math.min(...rows) : 99 } })()`)
  for (const width of [390, 320]) {
    const small = await open('/agents/settings', PLAIN, LITTLE, { width, height: 844, phone: true, light: width === 320 })
    await small.waitFor(`!!document.querySelector('${BOX.agents}')`, 30_000)
    await type(small, BOX.agents, 'model')
    const f = await fits(small)
    check(`Agents page at ${width} px: results fit, 44 px to touch, a 16 px field`, f.room <= 0 && f.box >= 44 && f.low >= 44 && f.font === '16px', f)
    await shot(small, `agents-page-${width}-${width === 320 ? 'light' : 'dark'}-results`)
    await jump(small, BOX.agents, 'tokens a day', 'Tokens a day, all together', 'Tokens a day')
    await shot(small, `agents-page-${width}-${width === 320 ? 'light' : 'dark'}-jump`)
    const side = await small.eval<number>(`document.scrollingElement.scrollWidth - innerWidth`)
    check(`Agents page at ${width} px: no sideways scroll on the setting`, side <= 0, side)
    await small.close()
    const os = await open('/?open=settings', PLAIN, LITTLE, { width, height: 844, phone: true, light: width === 390 })
    await os.waitFor(`!!document.querySelector('${BOX.os}')`, 30_000)
    // The window comes back at the pane it was on: its way back leads to the search.
    await os.eval(`(() => { const b = document.querySelector('.set-back'); if (b.getClientRects().length) b.click() })()`)
    await os.waitFor(`!!document.querySelector('${BOX.os}').getClientRects().length`)
    await type(os, BOX.os, 'notifications')
    const g = await fits(os)
    check(`Settings at ${width} px: results fit, 44 px to touch, a 16 px field`, g.room <= 0 && g.box >= 44 && g.low >= 44 && g.font === '16px', g)
    await shot(os, `settings-${width}-${width === 390 ? 'light' : 'dark'}-results`)
    await jump(os, BOX.os, 'ctrl space', 'Ctrl+Space opens', 'Ctrl+Space opens')
    await shot(os, `settings-${width}-${width === 390 ? 'light' : 'dark'}-jump`)
    await os.eval(`document.querySelector('.set-back').click()`)
    check('the way back shows what was found', (await results(os)).some((x) => x.title === 'Ctrl+Space opens'))
    await os.close()
  }
  const calm = await open('/agents/settings', PLAIN, LITTLE, { width: 1280, height: 820, light: true, calm: true })
  await calm.waitFor(`!!document.querySelector('${BOX.agents}')`, 30_000)
  await type(calm, BOX.agents, 'reply')
  await shot(calm, 'agents-page-desktop-light-results')
  await jump(calm, BOX.agents, 'suggest reply', 'Suggest a reply', 'Suggest a reply')
  check('with reduced motion the mark doesn’t move', (await calm.eval(`getComputedStyle(document.querySelector('[data-found]')).animationName`)) === 'none')
  check('no errors in the page', !calm.errors.length, calm.errors)
  await calm.close()
} catch (e) {
  await shotOf(pages[pages.length - 1], 'where-it-broke')
  check('ran to the end', false, [(e as Error).stack, ...pages.flatMap((p) => p.errors)])
} finally {
  for (const b of browsers.values()) await b.close()
  stopVite()
  await sleep(300)
  rmSync(data, { recursive: true, force: true })
}
console.log(failed ? `\n${failed} failed` : '\nAll good')
process.exit(failed ? 1 : 0)
