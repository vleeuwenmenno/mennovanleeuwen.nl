import { api } from '../os/account'
import { synced } from '../os/synced'
import type { Thread } from './agents'
import { ASSISTANT_DEFAULTS, ASSISTANT_KEY, assistantPrefsOf, type AssistantPrefs } from './assistantPrefs'

// The app's side of the assistant (server/agentAssistant.ts): its settings, synced with the account,
// and the calls that open it, start it fresh and delete its history.

const prefs = synced<AssistantPrefs>(ASSISTANT_KEY, ASSISTANT_DEFAULTS, { normalize: assistantPrefsOf })
export const useAssistantPrefs = prefs.use
export const assistantPrefsNow = prefs.get
export const setAssistantPrefs = (patch: Partial<AssistantPrefs>) => prefs.set((p) => ({ ...p, ...patch }))

/** The assistant's thread, made now when this is its first use. */
export const openAssistantThread = () => api<{ thread: Thread }>('/api/agents/assistant', { method: 'POST' }).then((r) => r.thread)
export const startFresh = () => api<{ thread: Thread; /** The thread a conversation with bank data moved to */ moved?: string; /** Memories that keep it marked */ kept?: number }>('/api/agents/assistant/fresh', { method: 'POST' })
/** What Start fresh asks first; `marked`: the conversation has bank data in it. */
export const freshQuestion = (name: string, marked: boolean) =>
  marked
    ? `${name} forgets this conversation and starts with a clean context. It has bank data in it, so the messages move to Archived, as a thread of their own that stays marked, and Bank accounts is switched off here. Memory, skills and other tools stay as they are.`
    : `${name} forgets this conversation and starts with a clean context. The messages stay here to read, above a divider. Memory, skills and tools stay as they are.`
export const stillMarked = (name: string, memories: number) =>
  `${name} has a clean context, but still counts as holding bank data: ${memories === 1 ? 'a memory' : `${memories} memories`} it saved since it read your accounts still reach it. Delete ${memories === 1 ? 'that' : 'those'} in Settings → Agents → Memory and start fresh again to lift that.`
/** Said before Bank accounts is switched on in the assistant: the mark is for good. */
export const bankWarning = (name: string) =>
  `${name} is one conversation that keeps going. Once it reads your accounts it holds bank data: only models you allow for that can run it, and whatever could take it elsewhere asks you first. Start fresh then moves the conversation to Archived and gives ${name} a clean one. A thread of its own is often the better place for questions about your bank.`
export const deleteAssistantHistory = () => api<{ deleted: boolean }>('/api/agents/assistant', { method: 'DELETE' })
/** Said on window after it started fresh, or after its history was deleted: open windows read it again, or let it go. */
export const ASSISTANT_FRESH = 'mvlos:agents-assistant-fresh'
export const ASSISTANT_DELETED = 'mvlos:agents-assistant-deleted'

/** How many messages the window loads at first, and with each step further back. */
export const ASSISTANT_PAGE = 60

/**
 * A reload's latest window laid over what is on screen: older messages already read stay, as long
 * as the two meet (`kept`). Else what came stands on its own.
 */
export function mergeWindow<T extends { id: number }>(have: T[], got: T[]): { messages: T[]; kept: boolean } {
  const at = got.length ? have.findIndex((m) => m.id === got[0].id) : -1
  return at > 0 ? { messages: [...have.slice(0, at), ...got], kept: true } : { messages: got, kept: false }
}
