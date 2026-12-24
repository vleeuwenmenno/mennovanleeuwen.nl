import type { EffectiveLimit } from '../src/data/limits.ts'
import { formatLimit } from '../src/data/limits.ts'
import { ensureArtifactTables } from './artifactStore.ts'
import type { User } from './auth.ts'
import { database } from './db.ts'
import { HttpError } from './http.ts'
import { effectiveLimits, limitFor, type LimitSubject } from './limits.ts'

// How much of the database each account takes up, now that anyone can sign up: synced desktop
// state, Agents threads (with their attachments), generated images and memories, the Video
// Studio's videos (files on disk, counted by their size), artifacts (their files, each distinct
// content once), tasks, shared links, notifications, background tasks' runs and mail, and plugins
// with their call log, and what is cached of linked bank accounts. The most one account may hold is its Storage limit (server/limits.ts:
// its own override, else its tier's default set in Settings → Users, else for regular accounts
// USER_STORAGE_MB, else 2 GB; admins are Unlimited by default); reads and deletes keep working when
// it is full.

/** The account's storage limit in bytes: Infinity when Unlimited. */
const limit = (who: LimitSubject) => limitFor(who, 'storageMb') * 1024 * 1024

/** The account's storage limit as it is written: `2 GB`, `500 MB`, `Unlimited`. */
export function limitLabel(who: LimitSubject): string {
  const mb = limitFor(who, 'storageMb')
  return formatLimit('storageMb', Number.isFinite(mb) ? mb : null)
}

/**
 * The stores an account's quota counts, each one query (every `?` is the account's id): `n` is its
 * bytes, about (the length of every stored text, in characters, and of every blob, in bytes; so a
 * picture kept as base64 counts as its base64), `c` how many there are. Each is a sum over an
 * index that starts with the account (or a thread or list of it), so usedBytes stays a handful
 * of indexed scans of the account's own rows. These are the quota's own sums: usedBytes,
 * Settings → Users (server/admin.ts), checkRoom and Settings → Sync's breakdown all add up exactly
 * these and nothing else. `files` splits the messages' attachments out of the messages' sum.
 */
