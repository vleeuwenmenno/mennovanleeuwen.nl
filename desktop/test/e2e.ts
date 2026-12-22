// The app against the real server and page, in its own web view. Run by desktop/test/run.sh.
// Prints PASS/FAIL, leaves screenshots in /out, exits 1 on any failure.

import { byText, check, click, finish, js, read, sh, shot, sleep, start, until, windowId } from './lib.ts'

const page = (rest: string) => `location.href === 'https://mvl.test${rest}'`
const composer = `document.querySelector('.agt-composer textarea, textarea')`
const count = (log: string, text: string) => read(log).split(text).length - 1
async function send(text: string) {
  await click(composer)
  sh(`xdotool type --delay 5 ${JSON.stringify(text)}; xdotool key Return`)
}
const answered = (text: string, ms = 20000) => until(`answer "${text}"`, () => js<boolean>(`document.body.innerText.includes(${JSON.stringify(text)}) && !document.querySelector('button[aria-label^="Stop"]')`), ms)

let app = start()

// --- the page ------------------------------------------------------------------------------------------
check('the live page loads and knows the app', await until('page', () => js(`${page('/agents')} && document.documentElement.dataset.nativeApp === 'agents' && document.body.innerText.includes('Sign in with GitHub')`), 30000))
const about = await js<Record<string, unknown>>(`({ ua: navigator.userAgent, secure: isSecureContext, push: 'PushManager' in window, notification: 'Notification' in window, worker: !!navigator.serviceWorker, webcodecs: typeof AudioEncoder, types: ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4'].filter((t) => MediaRecorder.isTypeSupported(t)) })`)
check('the user agent ends in the app and its version', / MvLAgentsApp\/[\w.-]+$/.test(String(about.ua)), about)
shot('signed-out')

// --- signing in: the real desktop files, xdg-open and a second start of the app ----------------------------
// The page may still be settling in (its service worker, the account).
await sleep(2000)
await click(byText('Sign in with GitHub'))
check('signing in goes through the browser and comes back', await until('signed in', () => js(`document.cookie.includes('mvlos_uid=') && !document.body.innerText.includes('Sign in with GitHub') && !!${composer}`), 25000))
check('the browser got the start for this app', /auth\/app\/start\?provider=github&challenge=[\w-]{43}&state=[\w-]{22}&app=agents/.test(read('browser.log')))
check('the page cannot read the session cookie', await js(`!document.cookie.includes('mvlos_sid')`))
await sleep(1500)
shot('signed-in')
sh(`xdg-open 'nl.mvlos.agents:/oauth?code=${'a'.repeat(43)}&state=someone-elses-state'`)
await sleep(1500)
shot('stray-redirect')
check('a redirect nobody asked for signs nobody in or out', await js(`document.cookie.includes('mvlos_uid=')`))
sh('xdotool key Return')
await sleep(300)

// --- chatting ---------------------------------------------------------------------------------------------
await send('Hello there')
await sleep(700)
shot('streaming')
check('an answer streams in', await answered('something to watch.'))
await send('SHOW code')
check('a code block', await answered('inline'))
shot('code')
await send('SHOW visual')
check('visual blocks', (await answered('And the steps')) && (await until('drawn', () => js(`document.querySelectorAll('svg text').length > 3`))))
await sleep(500)
shot('visual')

// --- links ------------------------------------------------------------------------------------------------
const before = count('server.log', 'other.test:')
await click(byText('another site', 'a'))
check('a link elsewhere opens in the browser', await until('browser', () => count('browser.log', 'https://other.test/page') === 1))
const here = await js<string>('location.href')
// The socket's JavaScript counts as a click for a second, so this waits longer.
const leave = async (what: string, code: string) => {
  await js(`void setTimeout(() => { ${code} }, 1500)`)
  await sleep(2500)
  check(what, (await js<string>('location.href')) === here, await js<string>('location.href'))
}
await leave('a script cannot take the window elsewhere', `location.href = 'https://other.test/script'`)
await leave('nor to the rest of the server', `location.href = '/?open=notes'`)
await leave('nor with a form', `const f = document.createElement('form'); f.method = 'post'; f.action = 'https://other.test/form'; document.body.append(f); f.submit()`)
await leave('nor to a document it made', `location.href = URL.createObjectURL(new Blob(['<h1>x</h1>'], { type: 'text/html' }))`)
await leave("nor to the app's own schemes", `location.href = 'tauri://localhost/index.html'`)
await leave('nor to a file', `location.href = 'file:///etc/passwd'`)
await leave('nor to the start of an app sign-in', `location.href = '/api/auth/app/start?provider=github&app=agents'`)
await leave('and opens no window without a click', `window.open('https://other.test/popup')`)
check('and none of that opened the browser', !/script|open=notes|form|popup/.test(read('browser.log')), `${count('server.log', 'other.test:') - before} requests reached the other site`)

