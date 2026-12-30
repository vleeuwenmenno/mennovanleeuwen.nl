import { randomBytes } from 'node:crypto'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { ArtifactAuthor, ArtifactDetail, ArtifactFile, ArtifactFileInput, ArtifactKind, ArtifactSummary, ArtifactUsage, ArtifactVersion } from '../src/data/artifacts.ts'
import { ARTIFACT_LIMITS, artifactIconType } from '../src/data/artifacts.ts'
import { checkArtifactPath, checkFileSet } from '../src/data/artifactPaths.ts'
import { blobRoot, deleteBlob, hashBytes, putBlob, readBlob } from './artifactBlobs.ts'
import { isAdmin } from './auth.ts'
import { database, onUserGone } from './db.ts'
import { HttpError } from './http.ts'
import { atLimit, limitFor } from './limits.ts'
import { checkRoom, usedBytes } from './quota.ts'

onUserGone((id) => void deleteUserArtifacts(id).catch(() => {}))

// The artifacts' records in SQLite (server/db.ts `database()`), with their bytes in the blob
// store (server/artifactBlobs.ts). Tables are created on first use by ensureArtifactTables().
//
// Tables:
//   artifacts          (id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, title TEXT NOT NULL, icon TEXT,
//                       current_version INTEGER NOT NULL, epoch INTEGER NOT NULL DEFAULT 0,
//                       network INTEGER NOT NULL DEFAULT 0, kind TEXT NOT NULL DEFAULT 'normal', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)
//   artifact_versions  (artifact_id TEXT NOT NULL, version INTEGER NOT NULL, note TEXT NOT NULL, author TEXT NOT NULL,
//                       pinned INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, PRIMARY KEY (artifact_id, version))
//   artifact_files     (artifact_id TEXT NOT NULL, version INTEGER NOT NULL, path TEXT NOT NULL, hash TEXT NOT NULL,
//                       size INTEGER NOT NULL, PRIMARY KEY (artifact_id, version, path))
//   artifact_git, artifact_git_files: the linked repository, and what it held when last synced
//                      (server/artifactGit.ts). The version synced then is never pruned.
//   artifact_shares    (token TEXT PRIMARY KEY, artifact_id TEXT NOT NULL, version INTEGER NOT NULL,
//                       created_at INTEGER NOT NULL, expires_at INTEGER, kind TEXT NOT NULL DEFAULT 'version')
//                      kind 'latest' or 'choose': opens at the current version, whatever `version`
//                      says. `version` still follows it, so a release from before `kind`, which reads
//                      only `version`, shows a version that exists and was public.
//   artifact_hidden_shares  the same columns: links that are hidden. A table of their own, so that
//                      nothing that serves artifact_shares can serve one, a release from before
//                      hiding included (it would take them for removed).
// plus an index on artifact_files(hash) and artifacts(user_id).
//
// Errors are HttpError (server/http.ts): 400 for bad input (with the reason from
// src/data/artifactPaths.ts), 404 for an artifact or version that is not the user's or does not
// exist, 413 for limits (ARTIFACT_LIMITS, the account's Artifacts limit) and the account's Storage
// limit (server/quota.ts, which counts the artifacts' unique bytes with everything else it stores).

let tablesReady = false

