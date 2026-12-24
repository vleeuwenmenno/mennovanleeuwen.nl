import { useSyncExternalStore } from 'react'
import type { SubagentInfo, SubagentStep } from './agentSubagents'

// What a thread's subagents do right now, for their rows (src/apps/AgentsSubagents.tsx). A step
// changes every few seconds per subagent; it is kept here, apart from the thread, so that only the
// row that shows it renders again and never the conversation.

const steps = new Map<string, SubagentStep & { at: number }>()
const listeners = new Set<() => void>()

/** A step from a parent's stream (`subagentStep`). */
export function noteStep(id: string, step: SubagentStep) {
  steps.set(id, { ...step, at: Date.now() })
  for (const l of listeners) l()
}
/** A whole list from the server: what it says is newer than any step before it. */
export function noteSubagents(list: SubagentInfo[] | undefined) {
  for (const s of list ?? []) {
    if (s.status === 'running') steps.set(s.id, { doing: s.doing, runMs: s.runMs, tokens: s.tokensIn + s.tokensOut, toolCalls: s.toolCalls, at: Date.now() })
    else steps.delete(s.id)
  }
  for (const l of listeners) l()
}
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l))
/** The latest step of one, with when it was heard (this browser's clock), or null at rest. */
export const useStep = (id: string) => useSyncExternalStore(subscribe, () => steps.get(id) ?? null)
