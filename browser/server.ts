// The artifact viewer's sidecar (README "Looking at artifacts"): HTTP on a Unix socket, Node only,
// headless Chromium over its debugging pipe. It runs in a container with no network at all.
//
//   GET  /health  -> {"ok": true, "chromium": "…"}
//   POST /view    <- {"files": [{path, type, data}], "headers": {…}, "hosts": [origins], "sandbox",
//                     "width", "height", "size" (its name), "touch", "steps": [{action, …}]}
//                 -> NDJSON: any number of {"fetch": {job, id, url}}, then {"result": …} or {"error": "…"}
//   POST /fetched <- {"job", "id", "status", "headers", "data"} or {"job", "id", "error"}
//   GET  /pdf     -> {"ok": true}: this version reads PDFs (an older one answers 404)
//   POST /pdf?ask=<JSON: {"ranges": [[from, to or null]], "chars", "pictures"}>  <- the PDF's bytes
//                 -> {"result": {"pages", "read": [{page, text, wanted}], "pictures": [{page, data, width, height}],
//                     "stopped", "stuck"}}, {"refused": why} (a password, not a PDF) or {"error"}
//
// The version is shown as the app shows it: in a sandboxed iframe of a host page, both under a
// made-up origin. The files are answered by request interception with the headers the site sent
// (its own CSP and Permissions-Policy). A request to one of `hosts` (the library CDNs)
// is handed to the site as a {"fetch"} line; everything else is refused. Each view is a new Chromium
// with a new profile, killed and deleted afterwards. One at a time.
//
// PDFs (README "PDFs and pictures in Seafile") are read the same way, in a new Chromium each: pdf.js
// and the site's own reader (src/data/pdfRead.ts) in a page of ours, which gets the file and nothing
// else. A PDF's own scripts are never run: pdf.js only runs them in a viewer, with a part that is not
// in this image. When views and PDFs both wait they take turns, so neither holds the other up for long.

import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { stripTypeScriptTypes } from 'node:module'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import type { Readable, Writable } from 'node:stream'

const SOCKET = process.env.BROWSER_SOCKET || '/run/browser/browser.sock'
const CHROMIUM = process.env.BROWSER_CHROMIUM || '/usr/local/bin/headless_shell'
/** The made-up address a version is served from: .invalid never resolves anywhere. */
const ORIGIN = 'https://artifact.invalid'
const BASE = `${ORIGIN}/a/r/view/`
const HOST = `${ORIGIN}/`
/** A screenshot's longest side as the model is given it; a larger viewport is scaled down. */
const SHOT_SIDE = 1280

/**
 * The page around the artifact, standing in for the app: the same sandboxed frame, filling the
 * window, focused so keys reach it.
 *
 * It also answers the page's storage messages (README "Saved data", src/data/artifactSaves.ts), from
 * memory: empty at the start of every view, so the user's own saves are neither seen nor changed.
 */