/** Creates the tables and indexes if missing. Idempotent; every function below calls it first. */
export function ensureArtifactTables(): void {
  if (tablesReady) return
  database().exec(`
    CREATE TABLE IF NOT EXISTS artifacts (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      icon TEXT,
      current_version INTEGER NOT NULL,
      epoch INTEGER NOT NULL DEFAULT 0,
      network INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS artifact_versions (
      artifact_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      note TEXT NOT NULL,
      author TEXT NOT NULL,
      pinned INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (artifact_id, version)
    );
    CREATE TABLE IF NOT EXISTS artifact_files (
      artifact_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      path TEXT NOT NULL,
      hash TEXT NOT NULL,
      size INTEGER NOT NULL,
      PRIMARY KEY (artifact_id, version, path)
    );
    CREATE TABLE IF NOT EXISTS artifact_shares (
      token TEXT PRIMARY KEY,
      artifact_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS artifact_hidden_shares (
      token TEXT PRIMARY KEY,
      artifact_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      kind TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS artifact_shares_of ON artifact_shares (artifact_id);
    CREATE INDEX IF NOT EXISTS artifact_hidden_shares_of ON artifact_hidden_shares (artifact_id);
    CREATE TABLE IF NOT EXISTS artifact_saves (
      user_id INTEGER NOT NULL,
      artifact_id TEXT NOT NULL,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      bytes INTEGER NOT NULL,
      writer TEXT NOT NULL,
      seq INTEGER NOT NULL,
      written_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, artifact_id, key)
    );
    CREATE TABLE IF NOT EXISTS artifact_app_icons (
      artifact_id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      source TEXT NOT NULL,
      png BLOB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS artifact_save_clears (
      artifact_id TEXT PRIMARY KEY,
      cleared_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS artifact_git (
      artifact_id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      link TEXT NOT NULL,
      source TEXT NOT NULL,
      owner TEXT NOT NULL,
      repo TEXT NOT NULL,
      repo_id INTEGER,
      branch TEXT NOT NULL,
      folder TEXT NOT NULL,
      head TEXT NOT NULL,
      message TEXT NOT NULL,
      tree TEXT,
      visibility TEXT NOT NULL,
      version INTEGER,
      remote_head TEXT NOT NULL,
      synced_at INTEGER NOT NULL,
      checked_at INTEGER NOT NULL,
      next_at INTEGER NOT NULL,
      fails INTEGER NOT NULL DEFAULT 0,
      error TEXT
    );
    CREATE TABLE IF NOT EXISTS artifact_git_files (
      artifact_id TEXT NOT NULL,
      path TEXT NOT NULL,
      git_path TEXT NOT NULL,
      sha TEXT NOT NULL,
      mode TEXT NOT NULL,
      hash TEXT NOT NULL,
      PRIMARY KEY (artifact_id, path)
    );
    CREATE INDEX IF NOT EXISTS artifact_files_hash ON artifact_files (hash);
    CREATE INDEX IF NOT EXISTS artifacts_user ON artifacts (user_id);
  `)
  // Databases from before games: the column, every artifact a normal one.
  if (!(database().prepare('PRAGMA table_info(artifacts)').all() as { name: string }[]).some((c) => c.name === 'kind')) database().exec("ALTER TABLE artifacts ADD COLUMN kind TEXT NOT NULL DEFAULT 'normal'")
  // Databases from before shares had a kind: the column, every share fixed to its version.
  if (!(database().prepare('PRAGMA table_info(artifact_shares)').all() as { name: string }[]).some((c) => c.name === 'kind')) database().exec("ALTER TABLE artifact_shares ADD COLUMN kind TEXT NOT NULL DEFAULT 'version'")
  tablesReady = true
}

const ID_RE = /^[0-9a-f]{16}$/

function cleanTitle(title: unknown): string {
  if (typeof title !== 'string') throw new HttpError(400, 'title is required')
  const t = title.trim()
  if (!t) throw new HttpError(400, 'title is empty')
  if (t.length > ARTIFACT_LIMITS.titleChars) throw new HttpError(400, `title is longer than ${ARTIFACT_LIMITS.titleChars} characters`)
  return t
}

/** A new icon value: an emoji, a library icon the user has, or a picture among `files` (path → size). */
function cleanIcon(userId: number, icon: unknown, files: ReadonlyMap<string, number>): string | null {
  if (icon === undefined || icon === null) return null
  if (typeof icon !== 'string') throw new HttpError(400, 'icon must be a string')
  const s = icon.trim()
  const type = artifactIconType(s)
  if (type === 'emoji') return s
  if (type === 'library') {
    if (!libraryIcon(userId, s.slice(5))) throw new HttpError(400, `icon: there is no ${s} in the icon library`)
    return s
  }
  if (type === 'file') {
    const checked = checkArtifactPath(s)
    const size = checked.ok ? files.get(checked.path) : undefined
    if (!checked.ok || size === undefined) throw new HttpError(400, `icon: there is no file '${s}' in the artifact`)
    if (size > ARTIFACT_LIMITS.iconBytes) throw new HttpError(400, `icon: ${s} is larger than ${ARTIFACT_LIMITS.iconBytes} bytes`)
    return checked.path
  }
  throw new HttpError(400, 'icon must be an emoji, icon:<slug> from the icon library, or a picture file in the artifact (like icon.svg)')
}

function cleanKind(kind: unknown): ArtifactKind {
  if (kind !== 'normal' && kind !== 'game') throw new HttpError(400, "kind must be 'normal' or 'game'")
  return kind
}

export const libraryIcon = (userId: number, slug: string) => database().prepare('SELECT body, updated_at FROM agent_icons WHERE user_id = ? AND slug = ?').get(userId, slug) as { body: Uint8Array; updated_at: number } | undefined

/** The picture behind an artifact's icon: a file of its current version, or a library icon. */
function iconSource(userId: number, id: string, icon: string | null, version: number): { tag: string; hash: string; path: string } | { tag: string; body: Uint8Array } | null {
  const type = icon === null ? null : artifactIconType(icon)
  if (type === 'library') {
    const row = libraryIcon(userId, icon!.slice(5))
    return row ? { tag: String(row.updated_at), body: row.body } : null
  }
  if (type !== 'file') return null
  const row = database().prepare('SELECT hash, size FROM artifact_files WHERE artifact_id = ? AND version = ? AND path = ?').get(id, version, icon) as { hash: string; size: number } | undefined
  return row && Number(row.size) <= ARTIFACT_LIMITS.iconBytes ? { tag: String(row.hash).slice(0, 16), hash: String(row.hash), path: icon! } : null
}

