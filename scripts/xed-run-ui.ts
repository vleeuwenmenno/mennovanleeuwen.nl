// Xed's Run for artifacts (src/apps/xedRun.ts), end to end in the repository's muted headless
// Chromium against its own Vite dev server, with a scratch DATA_DIR and a test account (no GitHub):
//
//   pnpm check:xed-run-ui          (XED_RUN_PORT=5281 by default)
//
// Covers: an artifact opened in Xed shows Run; an edit makes it Save & Run; Run saves one version
// and opens the artifact's own window at it (title and bar name the version, the frame serves the
// edit through the render route); Ctrl+S while that window is open reloads it at the new version;
// Run again (F5) focuses the same window rather than opening another; Xed's status bar shows
// "Running v<N>"; an older version (<title>@v1) runs as itself; Full screen hides everything but the
// artifact without starting it again, and the slim bar is back after; a refused save runs nothing; and on
// a phone-sized touch screen, tapping Run opens the window and tapping "Xed" goes back.
// "New artifact…" (project picker and start screen): offered without any artifacts, by keyboard
// (typed "new", Enter, a title, Enter, F5), a twin title, cancelled, refused by the server, with
// unsaved changes in another project, not offered signed out, and by touch on a phone.

import { randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const WT = process.env.WT ?? process.cwd()
const PORT = Number(process.env.XED_RUN_PORT ?? 5281)
if (PORT < 5170 || PORT > 5299) throw new Error('Use a port in 5170–5299')
const data = mkdtempSync(join(tmpdir(), 'mvlos-xed-run-'))
process.env.DATA_DIR = data
const { database, encrypt, sha256 } = await import(`${WT}/server/db.ts`)
const { launch, newPage, sleep } = await import(`${WT}/scripts/perf/cdp.ts`)

let failed = 0
const check = (what: string, ok: boolean, extra?: unknown) => {
  console.log(ok ? 'PASS' : 'FAIL', what, ok || extra === undefined ? '' : JSON.stringify(extra))
  if (!ok) failed++
}

const now = Date.now()
const U = { id: 1, login: 'xed-run', sid: randomBytes(24).toString('hex') }
/** New artifact… has an account of its own: none made yet, and no windows shared with the Run checks (the layout follows the account). */
const N = { id: 2, login: 'xed-maker', sid: randomBytes(24).toString('hex') }
for (const u of [U, N]) {
  database().prepare('INSERT INTO users (id, github_id, login, github_token, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(u.id, u.id, u.login, encrypt('none'), now, now)
  database().prepare('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(sha256(u.sid), u.id, now, now + 86400_000)
}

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

const api = (p: string, init: { method?: string; json?: unknown } = {}, who = U) =>
  fetch(origin + p, { method: init.method ?? 'GET', headers: { Cookie: `mvlos_sid=${who.sid}`, Origin: origin, 'Content-Type': 'application/json', 'X-MvL-Account': String(who.id) }, body: init.json === undefined ? undefined : JSON.stringify(init.json) }).then(async (r) => {
    const body = await r.json()
    if (!r.ok) throw new Error(`${p}: ${r.status} ${JSON.stringify(body)}`)
    return body
  })
/** What the frame serves: the page behind a render address (the same route the window's frame loads). */
const served = (src: string) => fetch(new URL(src, origin)).then((r) => r.text())

let browser: Awaited<ReturnType<typeof launch>> | null = null
try {
  browser = await launch(1400, 900)
  async function desktop(width: number, height: number, phone = false, who: typeof U | null = U) {
    const page = await newPage(browser!, width, height, '')
    if (phone) {
      await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: true })
      await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    }
    await page.send('Network.clearBrowserCookies')
    // Another account than the page before's would make the desktop reload under the checks.
    await page.send('Storage.clearDataForOrigin', { origin, storageTypes: 'local_storage,indexeddb' })
    if (who) for (const [name, value] of [['mvlos_sid', who.sid], ['mvlos_login', who.login], ['mvlos_uid', String(who.id)]]) await page.send('Network.setCookie', { name, value, url: origin })
    await page.send('Page.navigate', { url: `${origin}/` })
    await page.waitFor(`document.readyState === 'complete' && !!document.querySelector('.desktop, .phone, #root > *')`, 90_000)
    const esc = async () => {
      for (const type of ['keyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
      await sleep(250)
    }
    for (let i = 0; i < 40 && (await page.eval(`!!document.querySelector('.boot')`)); i++) await esc()
    await page.waitFor(`import('/src/os/account.ts').then(m => m.getAccount().status ${who ? '===' : '!=='} 'user')`, 30_000)
    return page
  }
  type P = Awaited<ReturnType<typeof desktop>>
  const key = async (page: P, k: string, code: string, vk: number, modifiers = 0) => {
    for (const type of ['keyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', { type, key: k, code, windowsVirtualKeyCode: vk, modifiers })
  }
  /** Types at the end of the active editor's text, as a person would. */
  const typeAtEnd = async (page: P, text: string) => {
    await page.eval(`(() => { const t = document.querySelector('.window[data-app="zed"] textarea.zed-input'); t.focus(); t.setSelectionRange(t.value.length, t.value.length) })()`)
    await page.send('Input.insertText', { text })
  }
  const runWins = (page: P) => page.eval<number>(`document.querySelectorAll('.window[data-app="artifacts"]').length`)
  const runTitle = (page: P) => page.eval<string>(`document.querySelector('.window[data-app="artifacts"] .titlebar-title')?.textContent ?? ''`)
  const frameSrc = (page: P) => page.eval<string>(`document.querySelector('.window[data-app="artifacts"] iframe')?.getAttribute('src') ?? ''`)
  const tapOrClick = (page: P, sel: string, text?: string) => page.clickText(sel, text)
  /** With XED_RUN_SHOTS=<dir> (outside the repo): screenshots to look at. */
  const shot = async (page: P, name: string) => {
    if (!process.env.XED_RUN_SHOTS) return
    const { data: png } = await page.send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(join(process.env.XED_RUN_SHOTS, `${name}.png`), Buffer.from(png, 'base64'))
  }

  // --- New artifact… -------------------------------------------------------------------------------
  const Z = '.window[data-app="zed"]'
  const openXed = async (page: P) => {
    await page.eval(`window.dispatchEvent(new CustomEvent('mvlos:open', { detail: { app: 'zed', props: { t: '0' } } }))`)
    await page.waitFor(`!!document.querySelector('${Z}.is-focused .zed-project')`, 30_000)
  }
  const labels = (page: P) => page.eval<string[]>(`[...document.querySelectorAll('${Z} .zed-palette-item > span:not([class])')].map((e) => e.textContent)`)
  const project = (page: P) => page.eval<string>(`document.querySelector('${Z} .zed-project').textContent`)
  const tabsOf = (page: P) => page.eval<string[]>(`[...document.querySelectorAll('${Z} .zed-tab')].map((e) => e.textContent)`)
  const text = (page: P) => page.eval<string>(`document.querySelector('${Z} textarea.zed-input')?.value ?? ''`)
  const state = async (page: P) => JSON.stringify([await project(page), await tabsOf(page), await text(page)])
  const enter = async (page: P) => {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
  }
  const DLG = `!!document.querySelector('.dlg .dlg-input') && document.querySelector('.dlg .dlg-input') === document.activeElement`
  /** Ctrl+O, "new", Enter: up to the title's field, by keyboard alone. */
  const askNew = async (page: P) => {
    await sleep(200) // the frame in which closing the last picker or dialog gives the editor the focus
    await key(page, 'o', 'KeyO', 79, 2)
    await page.waitFor(`document.activeElement?.matches('${Z} .zed-palette-input')`, 5000)
    await page.send('Input.insertText', { text: 'new' })
    await page.waitFor(`document.querySelector('${Z} .zed-palette-item.is-sel')?.textContent.includes('New artifact…')`, 5000)
    await enter(page)
    await page.waitFor(DLG, 5000)
  }
  const count = async () => (await api('/api/artifacts', {}, N)).artifacts.length
  const setMode = (page: P, mode: string) => page.eval(`import('/src/os/theme.ts').then((m) => m.setMode('${mode}'))`)

  const out = await desktop(1400, 900, false, null)
  await openXed(out)
  await out.clickText(`${Z} .zed-project`)
  await out.waitFor(`!!document.querySelector('${Z} .zed-palette-item')`)
  check('signed out: no "New artifact…" in the picker or on the start screen', !(await labels(out)).includes('New artifact…') && !(await out.eval<boolean>(`document.querySelector('${Z}').textContent.includes('New artifact…')`)))
  await out.close()

  const np = await desktop(1400, 900, false, N)
  await openXed(np)
  await np.waitFor(`document.querySelector('${Z} .zed-welcome')?.textContent.includes('New artifact…')`, 10_000)
  check('the start screen has "New artifact…"', true)
  await shot(np, 'new-welcome-dark')
  await np.clickText(`${Z} .zed-project`)
  await np.waitFor(`document.querySelector('${Z} .zed-palette')?.textContent.includes('New artifact…')`, 10_000)
  check('no artifacts yet: the picker\'s Artifacts group is there with "New artifact…"', (await count()) === 0 && (await np.eval<boolean>(`[...document.querySelectorAll('${Z} .zed-palette-section')].some((e) => e.textContent === 'Artifacts')`)))
  await shot(np, 'new-picker-empty-dark')
  await key(np, 'Escape', 'Escape', 27)
  await np.waitFor(`!document.querySelector('${Z} .zed-palette')`, 5000)

  await askNew(np)
  await np.send('Input.insertText', { text: 'Bouncing ball' })
  await shot(np, 'new-title-dark')
  await enter(np)
  await np.waitFor(`document.querySelector('${Z} textarea.zed-input')?.value.includes('<h1>Hello!</h1>')`, 15_000)
  check('by keyboard: made and opened as the project, index.html in a tab', (await project(np)) === 'Bouncing ball' && (await tabsOf(np)).length === 1 && (await tabsOf(np))[0].includes('index.html') && (await count()) === 1, await state(np))
  await np.waitFor(`document.activeElement?.matches('${Z} textarea.zed-input')`, 5000)
  check('the caret is in the editor', true)
  await shot(np, 'new-opened-dark')
  await key(np, 'F5', 'F5', 116)
  await np.waitFor(`document.querySelector('.window[data-app="artifacts"] .titlebar-title')?.textContent === 'Bouncing ball · v1'`, 20_000)
  await np.waitFor(`!!document.querySelector('.window[data-app="artifacts"] iframe')`, 10_000)
  check('F5 runs it at v1', (await served(await frameSrc(np))).includes('<h1>Hello!</h1>'))
  await shot(np, 'new-run-dark')
  await np.clickText('.window[data-app="artifacts"] .art-run-bar button', 'Xed')
  await np.waitFor(`document.querySelector('${Z}').classList.contains('is-focused')`, 5000)

  // Unsaved changes in it, then cancelled, refused and a twin.
  await typeAtEnd(np, '<!-- unsaved -->')
  const before = await state(np)
  await askNew(np)
  await enter(np)
  await np.waitFor(`/Type a title/.test(document.querySelector('.dlg-problem')?.textContent ?? '')`, 5000)
  check('an empty title is asked again', true)
  await key(np, 'Escape', 'Escape', 27)
  await np.waitFor(`!document.querySelector('.dlg')`, 5000)
  await sleep(300)
  check('cancelled: nothing made, project, tabs and unsaved text as they were', (await state(np)) === before && (await count()) === 1, await state(np))

  await np.eval(`window.__fetch = fetch; window.fetch = (u, i) => (String(u).endsWith('/api/artifacts') && i?.method === 'POST' ? Promise.resolve(new Response(JSON.stringify({ error: 'You have 200 artifacts, the most this account may keep' }), { status: 409, headers: { 'content-type': 'application/json' } })) : window.__fetch(u, i))`)
  await askNew(np)
  await np.send('Input.insertText', { text: 'One too many' })
  await enter(np)
  await np.waitFor(`document.querySelector('.dlg-title')?.textContent === 'Could not create' && document.activeElement?.matches('.dlg .btn-primary') && document.querySelector('.dlg-body').textContent.includes('200 artifacts')`, 5000)
  await shot(np, 'new-refused-dark')
  check('refused by the server: a dialog says why, nothing opened', (await state(np)) === before, await state(np))
  await enter(np)
  await np.waitFor(`!document.querySelector('.dlg')`, 5000)
  await np.eval(`window.fetch = () => Promise.reject(new TypeError('Failed to fetch'))`)
  await askNew(np)
  await np.send('Input.insertText', { text: 'Offline' })
  await enter(np)
  await np.waitFor(`document.querySelector('.dlg-title')?.textContent === 'Could not create' && document.activeElement?.matches('.dlg .btn-primary')`, 15_000)
  check('offline: the same dialog, nothing opened', (await state(np)) === before, await np.eval(`document.querySelector('.dlg-body').textContent`))
  await enter(np)
  await np.eval(`window.fetch = window.__fetch`)
  await np.waitFor(`!document.querySelector('.dlg')`, 5000)

  await askNew(np)
  await np.send('Input.insertText', { text: 'Bouncing ball' })
  await enter(np)
  await np.waitFor(`document.querySelector('${Z} .zed-project').textContent === 'Bouncing ball (2)'`, 15_000)
  await np.waitFor(`document.querySelector('${Z} textarea.zed-input')?.value.includes('<h1>Hello!</h1>')`, 10_000)
  check('a twin title opens its own folder; the first one\'s unsaved tab stays', (await tabsOf(np)).length === 2 && !(await text(np)).includes('unsaved') && (await np.eval<number>(`document.querySelectorAll('${Z} .zed-tab-x.is-dirty').length`)) === 1, await tabsOf(np))
  await typeAtEnd(np, '<p>twin</p>\n')
  await key(np, 's', 'KeyS', 83, 2)
  await np.waitFor(`document.querySelector('${Z} .zed-status-artifact')?.textContent === 'Artifact v2'`, 15_000)
  const both = (await api('/api/artifacts', {}, N)).artifacts as { id: string; currentVersion: number; createdAt: number }[]
  both.sort((a, b) => a.createdAt - b.createdAt)
  check('saving goes to the new one, not its twin', both.length === 2 && both[0].currentVersion === 1 && both[1].currentVersion === 2, both)
  await setMode(np, 'light')
  await np.clickText(`${Z} .zed-project`)
  await np.waitFor(`document.querySelector('${Z} .zed-palette')?.textContent.includes('New artifact…')`, 5000)
  await sleep(400)
  await shot(np, 'new-picker-light')
  await np.clickText(`${Z} .zed-palette-item`, 'New artifact…')
  await np.waitFor(DLG, 5000)
  await shot(np, 'new-title-light')
  await key(np, 'Escape', 'Escape', 27)
  // Artifacts' own New makes it with the same code.
  await np.eval(`window.dispatchEvent(new CustomEvent('mvlos:open', { detail: { app: 'artifacts', props: { t: '1' } } }))`)
  await np.waitFor(`[...document.querySelectorAll('.window[data-app="artifacts"].is-focused button')].some((b) => b.textContent.trim() === 'New')`, 15_000)
  await sleep(300)
  await np.clickText('.window[data-app="artifacts"].is-focused button', 'New')
  await np.waitFor(DLG, 5000)
  await np.send('Input.insertText', { text: 'From the app' })
  await enter(np)
  await np.waitFor(`document.querySelector('.window[data-app="artifacts"].is-focused .art-viewer')?.textContent.includes('From the app')`, 15_000)
  check('New in Artifacts still makes one and opens it', (await count()) === 3)
  check('no page errors (new artifact)', np.errors.length === 0, np.errors)
  await setMode(np, 'auto')
  await np.close()

  const tap = async (page: P, sel: string, has = '') => {
    const at = await page.eval<{ x: number; y: number; h: number; inside: boolean } | null>(`(() => {
      const e = [...document.querySelectorAll(${JSON.stringify(sel)})].find((e) => e.textContent.includes(${JSON.stringify(has)}))
      if (!e) return null
      e.scrollIntoView({ block: 'nearest' })
      const b = e.getBoundingClientRect()
      return { x: b.x + b.width / 2, y: b.y + b.height / 2, h: b.height, inside: b.left >= 0 && b.right <= innerWidth && b.top >= 0 && b.bottom <= innerHeight }
    })()`)
    if (!at) throw new Error(`Nothing to tap: ${sel} ${has}`)
    await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: at.x, y: at.y }] })
    await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    return at
  }
  const nm = await desktop(390, 844, true, N)
  await openXed(nm)
  await sleep(500)
  await shot(nm, 'new-phone-welcome-dark')
  await tap(nm, `${Z} .zed-project`)
  await nm.waitFor(`document.querySelector('${Z} .zed-palette')?.textContent.includes('New artifact…')`, 10_000)
  await sleep(300)
  await shot(nm, 'new-phone-picker-dark')
  const row = await tap(nm, `${Z} .zed-palette-item`, 'New artifact…')
  check('phone: "New artifact…" is on screen and touch-sized', row.inside && row.h >= 36, row)
  await nm.waitFor(DLG, 5000)
  await nm.send('Input.insertText', { text: 'Made by touch' })
  await shot(nm, 'new-phone-title-dark')
  await tap(nm, '.dlg .btn-primary')
  await nm.waitFor(`document.querySelector('${Z} .zed-project').textContent === 'Made by touch' && document.querySelector('${Z} textarea.zed-input')?.value.includes('<h1>Hello!</h1>')`, 15_000)
  check('phone: made and opened by touch', (await count()) === 4)
  await sleep(300)
  await shot(nm, 'new-phone-opened-dark')
  await setMode(nm, 'light')
  await tap(nm, `${Z} .zed-project`)
  await nm.waitFor(`document.querySelector('${Z} .zed-palette')?.textContent.includes('New artifact…')`, 10_000)
  await sleep(400)
  await shot(nm, 'new-phone-picker-light')
  await tap(nm, `${Z} .zed-palette-item`, 'New artifact…')
  await nm.waitFor(DLG, 5000)
  await shot(nm, 'new-phone-title-light')
  await key(nm, 'Escape', 'Escape', 27)
  check('no page errors (new artifact, phone)', nm.errors.length === 0, nm.errors)
  await setMode(nm, 'auto')
  await nm.close()

  const made = await api('/api/artifacts', { method: 'POST', json: { title: 'Run me', files: [{ path: 'index.html', text: '<h1>One</h1>\n' }] } })
  const id: string = made.id

  // --- desktop ------------------------------------------------------------------------------------
  const page = await desktop(1400, 900)
  await page.eval(`window.dispatchEvent(new CustomEvent('mvlos:open', { detail: { app: 'zed', props: { artifact: ${JSON.stringify(id)}, t: '1' } } }))`)
  await page.waitFor(`document.querySelector('.window[data-app="zed"] textarea.zed-input')?.value.includes('<h1>One</h1>')`, 30_000)
  await page.waitFor(`!!document.querySelector('.window[data-app="zed"] .xed-run-artifact')`)
  check('an artifact in Xed shows Run (in place of the msh debugger)', (await page.eval<string>(`document.querySelector('.xed-run-artifact').textContent`)) === 'Run' && !(await page.eval<boolean>(`!!document.querySelector('.window[data-app="zed"] .xed-dbg-btn[aria-label="Pause"]')`)))

  await typeAtEnd(page, '<p>two</p>\n')
  await page.waitFor(`document.querySelector('.xed-run-artifact').textContent === 'Save & Run'`, 5000)
  check('an unsaved edit makes it Save & Run', true)
  await tapOrClick(page, '.xed-run-artifact')
  await page.waitFor(`!!document.querySelector('.window[data-app="artifacts"] iframe')`, 20_000)
  let detail = await api(`/api/artifacts/${id}`)
  check('Run saved the edit as one new version (v2)', detail.currentVersion === 2 && detail.versionList.length === 2, detail.versionList)
  await page.waitFor(`document.querySelector('.window[data-app="artifacts"] .titlebar-title')?.textContent === 'Run me · v2'`, 10_000)
  check('the run window is titled with the artifact and its version', true)
  check('its bar has Xed, v2, Reload and Open in Artifacts', await page.eval<boolean>(`(() => { const b = document.querySelector('.window[data-app="artifacts"] .art-run-bar'); return !!b && b.textContent.includes('Xed') && b.querySelector('.art-run-version').textContent === 'v2' && b.textContent.includes('Reload') && b.textContent.includes('Open in Artifacts') })()`))
  const sandbox = await page.eval<string>(`document.querySelector('.window[data-app="artifacts"] iframe').getAttribute('sandbox')`)
  check('the frame keeps the sandbox (no allow-same-origin)', !!sandbox && !sandbox.includes('allow-same-origin') && (await page.eval<string>(`document.querySelector('.window[data-app="artifacts"] iframe').getAttribute('allow')`)) === '', sandbox)
  let src = await frameSrc(page)
  check('the frame serves the edit through the render route', src.includes('/a/r/') && (await served(src)).includes('<p>two</p>'), src)
  await shot(page, 'desktop-run')
  check('Xed\'s status bar says Running v2', await page.eval<boolean>(`document.querySelector('.window[data-app="zed"] .xed-status-run')?.textContent.includes('Running v2')`))

  // The "Xed" button goes back.
  await tapOrClick(page, '.window[data-app="artifacts"] .art-run-bar button', 'Xed')
  await page.waitFor(`document.querySelector('.window[data-app="zed"]').classList.contains('is-focused')`, 5000)
  check('the run window\'s Xed button brings Xed back', true)

  // Full screen: the slim bar gives way to the one that hides itself, and the frame is the same one.
  const RUN = '.window[data-app="artifacts"]'
  await page.eval(`window.dispatchEvent(new CustomEvent('mvlos:open', { detail: { app: 'artifacts', props: { installed: ${JSON.stringify(id)} } } }))`)
  await page.waitFor(`document.querySelector('${RUN}').classList.contains('is-focused')`, 5000)
  await page.eval(`void (document.querySelector('${RUN} iframe').__same = true)`)
  await sleep(300)
  await tapOrClick(page, `${RUN} .art-run-bar [aria-label="Full screen"]`)
  await page.waitFor(`!!document.querySelector('${RUN} .art-app.is-full') && document.fullscreenElement === document.documentElement`, 5000)
  await sleep(400)
  check('full screen: only the artifact and its hiding bar, in the same frame', await page.eval<boolean>(`(() => { const f = document.querySelector('${RUN} iframe'); const b = f.getBoundingClientRect(); return f.__same && b.y === 0 && b.height === innerHeight && b.width === innerWidth && !document.querySelector('${RUN} .art-run-bar') && document.querySelector('${RUN} .art-auto-bar').textContent.includes('v2 · latest') && document.querySelector('${RUN} .art-auto-bar').textContent.includes('Xed') })()`))
  await shot(page, 'desktop-run-full')
  await tapOrClick(page, `${RUN} .art-auto-bar button`, 'Xed')
  await page.waitFor(`!document.fullscreenElement && document.querySelector('.window[data-app="zed"]').classList.contains('is-focused')`, 5000)
  check('its Xed button leaves full screen for Xed; the slim bar is back and the frame still the same', await page.eval<boolean>(`!!document.querySelector('${RUN} .art-run-bar') && document.querySelector('${RUN} iframe').__same === true`))

  // Ctrl+S in Xed while the window is open: it shows the new version by itself.
  await typeAtEnd(page, '<p>three</p>\n')
  await key(page, 's', 'KeyS', 83, 2)
  await page.waitFor(`document.querySelector('.window[data-app="artifacts"] .titlebar-title')?.textContent === 'Run me · v3'`, 15_000)
  await page.waitFor(`(document.querySelector('.window[data-app="artifacts"] iframe')?.getAttribute('src') ?? '') !== ${JSON.stringify(src)}`, 10_000)
  src = await frameSrc(page)
  await shot(page, 'desktop-saved')
  check('saving in Xed reloads the run window at the new version (v3)', (await served(src)).includes('<p>three</p>'), src)
  check('still one run window', (await runWins(page)) === 1)

  // F5 in Xed: the same window comes forward (no second one), reloaded.
  await page.waitFor(`document.querySelector('.window[data-app="zed"]').classList.contains('is-focused')`, 5000)
  const frameBefore = await page.eval<string>(`(window.__runFrame = document.querySelector('.window[data-app="artifacts"] iframe'), 'ok')`)
  await key(page, 'F5', 'F5', 116)
  await page.waitFor(`document.querySelector('.window[data-app="artifacts"]').classList.contains('is-focused')`, 10_000)
  await page.waitFor(`!!document.querySelector('.window[data-app="artifacts"] iframe') && document.querySelector('.window[data-app="artifacts"] iframe') !== window.__runFrame`, 10_000)
  check('F5 again focuses the same window and reloads its frame', frameBefore === 'ok' && (await runWins(page)) === 1 && (await runTitle(page)) === 'Run me · v3')
  check('nothing to save: F5 made no version', (await api(`/api/artifacts/${id}`)).currentVersion === 3)

  await tapOrClick(page, '.window[data-app="artifacts"] .art-run-bar button', 'Xed')
  await page.waitFor(`document.querySelector('.window[data-app="zed"]').classList.contains('is-focused')`, 5000)

  // An older version, without changes: runs as itself.
  await page.eval(`window.dispatchEvent(new CustomEvent('mvlos:open', { detail: { app: 'zed', props: { artifact: ${JSON.stringify(id)}, version: '1', t: '2' } } }))`)
  await page.waitFor(`document.querySelector('.window[data-app="zed"] .zed-status-artifact')?.textContent === 'v1 · older'`, 20_000)
  await page.waitFor(`document.querySelector('.window[data-app="zed"] .xed-run-artifact')?.textContent === 'Run'`, 10_000)
  await tapOrClick(page, '.window[data-app="zed"] .xed-run-artifact')
  await page.waitFor(`document.querySelector('.window[data-app="artifacts"] .titlebar-title')?.textContent === 'Run me · v1'`, 15_000)
  src = await frameSrc(page)
  check('an older version runs as itself, nothing saved', (await served(src)).includes('<h1>One</h1>') && !(await served(src)).includes('two') && (await api(`/api/artifacts/${id}`)).currentVersion === 3, src)
  check('its bar says it is older', await page.eval<boolean>(`document.querySelector('.window[data-app="artifacts"] .art-run-version').textContent === 'v1 · older'`))

  // A save the server refuses (a file name the API rejects): nothing runs, the status bar says why.
  await page.eval(`window.dispatchEvent(new CustomEvent('mvlos:open', { detail: { app: 'zed', props: { artifact: ${JSON.stringify(id)}, t: '3' } } }))`)
  await page.waitFor(`document.querySelector('.window[data-app="zed"] .zed-status-artifact')?.textContent === 'Artifact v3'`, 20_000)
  const runPid = await page.eval<number>(`Number(document.querySelector('.window[data-app="artifacts"]').dataset.pid)`)
  await page.eval(`fetch.__real = fetch; window.fetch = (u, i) => (String(u).includes('/versions') && i?.method === 'POST' ? Promise.resolve(new Response(JSON.stringify({ error: 'Out of storage' }), { status: 413, headers: { 'content-type': 'application/json' } })) : fetch.__real(u, i))`)
  await page.waitFor(`document.querySelector('.window[data-app="zed"]').classList.contains('is-focused')`, 5000)
  await typeAtEnd(page, '<p>refused</p>\n')
  await page.waitFor(`document.querySelector('.window[data-app="zed"] .xed-run-artifact')?.textContent === 'Save & Run'`, 5000)
  const titleBefore = await runTitle(page)
  await tapOrClick(page, '.window[data-app="zed"] .xed-run-artifact')
  await page.waitFor(`/Not saved/.test(document.querySelector('.window[data-app="zed"] .zed-status-msg')?.textContent ?? '')`, 10_000)
  await sleep(500)
  check('a refused save runs nothing and says why', (await runTitle(page)) === titleBefore && !(await page.eval<boolean>(`document.querySelector('.window[data-app="artifacts"]').classList.contains('is-focused')`)) && (await api(`/api/artifacts/${id}`)).currentVersion === 3, await page.eval(`document.querySelector('.window[data-app="zed"] .zed-status-msg')?.textContent`))
  await page.eval(`window.fetch = fetch.__real`)
  check('same run window throughout', (await page.eval<number>(`Number(document.querySelector('.window[data-app="artifacts"]').dataset.pid)`)) === runPid)
  check('no page errors (desktop)', page.errors.length === 0, page.errors)
  await page.close()

  // --- phone --------------------------------------------------------------------------------------
  const phone = await desktop(390, 844, true)
  await phone.eval(`window.dispatchEvent(new CustomEvent('mvlos:open', { detail: { app: 'zed', props: { artifact: ${JSON.stringify(id)}, t: '9' } } }))`)
  await phone.waitFor(`document.querySelector('.window[data-app="zed"] textarea.zed-input')?.value.includes('<p>three</p>')`, 30_000)
  await typeAtEnd(phone, '<p>phone</p>\n')
  await phone.waitFor(`document.querySelector('.window[data-app="zed"] .xed-run-artifact')?.textContent === 'Save & Run'`, 5000)
  const fit = await phone.eval<{ w: number; h: number; inside: boolean }>(`(() => { const b = document.querySelector('.window[data-app="zed"] .xed-run-artifact').getBoundingClientRect(); return { w: b.width, h: b.height, inside: b.right <= innerWidth && b.left >= 0 } })()`)
  await shot(phone, 'phone-xed')
  check('phone: Run is on screen and touch-sized', fit.inside && fit.h >= 32 && fit.w >= 32, fit)
  await phone.clickText('.window[data-app="zed"] .xed-run-artifact')
  await phone.waitFor(`document.querySelector('.window[data-app="artifacts"]')?.classList.contains('is-focused') && document.querySelector('.window[data-app="artifacts"] .art-run-version')?.textContent === 'v4'`, 20_000)
  src = await frameSrc(phone)
  await shot(phone, 'phone-run')
  check('phone: tapping Run saves and shows the run window at v4', (await served(src)).includes('<p>phone</p>'), src)
  const back = await phone.eval<{ h: number; inside: boolean }>(`(() => { const b = [...document.querySelectorAll('.window[data-app="artifacts"] .art-run-bar button')].find(x => x.textContent.includes('Xed')).getBoundingClientRect(); return { h: b.height, inside: b.right <= innerWidth && b.left >= 0 && b.top >= 0 } })()`)
  check('phone: the Xed button is on screen and touch-sized', back.inside && back.h >= 36, back)
  await phone.clickText('.window[data-app="artifacts"] .art-run-bar [aria-label="Full screen"]')
  await phone.waitFor(`!!document.querySelector('.window[data-app="artifacts"] .art-app.is-full')`, 5000)
  await phone.eval(`(() => { const s = document.querySelector('.art-auto-bar select'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, '1'); s.dispatchEvent(new Event('change', { bubbles: true })) })()`)
  await phone.waitFor(`!!document.querySelector('.art-auto-bar .art-latest')`, 5000)
  await sleep(500)
  const narrow = await phone.eval<{ need: number; has: number; low: number }>(`(() => { const b = document.querySelector('.art-auto-bar'); return { need: b.scrollWidth, has: b.clientWidth, low: Math.min(...[...b.querySelectorAll('button')].map((e) => e.offsetWidth).filter(Boolean)) } })()`)
  await shot(phone, 'phone-run-full-older')
  check('phone: full screen at an older version, everything in its bar fits', narrow.need <= narrow.has && narrow.low >= 44, narrow)
  await phone.clickText('.art-auto-bar .art-latest')
  await phone.waitFor(`document.querySelector('.art-auto-bar .art-version')?.textContent.includes('v4 · latest')`, 10_000)
  await phone.clickText('.art-auto-bar [aria-label="Leave full screen"]')
  await phone.waitFor(`document.querySelector('.window[data-app="artifacts"] .art-run-version')?.textContent === 'v4'`, 5000)
  await phone.clickText('.window[data-app="artifacts"] .art-run-bar button', 'Xed')
  await phone.waitFor(`document.querySelector('.window[data-app="zed"]').classList.contains('is-focused')`, 5000)
  check('phone: tapping Xed goes back to the editor', true)
  check('no page errors (phone)', phone.errors.length === 0, phone.errors)
  await phone.close()
} catch (e) {
  failed++
  console.log('FAIL', (e as Error).message)
} finally {
  await browser?.close()
  stopVite()
  rmSync(data, { recursive: true, force: true })
}
if (failed) {
  console.log(`\n${failed} failed`)
  process.exit(1)
}
console.log('\nxed run: all passed')
process.exit(0)
