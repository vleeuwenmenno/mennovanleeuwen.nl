import { ARTIFACT_SAVE_LIMITS, isSaveKey, utf8Bytes, type ArtifactSaves, type PutSaveResponse, type SaveStamps } from '../src/data/artifacts.ts'
import { ensureArtifactTables, requireArtifact } from './artifactStore.ts'
import { database } from './db.ts'
import { HttpError } from './http.ts'
import { checkRoom } from './quota.ts'

// What an artifact's page saved (localStorage does not work in its sandbox): rows keyed by account,
// artifact and key, only ever reached by the artifact's owner (routes in server/artifactApi.ts).
// The value is kept as JSON so NUL characters survive SQLite; `bytes` is the key plus value in UTF-8.
// Everything here is synchronous, so each check and its write happen with nothing in between.

/** A value's JSON may escape every byte six-fold. */
export const SAVE_BODY = ARTIFACT_SAVE_LIMITS.valueBytes * 6 + 4096

const WRITES_PER_MINUTE = 600
const rate = new Map<number, { since: number; n: number }>()

function checkRate(userId: number, now: number) {
  const r = rate.get(userId)
  if (!r || now - r.since >= 60_000) return void rate.set(userId, { since: now, n: 1 })
  if (++r.n > WRITES_PER_MINUTE) throw new HttpError(429, 'Saving too often: try again in a minute')
}

function open(userId: number, id: string) {
  ensureArtifactTables()
  requireArtifact(userId, id)
  return database()
}

export function listSaves(userId: number, id: string): ArtifactSaves {
  const rows = open(userId, id).prepare('SELECT key, value, writer, seq FROM artifact_saves WHERE user_id = ? AND artifact_id = ?').all(userId, id) as unknown as { key: string; value: string; writer: string; seq: number }[]
  return { saves: rows.map((r) => [String(r.key), JSON.parse(String(r.value)) as string]), stamps: rows.map((r) => [String(r.key), `${r.writer}:${r.seq}`]) }
}

/** listSaves without the values: what a page that was away compares before it saves again. */
export function saveStamps(userId: number, id: string): { stamps: SaveStamps } {
  const rows = open(userId, id).prepare('SELECT key, writer, seq FROM artifact_saves WHERE user_id = ? AND artifact_id = ?').all(userId, id) as unknown as { key: string; writer: string; seq: number }[]
  return { stamps: rows.map((r) => [String(r.key), `${r.writer}:${r.seq}`]) }
}

export function putSave(userId: number, id: string, body: Record<string, unknown>): PutSaveResponse {
  const db = open(userId, id)
  const { key, value, writer, seq, age } = body
  if (!isSaveKey(key)) throw new HttpError(400, `A key is 1 to ${ARTIFACT_SAVE_LIMITS.keyChars} characters, without control characters`)
  if (typeof value !== 'string') throw new HttpError(400, 'A value is a string')
  if (typeof writer !== 'string' || !writer || writer.length > 64) throw new HttpError(400, 'Bad request')
  if (!Number.isSafeInteger(seq) || !Number.isSafeInteger(age) || (age as number) < 0) throw new HttpError(400, 'Bad request')
  const size = utf8Bytes(value)
  if (size > ARTIFACT_SAVE_LIMITS.valueBytes) throw new HttpError(413, `A saved value may be at most ${ARTIFACT_SAVE_LIMITS.valueBytes / 1024} KB`)
  const now = Date.now()
  checkRate(userId, now)
  const writtenAt = now - (age as number)

  const row = db.prepare('SELECT value, bytes, writer, seq, written_at FROM artifact_saves WHERE user_id = ? AND artifact_id = ? AND key = ?').get(userId, id, key) as
    | { value: string; bytes: number; writer: string; seq: number; written_at: number }
    | undefined
  const cleared = db.prepare('SELECT cleared_at FROM artifact_save_clears WHERE artifact_id = ?').get(id) as { cleared_at: number } | undefined
  const overtaken = row && (row.writer === writer ? Number(row.seq) >= (seq as number) : Number(row.written_at) > writtenAt)
  if (overtaken || (cleared && Number(cleared.cleared_at) > writtenAt)) return { ok: true, stale: true, value: row ? (JSON.parse(String(row.value)) as string) : null }

  const bytes = utf8Bytes(key) + size
  const others = db.prepare('SELECT COUNT(*) AS c, COALESCE(SUM(bytes), 0) AS n FROM artifact_saves WHERE user_id = ? AND artifact_id = ? AND key != ?').get(userId, id, key) as { c: number; n: number }
  const before = row ? Number(row.bytes) : 0
  // Shrinking or keeping the size is always allowed, so a full account can still update its saves.
  if (bytes > before) {
    if (!row && Number(others.c) >= ARTIFACT_SAVE_LIMITS.keys) throw new HttpError(413, `An artifact may save at most ${ARTIFACT_SAVE_LIMITS.keys} keys`)
    if (Number(others.n) + bytes > ARTIFACT_SAVE_LIMITS.totalBytes) throw new HttpError(413, `An artifact may save at most ${ARTIFACT_SAVE_LIMITS.totalBytes / 1024 / 1024} MB`)
    checkRoom(userId, bytes - before)
  }
  db.prepare(`INSERT INTO artifact_saves (user_id, artifact_id, key, value, bytes, writer, seq, written_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (user_id, artifact_id, key) DO UPDATE SET value = excluded.value, bytes = excluded.bytes, writer = excluded.writer, seq = excluded.seq, written_at = excluded.written_at`)
    .run(userId, id, key, JSON.stringify(value), bytes, writer, seq as number, writtenAt)
  return { ok: true }
}

/** Removes the artifact's saves; writes a page made before now are ignored from here on. */
export function clearSaves(userId: number, id: string): void {
  const db = open(userId, id)
  db.prepare('DELETE FROM artifact_saves WHERE user_id = ? AND artifact_id = ?').run(userId, id)
  db.prepare('INSERT INTO artifact_save_clears (artifact_id, cleared_at) VALUES (?, ?) ON CONFLICT (artifact_id) DO UPDATE SET cleared_at = excluded.cleared_at').run(id, Date.now())
}
