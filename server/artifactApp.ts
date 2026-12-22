import { timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { ArtifactAppIcon } from '../src/data/artifacts.ts'
import { ensureArtifactTables, getArtifact } from './artifactStore.ts'
import { currentUser } from './auth.ts'
import { database, privateDigest } from './db.ts'
import { HttpError, SECURITY } from './http.ts'
import { decodePng, encodePng, fitPng } from './pngResize.ts'
import { checkRoom } from './quota.ts'

// An artifact's own page (/app/<id>, src/appPage.tsx) installs to a home screen under the artifact's
// name and icon: this is its manifest, its icons and the head of its HTML.
//
// The icons are PNGs drawn by the owner's browser from whatever the artifact's icon is (an emoji, an
// SVG, a picture) and kept here: iOS takes no SVG, and the server renders none. A browser may fetch
// a manifest or an icon without cookies, so their addresses carry a key, an HMAC of account, artifact
// and expiry that only the signed-in owner is given. Nobody else learns the title or the icon: every
// other request gets the same 404, or the page without a name.

export const APP_PAGE = /^\/app\/([0-9a-f]{16})\/?$/
const APP_FILE = /^\/app\/([0-9a-f]{16})\/(?:(manifest\.webmanifest)|icon-(180|192|512)\.png)$/

const SIZE = 512
const PNG_LIMIT = 1024 * 1024
export const APP_ICON_BODY = Math.ceil((PNG_LIMIT * 4) / 3) + 4096
const KEY_MS = 24 * 3600_000

const mac = (userId: number, id: string, until: number) => privateDigest(`artifact-app:${userId}:${id}:${until}`).slice(0, 32)

function appKey(userId: number, id: string, now = Date.now()): string {
  const until = now + KEY_MS
  return `${userId}.${until}.${mac(userId, id, until)}`
}

/** The account a key was given to, while it lasts. */
function keyUser(id: string, key: string): number | null {
  const m = /^([1-9]\d{0,9})\.(\d{13})\.([0-9a-f]{32})$/.exec(key)
  if (!m || Number(m[2]) < Date.now()) return null
  return timingSafeEqual(Buffer.from(mac(Number(m[1]), id, Number(m[2]))), Buffer.from(m[3])) ? Number(m[1]) : null
}

const iconRow = (userId: number, id: string) => {
  ensureArtifactTables()
  return database().prepare('SELECT source, png FROM artifact_app_icons WHERE user_id = ? AND artifact_id = ?').get(userId, id) as { source: string; png: Uint8Array } | undefined
}

export function appIconInfo(userId: number, id: string): ArtifactAppIcon {
  return { source: iconRow(userId, id)?.source ?? null, k: appKey(userId, id) }
}

/** Keeps the owner's drawing: a 512 px PNG, made opaque here (iOS paints transparency black). */
export function putAppIcon(userId: number, id: string, body: Record<string, unknown>): void {
  const { source, png } = body
  if (typeof source !== 'string' || source.length > 600 || typeof png !== 'string') throw new HttpError(400, 'Bad request')
  const bytes = Buffer.from(png, 'base64')
  let flat: Buffer
  try {
    const picture = decodePng(bytes, SIZE * SIZE)
    if (picture.width !== SIZE || picture.height !== SIZE) throw new Error('size')
    // Over black, as iOS would: the page draws its own background first.
    for (let i = 0; i < picture.data.length; i += 4) {
      const a = picture.data[i + 3] / 255
      picture.data[i] *= a
      picture.data[i + 1] *= a
      picture.data[i + 2] *= a
      picture.data[i + 3] = 255
    }
    flat = encodePng(picture)
  } catch {
    throw new HttpError(400, `The icon is a ${SIZE} × ${SIZE} PNG`)
  }
  if (flat.length > PNG_LIMIT) throw new HttpError(413, 'The icon is too large')
  const old = iconRow(userId, id)
  if (flat.length > (old?.png.length ?? 0)) checkRoom(userId, flat.length - (old?.png.length ?? 0))
  database().prepare('INSERT INTO artifact_app_icons (artifact_id, user_id, source, png) VALUES (?, ?, ?, ?) ON CONFLICT (artifact_id) DO UPDATE SET source = excluded.source, png = excluded.png').run(id, userId, source, flat)
}

/** Before the owner's browser has drawn one: MvL OS's own icon. */
function fallback(size: number): Buffer {
  for (const dir of ['dist', 'public'])
    try {
      return readFileSync(new URL(`../${dir}/icons/app-512.png`, import.meta.url))
    } catch {
      /* the next */
    }
  return encodePng({ width: size, height: size, data: Buffer.alloc(size * size * 4, 255) })
}

function manifest(id: string, title: string, k: string) {
  const page = `/app/${id}`
  return {
    id: page,
    name: title,
    short_name: title,
    start_url: page,
    scope: page,
    display: 'standalone',
    // MvL OS's own (public/manifest.webmanifest): a manifest can't follow the theme.
    background_color: '#0d0f14',
    theme_color: '#0d0f14',
    icons: [192, 512].map((n) => ({ src: `${page}/icon-${n}.png?k=${k}`, sizes: `${n}x${n}`, type: 'image/png' })),
  }
}

/** GET /app/<id>/manifest.webmanifest and icon-<n>.png, by key or by the owner's session. */
export function handleArtifactApp(req: IncomingMessage, res: ServerResponse, path: string): boolean {
  const m = APP_FILE.exec(path)
  if (!m || (req.method !== 'GET' && req.method !== 'HEAD')) return false
  const [, id, wantsManifest, size] = m
  const userId = keyUser(id, new URL(req.url ?? '/', 'http://localhost').searchParams.get('k') ?? '') ?? currentUser(req)?.id
  const art = userId === undefined ? null : getArtifact(userId, id)
  if (!art) {
    res.writeHead(404, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store', ...SECURITY }).end('Not found\n')
    return true
  }
  let body: Buffer
  if (wantsManifest) body = Buffer.from(JSON.stringify(manifest(id, art.title, appKey(userId!, id))))
  else {
    const kept = iconRow(userId!, id)?.png
    body = fitPng(kept ? Buffer.from(kept) : fallback(Number(size)), Number(size))
  }
  res.writeHead(200, {
    ...SECURITY,
    'Content-Type': wantsManifest ? 'application/manifest+json' : 'image/png',
    'Content-Length': body.length,
    'Cache-Control': 'private, no-store',
  })
  res.end(req.method === 'HEAD' ? undefined : body)
  return true
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** app.html with the artifact's name, icon and manifest, for its signed-in owner; anyone else gets it as built. */
export function appHead(req: IncomingMessage, id: string, html: string): string {
  const user = currentUser(req)
  const art = user && getArtifact(user.id, id)
  if (!user || !art) return html
  const k = appKey(user.id, id)
  const title = esc(art.title)
  // A title is the artifact's own text: given to replace() as a function, so `$&` in it stays text.
  return html
    .replace(/<title>[^<]*<\/title>/, () => `<title>${title}</title>`)
    .replace(/(<meta name="apple-mobile-web-app-title" content=")[^"]*/, (_, a: string) => a + title)
    .replace(/(<link rel="apple-touch-icon" href=")[^"]*/, (_, a: string) => `${a}/app/${id}/icon-180.png?k=${k}`)
    .replace('</head>', () => `<link rel="manifest" crossorigin="use-credentials" href="/app/${id}/manifest.webmanifest?k=${k}" />\n  </head>`)
}
