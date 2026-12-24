// How much of a long conversation stays in front of the agent once it has been compacted
// (server/agentCompact.ts), as Settings → Agents → New threads offers it. Shared with the server.

export type KeepLevel = 'lean' | 'balanced' | 'more'
/** `share`: of the model's context window; `most`: tokens at most. The system prompt and the tools come on top. */
export const KEEP_LEVELS: { id: KeepLevel; label: string; hint: string; share: number; most: number }[] = [
  { id: 'lean', label: 'Lean', hint: 'About 8% of the window, at most 20k tokens', share: 0.08, most: 20_000 },
  { id: 'balanced', label: 'Balanced', hint: 'About 20% of the window, at most 70k tokens', share: 0.2, most: 70_000 },
  { id: 'more', label: 'Keep more', hint: 'About 35% of the window, at most 150k tokens', share: 0.35, most: 150_000 },
]
export const keepLevelOf = (v: unknown): KeepLevel => KEEP_LEVELS.find((l) => l.id === v)?.id ?? 'balanced'

/**
 * Whether a compaction outlives a rewind (or Retry) that takes the message `from` and everything
 * after it away: it does when that message is in the part it kept word for word, since all it
 * summarised is still there. (`keep` is the first message kept; older compactions have none.)
 */
export const outlivesRewind = (m: { role: string; compact?: { keep?: number | null } }, from: number) => m.role === 'compact' && typeof m.compact?.keep === 'number' && m.compact.keep <= from