/** The bytes and name (for the type) of an artifact's icon picture, or null. 404 for another's artifact. */
export async function readIconPicture(userId: number, id: string): Promise<{ tag: string; name: string; bytes: Buffer } | null> {
  ensureArtifactTables()
  const row = requireArtifact(userId, id)
  const source = iconSource(userId, id, row.icon === null ? null : String(row.icon), Number(row.current_version))
  if (!source) return null
  if ('body' in source) return { tag: source.tag, name: 'icon.png', bytes: Buffer.from(source.body) }
  const bytes = await readBlob(source.hash)
  return bytes && { tag: source.tag, name: source.path, bytes }
}

function cleanNote(note: unknown): string {
  if (typeof note !== 'string') return ''
  return note.trim().slice(0, ARTIFACT_LIMITS.noteChars)
}

type DecodedFile = { path: string; hash: string; size: number; bytes: Buffer }

function decodeFiles(inputs: unknown): DecodedFile[] {
  if (!Array.isArray(inputs)) throw new HttpError(400, 'files must be an array')
  const out: DecodedFile[] = []
  const seen = new Set<string>()
  for (const raw of inputs) {
    if (!raw || typeof raw !== 'object') throw new HttpError(400, 'bad file input')
    const input = raw as { path?: unknown; text?: unknown; base64?: unknown }
    if (typeof input.path !== 'string') throw new HttpError(400, 'bad file path')
    const checked = checkArtifactPath(input.path)
    if (!checked.ok) throw new HttpError(400, `${input.path}: ${checked.reason}`)
    const path = checked.path
    if (seen.has(path)) throw new HttpError(400, `duplicate path: ${path}`)
    seen.add(path)

    const hasText = input.text !== undefined
    const hasBase64 = input.base64 !== undefined
    if (hasText === hasBase64) throw new HttpError(400, `${path}: give either text or base64`)
    let bytes: Buffer
    if (hasText) {
      if (typeof input.text !== 'string') throw new HttpError(400, `${path}: text must be a string`)
      bytes = Buffer.from(input.text, 'utf8')
    } else {
      if (typeof input.base64 !== 'string') throw new HttpError(400, `${path}: base64 must be a string`)
      if (input.base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(input.base64)) {
        throw new HttpError(400, `${path}: invalid base64`)
      }
      bytes = Buffer.from(input.base64, 'base64')
    }
    if (bytes.length > ARTIFACT_LIMITS.fileBytes) {
      throw new HttpError(413, `${path} is larger than ${ARTIFACT_LIMITS.fileBytes} bytes`)
    }
    out.push({ path, hash: hashBytes(bytes), size: bytes.length, bytes })
  }
  return out
}

function checkVersionSize(files: { size: number }[]): void {
  let total = 0
  for (const f of files) total += f.size
  if (total > ARTIFACT_LIMITS.versionBytes) {
    throw new HttpError(413, `version is larger than ${ARTIFACT_LIMITS.versionBytes} bytes`)
  }
}

function checkPaths(paths: string[]): void {
  const reason = checkFileSet(paths)
  if (reason) throw new HttpError(400, reason)
}

/** Links that follow the versions only work while their owner is an admin (server/artifactShares.ts). */
const ownerIsAdmin = (userId: number) => isAdmin((database().prepare('SELECT github_id FROM users WHERE id = ?').get(userId) as { github_id: number | null } | undefined)?.github_id ?? null)

function summaryRow(userId: number, row: Record<string, unknown>, admin: boolean): ArtifactSummary {
  const icon = row.icon === null ? null : String(row.icon)
  const picture = iconSource(userId, String(row.id), icon, Number(row.current_version))
  return {
    id: String(row.id),
    title: String(row.title),
    icon,
    kind: row.kind === 'game' ? 'game' : 'normal',
    iconUrl: picture ? `/api/artifacts/${row.id}/icon?v=${picture.tag}` : null,
    currentVersion: Number(row.current_version),
    versions: Number(row.versions),
    bytes: Number(row.bytes),
    network: Number(row.network) !== 0,
    links: { live: Number(row.fixed_links) + (admin ? Number(row.moving_links) : 0), hidden: Number(row.hidden_links) },
    savedBytes: Number(row.saved),
    ...(row.git === null ? {} : { git: String(row.git) }),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  }
}

