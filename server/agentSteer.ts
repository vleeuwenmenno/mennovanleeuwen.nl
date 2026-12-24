// Steering: a message the user writes while a turn runs, for the model to read at its next step (a
// round's boundary) without stopping anything. It waits at the front of the thread's queue, marked
// `steer`, until then (server/agents.ts), so whatever ends the turn first finds it there. The pure
// parts are here.

/** Messages to steer with come before the queued ones, each kind in its own order. */
export const steersFirst = <Q extends { steer?: boolean }>(list: Q[]): Q[] => [...list.filter((q) => q.steer), ...list.filter((q) => !q.steer)]

/** The mark dropped: nothing runs any more that would read them, so they wait like the rest. */
export const unsteered = <Q extends { steer?: boolean }>(list: Q[]): Q[] => list.map(({ steer: _, ...q }) => q as Q)

type Said = { role: string; content: string; meta?: { kind: string } | null }

/** A message of the user's that came into a turn halfway: it does not start one. */
export const steered = (m: Said) => m.role === 'user' && m.meta?.kind === 'steer'

/** Where the turn under way starts: the user's (or, for a subagent, its parent's) last message that did not come in halfway. -1: not among these. */
export const turnStart = (all: Said[]) => all.map((m) => (m.role === 'user' || m.role === 'agent') && !steered(m)).lastIndexOf(true)

/**
 * What the user asked for in the turn under way, for a compaction in the middle of it: its first
 * message (or what an earlier compaction in the turn kept of it) and those that came in since.
 */
export function turnRequest(rest: Said[], kept: string | undefined, clip: (text: string) => string): string | undefined {
  const mine = rest.filter((m) => m.role === 'user')
  const start = mine.map((m) => !steered(m)).lastIndexOf(true)
  const said = [...(start < 0 && kept ? [kept] : []), ...mine.slice(Math.max(0, start)).map((m) => clip(m.content))]
  return said.length ? said.join('\n\n(Then, while you were working on that:)\n') : undefined
}

/** Said once, right after such a message: it is not a new job on its own. */
export const STEER_NOTE = "The user sent the message above while you were working on their earlier one. Take it into account from here: change course if it asks for that, and otherwise finish what you were doing as well."
