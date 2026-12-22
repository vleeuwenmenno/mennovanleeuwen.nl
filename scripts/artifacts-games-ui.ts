// Artifacts installed as apps and marked as games, end to end in headless Chromium against its own
// Vite dev server, with a scratch DATA_DIR and a test account (no GitHub):
//
//   pnpm check:artifacts-games-ui          (ARTIFACT_GAMES_PORT=5291 by default)
//
// Covers: Mark as game and Install as app from the artifact's menu; the Games library, All apps'
// Games and Spotlight list it; its window has a dock item with its own picture and name (one, also
// when pinned); a second installed artifact has another; the launcher follows a new name unless the
// user gave it one; unmarking moves it out of the games; a script in an SVG icon never runs; and a
// phone-sized touch screen. ARTIFACT_GAMES_SHOTS=<dir> (outside the repo) keeps screenshots.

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

  async function desktop(width: number, height: number, phone = false) {
    const page = await newPage(browser!, width, height, '')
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
} catch (e) {
  check('ran to the end', false, (e as Error).stack)
} finally {
  await browser?.close()
  stopVite()
  rmSync(data, { recursive: true, force: true })
}
console.log(failed ? `${failed} failed` : 'all passed')
process.exit(failed ? 1 : 0)