// --- artifacts --------------------------------------------------------------------------------------------------
const probe = `<!doctype html><title>Probe</title><body style="font:20px sans-serif;background:#def"><h1>An artifact</h1><pre id=o></pre><script>
(async () => {
  const out = { origin: self.origin }
  out.internals = typeof window.__TAURI_INTERNALS__
  out.handler = typeof window.webkit?.messageHandlers?.ipc
  const cmds = ['notify', 'plugin:window-state|save_window_state', 'plugin:global-shortcut|register', 'plugin:window|close', 'plugin:app|version', 'plugin:event|emit']
  for (const cmd of cmds) {
    try { window.webkit.messageHandlers.ipc.postMessage(JSON.stringify({ cmd, callback: 1, error: 2, payload: { title: 'FROM-ARTIFACT', body: 'x' }, options: {}, __TAURI_INVOKE_KEY__: 'guess' })) } catch (e) { out.post = String(e) }
    out[cmd] = await fetch('ipc://localhost/' + encodeURIComponent(cmd), { method: 'POST', headers: { 'Tauri-Callback': '1', 'Tauri-Error': '2', 'Tauri-Invoke-Key': 'guess', 'Content-Type': 'application/json' }, body: '{"title":"FROM-ARTIFACT","body":"x"}' }).then((r) => r.status, (e) => 'refused')
  }
  try { out.parent = typeof parent.__TAURI_INTERNALS__ } catch (e) { out.parent = 'refused' }
  out.mic = await (navigator.mediaDevices?.getUserMedia({ audio: true }) ?? Promise.reject(new Error('none'))).then(() => 'granted', (e) => e.name)
  out.notification = typeof Notification === 'undefined' ? 'none' : await Notification.requestPermission().catch((e) => String(e))
  out.asset = await fetch('tauri://localhost/index.html').then((r) => r.status, () => 'refused')
  document.getElementById('o').textContent = JSON.stringify(out, null, 1)
  parent.postMessage({ probe: out }, '*')
})()
</script>`
await js(`void addEventListener('message', (e) => { if (e.data?.probe) window.probe = { ...e.data.probe, from: e.origin } })`)
const made = await js<{ status: number; body: unknown }>(`fetch('/api/artifacts', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-MvL-Account': /mvlos_uid=(\\d+)/.exec(document.cookie)[1] }, body: ${JSON.stringify(JSON.stringify({ title: 'Probe', files: [{ path: 'index.html', text: probe }] }))} }).then(async (r) => ({ status: r.status, body: await r.json() }))`)
check('an artifact is made', made.status === 200, made.status === 200 ? '' : made)
await js(`void history.pushState(null, '', '/agents/artifacts')`)
await js(`void window.dispatchEvent(new PopStateEvent('popstate'))`)
await until('gallery', () => js(`!!${byText('Probe', '*')}`))
await click(`[...document.querySelectorAll('button, a, [role=button], li')].reverse().find((e) => e.textContent.includes('Probe') && e.offsetParent)`)
check('the artifact runs in its frame', await until('probe', () => js('!!window.probe'), 20000))
await sleep(500)
shot('artifact')
const got = await js<Record<string, unknown>>('window.probe ?? {}')
check('from a frame without an origin', got.origin === 'null' && got.from === 'null', got)
check('an artifact reaches no command', got.internals === 'undefined' && got.parent !== 'object' && Object.entries(got).every(([k, v]) => !(k === 'notify' || k.startsWith('plugin:')) || v !== 200))
check('and cannot use the microphone', got.mic !== 'granted', got.mic)
check('and shows no notification', !read('app.log').includes('FROM-ARTIFACT'))

// --- the page and Tauri's commands ---------------------------------------------------------------------------------
const invoke = (cmd: string, args = '{}') => js<string>(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)}, ${args}).then((r) => 'done ' + JSON.stringify(r), (e) => 'refused: ' + e)`)
const refused: string[] = []
const commands = ['plugin:window|close', 'plugin:window|set_title', 'plugin:webview|create_webview_window', 'plugin:event|listen', 'plugin:event|emit', 'plugin:app|version', 'plugin:path|resolve_directory', 'plugin:resources|close', 'plugin:menu|new', 'plugin:tray|new', 'plugin:image|new', 'plugin:global-shortcut|register', 'plugin:window-state|save_window_state', 'plugin:single-instance|x', 'plugin:shell|open', 'plugin:fs|read_file', 'nothing']
for (const cmd of commands) if (/^refused: .*not allowed/.test(await invoke(cmd))) refused.push(cmd)
check(`the page reaches none of Tauri's own commands (${commands.length} tried)`, refused.length === commands.length, commands.filter((c) => !refused.includes(c)))
// Only a test build (or macOS) has this one at all.
check('the one command takes plain text', (await invoke('notify', `{ title: 'FROM-PAGE\\n\\u0007', body: 'y'.repeat(900) }`)).startsWith('done') && until('shown', () => /notify: "FROM-PAGE" "y{500}"\n/.test(read('app.log'))))

