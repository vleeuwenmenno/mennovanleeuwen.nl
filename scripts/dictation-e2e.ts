// Dictation in the Agents message box, end to end: headless Chromium with a fake microphone that
// plays the committed clip, against an isolated dev server (scratch DATA_DIR) whose self-hosted
// speech-to-text is a stand-in here that checks each request and answers a near miss.
//
//   pnpm check:dictation          (PORT overrides the dev server's port, 5282; WT the checkout;
//                                  SHOTS=<dir> keeps screenshots there, never in the repo)
//
// Checks: the request (model, the vocabulary in prompt and hotwords, no language when detecting,
// verbose_json, the recording's type); hold to talk, tap to latch, the keyboard shortcut and a
// phone's touch; the corrected transcript lands in the box and nothing is sent; cancel (✕, Esc,
// letting go away) uploads nothing; a blocked microphone says so; editing a dictated word and
// sending offers "Add to your vocabulary?" and Add stores it; nothing lands in DATA_DIR. Also the
// server's parts in-process: term validation, the auto-term seeding for MCP plugins (caps and
// tombstones), the queue, and the admin-only settings.
//
// The clip (scripts/fixtures/dictation/clip.wav, 3 s, 16 kHz mono) says "Please deploy Net Bird on
// Hetzner today." Made with espeak-ng (in a throwaway container, resampled to 16 kHz):
//   docker run --rm -v "$PWD/out:/out" alpine:3.20 sh -c "apk add espeak-ng && \
//     espeak-ng -v en-us -s 150 -w /out/clip.wav 'Please deploy Net Bird on Hetzner today.'"

import { randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const WT = process.env.WT ?? process.cwd()
const PORT = Number(process.env.PORT ?? 5282)
const CLIP = join(WT, 'scripts/fixtures/dictation/clip.wav')
const SHOTS = process.env.SHOTS
if (SHOTS) mkdirSync(SHOTS, { recursive: true })
const data = mkdtempSync('/tmp/mvlos-dictation-')
process.env.DATA_DIR = data
process.env.STT_CONCURRENCY = '1'
const { database, encrypt, sha256 } = await import(`${WT}/server/db.ts`)
const terms = await import(`${WT}/server/dictationTerms.ts`)
const stt = await import(`${WT}/server/stt.ts`)
const { launch, newPage, sleep } = await import(`${WT}/scripts/perf/cdp.ts`)

let failed = 0
const check = (what: string, ok: boolean, extra?: unknown) => {
  console.log(ok ? 'PASS' : 'FAIL', what, ok || extra === undefined ? '' : JSON.stringify(extra))
  if (!ok) failed++
}
const throws = (f: () => unknown) => {
  try {
    f()
    return false
  } catch {
    return true
  }
}

// ----- A scratch account ---------------------------------------------------------------------
const now = Date.now()
const sid = randomBytes(24).toString('hex')
const login = 'dictation-check'
const db = database()
db.prepare('INSERT INTO users (id, github_id, login, github_token, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(1, 1, login, encrypt('none'), now, now)
db.prepare('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(sha256(sid), 1, now, now + 86400_000)
// A model provider, so the Agents app shows its message box (nothing here talks to it).
db.prepare('INSERT INTO integrations (user_id, name, secret, created_at) VALUES (?, ?, ?, ?)').run(1, 'ollama', encrypt('none'), now)
const user = { id: 1, admin: false } as never

// ----- The server's parts, in-process ---------------------------------------------------------
{
  check('terms: a term over 64 characters is refused', throws(() => terms.addTerm(user, { term: 'x'.repeat(65) })))
  check('terms: an everyday word as a variant is refused', throws(() => terms.addTerm(user, { term: 'Seth', variants: ['said'] })))
  check('terms: more than 10 variants are refused', throws(() => terms.addTerm(user, { term: 'Many', variants: Array.from({ length: 11 }, (_, i) => `zzq${i}`) })))
  const sav = terms.addTerm(user, { term: 'Savuvo', variants: ['savufo'] })
  const again = terms.addTerm(user, { term: 'savuvo', variants: ['safe vuvo'] })
  check('terms: the same word in other capitals adds its variants instead', again.id === sav.id && again.variants.join() === 'savufo,safe vuvo', again)
  terms.addTerm(user, { term: 'Hetzner' })
  const nb = terms.addTerm(user, { term: 'NetBird' })
  terms.bumpTerms(user, [nb.id, nb.id])
  check('terms: a use is counted', terms.listTerms(user).find((t: { id: number }) => t.id === nb.id).useCount === 1)
  // MCP auto-seed (not wired up yet): caps, tombstones, removal.
  const names = Array.from({ length: 70 }, (_, i) => `Plugin${i}Name`)
  check('seed: at most 50 per origin', terms.seedAutoTerms(user, 'mcp:test', names) === 50)
  check('seed: existing terms are skipped', terms.seedAutoTerms(user, 'mcp:other', ['NetBird', 'Hetzner', 'Grafana']) === 1)
  const graf = terms.listTerms(user).find((t: { term: string }) => t.term === 'Grafana')
  check('seed: source auto with its origin', graf?.source === 'auto' && graf?.origin === 'mcp:other')
  terms.deleteTerm(user, graf.id)
  check('seed: a deleted auto term is not added again', terms.seedAutoTerms(user, 'mcp:other', ['Grafana']) === 0)
  terms.addTerm(user, { term: 'Grafana' })
  check('seed: adding it by hand clears the tombstone', terms.listTerms(user).some((t: { term: string; source: string }) => t.term === 'Grafana' && t.source === 'manual'))
  check('seed: removing a plugin removes its terms', terms.removeAutoTerms(user, 'mcp:test') === 50 && !terms.listTerms(user).some((t: { origin: string }) => t.origin === 'mcp:test'))
  terms.seedAutoTerms(user, 'mcp:x', ['Alpha One', 'Beta Two'])
  check('terms: remove all auto terms', terms.deleteAutoTerms(user) === 2 && terms.seedAutoTerms(user, 'mcp:x', ['Alpha One']) === 0)
  // The queue: one at a time; the next waits, and past its wait gets 503.
  let release!: () => void
  const first = stt.inTurn(() => new Promise<void>((r) => (release = r)))
  const second = stt.inTurn(async () => 'ran', 10_000)
  const third = stt.inTurn(async () => 'ran', 50).then(() => 'ran', (e: { status?: number }) => e.status)
  check('queue: past its wait, busy (503)', (await third) === 503)
  release()
  await first
  check('queue: a waiting one runs when the slot frees', (await second) === 'ran')
  check('debug: keeping audio is off by default', !stt.debugKeep())
}

// ----- The stand-in speech-to-text server ----------------------------------------------------
type Seen = { model: string; prompt: string | null; hotwords: string | null; language: string | null; format: string | null; type: string; size: number }
const seen: Seen[] = []
const answers: string[] = []
const mock = createServer(async (req, res) => {
  const chunks: Buffer[] = []
  for await (const c of req) chunks.push(c as Buffer)
  const send = (status: number, body: unknown) => {
    res.writeHead(status, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(body))
  }
  if (req.method === 'POST' && req.url?.startsWith('/v1/models/')) return send(200, { ok: true })
  if (req.method === 'POST' && req.url === '/v1/audio/transcriptions') {
    const form = await new Request('http://stt/', { method: 'POST', headers: req.headers as Record<string, string>, body: Buffer.concat(chunks) }).formData()
    const file = form.get('file') as File
    const s = (k: string) => (form.has(k) ? String(form.get(k)) : null)
    seen.push({ model: String(form.get('model')), prompt: s('prompt'), hotwords: s('hotwords'), language: s('language'), format: s('response_format'), type: file?.type ?? '', size: file?.size ?? 0 })
    return send(200, { text: answers.shift() ?? 'Please deploy savufo on Hetsner today.', language: 'en' })
  }
  send(404, { error: 'no' })
})
await new Promise<void>((r) => mock.listen(0, '127.0.0.1', r))
const sttUrl = `http://127.0.0.1:${(mock.address() as { port: number }).port}`

// ----- The dev server and the browsers --------------------------------------------------------
const vite = spawn(`${WT}/node_modules/.bin/vite`, ['--port', String(PORT), '--strictPort'], {
  cwd: WT,
  env: { ...process.env, DATA_DIR: data, STT_URL: sttUrl, STT_MODEL: 'test/whisper', STT_CONCURRENCY: '1', GITHUB_CLIENT_ID: 'x', GITHUB_CLIENT_SECRET: 'x', ADMIN_USERS: 'nobody', ADMIN_GITHUB_IDS: '999999', MC_WATCH: 'off' },
  stdio: ['ignore', 'pipe', 'pipe'],
})
const browsers: { close: () => Promise<void> }[] = []
const stop = async () => {
  for (const b of browsers) await b.close().catch(() => {})
  vite.kill()
  mock.close()
}
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(sig, () => void stop().finally(() => (rmSync(data, { recursive: true, force: true }), process.exit(1))))
let log = ''
vite.stdout.on('data', (d) => (log += d))
vite.stderr.on('data', (d) => (log += d))
const origin = `http://127.0.0.1:${PORT}`
for (let i = 0; i < 150 && !log.includes('ready') && vite.exitCode === null; i++) await sleep(200)
if (!log.includes('ready') || vite.exitCode !== null) throw new Error(`vite did not start:\n${log}`)

// Every request the page makes, to tell that nothing was sent.
const inject = `(() => {
  window.__calls = []
  const real = window.fetch.bind(window)
  window.fetch = (...a) => { const u = String(a[0] && a[0].url ? a[0].url : a[0]); window.__calls.push((a[1] && a[1].method || 'GET') + ' ' + u); return real(...a) }
})()`
const FAKE_MIC = ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${CLIP}`]
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'
type Opened = Awaited<ReturnType<typeof newPage>>

async function open(kind: 'phone' | 'desktop', args = FAKE_MIC): Promise<Opened> {
  const [w, h] = kind === 'phone' ? [390, 844] : [1400, 900]
  const b = await launch(w, h, args)
  browsers.push(b)
  const page = await newPage(b, w, h, inject)
  if (kind === 'phone') {
    await page.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile: true })
    await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await page.send('Emulation.setUserAgentOverride', { userAgent: IPHONE })
  }
  for (const [name, value] of [['mvlos_sid', sid], ['mvlos_login', login], ['mvlos_uid', '1']]) await page.send('Network.setCookie', { name, value, url: origin })
  await page.send('Page.navigate', { url: kind === 'phone' ? `${origin}/agents` : `${origin}/?open=agents` })
  try {
    await page.waitFor(`!!document.querySelector('.agt-mic[data-dictation="server"]')`, 90_000)
  } catch (e) {
    console.error(await page.eval(`(document.querySelector('.agt-box-bar') ?? document.body).outerHTML.slice(0, 3000)`), page.errors)
    throw e
  }
  // Past the boot screen: the button is what a tap there reaches.
  await page.waitFor(`(() => { const m = document.querySelector('.agt-mic'); const r = m.getBoundingClientRect(); return !!document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest('.agt-mic') })()`, 30_000)
  await sleep(500)
  return page
}
const BOX = `document.querySelector('textarea[aria-label="Message"]')`
const shot = async (p: Opened, name: string) => {
  if (!SHOTS) return
  const { data: png } = await p.send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(png, 'base64'))
}
const value = (p: Opened) => p.eval<string>(`${BOX}.value`)
const setValue = (p: Opened, v: string) => p.eval(`(() => { const el = ${BOX}; Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, ${JSON.stringify(v)}); el.dispatchEvent(new Event('input', { bubbles: true })) })()`)
const center = (p: Opened, sel: string) => p.eval<{ x: number; y: number }>(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`)
const mouse = async (p: Opened, type: string, x: number, y: number) => p.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 })
const sentCalls = (p: Opened) => p.eval<string[]>(`window.__calls.filter((c) => /^POST .*\\/api\\/agents\\/threads/.test(c))`)
const transcribeCalls = (p: Opened) => p.eval<number>(`window.__calls.filter((c) => /^POST .*\\/api\\/agents\\/transcribe/.test(c)).length`)
const state = (p: Opened) => p.eval<string>(`document.querySelector('.agt-mic').className`)
const hold = async (p: Opened, ms: number) => {
  const m = await center(p, '.agt-mic')
  await mouse(p, 'mouseMoved', m.x, m.y)
  await mouse(p, 'mousePressed', m.x, m.y)
  await sleep(ms)
  await mouse(p, 'mouseReleased', m.x, m.y)
}
const waitText = async (p: Opened, want: string) => {
  try {
    await p.waitFor(`${BOX}.value.includes(${JSON.stringify(want)})`, 15_000)
    return true
  } catch {
    return false
  }
}
const waitIdle = (p: Opened) => p.waitFor(`!!document.querySelector('.agt-mic.is-idle')`, 15_000)
const WANT = 'Please deploy Savuvo on Hetzner today.'

