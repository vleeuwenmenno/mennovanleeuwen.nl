import type { IncomingMessage, ServerResponse } from 'node:http'
import { checkArtifactPath } from '../src/data/artifactPaths.ts'
import { consoleEtag, withConsole } from './artifactConsole.ts'
import { readBlob } from './artifactBlobs.ts'
import { artifactsOrigin, contentTypeFor, renderHeaders } from './artifactHeaders.ts'
import { renderFile, renderInfo } from './artifactStore.ts'
import { verifyRenderToken } from './artifactTokens.ts'
import { shareTarget } from './artifactShares.ts'
import { publicOrigin } from './http.ts'

// The render route: GET/HEAD /a/r/<token>/<path>, the files of one artifact version, sandboxed by
// header (server/artifactHeaders.ts renderHeaders) so the bytes never run as this site, even when
// opened outside the frame. Never reads cookies or the session, never redirects except
// /a/r/<token> -> /a/r/<token>/ (301). `<path>` empty or ending in '/' means its index.html.

// A render token (server/artifactTokens.ts), or `s-<share token>` for a public share's frame, with
// `.<day>.<mac>` after it when the share shows the latest version (server/artifactShares.ts).
// `.c` after a render token (never a share's): the viewer's console wants to hear from the pages, so
// they come with its script in them (server/artifactConsole.ts). In the token and not a query, so
// the pages it links to have it too and location.search stays the page's own.
const TOKEN_SHAPE = /^(?:[0-9a-f]{16}\.[1-9][0-9]{0,8}\.[0-9a-f]{32}(?:\.c)?|s-[A-Za-z0-9_-]{32}(?:\.[1-9][0-9]{4,5}\.[0-9a-f]{32})?)$/

/** Decodes the path after the token; null for a malformed escape or an encoded slash/backslash. */
function decodeFilePath(rest: string): string | null {
  const parts: string[] = []
  for (const raw of rest.slice(1).split('/')) {
    let part: string
    try {
      part = decodeURIComponent(raw)
    } catch {
      return null
    }
    if (part.includes('/') || part.includes('\\')) return null
    parts.push(part)
  }
  const joined = parts.join('/')
  return joined === '' || joined.endsWith('/') ? `${joined}index.html` : joined
}

type ByteRange = { start: number; end: number }

/**
 * Parses one `Range` header value. Returns null when the header is absent or not one of the
 * supported forms (the caller ignores it and sends 200), 'unsatisfiable' for 416, or the range.
 */
function parseRange(header: string | undefined, size: number): ByteRange | 'unsatisfiable' | null {
  if (!header) return null
  const match = /^bytes=(?:(\d+)-(\d*)|-(\d+))$/.exec(header)
  if (!match) return null
  if (match[3] === undefined) {
    const start = Number(match[1])
    if (match[2] === '') {
      if (start >= size) return 'unsatisfiable'
      return { start, end: size - 1 }
    }
    const end = Number(match[2])
    if (start > end || start >= size) return 'unsatisfiable'
    return { start, end: Math.min(end, size - 1) }
  }
  const suffix = Number(match[3])
  if (suffix <= 0) return null
  if (size === 0) return 'unsatisfiable'
  return { start: Math.max(0, size - suffix), end: size - 1 }
}

/** A Host as it is compared: lower case, without a trailing dot or the scheme's default port. */
function normalHost(host: string, protocol: string): string {
  const h = host.toLowerCase().replace(/\.(?=:|$)/, '')
  const port = protocol === 'https:' ? ':443' : ':80'
  return h.endsWith(port) ? h.slice(0, -port.length) : h
}

/**
 * Whether this request is for the artifacts host, with ARTIFACTS_ORIGIN set. Only a request for
 * the main site (PUBLIC_URL's host, which checkArtifactsConfig makes sure is set) is not: any
 * other Host (the artifacts one in any spelling, or one nobody configured) gets the artifacts
 * host's treatment, so the app and /api are never served under another name.
 */
export function onArtifactsHost(req: IncomingMessage): boolean {
  if (!artifactsOrigin()) return false
  const main = new URL(process.env.PUBLIC_URL!)
  return normalHost(String(req.headers.host ?? ''), main.protocol) !== normalHost(main.host, main.protocol)
}

/**
 * Checks ARTIFACTS_ORIGIN at startup (server/index.ts, vite.config.ts), so a wrong value stops the
 * server there instead of failing every request: it must be a bare origin, and PUBLIC_URL must be
 * set (the main site's address, which may frame artifacts) to another host.
 */
export function checkArtifactsConfig(): void {
  const origin = artifactsOrigin()
  if (!origin) return
  if (!process.env.PUBLIC_URL) throw new Error('ARTIFACTS_ORIGIN needs PUBLIC_URL (the main site\'s address)')
  const main = new URL(process.env.PUBLIC_URL)
  if (new URL(origin).host === main.host) throw new Error('ARTIFACTS_ORIGIN must be another host than PUBLIC_URL')
}

/** The main site's origin, the only page that may frame artifacts on their own host. */
const mainAncestors = () => new URL(process.env.PUBLIC_URL!).origin

/**
 * When ARTIFACTS_ORIGIN is set and this request is for that host, serves only /a/r/… there:
 * everything else gets a plain 404. False when unset or the request is for another host.
 */
