// The account's assistant: one chat thread that stays, shown above the others (src/apps/
// AgentsAssistant.tsx). It is an ordinary thread (quick = 0) marked `assistant`, so everything that
// works in a thread works in it. What differs is kept here and in a few checks in server/agents.ts:
// it keeps its name, is not archived, moved, pinned or deleted like other threads, always compacts
// itself, and with the assistant switched off in Settings it is left out of every list and search,
// with nothing deleted. It is made the first time it is used, never before.

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { User } from './auth.ts'
import { randomUUID } from 'node:crypto'
import { bankMarked } from './agentBank.ts'
import { database } from './db.ts'
import { HttpError, json } from './http.ts'
import { readState } from './state.ts'
import { createThread, deleteThread, freshAssistant, getThread, type Thread } from './agents.ts'
import { ASSISTANT_KEY, assistantName, assistantPrefsOf, type AssistantPrefs } from '../src/data/assistantPrefs.ts'
import type { AnsweredBy } from '../src/data/modelSwitch.ts'

export const assistantPrefs = (userId: number): AssistantPrefs => assistantPrefsOf(readState({ id: userId } as User)[ASSISTANT_KEY]?.value)

/** 1 while it is switched on, else 0: for `(assistant = 0 OR ?)` in a list or search of threads. */
export const assistantShown = (userId: number): 0 | 1 => (assistantPrefs(userId).on ? 1 : 0)

export const assistantThreadId = (userId: number): string | null =>
  (database().prepare('SELECT id FROM agent_threads WHERE user_id = ? AND assistant = 1').get(userId) as { id: string } | undefined)?.id ?? null

/** Its title is the name from Settings, wherever a title shows (lists, notifications, the thread tools, search). */
export function syncAssistantTitle(userId: number) {
  const name = assistantName(assistantPrefs(userId))
  database().prepare('UPDATE agent_threads SET title = ? WHERE user_id = ? AND assistant = 1 AND title != ?').run(name, userId, name)
}

/**
 * The paragraph its system prompt gets. Static (only the name, which rarely changes), so it stays in
 * the cached prefix of every round.
 */
export const assistantLines = (name: string): string =>
  `This thread is the user's standing personal assistant, called ${name}: one conversation they come back to for months, for anything. Answer briefly and directly. Use what you remember, and remember what will matter later. When a job is long, or a subject of its own, offer to start a new thread for it, or a background task that reports back here (create_task with report_to this_thread), and do it once they agree. Each of their messages ends with when it was sent.`

/**
 * What is not a choice in the assistant, so the windows don't show it: it answers in Quick, on Auto
 * and without a work folder (a thread or a task is there for the rest). A window from before, or a
 * terminal, that sends something else changes nothing.
 */
export const ASSISTANT_FIXED = { mode: 'quick', permission: 'auto', workdir: null } as const

/** One in the making per account, so two first uses at once make one thread. */
const making = new Map<number, Promise<string>>()

/** The assistant's thread, made now when this is its first use. Refused while it is switched off. */
export function ensureAssistant(user: User): Promise<string> {
  const prefs = assistantPrefs(user.id)
  if (!prefs.on) return Promise.reject(new HttpError(409, 'The assistant is switched off (Settings → Agents → Assistant)'))
  const have = assistantThreadId(user.id)
  if (have) return syncAssistantTitle(user.id), Promise.resolve(have)
  let p = making.get(user.id)
  if (!p) {
    p = make(user, prefs).finally(() => making.delete(user.id))
    making.set(user.id, p)
  }
  return p
}

async function make(user: User, prefs: AssistantPrefs): Promise<string> {
  const tools = (readState(user).agents?.value as { tools?: unknown } | undefined)?.tools
  const made = await createThread(user, { ...ASSISTANT_FIXED, ...(prefs.model ? { model: prefs.model } : {}), ...(prefs.effort ? { effort: prefs.effort } : {}), ...(Array.isArray(tools) ? { tools: tools.filter((g) => g !== 'bank') } : {}) })
  // Made while this one was being made (another server process): that one stays.
  const have = assistantThreadId(user.id)
  if (have) return deleteThread(user, made.id), have
  database().prepare("UPDATE agent_threads SET assistant = 1, title = ?, title_source = 'user' WHERE id = ? AND user_id = ?").run(assistantName(prefs), made.id, user.id)
  return made.id
}

