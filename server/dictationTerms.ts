import type { IncomingMessage, ServerResponse } from 'node:http'
import type { User } from './auth.ts'
import { database } from './db.ts'
import { HttpError, json, readJson } from './http.ts'
import { AUTO_PER_ORIGIN, TERM_MAX, TERM_SOURCES, TERMS_PER_USER, VARIANTS_MAX, plain, variantProblem, type Term, type TermSource } from '../src/data/vocabulary.ts'

// Dictation's personal vocabulary, per account (table dictation_terms, server/db.ts): the words
// dictation should get right (names, products, jargon), with how they tend to be misheard. The
// matching itself is in src/data/vocabulary.ts. Every query is scoped by user_id.
//
//   GET    /api/agents/dictation/terms           { terms }
//   POST   /api/agents/dictation/terms           { term, variants?, source? } → Term (an existing
//          term, same letters any capitals, gets the variants added instead)
//   PUT    /api/agents/dictation/terms/<id>      { term?, variants? } → Term
//   DELETE /api/agents/dictation/terms/<id>
//   DELETE /api/agents/dictation/terms?source=auto   removes every auto-added term (tombstoned)
//
// Other server code adds terms with addTerm (the add_vocabulary_term tool, source 'ai') and
// seedAutoTerms / removeAutoTerms (meant for MCP plugins, source 'auto').

type Row = { id: number; term: string; variants: string; source: string; origin: string | null; created_at: number; last_used_at: number | null; use_count: number }

const toTerm = (r: Row): Term => ({
  id: r.id,
  term: r.term,
  variants: (() => {
    try {
      const v = JSON.parse(r.variants)
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
    } catch {
      return []
    }
  })(),
  source: (TERM_SOURCES as string[]).includes(r.source) ? (r.source as TermSource) : 'manual',
  origin: r.origin,
  createdAt: r.created_at,
  lastUsedAt: r.last_used_at,
  useCount: r.use_count,
})

const clean = (s: string) => s.normalize('NFC').replace(/\s+/g, ' ').trim()

/** A term as typed: 1 to 64 characters, no line breaks or control characters. */
function checkTerm(v: unknown): string {
  if (typeof v !== 'string') throw new HttpError(400, 'A term is text')
  const t = clean(v)
  if (!t) throw new HttpError(400, 'The term is empty')
  if ([...t].length > TERM_MAX) throw new HttpError(400, `A term is at most ${TERM_MAX} characters`)
  if (/\p{Cc}/u.test(t)) throw new HttpError(400, 'A term is one line of text')
  return t
}

/** Spoken variants: at most 10 of at most 64 characters, lowercase, never only everyday words. */
function checkVariants(v: unknown, term: string): string[] {
  if (v === undefined || v === null) return []
  if (!Array.isArray(v)) throw new HttpError(400, 'Variants are a list')
  const out: string[] = []
  for (const x of v) {
    if (typeof x !== 'string') throw new HttpError(400, 'A variant is text')
    const s = clean(x).toLowerCase()
    if (!s) continue
    if ([...s].length > TERM_MAX) throw new HttpError(400, `A variant is at most ${TERM_MAX} characters`)
    if (/\p{Cc}/u.test(s)) throw new HttpError(400, 'A variant is one line of text')
    const problem = variantProblem(s)
    if (problem) throw new HttpError(400, problem)
    if (plain(s) !== plain(term) && !out.includes(s)) out.push(s)
  }
  if (out.length > VARIANTS_MAX) throw new HttpError(400, `At most ${VARIANTS_MAX} variants a term`)
  return out
}

export function listTerms(user: User): Term[] {
  return (database().prepare('SELECT * FROM dictation_terms WHERE user_id = ? ORDER BY lower(term)').all(user.id) as Row[]).map(toTerm)
}

const byText = (user: User, term: string) =>
  (database().prepare('SELECT * FROM dictation_terms WHERE user_id = ?').all(user.id) as Row[]).find((r) => r.term.toLowerCase() === term.toLowerCase())
const count = (user: User) => (database().prepare('SELECT COUNT(*) AS n FROM dictation_terms WHERE user_id = ?').get(user.id) as { n: number }).n

/**
 * Adds a term, or (the same letters in any capitals already there) adds the variants to it. A term
 * added by hand, by a correction or by the agent clears a tombstone; an auto one respects it.
 */
export function addTerm(user: User, body: { term?: unknown; variants?: unknown; source?: unknown }, origin: string | null = null): Term {
  const term = checkTerm(body.term)
  const source: TermSource = body.source === 'correction' || body.source === 'ai' || body.source === 'auto' ? body.source : 'manual'
  const variants = checkVariants(body.variants, term)
  const db = database()
  const existing = byText(user, term)
  if (existing) {
    const merged = [...new Set([...toTerm(existing).variants, ...variants])]
    if (merged.length > VARIANTS_MAX) throw new HttpError(400, `At most ${VARIANTS_MAX} variants a term`)
    db.prepare('UPDATE dictation_terms SET variants = ? WHERE id = ? AND user_id = ?').run(JSON.stringify(merged), existing.id, user.id)
    return toTerm({ ...existing, variants: JSON.stringify(merged) })
  }
  if (count(user) >= TERMS_PER_USER) throw new HttpError(400, `At most ${TERMS_PER_USER} terms: remove some first`)
  if (source !== 'auto') db.prepare('DELETE FROM dictation_tombstones WHERE user_id = ? AND term = ?').run(user.id, term.toLowerCase())
  const now = Date.now()
  const r = db.prepare('INSERT INTO dictation_terms (user_id, term, variants, source, origin, created_at, use_count) VALUES (?, ?, ?, ?, ?, ?, 0)').run(user.id, term, JSON.stringify(variants), source, origin, now)
  return { id: Number(r.lastInsertRowid), term, variants, source, origin, createdAt: now, lastUsedAt: null, useCount: 0 }
}