export async function handleArtifactHost(req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
  const origin = artifactsOrigin()
  // /healthz answers on any host: Docker's health check asks for it at 127.0.0.1.
  if (!origin || path === '/healthz' || !onArtifactsHost(req)) return false
  if (path.startsWith('/a/r/')) return handleArtifactRender(req, res, path)
  res.writeHead(404, {
    'Content-Type': 'text/plain',
    'Content-Security-Policy': "sandbox; default-src 'none'",
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
  })
  res.end('Not found\n')
  return true
}

/** Handles /a/r/… requests; false for every other path. */
export async function handleArtifactRender(req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
  if (!path.startsWith('/a/r/')) return false

  const after = path.slice('/a/r/'.length)
  const slash = after.indexOf('/')
  const token = slash === -1 ? after : after.slice(0, slash)
  const rest = slash === -1 ? '' : after.slice(slash)

  const wellFormed = TOKEN_SHAPE.test(token)
  const shared = wellFormed && token.startsWith('s-') ? shareTarget(token.slice(2)) : null
  const info = wellFormed ? renderInfo(shared ? shared.id : token.slice(0, 16)) : null
  const artifactHost = artifactsOrigin()
  const onHost = artifactHost === null || onArtifactsHost(req)
  let headers: Record<string, string>
  try {
    headers = renderHeaders({
      base: `${artifactHost ?? publicOrigin(req)}/a/r/${wellFormed ? token : '-'}/`,
      network: info?.network ?? false,
      ...(artifactHost ? { ancestors: mainAncestors() } : {}),
    })
  } catch {
    res.writeHead(400, {
      'Content-Type': 'text/plain',
      'Content-Security-Policy': "sandbox; default-src 'none'",
      'X-Content-Type-Options': 'nosniff',
    })
    res.end('Bad request\n')
    return true
  }

  const method = req.method ?? 'GET'
  const text = (status: number, message: string, extra: Record<string, string> = {}) => {
    const body = Buffer.from(message)
    res.writeHead(status, { ...headers, 'Content-Type': 'text/plain', 'Content-Length': String(body.length), ...extra })
    res.end(method === 'HEAD' ? undefined : body)
  }

  // On the main host, never serve artifact bytes when a separate artifacts host is configured.
  if (!onHost) {
    text(404, 'Not found\n')
    return true
  }

  if (method !== 'GET' && method !== 'HEAD') {
    text(405, 'Method not allowed\n', { Allow: 'GET, HEAD' })
    return true
  }

  const listening = !token.startsWith('s-') && token.endsWith('.c')
  const target = token.startsWith('s-') ? shared : verifyRenderToken(listening ? token.slice(0, -2) : token, (id) => renderInfo(id)?.epoch ?? null)
  if (!target) {
    text(404, 'Not found\n')
    return true
  }

  if (rest === '') {
    res.writeHead(301, { ...headers, Location: `/a/r/${token}/`, 'Content-Length': '0' })
    res.end()
    return true
  }

  const decoded = decodeFilePath(rest)
  if (decoded === null) {
    text(404, 'Not found\n')
    return true
  }
  const checked = checkArtifactPath(decoded)
  if (!checked.ok) {
    text(404, 'Not found\n')
    return true
  }

  const file = renderFile(target.id, target.version, checked.path)
  if (!file) {
    text(404, 'Not found\n')
    return true
  }
  const stored = await readBlob(file.hash)
  if (!stored) {
    text(404, 'Not found\n')
    return true
  }

  const type = contentTypeFor(checked.path) ?? 'application/octet-stream'
  // Only the page the frame loads gets the script: one the artifact fetches itself is as it is stored.
  const dest = req.headers['sec-fetch-dest']
  const page = listening && type.startsWith('text/html')
  const scripted = page && (dest === undefined || dest === 'iframe')
  if (page) headers.Vary = 'Sec-Fetch-Dest'
  // The console asks for a page's classic scripts with CORS after the browser has already preloaded them
  // without: the second time, moments later, comes from its cache. A version's files never change.
  else if (listening && dest === 'script') headers['Cache-Control'] = 'private, max-age=10'
  // Everything below (size, ranges, ETag) is of the body as it is sent.
  const blob = scripted ? withConsole(stored) : stored
  const etag = scripted ? consoleEtag(file.hash) : `"${file.hash}"`
  const size = blob.length

  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, { ...headers, ETag: etag, 'Accept-Ranges': 'bytes' })
    res.end()
    return true
  }

  const range = parseRange(req.headers.range, size)
  if (range === 'unsatisfiable') {
    res.writeHead(416, { ...headers, 'Content-Range': `bytes */${size}`, 'Content-Length': '0' })
    res.end()
    return true
  }
  if (range) {
    const body = blob.subarray(range.start, range.end + 1)
    res.writeHead(206, {
      ...headers,
      'Content-Type': type,
      'Content-Length': String(body.length),
      'Accept-Ranges': 'bytes',
      ETag: etag,
      'Content-Range': `bytes ${range.start}-${range.end}/${size}`,
    })
    res.end(method === 'HEAD' ? undefined : body)
    return true
  }

  res.writeHead(200, {
    ...headers,
    'Content-Type': type,
    'Content-Length': String(size),
    'Accept-Ranges': 'bytes',
    ETag: etag,
  })
  res.end(method === 'HEAD' ? undefined : blob)
  return true
}
