// The service worker and how the server sends the built files (pwa/sw.js, the mvlos-sw and
// mvlos-precompress plugins in vite.config.ts, server/index.ts):
//
// 1. dist/sw.js precaches what booting needs (/, /agents, the main script, everything index.html
//    preloads, the CSS and the UI font), but not the games or pdf.js: those are cached on first use.
// 2. The real server (node server/index.ts, scratch DATA_DIR) sends Brotli or gzip copies by
//    Accept-Encoding q values, the raw file without one and for Range requests, with the right headers.
// 3. In headless Chromium, through a proxy that counts the bytes the server sends: a cold first
//    load and the worker installing; a game opened once online lands in the runtime cache; with the
//    network stalled (the proxy takes connections and never answers) the cached page comes after
//    about 2.5 s; then with the server gone: the desktop boots and that game opens. A game whose code
//    is missing from the caches shows its error in its window (no white page), and opens once back
//    online.
// 4. As the native apps (a user agent ending in " MvLAgentsApp/1.0"): the worker is registered as
//    /sw.js?app=1 and serves the cached page at once, even with the network stalled; Settings → About
//    has "Check for update & reload" and "Clear cache & reload", and the latter (after the OS's own
//    dialog) removes the worker and its caches but keeps a share waiting for the Agents page.
//
// Uses dist/ when it is there (run `pnpm build` first for a fresh one), builds otherwise.
// SW_CHECK_PORT (default 5283) is the server's port; the proxy uses the next one.
// SW_CHECK_FROM=<dir>[:<dir>...] (each with server/, src/ and a built dist/) also checks the
// upgrade from each: a visitor on that build gets this one. The new worker must take over,
// reuse the precached files that didn't change, download only those that did, and the desktop
// and a game must still open offline afterwards.
// SW_CHECK_MEASURE=1 only measures a cold first load (for comparing with an older build, from
// SW_CHECK_ROOT: a checkout with server/ and a built dist/).
import assert from 'node:assert/strict'
import { spawn, execSync, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { request } from 'node:http'
import { createConnection, createServer, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brotliDecompressSync, gunzipSync } from 'node:zlib'
import { launch, newPage, sleep, type Page } from './perf/cdp.ts'

const ROOT = process.env.SW_CHECK_ROOT ?? join(import.meta.dirname, '..')
const DIST = join(ROOT, 'dist')
const PORT = Number(process.env.SW_CHECK_PORT || 5283)
const PROXY = PORT + 1
const MEASURE = process.env.SW_CHECK_MEASURE === '1'

if (!existsSync(join(DIST, 'sw.js'))) execSync('pnpm build', { cwd: ROOT, stdio: 'inherit' })

// Never leave the server running, even when the check itself crashes.
process.on('exit', () => server?.kill())

let failed = 0
const pass = (what: string) => console.log(`PASS ${what}`)
function check(what: string, f: () => void) {
  try {
    f()
    pass(what)
  } catch (e) {
    failed++
    console.error(`FAIL ${what}: ${(e as Error).message}`)
  }
}

// ---- 1. The precache list ----
const sw = readFileSync(join(DIST, 'sw.js'), 'utf8')
const html = readFileSync(join(DIST, 'index.html'), 'utf8')
const entry = /<script[^>]+src="([^"]+)"/.exec(html)?.[1]
const css = /<link[^>]+rel="stylesheet"[^>]+href="([^"]+)"/.exec(html)?.[1]
const GAME = /\/assets\/(EmpiresAtWar|Gladiator)-[^/]*\.(js|css)$/
let precache: string[] = []
if (!MEASURE) {
  precache = JSON.parse(/const PRECACHE = (\[.*?\])\n/.exec(sw)?.[1] ?? '[]')
  check('precache has /, the main script and the main CSS', () => {
    assert.ok(entry && css, 'index.html names its script and CSS')
    for (const f of ['/', entry!, css!]) assert.ok(precache.includes(f), `${f} missing`)
  })
  check('precache has /agents, every file index.html preloads and the UI font', () => {
    assert.ok(precache.includes('/agents'))
    const preloads = [...html.matchAll(/<link[^>]+rel="(?:modulepreload|preload)"[^>]+href="([^"]+)"/g)].map((m) => m[1])
    assert.ok(preloads.some((f) => /jetbrains-mono-latin-[^/]*\.woff2$/.test(f)), 'index.html preloads the UI font')
    for (const f of preloads) assert.ok(precache.includes(f), `${f} missing`)
    assert.ok(precache.some((f) => /\/assets\/jetbrains-mono-latin-(?!ext-)[^/]*\.woff2$/.test(f)), 'JetBrains Mono (latin)')
  })
  check('precache leaves out the games, and every file it lists is built', () => {
    assert.deepEqual(precache.filter((f) => GAME.test(f)), [])
    for (const f of precache.filter((f) => f.startsWith('/assets/'))) assert.ok(existsSync(join(DIST, f)), `${f} listed but not built`)
  })
  check('nothing loads from Google Fonts', () => {
    assert.ok(!/fonts\.(googleapis|gstatic)\.com/.test(html + sw), 'index.html or sw.js names Google Fonts')
  })
  check('precache leaves out pdf.js', () => assert.deepEqual(precache.filter((f) => /\/pdf[-.]/.test(f)), []))
}

