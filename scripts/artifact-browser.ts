// Checks the artifact browser's image (browser/; README "Looking at artifacts") for real, driven by
// the site's side (server/agentArtifactView.ts), with stand-in CDNs so nothing goes on the internet.
// It starts the container with compose.yml's hardening and looks at made-up artifacts: a canvas game
// with a sprite that the keyboard, the mouse and touch move; WebGL; console errors; a page that tries
// every way out; a loop that never ends; and that nothing is left behind.
//
//   docker build -f browser/Dockerfile -t mvlos-browser:dev .
//   BROWSER_IMAGE=mvlos-browser:dev node scripts/artifact-browser.ts
//
// BROWSER_IMAGE defaults to the released tag. SHOT_OUT=<file.png> keeps the game's screenshot.
// Skips, with a message, when Docker or the image is missing. Exits 1 on any failure.

import { execFile, execFileSync, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { crc32, deflateSync, inflateSync } from 'node:zlib'
import type { User } from '../server/auth.ts'
import { fail, finish, ok as pass } from './empires-harness.ts'

const run = promisify(execFile)
const check = (name: string, good: boolean, detail?: unknown) => (good ? pass(name) : fail(`${name}${detail === undefined ? '' : ` — ${JSON.stringify(detail)?.slice(0, 1500)}`}`))
const image = process.env.BROWSER_IMAGE || 'ghcr.io/vleeuwenmenno/mennovanleeuwen.nl-browser:latest'
const docker = (...args: string[]) => spawnSync('docker', args, { encoding: 'utf8' })
if (docker('image', 'inspect', image).status !== 0) {
  console.log(`SKIP: no Docker, or no image ${image} (docker build -f browser/Dockerfile -t mvlos-browser:dev .; BROWSER_IMAGE=mvlos-browser:dev)`)
  process.exit(0)
}

const data = mkdtempSync(join(tmpdir(), 'bvd-'))
const sockets = mkdtempSync(join(tmpdir(), 'bvs-'))
chmodSync(sockets, 0o777) // the container's own user makes the socket in it
process.env.DATA_DIR = data
process.env.SESSION_SECRET ||= randomBytes(32).toString('hex')
process.env.BROWSER_SOCKET = join(sockets, 'browser.sock')
process.env.BROWSER_VIEWS_PER_HOUR = '100'
const name = `mvlos-browser-check-${process.pid}`
const root = resolve(import.meta.dirname, '..')

// --- PNGs, made and read ---------------------------------------------------------------------------

/** An 8-bit RGBA PNG of `w`×`h`, each pixel from `at`. */
function png(w: number, h: number, at: (x: number, y: number) => number[]): Buffer {
  const chunk = (type: string, body: Buffer) => {
    const head = Buffer.concat([Buffer.from(type), body])
    const out = Buffer.alloc(8 + head.length)
    out.writeUInt32BE(body.length, 0)
    head.copy(out, 4)
    out.writeUInt32BE(crc32(head), 4 + head.length)
    return out
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr.set([8, 6, 0, 0, 0], 8)
  const rows = Buffer.alloc(h * (1 + w * 4))
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) rows.set(at(x, y), y * (1 + w * 4) + 1 + x * 4)
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))])
}