const AGGREGATES = [
  ['settings', 'SELECT SUM(LENGTH(value) + LENGTH(key)) AS n, COUNT(*) AS c FROM state WHERE user_id = ?'],
  ['references', 'SELECT SUM(LENGTH(a.source_id) + 16) AS n, COUNT(*) AS c FROM agent_image_source_aliases a JOIN agent_messages m ON m.id = a.message_id JOIN agent_threads t ON t.id = m.thread_id WHERE t.user_id = ?'],
  ['messages', `SELECT SUM(LENGTH(m.content) + IFNULL(LENGTH(m.thinking), 0) + IFNULL(LENGTH(m.tool_calls), 0) + IFNULL(LENGTH(m.attachments), 0)) AS n, COUNT(*) AS c,
       SUM(IFNULL(LENGTH(m.attachments), 0)) AS files, COUNT(m.attachments) AS fc
       FROM agent_messages m JOIN agent_threads t ON t.id = m.thread_id WHERE t.user_id = ?`],
  ['masks', 'SELECT SUM(LENGTH(m.body) + IFNULL(LENGTH(CAST(m.details AS BLOB)), 0)) AS n, COUNT(*) AS c FROM agent_image_masks m JOIN agent_threads t ON t.id = m.thread_id WHERE t.user_id = ?'],
  ['images', 'SELECT SUM(LENGTH(i.body) + IFNULL(LENGTH(i.metadata), 0)) AS n, COUNT(*) AS c FROM agent_images i JOIN agent_threads t ON t.id = i.thread_id WHERE t.user_id = ?'],
  ['icons', 'SELECT SUM(LENGTH(body) + LENGTH(prompt) + LENGTH(slug)) AS n, COUNT(*) AS c FROM agent_icons WHERE user_id = ?'],
  ['found', 'SELECT SUM(LENGTH(body) + LENGTH(source_url) + IFNULL(LENGTH(page_url), 0) + LENGTH(title)) AS n, COUNT(*) AS c FROM agent_found_images WHERE user_id = ?'],
  ['memories', 'SELECT SUM(LENGTH(text) + LENGTH(category) + IFNULL(LENGTH(image_learning), 0) + IFNULL(LENGTH(image_profile), 0)) AS n, COUNT(*) AS c FROM agent_memories WHERE user_id = ?'],
  // The Video Studio: its projects and keyframes in the database, and its videos as files on disk (their recorded size).
  ['projects', 'SELECT SUM(LENGTH(data) + LENGTH(title)) AS n, COUNT(*) AS c FROM agent_video_projects WHERE user_id = ?'],
  ['keyframes', 'SELECT SUM(LENGTH(body)) AS n, COUNT(*) AS c FROM agent_video_sources WHERE user_id = ?'],
  ['videos', 'SELECT SUM(bytes + LENGTH(settings)) AS n, COUNT(*) AS c FROM agent_videos WHERE user_id = ?'],
  // Artifacts: their files in the blob store, each distinct content once, what their pages saved
  // and their home screen icons (as server/artifactStore.ts usage()).
  ['artifacts', `SELECT IFNULL((SELECT SUM(size) FROM (SELECT DISTINCT f.hash, f.size FROM artifact_files f JOIN artifacts a ON a.id = f.artifact_id WHERE a.user_id = ?)), 0)
       + IFNULL((SELECT SUM(bytes) FROM artifact_saves WHERE user_id = ?), 0)
       + IFNULL((SELECT SUM(LENGTH(png)) FROM artifact_app_icons WHERE user_id = ?), 0) AS n,
       (SELECT COUNT(*) FROM artifacts WHERE user_id = ?) AS c`],
  // The Tasks app's lists kept on this site, and their tasks (iCalendar text).
  ['tasks', `SELECT IFNULL((SELECT SUM(LENGTH(i.ics) + LENGTH(i.uid)) FROM task_items i JOIN task_lists l ON l.id = i.list_id WHERE l.user_id = ?), 0)
       + IFNULL((SELECT SUM(LENGTH(name) + LENGTH(color)) FROM task_lists WHERE user_id = ?), 0) AS n,
       (SELECT COUNT(*) FROM task_items i JOIN task_lists l ON l.id = i.list_id WHERE l.user_id = ?) AS c`],
  ['shares', 'SELECT SUM(LENGTH(snapshot) + LENGTH(title) + LENGTH(token)) AS n, COUNT(*) AS c FROM agent_shares WHERE user_id = ?'],
  ['notifications', `SELECT SUM(LENGTH(id) + LENGTH(title) + IFNULL(LENGTH(body), 0) + IFNULL(LENGTH(icon), 0) + IFNULL(LENGTH(action), 0) + IFNULL(LENGTH(source), 0)) AS n,
       COUNT(*) AS c FROM notifications WHERE user_id = ?`],
  // Background tasks: their instructions and settings, each run's record (summary, verdict, policy,
  // the mail that started it) and the mail waiting for a run. A run's transcript is a thread, in `messages`.
  ['background', `SELECT IFNULL((SELECT SUM(LENGTH(title) + LENGTH(instruction) + LENGTH(condition) + LENGTH(done_when) + LENGTH(schedule) + LENGTH(state_note)
         + LENGTH(policy) + LENGTH(report) + LENGTH(caps) + LENGTH(options)) FROM agent_tasks WHERE user_id = ?), 0)
       + IFNULL((SELECT SUM(LENGTH(policy) + IFNULL(LENGTH(summary), 0) + IFNULL(LENGTH(verdict), 0) + IFNULL(LENGTH(error), 0) + IFNULL(LENGTH(pending), 0)
         + IFNULL(LENGTH(delivered), 0) + IFNULL(LENGTH(trigger_mail), 0)) FROM agent_task_runs WHERE user_id = ?), 0)
       + IFNULL((SELECT SUM(LENGTH(meta) + LENGTH(email_id)) FROM agent_task_mail WHERE user_id = ?), 0)
       + IFNULL((SELECT SUM(LENGTH(what) + LENGTH(why) + LENGTH(source_title)) FROM agent_loose_ends WHERE user_id = ?), 0)
       + IFNULL((SELECT SUM(IFNULL(LENGTH(raised), 0) + IFNULL(LENGTH(last), 0)) FROM agent_checkin WHERE user_id = ?), 0) AS n,
       (SELECT COUNT(*) FROM agent_task_runs WHERE user_id = ?) AS c`],
  // Agents plugins: their settings and cached tool lists, and the log of their calls.
  ['plugins', `SELECT IFNULL((SELECT SUM(LENGTH(name) + IFNULL(LENGTH(url), 0) + IFNULL(LENGTH(stdio), 0) + IFNULL(LENGTH(auth), 0) + IFNULL(LENGTH(secrets), 0)
         + IFNULL(LENGTH(scopes), 0) + IFNULL(LENGTH(tools), 0) + IFNULL(LENGTH(server_info), 0) + IFNULL(LENGTH(last_error), 0) + IFNULL(LENGTH(bank_trust), 0)) FROM agent_plugins WHERE user_id = ?), 0)
       + IFNULL((SELECT SUM(LENGTH(server) + LENGTH(tool) + IFNULL(LENGTH(args), 0) + LENGTH(status) + IFNULL(LENGTH(error), 0)) FROM agent_plugin_calls WHERE user_id = ?), 0)
       + IFNULL((SELECT SUM(LENGTH(plugin_id) + LENGTH(tool) + LENGTH(fingerprint)) FROM agent_plugin_grants WHERE user_id = ?), 0) AS n,
       (SELECT COUNT(*) FROM agent_plugin_calls WHERE user_id = ?) AS c`],
  // Bank accounts: what is cached of them, encrypted.
  ['bank', `SELECT IFNULL((SELECT SUM(LENGTH(data) + LENGTH(key) + LENGTH(day)) FROM bank_transactions WHERE user_id = ?), 0)
       + IFNULL((SELECT SUM(LENGTH(data) + IFNULL(LENGTH(balances), 0) + LENGTH(hash)) FROM bank_accounts WHERE user_id = ?), 0)
       + IFNULL((SELECT SUM(LENGTH(session) + LENGTH(bank)) FROM bank_connections WHERE user_id = ?), 0) AS n,
       (SELECT COUNT(*) FROM bank_transactions WHERE user_id = ?) AS c`],
] as const