// ---- 2. The server ----
const data = mkdtempSync(join(tmpdir(), 'mvlos-sw-check-'))
let server: ChildProcess | undefined
let proxy: ReturnType<typeof createServer> | undefined
const sockets = new Set<Socket>()
let sent = 0
/** The paths asked for through the proxy. */
const asked: string[] = []
/** A stalled network: the proxy takes new connections and never answers them. */
let stalled = false
function stall(on: boolean) {
  stalled = on
  // Stalling: connections already open would still answer. Ending it: the held ones drop, as a real
  // network's would in the end (the worker's update check waits on one, and an unregister behind it).
  for (const s of sockets) s.destroy()
}

type Got = { status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }
function get(path: string, headers: Record<string, string> = {}, method = 'GET'): Promise<Got> {
  return new Promise((resolve, reject) => {
    const r = request({ host: '127.0.0.1', port: PORT, path, method, headers }, (res) => {
      const parts: Buffer[] = []
      res.on('data', (d: Buffer) => parts.push(d))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(parts) }))
    })
    r.on('error', reject)
    r.end()
  })
}

async function stopServer() {
  if (!server || server.exitCode !== null) return
  const gone = new Promise((r) => server!.once('exit', r))
  server.kill()
  await gone
}

async function startServer(root = ROOT) {
  // Something else answering on the port would be checked instead of this build.
  if (await get('/healthz').then(() => true, () => false)) throw new Error(`port ${PORT} is already in use (SW_CHECK_PORT picks another)`)
  server = spawn(process.execPath, [join(root, 'server/index.ts')], {
    cwd: root,
    env: { ...process.env, PORT: String(PORT), DATA_DIR: data, NODE_ENV: 'test' },
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  let err = ''
  server.stderr!.on('data', (d) => (err += d))
  for (let i = 0; i < 100; i++) {
    const ok = await get('/healthz').then((r) => r.status === 200, () => false)
    if (ok) return
    await sleep(100)
  }
  throw new Error(`server did not start:\n${err.slice(-2000)}`)
}

/** A TCP proxy in front of the server that counts every byte it sends back: the real transfer,
 * the worker's own downloads included. Closing it is the network going away. */
function startProxy() {
  proxy = createServer((client) => {
    sockets.add(client)
    if (stalled) {
      client.on('error', () => {}).on('close', () => sockets.delete(client))
      return
    }
    const up = createConnection(PORT, '127.0.0.1')
    sockets.add(up)
    up.on('data', (d: Buffer) => (sent += d.length))
    client.on('data', (d: Buffer) => {
      for (const m of d.toString('latin1').matchAll(/^(?:GET|HEAD) (\S+) HTTP/gm)) asked.push(decodeURI(m[1]))
    })
    client.pipe(up).pipe(client)
    const end = () => (client.destroy(), up.destroy(), sockets.delete(client), sockets.delete(up))
    client.on('error', end).on('close', end)
    up.on('error', end).on('close', end)
  })
  return new Promise<void>((r, j) => proxy!.once('error', j).listen(PROXY, '127.0.0.1', r))
}
function stopProxy() {
  for (const s of sockets) s.destroy()
  return new Promise<void>((r) => proxy!.close(() => r()))
}

/** The served page carries a fresh CSP nonce per response; drop the attributes to compare the rest. */
const stripNonce = (h: string) => h.replace(/ nonce="[^"]*"/g, '')
const cspNonce = (headers: Got['headers']) => /'nonce-([^']+)'/.exec(String(headers['content-security-policy']))?.[1]

