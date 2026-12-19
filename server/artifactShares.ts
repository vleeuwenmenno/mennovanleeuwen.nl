import type { IncomingMessage, ServerResponse } from 'node:http'
import type { ArtifactShare } from '../src/data/artifacts.ts'
import { ARTIFACT_SANDBOX } from '../src/data/artifacts.ts'
import { database } from './db.ts'
import { HttpError } from './http.ts'
import { artifactsOrigin } from './artifactHeaders.ts'
import { ensureArtifactTables, getArtifact, renderInfo } from './artifactStore.ts'
import { newShareToken } from './artifactTokens.ts'

// Public shares of one artifact version: /a/s/<share token> is a page of this site, with no
// script of its own, showing a "User-made content" bar and the version in a sandboxed frame from
// /a/r/<render token>/. Only admins may create shares. Rows live in artifact_shares
// (server/artifactStore.ts).

type ShareRow = {
  token: string
  artifact_id: string
  version: number
  created_at: number
  expires_at: number | null
}

function toShare(row: ShareRow): ArtifactShare {
  return {
    token: row.token,
    artifactId: row.artifact_id,
    version: row.version,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    url: `/a/s/${row.token}`,
  }
}

const MAX_SHARES = 20
const MAX_EXPIRES_IN = 31_536_000

export function listShares(userId: number, id: string): ArtifactShare[] {
  ensureArtifactTables()
  if (!getArtifact(userId, id)) throw new HttpError(404, 'No such artifact')
  const db = database()
  const now = Date.now()
  db.prepare('DELETE FROM artifact_shares WHERE artifact_id = ? AND expires_at IS NOT NULL AND expires_at <= ?').run(id, now)
  const rows = db
    .prepare('SELECT token, artifact_id, version, created_at, expires_at FROM artifact_shares WHERE artifact_id = ? ORDER BY created_at DESC, rowid DESC')
    .all(id) as ShareRow[]
  return rows.map(toShare)
}

export function createShare(userId: number, admin: boolean, id: string, input: { version?: number; expiresIn: number | null }): ArtifactShare {
  if (!admin) throw new HttpError(403, 'Only admins can share artifacts publicly')
  ensureArtifactTables()
  const artifact = getArtifact(userId, id)
  if (!artifact) throw new HttpError(404, 'No such artifact')
  const version = input.version ?? artifact.currentVersion
  if (!artifact.versionList.some((v) => v.version === version)) throw new HttpError(404, 'No such version')
  const { expiresIn } = input
  if (expiresIn !== null && (!Number.isInteger(expiresIn) || expiresIn < 60 || expiresIn > MAX_EXPIRES_IN)) {
    throw new HttpError(400, 'expiresIn must be null or an integer from 60 to 31536000 seconds')
  }
  const db = database()
  const now = Date.now()
  const { n } = db
    .prepare('SELECT COUNT(*) AS n FROM artifact_shares WHERE artifact_id = ? AND (expires_at IS NULL OR expires_at > ?)')
    .get(id, now) as { n: number }
  if (n >= MAX_SHARES) throw new HttpError(413, 'Too many shares of this artifact')
  const token = newShareToken()
  const expiresAt = expiresIn === null ? null : now + expiresIn * 1000
  db.prepare('INSERT INTO artifact_shares (token, artifact_id, version, created_at, expires_at) VALUES (?, ?, ?, ?, ?)').run(
    token,
    id,
    version,
    now,
    expiresAt,
  )
  return toShare({ token, artifact_id: id, version, created_at: now, expires_at: expiresAt })
}

export function deleteShare(userId: number, id: string, token: string): void {
  ensureArtifactTables()
  if (!getArtifact(userId, id)) throw new HttpError(404, 'No such artifact')
  const result = database().prepare('DELETE FROM artifact_shares WHERE token = ? AND artifact_id = ?').run(token, id)
  if (result.changes === 0) throw new HttpError(404, 'No such share')
}

const SHARE_TOKEN_RE = /^[A-Za-z0-9_-]{32}$/

