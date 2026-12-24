import { useCallback, useEffect, useState } from 'react'
import type { Thread } from '../../data/agents'
import { synced } from '../../os/synced'

// Which threads have an answer that was not looked at yet: when each thread was last shown, kept
// with the account (synced) so a thread read on one device is read on the others too. Anything
// older than `since`, the first time Agents ran for this account (or browser, signed out), counts
// as read, or every thread would start out unread. Two devices' copies merge: per thread the later
// time wins, and `since` is the earlier of the two.

type Seen = { since: number; at: Record<string, number> }
const KEEP = 400

function trim(at: Record<string, number>) {
  const ids = Object.keys(at)
  if (ids.length > KEEP) for (const id of ids.sort((a, b) => at[a] - at[b]).slice(0, ids.length - KEEP)) delete at[id]
  return at
}

export function normalizeSeen(v: unknown): Seen {
  const s = (v && typeof v === 'object' ? v : {}) as Partial<Seen>
  const at: Record<string, number> = {}
  if (s.at && typeof s.at === 'object') for (const [id, t] of Object.entries(s.at)) if (typeof t === 'number' && Number.isFinite(t)) at[id] = t
  return { since: typeof s.since === 'number' && Number.isFinite(s.since) ? s.since : 0, at: trim(at) }
}

export function mergeSeen(local: Seen, remote: Seen): Seen {
  const at = { ...remote.at }
  for (const [id, t] of Object.entries(local.at)) if (t > (at[id] ?? 0)) at[id] = t
  const since = local.since && remote.since ? Math.min(local.since, remote.since) : local.since || remote.since
  return { since, at: trim(at) }
}

// `legacyKey`: what this browser remembered before read state followed the account.
const store = synced<Seen>('agents-seen', { since: 0, at: {} }, { legacyKey: 'mvlos.agents.seen', normalize: normalizeSeen, merge: mergeSeen, mergeTabs: true })

/** What is remembered now (for checks). */
export const seenState = () => store.get()
/** Marks a thread shown as of `at`, its `updatedAt`. */
export function markSeen(id: string, at: number) {
  if ((store.get().at[id] ?? 0) >= at) return
  store.set((prev) => ({ since: prev.since, at: trim({ ...prev.at, [id]: Math.max(at, prev.at[id] ?? 0) }) }))
}

/** `watching`: the thread on screen now, which counts as seen as it changes. */
export function useUnread(threads: Thread[], watching: string | null) {
  // The first run starts the clock; until then (`since` 0) nothing is unread.
  useEffect(() => {
    if (!store.get().since) store.set((s) => (s.since ? s : { ...s, since: Date.now() }))
  }, [])
  const seen = store.use()
  useEffect(() => {
    const t = watching ? threads.find((x) => x.id === watching) : undefined
    if (t) markSeen(t.id, t.updatedAt)
  }, [threads, watching, seen])
  return useCallback((t: Thread) => !!seen.since && !t.archived && !t.running && t.id !== watching && t.updatedAt > Math.max(seen.since, seen.at[t.id] ?? 0), [seen, watching])
}

/**
 * In a thread on screen: the first message that arrived since it was last looked at, for a "New"
 * line above it (null: none, or no thread). Placed when the thread opens, or when the page comes
 * back into view; it stays where it is while you read. Your own messages are never new. `more`:
 * there are earlier messages than these. When all of these are new, the first new one is up there:
 * the line waits until it is loaded.
 */
export function useNewSince(thread: string | null, messages: { id: number; role: string; createdAt: number }[], more = false): number | null {
  // Read while rendering, before anything marks the thread seen.
  const [looked, setLooked] = useState<{ thread: string | null; at: number; line: number | null }>({ thread: null, at: 0, line: null })
  if (thread !== looked.thread) setLooked({ thread, at: thread ? Math.max(store.get().since, store.get().at[thread] ?? 0) : 0, line: null })
  useEffect(() => {
    // Gone to another tab or app: what comes from now on is new when you are back.
    const hidden = () => document.visibilityState === 'hidden' && setLooked((l) => ({ ...l, at: Date.now(), line: null }))
    document.addEventListener('visibilitychange', hidden)
    return () => document.removeEventListener('visibilitychange', hidden)
  }, [])
  const first = thread && thread === looked.thread && looked.at && looked.line === null && !(more && messages.length && messages[0].createdAt > looked.at) ? (messages.find((m) => m.role !== 'user' && m.role !== 'tool' && m.createdAt > looked.at)?.id ?? null) : null
  useEffect(() => {
    if (first !== null) setLooked((l) => ({ ...l, line: first }))
  }, [first])
  // Your own message after it: you have seen it, so the line has done its work.
  const line = looked.line ?? first
  return line !== null && messages.some((m) => m.id === line) ? line : null
}