const hostPage = (sandbox: string) => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body{margin:0;height:100%;overflow:hidden}iframe{border:0;width:100%;height:100%;display:block}</style><iframe id="frame" sandbox="${sandbox.replace(/[^a-z -]/g, '')}" allow="" onload="this.focus()"></iframe><script>
const frame = document.getElementById('frame')
const saved = new Map()
addEventListener('message', (e) => {
  const d = e.data
  if (e.source !== frame.contentWindow || !d || d.mvl !== 'storage' || typeof d.key !== 'string') return
  if (d.op === 'get') e.source.postMessage({ mvl: 'storage', key: d.key, value: saved.get(d.key) ?? null }, '*')
  else if (d.op === 'set' && typeof d.value === 'string' && d.value.length <= 262144 && (saved.has(d.key) || saved.size < 100)) saved.set(d.key, d.value)
})
frame.src = '${BASE}'
</script>`

const envInt = (name: string, fallback: number) => {
  const n = Number(process.env[name])
  return Number.isInteger(n) && n > 0 ? n : fallback
}
const LIMITS = {
  /** The whole view, start to kill */
  totalMs: envInt('BROWSER_TOTAL_MS', 45_000),
  loadMs: 12_000,
  commandMs: 8_000,
  steps: 20,
  stepMs: 5_000,
  waitTotalMs: 20_000,
  screenshots: 3,
  screenshotBytes: 1_500_000,
  queue: 8,
  requestBytes: 40 * 1024 * 1024,
  fetchedBytes: 16 * 1024 * 1024,
  console: 30,
  failed: 20,
  line: 500,
  text: 4_000,
  /** A PDF, start to kill; past the soft limit no further page is started */
  pdfTotalMs: envInt('BROWSER_PDF_MS', 30_000),
  pdfSoftMs: 12_000,
  pdfPageMs: 10_000,
  pdfBytes: 25 * 1024 * 1024,
  pdfPages: 40,
  pdfPageChars: 60_000,
  pdfPictures: 3,
  pdfPictureBytes: 900 * 1024,
}

type J = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
type Step = { width?: number; height?: number; size?: string; action: string; x?: number; y?: number; toX?: number; toY?: number; dx?: number; dy?: number; selector?: string; text?: string; key?: string; ms?: number; label?: string }
type View = { files: { path: string; type: string; data: string }[]; headers: Record<string, string>; hosts: string[]; sandbox: string; width: number; height: number; size: string; touch: boolean; steps: Step[] }
type Fetched = { status?: number; headers?: Record<string, string>; data?: string; error?: string }

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const cut = (s: unknown, n = LIMITS.line) => {
  const t = String(s ?? '')
  return t.length > n ? `${t.slice(0, n)}…` : t
}
const side = (n: unknown, max: number, fallback: number) => Math.min(Math.max(Math.round(Number(n)) || fallback, 240), max)
/** An address as it is reported: ours by its path, others without query or fragment noise past the cap. */
const shown = (url: string) => cut(url.startsWith(BASE) ? url.slice(BASE.length) || 'index.html' : url, 200)

// --- Chromium over the debugging pipe --------------------------------------------------------------

class Browser {
  private child
  private out: Writable
  private next = 0
  private waiting = new Map<number, { resolve: (v: J) => void; reject: (e: Error) => void }>()
  private buffer: Buffer[] = []
  on: (method: string, params: J, session?: string) => void = () => {}
  dead = false
  profile = mkdtempSync(join(tmpdir(), 'view-'))

  /** `gl` off: no WebGL or WebGPU at all, for our own page. */
  constructor(width: number, height: number, gl = true) {
    this.child = spawn(
      CHROMIUM,
      [
        '--headless',
        '--remote-debugging-pipe',
        `--user-data-dir=${this.profile}`,
        `--window-size=${width},${height}`,
        // WebGL in software: there is no GPU in here.
        ...(gl ? ['--use-angle=swiftshader-webgl', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] : ['--disable-gpu', '--disable-3d-apis']),
        // The sandboxed frame stays in the page's process, so its console and errors come here.
        '--disable-features=IsolateSandboxedIframes',
        '--mute-audio',
        '--hide-scrollbars',
        '--no-first-run',
        '--disable-background-networking',
        '--disable-component-update',
        '--disable-sync',
        '--disable-breakpad',
        '--disable-crash-reporter',
        // No network in the container anyway; these keep Chromium from trying.
        '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
        '--host-resolver-rules=MAP * ~NOTFOUND',
        '--js-flags=--max-old-space-size=384',
        'about:blank',
      ],
      // fd 3: what Chromium reads; fd 4: what it writes. Its own process group, to kill all of it.
      { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'], detached: true, env: { PATH: process.env.PATH, HOME: this.profile, TMPDIR: tmpdir(), LANG: 'C.UTF-8' } },
    )
    let errors = ''
    this.child.stderr!.on('data', (c: Buffer) => (errors = (errors + c.toString()).slice(-2000)))
    this.out = this.child.stdio[3] as Writable
    this.out.on('error', () => {})
    const input = this.child.stdio[4] as Readable
    input.on('data', (chunk: Buffer) => this.read(chunk))
    input.on('error', () => {})
    const gone = () => {
      if (this.dead) return
      this.dead = true
      if (this.waiting.size && errors) process.stderr.write(`browser: chromium ended: ${errors}\n`)
      for (const w of this.waiting.values()) w.reject(new Error('The browser ended'))
      this.waiting.clear()
    }
    this.child.on('exit', gone)
    this.child.on('error', gone)
  }

  private read(chunk: Buffer) {
    let from = 0
    for (let end = chunk.indexOf(0); end >= 0; end = chunk.indexOf(0, from)) {
      this.buffer.push(chunk.subarray(from, end))
      const message = JSON.parse(Buffer.concat(this.buffer).toString('utf8')) as J
      this.buffer = []
      from = end + 1
      if (message.id === undefined) this.on(message.method, message.params ?? {}, message.sessionId)
      else {
        const w = this.waiting.get(message.id)
        this.waiting.delete(message.id)
        if (message.error) w?.reject(new Error(cut(message.error.message)))
        else w?.resolve(message.result ?? {})
      }
    }
    if (from < chunk.length) this.buffer.push(chunk.subarray(from))
  }

  send(method: string, params: J = {}, session?: string, timeout = LIMITS.commandMs): Promise<J> {
    if (this.dead) return Promise.reject(new Error('The browser ended'))
    const id = ++this.next
    return new Promise<J>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id)
        reject(new Unresponsive())
      }, timeout)
      this.waiting.set(id, {
        resolve: (v) => (clearTimeout(timer), resolve(v)),
        reject: (e) => (clearTimeout(timer), reject(e)),
      })
      this.out.write(`${JSON.stringify({ id, method, params, ...(session ? { sessionId: session } : {}) })}\0`)
    })
  }

  close() {
    this.dead = true
    try {
      process.kill(-this.child.pid!, 'SIGKILL')
    } catch {
      /* already gone */
    }
    for (const w of this.waiting.values()) w.reject(new Error('The browser ended'))
    this.waiting.clear()
    // Chromium's children may still be writing as they die.
    setTimeout(() => rmSync(this.profile, { recursive: true, force: true }), 200)
  }
}

class Unresponsive extends Error {
  constructor() {
    super('The page stopped responding (a script that never ends?)')
  }
}

// --- keys ------------------------------------------------------------------------------------------

const NAMED: Record<string, [string, number, string?]> = {
  ArrowLeft: ['ArrowLeft', 37],
  ArrowUp: ['ArrowUp', 38],
  ArrowRight: ['ArrowRight', 39],
  ArrowDown: ['ArrowDown', 40],
  Enter: ['Enter', 13, '\r'],
  Escape: ['Escape', 27],
  Tab: ['Tab', 9],
  Backspace: ['Backspace', 8],
  Delete: ['Delete', 46],
  Shift: ['ShiftLeft', 16],
  Control: ['ControlLeft', 17],
  Alt: ['AltLeft', 18],
  PageUp: ['PageUp', 33],
  PageDown: ['PageDown', 34],
  Home: ['Home', 36],
  End: ['End', 35],
  Space: ['Space', 32, ' '],
}

function keyEvent(raw: string): { key: string; code: string; windowsVirtualKeyCode: number; text?: string } {
  const name = raw === ' ' ? 'Space' : raw
  const named = NAMED[name]
  if (named) return { key: name === 'Space' ? ' ' : name, code: named[0], windowsVirtualKeyCode: named[1], ...(named[2] ? { text: named[2] } : {}) }
  const f = /^F([1-9]|1[0-2])$/.exec(name)
  if (f) return { key: name, code: name, windowsVirtualKeyCode: 111 + Number(f[1]) }
  const ch = Array.from(name)[0] ?? ''
  const code = /^[a-z]$/i.test(ch) ? `Key${ch.toUpperCase()}` : /^[0-9]$/.test(ch) ? `Digit${ch}` : ''
  return { key: ch, code, windowsVirtualKeyCode: code ? ch.toUpperCase().charCodeAt(0) : 0, text: ch }
}

// --- one view --------------------------------------------------------------------------------------

async function view(req: View, ask: (url: string) => Promise<Fetched>) {
  const started = Date.now()
  let width = side(req.width, 3840, 1024)
  let height = side(req.height, 2160, 720)
  let sizeName = cut(req.size, 40)
  const touch = !!req.touch
  const files = new Map(req.files.map((f) => [f.path, f]))
  const hosts = new Set(req.hosts)

  const logs = new Map<string, { level: string; text: string; count: number }>()
  const exceptions: string[] = []
  const failed = new Map<string, string>()
  const notes = new Set<string>()
  const shots: { label: string; mime: string; data: string; size: string; width: number; height: number; image_width: number; image_height: number; content_width: number; content_height: number }[] = []
  let failedStep: { step: number; action: string; error: string } | null = null
  let title = ''
  let text = ''

  const log = (level: string, message: string) => {
    // The software WebGL's own remarks about reading pixels back for a screenshot: our doing.
    if (message.includes('GL Driver Message')) return
    // Chromium's build knowing fewer features than the site's Permissions-Policy names: not the page's.
    if (message.startsWith('Error with Permissions-Policy header')) return
    const key = `${level} ${cut(message)}`
    const seen = logs.get(key)
    if (seen) seen.count++
    else if (logs.size < LIMITS.console) logs.set(key, { level, text: cut(message), count: 1 })
    else notes.add('More console messages were left out')
  }
  const fail = (url: string, reason: string, sure = false) => {
    const at = shown(url)
    if (failed.has(at) ? sure : failed.size < LIMITS.failed) failed.set(at, reason)
  }

  const browser = new Browser(width, height)
  const deadline = setTimeout(() => browser.close(), LIMITS.totalMs)
  try {
    const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' })
    const { sessionId: page } = await browser.send('Target.attachToTarget', { targetId, flatten: true })
    const urls = new Map<string, string>()
    let inFlight = 0
    let lastNetwork = Date.now()
    let loaded = false
    const ours = new Set<string>([targetId])

    const serve = async (p: J, session?: string) => {
      const url: string = p.request.url
      const method: string = p.request.method
      const get = method === 'GET' || method === 'HEAD'
      const reply = (status: number, headers: Record<string, string>, body = Buffer.alloc(0)) =>
        browser.send('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: status, responseHeaders: Object.entries(headers).map(([name, value]) => ({ name, value })), body: method === 'HEAD' ? '' : body.toString('base64') }, session)
      const refuse = (reason: string) => browser.send('Fetch.failRequest', { requestId: p.requestId, errorReason: reason }, session)
      if (url === HOST && method === 'GET') return reply(200, { 'Content-Type': 'text/html; charset=utf-8' }, Buffer.from(hostPage(req.sandbox)))
      if (url.startsWith(BASE)) {
        let path: string
        try {
          path = url.slice(BASE.length).split(/[?#]/)[0].split('/').map(decodeURIComponent).join('/')
        } catch {
          path = '\0'
        }
        if (path === '' || path.endsWith('/')) path += 'index.html'
        const file = files.get(path)
        if (!get) return reply(405, { ...req.headers, 'Content-Type': 'text/plain' })
        if (!file) {
          fail(url, 'no such file in this version (404)', true)
          return reply(404, { ...req.headers, 'Content-Type': 'text/plain' }, Buffer.from('Not found\n'))
        }
        return reply(200, { ...req.headers, 'Content-Type': file.type }, Buffer.from(file.data, 'base64'))
      }
      let origin = ''
      try {
        origin = new URL(url).origin
      } catch {
        /* not an address */
      }
      if (hosts.has(origin) && method === 'GET') {
        const got = await ask(url)
        if (got.error) {
          fail(url, got.error, true)
          return refuse('Failed')
        }
        return reply(got.status ?? 502, got.headers ?? {}, Buffer.from(got.data ?? '', 'base64'))
      }
      const navigation = p.resourceType === 'Document'
      fail(url, navigation ? 'blocked: the viewer does not let the page leave' : "blocked: the viewer has no network (only the library CDNs)", true)
      // Aborted keeps the page where it is, instead of showing an error page over it.
      return refuse(navigation ? 'Aborted' : 'BlockedByClient')
    }

    browser.on = (method, p, session) => {
      switch (method) {
        case 'Fetch.requestPaused':
          inFlight++
          serve(p, session)
            .catch(() => {})
            .finally(() => {
              inFlight--
              lastNetwork = Date.now()
            })
          break
        case 'Target.targetCreated':
          // A popup or a new window: closed before it does anything.
          if (p.targetInfo.type === 'page' && !ours.has(p.targetInfo.targetId)) {
            notes.add('The page tried to open another window: blocked')
            browser.send('Target.closeTarget', { targetId: p.targetInfo.targetId }).catch(() => {})
          }
          break
        case 'Page.loadEventFired':
          if (session === page) loaded = true
          break
        case 'Page.javascriptDialogOpening':
          browser.send('Page.handleJavaScriptDialog', { accept: false }, session).catch(() => {})
          break
        case 'Inspector.targetCrashed':
          notes.add('The page crashed (it may have used too much memory)')
          browser.close()
          break
        case 'Runtime.consoleAPICalled':
          if (p.type === 'error' || p.type === 'warning' || p.type === 'assert') {
            log(p.type === 'warning' ? 'warning' : 'error', (p.args as J[]).map((a) => (a.value !== undefined ? (typeof a.value === 'object' ? JSON.stringify(a.value) : String(a.value)) : (a.description ?? a.type))).join(' '))
          }
          break
        case 'Runtime.exceptionThrown': {
          const d = p.exceptionDetails
          if (exceptions.length < 10) exceptions.push(cut(`${d.exception?.description ?? d.exception?.value ?? d.text}${d.url ? ` (${shown(d.url)}:${d.lineNumber + 1})` : ''}`, 800))
          break
        }
        case 'Log.entryAdded':
          // What Chromium itself says: a refused script, a blocked request (network entries repeat
          // what `failed` already says).
          if ((p.entry.level === 'error' || p.entry.level === 'warning') && p.entry.source !== 'network') log(p.entry.level, p.entry.text)
          break
        case 'Network.requestWillBeSent':
          urls.set(p.requestId, p.request.url)
          break
        case 'Network.loadingFailed': {
          const url = urls.get(p.requestId)
          if (url && !url.startsWith('data:') && !p.canceled) fail(url, p.blockedReason ? `blocked by the page's policy (${p.blockedReason})` : p.errorText)
          break
        }
        case 'Network.webSocketCreated':
          fail(p.url, 'blocked: the viewer has no network (WebSocket)', true)
          break
      }
    }

    // On the browser itself, so workers' and frames' requests are held too.
    await browser.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] })
    // The windows that are Chromium's own or ours: any other is the page's.
    for (const t of (await browser.send('Target.getTargets')).targetInfos as J[]) ours.add(t.targetId)
    await browser.send('Target.setDiscoverTargets', { discover: true })
    await browser.send('Browser.setDownloadBehavior', { behavior: 'deny' })
    for (const domain of ['Page', 'Runtime', 'Log', 'Network']) await browser.send(`${domain}.enable`, {}, page)
    // Touch and the mobile viewport are set once; a resize changes only the size (and which way up it is).
    const metrics = () => browser.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: touch, ...(touch ? { screenOrientation: width > height ? { type: 'landscapePrimary', angle: 90 } : { type: 'portraitPrimary', angle: 0 } } : {}) }, page)
    await metrics()
    if (touch) await browser.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }, page)

    /** Runs code of ours in the artifact's frame, in a world of its own: its scripts can't change what that sees. */
    const read = async (expression: string) => {
      const { frameTree } = await browser.send('Page.getFrameTree', {}, page)
      const frame = frameTree.childFrames?.[0]?.frame.id
      if (!frame) throw new Error('the page is gone')
      const { executionContextId } = await browser.send('Page.createIsolatedWorld', { frameId: frame }, page)
      const r = await browser.send('Runtime.evaluate', { expression, contextId: executionContextId, returnByValue: true }, page)
      return r.result?.value
    }
    const shoot = async (label: string) => {
      if (shots.length >= LIMITS.screenshots) {
        notes.add(`Only ${LIMITS.screenshots} screenshots per call`)
        return
      }
      await sleep(150)
      const [contentWidth, contentHeight] = JSON.parse(await read('JSON.stringify([document.scrollingElement?.scrollWidth ?? 0, document.scrollingElement?.scrollHeight ?? 0])'))
      const scale = Math.min(1, SHOT_SIDE / Math.max(width, height))
      const clip = scale < 1 ? { clip: { x: 0, y: 0, width, height, scale } } : {}
      let mime = 'image/png'
      let { data } = await browser.send('Page.captureScreenshot', { format: 'png', ...clip }, page)
      if (data.length * 0.75 > LIMITS.screenshotBytes) {
        mime = 'image/jpeg'
        ;({ data } = await browser.send('Page.captureScreenshot', { format: 'jpeg', quality: 75, ...clip }, page))
      }
      shots.push({ label: cut(label, 80), mime, data, size: sizeName, width, height, image_width: Math.round(width * scale), image_height: Math.round(height * scale), content_width: Number(contentWidth) || 0, content_height: Number(contentHeight) || 0 })
    }
    const point = async (s: Step, to = false): Promise<{ x: number; y: number }> => {
      const x = to ? s.toX : s.x
      const y = to ? s.toY : s.y
      if (typeof x === 'number' && typeof y === 'number') return { x, y }
      if (to || !s.selector) throw new Error(to ? 'give toX and toY' : 'give x and y, or a selector')
      const found = await read(`(() => {
        let e
        try { e = document.querySelector(${JSON.stringify(s.selector)}) } catch { return 'none' }
        if (!e) return 'none'
        e.scrollIntoView({ block: 'nearest', inline: 'nearest' })
        const r = e.getBoundingClientRect()
        return r.width && r.height ? JSON.stringify([r.x + r.width / 2, r.y + r.height / 2]) : 'hidden'
      })()`)
      if (found === 'none' || found === undefined) throw new Error(`nothing matches the selector ${cut(s.selector, 100)}`)
      if (found === 'hidden') throw new Error(`the element ${cut(s.selector, 100)} is not shown`)
      const [cx, cy] = JSON.parse(found)
      return { x: cx, y: cy }
    }
    const mouse = (type: string, at: { x: number; y: number }, extra: J = {}) => browser.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, ...extra }, page)
    const finger = (type: string, at?: { x: number; y: number }) => browser.send('Input.dispatchTouchEvent', { type, touchPoints: at ? [at] : [] }, page)
    const down = (key: string) => browser.send('Input.dispatchKeyEvent', { type: keyEvent(key).text ? 'keyDown' : 'rawKeyDown', ...keyEvent(key) }, page)
    const up = (key: string) => {
      const { text: _text, ...e } = keyEvent(key)
      return browser.send('Input.dispatchKeyEvent', { type: 'keyUp', ...e }, page)
    }

    let waited = 0
    const wait = async (ms: number | undefined) => {
      const n = Math.min(Math.max(Number(ms) || 500, 0), LIMITS.stepMs, LIMITS.waitTotalMs - waited)
      waited += n
      if (n < (Number(ms) || 0)) notes.add('A wait was cut short (limits: 5 s each, 20 s together)')
      await sleep(n)
    }
    const run = async (s: Step) => {
      switch (s.action) {
        case 'wait':
          return wait(s.ms)
        case 'click':
        case 'tap': {
          const at = await point(s)
          if (s.action === 'tap' && touch) {
            await finger('touchStart', at)
            await finger('touchEnd')
          } else {
            await mouse('mouseMoved', at)
            await mouse('mousePressed', at, { button: 'left', clickCount: 1 })
            await mouse('mouseReleased', at, { button: 'left', clickCount: 1 })
          }
          return
        }
        case 'move':
          await mouse('mouseMoved', await point(s))
          return
        case 'drag': {
          const from = await point(s)
          const to = await point(s, true)
          if (touch) await finger('touchStart', from)
          else {
            await mouse('mouseMoved', from)
            await mouse('mousePressed', from, { button: 'left', buttons: 1, clickCount: 1 })
          }
          for (let i = 1; i <= 8; i++) {
            const at = { x: from.x + ((to.x - from.x) * i) / 8, y: from.y + ((to.y - from.y) * i) / 8 }
            if (touch) await finger('touchMove', at)
            else await mouse('mouseMoved', at, { button: 'left', buttons: 1 })
            await sleep(16)
          }
          if (touch) await finger('touchEnd')
          else await mouse('mouseReleased', to, { button: 'left', clickCount: 1 })
          return
        }
        case 'type':
          for (const ch of Array.from(String(s.text ?? '')).slice(0, 200)) {
            const key = ch === '\n' ? 'Enter' : ch === '\t' ? 'Tab' : ch
            await down(key)
            await up(key)
          }
          return
        case 'press':
          if (!s.key) throw new Error('give a key')
          await down(s.key)
          await sleep(30)
          await up(s.key)
          return
        case 'hold':
          if (!s.key) throw new Error('give a key')
          await down(s.key)
          await wait(s.ms)
          await up(s.key)
          return
        case 'scroll':
          await mouse('mouseWheel', typeof s.x === 'number' && typeof s.y === 'number' ? { x: s.x, y: s.y } : { x: width / 2, y: height / 2 }, { deltaX: Number(s.dx) || 0, deltaY: Number(s.dy) || 0 })
          await sleep(200)
          return
        case 'resize':
          width = side(s.width, 3840, width)
          height = side(s.height, 2160, height)
          sizeName = cut(s.size, 40)
          await metrics()
          await sleep(300)
          return
        case 'screenshot':
          return shoot(s.label ?? '')
        default:
          throw new Error(`there is no action ${cut(s.action, 40)}`)
      }
    }

    let at = 0
    const steps = req.steps.slice(0, LIMITS.steps)
    try {
      await browser.send('Page.navigate', { url: HOST }, page)
      const until = Date.now() + LIMITS.loadMs
      while (!loaded && Date.now() < until && !browser.dead) await sleep(50)
      if (!loaded) notes.add('The page had not finished loading after 12 s')
      // A short settle: until nothing has been asked for in a while.
      const settled = Date.now() + 3_000
      await sleep(700)
      while ((inFlight || Date.now() - lastNetwork < 500) && Date.now() < settled) await sleep(100)

      for (; at < steps.length; at++) await run(steps[at])
    } catch (e) {
      failedStep = { step: at + 1, action: steps[at]?.action ?? 'load', error: cut((e as Error).message) }
    }
    // What can still be seen, also after a step that failed: not when the page hangs or is gone.
    try {
      if (!steps.some((s) => s.action === 'screenshot') || (failedStep && !shots.length)) await shoot('')
      title = cut(await read('document.title'), 200)
      text = cut(await read(`(document.body?.innerText ?? '').slice(0, ${LIMITS.text + 1})`), LIMITS.text)
    } catch (e) {
      failedStep ??= { step: at + 1, action: 'screenshot', error: cut((e as Error).message) }
    }
    if (browser.dead && Date.now() - started >= LIMITS.totalMs) notes.add(`The view was stopped after ${LIMITS.totalMs / 1000} s`)
  } finally {
    clearTimeout(deadline)
    browser.close()
  }
  return {
    title,
    text,
    console: [...logs.values()],
    exceptions,
    failed: [...failed].map(([url, reason]) => ({ url, reason: cut(reason, 200) })),
    screenshots: shots,
    failed_step: failedStep,
    notes: [...notes],
    viewport: { width: side(req.width, 3840, 1024), height: side(req.height, 2160, 720), touch },
    duration_ms: Date.now() - started,
  }
}