/** Deletes the assistant and everything said in it, for good: its own action, never a thread's Delete. */
export function deleteAssistant(user: User): { deleted: boolean } {
  const id = assistantThreadId(user.id)
  if (id) deleteThread(user, id, true)
  return { deleted: !!id }
}

// --- bank data --------------------------------------------------------------------------------------
//
// A thread that has read bank data is marked for good (server/agentBank.ts), which a conversation
// meant to last for ever cannot live with. So a task's report never marks it by itself, and Start
// fresh can give it back unmarked: by moving the marked conversation out of it, when nothing of
// that conversation would reach it any more.

/** Whether a report with bank data in it is kept out: it would be what marks the assistant. */
export const keptFromAssistant = (thread: string, bank: boolean | undefined): boolean =>
  !!bank && isAssistant(thread) && !bankMarked(thread)
export const isAssistant = (thread: string): boolean => !!database().prepare('SELECT 1 FROM agent_threads WHERE id = ? AND assistant = 1').get(thread)
export const BANK_NOTICE = 'This run saw your bank accounts, so what it found is not copied here. Open the run to read it (Agents → Tasks).'

/** How many memories the assistant, or a subagent of its, wrote or changed since it was marked. They reach every later turn. */
function memoriesSinceBank(thread: string): number {
  const db = database()
  const since = (db.prepare('SELECT bank_at FROM agent_threads WHERE id = ?').get(thread) as { bank_at: number | null }).bank_at ?? 0
  const ids = [thread, ...(db.prepare('SELECT id FROM agent_subagents WHERE parent_thread = ?').all(thread) as { id: string }[]).map((r) => r.id)]
  const marks = ids.map(() => '?').join(', ')
  const written = db.prepare(`SELECT id FROM agent_memories WHERE thread_id IN (${marks}) AND COALESCE(updated_at, created_at) >= ?`).all(...ids, since) as { id: number }[]
  // A memory made elsewhere and changed from here keeps the other thread's id: its call says which.
  const changed = db.prepare(`SELECT m.id FROM agent_messages t JOIN agent_memories m ON m.id = CASE WHEN json_valid(t.content) THEN json_extract(t.content, '$.updated') END WHERE t.thread_id IN (${marks}) AND t.role = 'tool' AND t.tool_name = 'update_memory' AND t.created_at >= ?`).all(...ids, since) as { id: number }[]
  return new Set([...written, ...changed].map((m) => m.id)).size
}

