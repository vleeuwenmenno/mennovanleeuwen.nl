import type { User } from './auth.ts'
import { database } from './db.ts'
import { HttpError } from './http.ts'
import { checkRoom } from './quota.ts'

// Synced desktop state, one JSON document per key: notes, window layouts, desktop icons,
// launchers, dock order. Last write wins; the browser keeps its own copy in localStorage and
// sends `updatedAt` so an older tab can't silently overwrite a newer save.

const KEY = /^[a-z][a-z0-9:._-]{0,63}$/
const MAX_KEYS = 64

/** The widget envelope only moves forward: a tab still running an older version would drop what a
 * newer schema added (widget trust and its revocations), so its write is refused, not merged away. */
const WIDGET_STATE = 'widgets:state:v2'
const schemaOf = (value: unknown) => {
  const schema = value && typeof value === 'object' ? (value as { schema?: unknown }).schema : undefined
  return typeof schema === 'number' && Number.isSafeInteger(schema) ? schema : 0
}

/** `amended`: a closing save took the place of its page's previous one under the same version (writeState). */
export type StateEntry = { value: unknown; updatedAt: number; amended?: boolean }

/** The random id a browser gives a save, kept with the version it made (`state.write_id`). */
const WRITE_ID = /^[a-z0-9-]{8,64}$/i
const isWriteId = (id: unknown): id is string => typeof id === 'string' && WRITE_ID.test(id)
/** In its place once that version was amended. No save can name it, so that happens once. */
const AMENDED = 'amended:' // the colon: not a write id
type Row = { value: string; updated_at: number; write_id: string | null }
const entry = (r: Row): StateEntry => ({ value: JSON.parse(r.value), updatedAt: r.updated_at, ...(r.write_id === AMENDED ? { amended: true } : {}) })

export function readState(user: User): Record<string, StateEntry> {
  const rows = database().prepare('SELECT key, value, updated_at, write_id FROM state WHERE user_id = ?').all(user.id) as (Row & { key: string })[]
  return Object.fromEntries(rows.map((r) => [r.key, entry(r)]))
}

/**
 * Saves `value` unless the stored copy is newer than `base` (the version the browser last saw).
 *
 * The one exception is a page's closing save, sent while its previous save was still out: `after`
 * is that one's `writeId`. If the stored copy is exactly what that save made, the closing save takes
 * its place *without making a new version*. So whatever else is saved meanwhile, by any tab or
 * device, is accepted or refused exactly as if the closing save had been refused; all that differs
 * is which of the page's own two values the version holds. The other way round (the closing save
 * first) needs nothing: the previous one is then refused, being on top of an older version.
 */
export function writeState(user: User, key: string, body: { value?: unknown; base?: number; writeId?: unknown; after?: unknown }): StateEntry & { conflict?: boolean } {
  if (!KEY.test(key)) throw new HttpError(400, 'Bad key')
  if (body.value === undefined) throw new HttpError(400, 'Missing value')
  const db = database()
  const current = db.prepare('SELECT value, updated_at, write_id FROM state WHERE user_id = ? AND key = ?').get(user.id, key) as Row | undefined
  const older = !!current && typeof body.base === 'number' && current.updated_at > body.base
  const amend = older && isWriteId(body.after) && body.after === current.write_id
  if (older && !amend) return { ...entry(current), conflict: true }
  if (current && key === WIDGET_STATE && schemaOf(body.value) < schemaOf(JSON.parse(current.value))) throw new HttpError(409, 'Widget state was saved by a newer version of MvL OS; reload this tab')
  if (!current) {
    const { n } = db.prepare('SELECT COUNT(*) AS n FROM state WHERE user_id = ?').get(user.id) as { n: number }
    if (n >= MAX_KEYS) throw new HttpError(400, 'Too many keys')
  }
  const text = JSON.stringify(body.value)
  checkRoom(user, text.length - (current?.value.length ?? 0))
  const updatedAt = amend ? current.updated_at : Math.max(Date.now(), (current?.updated_at ?? 0) + 1)
  const writeId = amend ? AMENDED : isWriteId(body.writeId) ? body.writeId : null
  db.prepare('INSERT INTO state (user_id, key, value, updated_at, write_id) VALUES (?, ?, ?, ?, ?) ON CONFLICT (user_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, write_id = excluded.write_id').run(
    user.id,
    key,
    text,
    updatedAt,
    writeId,
  )
  return { value: body.value, updatedAt, ...(amend ? { amended: true } : {}) }
}