const SUMMARY_SQL = `
  SELECT a.id, a.title, a.icon, a.kind, a.current_version, a.network, a.created_at, a.updated_at,
    (SELECT COUNT(*) FROM artifact_versions v WHERE v.artifact_id = a.id) AS versions,
    (SELECT COALESCE(SUM(f.size), 0) FROM artifact_files f
      WHERE f.artifact_id = a.id AND f.version = a.current_version) AS bytes,
    (SELECT COALESCE(SUM(s.bytes), 0) FROM artifact_saves s WHERE s.user_id = a.user_id AND s.artifact_id = a.id) AS saved,
    (SELECT g.owner || '/' || g.repo || '@' || g.branch FROM artifact_git g WHERE g.artifact_id = a.id) AS git,
    (SELECT COUNT(*) FROM artifact_shares s WHERE s.artifact_id = a.id AND s.kind NOT IN ('latest', 'choose') AND (s.expires_at IS NULL OR s.expires_at > now.at)) AS fixed_links,
    (SELECT COUNT(*) FROM artifact_shares s WHERE s.artifact_id = a.id AND s.kind IN ('latest', 'choose') AND (s.expires_at IS NULL OR s.expires_at > now.at)) AS moving_links,
    (SELECT COUNT(*) FROM artifact_hidden_shares s WHERE s.artifact_id = a.id AND (s.expires_at IS NULL OR s.expires_at > now.at)) AS hidden_links
  FROM artifacts a, (SELECT ? AS at) now
`

export function listArtifacts(userId: number): ArtifactSummary[] {
  ensureArtifactTables()
  const rows = database().prepare(`${SUMMARY_SQL} WHERE a.user_id = ? ORDER BY a.updated_at DESC, a.id`).all(Date.now(), userId)
  const admin = ownerIsAdmin(userId)
  return (rows as unknown as Record<string, unknown>[]).map((r) => summaryRow(userId, r, admin))
}

/** Null when it does not exist or is not this user's. versionList newest first. */
export function getArtifact(userId: number, id: string): ArtifactDetail | null {
  ensureArtifactTables()
  if (!ID_RE.test(id)) return null
  const db = database()
  const row = db.prepare(`${SUMMARY_SQL} WHERE a.id = ? AND a.user_id = ?`).get(Date.now(), id, userId) as unknown as Record<string, unknown> | undefined
  if (!row) return null
  const versionRows = db.prepare(`
    SELECT v.version, v.created_at, v.note, v.author, v.pinned,
      (SELECT COUNT(*) FROM artifact_files f WHERE f.artifact_id = v.artifact_id AND f.version = v.version) AS files,
      (SELECT COALESCE(SUM(f.size), 0) FROM artifact_files f WHERE f.artifact_id = v.artifact_id AND f.version = v.version) AS bytes
    FROM artifact_versions v WHERE v.artifact_id = ? ORDER BY v.version DESC
  `).all(id) as unknown as Record<string, unknown>[]
  const versionList: ArtifactVersion[] = versionRows.map((v) => ({
    version: Number(v.version),
    createdAt: Number(v.created_at),
    note: String(v.note),
    author: String(v.author) as ArtifactAuthor,
    files: Number(v.files),
    bytes: Number(v.bytes),
    pinned: Number(v.pinned) !== 0,
  }))
  return { ...summaryRow(userId, row, ownerIsAdmin(userId)), versionList }
}

/**
 * Bytes: each distinct hash among all files of all versions of all this user's artifacts, counted
 * once, plus what their pages saved. `used` and `limit` are the whole account's storage (server/quota.ts; limit null when
 * Unlimited), `maxArtifacts` its Artifacts limit (null when Unlimited).
 */
export function usage(userId: number): ArtifactUsage {
  ensureArtifactTables()
  const db = database()
  const rows = db.prepare(`
    SELECT DISTINCT f.hash, f.size
    FROM artifact_files f JOIN artifacts a ON a.id = f.artifact_id
    WHERE a.user_id = ?
  `).all(userId) as unknown as { hash: string; size: number }[]
  const seen = new Set<string>()
  let bytes = 0
  for (const row of rows) {
    if (seen.has(row.hash)) continue
    seen.add(row.hash)
    bytes += Number(row.size)
  }
  bytes += Number((db.prepare('SELECT COALESCE(SUM(bytes), 0) AS n FROM artifact_saves WHERE user_id = ?').get(userId) as { n: number }).n)
  bytes += Number((db.prepare('SELECT COALESCE(SUM(LENGTH(png)), 0) AS n FROM artifact_app_icons WHERE user_id = ?').get(userId) as { n: number }).n)
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM artifacts WHERE user_id = ?').get(userId) as { n: number }
  const storage = limitFor(userId, 'storageMb'), max = limitFor(userId, 'artifacts')
  return { bytes, used: usedBytes(userId), limit: Number.isFinite(storage) ? storage * 1024 * 1024 : null, artifacts: Number(n), maxArtifacts: Number.isFinite(max) ? max : null }
}

function ownedHashes(userId: number): Set<string> {
  const rows = database().prepare(`
    SELECT DISTINCT f.hash FROM artifact_files f JOIN artifacts a ON a.id = f.artifact_id
    WHERE a.user_id = ?
  `).all(userId) as unknown as { hash: string }[]
  return new Set(rows.map((r) => String(r.hash)))
}

async function storeBlobs(files: DecodedFile[]): Promise<void> {
  const done = new Set<string>()
  for (const f of files) {
    if (done.has(f.hash)) continue
    done.add(f.hash)
    await putBlob(f.bytes)
  }
}