// --- one PDF ---------------------------------------------------------------------------------------

/** pdfRead.ts and pdfLimits.ts (src/data/) and pdf.js (pdfjs/), as the Dockerfile puts them there. */
const PDF_DIR = process.env.BROWSER_PDF_DIR || join(import.meta.dirname, 'pdf')
const canReadPdfs = existsSync(join(PDF_DIR, 'pdfRead.ts')) && existsSync(join(PDF_DIR, 'pdfjs/legacy/build/pdf.min.mjs'))
const PDF_ORIGIN = 'https://pdf.invalid'
const PDF_TYPES: Record<string, string> = { '.mjs': 'text/javascript', '.js': 'text/javascript', '.ts': 'text/javascript', '.wasm': 'application/wasm' }
/** What the page may load: our reader and pdf.js's code, fonts, character maps and decoders, by their exact shape. */
const PDF_FILES = /^\/(?:pdfRead\.ts|pdfLimits\.ts|pdfjs\/(?:legacy\/build\/pdf(?:\.worker)?\.min\.mjs|(?:cmaps|standard_fonts|wasm|iccs)\/[\w-]+(?:\.[\w-]+)?))$/
const PDF_PAGE = `<!doctype html><meta charset="utf-8"><script type="module">
import * as m from '/pdfjs/legacy/build/pdf.min.mjs'
import { openPdf, pagePicture, readPage, PDF_LIMITS } from '/pdfRead.ts'
m.GlobalWorkerOptions.workerSrc = '/pdfjs/legacy/build/pdf.worker.min.mjs'
const at = (dir) => location.origin + '/pdfjs/' + dir + '/'
const draw = {
  make(width, height) {
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    return { canvas, context: canvas.getContext('2d') }
  },
  async jpeg(canvas, quality) {
    const blob = await new Promise((done) => canvas.toBlob(done, 'image/jpeg', quality))
    if (!blob) throw new Error('the page could not be drawn')
    return new Uint8Array(await blob.arrayBuffer())
  },
}
let doc
globalThis.job = {
  async open() {
    const data = await (await fetch('/document')).arrayBuffer()
    try {
      ;({ doc } = await openPdf(m, data, { cMapUrl: at('cmaps'), cMapPacked: true, standardFontDataUrl: at('standard_fonts'), wasmUrl: at('wasm'), iccUrl: at('iccs') }))
      return { pages: doc.numPages }
    } catch (e) {
      return { refused: e.message }
    }
  },
  read: (n) => readPage(m, doc, n),
  picture: (n, max) => pagePicture(doc, n, draw, PDF_LIMITS, max).catch(() => null),
}
</script>`
const PDF_HEADERS = {
  'Content-Security-Policy': `default-src 'none'; script-src ${PDF_ORIGIN} 'unsafe-inline' 'wasm-unsafe-eval'; worker-src ${PDF_ORIGIN}; connect-src ${PDF_ORIGIN}; font-src data: blob:; img-src data: blob:; style-src 'unsafe-inline'`,
  'X-Content-Type-Options': 'nosniff',
}

