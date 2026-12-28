import { createHash, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { ArtifactShare, ArtifactShareKind, UpdateShareRequest } from '../src/data/artifacts.ts'
import { ARTIFACT_SANDBOX } from '../src/data/artifacts.ts'
import { isAdmin } from './auth.ts'
import { database, privateDigest } from './db.ts'
import { HttpError } from './http.ts'
import { artifactsOrigin } from './artifactHeaders.ts'
import { ensureArtifactTables, getArtifact } from './artifactStore.ts'
import { newShareToken } from './artifactTokens.ts'

// Public shares of an artifact: /a/s/<share token> is a page of this site, with no script of its
// own but the version bar's, showing "User-made content" and one version in a sandboxed frame from
// /a/r/s-…/. A share's kind is `version` (fixed to one), `latest` (whatever the artifact's current
// version is each time the page loads) or `choose` (that one, and visitors may pick any kept
// version, ?v=<n>). Only admins may create shares or change their kind. Rows live in
// artifact_shares (server/artifactStore.ts), and while a share is hidden in artifact_hidden_shares
// instead: `liveShare` reads only the first, for the page and for every file of its frame, so a
// hidden link is to a visitor what a removed one is. An owner may always hide; showing again is
// publishing, so it takes an admin.

type ShareRow = {
  token: string
  artifact_id: string
  version: number
  kind: string
  created_at: number
  expires_at: number | null
}

const SHARE_COLUMNS = 'token, artifact_id, version, kind, created_at, expires_at'

/** A kind as stored; one this release doesn't know shows its one version only. */
const shareKind = (kind: string): ArtifactShareKind => (kind === 'latest' || kind === 'choose' ? kind : 'version')

function toShare(row: ShareRow, currentVersion: number, hidden: boolean): ArtifactShare {
  return {
    token: row.token,
    artifactId: row.artifact_id,
    version: shareKind(row.kind) === 'version' ? row.version : currentVersion,
    kind: shareKind(row.kind),
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    hidden,
    url: `/a/s/${row.token}`,
  }
}

const MAX_SHARES = 20
const SHOWN = 'artifact_shares'
const HIDDEN = 'artifact_hidden_shares'
const MAX_EXPIRES_IN = 31_536_000

export function listShares(userId: number, id: string): ArtifactShare[] {
  ensureArtifactTables()
  const artifact = getArtifact(userId, id)
  if (!artifact) throw new HttpError(404, 'No such artifact')
  const db = database()
  const now = Date.now()
  for (const table of [SHOWN, HIDDEN]) db.prepare(`DELETE FROM ${table} WHERE artifact_id = ? AND expires_at IS NOT NULL AND expires_at <= ?`).run(id, now)
  const rows = db
    .prepare(`SELECT ${SHARE_COLUMNS}, 0 AS hidden, rowid AS nr FROM ${SHOWN} WHERE artifact_id = ? UNION ALL SELECT ${SHARE_COLUMNS}, 1, rowid FROM ${HIDDEN} WHERE artifact_id = ? ORDER BY created_at DESC, nr DESC`)
    .all(id, id) as (ShareRow & { hidden: number })[]
  return rows.map((row) => toShare(row, artifact.currentVersion, row.hidden === 1))
}

/**
 * Hides or shows an artifact's links (one, or without `token` all of them): the same address, kind
 * and expiry, which goes on running meanwhile. One that expired doesn't come back, nor does one whose
 * version is gone (a release from before hiding could prune it).
 */
export function hideShares(userId: number, admin: boolean, id: string, hidden: boolean, token?: string): ArtifactShare[] {
  const before = listShares(userId, id)
  if (!hidden && !admin) throw new HttpError(403, 'Only admins can share artifacts publicly')
  if (token !== undefined && !before.some((s) => s.token === token)) throw new HttpError(404, 'No such share')
  const [from, to] = hidden ? [SHOWN, HIDDEN] : [HIDDEN, SHOWN]
  const db = database()
  const one = token === undefined ? '' : ' AND token = ?'
  const args = token === undefined ? [id] : [id, token]
  db.exec('BEGIN IMMEDIATE')
  try {
    // The version of one that follows them is the current one again (see artifactStore.ts).
    if (!hidden) db.prepare(`UPDATE ${from} SET version = (SELECT current_version FROM artifacts WHERE id = artifact_id) WHERE artifact_id = ? AND kind != 'version'${one}`).run(...args)
    const which = `artifact_id = ?${one}${hidden ? '' : ` AND version IN (SELECT version FROM artifact_versions WHERE artifact_id = ${from}.artifact_id)`}`
    db.prepare(`INSERT INTO ${to} (${SHARE_COLUMNS}) SELECT ${SHARE_COLUMNS} FROM ${from} WHERE ${which} ORDER BY rowid`).run(...args)
    db.prepare(`DELETE FROM ${from} WHERE ${which}`).run(...args)
    db.exec('COMMIT')
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
  const after = listShares(userId, id)
  if (token !== undefined && after.some((s) => s.token === token && s.hidden !== hidden)) throw new HttpError(409, 'The version this link shows is not kept any more')
  return after
}

export function createShare(userId: number, admin: boolean, id: string, input: { version?: number; kind?: ArtifactShareKind; expiresIn: number | null }): ArtifactShare {
  if (!admin) throw new HttpError(403, 'Only admins can share artifacts publicly')
  ensureArtifactTables()
  const artifact = getArtifact(userId, id)
  if (!artifact) throw new HttpError(404, 'No such artifact')
  const kind = input.kind ?? 'version'
  if (kind !== 'version' && input.version !== undefined) throw new HttpError(400, 'Only a share of one version takes a version')
  const version = input.version ?? artifact.currentVersion
  if (!artifact.versionList.some((v) => v.version === version)) throw new HttpError(404, 'No such version')
  const { expiresIn } = input
  if (expiresIn !== null && (!Number.isInteger(expiresIn) || expiresIn < 60 || expiresIn > MAX_EXPIRES_IN)) {
    throw new HttpError(400, 'expiresIn must be null or an integer from 60 to 31536000 seconds')
  }
  const db = database()
  const now = Date.now()
  const { n } = db
    .prepare(`SELECT COUNT(*) AS n FROM (SELECT artifact_id, expires_at FROM ${SHOWN} UNION ALL SELECT artifact_id, expires_at FROM ${HIDDEN}) WHERE artifact_id = ? AND (expires_at IS NULL OR expires_at > ?)`)
    .get(id, now) as { n: number }
  if (n >= MAX_SHARES) throw new HttpError(413, 'Too many shares of this artifact')
  const token = newShareToken()
  const expiresAt = expiresIn === null ? null : now + expiresIn * 1000
  const row: ShareRow = { token, artifact_id: id, version, kind, created_at: now, expires_at: expiresAt }
  db.prepare(`INSERT INTO artifact_shares (${SHARE_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?)`).run(token, id, version, kind, now, expiresAt)
  return toShare(row, artifact.currentVersion, false)
}

/** Changes what a share shows, keeping its link and expiry, and whether it is hidden. */
export function updateShare(userId: number, admin: boolean, id: string, token: string, to: UpdateShareRequest): ArtifactShare {
  if (!admin) throw new HttpError(403, 'Only admins can share artifacts publicly')
  ensureArtifactTables()
  const artifact = getArtifact(userId, id)
  if (!artifact) throw new HttpError(404, 'No such artifact')
  const version = to.kind === 'version' ? to.version : artifact.currentVersion
  if (!artifact.versionList.some((v) => v.version === version)) throw new HttpError(404, 'No such version')
  for (const table of [SHOWN, HIDDEN]) {
    const row = database()
      .prepare(`UPDATE ${table} SET version = ?, kind = ? WHERE token = ? AND artifact_id = ? AND (expires_at IS NULL OR expires_at > ?) RETURNING ${SHARE_COLUMNS}`)
      .get(version, to.kind, token, id, Date.now()) as ShareRow | undefined
    if (row) return toShare(row, artifact.currentVersion, table === HIDDEN)
  }
  throw new HttpError(404, 'No such share')
}

export function deleteShare(userId: number, id: string, token: string): void {
  ensureArtifactTables()
  if (!getArtifact(userId, id)) throw new HttpError(404, 'No such artifact')
  const gone = [SHOWN, HIDDEN].map((table) => database().prepare(`DELETE FROM ${table} WHERE token = ? AND artifact_id = ?`).run(token, id).changes)
  if (!gone.some(Boolean)) throw new HttpError(404, 'No such share')
}

const SHARE_TOKEN_RE = /^[A-Za-z0-9_-]{32}$/

type LiveShare = { id: string; title: string; epoch: number; kind: ArtifactShareKind; /** What it opens at */ version: number }

/**
 * A share that works now, or null. One that is not fixed to a version also needs its owner to still
 * be an admin: it would otherwise go on publishing what an account makes that may not share any more.
 */
function liveShare(token: string): LiveShare | null {
  if (!SHARE_TOKEN_RE.test(token)) return null
  ensureArtifactTables()
  const row = database()
    .prepare(
      `SELECT s.artifact_id, s.version, s.kind, s.expires_at, a.title, a.epoch, a.current_version, u.github_id
       FROM artifact_shares s JOIN artifacts a ON a.id = s.artifact_id LEFT JOIN users u ON u.id = a.user_id WHERE s.token = ?`,
    )
    .get(token) as { artifact_id: string; version: number; kind: string; expires_at: number | null; title: string; epoch: number; current_version: number; github_id: number | null } | undefined
  if (!row || (row.expires_at !== null && row.expires_at <= Date.now())) return null
  const kind = shareKind(row.kind)
  if (kind !== 'version' && !isAdmin(row.github_id)) return null
  return { id: row.artifact_id, title: row.title, epoch: row.epoch, kind, version: kind === 'version' ? row.version : row.current_version }
}

/** The kept versions of an artifact, newest first. */
const versionsOf = (id: string) => (database().prepare('SELECT version FROM artifact_versions WHERE artifact_id = ? ORDER BY version DESC').all(id) as { version: number }[]).map((v) => v.version)

// The frame of a latest or choose share loads from /a/r/s-<share token>.<day>.<mac>/, made for the
// version its page shows. All its files come from that version, so a new version in the middle of
// a load, or while the page is open, never mixes with it. The mac says which version without naming
// it, and only this server can make one, so nobody can ask a latest share for a version it never
// showed. The day (UTC) ends the use of a version a latest share has moved on from.
const DAY = 86_400_000
const today = () => Math.floor(Date.now() / DAY)
const loadMac = (token: string, share: LiveShare, kind: ArtifactShareKind, version: number, day: number) => privateDigest(`artifact-share-load:${kind}:${token}:${share.epoch}:${version}:${day}`).slice(0, 32)

/** What follows /a/r/ in the frame's address on the share page, for one version. */
function frameToken(token: string, share: LiveShare, version: number): string {
  if (share.kind === 'version') return `s-${token}`
  const day = today()
  return `s-${token}.${day}.${loadMac(token, share, share.kind, version, day)}`
}

/**
 * The version behind a frame's address, `<share token>` or `<share token>.<day>.<mac>`, for the
 * render route; null when the share is gone or doesn't show it:
 * - the version the share shows now always loads;
 * - a choose share also loads every other kept version;
 * - a latest one, the version that was the latest when its page was opened, today or yesterday.
 * The kind is in the mac, so what a visitor could choose is closed when the share stops offering it.
 * The bare form is for fixed shares: otherwise it doesn't say which version its page has open.
 */
export function shareTarget(address: string): { id: string; version: number } | null {
  const [token, dayText, mac] = address.split('.')
  const share = liveShare(token)
  if (!share) return null
  if (mac === undefined) return share.kind === 'version' ? { id: share.id, version: share.version } : null
  const day = Number(dayText)
  const given = Buffer.from(mac)
  const madeFor = (version: number, kind: ArtifactShareKind) => {
    const expected = Buffer.from(loadMac(token, share, kind, version, day))
    return expected.length === given.length && timingSafeEqual(expected, given)
  }
  const anyKind = (version: number) => madeFor(version, 'latest') || madeFor(version, 'choose')
  if (anyKind(share.version)) return { id: share.id, version: share.version }
  if (share.kind === 'version' || (share.kind === 'latest' && day < today() - 1)) return null
  const version = versionsOf(share.id).find((v) => (share.kind === 'choose' ? anyKind(v) : madeFor(v, 'latest')))
  return version === undefined ? null : { id: share.id, version }
}

function securityHeaders(script = ''): Record<string, string> {
  const origin = artifactsOrigin()
  const frameSrc = origin ? `'self' ${origin}` : "'self'"
  return {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'Strict-Transport-Security': 'max-age=31536000',
    'Content-Security-Policy': `default-src 'none'; ${script}style-src 'unsafe-inline'; frame-src ${frameSrc}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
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

// The page of a choose share. Its bar lies over the artifact, shows itself for a few seconds and
// then leaves a handle; "User-made content" is in it, never cut short by the title, so it is there
// on every load before the artifact can pass for something else. The script only moves the bar and
// follows the dropdown: CSS alone can't tell on iOS that a finger went elsewhere, and a form would
// need form-action. It is fixed text allowed by its hash; without it the bar simply stays.
// No viewport-fit=cover: iPhones then keep the whole page, bar included, inside the safe area.
const BAR_SCRIPT = `
const root = document.getElementById('top'), handle = document.getElementById('handle'), pick = document.getElementById('v')
let timer = 0, wait = 0, until = 0, over = false, key = ''
const busy = () => !until || over || document.activeElement === pick || (document.activeElement === handle && handle.matches(':focus-visible'))
const arm = (ms) => { clearTimeout(timer); timer = setTimeout(() => { if (!busy()) root.classList.add('away') }, Math.max(ms, until - Date.now())) }
const show = (ms) => { root.classList.remove('away'); arm(ms) }
const first = () => { if (document.visibilityState === 'visible') { document.removeEventListener('visibilitychange', first); until = Date.now() + +root.dataset.first; show(0) } }
document.addEventListener('visibilitychange', first)
first()
root.addEventListener('pointerenter', (e) => { if (e.pointerType !== 'touch') { over = true; show(1500) } })
root.addEventListener('pointerleave', (e) => { if (e.pointerType !== 'touch') { over = false; arm(1500) } })
root.addEventListener('pointerdown', (e) => { key = ''; if (e.pointerType === 'touch') { over = false; if (!root.classList.contains('away')) arm(3000) } })
root.addEventListener('focusin', () => show(1500))
root.addEventListener('focusout', () => arm(1500))
handle.addEventListener('click', () => show(3000))
pick.addEventListener('keydown', (e) => { key = e.key; if (key === 'Enter' && wait) go() })
const go = () => { clearTimeout(wait); wait = 0; location.assign(location.pathname + (pick.value ? '?v=' + pick.value : '')) }
pick.addEventListener('change', () => { clearTimeout(wait); wait = setTimeout(go, key && key !== 'Enter' && key !== ' ' ? 1000 : 0) })
addEventListener('pageshow', () => { pick.selectedIndex = [...pick.options].findIndex((o) => o.defaultSelected) })
`
const BAR_CSP = `script-src 'sha256-${createHash('sha256').update(BAR_SCRIPT).digest('base64')}'; `

function choosePage(title: string, renderUrl: string, shown: number, latest: number, versions: number[], missing: boolean): string {
  const escaped = escapeHtml(title)
  const options = [latest, ...versions.filter((v) => v !== latest)].map((v) => `<option value="${v === latest ? '' : v}"${v === shown ? ' selected' : ''}>${v === latest ? `Latest (v${v})` : `v${v}`}</option>`).join('')
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escaped}</title>
<style>
:root { color-scheme: light dark; --bar: 36px; --hit: 16px; }
@media (any-pointer: coarse) { :root { --bar: 44px; --hit: 24px; } }
html, body { height: 100%; margin: 0; overflow: hidden; }
body { background: Canvas; font: 13px/1.4 system-ui, sans-serif; }
iframe { width: 100%; height: 100%; border: 0; display: block; }
#top { position: fixed; inset: 0 0 auto; z-index: 1; color: #fff; color-scheme: dark; pointer-events: none; }
#bar { position: relative; transition: transform .2s ease-out; }
.row, .line { background: rgba(18, 18, 22, .86); -webkit-backdrop-filter: blur(10px); backdrop-filter: blur(10px); pointer-events: auto; }
.row { box-sizing: border-box; height: var(--bar); display: flex; align-items: center; gap: 10px; padding: 0 10px; white-space: nowrap; }
.title { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; font-weight: 600; }
.note { flex: none; font-size: 12px; color: #d6d6dc; }
.more { display: none; }
@media (min-width: 720px) { .more { display: inline; } }
select { flex: none; margin-left: auto; box-sizing: border-box; height: calc(var(--bar) - 8px); max-width: 130px; padding: 0 4px; border: 1px solid rgba(255, 255, 255, .35); border-radius: 6px; background: #1c1c22; color: #fff; font: inherit; }
select:focus-visible, #handle:focus-visible { outline: 2px solid #fff; outline-offset: -2px; }
.line { width: fit-content; max-width: calc(100% - 20px); box-sizing: border-box; margin: 6px auto 0; padding: 4px 10px; border-radius: 6px; }
#handle { position: absolute; top: 0; left: 50%; width: 96px; height: var(--hit); margin: 0 0 0 -48px; padding: 0; border: 0; background: none; display: grid; place-items: center; cursor: pointer; pointer-events: auto; -webkit-tap-highlight-color: transparent; }
#handle::before { content: ''; width: 40px; height: 4px; border-radius: 2px; background: rgba(255, 255, 255, .85); box-shadow: 0 0 0 1px rgba(0, 0, 0, .45); }
#top.away #bar { transform: translateY(-110%); }
#top.away :is(.row, .line) { pointer-events: none; }
@media (prefers-reduced-motion: reduce) { #bar { transition: none; } }
</style>
</head>
<body>
<div id="top" data-first="${missing ? 6000 : 3000}">
<button id="handle" type="button" aria-label="Show the bar: user-made content, versions"></button>
<div id="bar">
<div class="row"><span class="title">${escaped}</span><span class="note">User-made content<span class="more"> · runs in a sandbox, with no access to your account</span></span><select id="v" aria-label="Version" autocomplete="off">${options}</select></div>
${missing ? '<div class="line" role="status">That version isn’t available. This is the latest.</div>\n' : ''}</div>
</div>
<iframe src="${renderUrl}" sandbox="${ARTIFACT_SANDBOX}" allow="" referrerpolicy="no-referrer" title="${escaped}"></iframe>
<script>${BAR_SCRIPT}</script>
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
  const share = liveShare(token)
  if (!share) {
    send(res, 404, 'Not found\n', 'text/plain; charset=utf-8', head)
    return true
  }
  // The frame loads through the share itself (server/artifactRender.ts checks it on every file), so
  // a removed or expired share stops working at once: never the owner's render token.
  const frame = (version: number) => `${artifactsOrigin() ?? ''}/a/r/${frameToken(token, share, version)}/`
  if (share.kind === 'choose') {
    // ?v=<n>, for this kind only: one that is not kept (any more), or no number, gets the latest.
    const wanted = new URL(req.url ?? '/', 'http://localhost').searchParams.get('v') || null
    const versions = versionsOf(share.id)
    const chosen = wanted === null ? share.version : versions.find((v) => String(v) === wanted)
    const shown = chosen ?? share.version
    const html = choosePage(share.title, frame(shown), shown, share.version, versions, chosen === undefined)
    send(res, 200, html, 'text/html; charset=utf-8', head, securityHeaders(BAR_CSP))
    return true
  }
  const html = sharePage(share.title, frame(share.version))
  send(res, 200, html, 'text/html; charset=utf-8', head)
  return true
}
