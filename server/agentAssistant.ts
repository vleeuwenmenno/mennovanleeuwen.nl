// The account's assistant: one chat thread that stays, shown above the others (src/apps/
// AgentsAssistant.tsx). It is an ordinary thread (quick = 0) marked `assistant`, so everything that
// works in a thread works in it. What differs is kept here and in a few checks in server/agents.ts:
// it keeps its name, is not archived, moved, pinned or deleted like other threads, always compacts
// itself, and with the assistant switched off in Settings it is left out of every list and search,
// with nothing deleted. It is made the first time it is used, never before.

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { User } from './auth.ts'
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
  const made = await createThread(user, { mode: 'quick', ...(prefs.model ? { model: prefs.model } : {}), ...(prefs.effort ? { effort: prefs.effort } : {}), ...(Array.isArray(tools) ? { tools: tools.filter((g) => g !== 'bank') } : {}) })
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
  const last = prev ? (JSON.parse(prev.stats) as { model?: string; effort?: string }) : null
  return { from, more, by: last?.model ? { model: last.model, ...(last.effort ? { effort: last.effort } : {}) } : null }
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