type PdfAsk = { ranges: [number, number | null][]; chars: number; pictures: number }
type PdfAnswer = { pages: number; read: { page: number; text: string; wanted: boolean }[]; pictures: { page: number; data: string; width: number; height: number }[]; stopped: '' | 'more' | 'time' | 'stuck'; stuck?: number }

/**
 * The pages asked for, in order, until the text is long enough, the time is up or a page that is
 * only a picture comes after the last picture there is room for. Always at least the first of them.
 * A page that hangs or crashes the browser ends it there: what was read before it still counts.
 */
async function readPdf(bytes: Buffer, ask: PdfAsk, gone: AbortSignal): Promise<{ result: PdfAnswer } | { refused: string }> {
  const started = Date.now()
  const browser = new Browser(800, 600, false)
  const kill = () => browser.close()
  const deadline = setTimeout(kill, LIMITS.pdfTotalMs)
  gone.addEventListener('abort', kill, { once: true })
  try {
    const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' })
    const { sessionId: page } = await browser.send('Target.attachToTarget', { targetId, flatten: true })
    let loaded: () => void = () => {}
    const ready = new Promise<void>((resolve) => (loaded = resolve))
    const serve = (p: J, session?: string) => {
      const url: string = p.request.url
      const path = url.startsWith(`${PDF_ORIGIN}/`) ? url.slice(PDF_ORIGIN.length) : ''
      let body: Buffer | null = null
      let type = 'application/octet-stream'
      if (p.request.method !== 'GET') body = null
      else if (path === '/') (body = Buffer.from(PDF_PAGE)), (type = 'text/html; charset=utf-8')
      else if (path === '/document') body = bytes
      else if (PDF_FILES.test(path)) {
        try {
          body = readFileSync(join(PDF_DIR, path))
          type = PDF_TYPES[extname(path)] ?? type
          if (path.endsWith('.ts')) body = Buffer.from(stripTypeScriptTypes(body.toString('utf8')))
        } catch {
          /* not in this version of pdf.js */
        }
      }
      if (!body) return browser.send('Fetch.failRequest', { requestId: p.requestId, errorReason: 'BlockedByClient' }, session)
      return browser.send('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: 200, responseHeaders: Object.entries({ ...PDF_HEADERS, 'Content-Type': type }).map(([name, value]) => ({ name, value })), body: body.toString('base64') }, session)
    }
    browser.on = (method, p, session) => {
      if (method === 'Fetch.requestPaused') serve(p, session).catch(() => {})
      else if (method === 'Page.loadEventFired' && session === page) loaded()
      else if (method === 'Page.javascriptDialogOpening') browser.send('Page.handleJavaScriptDialog', { accept: false }, session).catch(() => {})
      else if (method === 'Inspector.targetCrashed') browser.close()
    }
    await browser.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] })
    await browser.send('Browser.setDownloadBehavior', { behavior: 'deny' })
    for (const domain of ['Page', 'Inspector']) await browser.send(`${domain}.enable`, {}, page)
    await browser.send('Page.navigate', { url: `${PDF_ORIGIN}/` }, page)
    await Promise.race([ready, sleep(LIMITS.loadMs)])
    const run = async (expression: string) => {
      const r = await browser.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, page, LIMITS.pdfPageMs)
      if (r.exceptionDetails) throw new Error(cut(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text))
      return r.result?.value
    }
    const opened = (await run('job.open()')) as { pages?: number; refused?: string }
    if (opened.refused) return { refused: cut(opened.refused, 200) }
    const pages = Number(opened.pages) || 0
    const answer: PdfAnswer = { pages, read: [], pictures: [], stopped: '' }
    let chars = 0
    const stop = (why: PdfAnswer['stopped']) => ((answer.stopped = why), { result: answer })
    for (const [from, to] of ask.ranges) {
      for (let n = from; n <= Math.min(to ?? pages, pages); n++) {
        if (answer.read.length >= LIMITS.pdfPages) return stop('more')
        if (answer.read.length && Date.now() - started > LIMITS.pdfSoftMs) return stop('time')
        try {
          const got = (await run(`job.read(${n})`)) as { text: string; letters: number; wanted: boolean }
          const text = cut(got.text, LIMITS.pdfPageChars)
          const room = answer.pictures.length < ask.pictures
          if (answer.read.length && (chars + text.length > ask.chars || (got.wanted && got.letters < 20 && !room))) return stop('more')
          answer.read.push({ page: n, text, wanted: got.wanted })
          chars += text.length
          if (got.wanted && room) {
            const picture = (await run(`job.picture(${n}, ${LIMITS.pdfPictureBytes})`)) as { data: string; width: number; height: number } | null
            if (picture) answer.pictures.push({ page: n, data: picture.data, width: picture.width, height: picture.height })
          }
        } catch (e) {
          if (gone.aborted) throw e
          process.stderr.write(`browser: a PDF page could not be read: ${(e as Error).message}\n`)
          answer.stuck = n
          return stop('stuck')
        }
      }
    }
    return { result: answer }
  } finally {
    clearTimeout(deadline)
    gone.removeEventListener('abort', kill)
    browser.close()
  }
}

