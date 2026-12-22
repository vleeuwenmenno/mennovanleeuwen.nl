import { api } from '../os/account'
import { synced } from '../os/synced'
import { CHECKIN_DEFAULTS, CHECKIN_KEY, checkinPrefsOf, type CheckinMeta, type CheckinPrefs, type CheckinReport, type CheckinStatus, type LooseEnd } from './checkinPrefs'

// The app's side of the morning check-in (server/agentCheckin.ts): its settings, synced with the
// account, the loose ends and the buttons on its cards.

const prefs = synced<CheckinPrefs>(CHECKIN_KEY, CHECKIN_DEFAULTS, { normalize: checkinPrefsOf })
export const useCheckinPrefs = prefs.use
export const setCheckinPrefs = (patch: Partial<CheckinPrefs>) => prefs.set((p) => ({ ...p, ...patch }))

export const getCheckin = () => api<{ status: CheckinStatus; ends: LooseEnd[] }>('/api/agents/checkin')
/** "Do it now": reads what is new and judges; posts only what passes. */
export const checkinNow = () => api<CheckinReport>('/api/agents/checkin/now', { method: 'POST' })
export const pressCheckinCard = (message: number, point: number, action: 'do' | 'not_now' | 'undo' | 'filled', task?: string) =>
  api<{ meta: CheckinMeta }>('/api/agents/checkin/card', { method: 'POST', json: { message, point, action, ...(task ? { task } : {}) } })
export const editLooseEnd = (id: string, patch: { what?: string; why?: string; when?: string | null; state?: 'open' | 'done' | 'dismissed' }) => api<LooseEnd>(`/api/agents/checkin/ends/${id}`, { method: 'PATCH', json: patch })
export const deleteLooseEnd = (id: string) => api(`/api/agents/checkin/ends/${id}`, { method: 'DELETE' })
export const forgetLooseEnds = () => api('/api/agents/checkin/ends', { method: 'DELETE' })
