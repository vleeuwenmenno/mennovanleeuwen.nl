import { api } from '../os/account'
import type { Thread } from './agents'

// Client helpers for the Agents app's plugins (server/agentPlugins.ts): MCP servers an account
// added. Tokens, static headers and environment values stay encrypted on the server; the browser
// only sees whether a header is set and which environment variables there are.

export type PluginStatus = 'new' | 'connected' | 'needs_auth' | 'needs_reauth' | 'needs_credentials' | 'error' | 'disabled'
export type PluginTool = { name: string; exposed: string | null; title?: string; description: string; readOnly: boolean; destructive: boolean; /** Read-only, no required arguments: dictation can learn names from it */ learnable?: boolean; /** Always allowed; `changed`: the tool is not what was allowed, so it asks again */ allowed?: { since: number; changed: boolean } }
export type Plugin = {
  id: string
  kind: string
  name: string
  url: string | null
  transport: string | null
  enabled: boolean
  status: PluginStatus
  auth: string | null
  scopes: string[]
  headerSet: boolean
  headerName: string | null
  stdio: { command: string; args: string[]; cwd?: string; envKeys: string[] } | null
  tools: PluginTool[]
  server: { name?: string; version?: string; protocol?: string } | null
  lastError: string | null
  /** The tool dictation learns names from (Settings → Agents → Dictation's vocabulary), or null */
  learnTool?: string | null
  learnedAt?: number | null
  /** Trusted with bank data (src/apps/AgentsPluginTrust.tsx): how many tools run without a card in a thread with bank data, how many ask, and which are new or changed since */
  bankTrust: { since: number; run: number; ask: number; review: string[] } | null
  createdAt: number
  updatedAt: number
}
export type PluginCall = { id: number; pluginId: string; server: string; tool: string; args: string; status: string; error: string | null; ms: number; createdAt: number }
export type PluginInput =
  | { kind?: 'http'; url: string; name?: string; header?: { name: string; value: string } }
  | { kind: 'stdio'; name?: string; command: string; args: string[]; env: Record<string, string>; cwd?: string }

const one = (id: string) => `/api/agents/plugins/${encodeURIComponent(id)}`

export const listPlugins = () => api<{ plugins: Plugin[]; stdio: boolean; max: number | null }>('/api/agents/plugins')
export const addPlugin = (input: PluginInput) => api<Plugin>('/api/agents/plugins', { method: 'POST', json: input })
export const changePlugin = (id: string, change: { enabled?: boolean; name?: string; url?: string; header?: { name: string; value: string }; clearHeader?: boolean; learnTool?: string | null }) => api<Plugin>(one(id), { method: 'PUT', json: change })
export const removePlugin = (id: string) => api<{ ok: true }>(one(id), { method: 'DELETE' })
export const connectPlugin = (id: string) => api<Plugin>(`${one(id)}/connect`, { method: 'POST', json: {} })
export const signOutPlugin = (id: string) => api<Plugin>(`${one(id)}/signout`, { method: 'POST', json: {} })
export const pluginCalls = (id: string) => api<{ calls: PluginCall[] }>(`${one(id)}/calls`).then((r) => r.calls)
/** A tool as the "Trust with bank data" question shows it: what it would do, why, and whether that can be changed. */
export type TrustTool = { name: string; title?: string; description: string; fingerprint: string; run: boolean; locked: boolean; why: string; news?: 'new' | 'changed' }
export const bankTrustOffer = (id: string) => api<{ tools: TrustTool[] }>(`${one(id)}/bank-trust`)
export const trustWithBank = (id: string, tools: { name: string; fingerprint: string; run: boolean }[]) => api<Plugin>(`${one(id)}/bank-trust`, { method: 'PUT', json: { confirmed: true, tools } })
export const endBankTrust = (id: string) => api<Plugin>(`${one(id)}/bank-trust`, { method: 'DELETE' })
/** Where Connect goes for a server's sign-in page (a browser navigation, not a fetch). */
export const pluginSignInUrl = (id: string) => `${one(id)}/oauth/start`

/** What the account allowed to run without asking: tools for good, and tools for a while in a thread. */
export type PluginGrants = {
  /** Plugins trusted with bank data, with how many of their tools run on it */
  bank: { pluginId: string; server: string; since: number; run: number }[]
  always: { pluginId: string; server: string; tool: string; since: number; changed: boolean }[]
  timed: { pluginId: string; server: string; tool: string; until: number; threadId: string; thread: string }[]
}
/** Said on window when what is allowed changes here; the detail, when there is one, is how it is now. */
export const PLUGIN_GRANTS_EVENT = 'mvlos:agents-plugin-grants'
const said = (grants?: PluginGrants) => void window.dispatchEvent(new CustomEvent(PLUGIN_GRANTS_EVENT, { detail: grants }))
export const pluginGrantsChanged = () => said()
const which = (pluginId: string, tool: string) => `?plugin=${encodeURIComponent(pluginId)}&tool=${encodeURIComponent(tool)}`
export const getPluginGrants = () => api<PluginGrants>('/api/agents/plugin-grants')
/** Revokes one tool (always, and for a while in every thread), or with none named, everything. */
export const revokePluginGrants = (only?: { pluginId: string; tool: string }) => api<PluginGrants>(`/api/agents/plugin-grants${only ? which(only.pluginId, only.tool) : ''}`, { method: 'DELETE' }).then((r) => (said(r), r))
/** Ends one tool allowed for a while in one thread. */
export const revokeThreadPluginGrant = (threadId: string, pluginId: string, tool: string) => api<Thread>(`/api/agents/threads/${threadId}/plugin-grants${which(pluginId, tool)}`, { method: 'DELETE' })