// --- the server ------------------------------------------------------------------------------------

const jobs = new Map<string, Map<number, (f: Fetched) => void>>()

// One Chromium at a time. Views and PDFs wait in lines of their own, and when both wait they take turns.
type Kind = 'view' | 'pdf'
const lines: Record<Kind, (() => Promise<void>)[]> = { view: [], pdf: [] }
let busy = false
let last: Kind = 'pdf'
function next() {
  if (busy) return
  const other: Kind = last === 'view' ? 'pdf' : 'view'
  const kind = lines[other].length ? other : last
  const work = lines[kind].shift()
  if (!work) return
  busy = true
  last = kind
  work()
    .catch((e) => process.stderr.write(`browser: ${(e as Error).message}\n`))
    .finally(() => {
      busy = false
      next()
    })
}
/** False when that line is full. */
function enqueue(kind: Kind, work: () => Promise<void>): boolean {
  if (lines[kind].length >= LIMITS.queue) return false
  lines[kind].push(work)
  next()
  return true
}

const reply = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { 'Content-Type': 'application/json', Connection: 'close' })
  res.end(JSON.stringify(body))
}

async function raw(req: IncomingMessage, cap: number): Promise<Buffer | null> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const c of req) {
    size += (c as Buffer).length
    if (size > cap) return null
    chunks.push(c as Buffer)
  }
  return Buffer.concat(chunks)
}