// --- the microphone ----------------------------------------------------------------------------------------------------
await click(byText('New chat', 'button, a')).catch(() => js(`void (location.href = '/agents')`))
await until('composer', () => js(`!!${composer}`))
await sleep(1000)
check('the camera is refused', (await js(`navigator.mediaDevices.getUserMedia({ video: true }).then(() => 'granted', (e) => e.name)`)) !== 'granted')
check('the location is refused', (await js(`new Promise((r) => navigator.geolocation ? navigator.geolocation.getCurrentPosition(() => r('granted'), (e) => r('refused ' + e.code)) : r('none'))`)) !== 'granted')
const mic = `document.querySelector('button[aria-label="Dictate"]')`
if (await until('dictation button', () => js(`!!${mic}`), 8000)) {
  await click(mic)
  await sleep(2500)
  shot('dictating')
  await click(`document.querySelector('button[aria-label="Finish dictation"]')`).catch((e) => console.log(String(e)))
  check('dictation records and is written down', await until('words', () => js(`${composer}.value.includes('words from the microphone')`)), /dictation: .*/.exec(read('server.log'))?.[0] ?? 'nothing reached the server')
} else check('there is a dictation button', false)
await js(`void (${composer}.focus())`)
sh('xdotool key ctrl+a BackSpace')

// --- model picker, settings, attachments, clipboard, downloads ----------------------------------------------------------
await click(`document.querySelector('[aria-haspopup][class*="amp"], .amp-button, button[aria-label^="Model"], button[title^="Model"]') ?? ${byText('claude', 'button')}`).catch((e) => console.log(String(e)))
await sleep(600)
shot('model-picker')
sh('xdotool key Escape')
await js(`void (location.href = '/agents/settings/overview')`)
await sleep(2500)
shot('settings')
await js(`void (location.href = '/agents')`)
await until('composer', () => js(`!!${composer}`))
await sleep(1000)
check('copying works after a click', await js(`new Promise((r) => { const b = document.createElement('button'); b.id = 'copyme'; b.textContent = 'copy'; b.style = 'position:fixed;top:120px;left:500px;z-index:9999'; b.onclick = () => navigator.clipboard.writeText('copied text').then(() => (window.copied = 'yes'), (e) => (window.copied = String(e))); document.body.append(b); r(true) })`).then(() => click(`document.querySelector('#copyme')`)).then(() => sh('timeout 2 xclip -o -selection clipboard')) === 'copied text')
await js(`void (document.querySelector('#copyme').outerHTML = '<a id=dl download="made.txt" href="' + URL.createObjectURL(new Blob(['made here'])) + '" style="position:fixed;top:120px;left:500px;z-index:9999">download</a>')`)
await click(`document.querySelector('#dl')`)
check('a file the page makes is saved', await until('download', () => sh('cat $HOME/Downloads/made*') === 'made here'), sh('ls $HOME $HOME/Downloads'))
await sleep(500)
shot('download')
sh('xdotool key Return')
await js(`void document.querySelector('#dl').remove()`)

// --- another server: signed out of the old one, and nothing of it left ----------------------------------------------------
sh('/app/mvl-agents --server http://mvl.test')
await sleep(1000)
shot('server-refused')
sh('xdotool key Return')
const sessions = await js<number>(`fetch('/api/me').then((r) => r.status)`)
sh('/app/mvl-agents --server https://nowhere.test')
await sleep(5000)
shot('no-server')
check('another server is asked for, and says it cannot be reached', await until('error page', () => js(`document.body.innerText.includes('https://nowhere.test did not answer')`), 10000), sessions)
check('its error page can do nothing', (await js(`typeof document.scripts[0]`)) === 'undefined')
sh('/app/mvl-agents --server mvl.test')
check('back on the first server it is signed out', await until('signed out', () => js(`document.body.innerText.includes('Sign in with GitHub') && !document.cookie.includes('mvlos_uid')`), 20000))

finish()
app
