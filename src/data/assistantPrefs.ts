// The assistant's settings (Settings → Agents → Assistant), as the app saves them and the server
// reads them (server/agentAssistant.ts). They are a synced key of their own, not part of the
// Agents settings: a tab still running an older version saves those without the keys it does not
// know, which would switch the assistant back on and lose its name.

import { EFFORTS, type Effort } from './agentModelNames.ts'

export const ASSISTANT_KEY = 'agents-assistant'
export const ASSISTANT_NAME = 'Assistant'
export const ASSISTANT_NAME_MAX = 40

export type AssistantPrefs = {
  /** Shown above everything in the thread lists, and offered in Spotlight and as a place for task reports */
  on: boolean
  /** As typed; '' is "Assistant" (assistantName) */
  name: string
  /** The model and thinking effort it starts with, and gets again on Start fresh (null: as a new Quick thread) */
  model: string | null
  effort: Effort | null
  /** What opening Agents shows: where you left off (as without an assistant), or the assistant */
  open: 'last' | 'assistant'
}

export const ASSISTANT_DEFAULTS: AssistantPrefs = { on: true, name: '', model: null, effort: null, open: 'last' }

export function assistantPrefsOf(v: unknown): AssistantPrefs {
  const p = (v && typeof v === 'object' ? v : {}) as Partial<AssistantPrefs>
  return {
    on: p.on !== false,
    name: typeof p.name === 'string' ? p.name.slice(0, ASSISTANT_NAME_MAX) : '',
    model: typeof p.model === 'string' && /^[\w.:/@+-]{1,160}$/.test(p.model) ? p.model : null,
    effort: EFFORTS.find((e) => e === p.effort) ?? null,
    open: p.open === 'assistant' ? 'assistant' : 'last',
  }
}

/** What it is called: the typed name on one line, else "Assistant". */
export const assistantName = (p: Pick<AssistantPrefs, 'name'>): string => p.name.replace(/\s+/g, ' ').trim() || ASSISTANT_NAME