async function serverChecks() {
  const raw = readFileSync(join(DIST, entry!))
  const br = await get(entry!, { 'Accept-Encoding': 'br, gzip' })
  check('br for "br, gzip", same type, length and cache headers', () => {
    assert.equal(br.status, 200)
    assert.equal(br.headers['content-encoding'], 'br')
    assert.match(String(br.headers['content-type']), /^text\/javascript/)
    assert.equal(Number(br.headers['content-length']), br.body.length)
    assert.ok(br.body.length < raw.length / 2, 'compressed')
    assert.ok(brotliDecompressSync(br.body).equals(raw), 'decompresses to the file')
    assert.equal(br.headers['vary'], 'Accept-Encoding')
    assert.equal(br.headers['cache-control'], 'public, max-age=31536000, immutable')
    assert.equal(br.headers['x-content-type-options'], 'nosniff')
  })
  const gz = await get(entry!, { 'Accept-Encoding': 'gzip' })
  check('gzip for "gzip"', () => {
    assert.equal(gz.headers['content-encoding'], 'gzip')
    assert.ok(gunzipSync(gz.body).equals(raw))
    assert.equal(gz.headers['vary'], 'Accept-Encoding')
  })
  const pick = async (accept: string) => (await get(entry!, { 'Accept-Encoding': accept }, 'HEAD')).headers['content-encoding'] ?? 'raw'
  const cases: [string, string][] = [
    ['br;q=0, gzip;q=0.5', 'gzip'],
    ['gzip;q=1, br;q=0.1', 'gzip'],
    ['br;q=0.5, gzip;q=0.5', 'br'],
    ['gzip, br', 'br'],
    ['*', 'br'],
    ['*;q=0.2, gzip;q=0.8', 'gzip'],
    ['deflate', 'raw'],
    ['identity;q=0', 'raw'],
    ['gzip;q=0, br;q=0', 'raw'],
  ]
  for (const [accept, want] of cases) {
    const got = await pick(accept)
    check(`Accept-Encoding "${accept}": ${want}`, () => assert.equal(got, want))
  }
  const none = await get(entry!)
  check('raw without Accept-Encoding', () => {
    assert.equal(none.headers['content-encoding'], undefined)
    assert.ok(none.body.equals(raw))
    assert.equal(none.headers['vary'], 'Accept-Encoding')
  })
  const range = await get(entry!, { 'Accept-Encoding': 'br, gzip', Range: 'bytes=0-99' })
  check('raw for a Range request', () => {
    assert.equal(range.headers['content-encoding'], undefined)
    assert.ok(range.body.equals(raw))
  })
  const head = await get(entry!, { 'Accept-Encoding': 'br' }, 'HEAD')
  check('HEAD: compressed headers, no body', () => {
    assert.equal(head.headers['content-encoding'], 'br')
    assert.equal(Number(head.headers['content-length']), br.body.length)
    assert.equal(head.body.length, 0)
  })
  const page = await get('/', { 'Accept-Encoding': 'br, gzip' })
  check('/ is the page, compressed, no-cache', () => {
    assert.equal(page.headers['content-encoding'], 'br')
    assert.match(String(page.headers['content-type']), /^text\/html/)
    const served = brotliDecompressSync(page.body).toString()
    assert.equal(stripNonce(served), readFileSync(join(DIST, 'index.html'), 'utf8'))
    assert.equal(page.headers['cache-control'], 'no-cache')
  })
  const page2 = await get('/', { 'Accept-Encoding': 'br, gzip' })
  check('/ carries a nonce that matches its CSP and is fresh per response', () => {
    for (const p of [page, page2]) {
      const served = brotliDecompressSync(p.body).toString()
      const nonce = cspNonce(p.headers)
      assert.ok(nonce, 'CSP header has a nonce')
      const attrs = [...served.matchAll(/ nonce="([^"]*)"/g)].map((m) => m[1])
      assert.ok(attrs.length > 0, 'page has nonce attributes')
      assert.ok(attrs.every((a) => a === nonce), 'every nonce attribute equals the header nonce')
    }
    assert.notEqual(cspNonce(page.headers), cspNonce(page2.headers))
  })
  const worker = await get('/sw.js', { 'Accept-Encoding': 'gzip, deflate, br' })
  check('/sw.js compressed, no-cache', () => {
    assert.equal(worker.headers['content-encoding'], 'br')
    assert.ok(brotliDecompressSync(worker.body).equals(readFileSync(join(DIST, 'sw.js'))))
    assert.equal(worker.headers['cache-control'], 'no-cache')
  })
  const play = await get('/play/empires', { 'Accept-Encoding': 'gzip' })
  const playRaw = await get('/play/empires')
  check('/play/<game> page: its own title, compressed or not', () => {
    assert.equal(play.headers['content-encoding'], 'gzip')
    assert.equal(stripNonce(gunzipSync(play.body).toString()), stripNonce(playRaw.body.toString()))
    for (const [headers, body] of [[play.headers, gunzipSync(play.body)], [playRaw.headers, playRaw.body]] as const) {
      const nonce = cspNonce(headers)
      assert.ok(nonce && [...body.toString().matchAll(/ nonce="([^"]*)"/g)].every((m) => m[1] === nonce), 'body nonce matches its CSP header')
    }
    assert.notEqual(cspNonce(play.headers), cspNonce(playRaw.headers), 'fresh nonce per response')
    assert.match(playRaw.body.toString(), /<title>Empires At War · MvL OS<\/title>/)
    assert.equal(Number(play.headers['content-length']), play.body.length)
    assert.equal(play.headers['vary'], 'Accept-Encoding')
  })
  const json = await get('/recents.json', { 'Accept-Encoding': 'br' })
  check('json: br, 5 minute cache', () => {
    assert.equal(json.headers['content-encoding'], 'br')
    assert.match(String(json.headers['content-type']), /^application\/json/)
    assert.equal(json.headers['cache-control'], 'public, max-age=300')
  })
  const png = await get('/icons/app-192.png', { 'Accept-Encoding': 'br, gzip' })
  check('png: as it is, no Vary', () => {
    assert.equal(png.headers['content-encoding'], undefined)
    assert.equal(png.headers['vary'], undefined)
    assert.ok(png.body.equals(readFileSync(join(DIST, 'icons/app-192.png'))))
  })
}

// ---- 3. The browser ----
const cached = (page: Page) =>
  page.eval<Record<string, string[]>>(`(async () => {
    const out = {}
    for (const k of await caches.keys()) out[k] = (await (await caches.open(k)).keys()).map((r) => decodeURI(new URL(r.url).pathname))
    return out
  })()`)

async function boot(page: Page) {
  await page.waitFor(`document.readyState === 'complete'`)
  // The boot screen skips with Esc.
  for (let i = 0; i < 60; i++) {
    if (await page.eval(`!!document.querySelector('.topbar') && !document.querySelector('.boot')`)) return
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    await sleep(150)
  }
  await page.waitFor(`!!document.querySelector('.topbar') && !document.querySelector('.boot')`)
}

/** Until the counter stops moving: the worker's downloads go on after the page has loaded. */
async function settle() {
  let last = -1
  for (let i = 0; i < 60 && sent !== last; i++) {
    last = sent
    await sleep(500)
  }
}

async function browserChecks() {
  const origin = `http://127.0.0.1:${PROXY}`
  const browser = await launch(1280, 800)
  try {
    const page = await newPage(browser, 1280, 800, '')
    // What the page itself downloaded, as Chromium counts it (encoded bytes, without the worker's
    // own install downloads, which the proxy's count has).
    let pageBytes = 0
    browser.on((m) => m.method === 'Network.loadingFinished' && (pageBytes += Number((m.params as { encodedDataLength?: number }).encodedDataLength ?? 0)))
    await page.send('Network.enable')
    sent = 0
    await page.send('Page.navigate', { url: `${origin}/` })
    await boot(page)
    await page.waitFor(`(async () => (await caches.keys()).some((k) => k.startsWith('mvlos-shell-')) && !!(await navigator.serviceWorker.getRegistration())?.active)()`, 30_000)
    await settle()
    const cold = sent
    console.log(`cold first load, worker installed: ${(cold / 1024).toFixed(0)} KB sent by the server; the page's own requests (CDP encodedDataLength): ${(pageBytes / 1024).toFixed(0)} KB`)
    if (MEASURE) return
    check('desktop boots online without errors', () => assert.deepEqual(page.errors, []))

    const first = await cached(page)
    const shell = Object.keys(first).find((k) => k.startsWith('mvlos-shell-'))
    check('the worker installed with the whole precache', () => {
      assert.ok(shell)
      for (const f of precache) assert.ok(first[shell!].includes(f), `${f} missing`)
    })

    // A game opened once online is kept for offline (the runtime cache).
    await page.send('Page.navigate', { url: `${origin}/play/gladiator` })
    await page.waitFor(`!!document.querySelector('.games-play [class*="gl-"]')`, 30_000)
    await settle()
    const used = await cached(page)
    check('Gladiator, opened once, is cached on first use (script, CSS and its font)', () => {
      const runtime = used['mvlos-runtime'] ?? []
      assert.ok(runtime.some((f) => /\/assets\/Gladiator-[^/]*\.js$/.test(f)), 'script')
      assert.ok(runtime.some((f) => /\/assets\/Gladiator-[^/]*\.css$/.test(f)), 'CSS')
      assert.ok(runtime.some((f) => /\/assets\/cinzel-latin-[^/]*\.woff2$/.test(f)), 'Cinzel')
    })

    // A stalled network (the server never answers): the cached page after the worker's 2.5 s.
    stall(true)
    await page.eval(`window.__before = 1`)
    const t0 = Date.now()
    void page.send('Page.navigate', { url: `${origin}/` }).catch(() => {})
    await page.waitFor(`!window.__before && document.readyState !== 'loading' && !!document.getElementById('root')`, 20_000)
    const took = Date.now() - t0
    console.log(`stalled network: the page came after ${took} ms`)
    check('stalled network: the cached page after about 2.5 s', () => assert.ok(took >= 2000 && took < 8000, `${took} ms`))
    stall(false)

    // Offline: the page's network off, and the server gone. Gladiator was never opened online.
    await page.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 })
    await stopProxy()
    page.errors.length = 0
    await page.send('Page.navigate', { url: `${origin}/` })
    await boot(page)
    check('offline: the desktop boots', () => assert.ok(true))
    await page.send('Page.navigate', { url: `${origin}/play/gladiator` })
    await page.waitFor(`!!document.querySelector('.games-play [class*="gl-"]')`, 30_000)
    check('offline: Gladiator, used before, opens from the cache', () => assert.ok(true))

    // A game whose code isn't in the caches (cleared, or not saved yet) fails in its own window.
    await page.eval(`(async () => {
      for (const k of await caches.keys()) {
        const c = await caches.open(k)
        for (const r of await c.keys()) if (/EmpiresAtWar-/.test(r.url)) await c.delete(r)
      }
    })()`)
    // The install's downloads also sit in the browser's HTTP cache (immutable for a year).
    await page.send('Network.clearBrowserCache')
    await page.send('Page.navigate', { url: `${origin}/play/empires` })
    await page.waitFor(`!!document.querySelector('.games-play [role="alert"]')`, 30_000)
    const msg = await page.eval<string>(`document.querySelector('.games-play [role="alert"]').innerText`)
    check('offline: Empires At War, its code missing, says it can\'t load (no white page)', () => {
      assert.match(msg, /Empires At War couldn't load/)
      assert.match(msg, /offline/)
      assert.ok(msg.includes('Reload'))
    })

    // Back online: Reload (never a retry in place, which can mount the game without its stylesheet)
    // brings the game back, styled.
    await startProxy()
    await page.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 })
    await page.waitFor(`navigator.onLine`, 10_000)
    await page.clickText('.games-play [role="alert"] button', 'Reload')
    const recovered = `(async () => !document.querySelector('.games-play [role="alert"]') && [...document.styleSheets].some((sh) => /EmpiresAtWar-[^/]*\\.css$/.test(sh.href ?? '') && sh.cssRules.length > 0))()`
    await page.waitFor(recovered, 60_000)
    check('back online, Reload opens the game that could not load, with its styles', () => assert.ok(true))
  } finally {
    await browser.close()
  }
}

