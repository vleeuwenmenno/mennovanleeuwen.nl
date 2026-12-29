// Checks that the browser's image (browser/; README "PDFs and pictures in Seafile") reads PDFs for
// real, driven by the site's side (server/agentSeafileFile.ts) against a stand-in Seafile. It starts
// the container with compose.yml's hardening and reads made-up PDFs: text, a scan, a mix, page
// ranges, a long one, one with a password, damaged and empty ones, one with scripts in it, one whose
// page never ends; that views and PDFs take turns; and that nothing is left behind.
//
//   docker build -f browser/Dockerfile -t mvlos-browser:dev .
//   BROWSER_IMAGE=mvlos-browser:dev node scripts/browser-pdf.ts
//
// BROWSER_IMAGE defaults to the released tag. SHOT_OUT=<file.jpg> keeps a page's picture. Skips,
// with a message, when Docker or the image is missing. Exits 1 on any failure.

import { execFileSync, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { User } from '../server/auth.ts'
import { fail, finish, ok as pass } from './empires-harness.ts'
import { MY_LIBRARY, putFile, startMockSeafile } from './mock-seafile.ts'
import { makePdf, type Page } from './pdf-fixtures.ts'

const check = (name: string, good: boolean, detail?: unknown) => (good ? pass(name) : fail(`${name}${detail === undefined ? '' : ` — ${JSON.stringify(detail)?.slice(0, 1500)}`}`))
const image = process.env.BROWSER_IMAGE || 'ghcr.io/vleeuwenmenno/mennovanleeuwen.nl-browser:latest'
const docker = (...args: string[]) => spawnSync('docker', args, { encoding: 'utf8' })
if (docker('image', 'inspect', image).status !== 0) {
  console.log(`SKIP: no Docker, or no image ${image} (docker build -f browser/Dockerfile -t mvlos-browser:dev .; BROWSER_IMAGE=mvlos-browser:dev)`)
  process.exit(0)
}

const data = mkdtempSync(join(tmpdir(), 'bpd-'))
const sockets = mkdtempSync(join(tmpdir(), 'bps-'))
chmodSync(sockets, 0o777) // the container's own user makes the socket in it
process.env.DATA_DIR = data
process.env.SESSION_SECRET ||= randomBytes(32).toString('hex')
process.env.BROWSER_SOCKET = join(sockets, 'browser.sock')
const name = `mvlos-browser-pdf-check-${process.pid}`
const root = resolve(import.meta.dirname, '..')

type Napi = { loadImage: (b: Buffer) => Promise<{ width: number; height: number }>; createCanvas: (w: number, h: number) => { getContext: (k: '2d') => CanvasRenderingContext2D } }
const napi = createRequire(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'))('@napi-rs/canvas') as Napi
/** How many dark pixels a picture's top quarter has (a page's first lines), and how much of all of it is coloured (its photo). */
async function look(base64: string) {
  const img = await napi.loadImage(Buffer.from(base64, 'base64'))
  const g = napi.createCanvas(img.width, img.height).getContext('2d')
  g.drawImage(img as unknown as CanvasImageSource, 0, 0)
  const px = g.getImageData(0, 0, img.width, img.height).data
  let dark = 0, colour = 0
  for (let i = 0; i < px.length; i += 4) {
    if (i < px.length / 4 && px[i] + px[i + 1] + px[i + 2] < 200) dark++
    if (Math.max(px[i], px[i + 1], px[i + 2]) - Math.min(px[i], px[i + 1], px[i + 2]) > 60) colour++
  }
  return { width: img.width, height: img.height, dark, colour: colour / (px.length / 4) }
}

const FULL: [number, number, number, number] = [0, 0, 612, 792]
const words = (n: number) => [`Page ${n} of the report has a paragraph of text here.`, 'It goes on for a few lines so the page has text.']
const mock = await startMockSeafile()
const library = mock.repos.get(MY_LIBRARY)!
const put = async (path: string, pages: Page[], more?: Parameters<typeof makePdf>[1]) => putFile(library, path, Buffer.from(await makePdf(pages, more)))

try {
  await put('/text.pdf', [{ text: words(1) }, { text: words(2) }])
  await put('/scan.pdf', Array.from({ length: 6 }, () => ({ image: FULL })))
  await put('/mixed.pdf', [{ text: words(1), image: [520, 740, 40, 30] }, { text: words(2), image: [100, 200, 400, 300] }, { text: words(3) }, { text: words(4), paths: 600 }, {}])
  await put('/long.pdf', Array.from({ length: 90 }, (_, i) => ({ text: words(i + 1) })))
  await put('/locked.pdf', [{ text: words(1) }], { password: true })
  await put('/jbig2.pdf', [{ scan: FULL }])
  await put('/blank.pdf', [{}, {}])
  await put('/script.pdf', [{ text: words(1) }], { catalog: "/OpenAction << /S /JavaScript /JS (app.alert('ran'); this.submitForm('https://example.org/x'); while (true) {}) >>" })
  await put('/heavy.pdf', [{ text: words(1) }, { text: words(2), paths: 3_000_000, flate: true }, { text: words(3) }])
  putFile(library, '/damaged.pdf', Buffer.from('%PDF-1.4\nthis is not really one \0\0\0'))

  const hardening = ['--network', 'none', '--read-only', '--user', '10002:10002', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--security-opt', `seccomp=${join(root, 'browser/seccomp.json')}`, '--pids-limit', '256', '--memory', '1g', '--memory-swap', '1g', '--cpus', '2', '--shm-size', '256m', '--tmpfs', '/tmp:size=256m,mode=1777']
  execFileSync('docker', ['run', '-d', '--name', name, ...hardening, '-v', `${sockets}:/run/browser`, image], { stdio: 'pipe' })
  for (let i = 0; i < 100 && !existsSync(process.env.BROWSER_SOCKET); i++) await new Promise((r) => setTimeout(r, 100))

  const { database, encrypt } = await import('../server/db.ts')
  const now = Date.now()
  database().prepare('INSERT INTO users (id, github_id, login, github_token, created_at, updated_at) VALUES (1, 1, ?, ?, ?, ?)').run('browser-check', encrypt('none'), now, now)
  database().prepare('INSERT INTO integrations (user_id, name, secret, created_at) VALUES (1, ?, ?, ?)').run('seafile', encrypt(JSON.stringify({ url: mock.base, username: 'check@example.com', token: 'mock-token', name: 'Check', version: '12' })), now)
  const user = { id: 1, githubId: 1, login: 'browser-check', name: null, avatar: null, githubToken: 'none', githubScopes: [], admin: true } as User
  const { readSeafileFile, pdfAnswer } = await import('../server/agentSeafileFile.ts')
  const { runViewTool, browserHealth } = await import('../server/agentArtifactView.ts')
  const { createArtifact } = await import('../server/artifactStore.ts')
  type Answer = { pdf: { pages: number; read: string; pictures?: number[] }; content: string; more?: string }
  const read = async (path: string, pages?: unknown, signal = new AbortController().signal) => {
    const started = Date.now()
    const f = await readSeafileFile(user, { repo: MY_LIBRARY, path, pages, chars: 16_000 }, signal)
    if (f.kind !== 'pdf') throw new Error(`read as ${f.kind}`)
    return { ...(pdfAnswer(f, null) as unknown as Answer), pictures: f.pictures, ms: Date.now() - started }
  }
  const refusal = (path: string, pages?: unknown) => read(path, pages).then((r) => `read: ${JSON.stringify(r).slice(0, 300)}`, (e: Error) => e.message)

  const health = await browserHealth()
  check(`Chromium starts, and says it reads PDFs (${health.message})`, health.ok && !/too old/.test(health.message), health)

  const text = await read('/text.pdf')
  check(`Text: page by page, no pictures (${text.ms} ms)`, text.pdf.pages === 2 && text.pdf.read === '1-2' && /^\[page 1\]\nPage 1 of the report[^]*\[page 2\]\nPage 2 of the report/.test(text.content) && !text.pictures.length && !text.more, text)
  const scan = await read('/scan.pdf')
  check(`A scan: its first 3 pages as pictures, and how to read on (${scan.ms} ms)`, scan.pdf.read === '1-3' && scan.pdf.pictures?.join() === '1,2,3' && /pages "4-6"/.test(scan.more ?? ''), { ...scan, pictures: scan.pictures.length })
  const seen = await look(scan.pictures[0].data)
  check(`…a picture that shows the page (${JSON.stringify(seen)})`, Math.max(seen.width, seen.height) === 1400 && seen.colour > 0.5)
  const on = await read('/scan.pdf', '4-6')
  check('…and the next ones when asked', on.pdf.pictures?.join() === '4,5,6' && !on.more, on.pdf)
  const mixed = await read('/mixed.pdf')
  check('A mix: only the photo and drawing pages pictured, not the logo; an empty page is said', mixed.pdf.pictures?.join() === '2,4' && mixed.pdf.read === '1-5' && /\[page 5: empty\]/.test(mixed.content) && !mixed.more, { ...mixed, pictures: 0 })
  const page = await look(mixed.pictures[0].data)
  check(`…with its text drawn too: the fonts are there (${page.dark} dark pixels)`, page.dark > 500, page)
  if (process.env.SHOT_OUT) writeFileSync(process.env.SHOT_OUT, Buffer.from(mixed.pictures[0].data, 'base64'))
  const office = await look((await read('/jbig2.pdf')).pictures[0]?.data ?? '').catch((e: Error) => ({ dark: 0, width: 1, height: 1, why: e.message }))
  check('A scan in JBIG2, as office scanners write them: its decoder works here', office.dark > (office.width * office.height) / 5, office)
  const long = await read('/long.pdf')
  check(`A long one: 40 pages at once, then how to read on (${long.ms} ms)`, long.pdf.read === '1-40' && /pages "41-90"/.test(long.more ?? ''), { pdf: long.pdf, more: long.more })
  const some = await read('/long.pdf', '2, 50-51, 89-')
  check('Pages by a list and ranges', some.pdf.read === '2, 50-51, 89-90' && some.content.includes('Page 89 of') && !some.content.includes('Page 3 of') && !some.more, some)
  check('A page it does not have: says how many there are', /has 2 pages: there is no page 7/.test(await refusal('/text.pdf', 7)))
  check('A password: said plainly', /has a password/.test(await refusal('/locked.pdf')))
  check('Damaged: said plainly', /could not be read: it is damaged/.test(await refusal('/damaged.pdf')))
  check('Empty: said plainly', /no text or pictures/.test(await refusal('/blank.pdf')))
  const script = await read('/script.pdf')
  check('A PDF with a script that runs on opening: only read, the script never runs', script.content.includes('Page 1 of the report') && script.ms < 15_000, script)
  const heavy = await read('/heavy.pdf').then((r) => r, (e: Error) => e.message)
  check(`A page with 3 million shapes: bounded, and the pages before it are read (${typeof heavy === 'string' ? heavy : `${heavy.ms} ms, ${heavy.pdf.read}, ${heavy.more ?? ''}`})`, typeof heavy !== 'string' && heavy.pdf.read.startsWith('1') && heavy.ms < 40_000, heavy)
  check('…and the next PDF reads as before', (await read('/text.pdf')).pdf.read === '1-2')

  // Turns: a view asked for while PDFs wait comes after at most the one being read.
  const shown = await createArtifact(1, { title: 'Page', files: [{ path: 'index.html', text: '<title>Shown</title><p>Hello' }], author: 'user' })
  const order: string[] = []
  const first = read('/scan.pdf').then(() => order.push('pdf 1'))
  await new Promise((r) => setTimeout(r, 300))
  const others = [read('/long.pdf').then(() => order.push('pdf 2')), read('/mixed.pdf').then(() => order.push('pdf 3'))]
  const view = runViewTool(user, { id: shown.id }).then((r) => (order.push('view'), r))
  await Promise.all([first, ...others])
  check(`A view waits for one PDF, not for all of them (${order.join(', ')})`, (await view).pictures.length === 1 && order.indexOf('view') < order.indexOf('pdf 3'), order)

  // Stopping: the browser for it is gone at once, not after its time.
  const ctl = new AbortController()
  const stopped = read('/heavy.pdf', '2', ctl.signal).then(() => 'read', () => 'stopped')
  setTimeout(() => ctl.abort(), 1500)
  check('Stop ends a read under way', (await stopped) === 'stopped')
  await new Promise((r) => setTimeout(r, 1000))
  const left = docker('exec', name, 'sh', '-c', 'ls /tmp; for p in /proc/[0-9]*; do tr "\\0" " " < $p/cmdline 2>/dev/null | grep -q "^[^ ]*headless" && echo process; done; true').stdout.trim()
  check('Nothing is left behind: no profile, no process', left === '', left)
  check('The container has no network', docker('exec', name, 'ls', '/sys/class/net').stdout.trim() === 'lo')
  const parts = docker('exec', name, 'sh', '-c', 'find /opt/browser/pdf -name "*sandbox*" -o -name "*viewer*"').stdout.trim()
  check("pdf.js's viewer and the part that runs a PDF's scripts are not in the image", parts === '', parts)
  if (process.env.CHECK_LOG) console.log(docker('logs', name).stderr)
} finally {
  docker('rm', '-f', name)
  await mock.close()
  rmSync(data, { recursive: true, force: true })
  rmSync(sockets, { recursive: true, force: true })
}
finish()
