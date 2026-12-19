// The Notebook on a phone (390×844, touch) in an isolated, muted Chromium: it opens from the
// address, and writing, previewing and going back to the list keep the page responsive.
// pnpm check:notebook-mobile (PORT overrides the scratch dev-server port).
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { launch, newPage, sleep } from './perf/cdp.ts'

const port = Number(process.env.PORT ?? 5262)
const data = mkdtempSync('/tmp/mvlos-notebook-mobile-')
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
  const p = await newPage(browser, 390, 844, '')
  await p.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
  await p.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
  /** True when the page answers within 3 s, i.e. its main thread isn't stuck. */
  const responsive = async () => (await Promise.race([p.eval<number>('1+1'), sleep(3000).then(() => 0)])) === 2
  const step = async (label: string, run: () => Promise<unknown>, done: string) => {
    await run()
    const ok = await p.waitFor(done, 10_000).then(() => true, () => false)
    check(label, ok && (await responsive()))
    if (!ok) throw new Error(`stopped after: ${label}`)
  }
  const tap = async (sel: string, text?: string) => {
    const at = await p.eval<{ x: number; y: number }>(`(() => { const e = [...document.querySelectorAll(${JSON.stringify(sel)})].find((e) => ${text ? `e.textContent.includes(${JSON.stringify(text)})` : 'true'}); const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`)
    for (const type of ['touchStart', 'touchEnd']) await p.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ ...at, id: 1 }] })
  }
  await step('opens from ?open=notebook as the list', () => p.send('Page.navigate', { url: `http://127.0.0.1:${port}/?open=notebook` }), `!document.querySelector('.boot') && !!document.querySelector('.notebook.is-list .nb-search input')`)
  await step('+ New opens the editor', () => tap('.nb-search button', 'New'), `!!document.querySelector('.notebook.is-detail .nb-editor')`)
  await step('typing updates the note', async () => { await p.eval(`document.querySelector('.nb-editor').focus()`); await p.send('Input.insertText', { text: '# Groceries\n\nmilk **and** bread' }) }, `document.querySelector('.nb-editor').value.includes('bread')`)
  await step('Preview shows the Markdown', () => tap('.nb-seg button', 'Preview'), `!!document.querySelector('.nb-preview strong')`)
  await step('back returns to the list with the note', () => tap('.nb-back'), `document.querySelector('.notebook.is-list .nb-item-title')?.textContent.includes('Groceries')`)
  await step('tapping the note opens it again', () => tap('.nb-item'), `!!document.querySelector('.notebook.is-detail')`)
  check('no page errors', p.errors.length === 0)
  if (p.errors.length) console.log(p.errors.join('\n'))
} catch (e) {
  console.error(e)
  failed++
} finally {
  await stop()
}
process.exit(failed ? 1 : 0)