async function upgradeCheck(from: string) {
  const origin = `http://127.0.0.1:${PROXY}`
  const oldSw = readFileSync(join(from, 'dist/sw.js'), 'utf8')
  const oldPrecache: string[] = JSON.parse(/const PRECACHE = (\[.*?\])\n/.exec(oldSw)?.[1] ?? '[]')
  await stopServer()
  await startServer(from)
  const browser = await launch(1280, 800)
  try {
    const page = await newPage(browser, 1280, 800, '')
    await page.send('Page.navigate', { url: `${origin}/` })
    await boot(page)
    await page.waitFor(`(async () => (await caches.keys()).some((k) => k.startsWith('mvlos-shell-')) && !!(await navigator.serviceWorker.getRegistration())?.active && !!navigator.serviceWorker.controller)()`, 30_000)
    // Gladiator used once on the old build (older builds precached it; newer ones cache it on use).
    await page.send('Page.navigate', { url: `${origin}/play/gladiator` })
    await page.waitFor(`!!document.querySelector('.games-play [class*="gl-"]')`, 30_000)
    await settle()
    const before = await cached(page)
    const oldShell = Object.keys(before).find((k) => k.startsWith('mvlos-shell-'))

    // The release: the new build behind the same address.
    await stopServer()
    await startServer()
    sent = 0
    asked.length = 0
    await page.eval(`navigator.serviceWorker.getRegistration().then((r) => r.update())`)
    await page.waitFor(`navigator.serviceWorker.getRegistration().then((r) => !!r.waiting)`, 60_000)
    const fetchedOnInstall = asked.filter((p) => p.startsWith('/assets/'))
    const installBytes = sent
    // As the update notification does.
    await page.eval(`navigator.serviceWorker.getRegistration().then((r) => r.waiting.postMessage('skip-waiting'))`)
    await page.waitFor(`(async () => { const k = await caches.keys(); return !k.includes(${JSON.stringify(oldShell)}) && k.some((x) => x.startsWith('mvlos-shell-')) })()`, 30_000)
    // The page reloads itself on the new worker (src/os/pwa.ts); then the desktop on it.
    await sleep(1000)
    await page.send('Page.navigate', { url: `${origin}/` })
    await boot(page)
    const after = await cached(page)
    const unchanged = precache.filter((f) => f.startsWith('/assets/') && oldPrecache.includes(f))
    const changed = precache.filter((f) => f.startsWith('/assets/') && !oldPrecache.includes(f))
    console.log(`upgrade: ${changed.length} precached files changed, ${unchanged.length} kept; the new worker's install downloaded ${(installBytes / 1024).toFixed(0)} KB`)
    check('upgrade: the new worker took over with the whole precache', () => {
      const shell = Object.keys(after).find((k) => k.startsWith('mvlos-shell-'))
      assert.ok(shell && shell !== oldShell)
      // Pages visited are kept there too (network first, the shell's cache): those may be extra.
      for (const f of precache) assert.ok(after[shell!].includes(f), `${f} missing`)
      assert.equal(Object.keys(after).filter((k) => k.startsWith('mvlos-shell-')).length, 1, 'old shell deleted')
    })
    const keptGame = Object.values(before).flat().filter((f) => /\/assets\/Gladiator-[^/]*\.js$/.test(f))
    check('upgrade: a game cached before, unchanged, is still cached (moved out of the old shell)', () => {
      const now = Object.values(after).flat()
      const built = existsSync(join(DIST, keptGame[0] ?? '/-'))
      if (built) assert.ok(now.includes(keptGame[0]), `${keptGame[0]} dropped`)
      for (const f of now.filter((f) => f.startsWith('/assets/'))) assert.ok(existsSync(join(DIST, f)), `${f} kept, but no longer built`)
    })
    check('upgrade: unchanged hashed files are reused, not downloaded again', () => {
      const again = fetchedOnInstall.filter((f) => unchanged.includes(f))
      assert.deepEqual(again, [])
      for (const f of changed) assert.ok(fetchedOnInstall.includes(f), `${f} not fetched`)
    })
    // Offline after the release: the desktop boots and a game opens, from the new shell.
    await page.send('Network.enable')
    await page.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 })
    await stopProxy()
    let booted = true
    await page.send('Page.navigate', { url: `${origin}/` })
    await boot(page).catch(() => (booted = false))
    check('upgrade, then offline: the desktop boots', () => assert.ok(booted))
    await page.send('Page.navigate', { url: `${origin}/play/gladiator` })
    let opened = true
    await page.waitFor(`!!document.querySelector('.games-play [class*="gl-"]')`, 30_000).catch(() => (opened = false))
    check('upgrade, then offline: Gladiator opens', () => assert.ok(opened))
  } finally {
    await browser.close()
  }
}

