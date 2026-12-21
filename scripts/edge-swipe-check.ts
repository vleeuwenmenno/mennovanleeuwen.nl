// The swipe in from the left edge on a phone (390×844, touch) in an isolated, muted Chromium
// (src/os/useEdgeSwipe.ts): in a native app (its user agent) it opens the focused window's drawer
// or goes back in it, and an app without one leaves to the home screen; in a plain browser the
// very edge stays the browser's. The native sides (iOS WKWebView, Android's gesture exclusion) are
// not covered here. pnpm check:edge-swipe (PORT overrides the scratch dev-server port).
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { launch, newPage, sleep } from './perf/cdp.ts'

const port = Number(process.env.PORT ?? 5263)
const data = mkdtempSync('/tmp/mvlos-edge-swipe-')
const vite = spawn(`${process.cwd()}/node_modules/.bin/vite`, ['--port', String(port), '--strictPort'], {
  env: { ...process.env, DATA_DIR: data, MC_WATCH: 'off' }, stdio: ['ignore', 'pipe', 'pipe'],
})
let log = ''
vite.stdout.on('data', (d) => (log += d))
vite.stderr.on('data', (d) => (log += d))
let browser: Awaited<ReturnType<typeof launch>> | undefined
const stop = async () => { await browser?.close(); vite.kill(); rmSync(data, { recursive: true, force: true }) }
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => void stop().finally(() => process.exit(1)))
let failed = 0
const check = (label: string, ok: boolean) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${label}`); if (!ok) failed++ }
try {
  for (let i = 0; i < 150 && !log.includes('ready') && vite.exitCode === null; i++) await sleep(200)
  if (!log.includes('ready')) throw new Error(log)
  browser = await launch(390, 844)
  const page = async (native: boolean) => {
    const p = await newPage(browser!, 390, 844, '')
    await p.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
    await p.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    const ua = 'Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36'
    await p.send('Emulation.setUserAgentOverride', { userAgent: native ? `${ua} MvLOSApp/1.5` : ua })
    return p
  }
  type P = Awaited<ReturnType<typeof page>>
  const touch = async (p: P, points: { x: number; y: number }[]) => {
    await p.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...points[0], id: 1 }] })
    for (const at of points.slice(1)) {
      await p.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...at, id: 1 }] })
      await sleep(16)
    }
    await p.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  }
  /** A swipe to the right from `x`, at the middle of the screen. */
  const swipe = (p: P, x: number) => touch(p, [0, 20, 40, 60, 90, 120].map((d) => ({ x: x + d, y: 420 })))
  const tap = async (p: P, sel: string, text?: string) => {
    const at = await p.eval<{ x: number; y: number }>(`(() => { const e = [...document.querySelectorAll(${JSON.stringify(sel)})].find((e) => ${text ? `e.textContent.includes(${JSON.stringify(text)})` : 'true'}); const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`)
    await touch(p, [at])
  }
  const wait = (p: P, cond: string, ms = 5000) => p.waitFor(cond, ms).then(() => true, () => false)
  const open = async (p: P, app: string, ready: string) => {
    await p.send('Page.navigate', { url: `http://127.0.0.1:${port}/?open=${app}` })
    if (!(await wait(p, `!document.querySelector('.boot') && ${ready}`, 15_000))) throw new Error(`${app} did not open`)
    await sleep(300)
  }

  // A native app (the user agent of MvL OS's cloud desktop).
  const n = await page(true)
  await open(n, 'notebook', `!!document.querySelector('.notebook.is-list')`)
  await tap(n, '.nb-search button', 'New')
  check('native: Notebook opens a note', await wait(n, `!!document.querySelector('.notebook.is-detail')`))
  await swipe(n, 6)
  check('native: an edge swipe goes back to the Notebook list', await wait(n, `!!document.querySelector('.notebook.is-list')`))
  await open(n, 'files', `!!document.querySelector('.fm-body')`)
  await swipe(n, 6)
  check('native: an edge swipe opens the Files drawer', await wait(n, `!!document.querySelector('.fm-body.has-drawer')`))
  await swipe(n, 6)
  await sleep(300)
  check('native: another edge swipe leaves the open drawer open', await n.eval<boolean>(`!!document.querySelector('.fm-body.has-drawer')`))
  await open(n, 'files', `!!document.querySelector('.fm-body')`)
  await swipe(n, 120)
  await sleep(500)
  check('native: a swipe away from the edge opens nothing', await n.eval<boolean>(`!document.querySelector('.fm-body.has-drawer')`))
  await open(n, 'about', `!!document.querySelector('.window')`)
  // Mark the About window, then see it leave (minimized to the dock, as the phone's Back does).
  const before = await n.eval<boolean>(`(() => { const w = document.querySelector('.window.is-focused'); if (!w) return false; w.dataset.edgeCheck = '1'; return !w.classList.contains('is-min') })()`)
  await swipe(n, 6)
  check('native: in an app without a drawer the edge swipe is Back (leaves the window)', before && (await wait(n, `!!document.querySelector('.window[data-edge-check].is-min')`)))
  check('native: no page errors', n.errors.length === 0)
  if (n.errors.length) console.log(n.errors.join('\n'))

  // A plain browser: the very edge is the browser's, nothing in the page takes it.
  const b = await page(false)
  await open(b, 'notebook', `!!document.querySelector('.notebook.is-list')`)
  await tap(b, '.nb-search button', 'New')
  await wait(b, `!!document.querySelector('.notebook.is-detail')`)
  await swipe(b, 6)
  await sleep(500)
  check('browser: an edge swipe leaves the Notebook note open', await b.eval<boolean>(`!!document.querySelector('.notebook.is-detail')`))
  await open(b, 'files', `!!document.querySelector('.fm-body')`)
  await swipe(b, 20)
  check('browser: Files still opens its drawer from the strip inside the edge', await wait(b, `!!document.querySelector('.fm-body.has-drawer')`))
  check('browser: no page errors', b.errors.length === 0)
  if (b.errors.length) console.log(b.errors.join('\n'))
} catch (e) {
  console.error(e)
  failed++
} finally {
  await stop()
}
process.exit(failed ? 1 : 0)