/** The conversation so far, moved to an archived thread of its own, which keeps the mark. */
function moveAway(user: User, thread: string): string {
  const db = database()
  const to = randomUUID()
  const title = `${assistantName(assistantPrefs(user.id))}, until ${new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}`
  const columns = (db.prepare('PRAGMA table_info(agent_threads)').all() as { name: string }[]).map((c) => c.name)
  const set: Record<string, string> = { id: '?', title: '?', title_source: "'user'", assistant: '0', archived: '1', queue: 'NULL', interrupted: 'NULL' }
  db.exec('BEGIN')
  try {
    db.prepare(`INSERT INTO agent_threads (${columns.join(', ')}) SELECT ${columns.map((c) => set[c] ?? c).join(', ')} FROM agent_threads WHERE id = ? AND user_id = ?`).run(...columns.flatMap((c) => (c === 'id' ? [to] : c === 'title' ? [title] : [])), thread, user.id)
    for (const [table, column] of [['agent_messages', 'thread_id'], ['agent_images', 'thread_id'], ['agent_image_masks', 'thread_id'], ['agent_shares', 'thread_id'], ['agent_subagents', 'parent_thread'], ['agent_video_projects', 'thread_id'], ['agent_memories', 'thread_id']])
      db.prepare(`UPDATE ${table} SET ${column} = ? WHERE ${column} = ?`).run(to, thread)
    // A task's earlier runs landed in what moved; the ones still to come land in the assistant.
    db.prepare('UPDATE agent_task_runs SET origin_thread = ? WHERE origin_thread = ? AND origin_message IS NOT NULL').run(to, thread)
    db.prepare("UPDATE agent_threads SET bank = 0, bank_at = NULL, bank_models = NULL, tools = CASE WHEN tools IS NULL THEN NULL ELSE (SELECT json_group_array(value) FROM json_each(tools) WHERE value != 'bank') END WHERE id = ?").run(thread)
    db.exec('COMMIT')
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
  return to
}

/**
 * What Start fresh does about a marked assistant: `moved` is the thread its conversation went to
 * (it is unmarked now), `kept` the number of memories that hold it to the mark.
 */
export function setAsideBank(user: User, thread: string): { moved?: string; kept?: number } {
  if (!bankMarked(thread)) return {}
  const kept = memoriesSinceBank(thread)
  return kept ? { kept } : { moved: moveAway(user, thread) }
}

/** ?tail=N&before=ID of a thread's address: the window asked for, or none for all of it. */
export function pageQuery(q: URLSearchParams): { tail: number; before?: number } | undefined {
  const tail = Number(q.get('tail'))
  if (!Number.isSafeInteger(tail) || tail < 1) return undefined
  const before = Number(q.get('before'))
  return { tail: Math.min(tail, 200), ...(Number.isSafeInteger(before) && before > 0 ? { before } : {}) }
}

/**
 * A window of a long thread: from the start of the turn that holds its `tail`th newest message
 * (before `before`), so a reply's tool calls and their results stay together. `more`: there is
 * older; `by`: what wrote the last reply before the window, for the model dividers.
 */
export function pageOf(thread: string, tail: number, before = Number.MAX_SAFE_INTEGER): { from: number; more: boolean; by: AnsweredBy | null } {
  const db = database()
  const nth = db.prepare('SELECT id FROM agent_messages WHERE thread_id = ? AND id < ? ORDER BY id DESC LIMIT 1 OFFSET ?').get(thread, before, tail - 1) as { id: number } | undefined
  const start = nth && (db.prepare("SELECT id FROM agent_messages WHERE thread_id = ? AND id <= ? AND role IN ('user', 'compact', 'report', 'agent', 'subagent') ORDER BY id DESC LIMIT 1").get(thread, nth.id) as { id: number } | undefined)
  const from = start?.id ?? 0
  const more = from > 0 && !!db.prepare('SELECT 1 FROM agent_messages WHERE thread_id = ? AND id < ? LIMIT 1').get(thread, from)
  const prev = more ? (db.prepare("SELECT stats FROM agent_messages WHERE thread_id = ? AND id < ? AND role = 'assistant' AND stats IS NOT NULL ORDER BY id DESC LIMIT 1").get(thread, from) as { stats: string } | undefined) : undefined
  const last = prev ? (JSON.parse(prev.stats) as { model?: string; effort?: string; insteadOf?: string }) : null
  return { from, more, by: last?.model ? { model: last.model, ...(last.effort ? { effort: last.effort } : {}), ...(last.insteadOf ? { insteadOf: last.insteadOf } : {}) } : null }
}

/** /api/agents/assistant: GET says whether there is one yet, POST opens it (making it), DELETE forgets it. */
export async function handleAssistantApi(req: IncomingMessage, res: ServerResponse, path: string, method: string, user: User): Promise<boolean> {
  const thread = (id: string): Thread => getThread(user, id, { tail: 1 }).thread
  if (path === '/api/agents/assistant' && (method === 'GET' || method === 'HEAD')) {
    const id = assistantThreadId(user.id)
    return json(res, 200, { thread: id && assistantShown(user.id) ? thread(id) : null }), true
  }
  if (path === '/api/agents/assistant' && method === 'POST') return json(res, 200, { thread: thread(await ensureAssistant(user)) }), true
  if (path === '/api/agents/assistant' && method === 'DELETE') return json(res, 200, deleteAssistant(user)), true
  if (path === '/api/agents/assistant/fresh' && method === 'POST') {
    const id = assistantThreadId(user.id)
    if (!id) throw new HttpError(404, 'There is no assistant yet')
    return json(res, 200, freshAssistant(user, id)), true
  }
  return false
}