/**
 * A new artifact with version 1. Checks: title trimmed, 1..titleChars; every path with
 * checkArtifactPath (the canonical path is stored), the set with checkFileSet; file and version
 * sizes; the artifact count; the user's quota (usage plus the bytes of hashes this user does not
 * have yet). Bytes go to the blob store before the rows are written in one transaction.
 * id: 16 random lowercase hex characters.
 */
async function createNow(userId: number, input: { title: string; icon?: string | null; kind?: ArtifactKind; files: ArtifactFileInput[]; note?: string; author: ArtifactAuthor; /** Runs in the same transaction, last */ written?: (id: string, version: number) => void }): Promise<ArtifactDetail> {
  ensureArtifactTables()
  const title = cleanTitle(input.title)
  const note = cleanNote(input.note)
  const files = decodeFiles(input.files)
  checkPaths(files.map((f) => f.path))
  checkVersionSize(files)
  const icon = cleanIcon(userId, input.icon, new Map(files.map((f) => [f.path, f.size])))
  const kind = input.kind === undefined ? 'normal' : cleanKind(input.kind)

  const db = database()
  const { n: count } = db.prepare('SELECT COUNT(*) AS n FROM artifacts WHERE user_id = ?').get(userId) as { n: number }
  const max = limitFor(userId, 'artifacts')
  if (Number(count) >= max) throw atLimit('artifacts', max, 413, 'No more artifacts', 'Delete one first')

  const owned = ownedHashes(userId)
  const fresh = new Map<string, number>()
  for (const f of files) if (!owned.has(f.hash)) fresh.set(f.hash, f.size)
  let freshBytes = 0
  for (const size of fresh.values()) freshBytes += size
  checkRoom(userId, freshBytes)

  await storeBlobs(files)

  const id = randomBytes(8).toString('hex')
  const now = Date.now()
  db.exec('BEGIN IMMEDIATE')
  try {
    db.prepare(`INSERT INTO artifacts
      (id, user_id, title, icon, kind, current_version, epoch, network, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 1, 0, 0, ?, ?)`).run(id, userId, title, icon, kind, now, now)
    db.prepare(`INSERT INTO artifact_versions
      (artifact_id, version, note, author, pinned, created_at)
      VALUES (?, 1, ?, ?, 0, ?)`).run(id, note, input.author, now)
    const insertFile = db.prepare(`INSERT INTO artifact_files
      (artifact_id, version, path, hash, size) VALUES (?, 1, ?, ?, ?)`)
    for (const f of files) insertFile.run(id, f.path, f.hash, f.size)
    input.written?.(id, 1)
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
  return getArtifact(userId, id)!
}

/**
 * A new version (max existing version + 1): the files of `base` (default: current), `files`
 * written over them (paths canonicalised first), `remove` (canonical paths, each must exist in
 * base) taken out. Same checks as createArtifact. It becomes the current version; then pruneVersions.
 * `expect`: 409 when that is not the current version any more, up to the moment it is written.
 */
async function addVersionNow(userId: number, id: string, input: { title?: string; icon?: string | null; kind?: ArtifactKind; base?: number; expect?: number; files?: ArtifactFileInput[]; remove?: string[]; note?: string; author: ArtifactAuthor; /** Runs in the same transaction, last: throwing makes no version */ written?: (id: string, version: number) => void }): Promise<ArtifactDetail> {
  ensureArtifactTables()
  const db = database()
  const row = requireArtifact(userId, id)
  const asExpected = () => {
    if (input.expect !== undefined && Number(requireArtifact(userId, id).current_version) !== input.expect) throw new HttpError(409, 'The artifact has another current version now')
  }
  asExpected()
  const base = input.base ?? Number(row.current_version)
  if (!Number.isInteger(base) || !db.prepare('SELECT 1 FROM artifact_versions WHERE artifact_id = ? AND version = ?').get(id, base)) {
    throw new HttpError(404, 'No such version')
  }

  const baseFiles = new Map<string, { hash: string; size: number }>()
  const rows = db.prepare('SELECT path, hash, size FROM artifact_files WHERE artifact_id = ? AND version = ?').all(id, base) as unknown as { path: string; hash: string; size: number }[]
  for (const f of rows) baseFiles.set(String(f.path), { hash: String(f.hash), size: Number(f.size) })

  const removeRaw = input.remove ?? []
  if (!Array.isArray(removeRaw)) throw new HttpError(400, 'remove must be an array')
  const removals = new Set<string>()
  for (const raw of removeRaw) {
    if (typeof raw !== 'string') throw new HttpError(400, 'bad remove path')
    const checked = checkArtifactPath(raw)
    if (!checked.ok) throw new HttpError(400, `${raw}: ${checked.reason}`)
    if (!baseFiles.has(checked.path)) throw new HttpError(400, `path not in base: ${checked.path}`)
    removals.add(checked.path)
  }
  for (const path of removals) baseFiles.delete(path)

  const files = input.files === undefined ? [] : decodeFiles(input.files)
  for (const f of files) baseFiles.set(f.path, { hash: f.hash, size: f.size })
  const finalFiles = [...baseFiles.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  checkPaths(finalFiles.map(([path]) => path))
  checkVersionSize(finalFiles.map(([, f]) => f))
  const title = input.title === undefined ? String(row.title) : cleanTitle(input.title)
  const icon = input.icon === undefined ? (row.icon === null ? null : String(row.icon)) : cleanIcon(userId, input.icon, new Map(finalFiles.map(([path, f]) => [path, f.size])))
  const kind = input.kind === undefined ? String(row.kind) : cleanKind(input.kind)

  const owned = ownedHashes(userId)
  const fresh = new Map<string, number>()
  for (const f of files) if (!owned.has(f.hash)) fresh.set(f.hash, f.size)
  let freshBytes = 0
  for (const size of fresh.values()) freshBytes += size
  checkRoom(userId, freshBytes)

  await storeBlobs(files)

  const note = cleanNote(input.note)
  const now = Date.now()
  let version = 0
  db.exec('BEGIN IMMEDIATE')
  try {
    asExpected()
    const next = db.prepare('SELECT COALESCE(MAX(version), 0) + 1 AS v FROM artifact_versions WHERE artifact_id = ?').get(id) as { v: number }
    version = Number(next.v)
    db.prepare(`INSERT INTO artifact_versions
      (artifact_id, version, note, author, pinned, created_at)
      VALUES (?, ?, ?, ?, 0, ?)`).run(id, version, note, input.author, now)
    const insertFile = db.prepare(`INSERT INTO artifact_files
      (artifact_id, version, path, hash, size) VALUES (?, ?, ?, ?, ?)`)
    for (const [path, f] of finalFiles) insertFile.run(id, version, path, f.hash, f.size)
    db.prepare('UPDATE artifacts SET title = ?, icon = ?, kind = ?, current_version = ?, updated_at = ? WHERE id = ? AND user_id = ?').run(title, icon, kind, version, now, id, userId)
    moveShares(id, version)
    input.written?.(id, version)
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
  await pruneNow(id)
  return getArtifact(userId, id)!
}

export function requireArtifact(userId: number, id: string): Record<string, unknown> {
  const db = database()
  if (!ID_RE.test(id)) throw new HttpError(404, 'No such artifact')
  const row = db.prepare('SELECT * FROM artifacts WHERE id = ? AND user_id = ?').get(id, userId) as unknown as Record<string, unknown> | undefined
  if (!row) throw new HttpError(404, 'No such artifact')
  return row
}

/** Keeps `version` of the shares not fixed to one at the current version (see the table above). */
function moveShares(id: string, version: number): void {
  database().prepare("UPDATE artifact_shares SET version = ? WHERE artifact_id = ? AND kind != 'version'").run(version, id)
}

function requireVersion(id: string, version: number): void {
  if (!Number.isInteger(version) || !database().prepare('SELECT 1 FROM artifact_versions WHERE artifact_id = ? AND version = ?').get(id, version)) {
    throw new HttpError(404, 'No such version')
  }
}

/** title and icon (same rules as create), kind, network, currentVersion (must exist). Never a new version. */
export function updateArtifact(userId: number, id: string, patch: { title?: string; icon?: string | null; kind?: ArtifactKind; network?: boolean; currentVersion?: number }): ArtifactDetail {
  ensureArtifactTables()
  const db = database()
  const row = requireArtifact(userId, id)
  const title = patch.title === undefined ? String(row.title) : cleanTitle(patch.title)
  const kind = patch.kind === undefined ? String(row.kind) : cleanKind(patch.kind)
  let network = Number(row.network) !== 0
  if (patch.network !== undefined) {
    if (typeof patch.network !== 'boolean') throw new HttpError(400, 'network must be a boolean')
    network = patch.network
  }
  let current = Number(row.current_version)
  if (patch.currentVersion !== undefined) {
    requireVersion(id, patch.currentVersion)
    current = patch.currentVersion
  }
  let icon = row.icon === null ? null : String(row.icon)
  if (patch.icon !== undefined) {
    const files = db.prepare('SELECT path, size FROM artifact_files WHERE artifact_id = ? AND version = ?').all(id, current) as unknown as { path: string; size: number }[]
    icon = cleanIcon(userId, patch.icon, new Map(files.map((f) => [String(f.path), Number(f.size)])))
  }
  db.prepare(`UPDATE artifacts SET title = ?, icon = ?, kind = ?, network = ?, current_version = ?, updated_at = ?
    WHERE id = ? AND user_id = ?`).run(title, icon, kind, network ? 1 : 0, current, Date.now(), id, userId)
  if (current !== Number(row.current_version)) moveShares(id, current)
  return getArtifact(userId, id)!
}

export function setPinned(userId: number, id: string, version: number, pinned: boolean): ArtifactDetail {
  ensureArtifactTables()
  requireArtifact(userId, id)
  requireVersion(id, version)
  const db = database()
  db.exec('BEGIN IMMEDIATE')
  try {
    db.prepare('UPDATE artifact_versions SET pinned = ? WHERE artifact_id = ? AND version = ?').run(pinned ? 1 : 0, id, version)
    db.prepare('UPDATE artifacts SET updated_at = ? WHERE id = ? AND user_id = ?').run(Date.now(), id, userId)
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
  return getArtifact(userId, id)!
}

/** Removes the artifact, its versions, files, shares and saves, then collects unused blobs. */
async function deleteNow(userId: number, id: string): Promise<void> {
  ensureArtifactTables()
  requireArtifact(userId, id)
  const db = database()
  const rows = db.prepare('SELECT DISTINCT hash FROM artifact_files WHERE artifact_id = ?').all(id) as unknown as { hash: string }[]
  const hashes = rows.map((r) => String(r.hash))
  db.exec('BEGIN IMMEDIATE')
  try {
    db.prepare('DELETE FROM artifact_shares WHERE artifact_id = ?').run(id)
    db.prepare('DELETE FROM artifact_hidden_shares WHERE artifact_id = ?').run(id)
    db.prepare('DELETE FROM artifact_saves WHERE user_id = ? AND artifact_id = ?').run(userId, id)
    db.prepare('DELETE FROM artifact_save_clears WHERE artifact_id = ?').run(id)
    db.prepare('DELETE FROM artifact_app_icons WHERE artifact_id = ?').run(id)
    db.prepare('DELETE FROM artifact_git WHERE artifact_id = ?').run(id)
    db.prepare('DELETE FROM artifact_git_files WHERE artifact_id = ?').run(id)
    db.prepare('DELETE FROM artifact_files WHERE artifact_id = ?').run(id)
    db.prepare('DELETE FROM artifact_versions WHERE artifact_id = ?').run(id)
    db.prepare('DELETE FROM artifacts WHERE id = ? AND user_id = ?').run(id, userId)
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
  await collectNow(hashes)
}

/** Bumps the epoch: every render token made before stops working. */
export function rotateEpoch(userId: number, id: string): void {
  ensureArtifactTables()
  requireArtifact(userId, id)
  database().prepare('UPDATE artifacts SET epoch = epoch + 1, updated_at = ? WHERE id = ? AND user_id = ?').run(Date.now(), id, userId)
}

/** Files of a version, sorted by path. 404 when the version does not exist. */
export function listFiles(userId: number, id: string, version: number): ArtifactFile[] {
  ensureArtifactTables()
  requireArtifact(userId, id)
  requireVersion(id, version)
  const rows = database().prepare('SELECT path, size, hash FROM artifact_files WHERE artifact_id = ? AND version = ? ORDER BY path').all(id, version) as unknown as { path: string; size: number; hash: string }[]
  return rows.map((f) => ({ path: String(f.path), size: Number(f.size), hash: String(f.hash) }))
}

/** The bytes of one file of a version, or null when there is no such file. 404 for an unknown artifact/version. */
export async function readFile(userId: number, id: string, version: number, path: string): Promise<Buffer | null> {
  ensureArtifactTables()
  requireArtifact(userId, id)
  requireVersion(id, version)
  const checked = checkArtifactPath(path)
  if (!checked.ok) return null
  const row = database().prepare('SELECT hash FROM artifact_files WHERE artifact_id = ? AND version = ? AND path = ?').get(id, version, checked.path) as { hash: string } | undefined
  if (!row) return null
  return readBlob(String(row.hash))
}

/**
 * Keeps the owner's newest Artifact versions kept (server/limits.ts, default 50) plus every pinned, current or shared one
 * (a row in artifact_shares) and the one last synced with Git; deletes the rest's rows, then collectBlobs.
 */
async function pruneNow(id: string): Promise<void> {
  ensureArtifactTables()
  const db = database()
  const artifact = db.prepare('SELECT current_version, user_id FROM artifacts WHERE id = ?').get(id) as { current_version: number; user_id: number } | undefined
  if (!artifact) return
  const keepVersions = limitFor(Number(artifact.user_id), 'artifactVersions')

  const versions = db.prepare('SELECT version, pinned FROM artifact_versions WHERE artifact_id = ? ORDER BY version DESC').all(id) as unknown as { version: number; pinned: number }[]
  const keep = new Set<number>()
  for (const v of versions.slice(0, keepVersions)) keep.add(Number(v.version))
  for (const v of versions) if (Number(v.pinned) !== 0) keep.add(Number(v.version))
  keep.add(Number(artifact.current_version))
  // Expired shares no longer hold their version (their rows go when the share list is next read).
  // Hidden ones hold the version they are fixed to as well: they come back as they were.
  const now = Date.now()
  const shared = db.prepare("SELECT version FROM artifact_shares WHERE artifact_id = ? AND (expires_at IS NULL OR expires_at > ?) UNION SELECT version FROM artifact_hidden_shares WHERE artifact_id = ? AND kind NOT IN ('latest', 'choose') AND (expires_at IS NULL OR expires_at > ?)").all(id, now, id, now) as unknown as { version: number }[]
  for (const s of shared) keep.add(Number(s.version))
  // What the linked repository is compared with, whose files a sync takes the unchanged ones from.
  const synced = db.prepare('SELECT version FROM artifact_git WHERE artifact_id = ?').get(id) as { version: number | null } | undefined
  if (synced?.version != null) keep.add(Number(synced.version))

  const drop = versions.map((v) => Number(v.version)).filter((v) => !keep.has(v))
  if (drop.length === 0) return

  const hashes = new Set<string>()
  for (const version of drop) {
    const rows = db.prepare('SELECT hash FROM artifact_files WHERE artifact_id = ? AND version = ?').all(id, version) as unknown as { hash: string }[]
    for (const r of rows) hashes.add(String(r.hash))
  }
  db.exec('BEGIN IMMEDIATE')
  try {
    for (const version of drop) {
      db.prepare('DELETE FROM artifact_files WHERE artifact_id = ? AND version = ?').run(id, version)
      db.prepare('DELETE FROM artifact_versions WHERE artifact_id = ? AND version = ?').run(id, version)
    }
    db.prepare('UPDATE artifacts SET updated_at = ? WHERE id = ?').run(Date.now(), id)
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
  await collectNow([...hashes])
}

/** Deletes every blob in the blob store no artifact_files row refers to (only the given hashes when passed). */
async function collectNow(hashes?: string[]): Promise<void> {
  ensureArtifactTables()
  const db = database()
  let candidates: string[]
  if (hashes) {
    candidates = hashes
  } else {
    candidates = []
    let shards
    try {
      shards = await readdir(blobRoot(), { withFileTypes: true })
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return
      throw err
    }
    for (const entry of shards) {
      if (!entry.isDirectory()) continue
      let names: string[]
      try {
        names = await readdir(join(blobRoot(), entry.name))
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code
        if (code === 'ENOENT' || code === 'ENOTDIR') continue
        throw err
      }
      for (const name of names) if (/^[0-9a-f]{64}$/.test(name)) candidates.push(name)
    }
  }
  const used = db.prepare('SELECT 1 FROM artifact_files WHERE hash = ? LIMIT 1')
  for (const hash of candidates) {
    if (used.get(hash)) continue
    await deleteBlob(hash)
  }
}

// ---- For the render route (no user: the token is the capability) ----

/** The epoch and network switch of an artifact, or null when it does not exist. */
export function renderInfo(id: string): { epoch: number; network: boolean } | null {
  ensureArtifactTables()
  if (!ID_RE.test(id)) return null
  const row = database().prepare('SELECT epoch, network FROM artifacts WHERE id = ?').get(id) as { epoch: number; network: number } | undefined
  if (!row) return null
  return { epoch: Number(row.epoch), network: Number(row.network) !== 0 }
}

/** The hash and size of a file of a version, or null. `path` is canonical. */
export function renderFile(id: string, version: number, path: string): { hash: string; size: number } | null {
  ensureArtifactTables()
  if (!ID_RE.test(id)) return null
  const row = database().prepare('SELECT hash, size FROM artifact_files WHERE artifact_id = ? AND version = ? AND path = ?').get(id, version, path) as { hash: string; size: number } | undefined
  if (!row) return null
  return { hash: String(row.hash), size: Number(row.size) }
}

/** Removes every artifact of a user (registered with onUserGone from server/db.ts). */
export function deleteUserArtifacts(userId: number): Promise<void> {
  return serial(async () => {
    ensureArtifactTables()
    const rows = database().prepare('SELECT id FROM artifacts WHERE user_id = ?').all(userId) as unknown as { id: string }[]
    for (const row of rows) await deleteNow(userId, String(row.id))
  })
}

// ---- One write at a time ----
// Everything that writes blobs, removes them, or checks the quota and the artifact count runs in
// this one queue. Otherwise a version being written (its blob stored, its rows not yet committed)
// could lose that blob to a prune or delete running at the same time, a version could be added to
// an artifact deleted meanwhile, and parallel requests could each pass the quota check before any
// of them counted. Reads (and the render route) don't wait for it.
let queue: Promise<unknown> = Promise.resolve()
function serial<T>(run: () => Promise<T>): Promise<T> {
  const next = queue.then(run, run)
  queue = next.catch(() => {})
  return next
}

export const createArtifact = (...a: Parameters<typeof createNow>) => serial(() => createNow(...a))
export const addVersion = (...a: Parameters<typeof addVersionNow>) => serial(() => addVersionNow(...a))
export const deleteArtifact = (...a: Parameters<typeof deleteNow>) => serial(() => deleteNow(...a))
export const pruneVersions = (...a: Parameters<typeof pruneNow>) => serial(() => pruneNow(...a))
export const collectBlobs = (...a: Parameters<typeof collectNow>) => serial(() => collectNow(...a))
