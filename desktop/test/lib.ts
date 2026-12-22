// Drives the app for desktop/test: JavaScript in the page through the e2e socket, the keyboard and
// mouse through xdotool, and screenshots of the whole display.

import { execFileSync, spawn } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
import { connect } from 'node:net'

export const OUT = process.env.OUT ?? '/out'
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
export const sh = (cmd: string) => {
  try {
    return execFileSync('bash', ['-c', cmd], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  } catch (e) {
    return `(failed) ${(e as { stdout?: string }).stdout ?? ''}${(e as Error).message}`
  }
}
export const read = (name: string) => {
  try {
    return readFileSync(`${OUT}/${name}`, 'utf8')
  } catch {
    return ''
  }
}

const SOCKET = '/tmp/e2e.sock'
export function start(...args: string[]) {
  const app = spawn('/app/mvl-agents', args, { env: { ...process.env, MVL_AGENTS_E2E: SOCKET }, stdio: ['ignore', 'pipe', 'pipe'] })
  for (const s of [app.stdout, app.stderr]) s.on('data', (d) => appendFileSync(`${OUT}/app.log`, d))
  return app
}

const raw = (js: string) =>
  new Promise<string>((resolve, reject) => {
    let out = ''
    const s = connect(SOCKET, () => s.write(js.replace(/\s*\n\s*/g, ' ') + '\n'))
    s.on('data', (d) => (out += d)).on('end', () => resolve(out.trim())).on('error', reject)
  })
/** The value of an expression in the page; may be a promise. */
export async function js<T = unknown>(expression: string): Promise<T> {
  const key = `r${Math.random().toString(36).slice(2)}`
  await raw(`void (async () => { try { window.${key} = { ok: await (${expression}) } } catch (e) { window.${key} = { error: String(e && e.message || e) } } })()`)
  for (let i = 0; i < 100; i++) {
    const r = await raw(`JSON.stringify(window.${key} ?? null)`).then((s) => JSON.parse(s || 'null'))
    const v = typeof r === 'string' ? JSON.parse(r) : r
    if (v) {
      if (v.error !== undefined) throw new Error(v.error)
      return v.ok as T
    }
    await sleep(100)
  }
  throw new Error(`no answer: ${expression.slice(0, 80)}`)
}
export async function until(what: string, test: () => Promise<unknown> | unknown, ms = 15000): Promise<boolean> {
  const end = Date.now() + ms
  while (Date.now() < end) {
    try {
      if (await test()) return true
    } catch {
      /* not yet */
    }
    await sleep(200)
  }
  console.log(`  (gave up waiting: ${what})`)
  return false
}

let failed = 0
export const check = (what: string, ok: unknown, more: unknown = '') => {
  if (!ok) failed++
  console.log(`${ok ? 'PASS' : 'FAIL'} ${what}${more === '' ? '' : ` (${typeof more === 'string' ? more : JSON.stringify(more)})`}`)
}
export const finish = () => {
  console.log(failed ? `${failed} FAILED` : 'all passed')
  process.exit(failed ? 1 : 0)
}
let shots = 0
export const shot = (name: string) => sh(`import -window root ${OUT}/${String(++shots).padStart(2, '0')}-${name}.png`)
export const windowId = () => sh(`xdotool search --onlyvisible --name '^MvL Agents$' | tail -1`)
/** A real click on the middle of an element. */
export async function click(selector: string) {
  const at = await js<{ x: number; y: number } | null>(`(() => { const e = ${selector}; if (!e) return null; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`)
  if (!at) throw new Error(`nothing to click: ${selector}`)
  // The page fills the window's inside.
  sh(`eval $(xdotool getwindowgeometry --shell ${windowId()}); xdotool mousemove $((X + ${Math.round(at.x)})) $((Y + ${Math.round(at.y)})) sleep 0.1 click 1`)
  await sleep(300)
}
export const byText = (text: string, tag = 'button, a') => `[...document.querySelectorAll(${JSON.stringify(tag)})].find((e) => e.textContent.trim().includes(${JSON.stringify(text)}) && e.offsetParent)`