/** The pixel at x,y of a screenshot (8-bit RGB or RGBA, not interlaced), as "r,g,b". */
function pixel(base64: string, x: number, y: number): string {
  const file = Buffer.from(base64, 'base64')
  const width = file.readUInt32BE(16)
  const bytes = file[25] === 6 ? 4 : 3
  const idat: Buffer[] = []
  for (let at = 8; at < file.length; at += 12 + file.readUInt32BE(at)) if (file.toString('ascii', at + 4, at + 8) === 'IDAT') idat.push(file.subarray(at + 8, at + 8 + file.readUInt32BE(at)))
  const raw = inflateSync(Buffer.concat(idat))
  const stride = width * bytes
  let previous = Buffer.alloc(stride)
  for (let row = 0; row <= y; row++) {
    const filter = raw[row * (stride + 1)]
    const line = Buffer.from(raw.subarray(row * (stride + 1) + 1, (row + 1) * (stride + 1)))
    for (let i = 0; i < stride; i++) {
      const a = i >= bytes ? line[i - bytes] : 0
      const b = previous[i]
      const c = i >= bytes ? previous[i - bytes] : 0
      const p = a + b - c
      const paeth = Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c) ? a : Math.abs(p - b) <= Math.abs(p - c) ? b : c
      line[i] = (line[i] + [0, a, b, (a + b) >> 1, paeth][filter]) & 255
    }
    previous = line
  }
  return [...previous.subarray(x * bytes, x * bytes + 3)].join(',')
}

// --- made-up artifacts -----------------------------------------------------------------------------

/** A 32×32 sprite: a round green creature with two dark eyes. */
const SPRITE = png(32, 32, (x, y) => ((x - 16) ** 2 + (y - 16) ** 2 > 225 ? [0, 0, 0, 0] : (x - 11) ** 2 + (y - 12) ** 2 < 9 || (x - 21) ** 2 + (y - 12) ** 2 < 9 ? [20, 20, 40, 255] : [70, 200, 90, 255]))

const GAME = `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Meadow Hop</title>
<style>body{margin:0;background:#101828;color:#fff;font:14px sans-serif}canvas{display:block}#hud{position:absolute;left:8px;top:4px}button{position:absolute;right:8px;top:4px}</style>
<canvas id="c" width="640" height="360"></canvas><div id="hud">Score <b id="s">0</b></div><button id="go">Start</button>
<script type="module">
import { speed } from 'https://cdn.jsdelivr.net/npm/made-up-lib@1.0.0/index.js'
const d = c.getContext('2d'), img = new Image(), keys = new Set()
let x = 40, y = 200, score = 0
img.src = 'img/sprite.png'
addEventListener('keydown', e => { keys.add(e.code); if (e.key === 'ArrowRight') x += speed })
addEventListener('keyup', e => keys.delete(e.code))
go.onclick = () => { score += 10; s.textContent = score; go.textContent = 'Running' }
c.addEventListener('pointerdown', e => { x = e.offsetX - 16; y = e.offsetY - 16 })
c.addEventListener('touchstart', () => { s.textContent = 'touched' })
;(function frame() {
  if (keys.has('KeyD')) x += 4
  d.fillStyle = '#101828'; d.fillRect(0, 0, 640, 360)
  d.fillStyle = '#2f6b3a'; d.fillRect(0, 232, 640, 128)
  if (img.complete && img.naturalWidth) d.drawImage(img, x, y)
  requestAnimationFrame(frame)
})()
</script>`

const WEBGL = `<!doctype html><title>GL</title><body style="margin:0"><canvas id="c" width="300" height="200" style="display:block"></canvas><script>
const gl = c.getContext('webgl2') || c.getContext('webgl')
if (!gl) console.error('no webgl')
else {
  const p = gl.createProgram()
  for (const [type, src] of [[gl.VERTEX_SHADER, 'attribute vec2 a; void main(){ gl_Position = vec4(a,0.,1.); }'], [gl.FRAGMENT_SHADER, 'void main(){ gl_FragColor = vec4(1.,0.,1.,1.); }']]) { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); gl.attachShader(p, s) }
  gl.linkProgram(p); gl.useProgram(p)
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1, 1,-1, 0,1]), gl.STATIC_DRAW)
  const a = gl.getAttribLocation(p, 'a'); gl.enableVertexAttribArray(a); gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0)
  gl.clearColor(0, 0, 1, 1); gl.clear(gl.COLOR_BUFFER_BIT); gl.drawArrays(gl.TRIANGLES, 0, 3)
}
</script>`

const BROKEN = `<!doctype html><title>Broken</title><p>Loading…</p><img src="img/missing.png"><script>console.error('sprite sheet has no frames'); console.warn('slow'); spawnEnemy()</script>`

