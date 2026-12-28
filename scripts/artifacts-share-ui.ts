// Checks public artifact links in a browser (README "Artifacts", Sharing): the share dialog in the
// built site (`pnpm build` first), on a desktop and a phone, and the public page's version bar with
// mouse, keyboard and touch. What the server answers is in scripts/artifacts-shares.ts.
//
//   pnpm check:artifacts-share-ui     (ARTIFACTS_SHARE_PORT=5287 by default, and the port after it)
//
// ARTIFACTS_SHARE_SHOTS=<folder outside the repo> saves screenshots.

import { randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const WT = resolve(import.meta.dirname, '..')
const PORT = Number(process.env.ARTIFACTS_SHARE_PORT ?? 5287)
if (PORT < 5170 || PORT > 5298) throw new Error('Use a port in 5170–5298')
if (!existsSync(join(WT, 'dist/index.html'))) throw new Error('Run pnpm build first')
const SHOTS = process.env.ARTIFACTS_SHARE_SHOTS
const data = mkdtempSync(join(tmpdir(), 'mvlos-art-share-'))
Object.assign(process.env, { DATA_DIR: data, SESSION_SECRET: 'artifacts-share-check', ADMIN_GITHUB_IDS: '1', ARTIFACTS_ORIGIN: '' })
const { database, encrypt, sha256 } = await import('../server/db.ts')
const { addVersion, createArtifact } = await import('../server/artifactStore.ts')
const { createShare, handleArtifactShare, listShares } = await import('../server/artifactShares.ts')
const { handleArtifactRender } = await import('../server/artifactRender.ts')
const { launch, newPage, sleep } = await import('./perf/cdp.ts')

let failed = 0
const check = (what: string, ok: boolean, extra?: unknown) => {
  console.log(ok ? 'PASS' : 'FAIL', what, ok || extra === undefined ? '' : JSON.stringify(extra)?.slice(0, 600))
  if (!ok) failed++
}

const now = Date.now()
const db = database()
const sid = randomBytes(24).toString('hex')
db.prepare("INSERT INTO users (id, github_id, login, github_token, created_at, updated_at) VALUES (1, 1, 'share-1', ?, ?, ?)").run(encrypt('none'), now, now)
db.prepare('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, 1, ?, ?)').run(sha256(sid), now, now + 86400_000)

// The artifact tells the server below what reaches it: its size, clicks and keys.
const html = (n: number) => `<!doctype html><meta name="viewport" content="width=device-width"><body style="margin:0;height:100vh;background:linear-gradient(#e8d8b0,#7ab);font:20px sans-serif"><p style="padding:60px 20px">Version ${n}</p><script>
const say = (what) => { new Image().src = 'hit/' + ${n} + '/' + what + '/' + Math.random() }
say('size-' + innerWidth + 'x' + innerHeight)
addEventListener('resize', () => say('resized'))
addEventListener('click', (e) => say('click-' + e.clientX + '-' + e.clientY))
addEventListener('keydown', (e) => say('key-' + e.key))
</script>`
const TITLE = 'Marble Run with a rather long name that goes on'
const { id } = await createArtifact(1, { title: TITLE, files: [{ path: 'index.html', text: html(1) }], author: 'user' })
for (const n of [2, 3]) await addVersion(1, id, { files: [{ path: 'index.html', text: html(n) }], author: 'agent' })
const shared = createShare(1, true, id, { kind: 'choose', expiresIn: null })
const fixed = createShare(1, true, id, { version: 1, expiresIn: null })

const hits: string[] = []
const pub = createServer((req, res) => {
  const path = new URL(req.url!, 'http://x').pathname
  const hit = /\/hit\/(.*)\/[^/]*$/.exec(path)
  if (hit) hits.push(hit[1])
  void (async () => {
    if (!(await handleArtifactRender(req, res, path)) && !(await handleArtifactShare(req, res, path))) res.writeHead(404).end()
  })()
})
await new Promise<void>((done) => pub.listen(PORT + 1, '127.0.0.1', done))
const pubOrigin = `http://127.0.0.1:${PORT + 1}`

const origin = `http://127.0.0.1:${PORT}`
const server = spawn(process.execPath, ['server/index.ts'], { cwd: WT, env: { ...process.env, PORT: String(PORT), GITHUB_CLIENT_ID: 'x', GITHUB_CLIENT_SECRET: 'x', MC_WATCH: 'off' }, stdio: ['ignore', 'pipe', 'pipe'] })
let log = ''
server.stdout.on('data', (d) => (log += d))
server.stderr.on('data', (d) => (log += d))
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(sig, () => (server.kill(), process.exit(1)))
process.on('exit', () => server.kill())
for (let i = 0; i < 100 && !log.includes('MvL OS on') && server.exitCode === null; i++) await sleep(100)
if (!log.includes('MvL OS on')) throw new Error(`The server did not start:\n${log}`)

let browser: Awaited<ReturnType<typeof launch>> | null = null
try {
  browser = await launch(1280, 800)
  let page = await newPage(browser, 1280, 800, '')
  const shot = async (name: string) => {
    if (!SHOTS) return
    mkdirSync(SHOTS, { recursive: true })
    writeFileSync(join(SHOTS, `${name}.png`), Buffer.from((await page.send('Page.captureScreenshot', {})).data, 'base64'))
  }
  const device = async (phone: boolean) => {
    await page.send('Emulation.setDeviceMetricsOverride', phone ? { width: 390, height: 844, deviceScaleFactor: 2, mobile: true } : { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false })
    await page.send('Emulation.setTouchEmulationEnabled', { enabled: phone, maxTouchPoints: phone ? 5 : 1 })
  }
  const media = (scheme: string, motion: string) => page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }, { name: 'prefers-reduced-motion', value: motion }] })
  const go = async (url: string) => {
    await page.send('Page.navigate', { url: 'about:blank' })
    await page.send('Page.navigate', { url })
  }
  const move = (x: number, y: number) => page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
  const press = async (key: string, code: number, text?: string) => {
    await page.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key, code: key, windowsVirtualKeyCode: code, text })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: code })
  }
  const tap = async (x: number, y: number) => {
    await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
    await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  }

  // --- the public page's bar -------------------------------------------------------------------
  const away = () => page.eval<boolean>(`document.getElementById('top').classList.contains('away')`)
  const slid = (hidden: boolean, ms: number) => page.waitFor(`document.getElementById('top')?.classList.contains('away') === ${hidden}`, ms).then(() => true, () => false)
  const open = async (query = '') => {
    hits.length = 0
    await go(pubOrigin + shared.url + query)
    await page.waitFor(`document.readyState === 'complete' && !!document.getElementById('v')`)
    // The browser's mouse starts in the corner, which is the bar.
    await move(150, 300)
    return Date.now()
  }
  const rect = (sel: string) => page.eval<number[]>(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round) })()`)
  const box = `[document.querySelector('.note').getBoundingClientRect().right <= document.getElementById('v').getBoundingClientRect().left, document.querySelector('.note').scrollWidth <= document.querySelector('.note').clientWidth, document.documentElement.scrollWidth <= innerWidth]`

  let t = await open()
  check('desktop: the bar is there on load, 36 px over the whole artifact', !(await away()) && (await rect('.row')).join() === '0,0,1280,36' && (await rect('iframe')).join() === '0,0,1280,800', [await rect('.row'), await rect('iframe')])
  check('…with the notice and the versions', (await page.eval<string>(`document.querySelector('.note').textContent`)).startsWith('User-made content') && (await page.eval<string>(`document.getElementById('v').selectedOptions[0].text`)) === 'Latest (v3)')
  await sleep(300)
  await shot('public-desktop-bar')
  await sleep(Math.max(0, 2500 - (Date.now() - t)))
  check('still there at 2.5 s', !(await away()))
  check('gone soon after 3 s, by itself', (await slid(true, 2500)) && Date.now() - t < 4500, Date.now() - t)
  await sleep(300)
  check('nothing of it left on the page', (await rect('.row'))[1] <= -36 && (await rect('#handle')).join() === '592,0,96,16', [await rect('.row'), await rect('#handle')])
  await shot('public-desktop-handle')
  await page.click(300, 10)
  await page.click(500, 20)
  await sleep(300)
  check('clicks where the bar was reach the artifact, which never changed size', hits.includes('3/click-300-10') && hits.includes('3/click-500-20') && hits.includes('3/size-1280x800') && !hits.includes('3/resized'), hits)
  await move(640, 6)
  check('hovering the handle shows it', await slid(false, 1000))
  await sleep(2500)
  check('it stays under the mouse', !(await away()))
  await move(640, 400)
  t = Date.now()
  await sleep(1000)
  check('…a second after the mouse left too', !(await away()))
  check('…and goes 1.5 s after', (await slid(true, 1500)) && Date.now() - t >= 1400, Date.now() - t)
  await page.eval(`document.getElementById('v').focus()`)
  await sleep(4000)
  check('it stays while the dropdown has the focus', !(await away()))
  await page.click(640, 400)
  check('a click in the artifact lets it go', await slid(true, 3000))
  hits.length = 0
  await press('a', 65, 'a')
  await sleep(200)
  check('the keyboard is the artifact’s', hits.includes('3/key-a'), hits)

  // Keyboard only.
  await open()
  await slid(true, 5000)
  await press('Tab', 9)
  check('Tab: the handle, and the bar with it', (await page.eval(`document.activeElement.id`)) === 'handle' && (await slid(false, 1000)))
  await sleep(2500)
  check('it stays while the handle has the focus', !(await away()))
  await press('Tab', 9)
  check('Tab: the versions', (await page.eval(`document.activeElement.id`)) === 'v')
  await page.eval(`(() => { const v = document.getElementById('v'); v.value = '2'; v.dispatchEvent(new Event('change', { bubbles: true })) })()`)
  await page.waitFor(`location.search === '?v=2' && !!document.getElementById('v')`)
  check('a choice is in the address and on the page', (await page.eval(`document.getElementById('v').value`)) === '2' && !(await away()))
  await sleep(300)
  check('…and its frame shows it', hits.some((h) => h.startsWith('2/size')), hits)
  await page.eval(`history.back()`)
  await page.waitFor(`location.search === '' && !!document.getElementById('v')`)
  await sleep(300)
  check('Back: the latest again, in the dropdown too', (await page.eval(`document.getElementById('v').value`)) === '')

  // A version that is gone; reduced motion; light.
  await media('light', 'reduce')
  t = await open('?v=77')
  check('a missing version: the latest, and a line', (await page.eval<string>(`document.querySelector('.line').textContent`)).includes('isn’t available') && (await page.eval(`document.getElementById('v').value`)) === '')
  check('reduced motion: no slide', (await page.eval(`getComputedStyle(document.getElementById('bar')).transitionDuration`)) === '0s')
  await shot('public-desktop-missing')
  await sleep(Math.max(0, 4500 - (Date.now() - t)))
  check('the line stays longer', !(await away()))
  await media('dark', 'no-preference')

  // A tab opened behind another: the bar waits for its reader.
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `if (location.hash === '#behind') { let h = true; Object.defineProperty(document, 'visibilityState', { get: () => (h ? 'hidden' : 'visible') }); window.__front = () => { h = false; document.dispatchEvent(new Event('visibilitychange')) } }` })
  await open('#behind')
  await sleep(4000)
  check('in a background tab it waits', !(await away()))
  await page.eval('window.__front()')
  await sleep(2500)
  check('…and shows 3 s once in view', !(await away()) && (await slid(true, 2000)))

  // Touch.
  await device(true)
  t = await open()
  check('phone: 44 px, one line, the notice whole, no sideways scroll', (await rect('.row')).join() === '0,0,390,44' && (await rect('iframe')).join() === '0,0,390,844' && (await page.eval<boolean[]>(box)).every(Boolean) && (await rect('.note'))[2] > 80, [await rect('.row'), await rect('.note'), await rect('#v')])
  await sleep(300)
  await shot('public-phone-bar')
  check('phone: gone after 3 s', await slid(true, 5000))
  await sleep(300)
  check('phone: a handle of 24 px', (await rect('#handle'))[3] === 24)
  await shot('public-phone-handle')
  await tap(100, 20)
  await sleep(500)
  check('a tap beside the handle is the artifact’s', (await away()) && hits.some((h) => h.startsWith('3/click-')), hits)
  hits.length = 0
  await tap(195, 12)
  check('a tap on the handle shows the bar, and not the artifact', (await slid(false, 1000)) && !hits.some((h) => h.includes('click')), hits)
  await sleep(1500)
  check('…long enough to use it', !(await away()))
  check('…and it goes by itself', await slid(true, 3500))
  await tap(195, 12)
  check('again the second time', (await slid(false, 1000)) && (await slid(true, 5000)))
  await page.send('Emulation.setDeviceMetricsOverride', { width: 320, height: 568, deviceScaleFactor: 2, mobile: true })
  await open()
  check('320 px wide: still whole', (await page.eval<boolean[]>(box)).every(Boolean) && (await rect('#v'))[0] + (await rect('#v'))[2] <= 320, [await rect('.note'), await rect('#v')])

  // The other kinds: the bar that never goes.
  await device(false)
  await go(pubOrigin + fixed.url)
  await page.waitFor(`document.readyState === 'complete' && !!document.querySelector('header')`)
  await sleep(4000)
  check('a fixed link: its notice stays, above the artifact', (await rect('header'))[1] === 0 && (await rect('iframe'))[1] === (await rect('header'))[3] && !(await page.eval(`!!document.querySelector('script, select')`)))
  check('no page errors on the public pages', page.errors.length === 0, page.errors)

  // --- the share dialog ------------------------------------------------------------------------
  database().prepare('DELETE FROM artifact_shares').run()
  for (const [name, value, httpOnly] of [['mvlos_sid', sid, true], ['mvlos_uid', '1', false], ['mvlos_login', 'share-1', false]] as const) await page.send('Network.setCookie', { name, value, httpOnly, url: origin })
  const kinds = `[...document.querySelectorAll('.art-share > .art-share-kinds label')]`
  const openDialog = async () => {
    await go(`${origin}/?open=artifacts&artifact=${id}`)
    // Behind the boot screen until that has gone.
    await page.waitFor(`!!document.querySelector('.art-viewer .art-bar [aria-label=Menu]') && !document.querySelector('.boot')`, 30_000)
    await sleep(800)
    await page.eval(`document.querySelector('.art-viewer .art-bar [aria-label=Menu]').click()`)
    await page.waitFor(`!!document.querySelector('.ctx-menu')`)
    await page.eval(`[...document.querySelectorAll('.ctx-menu .ctx-item')].find((b) => b.textContent.startsWith('Share…')).click()`)
    await page.waitFor(`!!document.querySelector('.art-share .btn-primary:not(:disabled)')`)
    await sleep(400)
  }
  const press2 = (text: string) => page.eval(`[...document.querySelectorAll('.art-share button')].find((b) => b.textContent.trim() === ${JSON.stringify(text)}).click()`)
  const rows = `[...document.querySelectorAll('.art-share-link .art-share-what strong')].map((s) => s.textContent)`
  const fits = `(() => { const d = document.querySelector('.dlg').getBoundingClientRect(), b = document.querySelector('.dlg-body'); const edge = (s, side, none) => document.querySelector(s)?.getBoundingClientRect()[side] ?? none; return d.top >= edge('.topbar', 'bottom', 0) && d.bottom <= (innerWidth > 700 ? edge('.dock', 'top', innerHeight) : innerHeight) && d.left >= 0 && d.right <= innerWidth && b.scrollWidth <= b.clientWidth })()`
  await openDialog()
  check('dialog: three kinds, only this version preselected', (await page.eval<string>(`${kinds}.map((l) => l.querySelector('strong').textContent + (l.querySelector('input').checked ? '*' : '')).join('|')`)) === 'Only this version (v3)*|Always the latest version|Let visitors choose a version')
  const words = await page.eval<string>(`document.querySelector('.art-share').textContent`)
  check('dialog: says what becomes public, and the better way for one’s own phone', words.includes('All kept versions become public') && words.includes('also one an agent makes') && words.includes('Add to home screen…'), words)
  check('dialog: fits', await page.eval(fits))
  await shot('dialog-desktop')
  await press2('Create link')
  await page.waitFor(`${rows}.length === 1`)
  await page.eval(`${kinds}[1].click()`)
  await press2('Create link')
  await page.waitFor(`${rows}.length === 2`)
  await page.eval(`${kinds}[2].click()`)
  await sleep(200)
  await shot('dialog-desktop-choose')
  await press2('Create link')
  await page.waitFor(`${rows}.length === 3`)
  check('dialog: the list says which kind each is', (await page.eval<string[]>(rows)).join('|') === 'Visitors choose a version (latest is v3)|Always the latest (now v3)|Only v3', await page.eval(rows))
  check('…as made', listShares(1, id).map((s) => s.kind).join() === 'choose,latest,version')
  await page.eval(`document.querySelector('.art-share-link').scrollIntoView()`)
  await sleep(200)
  await shot('dialog-desktop-list')

  // On a desktop too: Open as a button, the rest in the menu, and Escape closes only the menu.
  check('desktop: a link has Copy, Open and a menu', (await page.eval<string>(`[...document.querySelector('.art-share-link').querySelectorAll('button')].map((b) => b.textContent.trim()).join()`)) === 'Copy,Open,⋯')
  await page.eval(`document.querySelector('.art-share-more').click()`)
  await page.waitFor(`!!document.querySelector('.ctx-menu')`)
  await press('Escape', 27)
  await sleep(200)
  check('desktop: Escape closes the menu, not the dialog', await page.eval(`!document.querySelector('.ctx-menu') && !!document.querySelector('.art-share')`))

  // A tab of its own: the desktop's is still busy with its streams.
  const earlierErrors = page.errors
  await page.close()
  // No notifications: they lie over everything for a few seconds, whenever they come.
  const quiet = `addEventListener('DOMContentLoaded', () => document.head.append(Object.assign(document.createElement('style'), { textContent: '.notices { display: none !important }' })))`
  page = await newPage(browser, 390, 844, quiet)
  type Insets = { top: number; bottom: number; left: number; right: number }
  const upright: Insets = { top: 59, bottom: 34, left: 0, right: 0 }
  const side: Insets = { top: 0, bottom: 21, left: 59, right: 59 }
  const small: Insets = { top: 20, bottom: 0, left: 0, right: 0 }
  let insets = upright
  // Each load in a tab of its own, for the same reason.
  const fresh = async () => {
    earlierErrors.push(...page.errors)
    await page.close()
    page = await newPage(browser!, 390, 844, quiet)
  }
  const phone = async (width: number, height: number, safe: Insets) => {
    insets = safe
    await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: true })
    await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await page.send('Emulation.setSafeAreaInsetsOverride', { insets: safe })
    await sleep(400)
  }
  // Everything wrong with the dialog's layout, in words: outside the safe areas or under something
  // else, content where the scrollbar goes, sideways overflow, small targets, Done out of reach.
  const wrong = () =>
    page.eval<string[]>(`(() => {
      const out = [], safe = ${JSON.stringify(insets)}
      const probe = document.createElement('div')
      probe.style.cssText = 'position:fixed;padding-top:env(safe-area-inset-top);padding-left:env(safe-area-inset-left)'
      document.body.append(probe)
      const got = getComputedStyle(probe)
      if (got.paddingTop !== safe.top + 'px' || got.paddingLeft !== safe.left + 'px') out.push('the safe areas are not emulated')
      probe.remove()
      const dlg = document.querySelector('.dlg'), body = dlg.querySelector('.dlg-body'), d = dlg.getBoundingClientRect(), b = body.getBoundingClientRect()
      if (d.top < safe.top || d.bottom > innerHeight - safe.bottom || d.left < safe.left || d.right > innerWidth - safe.right) out.push('outside the safe areas: ' + [d.left, d.top, d.right, d.bottom])
      if (body.scrollWidth > body.clientWidth || dlg.scrollWidth > dlg.clientWidth || document.documentElement.scrollWidth > innerWidth) out.push('sideways overflow')
      for (const el of body.querySelectorAll('*')) {
        const r = el.getBoundingClientRect()
        if (r.width && (r.right > b.right - 12 || r.left < b.left + 12)) { out.push('in the scrollbar’s room: ' + el.tagName + '.' + el.className); break }
      }
      for (const el of dlg.querySelectorAll('button, .dlg-input, .art-share-kinds label')) if (el.getBoundingClientRect().height < 40) out.push('lower than 40 px: ' + (el.textContent || el.className))
      for (const el of [dlg.querySelector('.dlg-title'), dlg.querySelector('.dlg-actions .btn')]) {
        const r = el.getBoundingClientRect()
        const at = document.elementFromPoint(r.x + Math.min(20, r.width / 2), r.y + r.height / 2)
        if (!el.contains(at)) out.push('covered: ' + el.textContent + ' by ' + at?.outerHTML.slice(0, 100))
      }
      if ([...dlg.querySelectorAll('*')].some((el) => el !== body && /auto|scroll/.test(getComputedStyle(el).overflowY))) out.push('more than one scroller')
      return out
    })()`)
  const whole = async (what: string) => {
    const w = await wrong()
    check(what, !w.length, w)
  }
  const scrollTo = async (y: number) => (await page.eval(`document.querySelector('.dlg-body').scrollTop = ${y}`), await sleep(100))
  const inRow = (n: number, sel: string) => `document.querySelectorAll('.art-share-link')[${n}].querySelector(${JSON.stringify(sel)})`
  const touch = async (expr: string) => {
    await page.eval(`${expr}.scrollIntoView({ block: 'nearest' })`)
    await sleep(100)
    const [x, y] = await page.eval<number[]>(`(() => { const r = ${expr}.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2] })()`)
    await tap(x, y)
    await sleep(300)
  }
  const item = (text: string) => `[...document.querySelectorAll('.ctx-menu .ctx-item')].find((b) => b.textContent.trim() === ${JSON.stringify(text)})`

  await phone(390, 844, upright)
  await openDialog()
  await whole('phone: inside the safe areas, nothing under the scrollbar, one scroller')
  await shot('phone-390-3-links')
  await scrollTo(1e5)
  await whole('phone: the same scrolled to the end, title and Done in place')
  await shot('phone-390-3-links-end')
  check('phone: the address ends in an ellipsis, in one line with its buttons', await page.eval(`(() => { const u = ${inRow(0, 'input')}, r = [...u.parentElement.children].map((x) => x.getBoundingClientRect()); return getComputedStyle(u).textOverflow === 'ellipsis' && r.every((x) => x.top === r[0].top && x.height === r[0].height) })()`))
  check('phone: how long and Create link are one full line', await page.eval(`(() => { const row = document.querySelector('.art-share > .art-share-row'), k = document.querySelector('.art-share-kinds').getBoundingClientRect(), r = [...row.children].map((x) => x.getBoundingClientRect()); return r.length === 2 && r[0].left === k.left && r[1].right === k.right && r[0].height === r[1].height && r[0].top === r[1].top })()`))

  // Copy.
  await browser.send('Browser.grantPermissions', { origin, permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] })
  await page.send('Page.bringToFront')
  await touch(inRow(0, '.art-share-copy'))
  check('phone: Copy copies the link', (await page.eval(`navigator.clipboard.readText()`)) === origin + listShares(1, id)[0].url && (await page.eval(`${inRow(0, '.art-share-copy')}.textContent`)) === 'Copied')

  // Change.
  const before = listShares(1, id)[2]
  await touch(inRow(2, '.art-share-more'))
  await shot('phone-390-menu')
  check('phone: the menu has the rest', (await page.eval<string>(`[...document.querySelectorAll('.ctx-menu .ctx-item')].map((b) => b.textContent.trim()).join()`)) === 'Open,HideVisitors get Not found, until you show it again,Change…,Remove…')
  await touch(item('Change…'))
  await touch(`document.querySelectorAll('.art-share-link')[2].querySelectorAll('.art-share-kinds label')[1]`)
  await whole('phone: changing a link fits')
  await shot('phone-390-change')
  await touch(inRow(2, '.btn-primary'))
  await page.waitFor(`${rows}[2].startsWith('Always the latest')`)
  await sleep(300)
  const after = listShares(1, id)[2]
  check('phone: the link became latest and stayed the same', after.kind === 'latest' && after.token === before.token && after.expiresAt === before.expiresAt)

  // Remove, in two steps.
  const remove = async () => {
    await touch(inRow(0, '.art-share-more'))
    await touch(item('Remove…'))
  }
  await remove()
  check('phone: Remove… asks first, with Keep in focus', listShares(1, id).length === 3 && (await page.eval<string>(`${inRow(0, '.art-share-actions')}.textContent`)).includes('can’t be restored') && (await page.eval(`document.activeElement.textContent.trim()`)) === 'Keep')
  await whole('phone: the question fits')
  await shot('phone-390-remove')
  await touch(`[...document.querySelectorAll('.art-share-link button')].find((b) => b.textContent.trim() === 'Keep')`)
  check('phone: Keep keeps it', listShares(1, id).length === 3 && (await page.eval(`!!${inRow(0, '.art-share-copy')}`)))
  await remove()
  await touch(inRow(0, '.btn-danger'))
  await page.waitFor(`${rows}.length === 2`)
  check('phone: removed', listShares(1, id).length === 2)
  await scrollTo(0)
  await shot('phone-390-2-links')
  await media('light', 'no-preference')
  await sleep(300)
  await shot('phone-390-2-links-light')
  await media('dark', 'no-preference')

  // Six links, and other screens.
  for (const kind of ['choose', 'latest', 'choose', 'latest'] as const) createShare(1, true, id, { kind, expiresIn: 86400 })
  for (const [name, width, height, safe] of [['320', 320, 568, small], ['390', 390, 844, upright], ['landscape', 844, 390, side]] as const) {
    await fresh()
    await phone(width, height, safe)
    await openDialog()
    await whole(`${name}, six links: fits`)
    await shot(`phone-${name}-6-links`)
    await scrollTo(1e5)
    await whole(`${name}, six links: fits scrolled to the end`)
    await shot(`phone-${name}-6-links-end`)
    await page.eval(`${inRow(5, '.art-share-more')}.click()`)
    await page.waitFor(`!!document.querySelector('.ctx-menu')`)
    await page.eval(`${item('Remove…')}.click()`)
    await sleep(300)
    await whole(`${name}: the question fits`)
    await shot(`phone-${name}-remove`)
  }
  const done = `document.querySelector('.dlg-actions .btn')`
  await touch(done)
  check('Done closes it', !(await page.eval(`!!document.querySelector('.dlg')`)))
  database().prepare('DELETE FROM artifact_shares').run()
  await fresh()
  await phone(390, 844, upright)
  await openDialog()
  check('no links: nothing to scroll', await page.eval(`(() => { const b = document.querySelector('.dlg-body'); return b.scrollHeight <= b.clientHeight })()`))
  await whole('no links: fits')
  await shot('phone-390-0-links')

  // The other dialogs share the box: a question with a field, above the keyboard.
  const menu = async (label: string) => {
    await page.eval(`document.querySelector('.dlg-actions .btn')?.click()`)
    await page.eval(`document.querySelector('.art-viewer .art-bar [aria-label=Menu]').click()`)
    await page.waitFor(`!!document.querySelector('.ctx-menu')`)
    await page.eval(`[...document.querySelectorAll('.ctx-menu .ctx-item')].find((b) => b.textContent.startsWith(${JSON.stringify(label)})).click()`)
    await page.waitFor(`!!document.querySelector('.dlg')`)
    await sleep(300)
  }
  await menu('Change icon…')
  await whole('a question with a field: fits')
  check('…whose text is large enough for iOS not to zoom in', await page.eval(`parseFloat(getComputedStyle(document.querySelector('.dlg-input')).fontSize) >= 16`))
  await shot('phone-390-prompt')
  // iOS lays the keyboard over the page, and src/os/viewport.ts says what is left; Android makes the page smaller.
  const above = (h: number) => `(() => { const d = document.querySelector('.dlg').getBoundingClientRect(); return d.top >= 59 && d.bottom <= ${h} })()`
  check('…and stays above the keyboard', await page.eval(`(() => { const r = document.documentElement; r.classList.add('keyboard-open'); r.style.setProperty('--vvh', '400px'); r.style.setProperty('--vvt', '0px'); return ${above(400)} })()`))
  await phone(390, 400, upright)
  check('…also where the page itself gets smaller', await page.eval(above(400)))
  await shot('phone-390-prompt-keyboard')
  check('no page errors', !earlierErrors.length && !page.errors.length, [...earlierErrors, ...page.errors])
} finally {
  await browser?.close()
  server.kill()
  pub.closeAllConnections()
  pub.close()
  rmSync(data, { recursive: true, force: true })
}
if (failed) {
  console.error(`artifacts-share-ui: ${failed} failed\n${log.slice(-2000)}`)
  process.exit(1)
}
console.log('artifacts-share-ui: ok')
process.exit(0)
