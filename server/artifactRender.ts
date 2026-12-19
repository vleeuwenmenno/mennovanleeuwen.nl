import type { IncomingMessage, ServerResponse } from 'node:http'
import { checkArtifactPath } from '../src/data/artifactPaths.ts'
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

// A render token (server/artifactTokens.ts), or `s-<share token>` for a public share's frame (server/artifactShares.ts).
const TOKEN_SHAPE = /^(?:[0-9a-f]{16}\.[1-9][0-9]{0,8}\.[0-9a-f]{32}|s-[A-Za-z0-9_-]{32})$/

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

/** True when the request's Host header names the separate artifacts host. */
function onArtifactsHost(req: IncomingMessage, origin: string): boolean {
  const host = req.headers.host
  return typeof host === 'string' && host.toLowerCase() === new URL(origin).host.toLowerCase()
}

/** The main site's origin for frame-ancestors, from PUBLIC_URL; 'self' when unset. */
function mainAncestors(): string {
  if (!process.env.PUBLIC_URL) return "'self'"
  return new URL(process.env.PUBLIC_URL).origin
}

/**
 * When ARTIFACTS_ORIGIN is set and this request is for that host, serves only /a/r/… there:
 * everything else gets a plain 404. False when unset or the request is for another host.
 */
export async function handleArtifactHost(req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
  const origin = artifactsOrigin()
  if (!origin || !onArtifactsHost(req, origin)) return false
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
  const onHost = artifactHost === null || onArtifactsHost(req, artifactHost)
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

  const target = token.startsWith('s-') ? shared : verifyRenderToken(token, (id) => renderInfo(id)?.epoch ?? null)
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
  const blob = await readBlob(file.hash)
  if (!blob) {
    text(404, 'Not found\n')
    return true
  }

  const type = contentTypeFor(checked.path) ?? 'application/octet-stream'
  const etag = `"${file.hash}"`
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