function parsed(text: string): J | null {
  try {
    const v = JSON.parse(text)
    return v && typeof v === 'object' ? (v as J) : null
  } catch {
    return null
  }
}

const body = async (req: IncomingMessage, cap: number) => parsed((await raw(req, cap))?.toString('utf8') ?? '')

/** What to read of a PDF, checked; null when it is not as expected. */
function pdfAsk(v: J | null): PdfAsk | null {
  const whole = (n: unknown, min: number) => Number.isInteger(n) && (n as number) >= min
  if (!v || !Array.isArray(v.ranges) || !v.ranges.length || v.ranges.length > 100 || !whole(v.chars, 1) || !whole(v.pictures, 0)) return null
  if (!v.ranges.every((r: unknown) => Array.isArray(r) && whole(r[0], 1) && (r[1] === null || whole(r[1], r[0])))) return null
  return { ranges: v.ranges, chars: v.chars, pictures: Math.min(v.pictures, LIMITS.pdfPictures) }
}

async function handlePdf(req: IncomingMessage, res: ServerResponse, url: URL) {
  if (req.method === 'GET') return reply(res, 200, { ok: true })
  if (req.method !== 'POST') return reply(res, 405, { error: 'not found' })
  const ask = pdfAsk(parsed(url.searchParams.get('ask') ?? ''))
  if (!ask) return reply(res, 400, { error: 'bad request' })
  const bytes = await raw(req, LIMITS.pdfBytes)
  if (!bytes) return reply(res, 413, { error: 'too large' })
  const gone = new AbortController()
  res.on('close', () => gone.abort())
  const queued = enqueue('pdf', async () => {
    if (gone.signal.aborted) return
    try {
      reply(res, 200, await readPdf(bytes, ask, gone.signal))
    } catch (e) {
      if (gone.signal.aborted) return
      process.stderr.write(`browser: a PDF failed: ${(e as Error).message}\n`)
      reply(res, 200, { error: e instanceof Unresponsive ? 'slow' : 'failed' })
    }
  })
  if (!queued) reply(res, 503, { error: 'busy' })
}