try {
  // --- Desktop: hold to talk ---
  const d = await open('desktop')
  check('desktop: the self-hosted backend is used (server recording in Chromium too)', (await d.eval<string>(`document.querySelector('.agt-mic').dataset.dictation`)) === 'server')
  check('desktop: the tooltip names the shortcut', /Ctrl\+Shift\+Space|⌘⇧Space/.test(await d.eval<string>(`document.querySelector('.agt-mic').title`)))
  await hold(d, 1800)
  check('hold: the corrected transcript is in the box', await waitText(d, WANT), { value: await value(d), state: await state(d), notices: await d.eval(`[...document.querySelectorAll('.notice')].map((n) => n.textContent)`), calls: await d.eval('window.__calls.slice(-8)'), errors: d.errors })
  const r = seen.at(-1)
  check('request: the model', r?.model === 'test/whisper', r)
  check('request: the vocabulary in the prompt', !!r?.prompt && r.prompt.includes('Savuvo') && r.prompt.includes('NetBird') && r.prompt.includes('Hetzner'), r?.prompt)
  check('request: hotwords with the top terms', !!r?.hotwords && r.hotwords.includes('NetBird'), r?.hotwords)
  check('request: no language while detecting', r?.language === null)
  check('request: verbose_json (for the language)', r?.format === 'verbose_json')
  check('request: a real recording', !!r && /^audio\/(webm|ogg|mp4)/.test(r.type) && r.size > 2000, r)
  await shot(d, 'desktop-corrected')
  check('hold: the corrections are shown', /savufo → Savuvo/.test(await d.eval<string>(`document.querySelector('.agt-dict-note')?.textContent ?? ''`)))
  check('hold: nothing was sent', (await sentCalls(d)).length === 0, await sentCalls(d))
  await waitIdle(d)

  // --- Tap to latch, tap to finish (inserted at the cursor) ---
  await setValue(d, 'Before after')
  await d.eval(`(() => { const el = ${BOX}; el.focus(); el.setSelectionRange(6, 6) })()`)
  answers.push('in between')
  await hold(d, 80)
  await sleep(1500)
  await shot(d, 'desktop-recording')
  check('tap: still recording after letting go', /is-listening/.test(await state(d)) && (await d.eval<boolean>(`!!document.querySelector('.agt-dict-time')`)))
  await hold(d, 80)
  check('tap: a second tap writes it down, at the cursor', await waitText(d, 'Before in between after'), await value(d))
  await waitIdle(d)

  // --- Cancel: ✕, Esc and letting go away; nothing uploaded ---
  await setValue(d, '')
  let before = seen.length
  await hold(d, 80)
  await sleep(1000)
  const x = await center(d, '.agt-dict-cancel')
  await d.click(x.x, x.y)
  await sleep(1500)
  check('cancel ✕: nothing uploaded, nothing in the box', seen.length === before && (await value(d)) === '' && /is-idle/.test(await state(d)))
  await hold(d, 80)
  await sleep(1000)
  await d.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await d.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await sleep(1500)
  check('cancel Esc: nothing uploaded', seen.length === before && /is-idle/.test(await state(d)))
  const m = await center(d, '.agt-mic')
  await mouse(d, 'mouseMoved', m.x, m.y)
  await mouse(d, 'mousePressed', m.x, m.y)
  await sleep(1200)
  await mouse(d, 'mouseMoved', m.x - 250, m.y - 250)
  await mouse(d, 'mouseReleased', m.x - 250, m.y - 250)
  await sleep(1500)
  check('cancel by letting go away: nothing uploaded', seen.length === before && /is-idle/.test(await state(d)))
  check('cancel: the page never posted a recording', (await transcribeCalls(d)) === 2)

  // --- The keyboard shortcut: hold Ctrl+Shift+Space in the box ---
  await d.eval(`${BOX}.focus()`)
  answers.push('Shortcut words.')
  before = seen.length
  await d.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32, modifiers: 2 | 8 })
  await sleep(1600)
  await d.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32, modifiers: 2 | 8 })
  check('shortcut: hold and let go writes it down', await waitText(d, 'Shortcut words.'), await value(d))
  check('shortcut: no space was typed', !(await value(d)).startsWith(' '))
  await waitIdle(d)
  // Focus elsewhere (the desktop, not the window): the shortcut does nothing.
  await d.eval(`document.activeElement?.blur(); document.querySelector('.window')?.classList.remove('is-focused')`)
  before = seen.length
  await d.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32, modifiers: 2 | 8 })
  await sleep(600)
  await d.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32, modifiers: 2 | 8 })
  await sleep(800)
  check('shortcut: not outside the box’s window', /is-idle/.test(await state(d)) && seen.length === before)
  check('dictation never sent a message', (await sentCalls(d)).length === 0, await sentCalls(d))

  // --- Learning: correct a dictated word, send, Add ---
  await setValue(d, '')
  // Back into the window (its first click focuses it).
  const bx = await center(d, 'textarea[aria-label="Message"]')
  await d.click(bx.x, bx.y)
  await sleep(300)
  answers.push('Ask pick seal about the router.')
  await hold(d, 1200)
  check('learn: dictated', await waitText(d, 'Ask pick seal about the router.'), { value: await value(d), state: await state(d), seen: seen.length, answers, notices: await d.eval(`[...document.querySelectorAll('.notice')].map((n) => n.textContent)`), calls: await d.eval('window.__calls.slice(-5)') })
  await waitIdle(d)
  await setValue(d, 'Ask PicSeal about the router.')
  await d.eval(`${BOX}.focus()`)
  await d.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
  await d.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
  let offered = false
  try {
    await d.waitFor(`[...document.querySelectorAll('.notice')].some((n) => n.textContent.includes('Add “PicSeal” to your vocabulary?'))`, 10_000)
    offered = true
    await shot(d, 'desktop-learn')
  } catch {}
  check('learn: "Add PicSeal to your vocabulary?" is offered', offered)
  check('learn: nothing saved before the tap', !terms.listTerms(user).some((t: { term: string }) => t.term === 'PicSeal'))
  await d.eval(`[...document.querySelectorAll('.notice')].find((n) => n.textContent.includes('PicSeal')).querySelector('.notice-buttons .btn-primary').click()`)
  await sleep(1200)
  const pic = terms.listTerms(user).find((t: { term: string }) => t.term === 'PicSeal')
  check('learn: Add stores it, with the misheard words as a variant', pic?.source === 'correction' && pic?.variants.includes('pick seal'), pic)

  // --- A blocked microphone ---
  const blockedB = await launch(1400, 900, [])
  browsers.push(blockedB)
  const bp = await newPage(blockedB, 1400, 900, inject)
  await blockedB.send('Browser.setPermission', { permission: { name: 'microphone' }, setting: 'denied', origin })
  for (const [name, value] of [['mvlos_sid', sid], ['mvlos_login', login], ['mvlos_uid', '1']]) await bp.send('Network.setCookie', { name, value, url: origin })
  await bp.send('Page.navigate', { url: `${origin}/?open=agents` })
  await bp.waitFor(`!!document.querySelector('.agt-mic[data-dictation="server"]')`, 90_000)
  await bp.waitFor(`(() => { const m = document.querySelector('.agt-mic'); const r = m.getBoundingClientRect(); return !!document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest('.agt-mic') })()`, 30_000)
  await hold(bp, 300)
  let said = false
  try {
    await bp.waitFor(`[...document.querySelectorAll('.notice')].some((n) => /Microphone blocked|No microphone/.test(n.textContent))`, 8_000)
    said = true
  } catch {}
  check('blocked: a notification says so', said, await bp.eval(`[...document.querySelectorAll('.notice')].map((n) => n.textContent)`))
  check('blocked: back to idle, nothing uploaded', /is-idle/.test(await state(bp)) && (await transcribeCalls(bp)) === 0)

  // --- A phone: touch, tap to latch and tap again ---
  const ph = await open('phone')
  answers.push('From the phone.')
  const tm = await center(ph, '.agt-mic')
  const touch = async () => {
    await ph.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: tm.x, y: tm.y }] })
    await sleep(60)
    await ph.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  }
  await touch()
  await sleep(1500)
  await shot(ph, 'phone-recording')
  check('phone: a tap latches recording', /is-listening/.test(await state(ph)))
  const fits = await ph.eval<boolean>(`(() => { const bar = document.querySelector('.agt-box-bar'); return bar.scrollWidth <= bar.clientWidth + 1 })()`)
  check('phone: the recording bar fits the box', fits)
  await touch()
  check('phone: a second tap writes it down', await waitText(ph, 'From the phone.'), await value(ph))
  // Touch-hold: start, hold, let go.
  await waitIdle(ph)
  answers.push('Held on the phone.')
  const tm2 = await center(ph, '.agt-mic')
  await ph.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: tm2.x, y: tm2.y }] })
  await sleep(1500)
  await ph.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  check('phone: touch and hold writes it down', await waitText(ph, 'Held on the phone.'), await value(ph))
  check('phone: nothing was sent', (await sentCalls(ph)).length === 0)
  // The settings page at phone width: the vocabulary fits.
  await ph.send('Page.navigate', { url: `${origin}/agents/settings/dictation` })
  await ph.waitFor(`!!document.querySelector('.agt-vocab-add')`, 60_000)
  await sleep(800)
  await shot(ph, 'phone-settings')
  check('phone: the Dictation settings fit the width', await ph.eval<boolean>(`document.documentElement.scrollWidth <= window.innerWidth + 1`))
  check('phone: the vocabulary is listed', await ph.eval<boolean>(`[...document.querySelectorAll('.agt-vocab strong')].some((e) => e.textContent.includes('PicSeal'))`))

  // --- The server's API: validation, and admin-only settings ---
  const headers = { Cookie: `mvlos_sid=${sid}`, 'X-MvL-Account': '1', 'Content-Type': 'application/json' }
  const api = (method: string, path: string, body?: unknown) => fetch(`${origin}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  check('api: the backend is reported, without its address', await api('GET', '/api/agents/transcribe').then((r) => r.json()).then((j) => j.backend === 'self-hosted' && !JSON.stringify(j).includes('127.0.0.1')))
  check('api: an everyday-word variant is refused (400)', (await api('POST', '/api/agents/dictation/terms', { term: 'Seth', variants: ['said'] })).status === 400)
  check('api: the page cannot add as the agent (stored as manual)', await api('POST', '/api/agents/dictation/terms', { term: 'Zorblax', source: 'ai' }).then((r) => r.json()).then((t) => t.source === 'manual'))
  check('api: another account’s term cannot be deleted', (await api('DELETE', '/api/agents/dictation/terms/999999')).status === 404)
  check('api: the STT settings are admin-only', (await api('GET', '/api/admin/stt')).status === 403 && (await api('PUT', '/api/admin/stt', { url: 'http://evil' })).status === 403)

  for (const p of [d, bp, ph]) check(`no page errors (${p === d ? 'desktop' : p === bp ? 'blocked' : 'phone'})`, p.errors.length === 0, p.errors)
} catch (e) {
  check(`ran to the end: ${(e as Error).message}`, false)
} finally {
  await stop()
  // Nothing about the recordings on disk: no debug folder, no audio files.
  const audio: string[] = []
  const walk = (dir: string) => {
    for (const f of readdirSync(dir)) {
      const p = join(dir, f)
      if (statSync(p).isDirectory()) walk(p)
      else if (/\.(webm|ogg|wav|mp4|m4a|aac|mp3)$/i.test(f)) audio.push(p)
    }
  }
  walk(data)
  check('disk: no stt-debug folder and no audio in DATA_DIR', !existsSync(join(data, 'stt-debug')) && audio.length === 0, audio)
  rmSync(data, { recursive: true, force: true })
}
if (failed) {
  console.error(`\n${failed} failed`)
  process.exit(1)
}
console.log('\nall passed')
process.exit(0)