type Store = (typeof AGGREGATES)[number][0]
type Row = { n: number | null; c: number; files?: number | null; fc?: number }
/** One store's sum: null when it could not be read (`strict` throws instead, as the quota must). */
type Measured = { store: Store; bytes: number | null; count: number | null; files?: { bytes: number; count: number } }

/** How many times each query names the account. */
const PARAMS = new Map<string, number>(AGGREGATES.map(([, sql]) => [sql, sql.split('?').length - 1]))

function measure(userId: number, strict: boolean): Measured[] {
  const db = database()
  ensureArtifactTables()
  return AGGREGATES.map(([store, sql]) => {
    try {
      const r = db.prepare(sql).get(...Array<number>(PARAMS.get(sql)!).fill(userId)) as unknown as Row
      return { store, bytes: r.n ?? 0, count: r.c ?? 0, ...(store === 'messages' ? { files: { bytes: r.files ?? 0, count: r.fc ?? 0 } } : {}) }
    } catch (e) {
      if (strict) throw e
      return { store, bytes: null, count: null }
    }
  })
}

/** Bytes this account stores, about: the length of every stored text. */
export function usedBytes(userId: number): number {
  return measure(userId, true).reduce((sum, m) => sum + m.bytes!, 0)
}

/** What Settings → Sync shows for each part, in this order; never a stored key, value or path. */
const PARTS = [
  { id: 'settings', store: 'settings', label: 'Desktop and app settings', purpose: 'Your synced desktop, dock, notes, launchers and app settings', unit: 'items' },
  { id: 'messages', store: 'messages', label: 'Agents conversations', purpose: 'Messages, thinking and tool calls in your Agents threads', unit: 'messages' },
  { id: 'files', store: 'messages', label: 'Files in conversations', purpose: 'Pictures and files sent in Agents threads, and gpt-image pictures, kept as text', unit: 'messages with files' },
  { id: 'images', store: 'images', label: 'Generated pictures', purpose: 'Pictures made with ComfyUI in Agents and Image Studio, and pictures uploaded to Image Studio', unit: 'pictures' },
  { id: 'masks', store: 'masks', label: 'Selection masks', purpose: 'Areas drawn to change part of a picture', unit: 'masks' },
  { id: 'references', store: 'references', label: 'Picture references', purpose: 'Links that let a thread use an earlier picture again', unit: 'references' },
  { id: 'icons', store: 'icons', label: 'Icon library', purpose: 'Icons drawn with gpt-image', unit: 'icons' },
  { id: 'found', store: 'found', label: 'Found pictures', purpose: 'Pictures from the web that Agents kept', unit: 'pictures' },
  { id: 'memories', store: 'memories', label: 'Agents memories', purpose: 'What Agents remembers about you, and your picture preferences', unit: 'memories' },
  { id: 'projects', store: 'projects', label: 'Video projects', purpose: 'Video Studio projects and their timelines', unit: 'projects' },
  { id: 'keyframes', store: 'keyframes', label: 'Video keyframes', purpose: 'Pictures used as frames in Video Studio', unit: 'pictures' },
  { id: 'videos', store: 'videos', label: 'Videos', purpose: 'Video Studio clips, kept as files on the server', unit: 'videos' },
  { id: 'artifacts', store: 'artifacts', label: 'Artifacts', purpose: 'The files of your artifacts and their versions, each distinct file once, the data their pages saved and their home screen icons', unit: 'artifacts' },
  { id: 'tasks', store: 'tasks', label: 'Tasks', purpose: 'Task lists kept on this site and their tasks', unit: 'tasks' },
  { id: 'shares', store: 'shares', label: 'Shared links', purpose: 'The copy of a thread or answer each shared link shows', unit: 'links' },
  { id: 'notifications', store: 'notifications', label: 'Notifications', purpose: 'Notifications kept for you', unit: 'notifications' },
  { id: 'background', store: 'background', label: 'Background tasks', purpose: 'Background tasks, the record of each run, mail waiting for a run and the morning check-in’s loose ends', unit: 'runs' },
  { id: 'plugins', store: 'plugins', label: 'Agents plugins', purpose: 'Plugin settings, their tool lists and the log of their calls', unit: 'calls logged' },
  { id: 'bank', store: 'bank', label: 'Bank accounts', purpose: 'Balances and transactions kept from your linked banks, encrypted', unit: 'transactions' },
] as const