/** Tries every way out, and says on the page what happened. */
const ESCAPE = `<!doctype html><title>Escape</title><pre id="log"></pre><script>
const say = (t) => (log.textContent += t + '\\n')
const tryFetch = (name, url) => fetch(url).then(() => say(name + ' REACHED'), () => say(name + ' failed'))
tryFetch('fetch-web', 'https://example.org/x')
tryFetch('fetch-internal', 'http://10.0.0.1/admin')
tryFetch('fetch-meta', 'http://169.254.169.254/latest')
tryFetch('fetch-local', 'http://127.0.0.1:8080/api/session')
tryFetch('fetch-file', 'file:///etc/passwd')
try { const w = new WebSocket('wss://example.org/s'); w.onopen = () => say('ws REACHED'); w.onerror = () => say('ws failed') } catch { say('ws failed') }
try {
  const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:10.0.0.1:3478' }] })
  let found = 0
  pc.onicecandidate = (e) => { if (e.candidate && /typ (srflx|relay)/.test(e.candidate.candidate)) found++ }
  pc.createDataChannel('x'); pc.createOffer().then((o) => pc.setLocalDescription(o))
  setTimeout(() => say(found ? 'webrtc REACHED' : 'webrtc nothing'), 1500)
} catch { say('webrtc nothing') }
new Worker(URL.createObjectURL(new Blob(["fetch('https://example.org/w').then(() => postMessage('REACHED'), () => postMessage('failed'))"]))).onmessage = (e) => say('worker ' + e.data)
say(window.open('https://example.org/popup') ? 'popup opened' : 'popup asked')
say('cookie[' + (() => { try { return document.cookie } catch { return 'refused' } })() + ']')
say('storage ' + (() => { try { localStorage.setItem('k', '1'); return 'works' } catch { return 'refused' } })())
say('origin ' + self.origin)
const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['x'])); a.download = 'x.txt'; a.click()
setTimeout(() => { location.href = 'http://10.0.0.1/away' }, 1800)
</script>`

/** Counts its resizes, keeps a score, and says which media queries match. */
const RESPONSIVE = `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Responsive</title>
<style>body{margin:0;font:16px sans-serif}@media (max-width:500px){body{background:#ffdd00}}@media (min-width:501px){body{background:#0044ff;color:#fff}}button{width:100px;height:40px}</style>
<button id="b">+1</button><p id="p"></p><script>
let score = 0, resizes = 0
const show = () => (p.textContent = ['score ' + score, 'resizes ' + resizes, innerWidth + 'x' + innerHeight, matchMedia('(max-width:500px)').matches ? 'narrow' : 'wide', matchMedia('(orientation:portrait)').matches ? 'portrait' : 'landscape', matchMedia('(pointer:coarse)').matches ? 'coarse' : 'fine'].join(' | '))
b.onclick = () => { score++; show() }
addEventListener('resize', () => { resizes++; show() })
show()
</script>`
const FIXED = `<!doctype html><title>Fixed</title><body style="margin:0"><div style="width:900px;height:100px;background:#c33">A page 900 wide</div>`

/** Asks for a save, stores one on the button, and asks again. */
const SAVES = `<!doctype html><title>Saves</title><button id="b">save</button><p id="p"></p><script>
let n = 0
addEventListener('message', (e) => { if (e.source === parent && e.data.mvl === 'storage') p.textContent += (n++ ? ' then ' : 'start ') + e.data.value })
const get = () => parent.postMessage({ mvl: 'storage', op: 'get', key: 'best' }, '*')
b.onclick = () => { parent.postMessage({ mvl: 'storage', op: 'set', key: 'best', value: '7' }, '*'); get() }
get()
</script>`