/** As the native apps: their user agent, a stalled network, and the in-page cache controls. */
async function appChecks() {
  const origin = `http://127.0.0.1:${PROXY}`
  const browser = await launch(1280, 800, ['--user-agent=Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36 MvLAgentsApp/1.0'])
  try {
    const page = await newPage(browser, 1280, 800, '')
    await page.send('Page.navigate', { url: `${origin}/agents` })
    await page.waitFor(`document.readyState === 'complete'`)
    await page.waitFor(`(async () => (await caches.keys()).some((k) => k.startsWith('mvlos-shell-')) && !!(await navigator.serviceWorker.getRegistration())?.active && !!navigator.serviceWorker.controller)()`, 30_000)
    await settle()
    const script = await page.eval<string>(`navigator.serviceWorker.getRegistration().then((r) => r.active.scriptURL)`)
    check('app: the worker is registered as /sw.js?app=1', () => assert.match(script, /\/sw\.js\?app=1$/))

    stall(true)
    await page.eval(`window.__before = 1`)
    const t0 = Date.now()
    void page.send('Page.navigate', { url: `${origin}/agents` }).catch(() => {})
    await page.waitFor(`!window.__before && document.readyState !== 'loading' && !!document.getElementById('root')`, 20_000)
    const took = Date.now() - t0
    console.log(`app, stalled network: the page came after ${took} ms`)
    check('app: the cached page at once, without waiting for the network', () => assert.ok(took < 1500, `${took} ms`))
    stall(false)

    // The cache controls, in Settings → About on the desktop.
    await page.send('Page.navigate', { url: `${origin}/?open=settings&section=about` })
    await boot(page)
    await page.waitFor(`[...document.querySelectorAll('.set-row strong')].some((e) => e.textContent === 'Clear cache & reload')`, 30_000)
    check('app: Settings → About has "Check for update & reload" and "Clear cache & reload"', () => assert.ok(true))
    const got = await page.eval<boolean>(`[...document.querySelectorAll('.set-row strong')].some((e) => e.textContent === 'Check for update & reload')`)
    check('app: "Check for update & reload" is there', () => assert.ok(got))
    // A share waiting for the Agents page must survive the clear.
    await page.eval(`caches.open('mvlos-share').then((c) => c.put('/__share/meta', new Response('{}')))`)
    await page.clickText('.set-row button', 'Clear')
    await page.waitFor(`!!document.querySelector('.dlg')`, 10_000)
    await page.eval(`window.__before = 1`)
    await page.clickText('.dlg-actions button', 'Clear & reload')
    await page.waitFor(`!window.__before && document.readyState === 'complete'`, 30_000)
    const keys = await page.eval<string[]>(`caches.keys()`)
    check('app: Clear cache & reload removed the caches and kept the share', () => {
      assert.ok(keys.includes('mvlos-share'), 'share kept')
      assert.ok(!keys.includes('mvlos-runtime'), 'runtime cache gone')
    })
    // The page registers the worker again and it caches anew.
    await page.waitFor(`(async () => (await caches.keys()).some((k) => k.startsWith('mvlos-shell-')) && !!(await navigator.serviceWorker.getRegistration())?.active)()`, 30_000)
    check('app: after the clear, the worker installs again', () => assert.ok(true))
  } finally {
    await browser.close()
  }
}

try {
  await startServer()
  if (!MEASURE) await serverChecks()
  await startProxy()
  await browserChecks()
  if (!MEASURE) {
    if (!proxy?.listening) await startProxy()
    await appChecks()
  }
  // One or more older builds, separated by ':'; each upgrade in a fresh browser.
  for (const from of MEASURE ? [] : (process.env.SW_CHECK_FROM ?? '').split(':').filter(Boolean)) {
    console.log(`-- upgrade from ${from}`)
    if (!proxy?.listening) await startProxy()
    await upgradeCheck(from)
  }
} catch (e) {
  failed++
  console.error('FAIL', e)
} finally {
  if (proxy?.listening) await stopProxy()
  await stopServer()
  rmSync(data, { recursive: true, force: true })
}
if (failed) {
  console.error(`${failed} failed`)
  process.exit(1)
}
console.log('all passed')
