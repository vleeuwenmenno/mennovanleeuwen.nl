import { randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { extname, join, normalize, sep } from 'node:path'
import { brotliCompressSync, constants as zlibConstants, gzipSync } from 'node:zlib'
import { handleApi } from './api.ts'
import { empiresUpgrade, startEmpires } from './empires.ts'
import { startAgents } from './agents.ts'
import { callUpgrade } from './agentCall.ts'
import { startStt } from './stt.ts'
import { startAgentTasks } from './agentTasks.ts'
import { startCheckin } from './agentCheckin.ts'
import { startMinecraftWatch } from './minecraft.ts'
import { startNotifications } from './watchers.ts'
import { SECURITY, cachePurge, documentCsp } from './http.ts'
import { GAME_CATALOG } from '../src/apps/games/catalog.ts'
import { checkArtifactsConfig, handleArtifactHost, handleArtifactRender, onArtifactsHost } from './artifactRender.ts'
import { handleArtifactShare } from './artifactShares.ts'
import { APP_PAGE, appHead, handleArtifactApp } from './artifactApp.ts'

// Serves the built site and the /api routes in server/api.ts: live status, GitHub sign-in,
// synced desktop state and code search, plus the Empires At War multiplayer WebSocket
// (server/empires.ts) and that of voice calls (server/agentCall.ts). No dependencies, just Node.

const ROOT = join(import.meta.dirname, '..', 'dist')
const PORT = Number(process.env.PORT ?? 80)

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  // pdf.js's worker is a module: served as anything else, the browser refuses to run it.
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.wasm': 'application/wasm',
}

/** Hashed bundles never change; data snapshots refresh per release; the page itself always revalidates. */
function cacheFor(path: string) {
  if (path.startsWith('/assets/')) return 'public, max-age=31536000, immutable'
  if (path.endsWith('.json')) return 'public, max-age=300'
  return 'no-cache'
}

// The build writes a Brotli (.br) and a gzip (.gz) copy next to each text file (the precompress
// plugin in vite.config.ts): sent to browsers that accept them, the raw file to the rest.
const COMPRESSIBLE = new Set(['.js', '.mjs', '.css', '.html', '.svg', '.json', '.webmanifest', '.txt', '.wasm'])
const VARIANTS = [
  { encoding: 'br', suffix: '.br' },
  { encoding: 'gzip', suffix: '.gz' },
] as const
type Encoding = (typeof VARIANTS)[number]['encoding']

/**
 * The encodings an Accept-Encoding header allows, the most preferred (highest q) first, Brotli
 * before gzip when they tie. A Range request gets none: a range of the raw file is what it asks
 * for, never of a compressed one.
 *
 * `identity;q=0` (refusing the raw file) is not honoured with a 406: when neither copy fits, the
 * raw file is sent anyway, which every browser accepts.
 */
function accepted(req: IncomingMessage): Encoding[] {
  const header = req.headers['accept-encoding']
  if (req.headers.range || typeof header !== 'string') return []
  const q = new Map<string, number>()
  for (const part of header.toLowerCase().split(',')) {
    const [name, ...params] = part.trim().split(';')
    if (!name) continue
    const qp = params.map((p) => p.trim()).find((p) => p.startsWith('q='))
    const value = qp ? Number(qp.slice(2)) : 1
    q.set(name.trim(), Number.isFinite(value) ? value : 0)
  }
  const weight = (e: Encoding) => q.get(e) ?? q.get('*') ?? 0
  // VARIANTS is in tie order (br, then gzip), and the sort is stable.
  return VARIANTS.map((v) => v.encoding)
    .filter((e) => weight(e) > 0)
    .sort((a, b) => weight(b) - weight(a))
}

async function file(path: string) {
  // Resolve inside ROOT only: normalize, then refuse anything that climbs out.
  const full = normalize(join(ROOT, decodeURIComponent(path)))
  if (full !== ROOT && !full.startsWith(ROOT + sep)) return null
  const s = await stat(full).catch(() => null)
  return s?.isFile() ? { full, size: s.size } : null
}

