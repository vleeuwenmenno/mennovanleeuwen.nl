// Voice calls in the page (src/data/voiceCall.ts, src/apps/AgentsCall.tsx): headless Chromium against its
// own dev server with a scratch DATA_DIR, a stand-in model and a stand-in speech service. The microphone
// is made up in the page, which plays the dictation clip into it when the check says so; the voice
// detection is the real one.
//
//   pnpm check:agents-call-ui     (CALL_UI_PORT, default 5284; CALL_UI_SHOTS=<folder outside the repo>)
//
// Checks, on the desktop, the Agents page and a phone: the button only for an admin; connecting, listening,
// a spoken message, the answer; talking over it (how fast it is silent, measured in the page) and the mark
// it leaves; a noise; mute; typing and the settings during a call; hanging up lets go of the microphone; a
// blocked microphone; the service going away; nothing wider than the screen. Muted. Exits 1 on any failure.

import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { speechStub } from './agents-call-fixture.ts'

const PORT = Number(process.env.CALL_UI_PORT ?? 5284)
if (PORT < 5170 || PORT > 5299) throw new Error('Use a port in 5170–5299')
const SHOTS = process.env.CALL_UI_SHOTS
if (SHOTS) mkdirSync(SHOTS, { recursive: true })
let failed = 0
const check = (what: string, ok: boolean, extra?: unknown) => {
  console.log(ok ? 'PASS' : 'FAIL', what, ok || extra === undefined ? '' : JSON.stringify(extra).slice(0, 600))
  if (!ok) failed++
}

