import { api } from '../os/account'
import type { EffectiveLimit, LimitDefaults, LimitId, LimitTier } from './limits'

// Settings → Users, for admins (server/admin.ts): the accounts, with what they link and how
// much they store (never what), and whether new accounts may sign up.

export type AdminUser = {
  id: number
  login: string
  name: string | null
  avatar: string | null
  joinedAt: number
  lastSeenAt: number | null
  banned: { at: number; reason: string | null } | null
  admin: boolean
  services: string[]
  storageBytes: number
  threads: number
  /** Only from adminUser (one account): every limit, where it comes from, and its use. */
  limits?: EffectiveLimit[]
  /** The Python runner is switched on for the account (server/agentPython.ts) */
  python: boolean
  /** Looking at artifacts is switched on for the account (server/agentArtifactView.ts; admins have it anyway) */
  viewer: boolean
}

/** `storageMb`: the regular accounts' Storage default (null: Unlimited). `runner`: whether RUNNER_SOCKET is set on the server (the Python runner is configured). */
export type AdminStats = { count: number; max: number; open: boolean; banned: number; storageMb: number | null; runner?: boolean; browser?: boolean }

export const adminStats = () => api<AdminStats>('/api/admin/stats')
export const setAdminSettings = (body: { registration?: 'open' | 'closed'; maxUsers?: number; storageMb?: number }) => api<AdminStats>('/api/admin/settings', { method: 'PUT', json: body })

export function adminUsers(q: string, cursor: string | null) {
  const params = new URLSearchParams({ q, ...(cursor ? { cursor } : {}) })
  return api<{ users: AdminUser[]; next: string | null }>(`/api/admin/users?${params}`)
}

export const adminUser = (id: number) => api<AdminUser>(`/api/admin/users/${id}`)

/** Per-account limits (server/limits.ts): the defaults per tier, and one account's overrides. A value is a number, null (Unlimited) or "default" (remove the setting). */
export type LimitPatch = Partial<Record<LimitId, number | null | 'default'>>
export const getLimitDefaults = () => api<{ defaults: LimitDefaults }>('/api/admin/limits')
export const setLimitDefaults = (body: Partial<Record<LimitTier, LimitPatch>>) => api<{ defaults: LimitDefaults }>('/api/admin/limits', { method: 'PUT', json: body })
export const setUserLimits = (id: number, body: LimitPatch) => api<AdminUser>(`/api/admin/users/${id}/limits`, { method: 'PUT', json: body })
export const clearUserLimits = (id: number) => api<AdminUser>(`/api/admin/users/${id}/limits`, { method: 'DELETE' })

export const banUser = (id: number, reason: string) => api<AdminUser>(`/api/admin/users/${id}/ban`, { method: 'POST', json: { reason } })
export const unbanUser = (id: number) => api<AdminUser>(`/api/admin/users/${id}/unban`, { method: 'POST', json: {} })
export const signOutUser = (id: number) => api<AdminUser>(`/api/admin/users/${id}/signout`, { method: 'POST', json: {} })
export const deleteUser = (id: number) => api<{ ok: true }>(`/api/admin/users/${id}`, { method: 'DELETE' })
/** Switches looking at artifacts on or off for an account (admins have it anyway). */
export const setUserViewer = (id: number, on: boolean) => api<AdminUser>(`/api/admin/users/${id}/artifact-view`, { method: 'PUT', json: { on } })
/** Whether the artifact browser answers (README "Looking at artifacts"). */
export const browserHealth = () => api<{ configured: boolean; ok: boolean; message: string }>('/api/admin/browser')
/** Switches the Python runner on or off for an account, the admin's own included. */
export const setUserPython = (id: number, on: boolean) => api<AdminUser>(`/api/admin/users/${id}/python`, { method: 'PUT', json: { on } })
/** Whether the Python runner answers (README "Python runner"). */
export const runnerHealth = () => api<{ configured: boolean; ok: boolean; message: string }>('/api/admin/runner')

/** Self-hosted speech-to-text for dictation (server/stt.ts): the admin's overrides of STT_URL, STT_MODEL and STT_API_KEY. */
export type SttAdmin = {
  url: string
  model: string
  hasKey: boolean
  env: { url: string; model: string; hasKey: boolean }
  active: { url: string; model: string } | null
  hotwords: boolean
  concurrency: number
  debugKeep: boolean
}
export const getSttAdmin = () => api<SttAdmin>('/api/admin/stt')
export const setSttAdmin = (body: { url?: string; model?: string; key?: string }) => api<SttAdmin>('/api/admin/stt', { method: 'PUT', json: body })
export const testSttAdmin = () => api<{ ok: boolean; message: string }>('/api/admin/stt/test', { method: 'POST', json: {} })
