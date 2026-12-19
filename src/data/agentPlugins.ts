import { api } from '../os/account'

// Client helpers for the Agents app's plugins (server/agentPlugins.ts): MCP servers an account
// added. Tokens, static headers and environment values stay encrypted on the server; the browser
// only sees whether a header is set and which environment variables there are.

export type PluginStatus = 'new' | 'connected' | 'needs_auth' | 'needs_reauth' | 'needs_credentials' | 'error' | 'disabled'
export type PluginTool = { name: string; exposed: string | null; title?: string; description: string; readOnly: boolean; destructive: boolean; /** Read-only, no required arguments: dictation can learn names from it */ learnable?: boolean }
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
/** Where Connect goes for a server's sign-in page (a browser navigation, not a fetch). */
export const pluginSignInUrl = (id: string) => `${one(id)}/oauth/start`
