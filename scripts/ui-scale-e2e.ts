// Full-app scale and local widget-layout regressions. Muted, isolated Chromium profiles and scratch account.
// pnpm check:ui-scale (PORT overrides the isolated dev server port).
import { isDeepStrictEqual } from 'node:util'
import { randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'

const WT = process.env.WT ?? process.cwd()
const PORT = Number(process.env.PORT ?? 5287)
const data = mkdtempSync('/tmp/mvlos-ui-scale-')
process.env.DATA_DIR = data
const { database, encrypt, sha256 } = await import(`${WT}/server/db.ts`)
const { launch, newPage, sleep } = await import(`${WT}/scripts/perf/cdp.ts`)

let failed = 0
const check = (what: string, ok: boolean, extra?: unknown) => {
  console.log(ok ? 'PASS' : 'FAIL', what, ok || extra === undefined ? '' : JSON.stringify(extra))
  if (!ok) failed++
}

const now = Date.now()
const sid = randomBytes(24).toString('hex')
const login = 'ui-scale-check'
database().prepare('INSERT INTO users (id, github_id, login, github_token, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(1, 1, login, encrypt('none'), now, now)
database().prepare('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(sha256(sid), 1, now, now + 86400_000)
const sid2 = randomBytes(24).toString('hex')
database().prepare('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(sha256(sid2), 1, now, now + 86400_000)

const vite = spawn(`${WT}/node_modules/.bin/vite`, ['--port', String(PORT), '--strictPort'], {
  cwd: WT,
  env: { ...process.env, DATA_DIR: data, GITHUB_CLIENT_ID: 'x', GITHUB_CLIENT_SECRET: 'x', ADMIN_USERS: 'nobody', MC_WATCH: 'off' },
  stdio: ['ignore', 'pipe', 'pipe'],
})
// Stopped with the script, however it ends.
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGPIPE'] as const) process.on(sig, () => (vite.kill(), process.exit(1)))
let log = ''
vite.stdout.on('data', (d) => (log += d))
vite.stderr.on('data', (d) => (log += d))
const origin = `http://127.0.0.1:${PORT}`
for (let i = 0; i < 150 && !log.includes('ready') && vite.exitCode === null; i++) await sleep(200)
if (!log.includes('ready') || vite.exitCode !== null) throw new Error(`vite did not start:\n${log}`)

// Every save a page sends, by key.
const COUNT_PUTS = `(() => {
  const real = window.fetch.bind(window)
  window.__puts = {}
  window.__priorityWrites = 0
  const setItem = Storage.prototype.setItem
  Storage.prototype.setItem = function(key, value) {
    if (key.endsWith('.widgets.layoutPriority')) window.__priorityWrites++
    return setItem.call(this, key, value)
  }
  window.fetch = (input, init) => {
    const url = typeof input === 'string' ? input : input.url
    if ((init?.method ?? 'GET').toUpperCase() === 'PUT' && url.includes('/api/state/')) {
      const k = decodeURIComponent(url.split('/api/state/')[1])
      window.__puts[k] = (window.__puts[k] ?? 0) + 1
    }
    return real(input, init)
  }
})()`

type P = Awaited<ReturnType<typeof newPage>>
const browsers: { close: () => Promise<void> }[] = []
const pages: P[] = []
async function browser(signedIn: string | null, w = 1400, h = 900): Promise<P> {
  const b = await launch(w, h)
  browsers.push(b)
  const page = await newPage(b, w, h, COUNT_PUTS)
  if (signedIn) for (const [name, value] of [['mvlos_sid', signedIn], ['mvlos_login', login], ['mvlos_uid', '1']]) await page.send('Network.setCookie', { name, value, url: origin })
  pages.push(page)
  return page
}
async function load(page: P) {
  await page.send('Page.navigate', { url: origin + '/' })
  await page.waitFor(`!!document.querySelector('.desktop') && !document.querySelector('[class^="boot"], [class*=" boot"]')`, 90_000)
  await page.waitFor(`!document.querySelector('.boot')`, 30_000)
  await sleep(2500)
}
const api = async (key: string, value?: unknown) => {
  const state = await fetch(origin + '/api/state', { headers: { Cookie: `mvlos_sid=${sid2}`, 'X-MvL-Account': '1' } }).then(async r => { if (!r.ok) throw new Error('state read: ' + r.status); return r.json() })
  if (key === 'widgets:placed' && state['widgets:state:v2']?.value?.schema === 2) {
    const envelope = state['widgets:state:v2'].value
    if (value === undefined) return envelope.placements
    key = 'widgets:state:v2'; value = { ...envelope, placements: value }
  }
  if (value === undefined) return state[key]?.value
  const response = await fetch(origin + '/api/state/' + key, { method: 'PUT', headers: { Cookie: `mvlos_sid=${sid2}`, Origin: origin, 'Content-Type': 'application/json', 'X-MvL-Account': '1' }, body: JSON.stringify({ value, base: state[key]?.updatedAt ?? 0 }) })
  if (!response.ok) throw new Error(`seed ${key}: ${response.status} ${await response.text()}`)
}
const places = Object.fromEntries([100, 850, 1550].map((x, i) => [`scale${i}`, { id: `scale${i}`, kind: 'status', x, y: 140, w: 240, h: 180, vw: 1920, vh: 1080, phone: false, at: now }]))
const set = { places, removed: '' }
const widgets = (p: P) => p.eval<{ pid: number; x: number; y: number; w: number; h: number }[]>(`[...document.querySelectorAll('.window[data-app="widget"]')].map(e => { const r = e.getBoundingClientRect(); return { pid: Number(e.dataset.pid), x: r.x, y: r.y, w: r.width, h: r.height } })`)
const intersects = (a: { x: number; y: number; w: number; h: number }, b: typeof a) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y
const nonoverlap = (items: Awaited<ReturnType<typeof widgets>>) => items.every((a, i) => items.every((b, j) => i === j || !intersects(a, b)))
async function resize(p: P, width: number, height: number) {
  await p.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
  await sleep(600)
}
async function scale(p: P, value: number) {
  await p.eval(`import('/src/os/uiScale.ts').then(m => m.uiScalePref.set(${value}))`)
  await sleep(600)
}
async function instrument(p: P) {
  await p.eval(`(async () => {
    window.__saves = { widgets: 0, windows: 0 }
    for (const [name, store] of [['widgets', (await import('/src/os/widgetPlaces.ts')).widgetPlaces], ['windows', (await import('/src/os/wm.tsx')).layoutStore()]]) {
      const original = store.set
      store.set = (...args) => { window.__saves[name]++; return original(...args) }
    }
    window.__puts = {}
  })()`)
}
async function quiet(p: P, label: string) {
  await sleep(1500)
  const r = await p.eval<{ saves: { widgets: number; windows: number }; puts: Record<string, number> }>(`({ saves: window.__saves, puts: window.__puts })`)
  check(label + ': zero store saves and sync PUTs', r.saves.widgets === 0 && r.saves.windows === 0 && !r.puts['widgets:state:v2'] && !r.puts['windows:desktop'], r)
}
const clearCounts = (p: P) => p.eval(`(window.__saves = { widgets: 0, windows: 0 }, window.__puts = {}, 0)`)
async function drag(p: P, pid: number, dx: number, dy: number, edge = false) {
  const at = await p.eval<{ x: number; y: number }>(`(() => { const e = document.querySelector('[data-pid="${pid}"] ${edge ? '.rz-e' : '.note-grip'}'); const r = e.getBoundingClientRect(); const x = r.x + r.width / 2, y = r.y + r.height / 2; if (document.elementFromPoint(x, y)?.closest('.window') !== e.closest('.window')) throw new Error('drag grip covered'); return { x, y } })()`)
  await p.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y })
  await p.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: at.x, y: at.y, button: 'left', buttons: 1, clickCount: 1 })
  for (let i = 1; i <= 8; i++) {
    await p.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x + dx * i / 8, y: at.y + dy * i / 8, button: 'left', buttons: 1 })
    await sleep(30)
  }
  await p.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: at.x + dx, y: at.y + dy, button: 'left', buttons: 0, clickCount: 1 })
  await sleep(1600)
}
try {
  await api('windows:desktop', [])
  await api('widgets:placed', set)
  const A = await browser(sid, 1920, 1080)
  const B = await browser(sid, 1920, 1080)
  await load(A); await load(B)
  await A.waitFor(`document.querySelectorAll('[data-app="widget"]').length === 3`)
  await B.waitFor(`document.querySelectorAll('[data-app="widget"]').length === 3`)
  await instrument(A); await instrument(B)
  const big = await widgets(B)
  check('large screen has separated widgets', nonoverlap(big), big)
  await resize(A, 900, 700)
  const small = await widgets(A)
  check('small screen avoids widget collisions using rendered bounds', nonoverlap(small), small)
  await quiet(A, 'viewport resize')
  await resize(A, 1280, 800)
  await scale(A, 2)
  check('200% remains a desktop', await A.eval(`!matchMedia('(max-width: 719px)').matches && document.querySelector('.workspaces') !== null`))
  const high = await widgets(A)
  check('high scale keeps widgets horizontally reachable with vertical overflow', high.every(r => r.x >= 0 && r.y >= 0 && r.x + r.w <= 1281), high)
  check('high scale separates widgets when room is available', nonoverlap(high), high)
  await quiet(A, 'scale change')
  check('other device display unchanged', JSON.stringify(await widgets(B)) === JSON.stringify(big))
  await quiet(B, 'other device')
  check('canonical synced placement unchanged by fitting', JSON.stringify(await api('widgets:placed')) === JSON.stringify(set))
  await scale(A, 1); await resize(A, 1920, 1080)
  check('large screen layout restored exactly', JSON.stringify(await widgets(A)) === JSON.stringify(big), await widgets(A))

  // A remote move deliberately collides with a neighbour; showing it must not write back.
  const remote = structuredClone(set)
  remote.places.scale1.x = 130
  remote.places.scale1.at += 100
  await api('widgets:placed', remote)
  await A.eval(`import('/src/os/synced.ts').then(m => m.pullAll())`)
  await sleep(1000)
  check('remote update locally separated', nonoverlap(await widgets(A)), await widgets(A))
  await quiet(A, 'remote update')
  await A.eval(`import('/src/os/widgetLayoutPrefs.ts').then(m => m.avoidWidgetOverlap.set(false))`)
  await sleep(500)
  check('per-device toggle permits intentional overlap', !nonoverlap(await widgets(A)))
  await quiet(A, 'local preference toggle')
  await A.eval(`import('/src/os/widgetLayoutPrefs.ts').then(m => m.avoidWidgetOverlap.set(true))`)
  await sleep(500)
  check('turning avoidance back on separates widgets', nonoverlap(await widgets(A)))

  await resize(A, 1280, 800); await scale(A, 2)
  const beforeDrag = await api('widgets:placed')
  const target = (await widgets(A))[0]
  await drag(A, target.pid, 24, 36)
  const afterDrag = await api('widgets:placed')
  const changed = Object.keys(afterDrag.places).filter(k => !isDeepStrictEqual(afterDrag.places[k], beforeDrag.places[k]))
  check('manual drag saves only the moved widget', changed.length === 1 && changed[0] === 'scale0', changed)
  check('high-scale desktop persists explicit screen class', afterDrag.places.scale0.phone === false && afterDrag.places.scale0.vw === 640, afterDrag.places.scale0)
  // Disable collision projection to isolate restoration of the canonical high-scale geometry.
  await A.eval(`import('/src/os/widgetLayoutPrefs.ts').then(m => m.avoidWidgetOverlap.set(false))`)
  await sleep(500)
  const moved = await widgets(A)
  await load(A)
  check('high-scale saved position survives reload', JSON.stringify({ ...(await widgets(A))[0], pid: 0 }) === JSON.stringify({ ...moved[0], pid: 0 }), { before: moved, after: await widgets(A) })
  await instrument(A); await quiet(A, 'high-scale reload')
  const fit = await A.eval(`import('/src/os/wm.tsx').then(m => ({ desktop: m.fitNote({ x: 100, y: 450, w: 240, h: 180 }, 640, 400, false), phone: m.fitNote({ x: 100, y: 450, w: 240, h: 180 }, 640, 400, true) }))`)
  // Phones have fixed home pages now (no scrolling down): a phone note is kept on its page, above the dock.
  check('note fitting uses actual phone state', fit.desktop.y + fit.desktop.h <= 400 && fit.phone.y >= 44 && fit.phone.y + fit.phone.h <= 400 - 100, fit)
  const classes = await A.eval(`import('/src/os/widgetPlaces.ts').then(m => {
    const p = { id: 'x', kind: 'status', x: 0, y: 0, w: 240, h: 180, vw: 640, vh: 400, at: 0 }
    return [m.placedOnPhone(p), m.placedOnPhone({ ...p, phone: false }), m.wins({ ...p, phone: false }, { ...p, vw: 700, phone: true }), m.normalizeSet({ places: { x: { ...p, phone: false } }, removed: '' }).places.x.phone]
  })`)
  check('legacy classification and desktop merge preference retained', JSON.stringify(classes) === '[true,false,true,false]', classes)

  // A real sticky's measured content is taller than its saved box; resizing persists only it.
  await scale(A, 1); await resize(A, 1920, 1080)
  const note = { id: 'scale-note', text: '# Tall note\n' + 'Line of test content.\n'.repeat(14), color: 'yellow', tilt: 4.5, created: now, updated: now }
  await api('notes', [note])
  const withNote = await api('widgets:placed')
  withNote.places['scale-note'] = { id: 'scale-note', kind: 'sticky', x: 100, y: 140, w: 260, h: 100, vw: 1920, vh: 1080, phone: false, at: now + 200 }
  await api('widgets:placed', withNote)
  await A.eval(`import('/src/os/widgetLayoutPrefs.ts').then(m => m.avoidWidgetOverlap.set(true))`)
  await A.eval(`import('/src/os/synced.ts').then(m => m.pullAll())`)
  await A.waitFor(`!!document.querySelector('.window.widget-sticky')`)
  await sleep(1000)
  check('tall slanted note uses rendered size for collision bounds', nonoverlap(await widgets(A)) && await A.eval(`document.querySelector('.window.widget-sticky').offsetHeight > 200`), await widgets(A))
  await quiet(A, 'remote note content and widget addition')
  const stickyPid = await A.eval<number>(`Number(document.querySelector('.window.widget-sticky').dataset.pid)`)
  const beforeResize = await api('widgets:placed')
  await drag(A, stickyPid, 40, 0, true)
  const afterResize = await api('widgets:placed')
  const resized = Object.keys(afterResize.places).filter(k => !isDeepStrictEqual(afterResize.places[k], beforeResize.places[k]))
  check('explicit resize saves only resized widget and its new width', resized.length === 1 && resized[0] === 'scale-note' && afterResize.places['scale-note'].w > beforeResize.places['scale-note'].w, resized)
  await clearCounts(A)
  await api('notes', [{ ...note, text: note.text + 'More text.\n'.repeat(8), updated: now + 500, edited: now + 500 }])
  await A.eval(`import('/src/os/synced.ts').then(m => m.pullAll())`)
  await quiet(A, 'remote content growth and refitting')
  await scale(A, 2)

  // Mobile's shared grid owns placement; desktop avoidance preferences have no effect there.
  await resize(A, 390, 844)
  const phone = await widgets(A)
  await A.eval(`import('/src/os/widgetLayoutPrefs.ts').then(m => m.avoidWidgetOverlap.set(true))`)
  await sleep(500)
  check('mobile grid ignores desktop collision setting', JSON.stringify(await widgets(A)) === JSON.stringify(phone))
  await quiet(A, 'phone resize and preference')

  // Actual React overlays, populated enough to reach their CSS viewport limits.
  await A.eval(`(async () => {
    const React = (await import('/node_modules/.vite/deps/react.js')).default
    const { createRoot } = (await import('/node_modules/.vite/deps/react-dom_client.js')).default
    const { ModelPicker } = await import('/src/apps/AgentsModelPicker.tsx')
    const root = createRoot(document.body.appendChild(document.createElement('div')))
    window.__overlay = root
    root.render(React.createElement(ModelPicker, { models: Array.from({ length: 40 }, (_, i) => ({ name: 'qwen-test-' + i, thinking: false, vision: false, contextLength: 32768 })), value: '', onPick() {}, onClose() {}, anchor: null }))
  })()`)
  await sleep(800)
  await A.waitFor(`!!document.querySelector('.ash.amp-sheet')`, 5000)
  await sleep(400)
  const sheet = await A.eval(`['.ash.amp-sheet', '.amp-find', '.ash-handle'].map(s => { const r = document.querySelector(s).getBoundingClientRect(); return { selector: s, x: r.x, y: r.y, right: r.right, bottom: r.bottom } })`)
  check('model sheet, its search and handle fit at 390×844, 200%', sheet.every(r => r.x >= -1 && r.y >= 0 && r.right <= 391 && r.bottom <= 845), sheet)
  await A.eval(`window.__overlay.unmount()`)
  await A.eval(`(async () => {
    const React = (await import('/node_modules/.vite/deps/react.js')).default
    const { createRoot } = (await import('/node_modules/.vite/deps/react-dom_client.js')).default
    const { AgentsMaskEditor } = await import('/src/apps/AgentsMaskEditor.tsx')
    const root = createRoot(document.body.appendChild(document.createElement('div')))
    window.__overlay = root
    root.render(React.createElement(AgentsMaskEditor, { sourceUrl: '/icons/app-192.png', sourceName: 'Test image', width: 192, height: 192, onApply() {}, onCancel() {} }))
  })()`)
  await A.waitFor(`!!document.querySelector('.agt-mask')`)
  await sleep(500)
  const mask = await A.eval(`(() => { const e = document.querySelector('.agt-mask'); const r = e.getBoundingClientRect(); e.scrollTop = e.scrollHeight; return { x: r.x, y: r.y, right: r.right, bottom: r.bottom, scroll: e.scrollHeight > e.clientHeight, footer: e.querySelector('footer').getBoundingClientRect().bottom } })()`)
  check('mask dialog bounded, footer scrollable into view at 200%', mask.x >= 0 && mask.y >= 0 && mask.right <= 391 && mask.bottom <= 845 && mask.footer <= 845, mask)
  await A.eval(`window.__overlay.unmount()`)

  // Real Agents sidebar, with only the integration flag/models mocked; no provider request.
  await scale(A, 1.5); await resize(A, 1920, 1080)
  await A.eval(`(async () => {
    (await import('/src/os/account.ts')).getAccount().integrations.ollama = true
    const fetch = window.fetch
    window.fetch = (url, init) => String(url).includes('/api/agents/models') ? Promise.resolve(new Response('[]', { headers: { 'Content-Type': 'application/json' } })) : fetch(url, init)
    window.dispatchEvent(new CustomEvent('mvlos:open', { detail: 'agents' }))
  })()`)
  await A.waitFor(`!!document.querySelector('[data-app="agents"] .ctl-max')`)
  await A.clickText('[data-app="agents"] .ctl-max')
  await A.waitFor(`!!document.querySelector('.agt-resize')`)
  await sleep(600)
  const side = await A.eval(`(() => { const e = document.querySelector('.agt-resize'); const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + 30, width: Number(e.getAttribute('aria-valuenow')) } })()`)
  await A.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: side.x, y: side.y })
  await A.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: side.x, y: side.y, button: 'left', buttons: 1, clickCount: 1 })
  await A.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: side.x + 30, y: side.y, button: 'left', buttons: 1 })
  await A.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: side.x + 30, y: side.y, button: 'left', buttons: 0, clickCount: 1 })
  await sleep(300)
  const width = await A.eval(`Number(document.querySelector('.agt-resize').getAttribute('aria-valuenow'))`)
  check('sidebar drag converts 30 screen pixels to 20 page pixels at 150%', Math.abs(width - side.width - 20) <= 5, { before: side.width, after: width })

  const C = await browser(null)
  await C.send('Page.addScriptToEvaluateOnNewDocument', { source: `delete Element.prototype.currentCSSZoom` })
  await load(C)
  const unsupported = await C.eval(`import('/src/os/uiScale.ts').then(m => { const e = new KeyboardEvent('keydown', { key: '+', ctrlKey: true, bubbles: true, cancelable: true }); window.dispatchEvent(e); return { supported: m.uiScaleSupported(), prevented: e.defaultPrevented } })`)
  check('unsupported engine keeps native zoom shortcuts', !unsupported.supported && !unsupported.prevented, unsupported)

  // Bounded solver: oversized/dense input settles deterministically without mutating input.
  const crowded = await A.eval(`import('/src/os/widgetLayout.ts').then(m => { const items = Array.from({ length: 200 }, (_, pid) => ({ pid, x: 100, y: 100, w: 300, h: 900 })); const before = JSON.stringify(items); const a = [...m.arrangeDesktop(items, 640, 400)]; const b = [...m.arrangeDesktop(items, 640, 400)]; return a.length === 200 && JSON.stringify(a) === JSON.stringify(b) && before === JSON.stringify(items) })`)
  check('dense/oversized fallback bounded, deterministic and immutable', crowded)

  // Regression: a non-first widget manually placed over an earlier widget keeps priority after
  // reload, with collision avoidance ON. Fresh profiles isolate this from earlier test layouts.
  const prioritySet = { places: {
    priorityA: { id: 'priorityA', kind: 'status', x: 100, y: 100, w: 240, h: 180, vw: 1200, vh: 800, phone: false, at: Date.now() },
    priorityB: { id: 'priorityB', kind: 'status', x: 600, y: 100, w: 240, h: 180, vw: 1200, vh: 800, phone: false, at: Date.now() },
  }, removed: '' }
  await api('windows:desktop', [])
  await api('widgets:placed', prioritySet)
  const D = await browser(sid, 1200, 800)
  const E = await browser(sid, 1200, 800)
  await load(D); await load(E)
  await D.waitFor(`document.querySelectorAll('[data-app="widget"]').length === 2`)
  await E.waitFor(`document.querySelectorAll('[data-app="widget"]').length === 2`)
  const geometry = async (p: P) => (await widgets(p)).map(({ x, y, w, h }) => ({ x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) }))
  check('automatic startup note sizing does not claim priority', await D.eval(`window.__priorityWrites`) === 0)
  const beforePriorityDrag = await widgets(D)
  await drag(D, beforePriorityDrag[1].pid, 130 - beforePriorityDrag[1].x, 0)
  const preferred = await geometry(D)
  check('non-first dragged widget keeps requested position and nudges earlier widget', Math.abs(preferred[1].x - 130) <= 20 && Math.abs(preferred[1].y - 100) <= 20 && preferred[0].y > 100 && nonoverlap(await widgets(D)), preferred)
  const priorityWrites = await D.eval(`({ count: window.__priorityWrites, key: localStorage.getItem('mvlos.u.1.widgets.layoutPriority') })`)
  check('eight drag moves write local priority only once', priorityWrites.count === 1, priorityWrites)
  const savedPriority = await api('widgets:placed')
  check('only manually moved widget changed in synced placement', isDeepStrictEqual(savedPriority.places.priorityA, prioritySet.places.priorityA) && Math.abs(savedPriority.places.priorityB.x - 130) <= 20 && Math.abs(savedPriority.places.priorityB.y - 100) <= 20)
  await instrument(E)
  await E.eval(`import('/src/os/synced.ts').then(m => m.pullAll())`)
  await sleep(600)
  const otherLayout = await geometry(E)
  const otherPriority = await E.eval(`import('/src/os/widgetLayoutPrefs.ts').then(m => ({ priority: m.desktopLayoutPriority.get() }))`)
  check('second device receives canonical move without inheriting local priority', Math.abs(otherLayout[0].x - 100) <= 20 && Math.abs(otherLayout[0].y - 100) <= 20 && otherLayout[1].y > 100 && otherPriority.priority === null, { otherLayout, otherPriority })
  await quiet(E, 'second device receiving manual move')
  await load(D)
  const reloadPuts = await D.eval<Record<string, number>>(`window.__puts`)
  check('enabled-avoidance reload sends no automatic sync writes', !reloadPuts['widgets:state:v2'] && !reloadPuts['windows:desktop'], reloadPuts)
  check('enabled-avoidance reload preserves full visible layout', isDeepStrictEqual(await geometry(D), preferred), { before: preferred, after: await geometry(D) })
  check('priority survives reload under account-local key', await D.eval(`localStorage.getItem('mvlos.u.1.widgets.layoutPriority')`) === 'widget:priorityB')
  await instrument(D)
  await quiet(D, 'enabled-avoidance reload settling')
  check('reload leaves canonical server placement and other device unchanged', isDeepStrictEqual(await api('widgets:placed'), savedPriority) && isDeepStrictEqual(await geometry(E), otherLayout))

  // Removing/re-adding the same widget creates a new placement key. The old priority is inert,
  // even after reload reuses that widget's pid; no pruning writes or startup race are needed.
  const replaced = { places: { priorityA: savedPriority.places.priorityA, 'priorityB~new': { ...savedPriority.places.priorityB, at: Date.now() + 1 } }, removed: 'priorityB' }
  await api('widgets:placed', replaced)
  await D.eval(`import('/src/os/synced.ts').then(m => m.pullAll())`)
  await sleep(600)
  check('new placement of removed widget does not inherit stale priority', isDeepStrictEqual(await geometry(D), otherLayout), await geometry(D))
  await quiet(D, 'removed and re-added widget')
  await load(D)
  check('stale priority remains inert after pid reuse on reload', isDeepStrictEqual(await geometry(D), otherLayout), await geometry(D))

  // Switch account space in the same profile, then return. Priority must never leak between
  // visitor and signed-in layouts, and returning restores this account's local preference.
  for (const name of ['mvlos_sid', 'mvlos_login', 'mvlos_uid']) await D.send('Network.deleteCookies', { name, url: origin })
  await load(D)
  const visitorPriority = await D.eval(`import('/src/os/widgetLayoutPrefs.ts').then(m => ({ priority: m.desktopLayoutPriority.get(), uid: document.cookie.match(/mvlos_uid=[^;]*/)?.[0] ?? null }))`)
  check('same-browser account switch isolates placement priority', visitorPriority.priority === null, visitorPriority)
  for (const [name, value] of [['mvlos_sid', sid], ['mvlos_login', login], ['mvlos_uid', '1']]) await D.send('Network.setCookie', { name, value, url: origin })
  await load(D)
  check('returning account retains its own local priority', await D.eval(`import('/src/os/widgetLayoutPrefs.ts').then(m => m.desktopLayoutPriority.get())`) === 'widget:priorityB')

  // A fresh preference module with blocked storage must still keep in-memory priority and
  // deduplicate pointer updates. Isolated visitor page; restore its storage methods afterwards.
  const blockedPriority = await C.eval(`(async () => {
    const get = Storage.prototype.getItem, set = Storage.prototype.setItem
    let attempts = 0
    try {
      Storage.prototype.getItem = () => { throw new DOMException('Blocked', 'SecurityError') }
      Storage.prototype.setItem = () => { attempts++; throw new DOMException('Blocked', 'SecurityError') }
      const { desktopLayoutPriority: pref } = await import('/src/os/widgetLayoutPrefs.ts?blocked-storage')
      const initial = pref.get()
      pref.set('widget:memory-only')
      pref.set('widget:memory-only')
      return { initial, value: pref.get(), attempts }
    } finally { Storage.prototype.getItem = get; Storage.prototype.setItem = set }
  })()`)
  check('blocked storage falls back to memory without repeated write attempts', blockedPriority.initial === null && blockedPriority.value === 'widget:memory-only' && blockedPriority.attempts === 1, blockedPriority)

} catch (error) {
  failed++
  console.error(error)
  for (const p of pages) console.error(p.errors)
} finally {
  for (const b of browsers) await b.close()
  vite.kill()
  await sleep(300)
  database().close()
  rmSync(data, { recursive: true, force: true })
}
console.log(failed ? `FAILED: ${failed}` : 'All scale and local widget-layout checks passed')
process.exitCode = failed ? 1 : 0
