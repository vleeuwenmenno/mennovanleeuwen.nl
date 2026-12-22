// The app as a program on the desktop: notifications, --toggle, the tray, closing, starting again,
// attachments, a long thread and memory. Run by desktop/test/run.sh after e2e.ts's sign-in steps.

import { spawn } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { byText, check, click, finish, js, OUT, read, sh, shot, sleep, start, until, windowId } from './lib.ts'

const composer = `document.querySelector('textarea')`
const running = () => sh('pgrep -x mvl-agents | wc -l') !== '0'
const visible = () => /^\d+$/.test(windowId())
const send = async (text: string) => {
  await click(composer)
  sh(`xdotool type --delay 5 ${JSON.stringify(text)}; xdotool key Return`)
}
const ready = () => until('the page', () => js(`!!${composer}`), 30000)
const memory = () => sh(`ps -eo rss,comm | awk '/mvl-agents|WebKit/ { n = $2; s[n] += $1; t += $1 } END { for (n in s) printf "%s %d MB, ", n, s[n] / 1024; printf "together %d MB (RSS)", t / 1024 }'`) + '; ' + sh(`t=0; for p in $(pgrep 'mvl-agents|WebKit'); do n=$(awk '/^Pss:/ { print $2 }' /proc/$p/smaps_rollup); t=$((t + n)); done; echo "$((t / 1024)) MB (PSS)"`)

let app = start()
await until('sign-in', () => js(`document.body.innerText.includes('Sign in with GitHub')`), 30000)
console.log('memory signed out:', memory())
// The page may still be settling in (its service worker, the account).
await sleep(2000)
await click(byText('Sign in with GitHub'))
await ready()
await sleep(2000)
console.log('memory with an empty chat:', memory())
console.log('web process sandbox:', sh('pgrep -c bwrap') !== '0' && !sh('pgrep -c bwrap').startsWith('(failed)') ? 'on' : 'off')

// --- attachments: the system's own file chooser --------------------------------------------------------------
sh(`magick -size 200x120 gradient:red-blue /tmp/home/picture.png`)
await click(`document.querySelector('button[aria-label*="ttach"], button[title*="ttach"]')`)
await sleep(600)
shot('attach-menu')
await click(`[...document.querySelectorAll('button, [role=menuitem]')].find((e) => e.textContent.includes('From this computer'))`)
await sleep(1200)
shot('file-chooser')
sh(`xdotool key ctrl+l; sleep 0.3; xdotool type /tmp/home/picture.png; sleep 0.3; xdotool key Return`)
check('a chosen file is attached', await until('attachment', () => js(`document.body.innerText.includes('picture.png') || !!document.querySelector('img[src^="blob:"], img[src^="data:image/png"]')`), 8000))
await sleep(500)
shot('attached')
await send('What is in the picture')
await until('answer', () => js(`document.body.innerText.includes('something to watch.')`))

// --- notifications, hidden and back ----------------------------------------------------------------------------
// Sent the way the server tells pages of a finished task. (An answer in the thread the window has
// open sends none, even hidden: server/agents.ts `watched` counts the open stream.)
const thread = (await js<string>('location.pathname')).split('/')[2]
await click(byText('New chat'))
sh('/app/mvl-agents --toggle')
check('--toggle hides the window', await until('hidden', () => !visible(), 4000))
check('the page knows it is hidden', (await js('document.visibilityState')) === 'hidden')
const told = await js(`fetch('/api/notifications', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-MvL-Account': /mvlos_uid=(\\d+)/.exec(document.cookie)[1] }, body: JSON.stringify({ source: 'agents.answer', title: 'Your answer is ready', body: 'About the picture', action: { app: 'agents', props: { thread: '${thread}' } } }) }).then((r) => r.status)`)
check('a notice while hidden becomes a system notification', await until('notification', () => read('notifications.log').includes("summary: 'Your answer is ready'"), 8000), told)
await sleep(500)
shot('notification')
sh('dunstctl action 0 || dunstctl action')
await sleep(1000)
check('a click on it brings the window back, on that thread', (await until('visible', visible, 4000)) && (await until('thread', () => js(`location.pathname === '/agents/${thread}'`), 4000)), await js('location.pathname'))
sh('/app/mvl-agents')
await sleep(500)
check('starting it again only brings the window up', sh('pgrep -x mvl-agents | wc -l') === '1')
await sleep(1000)
sh('xdotool key ctrl+alt+shift+a')
const hid = await until('hidden', () => !visible(), 3000)
sh('xdotool key ctrl+alt+shift+a')
check('the global shortcut hides and shows', hid && (await until('visible', visible, 3000)))
await sleep(1000)