/** The version a live (not expired) share shows, for the render route's /a/r/s-<token>/ frames; null otherwise. */
export function shareTarget(token: string): { id: string; version: number } | null {
  if (!SHARE_TOKEN_RE.test(token)) return null
  ensureArtifactTables()
  const row = database().prepare('SELECT artifact_id, version, expires_at FROM artifact_shares WHERE token = ?').get(token) as { artifact_id: string; version: number; expires_at: number | null } | undefined
  if (!row || (row.expires_at !== null && row.expires_at <= Date.now())) return null
  return { id: row.artifact_id, version: row.version }
}

function securityHeaders(): Record<string, string> {
  const origin = artifactsOrigin()
  const frameSrc = origin ? `'self' ${origin}` : "'self'"
  return {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'Strict-Transport-Security': 'max-age=31536000',
    'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; frame-src ${frameSrc}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  }
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function send(res: ServerResponse, status: number, body: string, contentType: string, head: boolean, extra: Record<string, string> = {}) {
  res.writeHead(status, {
    'Content-Type': contentType,
    'Content-Length': String(Buffer.byteLength(body)),
    ...securityHeaders(),
    ...extra,
  })
  res.end(head ? undefined : body)
}

function sharePage(title: string, renderUrl: string): string {
  const escaped = escapeHtml(title)
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escaped}</title>
<style>
:root { color-scheme: light dark; }
html, body { height: 100%; margin: 0; }
body {
  display: flex;
  flex-direction: column;
  background: Canvas;
  color: CanvasText;
  font: 13px/1.4 system-ui, sans-serif;
}
header {
  flex: none;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px 10px;
  padding: 6px 12px;
  border-bottom: 1px solid ButtonBorder;
}
header .title { font-weight: 600; overflow-wrap: anywhere; }
header .note { color: GrayText; font-size: 12px; }
iframe { flex: 1 1 auto; width: 100%; border: 0; display: block; }
</style>
</head>
<body>
<header><span class="title">${escaped}</span><span class="note">User-made content · runs in a sandbox, with no access to your account</span></header>
<iframe src="${renderUrl}" sandbox="${ARTIFACT_SANDBOX}" allow="" referrerpolicy="no-referrer" title="${escaped}"></iframe>
</body>
</html>
`
}

/** Handles GET/HEAD /a/s/<token>; false for every other path. */
export async function handleArtifactShare(req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
  if (!path.startsWith('/a/s/')) return false
  const head = req.method === 'HEAD'
  if (req.method !== 'GET' && !head) {
    send(res, 405, 'Method not allowed\n', 'text/plain; charset=utf-8', false, { Allow: 'GET, HEAD' })
    return true
  }
  const token = path.slice('/a/s/'.length)
  if (!SHARE_TOKEN_RE.test(token)) {
    send(res, 404, 'Not found\n', 'text/plain; charset=utf-8', head)
    return true
  }
  ensureArtifactTables()
  const row = database()
    .prepare(
      'SELECT s.artifact_id, s.version, s.expires_at, a.title FROM artifact_shares s JOIN artifacts a ON a.id = s.artifact_id WHERE s.token = ?',
    )
    .get(token) as { artifact_id: string; version: number; expires_at: number | null; title: string } | undefined
  const now = Date.now()
  if (!row || (row.expires_at !== null && row.expires_at <= now)) {
    send(res, 404, 'Not found\n', 'text/plain; charset=utf-8', head)
    return true
  }
  if (!renderInfo(row.artifact_id)) {
    send(res, 404, 'Not found\n', 'text/plain; charset=utf-8', head)
    return true
  }
  // The frame loads through the share itself (server/artifactRender.ts checks it on every file), so
  // a removed or expired share stops working at once: never the owner's render token.
  const html = sharePage(row.title, `${artifactsOrigin() ?? ''}/a/r/s-${token}/`)
  send(res, 200, html, 'text/html; charset=utf-8', head)
  return true
}