// mennovanleeuwen.nl/cv is Menno's CV (src/os/cvMode.ts): the same app, with the page title,
// description and link preview of the CV, so a shared /cv link shows his card.
const CV_META = `<title>Menno van Leeuwen — MvL OS</title>
    <meta name="description" content="Menno van Leeuwen, DevOps engineer. A CV you can boot: projects, open source contributions and a terminal that actually works." />
    <meta property="og:title" content="Menno van Leeuwen — MvL OS" />
    <meta property="og:description" content="DevOps engineer. Builder of Boltwarden, Savuvo, Pepper and Omasoloist." />`
const CV_NOSCRIPT = `<noscript>
      <main style="font-family:sans-serif;max-width:40rem;margin:3rem auto;padding:0 1rem;color:#ddd">
        <h1>Menno van Leeuwen</h1>
        <p>DevOps engineer. This site is a small operating system and needs JavaScript.</p>
        <p>Projects: Savuvo, Boltwarden, Pepper, Omasoloist. GitHub: <a href="https://github.com/vleeuwenmenno">vleeuwenmenno</a>.</p>
      </main>
    </noscript>`

// mennovanleeuwen.nl/play/<game> is one game on a page of its own (src/os/playMode.ts), and /play
// the list of them: a shared link shows the game's name and what it is, not the desktop's card.
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const PLAY_PATH = /^\/play(?:\/([^/]+))?\/?$/
function playHead(path: string): { key: string; meta: string; noscript: string } | null {
  const m = PLAY_PATH.exec(path)
  if (!m) return null
  const game = m[1] ? GAME_CATALOG.find((g) => g.id === m[1]) : undefined
  const title = game ? `${game.name} · MvL OS` : 'Arcade · MvL OS'
  const description = game ? `${game.blurb.replace(/[.!?]$/, '')}. Free to play in your browser, nothing to install.` : `Small games to play in your browser: ${GAME_CATALOG.map((g) => g.name).join(', ')}.`
  return {
    // A link to a game that doesn't exist gets the list (the page says so), so it shares the list's.
    key: game ? `play:${game.id}` : 'play',
    meta: `<title>${esc(title)}</title>
    <meta name="description" content="${esc(description)}" />
    <meta property="og:title" content="${esc(title)}" />
    <meta property="og:description" content="${esc(description)}" />`,
    noscript: `<noscript>
      <main style="font-family:sans-serif;max-width:40rem;margin:3rem auto;padding:0 1rem;color:#ddd">
        <h1>${esc(game?.name ?? 'Arcade')}</h1>
        <p>${game ? 'This game needs' : 'These games need'} JavaScript. Made by Menno van Leeuwen for <a href="/">MvL OS</a>.</p>
      </main>
    </noscript>`,
  }
}

// mennovanleeuwen.nl/agents is the Agents app on a page of its own (src/os/agentsPageMode.ts), and
// /agents/<thread>, /agents/settings/<section> and the like places on it: a shared link says what the
// page is, never what a thread holds (threads are private to their account).
const AGENTS_PATH = /^\/agents(?:\/[^/]+){0,2}\/?$/
const AGENTS_META = `<title>Agents · MvL OS</title>
    <meta name="description" content="A research assistant that searches, reads and works for you. Part of MvL OS." />
    <meta property="og:title" content="Agents · MvL OS" />
    <meta property="og:description" content="A research assistant that searches, reads and works for you. Part of MvL OS." />`
const AGENTS_NOSCRIPT = `<noscript>
      <main style="font-family:sans-serif;max-width:40rem;margin:3rem auto;padding:0 1rem;color:#ddd">
        <h1>Agents</h1>
        <p>This page needs JavaScript. It is part of <a href="/">MvL OS</a>.</p>
      </main>
    </noscript>`