const data = mkdtempSync(join(tmpdir(), 'call-ui-'))
process.env.DATA_DIR = data
const { database, encrypt, sha256 } = await import('../server/db.ts')
const { launch, newPage, sleep } = await import('./perf/cdp.ts')
const db = database()
const now = Date.now()
const sids = [1, 2].map((id) => {
  const sid = randomBytes(24).toString('hex')
  db.prepare('INSERT INTO users (id, github_id, login, github_token, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, id, `call-ui-${id}`, encrypt('none'), now, now)
  db.prepare('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(sha256(sid), id, now, now + 86400_000)
  return sid
})

const speech = await speechStub(join(data, 'speech.sock'))
speech.msPerChar = 45
const model = createServer((req, res) => {
  let raw = ''
  req.on('data', (d) => (raw += d))
  req.on('end', async () => {
    const json = (body: unknown) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))
    if (req.url === '/api/tags') return json({ models: [{ name: 'fixture' }] })
    if (req.url === '/api/show') return json({ capabilities: ['tools'], model_info: { 'x.context_length': 1_000_000 } })
    if (req.url !== '/api/chat') return json({})
    const body = JSON.parse(raw) as { stream?: boolean; messages: { role: string; content: string }[] }
    if (!body.stream) return json({ message: { role: 'assistant', content: '{"title":"A call"}' }, done: true })
    const asked = body.messages.findLast((m) => m.role === 'user' && !m.content.includes('The user is on a voice call'))?.content.replace(/^\(A note from the app[^\n]*\n\n/, '') ?? ''
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson' })
    const say = (content: string) => !res.destroyed && res.write(`${JSON.stringify({ message: { role: 'assistant', content } })}\n`)
    if (/story/.test(asked)) for (let i = 1; i <= 30; i++) say(`This is sentence number ${i} of the story. `), await sleep(100)
    else say('Here is a short answer.')
    res.end(`${JSON.stringify({ message: { role: 'assistant', content: '' }, done: true, prompt_eval_count: 10, eval_count: 10 })}\n`)
  })
})
await new Promise<void>((r) => model.listen(0, '127.0.0.1', r))

const vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(PORT), '--strictPort'], {
  env: { ...process.env, DATA_DIR: data, GITHUB_CLIENT_ID: 'x', GITHUB_CLIENT_SECRET: 'x', ADMIN_GITHUB_IDS: '1', MC_WATCH: 'off', OLLAMA_URL: `http://127.0.0.1:${(model.address() as { port: number }).port}`, OLLAMA_API_KEY: 'k', SPEECH_SOCKET: join(data, 'speech.sock') },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let log = ''
vite.stdout.on('data', (d) => (log += d))
vite.stderr.on('data', (d) => (log += d))
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(sig, () => (vite.kill(), process.exit(1)))
for (let i = 0; i < 150 && !/ready/.test(log) && vite.exitCode === null; i++) await sleep(200)
if (!/ready/.test(log)) throw new Error(`vite did not start:\n${log}`)
const origin = `http://127.0.0.1:${PORT}`

/** The page's microphone: silent until __say() plays the clip into it, or __noise() a short burst. */
const clip = readFileSync(new URL('./fixtures/dictation/clip.wav', import.meta.url)).toString('base64')
const MIC = `(() => {
  try { localStorage.setItem('omarchy.booted', '1') } catch {}
  let ctx, out, track, buffer
  const media = async () => {
    if (window.__denied) throw new DOMException('no', 'NotAllowedError')
    ctx = new AudioContext(); out = ctx.createMediaStreamDestination()
    const hum = ctx.createConstantSource(); hum.offset.value = 0; hum.connect(out); hum.start()
    buffer = await ctx.decodeAudioData(Uint8Array.from(atob('${clip}'), (c) => c.charCodeAt(0)).buffer)
    track = out.stream.getAudioTracks()[0]
    window.__track = track
    return out.stream
  }
  Object.defineProperty(navigator.mediaDevices ?? (navigator.mediaDevices = {}), 'getUserMedia', { value: media, configurable: true })
  window.__notes = []
  const start = OscillatorNode.prototype.start
  OscillatorNode.prototype.start = function (at) { window.__notes.push(Math.round(this.frequency.value)); return start.call(this, at) }
  window.__chime = () => import('/src/data/callSounds.ts').then((m) => { m.chime(ctx, 'up', out); m.chime(ctx, 'down', out) })
  window.__say = () => { const s = ctx.createBufferSource(); s.buffer = buffer; s.connect(out); s.start(); window.__saidAt = performance.now() }
  window.__noise = () => { const n = ctx.createBuffer(1, 2400, 48000), d = n.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = (Math.random() - 0.5) * 0.8 * Math.exp(-i / 600); const s = ctx.createBufferSource(); s.buffer = n; s.connect(out); s.start() }
})()`

type P = Awaited<ReturnType<typeof newPage>>
const browser = await launch(1280, 900)
let current: P | null = null
async function open(path: string, who = 0, phone = false, inject = ''): Promise<P> {
  const page = await newPage(browser, phone ? 390 : 1280, phone ? 844 : 900, `${inject}${MIC}`)
  current = page
  for (const [name, value] of [['mvlos_sid', sids[who]], ['mvlos_login', `call-ui-${who + 1}`], ['mvlos_uid', String(who + 1)], ['mvlos_cache_purge', '2']]) await page.send('Network.setCookie', { name, value, url: origin })
  if (phone) {
    await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
    await page.send('Emulation.setTouchEmulationEnabled', { enabled: true })
  }
  await page.send('Page.navigate', { url: `${origin}${path}` })
  await page.waitFor(who ? `document.body.innerText.includes('Connect a model provider')` : `!!document.querySelector('.agt-composer textarea')`)
  return page
}
const shot = async (page: P, name: string) => {
  if (!SHOTS) return
  for (const scheme of ['dark', 'light']) {
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] })
    await sleep(300)
    writeFileSync(join(SHOTS, `${name}-${scheme}.png`), Buffer.from((await page.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  }
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] })
}
const phase = (page: P) => page.eval<string>(`document.querySelector('.agt-call')?.className.replace('agt-call is-', '') ?? ''`)
const isPhase = (page: P, p: string, ms = 15_000) => page.waitFor(`document.querySelector('.agt-call')?.classList.contains('is-${p}')`, ms)
const text = (page: P, sel: string) => page.eval<string>(`document.querySelector('${sel}')?.textContent ?? ''`)
const press = (page: P, sel: string) => page.clickText(sel)
const fits = (page: P) => page.eval<boolean>(`(() => { const b = document.querySelector('.agt-call'); const r = b.getBoundingClientRect(); return document.documentElement.scrollWidth <= innerWidth && r.left >= 0 && r.right <= innerWidth && [...b.querySelectorAll('button')].every((x) => { const q = x.getBoundingClientRect(); return q.right <= innerWidth && q.width > 0 }) })()`)