// --- a long thread ------------------------------------------------------------------------------------------------
await send('SHOW long')
await until('the end', () => js(`document.body.innerText.includes('Part 250') && !document.querySelector('button[aria-label^="Stop"]')`), 60000)
await sleep(2000)
const frames = await js<Record<string, number>>(`new Promise((done) => {
  const box = [...document.querySelectorAll('*')].filter((e) => e.scrollHeight > e.clientHeight + 2000 && /auto|scroll/.test(getComputedStyle(e).overflowY)).sort((a, b) => b.scrollHeight - a.scrollHeight)[0];
  const times = []; let last = performance.now(); let n = 0;
  const step = (now) => { times.push(now - last); last = now; box.scrollTop = n % 2 ? n * 60 : box.scrollHeight - n * 60; if (++n < 240) requestAnimationFrame(step); else { times.sort((a, b) => a - b); done({ height: box.scrollHeight, median: Math.round(times[120] * 10) / 10, p95: Math.round(times[228] * 10) / 10, worst: Math.round(times[239]) }) } };
  requestAnimationFrame(step) })`)
console.log('scrolling 240 frames of a long thread, ms a frame:', JSON.stringify(frames))
shot('long')
console.log('memory with the long thread:', memory())

const size = () => sh(`xdotool getwindowgeometry ${windowId()} | grep Geometry`)
sh(`xdotool windowsize ${windowId()} 1000 700`)
await sleep(800)
const resized = size()

// --- closing, with and without a tray -------------------------------------------------------------------------------
const close = () => sh(`xdotool windowclose ${windowId()} 2>/dev/null; true`)
const ask = () => sh(`xdotool getactivewindow; xdotool key alt+F4`)
ask()
check('without a tray, closing the window quits', await until('gone', () => !running(), 8000))
if (running()) close()
const tray = spawn('python3', ['desktop/test/tray.py'], { stdio: ['pipe', 'pipe', 'inherit'] })
tray.stdout.on('data', (d) => appendFileSync(`${OUT}/tray.log`, d))
await sleep(1000)
app = start('--toggle')
check('it starts again signed in', await ready())
check('with the size it had', size() === resized && resized.includes('1000x700'), size())
check('with an icon in the tray', await until('icon', () => /menu: Open, Reload, Sign out and clear, Quit/.test(read('tray.log')), 5000), read('tray.log'))
await sleep(1000)
ask()
check('with a tray, closing hides', (await until('hidden', () => !visible(), 5000)) && running())
tray.stdin.write('Open\n')
check('Open in the tray brings it back', await until('visible', visible, 5000))
await js(`void (window.marked = true)`)
tray.stdin.write('Reload\n')
check('Reload loads the page again', (await until('reloaded', () => js(`!window.marked`))) && (await ready()))
sh('pkill -f "node server/index.ts|server/index.ts"')
await sleep(500)
tray.stdin.write('Reload\n')
await sleep(5000)
shot('server-gone')
console.log('with the server gone:', await js(`document.body.innerText.slice(0, 200)`))
tray.stdin.write('Quit\n')
check('Quit in the tray quits', await until('gone', () => !running(), 5000))
tray.kill()
finish()
app
