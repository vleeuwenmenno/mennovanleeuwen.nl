// Checks an artifact's own page (/app/<id>, README "Artifacts") end to end: the built site
// (`pnpm build` first) on its real server with a scratch DATA_DIR and test accounts, in the
// repository's headless Chromium:
//
//   pnpm check:artifacts-app          (ARTIFACTS_APP_PORT=5285 by default)
//
// ARTIFACTS_APP_SHOTS=<folder outside the repo> saves screenshots.

import { randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const WT = resolve(import.meta.dirname, '..')
const PORT = Number(process.env.ARTIFACTS_APP_PORT ?? 5285)
if (PORT < 5170 || PORT > 5299) throw new Error('Use a port in 5170–5299')
if (!existsSync(join(WT, 'dist/app.html'))) throw new Error('Run pnpm build first')
const SHOTS = process.env.ARTIFACTS_APP_SHOTS
const data = mkdtempSync(join(tmpdir(), 'mvlos-art-app-'))
process.env.DATA_DIR = data
process.env.SESSION_SECRET = 'artifacts-app-check'
const { database, encrypt, sha256 } = await import('../server/db.ts')
const { backTo } = await import('../server/auth.ts')
const { decodePng, pngSize } = await import('../server/pngResize.ts')
const { ARTIFACT_SANDBOX } = await import('../src/data/artifacts.ts')
const { launch, newPage, sleep } = await import('./perf/cdp.ts')

let failed = 0
const check = (what: string, ok: boolean, extra?: unknown) => {
  console.log(ok ? 'PASS' : 'FAIL', what, ok || extra === undefined ? '' : JSON.stringify(extra)?.slice(0, 600))
  if (!ok) failed++
}

const now = Date.now()
const db = database()
const account = (id: number) => {
  const sid = randomBytes(24).toString('hex')
  db.prepare('INSERT INTO users (id, github_id, login, github_token, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, id, `app-${id}`, encrypt('none'), now, now)
  db.prepare('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(sha256(sid), id, now, now + 86400_000)
  return { id, sid, login: `app-${id}` }
}
const owner = account(1)
const other = account(2)

const origin = `http://127.0.0.1:${PORT}`
const server = spawn(process.execPath, ['server/index.ts'], {
  cwd: WT,
  env: { ...process.env, PORT: String(PORT), GITHUB_CLIENT_ID: 'x', GITHUB_CLIENT_SECRET: 'x', MC_WATCH: 'off', ARTIFACTS_ORIGIN: '' },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let log = ''
server.stdout.on('data', (d) => (log += d))
server.stderr.on('data', (d) => (log += d))
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(sig, () => (server.kill(), process.exit(1)))
process.on('exit', () => server.kill())
for (let i = 0; i < 100 && !log.includes('MvL OS on') && server.exitCode === null; i++) await sleep(100)
if (!log.includes('MvL OS on')) throw new Error(`The server did not start:\n${log}`)

type Who = typeof owner
const call = (who: Who | null, path: string, init: { method?: string; json?: unknown; redirect?: RequestRedirect } = {}) =>
  fetch(origin + path, {
    method: init.method ?? 'GET',
    redirect: init.redirect,
    headers: { ...(who ? { Cookie: `mvlos_sid=${who.sid}`, 'X-MvL-Account': String(who.id) } : {}), Origin: origin, ...(init.json === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: init.json === undefined ? undefined : JSON.stringify(init.json),
  })
const saves = async (id: string) => Object.fromEntries((await (await call(owner, `/api/artifacts/${id}/saves`)).json()).saves as [string, string][])
const until = async (what: string, ok: () => Promise<boolean> | boolean, ms = 15_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await ok()) return true
  console.log(`(timed out: ${what})`)
  return false
}

// The artifact: each start counts itself and notes what it found; then it saves a tick all the time.
const html = `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><body style="margin:0;background:#246;color:#fff;height:100vh"><h1>Counter</h1><script>
addEventListener('message', (e) => {
  if (e.data?.mvl !== 'storage' || e.data.key !== 'count') return
  parent.postMessage({ mvl: 'storage', op: 'set', key: 'seen', value: String(e.data.value) }, '*')
  parent.postMessage({ mvl: 'storage', op: 'set', key: 'count', value: String((+e.data.value || 0) + 1) }, '*')
  parent.postMessage({ mvl: 'storage', op: 'set', key: 'size', value: innerWidth + 'x' + innerHeight }, '*')
})
parent.postMessage({ mvl: 'storage', op: 'get', key: 'count' }, '*')
let t = 0
onmessage = (e) => { if (e.data === 'never') t = 0 }
addEventListener('click', () => parent.postMessage({ mvl: 'storage', op: 'set', key: 'tick', value: String(++t) + '-' + Math.random() }, '*'))
</script>`
// An icon that tries to run script and to load something from elsewhere.
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><script>fetch('${origin}/healthz?ran')</script><image href="http://example.com/x.png" width="1" height="1"/><circle cx="5" cy="5" r="4" fill="#ff0000"/></svg>`
const TITLE = 'Secret $& <Counter>'
const made = await (await call(owner, '/api/artifacts', { method: 'POST', json: { title: TITLE, icon: 'icon.svg', files: [{ path: 'index.html', text: html }, { path: 'icon.svg', text: svg }] } })).json()
const id: string = made.id
const unknown = '0123456789abcdef'

// --- the server, without a browser ------------------------------------------------------------
check('sign-in may come back to the page', backTo(`/app/${id}`) === `/app/${id}`)
check('…and nowhere like it', ['/app', `/app/${id}/x`, `/app/${id}?x=1`, `//evil.example/app/${id}`, `/app/${id.slice(1)}`, `/app/${id}\n`].every((p) => backTo(p) === '/'))

const headOf = async (who: Who | null, artifact: string) => {
  const res = await call(who, `/app/${artifact}`)
  return { status: res.status, cache: res.headers.get('cache-control'), csp: res.headers.get('content-security-policy') ?? '', text: (await res.text()).replace(/nonce="[^"]*"/g, '') }
}
const mine = await headOf(owner, id)
check('owner: the page names the artifact, escaped', mine.text.includes('<title>Secret $&amp; &lt;Counter&gt;</title>') && mine.text.includes('content="Secret $&amp; &lt;Counter&gt;"'), mine.text.slice(0, 800))
check('owner: it links its own manifest and icon', new RegExp(`rel="manifest" crossorigin="use-credentials" href="/app/${id}/manifest.webmanifest\\?k=`).test(mine.text) && mine.text.includes(`href="/app/${id}/icon-180.png?k=`))
check('the page is not stored, with a nonce policy', mine.cache === 'no-store' && mine.csp.includes("'nonce-"), [mine.cache, mine.csp])
const bare = await headOf(null, unknown)
for (const [name, who] of [['signed out', null], ['another account', other]] as const) {
  const page = await headOf(who, id)
  check(`${name}: the page is the same as for an artifact that isn’t there`, page.status === 200 && page.text === bare.text && !page.text.includes('Secret'))
}

const key = /manifest\.webmanifest\?k=([^"]+)"/.exec(mine.text)![1]
const manifestRes = await call(null, `/app/${id}/manifest.webmanifest?k=${key}`)
const manifest = await manifestRes.json()
check('manifest by its key, without cookies', manifestRes.headers.get('content-type') === 'application/manifest+json' && manifest.name === TITLE && manifest.id === `/app/${id}` && manifest.start_url === `/app/${id}` && manifest.scope === `/app/${id}` && manifest.display === 'standalone', manifest)
check('manifest names 192 and 512 PNGs', manifest.icons.map((i: { sizes: string }) => i.sizes).join() === '192x192,512x512')
const nothing = async (who: Who | null, path: string) => {
  const res = await call(who, path)
  return `${res.status} ${await res.text()}`
}
for (const file of ['manifest.webmanifest', 'icon-180.png']) {
  const none = await nothing(null, `/app/${unknown}/${file}`)
  const answers = [await nothing(null, `/app/${id}/${file}`), await nothing(other, `/app/${id}/${file}`), await nothing(null, `/app/${id}/${file}?k=${key.slice(0, -1)}${key.endsWith('0') ? '1' : '0'}`), await nothing(null, `/app/${unknown}/${file}?k=${key}`)]
  check(`${file}: signed out, another account and a forged key all get the plain 404`, none.startsWith('404') && answers.every((a) => a === none), answers)
}
check('another account cannot set the icon', (await call(other, `/api/artifacts/${id}/app-icon`, { method: 'PUT', json: { source: 'x', png: 'AAAA' } })).status === 404)
check('not a PNG is refused', (await call(owner, `/api/artifacts/${id}/app-icon`, { method: 'PUT', json: { source: 'x', png: 'AAAA' } })).status === 400)

// --- in the browser ---------------------------------------------------------------------------
let browser: Awaited<ReturnType<typeof launch>> | null = null
try {
  browser = await launch(390, 844)
  const hits: string[] = []
  // The page's own visibility, so a check can put it away.
  const INJECT = `
    let hidden = false
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') })
    window.__away = (v) => { hidden = v; document.dispatchEvent(new Event('visibilitychange')) }
  `
  const page = await newPage(browser, 390, 844, INJECT)
  await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
  browser.on((m) => {
    if (m.method === 'Network.requestWillBeSent') hits.push((m.params as any).request.url)
  })
  const signInAs = async (who: Who | null) => {
    await page.send('Network.clearBrowserCookies')
    if (who)
      for (const [name, value, httpOnly] of [['mvlos_sid', who.sid, true], ['mvlos_uid', String(who.id), false], ['mvlos_login', who.login, false]] as const)
        await page.send('Network.setCookie', { name, value, httpOnly, url: origin })
  }
  const go = async (path: string) => {
    await page.send('Page.navigate', { url: 'about:blank' })
    await page.send('Page.navigate', { url: origin + path })
  }
  const shot = async (name: string) => {
    if (!SHOTS) return
    mkdirSync(SHOTS, { recursive: true })
    writeFileSync(join(SHOTS, `${name}.png`), Buffer.from((await page.send('Page.captureScreenshot', {})).data, 'base64'))
  }
  const started = async (n: number) => until(`count ${n}`, async () => (await saves(id)).count === String(n))
  const text = () => page.eval<string>('document.body.innerText')

  // Signed out.
  await signInAs(null)
  await go(`/app/${id}`)
  await page.waitFor(`document.body.innerText.includes('Sign in with GitHub')`)
  check('signed out: a sign-in button, nothing of the artifact', !(await text()).includes('Secret') && (await page.eval(`document.title === 'MvL OS' && !document.querySelector('iframe') && !document.querySelector('link[rel=manifest]')`)))
  await shot('signed-out')
  await page.clickText('button', 'Sign in with GitHub')
  await until('the sign-in', () => hits.some((u) => u.includes('/api/auth/github/login')))
  check('sign-in asks to come back to this path', hits.some((u) => u.endsWith(`/api/auth/github/login?back=${encodeURIComponent(`/app/${id}`)}`)), hits.filter((u) => u.includes('auth')))
  const login = await call(null, `/api/auth/github/login?back=${encodeURIComponent(`/app/${id}`)}`, { redirect: 'manual' })
  check('…and the server sends it on to GitHub', login.status === 302 && (login.headers.get('location') ?? '').startsWith('https://github.com/login/oauth/authorize'))

  // Another account, and an unknown artifact: the same words.
  await signInAs(other)
  await go(`/app/${id}`)
  await page.waitFor(`document.body.innerText.includes('Not found')`)
  const theirs = await text()
  await go(`/app/${unknown}`)
  await page.waitFor(`document.body.innerText.includes('Not found')`)
  check('not the owner reads the same as not there', theirs === (await text()) && !theirs.includes('Secret'))

  // The owner: the frame, edge to edge, sandboxed as ever.
  await signInAs(owner)
  await go(`/app/${id}`)
  check('the artifact starts and saves on its own page', await started(1))
  const frame = await page.eval<{ sandbox: string; allow: string; rect: number[]; scroll: number[]; boot: boolean }>(`(() => { const f = document.querySelector('iframe'); const r = f.getBoundingClientRect(); return { sandbox: f.getAttribute('sandbox'), allow: f.getAttribute('allow'), rect: [r.x, r.y, r.width, r.height], scroll: [document.documentElement.scrollWidth, document.documentElement.scrollHeight], boot: !!document.querySelector('.topbar, .dock, .boot') } })()`)
  check('the sandbox is unchanged', frame.sandbox === ARTIFACT_SANDBOX && frame.allow === '' && !frame.sandbox.includes('allow-same-origin'), frame)
  check('a phone screen is all artifact', frame.rect.join() === '0,0,390,844' && frame.scroll.join() === '390,844' && !frame.boot, frame)
  check('the title is the artifact’s', (await page.eval('document.title')) === TITLE)
  await shot('owner-phone')

  // The icons: drawn from the SVG, opaque, the sizes asked for; its script and link did nothing.
  await page.waitFor(`!!document.querySelector('link[rel=manifest]')?.getAttribute('href')?.includes('?k=') && !!document.querySelector('link[rel=icon]').href.includes('/app/')`)
  for (const size of [180, 192, 512]) {
    const res = await call(null, `/app/${id}/icon-${size}.png?k=${key}`)
    const bytes = Buffer.from(await res.arrayBuffer())
    const png = decodePng(bytes)
    const at = (x: number, y: number) => [...png.data.subarray((y * size + x) * 4, (y * size + x) * 4 + 4)]
    let opaque = true
    for (let i = 3; i < png.data.length; i += 4) if (png.data[i] !== 255) opaque = false
    check(`icon ${size}: an opaque square PNG of the artifact’s own icon`, res.headers.get('content-type') === 'image/png' && pngSize(bytes)?.width === size && pngSize(bytes)?.height === size && opaque && at(size >> 1, size >> 1).join() === '255,0,0,255' && at(2, 2)[0] !== 255, [pngSize(bytes), at(size >> 1, size >> 1), at(2, 2)])
    if (SHOTS && size === 180) writeFileSync(join(SHOTS, 'icon-180.png'), bytes)
  }
  check('the SVG ran no script and fetched nothing', !hits.some((u) => u.includes('?ran') || u.includes('example.com')))
  const installability = await page.send('Page.getAppManifest')
  check('Chromium reads the manifest without errors', installability.errors.length === 0 && installability.url.includes(`/app/${id}/manifest.webmanifest`), installability)

  // The desktop's viewer and this page share the saves, both ways.
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false })
  await go(`/?open=artifacts&artifact=${id}`)
  check('the viewer finds what the page saved', (await started(2)) && (await saves(id)).seen === '1', await saves(id))
  await go(`/app/${id}`)
  check('the page finds what the viewer saved', (await started(3)) && (await saves(id)).seen === '2', await saves(id))

  // Away, saved elsewhere meanwhile, back.
  await page.eval('window.__away(true)')
  await sleep(5600)
  await call(owner, `/api/artifacts/${id}/saves`, { method: 'PUT', json: { key: 'count', value: '50', writer: 'phone', seq: 1, age: 0 } })
  await page.eval('window.__away(false)')
  await page.waitFor(`document.body.innerText.includes('Newer progress was saved elsewhere')`)
  check('back after being away: asks, with "Load it" the default', (await page.eval(`document.activeElement?.textContent`)) === 'Load it')
  await shot('newer')
  await page.clickText('.dlg button', 'Load it')
  check('"Load it" starts the artifact on the newer data', (await started(51)) && (await saves(id)).seen === '50', await saves(id))

  // The install hint.
  await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
  await go(`/app/${id}?install`)
  await page.waitFor(`!!document.querySelector('.apppage-install')`)
  await shot('install')
  await page.clickText('.apppage-install button', 'Close')
  check('the install hint closes, and stays closed on reload', await page.eval(`!document.querySelector('.apppage-install') && location.search === ''`))
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `try { if (sessionStorage.getItem('standalone')) Object.defineProperty(navigator, 'standalone', { value: true }) } catch {} // the sandboxed frame has no storage` })
  await page.eval(`sessionStorage.setItem('standalone', '1')`)
  await go(`/app/${id}?install`)
  await page.waitFor(`!!document.querySelector('iframe')`)
  check('no hint in standalone mode (as iOS reports it)', await page.eval(`navigator.standalone === true && !document.querySelector('.apppage-install')`))
  await page.eval(`sessionStorage.removeItem('standalone')`)
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] })
  await go(`/app/${id}`)
  await page.waitFor(`!!document.querySelector('iframe')`)
  await shot('light')

  // The session ends mid-game.
  await go(`/app/${id}`)
  await until('frame', async () => !!(await page.eval(`!!document.querySelector('iframe')`)))
  await sleep(2500)
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(owner.id)
  for (let i = 0; i < 12; i++) {
    if (await page.eval(`!document.querySelector('iframe')`).catch(() => false)) break
    await page.click(195, 400)
    await sleep(700)
  }
  await page.waitFor(`document.body.innerText.includes('You were signed out')`)
  const kept = await page.eval<string[]>(`Object.keys(localStorage).filter((k) => k.startsWith('mvlos.u.1.artifactSave.'))`)
  check('a session that ends mid-game says so, and keeps what was not sent', kept.length > 0, kept)
  await shot('signed-out-midgame')

  // Signed in again as the same account: the artifact, with nothing to explain.
  db.prepare('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(sha256(owner.sid), owner.id, now, now + 86400_000)
  await signInAs(owner)
  await go(`/app/${id}`)
  await page.waitFor(`!!document.querySelector('iframe')`)
  check('signed in again: the artifact, and no notice', !(await text()).includes('signed in as another'))
  const tick = kept.length
  check('what was kept goes out on the next visit', await until('stash sent', async () => !(await page.eval(`Object.keys(localStorage).some((k) => k.startsWith('mvlos.u.1.artifactSave.'))`))), tick)

  // Another account signs in, in this browser, mid-game.
  await signInAs(other)
  // A save by the frame makes the page find out.
  for (let i = 0; i < 8 && !(await page.eval(`document.body.innerText.includes('signed in as another account')`).catch(() => false)); i++) {
    await page.click(195, 400)
    await sleep(700)
  }
  await page.waitFor(`document.body.innerText.includes('signed in as another account')`)
  check('an account switch mid-game says so, and shows nothing of the artifact', !(await text()).includes('Counter') && (await page.eval(`!document.querySelector('iframe')`)))
  check('no page errors', page.errors.length === 0, page.errors)
} finally {
  await browser?.close()
  server.kill()
  rmSync(data, { recursive: true, force: true })
}
if (failed) {
  console.error(`artifacts-app: ${failed} failed\n${log.slice(-2000)}`)
  process.exit(1)
}
console.log('artifacts-app: ok')
process.exit(0)