try {
  const plain = await open('/agents', 1)
  await sleep(2500)
  check('an account that is no admin sees no call button', !(await plain.eval(`!!document.querySelector('.agt-call-btn')`)))
  await plain.close()

  for (const [name, path, phone] of [['the Agents page', '/agents', false], ['a phone', '/agents', true], ['the window', '/?open=agents', false]] as const) {
    console.log(`\n${name}`)
    speech.hears = []
    const page = await open(path, 0, phone)
    await page.waitFor(`!!document.querySelector('.agt-call-btn')`)
    // (The window slides in first.)
    await sleep(1500)
    await press(page, '.agt-call-btn')
    await page.waitFor(`!!document.querySelector('.agt-call')`)
    if (!phone) check(`${name}: a new chat gets its thread for the call`, true)
    await isPhase(page, 'listening', 40_000)
    check(`${name}: it connects, then listens`, (await text(page, '.agt-call-state strong')) === 'Listening')
    check(`${name}: the bar fits`, await fits(page))
    if (phone) check(`${name}: its buttons are big enough to tap`, await page.eval(`[...document.querySelectorAll('.agt-call-buttons button')].every((b) => b.offsetHeight >= 34 && b.offsetWidth >= 34)`))
    await shot(page, `${name.replace(/ /g, '-')}-listening`)

    speech.hears = ['Hello there, how are you?']
    await page.eval('window.__say()')
    await isPhase(page, 'hearing', 4000)
    await isPhase(page, 'speaking')
    check(`${name}: what was said is a message, marked as spoken`, await page.eval(`(() => { const u = [...document.querySelectorAll('.agt-user')].at(-1); return u.textContent.includes('how are you') && !!u.querySelector('.agt-spoken') })()`))
    await isPhase(page, 'listening')
    await page.waitFor(`[...document.querySelectorAll('.agt-answer')].some((a) => a.textContent.includes('short answer'))`)
    check(`${name}: and the answer is in the conversation too`, true)

    speech.hears = ['Tell me a story.', 'Stop, that is enough.']
    await page.eval('window.__say()')
    await isPhase(page, 'speaking')
    await sleep(2500)
    await shot(page, `${name.replace(/ /g, '-')}-speaking`)
    // Typing is still possible.
    await page.eval(`document.querySelector('.agt-composer textarea').focus()`)
    await page.send('Input.insertText', { text: 'typed meanwhile' })
    check(`${name}: the message box works during a call`, (await page.eval(`document.querySelector('.agt-composer textarea').value`)) === 'typed meanwhile')
    await page.eval(`(() => { const t = document.querySelector('.agt-composer textarea'); t.select(); document.execCommand('delete') })()`)
    await page.eval('window.__say()')
    await isPhase(page, 'hearing', 3000)
    await page.waitFor(`!!document.querySelector('.agt-heard')`, 12_000)
    check(`${name}: an answer that was talked over says up to where it was heard`, /You interrupted this after “/.test(await text(page, '.agt-heard')), await text(page, '.agt-heard'))
    await isPhase(page, 'speaking')

    check(`${name}: two notes up when it connected`, (await page.eval<string>(`window.__notes.join(' ')`)) === '523 784', await page.eval(`window.__notes`))

    // A short noise: never a message.
    const said = (await page.eval<number>(`document.querySelectorAll('.agt-user').length`))
    await page.eval('window.__noise()')
    await isPhase(page, 'listening')
    check(`${name}: a noise is no message, and does not end the answer`, (await page.eval<number>(`document.querySelectorAll('.agt-user').length`)) === said && speech.spoken.at(-1)!.whole)

    // Its own sounds, heard through the microphone from a loudspeaker.
    await page.eval('window.__chime().then(() => null)')
    await sleep(900)
    check(`${name}: its own sounds are not taken for a voice`, (await phase(page)) === 'listening')
    await page.eval('window.__notes.length = 0')

    await press(page, '.agt-call-mute')
    await isPhase(page, 'muted')
    await page.eval('window.__say()')
    await sleep(2500)
    check(`${name}: muted, it hears nothing`, (await phase(page)) === 'muted' && (await page.eval(`window.__track.enabled`)) === false)
    await sleep(1500)
    await press(page, '.agt-call-mute')
    await isPhase(page, 'listening')

    // The settings, with the call going on.
    if (name === 'the Agents page') {
      await press(page, '.agp-account-chip')
      await page.waitFor(`!!document.querySelector('.ctx-menu')`)
      await page.clickText('.ctx-menu .ctx-label', 'Settings')
      await page.waitFor(`!!document.querySelector('.agt-set-body')`)
      await page.eval(`import('/src/apps/AgentsSettings.tsx').then((m) => m.showAgentsSection('calls'))`)
      await page.waitFor(`document.querySelector('.agt-set-body')?.dataset.section === 'calls'`)
      check('the call goes on while the settings are open, with a way back', await page.eval(`!!document.querySelector('.agt-call.is-listening .agt-call-go')`))
      check('Settings → Agents → Calls has the voice, a sample, the pause and the language', await page.eval(`['Voice', 'Listen to the voice', 'Pause before it answers', 'Answer in the chat’s language'].every((t) => [...document.querySelectorAll('.agt-set-body strong')].some((s) => s.textContent === t))`))
      await shot(page, 'settings')
      await press(page, '.agt-call-go')
      await page.waitFor(`!!document.querySelector('.agt-composer textarea')`)
    }
    await press(page, '.agt-call-end')
    await page.waitFor(`!document.querySelector('.agt-call')`)
    check(`${name}: and two notes down when it is over`, (await page.eval<string>(`window.__notes.join(' ')`)) === '784 523', await page.eval(`window.__notes`))
    check(`${name}: hanging up lets go of the microphone`, (await page.eval(`window.__track.readyState`)) === 'ended')
    for (let i = 0; i < 40 && speech.calls; i++) await sleep(50)
    check(`${name}: and of its place`, speech.calls === 0)
    const row = db.prepare('SELECT thread_id, stats FROM agent_calls ORDER BY ended_at DESC LIMIT 1').get() as { thread_id: string; stats: string }
    const n = JSON.parse(row.stats) as { answers: { total: number }[]; cuts: number[]; stops: number[] }
    check(`${name}: silent within a tenth of a second of the first voiced frame, sure within two (${n.cuts.join()} ms, ${n.stops.join()} ms)`, n.cuts.length >= 1 && n.cuts.every((x) => x < 100) && n.stops.length >= 1 && n.stops.every((x) => x < 200), n)
    check(`${name}: the answers are timed (${n.answers.map((a) => a.total).join()} ms)`, n.answers.length >= 2 && n.answers.every((a) => a.total > 400 && a.total < 3000), n.answers)
    if (name === 'the Agents page') {
      await press(page, '.agt-toolbar [aria-label="More"]')
      await page.waitFor(`!!document.querySelector('.ctx-menu')`)
      await page.eval(`[...document.querySelectorAll('.ctx-menu .ctx-label')].find((b) => b.textContent.includes('Thread stats')).click()`)
      await page.waitFor(`!!document.querySelector('.agt-call-stats')`)
      check('the numbers are in the thread\'s stats', /Last word to first sound/.test(await text(page, '.agt-call-stats')))
      await shot(page, 'stats')
    }

    if (name === 'the window') {
      await page.eval('window.__denied = true')
      await press(page, '.agt-call-btn')
      await isPhase(page, 'ended')
      check('a blocked microphone says what to do', /blocked/.test(await text(page, '.agt-call-words')))
      await page.eval('window.__denied = false')
      await page.clickText('.agt-call button', 'Call again')
      await isPhase(page, 'listening')
      speech.down = true
      speech.close()
      await isPhase(page, 'ended')
      check('the service going away ends the call, and says so', /stopped/.test(await text(page, '.agt-call-words')), await text(page, '.agt-call-words'))
    }
    check(`${name}: no errors in the page`, !page.errors.length, page.errors)
    await page.close()
  }
} catch (e) {
  check('the check ran through', false, String((e as Error).stack ?? e))
  console.log(log.slice(-1500))
  if (current) console.log(await current.eval('document.body.innerText.slice(0, 1500)').catch(() => ''), current.errors, await current.eval('location.href').catch(() => ''))
  if (current && SHOTS) await shot(current, 'failed')
}
await browser.close()
vite.kill()
speech.close()
model.closeAllConnections()
model.close()
rmSync(data, { recursive: true, force: true })
console.log(failed ? `\n${failed} FAILED` : '\nall passed')
process.exit(failed ? 1 : 0)