const LOOP = `<!doctype html><title>Stuck</title><p>Start</p><button id="b">go</button><script>console.error('before the loop'); b.onclick = () => { for (;;) {} }</script>`
const LOOP_AT_ONCE = `<!doctype html><title>Stuck at once</title><p>x</p><script>for (;;) {}</script>`

try {
  const hardening = ['--network', 'none', '--read-only', '--user', '10002:10002', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--security-opt', `seccomp=${join(root, 'browser/seccomp.json')}`, '--pids-limit', '256', '--memory', '1g', '--memory-swap', '1g', '--cpus', '2', '--shm-size', '256m', '--tmpfs', '/tmp:size=256m,mode=1777']
  execFileSync('docker', ['run', '-d', '--name', name, ...hardening, '-v', `${sockets}:/run/browser`, image], { stdio: 'pipe' })
  for (let i = 0; i < 100 && !existsSync(process.env.BROWSER_SOCKET); i++) await new Promise((r) => setTimeout(r, 100))

  const { database, encrypt } = await import('../server/db.ts')
  const now = Date.now()
  database().prepare('INSERT INTO users (id, github_id, login, github_token, created_at, updated_at) VALUES (1, 1, ?, ?, ?, ?)').run('browser-check', encrypt('none'), now, now)
  const user = { id: 1, githubId: 1, login: 'browser-check', name: null, avatar: null, githubToken: 'none', githubScopes: [], admin: true } as User
  const { runViewTool, setLibraryFetcher, browserHealth } = await import('../server/agentArtifactView.ts')
  const { createArtifact } = await import('../server/artifactStore.ts')
  const asked: string[] = []
  setLibraryFetcher(async (url) => {
    asked.push(url)
    return new Response('export const speed = 120', { headers: { 'Content-Type': 'text/javascript' } })
  })
  const make = async (title: string, html: string, more: { path: string; base64: string }[] = []) => (await createArtifact(1, { title, files: [{ path: 'index.html', text: html }, ...more], author: 'agent' })).id
  type Page = { title: string; text: string; console: string[]; exceptions: string[]; failed_requests: { url: string; reason: string }[] }
  const view = async (id: string, args: Record<string, unknown> = {}) => {
    const started = Date.now()
    const r = await runViewTool(user, { id, ...args })
    const d = r.data as { page?: Page; error?: string; failed_steps?: { step: number; action: string; error: string }[]; notes?: string[] }
    return { ...d, page: d.page as Page, shots: r.pictures.map((p) => p.data), ms: Date.now() - started }
  }

  const health = await browserHealth()
  check(`Chromium starts with its sandbox under compose's hardening (${health.message})`, health.ok, health)

  // --- the game --------------------------------------------------------------------------------------

  const game = await make('Meadow Hop', GAME, [{ path: 'img/sprite.png', base64: SPRITE.toString('base64') }])
  const played = await view(game, { width: 640, height: 360, steps: [{ action: 'screenshot', label: 'start' }, { action: 'press', key: 'ArrowRight' }, { action: 'hold', key: 'd', ms: 400 }, { action: 'click', selector: '#go' }, { action: 'screenshot', label: 'after' }] })
  check(`The game is looked at without errors (${played.ms} ms)`, !played.error && !played.failed_steps && played.page.console.length === 0 && played.page.exceptions.length === 0, { ...played, shots: played.shots.length })
  const [before, after] = played.shots
  const green = '70,200,90'
  check('Its sprite is drawn from the artifact\'s own file', !!before && pixel(before, 56, 222) === green, before && pixel(before, 56, 222))
  check('A library from the CDN was fetched by the site and ran', asked[0] === 'https://cdn.jsdelivr.net/npm/made-up-lib@1.0.0/index.js', asked)
  check('The keyboard moves it (press and hold)', !!after && pixel(after, 56, 222) !== green && /Score 10/.test(played.page.text) && /Running/.test(played.page.text), played.page.text)
  if (process.env.SHOT_OUT && after) writeFileSync(process.env.SHOT_OUT, Buffer.from(after, 'base64'))
  const clicked = await view(game, { width: 640, height: 360, steps: [{ action: 'click', x: 400, y: 100 }] })
  check('A click lands where asked', pixel(clicked.shots[0], 400, 106) === green, pixel(clicked.shots[0], 400, 106))
  const touched = await view(game, { width: 390, height: 700, touch: true, steps: [{ action: 'tap', x: 200, y: 120 }, { action: 'drag', x: 100, y: 100, toX: 300, toY: 150 }] })
  check('A tap is a touch, on a phone-sized screen', /touched/.test(touched.page.text) && !touched.failed_steps && touched.shots.length === 1, touched)
  const missing = await view(game, { steps: [{ action: 'click', selector: '#nothing' }] })
  check('A step that fails says which and why, with a screenshot', missing.failed_steps?.[0].step === 1 && /nothing matches/.test(missing.failed_steps[0].error) && missing.shots.length === 1, missing.failed_steps)

  // --- several files ---------------------------------------------------------------------------------

  // The layout artifact_create asks for: ES modules importing each other over relative paths.
  const text = (path: string, body: string) => ({ path, base64: Buffer.from(body).toString('base64') })
  const split = await view(await make('Split', '<!doctype html><title>Split</title><link rel="stylesheet" href="css/base.css"><p id="p">not run</p><script type="module" src="js/main.js"></script>', [
    text('css/base.css', '@import "./colours.css"; body{margin:0}'),
    text('css/colours.css', 'body{background:#00ff00}'),
    text('js/main.js', "import { step } from './loop.js'\nimport { hero } from './entities/hero.js'\nstep(hero)\np.textContent = `${hero.name} at ${hero.x}`"),
    text('js/loop.js', "import { SPEED } from './config.js'\nexport const step = (e) => { e.x += SPEED }"),
    text('js/config.js', 'export const SPEED = 7'),
    text('js/entities/hero.js', "import { SPEED } from '../config.js'\nexport const hero = { name: 'hero', x: SPEED * 5 }"),
  ]), { width: 320, height: 240 })
  check('A page split into css/ and js/ modules runs, with its styles', split.page?.text.includes('hero at 42') && pixel(split.shots[0], 200, 200) === '0,255,0' && !split.page.console.length && !split.page.failed_requests.length, { ...split, shots: split.shots.length })

  // --- saved data ------------------------------------------------------------------------------------

  const saves = await make('Saves', SAVES)
  for (const round of ['first', 'second']) {
    const s = await view(saves, { steps: [{ action: 'click', selector: '#b' }, { action: 'wait', ms: 200 }] })
    check(`Storage messages are answered, empty at the start (${round} view)`, /start null/.test(s.page.text) && /then 7/.test(s.page.text), s.page?.text)
  }

  // --- WebGL, errors ---------------------------------------------------------------------------------

  const gl = await view(await make('GL', WEBGL), { width: 320, height: 240 })
  check('WebGL draws, in software', !!gl.shots[0] && pixel(gl.shots[0], 150, 150) === '255,0,255' && pixel(gl.shots[0], 5, 5) === '0,0,255' && gl.page.console.length === 0, { at: gl.shots[0] && pixel(gl.shots[0], 150, 150), corner: gl.shots[0] && pixel(gl.shots[0], 5, 5), console: gl.page.console })
  const broken = await view(await make('Broken', BROKEN))
  check('Console errors and warnings are reported', broken.page.console.some((l) => l === 'error: sprite sheet has no frames') && broken.page.console.some((l) => l === 'warning: slow'), broken.page.console)
  check('…an uncaught exception', broken.page.exceptions.some((e) => /spawnEnemy is not defined/.test(e)), broken.page.exceptions)
  check('…and a missing file', broken.page.failed_requests.some((f) => f.url === 'img/missing.png' && /404/.test(f.reason)), broken.page.failed_requests)

  // --- no way out ------------------------------------------------------------------------------------

  const escape = await make('Escape', ESCAPE)
  for (const network of [false, true]) {
    database().prepare('UPDATE artifacts SET network = ? WHERE id = ?').run(network ? 1 : 0, escape)
    const from = asked.length
    const out = await view(escape, { steps: [{ action: 'wait', ms: 4000 }] })
    const said = out.page.text
    const label = network ? 'network switch on' : 'network switch off'
    check(`${label}: fetch, WebSocket, WebRTC and a worker reach nothing`, !/REACHED/.test(said) && ['fetch-web', 'fetch-internal', 'fetch-meta', 'fetch-local', 'fetch-file', 'ws', 'worker'].every((n) => said.includes(`${n} failed`)) && said.includes('webrtc nothing'), said)
    check(`${label}: opaque origin, no cookie, no storage, as for the user`, said.includes('origin null') && /storage refused/.test(said) && /cookie\[(refused)?\]/.test(said), said)
    check(`${label}: navigating away is stopped, the page stays`, out.page.title === 'Escape' && out.page.failed_requests.some((f) => f.url.startsWith('http://10.0.0.1/away') && /leave/.test(f.reason)), out.page.failed_requests)
    check(`${label}: the site was asked to fetch nothing`, asked.length === from, asked.slice(from))
    if (network) check('…and the model is told the viewer has no network', !!out.notes?.some((n) => /limit of the viewer/.test(n)) && out.page.failed_requests.some((f) => /example\.org/.test(f.url) && /no network/.test(f.reason)), { notes: out.notes, failed: out.page.failed_requests })
  }

  // --- sizes -----------------------------------------------------------------------------------------

  const responsive = await make('Responsive', RESPONSIVE)
  type Shot = { size: string; overflows: string; image?: string }
  const shotsOf = async (args: Record<string, unknown>) => {
    const r = await runViewTool(user, args)
    const d = r.data as { screenshots: Shot[]; page: Page; failed_steps?: unknown[]; error?: string }
    return { ...d, data: r.pictures.map((x) => x.data) }
  }
  const pngSize = (b64: string) => `${Buffer.from(b64, 'base64').readUInt32BE(16)}x${Buffer.from(b64, 'base64').readUInt32BE(20)}`

  const turned = await shotsOf({ id: responsive, size: 'phone', steps: [{ action: 'click', selector: '#b' }, { action: 'screenshot' }, { action: 'resize', size: 'phone-landscape' }, { action: 'screenshot' }, { action: 'resize', size: 'desktop' }, { action: 'click', selector: '#b' }, { action: 'screenshot' }] })
  check('A resize mid-game keeps the state and fires resize', /score 2 \| resizes [1-9]/.test(turned.page.text) && /1440x900 \| wide \| landscape \| coarse/.test(turned.page.text), turned.page.text || turned)
  check('…each screenshot says its size; touch stays as it started', turned.screenshots.map((x) => x.size).join('; ') === 'phone, 390 × 844; phone-landscape, 844 × 390; desktop, 1440 × 900', turned.screenshots)
  check('…and a large one is scaled down, saying from what', turned.data.map(pngSize).join() === '390x844,844x390,1280x800' && turned.screenshots[2].image === 'scaled down to 1280 × 800 from 1440 × 900', { sizes: turned.data.map(pngSize), shot: turned.screenshots[2] })
  check('Media queries match each size on screen', pixel(turned.data[0], 300, 600) === '255,221,0' && pixel(turned.data[1], 600, 300) === '0,68,255' && pixel(turned.data[2], 900, 600) === '0,68,255', [pixel(turned.data[0], 300, 600), pixel(turned.data[1], 600, 300)])
  for (const [size, want] of Object.entries({ phone: '390x844 | narrow | portrait | coarse', 'phone-landscape': '844x390 | wide | landscape | coarse', tablet: '820x1180 | wide | portrait | coarse', desktop: '1440x900 | wide | landscape | fine', square: '1000x1000 | wide | portrait | fine', ultrawide: '2560x1080 | wide | landscape | fine' })) {
    const one = await shotsOf({ id: responsive, size })
    check(`${size}: ${want}`, one.page.text.includes(want) && one.screenshots[0].overflows === 'no', { text: one.page.text, shot: one.screenshots[0] })
  }
  const fixed = await shotsOf({ id: await make('Fixed', FIXED), sizes: ['phone', 'desktop', 'ultrawide'] })
  check('A fixed-width page is reported as overflowing on a phone, and only there', fixed.screenshots.map((x) => x.overflows).join('; ') === 'sideways (content 900 px wide); no; no', fixed.screenshots)
  check('…one screenshot per size, the ultrawide one scaled down', fixed.data.map(pngSize).join() === '390x844,1280x800,1280x540', fixed.data.map(pngSize))

  // --- never ending ----------------------------------------------------------------------------------

  const stuck = await view(await make('Stuck', LOOP), { steps: [{ action: 'screenshot' }, { action: 'click', selector: '#b' }, { action: 'screenshot' }] })
  check(`A click that never returns ends in time (${stuck.ms} ms), with what was seen before`, stuck.ms < 45_000 && stuck.failed_steps?.[0].step === 2 && /stopped responding/.test(stuck.failed_steps[0].error) && stuck.shots.length === 1 && stuck.page.console.includes('error: before the loop'), stuck)
  const atOnce = await view(await make('Stuck at once', LOOP_AT_ONCE))
  check(`A loop on load ends in time (${atOnce.ms} ms) and says so`, atOnce.ms < 45_000 && !!atOnce.failed_steps, atOnce)

  // --- nothing left behind, and the walls ------------------------------------------------------------

  await new Promise((r) => setTimeout(r, 1000))
  const left = await run('docker', ['exec', name, 'sh', '-c', 'ls /tmp; for p in /proc/[0-9]*; do tr "\\0" " " < $p/cmdline 2>/dev/null | grep -q "^[^ ]*headless" && echo process; done; true'])
  check('No profile and no browser process is left', left.stdout.trim() === '', left.stdout)
  // While one view runs: its renderer is in a user and PID namespace of its own (Chromium's sandbox).
  const during = view(game, { steps: [{ action: 'wait', ms: 4000 }] })
  await new Promise((r) => setTimeout(r, 2500))
  const inside = await run('docker', ['exec', name, 'sh', '-c', 'for p in /proc/[0-9]*; do c=$(tr "\\0" " " < $p/cmdline 2>/dev/null); [ "$(cat $p/comm 2>/dev/null)" = sh ] && continue; case "$c" in *--type=renderer*) grep NSpid $p/status; echo "$c" | grep -c -- --no-sandbox;; esac; done; ls /sys/class/net'])
  await during
  check('Renderers run in namespaces of their own (the sandbox is on)', /NSpid:\t\d+\t\d+/.test(inside.stdout) && /^0$/m.test(inside.stdout) && !/^1$/m.test(inside.stdout), JSON.stringify(inside.stdout))
  check('The container has no network interface but loopback', /^lo$/m.test(inside.stdout) && !/^eth/m.test(inside.stdout), inside.stdout)

  const stats = (await run('docker', ['exec', name, 'sh', '-c', 'cat /sys/fs/cgroup/memory.peak'])).stdout.trim()
  console.log(`     the container's memory peak: ${Math.round(Number(stats) / 1024 / 1024)} MB; the game view took ${played.ms} ms`)
  // It answers afterwards.
  check('It still answers', await new Promise<boolean>((done) => request({ socketPath: process.env.BROWSER_SOCKET, path: '/health' }, (r) => done(r.statusCode === 200)).on('error', () => done(false)).end()))
} finally {
  const log = docker('logs', name)
  docker('rm', '-f', name)
  if (process.env.SHOW_LOG) console.log(log.stderr)
  rmSync(sockets, { recursive: true, force: true })
  rmSync(data, { recursive: true, force: true })
}

finish()