// The Agents page installs as an app of its own (public/agents.webmanifest), with its own icon and
// name on the home screen, so its pages link that manifest instead of MvL OS's.
const AGENTS_HEAD = (html: string) =>
  html
    .replace('href="/manifest.webmanifest"', 'href="/agents.webmanifest"')
    .replace('href="/icons/apple-touch-icon.png"', 'href="/icons/agents-apple-touch-icon.png"')
    .replace('<meta name="apple-mobile-web-app-title" content="MvL OS" />', '<meta name="apple-mobile-web-app-title" content="Agents" />')
    .replace('<link rel="icon" href="/favicon.svg" type="image/svg+xml" />', '<link rel="icon" href="/icons/agents.svg" type="image/svg+xml" />')
    // Its text is the system's sans-serif: the desktop's font (JetBrains Mono) only shows in code there.
    .replace(/\n\s*<!-- The UI's font[^\n]*-->\n\s*<link rel="preload"[^>]*as="font"[^>]*>/, '')

const NONCE = '__CSP_NONCE__'
/** index.html with another page's title, description, link preview and noscript text (or as built, for
 * `meta` undefined), made once per page. Scripts and modulepreload links carry a nonce placeholder
 * that serve() fills per response, see documentCsp. */
const templates = new Map<string, Promise<string>>()
function indexTemplate(full: string, key: string, meta?: string, noscript?: string, head?: (html: string) => string): Promise<string> {
  let t = templates.get(key)
  if (!t) {
    t = readFile(full, 'utf8').then((html) => {
      if (head) html = head(html)
      if (meta !== undefined) html = html.replace(/<!-- meta[^>]*-->[\s\S]*?<!-- \/meta -->/, meta)
      if (noscript !== undefined) html = html.replace(/<!-- noscript -->[\s\S]*?<!-- \/noscript -->/, noscript)
      return html.replace(/<(script|link rel="modulepreload")(?=[\s>])/g, `<$1 nonce="${NONCE}"`)
    })
    t.catch(() => templates.delete(key))
    templates.set(key, t)
  }
  return t
}

/** One request: an /api route, or a file of the built site. */
async function serve(req: IncomingMessage, res: ServerResponse) {
  let path: string
  try {
    path = new URL(req.url ?? '/', 'http://localhost').pathname
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain', ...SECURITY }).end('Bad request\n')
    return
  }

  if (await handleArtifactHost(req, res, path)) return

  if (await handleApi(req, res)) return

  // Artifacts: their files, sandboxed by header (/a/r/<token>/…), and public share pages (/a/s/<token>).
  if (path.startsWith('/a/') && ((await handleArtifactRender(req, res, path)) || (await handleArtifactShare(req, res, path)))) return

  // An artifact's own page: its manifest and icons (server/artifactApp.ts).
  if (path.startsWith('/app/') && handleArtifactApp(req, res, path)) return

  // A share from the phone's share sheet to the installed Agents app (the share_target in
  // public/agents.webmanifest). The service worker takes it (pwa/sw.js) and keeps it for the page,
  // which never needs the session cookie a cross-site POST would not carry (it is SameSite=Lax).
  // This is reached only without the worker (not installed yet, or blocked): nothing is kept or
  // done, and the page says the share did not arrive.
  if (req.method === 'POST' && /^\/agents\/share\/?$/.test(path)) {
    req.resume()
    res.writeHead(303, { Location: '/agents?share=missed', 'Cache-Control': 'no-store', ...SECURITY }).end()
    return
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' }).end()
    return
  }
  if (path === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'text/plain' }).end('ok\n')
    return
  }

  let found = await file(path).catch(() => null)
  let served = path
  // Unknown paths get the app: its own pages (/cv, /play/<game>, /agents) and stray links, which shouldn't 404.
  if (!found && !extname(path)) {
    found = await file('/index.html')
    served = '/index.html'
  }
  if (!found) {
    res.writeHead(404, { 'Content-Type': 'text/plain', ...SECURITY }).end('Not found\n')
    return
  }
  // A game's own page has a document of its own, without the desktop (play.html).
  const play = playHead(served === '/play.html' ? '/play' : path)
  if (play && served !== '/play.html') {
    const own = await file('/play.html')
    if (own) [found, served] = [own, '/play.html']
  }
  // An artifact's own page has a document of its own too (app.html), with the artifact's name and icon
  // for its signed-in owner only.
  const app = /^\/app(\/|$)/.test(path) && served === '/index.html' ? await file('/app.html') : null
  if (app) [found, served] = [app, '/app.html']
  if (served === '/index.html' || served === '/play.html' || served === '/app.html') {
    const id = APP_PAGE.exec(path)?.[1]
    const template = app
      ? await indexTemplate(found.full, 'artifact-app').then((html) => (id ? appHead(req, id, html) : html))
      : play
      ? await indexTemplate(found.full, play.key, play.meta, play.noscript)
      : /^\/cv\/?$/.test(path)
        ? await indexTemplate(found.full, 'cv', CV_META, CV_NOSCRIPT)
        : AGENTS_PATH.test(path)
          ? await indexTemplate(found.full, 'agents', AGENTS_META, AGENTS_NOSCRIPT, AGENTS_HEAD)
          : await indexTemplate(found.full, 'app')
    // A fresh nonce for every response, so the page is made and compressed per request (a few
    // kilobytes, so cheap at a lower setting than the build's own copies).
    const nonce = randomBytes(16).toString('base64')
    const raw = Buffer.from(template.replaceAll(NONCE, nonce))
    const encoding = accepted(req)[0]
    const body = encoding === 'br' ? brotliCompressSync(raw, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 } }) : encoding === 'gzip' ? gzipSync(raw) : raw
    res.writeHead(200, {
      'Content-Type': TYPES['.html'],
      'Content-Length': body.length,
      ...(encoding && { 'Content-Encoding': encoding }),
      Vary: 'Accept-Encoding',
      // An artifact's page may name it: nothing keeps a copy.
      'Cache-Control': app ? 'no-store' : 'no-cache',
      ...SECURITY,
      'Content-Security-Policy': documentCsp(nonce),
      ...cachePurge(req),
    })
    res.end(req.method === 'HEAD' ? undefined : body)
    return
  }
  // The compressed copy the browser takes, if the build made one; otherwise the file itself.
  const compressible = COMPRESSIBLE.has(extname(found.full))
  let send = found
  let encoding: Encoding | undefined
  if (compressible) {
    for (const e of accepted(req)) {
      const v = VARIANTS.find((x) => x.encoding === e)!
      const s = await stat(found.full + v.suffix).catch(() => null)
      if (s?.isFile()) {
        send = { full: found.full + v.suffix, size: s.size }
        encoding = e
        break
      }
    }
  }
  res.writeHead(200, {
    // The type of the file asked for, not of its .br/.gz copy.
    'Content-Type': TYPES[extname(found.full)] ?? 'application/octet-stream',
    'Content-Length': send.size,
    ...(encoding && { 'Content-Encoding': encoding }),
    ...(compressible && { Vary: 'Accept-Encoding' }),
    'Cache-Control': cacheFor(served),
    ...SECURITY,
  })
  if (req.method === 'HEAD') res.end()
  else createReadStream(send.full).pipe(res)
}