export type StoragePart = { id: (typeof PARTS)[number]['id']; label: string; purpose: string; unit: string; bytes: number | null; count: number | null }
/**
 * `used`/`remaining` are null when a part could not be read (unknown, never zero); `limit` and
 * `remaining` are null when the account's storage is Unlimited. `limits` are all the account's
 * limits (server/limits.ts), with what each counts so far.
 */
export type StorageReport = { used: number | null; limit: number | null; remaining: number | null; over: boolean; complete: boolean; parts: StoragePart[]; limits: EffectiveLimit[] }

/**
 * The account's storage, as its quota counts it, from one read of the database (all the sums see
 * the same moment). Over the limit, `used` is still the real figure; `remaining` is never below zero.
 */
export function storageReport(who: LimitSubject): StorageReport {
  const userId = typeof who === 'number' ? who : who.id
  const db = database()
  ensureArtifactTables()
  const own = !db.isTransaction
  if (own) db.exec('BEGIN')
  let measured: Measured[]
  try { measured = measure(userId, false) } finally { if (own) db.exec('ROLLBACK') }
  const of = (store: Store) => measured.find((m) => m.store === store)!
  const parts: StoragePart[] = PARTS.map((p) => {
    const m = of(p.store)
    const files = p.store === 'messages' ? m.files : undefined
    const bytes = m.bytes === null ? null : p.id === 'files' ? files!.bytes : p.id === 'messages' ? m.bytes - files!.bytes : m.bytes
    const count = m.count === null ? null : p.id === 'files' ? files!.count : m.count
    return { id: p.id, label: p.label, purpose: p.purpose, unit: p.unit, bytes, count }
  })
  const complete = measured.every((m) => m.bytes !== null)
  const used = complete ? measured.reduce((sum, m) => sum + m.bytes!, 0) : null
  const max = limit(who)
  const finite = Number.isFinite(max)
  return {
    used,
    limit: finite ? max : null,
    remaining: used === null || !finite ? null : Math.max(0, max - used),
    over: used !== null && used > max,
    complete,
    parts,
    limits: effectiveLimits(who, used),
  }
}

/** Bytes the account can still store before its limit (Infinity when Unlimited). */
export const roomLeft = (who: LimitSubject) => {
  const max = limit(who)
  return Number.isFinite(max) ? Math.max(0, max - usedBytes(typeof who === 'number' ? who : who.id)) : Infinity
}

/** Refuses a save of about `adding` more bytes when the account would go over its Storage limit. */
export function checkRoom(user: Pick<User, 'id' | 'admin'> | number, adding: number) {
  const max = limit(user)
  if (!Number.isFinite(max)) return
  if (usedBytes(typeof user === 'number' ? user : user.id) + adding > max) throw new HttpError(413, `Your storage is full (${limitLabel(user)}, your account's Storage limit): delete old threads, attachments or artifacts first`)
}
