// Artifacts installed as apps and marked as games, end to end in headless Chromium against its own
// Vite dev server, with a scratch DATA_DIR and a test account (no GitHub):
//
//   pnpm check:artifacts-games-ui          (ARTIFACT_GAMES_PORT=5291 by default)
//
// Covers: Mark as game and Install as app from the artifact's menu; the Games library, All apps'
// Games and Spotlight list it; its window has a dock item with its own picture and name (one, also
// when pinned); a second installed artifact has another; the launcher follows a new name unless the
// user gave it one; unmarking moves it out of the games; a script in an SVG icon never runs; and a
// phone-sized touch screen. Then the installed window's own bar: it shows, hides, comes back by
// mouse, tap and keyboard, stays while its version list or the keyboard is in it, an older version
// and back, a new version in both states, and full screen (browser's own and filling the page,
// without the Fullscreen API) with the artifact running on and the window as it was. ARTIFACT_GAMES_SHOTS=<dir> (outside the repo) keeps screenshots.

import { randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const WT = process.env.WT ?? process.cwd()
const PORT = Number(process.env.ARTIFACT_GAMES_PORT ?? 5291)
if (PORT < 5170 || PORT > 5299) throw new Error('Use a port in 5170–5299')
const data = mkdtempSync(join(tmpdir(), 'mvlos-artifact-games-'))
process.env.DATA_DIR = data
const { database, encrypt, sha256 } = await import(`${WT}/server/db.ts`)
const { launch, newPage, sleep } = await import(`${WT}/scripts/perf/cdp.ts`)

let failed = 0
const check = (what: string, ok: boolean, extra?: unknown) => {
  console.log(ok ? 'PASS' : 'FAIL', what, ok || extra === undefined ? '' : JSON.stringify(extra))
  if (!ok) failed++
}

const now = Date.now()
const U = { id: 1, login: 'games', sid: randomBytes(24).toString('hex') }
database().prepare('INSERT INTO users (id, github_id, login, github_token, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(U.id, U.id, U.login, encrypt('none'), now, now)
database().prepare('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(sha256(U.sid), U.id, now, now + 86400_000)

const vite = spawn(`${WT}/node_modules/.bin/vite`, ['--port', String(PORT), '--strictPort'], {
  cwd: WT,
  env: { ...process.env, DATA_DIR: data, GITHUB_CLIENT_ID: 'x', GITHUB_CLIENT_SECRET: 'x', ADMIN_USERS: 'nobody', MC_WATCH: 'off' },
  stdio: ['ignore', 'pipe', 'pipe'],
  // Its own process group, so stopping it stops the server behind the .bin shim too.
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
for (let i = 0; i < 150 && !log.includes('ready'); i++) await sleep(200)
if (!log.includes('ready')) {
  stopVite()
  throw new Error(`vite did not start:\n${log}`)
}

const api = (p: string, init: { method?: string; json?: unknown } = {}) =>
  fetch(origin + p, { method: init.method ?? 'GET', headers: { Cookie: `mvlos_sid=${U.sid}`, Origin: origin, 'Content-Type': 'application/json', 'X-MvL-Account': String(U.id) }, body: init.json === undefined ? undefined : JSON.stringify(init.json) }).then(async (r) => {
    const body = await r.json()
    if (!r.ok) throw new Error(`${p}: ${r.status} ${JSON.stringify(body)}`)
    return body
  })

/** A picture whose script would mark the document, were it ever run. */
const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><rect width="48" height="48" rx="10" fill="#e0af68"/><circle cx="24" cy="24" r="12" fill="#1a1b26"/><script>document.documentElement.setAttribute('data-ran', '1'); window.parent.__ran = 1</script></svg>`

let browser: Awaited<ReturnType<typeof launch>> | null = null
try {
  browser = await launch(1400, 900)
  const page1 = (title: string) => ({ path: 'index.html', text: `<!doctype html><body style="font:24px sans-serif"><h1>${title}</h1>` })
  const a: string = (await api('/api/artifacts', { method: 'POST', json: { title: 'Orbit Dodger', icon: 'icon.svg', files: [page1('Orbit Dodger'), { path: 'icon.svg', text: SVG }] } })).id
  const b: string = (await api('/api/artifacts', { method: 'POST', json: { title: 'Tip Splitter', icon: '🧮', files: [page1('Tip Splitter')] } })).id

  async function desktop(width: number, height: number, phone = false, inject = '') {
    const page = await newPage(browser!, width, height, inject)
    if (phone) {
      await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: true })
      await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    }
    for (const [name, value] of [['mvlos_sid', U.sid], ['mvlos_login', U.login], ['mvlos_uid', String(U.id)]]) await page.send('Network.setCookie', { name, value, url: origin })
    await page.send('Page.navigate', { url: `${origin}/` })
    await page.waitFor(`document.readyState === 'complete' && !!document.querySelector('.desktop, .phone, #root > *')`, 90_000)
    for (let i = 0; i < 40 && (await page.eval(`!!document.querySelector('.boot')`)); i++) await key(page, 'Escape', 27)
    await page.waitFor(`import('/src/os/account.ts').then(m => m.getAccount().status === 'user')`, 30_000)
    return page
  }
  type P = Awaited<ReturnType<typeof newPage>>
  async function key(page: P, k: string, vk: number) {
    for (const type of ['keyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', { type, key: k, code: k, windowsVirtualKeyCode: vk })
    await sleep(250)
  }
  const shots = process.env.ARTIFACT_GAMES_SHOTS
  if (shots) mkdirSync(shots, { recursive: true })
  const shot = async (page: P, name: string) => {
    if (!shots) return
    await sleep(400)
    const { data: png } = await page.send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(join(shots, `${name}.png`), Buffer.from(png, 'base64'))
  }
  const openApp = (page: P, app: string, props: Record<string, string> = {}) =>
    page.eval(`window.dispatchEvent(new CustomEvent('mvlos:open', { detail: { app: ${JSON.stringify(app)}, props: ${JSON.stringify({ ...props, t: String(Date.now()) })} } }))`)
  const closeAll = async (page: P) => {
    for (let i = 0; i < 10 && (await page.eval<boolean>(`!!document.querySelector('.window:not(.chrome-note) .win-close, .window:not(.chrome-note) [aria-label^="Close"]')`)); i++) {
      await page.eval(`document.querySelector('.window:not(.chrome-note) .win-close, .window:not(.chrome-note) [aria-label^="Close"]').click()`)
      await sleep(200)
    }
  }
  const dock = (page: P) => page.eval<{ label: string; img: string; on: boolean }[]>(`[...document.querySelectorAll('.dock .dock-item')].map(e => ({ label: e.getAttribute('aria-label'), img: e.querySelector('img')?.getAttribute('src') ?? '', on: !!e.querySelector('.dock-dot.is-on') }))`)
  const gameNames = (page: P) => page.eval<string[]>(`[...document.querySelectorAll('.game-tile-meta strong')].map(e => e.textContent)`)
  const menu = async (page: P, item: string) => {
    await page.eval(`document.querySelector('.window[data-app="artifacts"] .art-bar button[aria-label="Menu"]').click()`)
    await page.waitFor(`!!document.querySelector('.ctx-menu')`)
    await page.clickText('.ctx-menu .ctx-item', item).catch(async (e) => {
      throw new Error(`${e.message}: ${await page.eval<string>(`document.querySelector('.ctx-menu')?.textContent`)}`)
    })
  }
  const installViaMenu = async (page: P, id: string, title: string) => {
    await openApp(page, 'artifacts', { artifact: id })
    await page.waitFor(`document.querySelector('.window[data-app="artifacts"] .art-title')?.textContent === ${JSON.stringify(title)} && !!document.querySelector('.window[data-app="artifacts"] iframe')`, 20_000)
    await menu(page, 'Install as app…')
    await page.waitFor(`/All apps and Spotlight/.test(document.body.textContent)`, 10_000)
    await key(page, 'Escape', 27)
  }
  const launchers = (page: P) => page.eval<{ id: string; label: string; props: Record<string, string> }[]>(`import('/src/data/launchers.ts').then(m => m.getLaunchers().map(l => ({ id: l.id, label: l.label, props: l.props })))`)
  const refocus = (page: P) => page.eval(`window.dispatchEvent(new Event('focus'))`)

  // --- desktop ------------------------------------------------------------------------------------
  const page = await desktop(1400, 900)
  await openApp(page, 'artifacts', { artifact: a })
  await page.waitFor(`!!document.querySelector('.window[data-app="artifacts"] iframe')`, 30_000)
  await page.eval(`document.querySelector('.window[data-app="artifacts"] .art-bar button[aria-label="Menu"]').click()`)
  await page.waitFor(`!!document.querySelector('.ctx-menu')`)
  const items = await page.eval<string>(`document.querySelector('.ctx-menu').textContent`)
  check('the menu offers Change icon and Mark as game next to Rename', items.includes('Rename…') && items.includes('Change icon…') && items.includes('Mark as game'), items)
  await shot(page, 'artifact-menu')
  await page.clickText('.ctx-menu .ctx-item', 'Mark as game')
  for (let i = 0; i < 50 && (await api(`/api/artifacts/${a}`)).kind !== 'game'; i++) await sleep(100)
  const marked = await api(`/api/artifacts/${a}`)
  check('Mark as game stores the kind, with no new version', marked.kind === 'game' && marked.versions === 1, marked)
  check('marking installs nothing', (await launchers(page)).every((l) => l.props?.installed !== a))

  await installViaMenu(page, a, 'Orbit Dodger')
  await installViaMenu(page, b, 'Tip Splitter')
  await page.eval(`document.querySelector('.window[data-app="artifacts"] .art-bar button[aria-label="Back"]').click()`)
  await page.waitFor(`document.querySelectorAll('.art-card').length === 2`, 10_000)
  await page.waitFor(`document.querySelector('.art-icon img')?.naturalWidth > 0`, 10_000)
  check('the gallery shows the pictures and a Game badge', await page.eval<boolean>(`(() => { const cards = [...document.querySelectorAll('.art-card')]; const g = cards.find(c => c.textContent.includes('Orbit Dodger')); return g.querySelector('.art-icon img')?.naturalWidth > 0 && g.querySelector('.art-badge')?.textContent === 'Game' && cards.some(c => c.querySelector('.art-icon').textContent === '🧮' && !c.querySelector('.art-badge')) })()`))
  await closeAll(page)

  await openApp(page, 'games')
  await page.waitFor(`[...document.querySelectorAll('.game-tile-meta strong')].some(e => e.textContent === 'Orbit Dodger')`, 20_000)
  check('the game is in the Games library, the other artifact is not', !(await gameNames(page)).includes('Tip Splitter'))
  await page.waitFor(`document.querySelector('.game-art-own img')?.naturalWidth > 0`, 10_000)
  await page.eval(`document.querySelector('.game-art-own').scrollIntoView({ block: 'center' })`)
  await shot(page, 'games-library')

  // All apps › Games, and Spotlight's Games group.
  await page.eval(`document.querySelector('.dock [aria-label="All apps"]').click()`)
  await page.waitFor(`!!document.querySelector('.om-panel')`)
  await page.clickText('.om-row', 'Games')
  await page.waitFor(`[...document.querySelectorAll('.om-row .om-label')].some(e => e.textContent === 'Orbit Dodger')`, 5000)
  check('All apps › Games lists it with the built-in games', await page.eval<boolean>(`[...document.querySelectorAll('.om-row .om-label')].some(e => e.textContent === 'Tetris') && ![...document.querySelectorAll('.om-row .om-label')].some(e => e.textContent === 'Tip Splitter')`))
  await key(page, 'Escape', 27)
  await page.eval(`document.querySelector('[aria-label="Search"]').click()`)
  await page.waitFor(`!!document.querySelector('.spotlight') && document.activeElement?.closest('.spotlight') !== null`)
  await page.send('Input.insertText', { text: 'Orbit' })
  await sleep(500)
  const spot = await page.eval<string>(`document.querySelector('.spotlight')?.textContent ?? ''`)
  check('Spotlight finds it as a game', spot.includes('Orbit Dodger') && spot.includes('Game · installed artifact'), spot.slice(0, 200))
  await key(page, 'Escape', 27)
  await key(page, 'Escape', 27)
  await closeAll(page)

  // Open it from the library: a dock item of its own.
  await openApp(page, 'games')
  await page.waitFor(`!!document.querySelector('[aria-label="Play Orbit Dodger"]')`, 10_000)
  await page.eval(`document.querySelector('[aria-label="Play Orbit Dodger"]').click()`)
  await page.waitFor(`!!document.querySelector('.window[data-app="artifacts"] iframe')`, 20_000)
  await page.waitFor(`!!document.querySelector('.dock [aria-label="Orbit Dodger"] img')?.naturalWidth`, 10_000)
  let d = await dock(page)
  const own = d.find((x) => x.label === 'Orbit Dodger')
  check('it has its own dock item with its name and picture, not grouped under Artifacts', !!own?.on && own.img.startsWith(`/api/artifacts/${a}/icon?v=`) && !d.some((x) => x.label === 'Artifacts'), d)
  check('its window is titled with its name', await page.eval<boolean>(`document.querySelector('.window[data-app="artifacts"] .titlebar-title')?.textContent === 'Orbit Dodger'`))
  await shot(page, 'dock-open')

  await openApp(page, 'artifacts', { installed: b })
  await page.waitFor(`!!document.querySelector('.dock [aria-label="Tip Splitter"]')`, 10_000)
  await openApp(page, 'artifacts')
  await page.waitFor(`!!document.querySelector('.dock [aria-label="Artifacts"]')`, 10_000)
  d = await dock(page)
  check('a second installed artifact and the Artifacts app are separate items', ['Orbit Dodger', 'Tip Splitter', 'Artifacts'].every((n) => d.filter((x) => x.label === n && x.on).length === 1), d)

  const orbit = (await launchers(page)).find((l) => l.props?.installed === a)!
  await page.eval(`import('/src/os/dockItems.ts').then(m => m.pinToDock('launcher:${orbit.id}'))`)
  await sleep(400)
  d = await dock(page)
  check('pinned and open, it is one dock item', d.filter((x) => x.label === 'Orbit Dodger' && x.on).length === 1 && d.filter((x) => x.label === 'Orbit Dodger').length === 1, d)

  // A picture's script runs neither in an <img> nor when the address is opened by itself.
  check('the SVG script did not run in the page', (await page.eval<number>(`window.__ran ?? 0`)) === 0)
  const direct = await newPage(browser, 400, 400, '')
  await direct.send('Network.setCookie', { name: 'mvlos_sid', value: U.sid, url: origin })
  await direct.send('Page.navigate', { url: origin + own!.img })
  await direct.waitFor(`document.documentElement?.tagName.toLowerCase() === 'svg' && document.readyState === 'complete'`, 10_000)
  await sleep(300)
  check('nor when the icon address is opened by itself', (await direct.eval<boolean>(`!document.documentElement.hasAttribute('data-ran')`)) === true)
  await direct.close()

  // The launcher follows a new name, but not one the user gave it.
  await api(`/api/artifacts/${a}`, { method: 'PATCH', json: { title: 'Orbit Racer' } })
  await refocus(page)
  await page.waitFor(`!!document.querySelector('.dock [aria-label="Orbit Racer"]')`, 15_000)
  await page.waitFor(`[...document.querySelectorAll('.window[data-app="artifacts"] .titlebar-title')].some(e => e.textContent === 'Orbit Racer')`, 5000)
  check('a new name shows in the dock and the window title', !(await dock(page)).some((x) => x.label === 'Orbit Dodger'))
  const tip = (await launchers(page)).find((l) => l.props?.installed === b)!
  await page.eval(`import('/src/data/launchers.ts').then(m => m.updateLauncher(${JSON.stringify(tip.id)}, { label: 'My tips' }))`)
  await api(`/api/artifacts/${b}`, { method: 'PATCH', json: { title: 'Bill Splitter', icon: '💶' } })
  await refocus(page)
  await page.waitFor(`import('/src/data/launchers.ts').then(m => m.getLaunchers().some(l => l.glyph === '💶'))`, 15_000)
  check('a name the user gave stays, the icon still follows', (await launchers(page)).find((l) => l.id === tip.id)?.label === 'My tips')

  // Unmarking moves it out of the games.
  await api(`/api/artifacts/${a}`, { method: 'PATCH', json: { kind: 'normal' } })
  await refocus(page)
  await page.waitFor(`import('/src/data/launchers.ts').then(m => m.getLaunchers().every(l => l.props?.kind !== 'game'))`, 15_000)
  await openApp(page, 'games')
  await sleep(500)
  check('unmarked, it leaves the Games library', !(await gameNames(page)).includes('Orbit Racer'))
  await page.eval(`document.querySelector('.dock [aria-label="All apps"]').click()`)
  await page.waitFor(`!!document.querySelector('.om-panel')`)
  await page.clickText('.om-row', 'Launchers')
  await sleep(300)
  check('and is among All apps’ Launchers again', await page.eval<boolean>(`[...document.querySelectorAll('.om-row .om-label')].some(e => e.textContent === 'Orbit Racer')`))
  await key(page, 'Escape', 27)
  await api(`/api/artifacts/${a}`, { method: 'PATCH', json: { kind: 'game' } })
  await refocus(page)
  await page.waitFor(`[...document.querySelectorAll('.game-tile-meta strong')].some(e => e.textContent === 'Orbit Racer')`, 15_000)
  check('marked again, it is back', true)
  check('no page errors (desktop)', page.errors.length === 0, page.errors)
  // Unpinned again (a phone's few pinned places would hide it behind More), and let the synced
  // launchers and dock reach the server before the phone signs in.
  await page.eval(`import('/src/os/dockItems.ts').then(m => m.unpinFromDock('launcher:${orbit.id}'))`)
  await sleep(3000)
  await closeAll(page)
  await sleep(1500)
  await page.close()

  // --- phone --------------------------------------------------------------------------------------
  const phone = await desktop(390, 844, true)
  await closeAll(phone)
  await openApp(phone, 'games')
  await phone.waitFor(`!!document.querySelector('[aria-label="Play Orbit Racer"]')`, 30_000)
  await phone.eval(`document.querySelector('[aria-label="Play Orbit Racer"]').scrollIntoView({ block: 'center' })`)
  await phone.waitFor(`document.querySelector('.game-art-own img')?.naturalWidth > 0`, 10_000)
  await shot(phone, 'phone-games')
  await phone.eval(`document.querySelector('[aria-label="Play Orbit Racer"]').click()`)
  await phone.waitFor(`[...document.querySelectorAll('.window[data-app="artifacts"] .titlebar-title')].some(e => e.textContent === 'Orbit Racer') && !!document.querySelector('.window[data-app="artifacts"] iframe')`, 20_000)
  check('on a phone, tapping it opens its window under its name', true)
  await phone.eval(`document.querySelector('.dock-handle')?.click()`)
  await sleep(600)
  await phone.waitFor(`!!document.querySelector('.dock [aria-label="Orbit Racer"] img')?.naturalWidth`, 10_000)
  await shot(phone, 'phone-open')
  check('and it has its own item in the phone’s dock', (await dock(phone)).some((x) => x.label === 'Orbit Racer' && x.on))
  check('no page errors (phone)', phone.errors.length === 0, phone.errors)
  await phone.close()

  // --- the installed window's bar and full screen ---------------------------------------------------
  // The artifact counts for itself: a new `boot` means its page was loaded again.
  const probe = (name: string) => ({
    path: 'index.html',
    text: `<!doctype html><meta name="viewport" content="width=device-width"><body style="margin:0;height:100vh;background:linear-gradient(#e8f0ff,#406080);font:16px sans-serif"><p style="margin:0;padding:8px;color:#123">SCORE 0420 · ${name} · LIVES 3</p><script>
const boot = Math.random(); let n = 0, clicks = 0, keys = '';
addEventListener('pointerdown', () => clicks++); addEventListener('keydown', (e) => (keys += e.key));
setInterval(() => parent.postMessage({ probe: { name: '${name}', boot, n: ++n, clicks, keys, w: innerWidth, h: innerHeight } }, '*'), 50)</script>`,
  })
  const LISTEN = `addEventListener('message', (e) => { if (e.data?.probe) window.__probe = e.data.probe });`
  const c: string = (await api('/api/artifacts', { method: 'POST', json: { title: 'Star Hop', icon: '⭐', files: [probe('one')] } })).id
  const addVersion = (name: string) => api(`/api/artifacts/${c}/versions`, { method: 'POST', json: { files: [probe(name)] } })
  await addVersion('two')

  type Probe = { name: string; boot: number; n: number; clicks: number; keys: string; w: number; h: number }
  const W = `.window[data-app="artifacts"]`
  const got = async (p: P, name?: string): Promise<Probe> => {
    await p.eval(`void (window.__probe = undefined)`)
    await p.waitFor(name ? `window.__probe?.name === '${name}'` : `!!window.__probe`, 20_000)
    return p.eval(`window.__probe`)
  }
  const shown = (p: P) => p.eval<boolean>(`!!document.querySelector('${W} .art-auto.is-shown')`)
  const barGone = (p: P, ms = 6000) => p.waitFor(`!!document.querySelector('${W} .art-auto:not(.is-shown)')`, ms)
  const isFull = (p: P) => p.eval<boolean>(`!!document.querySelector('${W} .art-app.is-full')`)
  const versionText = (p: P) => p.eval<string>(`document.querySelector('${W} .art-auto-bar .art-version > span')?.textContent.trim() ?? ''`)
  type Box = { x: number; y: number; w: number; h: number }
  const box = (p: P, sel: string) => p.eval<Box>(`(() => { const b = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height } })()`)
  const move = (p: P, x: number, y: number) => p.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
  const tapAt = async (p: P, x: number, y: number) => {
    await p.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
    await p.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  }
  const mid = (b: Box) => [b.x + b.w / 2, b.y + b.h / 2] as const
  const button = (label: string) => `${W} .art-auto-bar [aria-label="${label}"]`
  const pickVersion = (p: P, v: number) =>
    p.eval(`(() => { const s = document.querySelector('${W} .art-auto-bar select'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, '${v}'); s.dispatchEvent(new Event('change', { bubbles: true })) })()`)
  const geometry = (p: P) => p.eval<string>(`(() => { const w = document.querySelector('${W}'); const b = w.getBoundingClientRect(); return [b.x, b.y, b.width, b.height, w.classList.contains('is-max'), w.classList.contains('is-snapped')].join() })()`)
  const covers = (p: P) => p.eval<boolean>(`(() => { const b = document.querySelector('${W} iframe').getBoundingClientRect(); const hidden = (s) => { const e = document.querySelector(s); return !e || getComputedStyle(e).visibility === 'hidden' || getComputedStyle(e).display === 'none' }; return b.x === 0 && b.y === 0 && Math.round(b.width) === innerWidth && Math.round(b.height) === innerHeight && hidden('.topbar') && hidden('.dock') && document.elementFromPoint(innerWidth / 2, innerHeight - 5).tagName === 'IFRAME' })()`)
  const setMode = (p: P, mode: string) => p.eval(`import('/src/os/theme.ts').then((m) => m.setMode('${mode}'))`)

  const desk = await desktop(1400, 900, false, LISTEN)
  await closeAll(desk)
  await openApp(desk, 'artifacts', { installed: c, title: 'Star Hop' })
  await desk.waitFor(`!!document.querySelector('${W} iframe')`, 20_000)
  // The desktop's own notices for a new account would lie over the bar.
  const noNotices = (p: P) => p.eval(`void import('/src/os/notify.ts').then(() => document.querySelectorAll('.notice-close').forEach((b) => b.click()))`)
  const t0 = Date.now()
  let p0 = await got(desk, 'two')
  const at = await box(desk, `${W} iframe`)
  check('bar: shows when the window opens, over the artifact, with title, version and buttons', (await shown(desk)) && (await versionText(desk)) === 'v2 · latest' && (await desk.eval<boolean>(`['Reload', 'Full screen', 'Open in Artifacts'].every((l) => !!document.querySelector('${W} .art-auto-bar [aria-label="' + l + '"]')) && document.querySelector('${W} .art-auto-bar .art-title').textContent === 'Star Hop'`)))
  const barBox = await box(desk, `${W} .art-auto-bar`)
  check('bar: 36 px high on the artifact’s top edge', barBox.h === 36 && Math.abs(barBox.y - at.y) < 1 && barBox.w === at.w, { barBox, at })
  await shot(desk, 'bar-desktop-dark-shown')
  await barGone(desk)
  await noNotices(desk)
  const took = Date.now() - t0
  check('bar: gone about 3 s later', took > 1500 && took < 5000, took)
  await sleep(300)
  await shot(desk, 'bar-desktop-dark-hidden')
  const grip = await box(desk, `${W} .art-auto-grip`)
  check('handle: centred, at least 44×16', grip.w >= 44 && grip.h >= 16 && Math.abs(grip.x + grip.w / 2 - (at.x + at.w / 2)) < 1, grip)
  await desk.click(at.x + 60, at.y + 10)
  await sleep(200)
  let p1 = await got(desk)
  check('a click on the artifact’s own top edge, beside the handle, is the artifact’s', p1.clicks === 1 && !(await shown(desk)), p1)
  check('showing and hiding never resizes it', p1.boot === p0.boot && p1.w === p0.w && p1.h === p0.h, [p0, p1])
  await move(desk, ...mid(grip))
  await desk.waitFor(`!!document.querySelector('${W} .art-auto.is-shown')`, 1000)
  await sleep(2500)
  check('mouse: the handle brings it back, and it stays under the pointer', await shown(desk))
  await move(desk, at.x + 200, at.y + 300)
  await sleep(800)
  const still = await shown(desk)
  await barGone(desk, 3000)
  check('mouse: hides about 1.5 s after leaving', still)

  // By keyboard: its buttons stay in the tab order.
  await desk.eval(`document.querySelector('${W} iframe').focus()`)
  await desk.eval(`document.querySelector('${W} .art-auto-grip').focus()`)
  await key(desk, 'Tab', 9)
  await desk.waitFor(`document.querySelector('${W} .art-auto-bar').contains(document.activeElement)`, 2000)
  await sleep(4000)
  check('keyboard: tabbing into it shows it, and it stays while the focus is there', (await shown(desk)) && (await desk.eval<boolean>(`document.activeElement.tagName === 'SELECT'`)))
  await desk.eval(`document.activeElement.blur()`)
  await barGone(desk, 3500)

  // Its version list, opened with the mouse.
  await move(desk, ...mid(grip))
  await desk.waitFor(`!!document.querySelector('${W} .art-auto.is-shown')`, 1000)
  await sleep(300)
  await desk.click(...mid(await box(desk, `${W} .art-auto-bar .art-version`)))
  await move(desk, at.x + 200, at.y + 300)
  await sleep(4000)
  check('version list: the bar stays while it is open', (await shown(desk)) && (await desk.eval<boolean>(`document.activeElement.tagName === 'SELECT'`)), await desk.eval(`[document.activeElement.tagName, CSS.supports('selector(select:open)')]`))
  await key(desk, 'Escape', 27)
  await desk.eval(`document.activeElement.blur()`)
  await pickVersion(desk, 1)
  p0 = await got(desk, 'one')
  await sleep(300)
  const marks = () => desk.eval<boolean>(`!!document.querySelector('${W} .art-version.is-older') && !!document.querySelector('${W} .art-auto-grip.is-marked') && !!document.querySelector('${W} .art-latest')`)
  check('an older version runs, and the bar and handle say it is not the latest', (await versionText(desk)) === 'v1 · older' && (await marks()))
  await move(desk, ...mid(await box(desk, `${W} .art-auto-bar`)))
  await sleep(300)
  await shot(desk, 'bar-desktop-dark-older')

  // A new version meanwhile: the picked one keeps running, the way back goes to the newest.
  await addVersion('three')
  await desk.eval(`import('/src/data/artifactsClient.ts').then((m) => m.listArtifacts()).then((l) => import('/src/data/artifactfs.ts').then((m) => m.noteArtifactList(l.artifacts)))`)
  await desk.waitFor(`document.querySelectorAll('${W} .art-auto-bar option').length === 3`, 10_000)
  await sleep(500)
  p1 = await got(desk)
  check('a new version while on an older one: it keeps running, and stays marked', p1.boot === p0.boot && (await versionText(desk)) === 'v1 · older' && (await marks()), p1)
  await desk.click(...mid(await box(desk, `${W} .art-latest`)))
  p0 = await got(desk, 'three')
  check('one click goes back to the latest', (await versionText(desk)) === 'v3 · latest' && !(await marks()))
  await desk.waitFor(`document.activeElement.tagName === 'IFRAME'`, 3000)
  await addVersion('four')
  await desk.eval(`import('/src/data/artifactsClient.ts').then((m) => m.listArtifacts()).then((l) => import('/src/data/artifactfs.ts').then((m) => m.noteArtifactList(l.artifacts)))`)
  p0 = await got(desk, 'four')
  check('following the latest, a new version shows by itself', (await versionText(desk)) === 'v4 · latest')

  // An older pick is for this window only.
  await pickVersion(desk, 2)
  await got(desk, 'two')
  await closeAll(desk)
  await openApp(desk, 'artifacts', { installed: c, title: 'Star Hop' })
  p0 = await got(desk, 'four')
  check('opened again, it shows the latest', (await versionText(desk)) === 'v4 · latest')

  // Full screen, the browser's own.
  await sleep(500)
  const before = await geometry(desk)
  const goFull = async () => {
    await move(desk, 700, 600)
    const g = await box(desk, `${W} .art-auto-grip`)
    if (!(await shown(desk))) await move(desk, ...mid(g))
    await desk.waitFor(`!!document.querySelector('${W} .art-auto.is-shown')`, 2000)
    await sleep(300)
    await desk.click(...mid(await box(desk, button('Full screen'))))
    await desk.waitFor(`!!document.querySelector('${W} .art-app.is-full')`, 3000)
    await sleep(400)
  }
  await goFull()
  check('full screen: the browser’s own is on, for the page', await desk.eval<boolean>(`document.fullscreenElement === document.documentElement`))
  check('full screen: only the artifact, from edge to edge', await covers(desk))
  await desk.waitFor(`document.activeElement.tagName === 'IFRAME'`, 2000)
  p1 = await got(desk)
  check('full screen: the artifact runs on, larger', p1.boot === p0.boot && p1.w === 1400 && p1.h === 900, p1)
  await shot(desk, 'full-desktop-dark-shown')
  await move(desk, 700, 500)
  await barGone(desk)
  await noNotices(desk)
  await sleep(300)
  await shot(desk, 'full-desktop-dark-hidden')
  await move(desk, 300, 0)
  await desk.waitFor(`!!document.querySelector('${W} .art-auto.is-shown')`, 1000)
  check('full screen: the top edge brings the bar back', true)
  await move(desk, 700, 500)

  // What shows over it: a notification, a dialog, Spotlight. Escape closes those first.
  const onTop = (sel: string) => desk.eval<boolean>(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return false; const b = e.getBoundingClientRect(); return e.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)) })()`)
  await desk.eval(`import('/src/os/notify.ts').then((m) => m.notify({ title: 'Hello there', sticky: true }))`)
  await desk.eval(`void import('/src/os/Dialogs.tsx').then((m) => m.tell({ title: 'A question', body: 'Over the artifact.' }))`)
  await desk.waitFor(`!!document.querySelector('.dlg') && !!document.querySelector('.notice')`, 3000)
  await sleep(300)
  check('full screen: a dialog and a notification show over it', (await onTop('.dlg')) && (await onTop('.notice')))
  await shot(desk, 'full-desktop-dark-dialog')
  await key(desk, 'Escape', 27)
  await desk.waitFor(`!document.querySelector('.dlg')`, 2000)
  check('Escape closes the dialog, not the full screen', await isFull(desk))
  await desk.eval(`document.querySelector('.notice-close')?.click()`)
  await desk.eval(`import('/src/os/overlays.ts').then((m) => m.setOverlay('spotlight'))`)
  await desk.waitFor(`!!document.querySelector('.spotlight')`, 3000)
  await sleep(300)
  check('Spotlight shows over it too', (await onTop('.spotlight')) && (await isFull(desk)))
  await key(desk, 'Escape', 27)
  await desk.waitFor(`!document.querySelector('.spotlight')`, 2000)
  check('and Escape closes only that', await isFull(desk))

  // Out again: by the button, by Escape, and by the browser.
  await move(desk, 700, 0)
  await desk.waitFor(`!!document.querySelector('${W} .art-auto.is-shown')`, 2000)
  await sleep(300)
  await desk.click(...mid(await box(desk, button('Leave full screen'))))
  await desk.waitFor(`!document.fullscreenElement && !document.querySelector('${W} .art-app.is-full')`, 3000)
  await sleep(500)
  p1 = await got(desk)
  check('the bar’s button leaves; the window is as it was and the artifact ran on', (await geometry(desk)) === before && p1.boot === p0.boot && p1.w === p0.w && p1.h === p0.h, [before, await geometry(desk), p0, p1])
  check('the top bar and dock are back', await desk.eval<boolean>(`getComputedStyle(document.querySelector('.topbar')).visibility === 'visible' && getComputedStyle(document.querySelector('.dock')).visibility === 'visible'`))
  await goFull()
  await desk.eval(`document.activeElement.blur()`)
  await key(desk, 'Escape', 27)
  await desk.waitFor(`!document.fullscreenElement && !document.querySelector('${W} .art-app.is-full')`, 3000)
  check('Escape on the desktop’s side leaves', true)
  await goFull()
  await desk.eval(`document.exitFullscreen()`)
  await desk.waitFor(`!document.querySelector('${W} .art-app.is-full')`, 3000)
  check('leaving the browser’s full screen brings the window back', (await geometry(desk)) === before)

  // Maximized, another window, another workspace, and closed.
  await desk.eval(`document.querySelector('${W} .ctl-max').click()`)
  await sleep(500)
  const max = await geometry(desk)
  await goFull()
  check('a maximized window fills the screen too', await covers(desk))
  await desk.eval(`document.exitFullscreen()`)
  await desk.waitFor(`!document.querySelector('${W} .art-app.is-full')`, 3000)
  await sleep(400)
  check('and is maximized again after', (await geometry(desk)) === max && max !== before, [max, await geometry(desk)])
  await desk.eval(`document.querySelector('${W} .ctl-max').click()`)
  await sleep(400)
  check('and still knows its size', (await geometry(desk)) === before)
  await goFull()
  await openApp(desk, 'games')
  await desk.waitFor(`!document.fullscreenElement && !document.querySelector('${W} .art-app.is-full') && document.querySelector('.window[data-app="games"]').classList.contains('is-focused')`, 5000)
  check('a window that opens ends it, and is in front', true)
  await desk.eval(`document.querySelector('.window[data-app="games"] .ctl-close').click()`)
  await sleep(300)
  await desk.eval(`window.dispatchEvent(new Event('focus'))`)
  await goFull()
  await desk.eval(`document.activeElement.blur()`)
  await desk.send('Input.dispatchKeyEvent', { type: 'keyDown', key: '2', code: 'Digit2', windowsVirtualKeyCode: 50, modifiers: 1 })
  await desk.send('Input.dispatchKeyEvent', { type: 'keyUp', key: '2', code: 'Digit2', windowsVirtualKeyCode: 50, modifiers: 1 })
  await desk.waitFor(`!document.fullscreenElement && document.querySelector('${W}').classList.contains('is-away') && !document.querySelector('.art-app.is-full')`, 5000)
  await desk.send('Input.dispatchKeyEvent', { type: 'keyDown', key: '1', code: 'Digit1', windowsVirtualKeyCode: 49, modifiers: 1 })
  await desk.send('Input.dispatchKeyEvent', { type: 'keyUp', key: '1', code: 'Digit1', windowsVirtualKeyCode: 49, modifiers: 1 })
  await desk.waitFor(`!document.querySelector('${W}').classList.contains('is-away')`, 5000)
  p1 = await got(desk)
  check('switching workspace ends it, and the artifact ran on throughout', p1.boot === p0.boot, [p0, p1])
  await goFull()
  await desk.eval(`document.querySelector('${W} .ctl-close').click()`)
  await desk.waitFor(`!document.fullscreenElement && !document.querySelector('${W}') && getComputedStyle(document.querySelector('.topbar')).visibility === 'visible'`, 5000)
  check('closing the window ends it', true)

  await setMode(desk, 'light')
  await move(desk, 700, 600)
  await openApp(desk, 'artifacts', { installed: c, title: 'Star Hop' })
  await got(desk, 'four')
  await shot(desk, 'bar-desktop-light-shown')
  await barGone(desk)
  await noNotices(desk)
  await sleep(300)
  await shot(desk, 'bar-desktop-light-hidden')
  await desk.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  check('reduced motion: no slide', await desk.eval<boolean>(`getComputedStyle(document.querySelector('${W} .art-auto-bar')).transitionDuration === '0s'`))
  await setMode(desk, 'auto')
  check('no page errors (installed bar)', desk.errors.length === 0, desk.errors)
  await closeAll(desk)
  await sleep(1500)
  await desk.close()

  // A phone without the Fullscreen API, like Safari on an iPhone.
  const mob = await desktop(390, 844, true, `${LISTEN} delete Element.prototype.requestFullscreen; delete Element.prototype.webkitRequestFullscreen;`)
  await closeAll(mob)
  await openApp(mob, 'artifacts', { installed: c, title: 'Star Hop' })
  await mob.waitFor(`!!document.querySelector('${W} iframe')`, 20_000)
  p0 = await got(mob, 'four')
  const mobBar = await mob.eval<{ h: number; fits: boolean; touch: boolean }>(`(() => { const b = document.querySelector('${W} .art-auto-bar'); const r = b.getBoundingClientRect(); const bs = [...b.querySelectorAll('button, .art-version')].map((e) => e.getBoundingClientRect()); return { h: r.height, fits: b.scrollWidth <= b.clientWidth && bs.every((x) => x.right <= r.right && x.left >= r.left), touch: bs.every((x) => x.width >= 44 && x.height >= 44) } })()`)
  check('phone: the bar is 44 px, fits and has touch-sized buttons', mobBar.h === 44 && mobBar.fits && mobBar.touch, mobBar)
  await shot(mob, 'bar-phone-dark-shown')
  await barGone(mob)
  await noNotices(mob)
  await sleep(300)
  await shot(mob, 'bar-phone-dark-hidden')
  const mobBefore = await geometry(mob)
  const mobGrip = await box(mob, `${W} .art-auto-grip`)
  check('phone: the handle is 24 px high', mobGrip.h === 24 && mobGrip.w >= 44, mobGrip)
  await tapAt(mob, ...mid(mobGrip))
  await mob.waitFor(`!!document.querySelector('${W} .art-auto.is-shown')`, 2000)
  await sleep(300)
  await pickVersion(mob, 1)
  await got(mob, 'one')
  await tapAt(mob, 30, (await box(mob, `${W} .art-auto-bar`)).y + 22)
  await sleep(300)
  await shot(mob, 'bar-phone-dark-older')
  check('phone: still fits with the way back to the latest', await mob.eval<boolean>(`(() => { const b = document.querySelector('${W} .art-auto-bar'); return b.scrollWidth <= b.clientWidth && !!b.querySelector('.art-latest') })()`))
  await tapAt(mob, ...mid(await box(mob, `${W} .art-latest`)))
  p0 = await got(mob, 'four')
  if (!(await shown(mob))) await tapAt(mob, ...mid(mobGrip))
  await sleep(300)
  await tapAt(mob, ...mid(await box(mob, button('Full screen'))))
  await mob.waitFor(`!!document.querySelector('${W} .art-app.is-full')`, 3000)
  await sleep(400)
  p1 = await got(mob)
  check('phone without the Fullscreen API: the artifact fills the page and runs on', (await mob.eval<boolean>(`!document.fullscreenElement`)) && (await covers(mob)) && p1.boot === p0.boot && p1.h === 844, p1)
  await shot(mob, 'full-phone-dark-shown')
  await barGone(mob)
  await noNotices(mob)
  await sleep(300)
  await shot(mob, 'full-phone-dark-hidden')
  await tapAt(mob, 195, 6)
  await mob.waitFor(`!!document.querySelector('${W} .art-auto.is-shown')`, 2000)
  await sleep(300)
  await tapAt(mob, ...mid(await box(mob, button('Leave full screen'))))
  await mob.waitFor(`!document.querySelector('${W} .art-app.is-full')`, 3000)
  await sleep(400)
  p1 = await got(mob)
  check('phone: the bar’s button brings the window back as it was', (await geometry(mob)) === mobBefore && p1.boot === p0.boot, [mobBefore, await geometry(mob)])
  await tapAt(mob, ...mid(mobGrip))
  await sleep(400)
  if (!(await shown(mob))) await tapAt(mob, ...mid(mobGrip))
  await tapAt(mob, ...mid(await box(mob, button('Full screen'))))
  await mob.waitFor(`!!document.querySelector('${W} .art-app.is-full')`, 3000)
  await mob.eval(`import('/src/os/backButton.ts').then((m) => void m.goBack())`)
  await mob.waitFor(`!document.querySelector('${W} .art-app.is-full')`, 3000)
  check('phone: Back leaves full screen before the window', await mob.eval<boolean>(`!document.querySelector('${W}').classList.contains('is-min')`))
  await setMode(mob, 'light')
  await sleep(300)
  if (!(await shown(mob))) await tapAt(mob, ...mid(mobGrip))
  await sleep(300)
  await shot(mob, 'bar-phone-light-shown')
  await setMode(mob, 'auto')
  check('no page errors (installed bar, phone)', mob.errors.length === 0, mob.errors)
  await mob.close()
} catch (e) {
  check('ran to the end', false, (e as Error).stack)
} finally {
  await browser?.close()
  stopVite()
  rmSync(data, { recursive: true, force: true })
}
console.log(failed ? `${failed} failed` : 'all passed')
process.exit(failed ? 1 : 0)