export function editTerm(user: User, id: number, body: { term?: unknown; variants?: unknown }): Term {
  const db = database()
  const row = db.prepare('SELECT * FROM dictation_terms WHERE id = ? AND user_id = ?').get(id, user.id) as Row | undefined
  if (!row) throw new HttpError(404, 'No such term')
  const term = body.term === undefined ? row.term : checkTerm(body.term)
  const clash = byText(user, term)
  if (clash && clash.id !== id) throw new HttpError(409, `“${clash.term}” is already a term`)
  const variants = body.variants === undefined ? toTerm(row).variants.filter((v) => plain(v) !== plain(term)) : checkVariants(body.variants, term)
  db.prepare('UPDATE dictation_terms SET term = ?, variants = ? WHERE id = ? AND user_id = ?').run(term, JSON.stringify(variants), id, user.id)
  return toTerm({ ...row, term, variants: JSON.stringify(variants) })
}

/** Deletes a term; an auto-added one is tombstoned so the next seed doesn't bring it back. */
export function deleteTerm(user: User, id: number) {
  const db = database()
  const row = db.prepare('SELECT term, source FROM dictation_terms WHERE id = ? AND user_id = ?').get(id, user.id) as { term: string; source: string } | undefined
  if (!row) throw new HttpError(404, 'No such term')
  db.prepare('DELETE FROM dictation_terms WHERE id = ? AND user_id = ?').run(id, user.id)
  if (row.source === 'auto') tombstone(user, row.term)
}

const tombstone = (user: User, term: string) =>
  database().prepare('INSERT OR IGNORE INTO dictation_tombstones (user_id, term, created_at) VALUES (?, ?, ?)').run(user.id, term.toLowerCase(), Date.now())

/** "Remove all auto terms": each one tombstoned. */
export function deleteAutoTerms(user: User): number {
  const rows = database().prepare("SELECT id, term FROM dictation_terms WHERE user_id = ? AND source = 'auto'").all(user.id) as { id: number; term: string }[]
  for (const r of rows) tombstone(user, r.term)
  database().prepare("DELETE FROM dictation_terms WHERE user_id = ? AND source = 'auto'").run(user.id)
  return rows.length
}

/** Counts a use of each term (a correction applied), for ranking. */
export function bumpTerms(user: User, ids: readonly number[]) {
  const now = Date.now()
  const st = database().prepare('UPDATE dictation_terms SET use_count = use_count + 1, last_used_at = ? WHERE id = ? AND user_id = ?')
  for (const id of new Set(ids)) st.run(now, id, user.id)
}

/**
 * For MCP plugins (not wired up yet): names a plugin knows (its own name, names from a list tool
 * the user opted in to) become auto terms with `origin` ("mcp:<pluginId>"). Skips tombstoned terms
 * and ones that exist already, caps at AUTO_PER_ORIGIN per origin and at the account's cap, and
 * never throws for one bad name. Returns how many were added.
 */
export function seedAutoTerms(user: User, origin: string, names: readonly string[]): number {
  if (!origin || origin.length > 120) return 0
  const db = database()
  const tombs = new Set((db.prepare('SELECT term FROM dictation_tombstones WHERE user_id = ?').all(user.id) as { term: string }[]).map((r) => r.term))
  let have = (db.prepare("SELECT COUNT(*) AS n FROM dictation_terms WHERE user_id = ? AND source = 'auto' AND origin = ?").get(user.id, origin) as { n: number }).n
  let added = 0
  for (const raw of names) {
    if (have >= AUTO_PER_ORIGIN) break
    let term: string
    try {
      term = checkTerm(raw)
    } catch {
      continue
    }
    if ([...term].length < 3 || tombs.has(term.toLowerCase()) || byText(user, term)) continue
    try {
      addTerm(user, { term, source: 'auto' }, origin)
    } catch {
      break // the account's cap
    }
    have++
    added++
  }
  return added
}

/** For MCP plugins: the auto terms a plugin added go when the plugin goes (no tombstones: it may come back). */
export function removeAutoTerms(user: User, origin: string): number {
  return Number(database().prepare("DELETE FROM dictation_terms WHERE user_id = ? AND source = 'auto' AND origin = ?").run(user.id, origin).changes)
}

export async function handleDictationTermsApi(req: IncomingMessage, res: ServerResponse, url: URL, method: string, user: User): Promise<boolean> {
  const path = url.pathname
  if (path === '/api/agents/dictation/terms') {
    if (method === 'GET' || method === 'HEAD') return json(res, 200, { terms: listTerms(user) }), true
    if (method === 'POST') {
      const body = await readJson<{ term?: unknown; variants?: unknown; source?: unknown }>(req, 16 * 1024)
      // From the page only hand-added terms and corrections: 'ai' and 'auto' are the server's.
      return json(res, 200, addTerm(user, { ...body, source: body.source === 'correction' ? 'correction' : 'manual' })), true
    }
    if (method === 'DELETE' && url.searchParams.get('source') === 'auto') return json(res, 200, { removed: deleteAutoTerms(user) }), true
    return false
  }
  const id = /^\/api\/agents\/dictation\/terms\/(\d{1,12})$/.exec(path)?.[1]
  if (!id) return false
  if (method === 'PUT') return json(res, 200, editTerm(user, Number(id), await readJson(req, 16 * 1024))), true
  if (method === 'DELETE') return deleteTerm(user, Number(id)), json(res, 200, { ok: true }), true
  return false
}