async function handle(req: IncomingMessage, res: ServerResponse) {
  if (req.method === 'GET' && req.url === '/health') {
    // Start a browser and ask what it is: a sandbox that can't start shows here.
    const b = new Browser(200, 200)
    try {
      const v = await b.send('Browser.getVersion')
      return reply(res, 200, { ok: true, chromium: v.product, pdf: canReadPdfs })
    } catch {
      return reply(res, 503, { error: 'Chromium does not start here (see the browser container\'s log)' })
    } finally {
      b.close()
    }
  }
  if (req.method === 'POST' && req.url === '/fetched') {
    const got = await body(req, LIMITS.fetchedBytes)
    if (!got) return reply(res, 413, { error: 'bad or too large' })
    const waiting = jobs.get(String(got.job))
    waiting?.get(Number(got.id))?.(got as Fetched)
    waiting?.delete(Number(got.id))
    return reply(res, 200, { ok: true })
  }
  const url = new URL(req.url ?? '/', 'http://browser')
  if (canReadPdfs && url.pathname === '/pdf') return handlePdf(req, res, url)
  if (req.method !== 'POST' || req.url !== '/view') return reply(res, 404, { error: 'not found' })
  const request = await body(req, LIMITS.requestBytes)
  if (!request || !Array.isArray(request.files) || !Array.isArray(request.steps) || !Array.isArray(request.hosts) || typeof request.headers !== 'object') return reply(res, 400, { error: 'bad request' })
  let gone = false
  res.on('close', () => (gone = true))
  const queued = enqueue('view', async () => {
    if (gone) return
    const job = randomUUID()
    const asked = new Map<number, (f: Fetched) => void>()
    jobs.set(job, asked)
    let n = 0
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson', Connection: 'close' })
    const line = (v: unknown) => !res.writableEnded && res.write(`${JSON.stringify(v)}\n`)
    try {
      const result = await view(request as View, (url) => {
        const id = ++n
        line({ fetch: { job, id, url } })
        return new Promise<Fetched>((resolve) => {
          asked.set(id, resolve)
          setTimeout(() => resolve({ error: 'the CDN did not answer in time' }), 15_000).unref()
        })
      })
      line({ result })
    } catch (e) {
      process.stderr.write(`browser: view failed: ${(e as Error).message}\n`)
      line({ error: 'the viewer failed to run the page' })
    } finally {
      jobs.delete(job)
      res.end()
    }
  })
  if (!queued) reply(res, 503, { error: 'the viewer is busy: try again in a minute' })
}

mkdirSync(tmpdir(), { recursive: true })
// Leftovers of a view cut short by a restart.
for (const name of readdirSync(tmpdir())) if (name.startsWith('view-')) rmSync(join(tmpdir(), name), { recursive: true, force: true })
try {
  unlinkSync(SOCKET)
} catch {
  /* none yet */
}
const server = createServer((req, res) => {
  handle(req, res).catch((e) => {
    process.stderr.write(`browser: ${(e as Error).message}\n`)
    res.destroy()
  })
})
server.listen(SOCKET, () => {
  // The socket is on a volume only the site and this container mount: the site's user must connect.
  chmodSync(SOCKET, 0o666)
  process.stderr.write(`browser: listening on ${SOCKET}\n`)
})
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => process.exit(0))