// Anyone can send anything: a request that breaks something gets an error, and the server and
// everyone else's requests go on.
// The last line of defence: logged, and the server stays up (a restart would end every battle,
// Agents turn and upload in flight).
process.on('uncaughtException', (e) => console.error('uncaught:', e))
process.on('unhandledRejection', (e) => console.error('unhandled rejection:', e))

// A wrong ARTIFACTS_ORIGIN stops the server here, rather than failing every request.
checkArtifactsConfig()
// Battles and lobbies carried over from before a restart, before anyone can connect.
startEmpires()
// Agents turns a crash cut off are marked as interrupted, and a restart marks the running ones.
startAgents()
startStt()
// Background agent tasks: runs a restart cut off are tried again, then the scheduler starts (AGENT_TASKS=off leaves it off).
startAgentTasks()
startCheckin()

createServer((req, res) => {
  serve(req, res).catch((e: unknown) => {
    console.error('request failed:', (e as Error)?.message ?? e)
    if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain', ...SECURITY }).end('Something went wrong\n')
    else res.destroy()
  })
})
  .on('upgrade', (req, socket, head) => {
    try {
      // The artifacts' own host (ARTIFACTS_ORIGIN) serves their files and nothing else.
      if (onArtifactsHost(req) || (!empiresUpgrade(req, socket, head) && !callUpgrade(req, socket, head))) socket.destroy()
    } catch (e) {
      console.error('upgrade failed:', (e as Error).message)
      socket.destroy()
    }
  })
  .listen(PORT, () => {
    console.log(`MvL OS on :${PORT}`)
    if (process.env.NODE_ENV === 'production' && !process.env.PUBLIC_URL)
      console.warn('PUBLIC_URL is not set: OAuth redirects and cookie flags follow the Host and X-Forwarded-* headers of each request. Set it to the site\'s address (https://example.com).')
    startMinecraftWatch()
    startNotifications()
  })
