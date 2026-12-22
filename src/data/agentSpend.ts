import { api } from '../os/account'
import type { PlanUsage, PlanWindow, ProviderSpend, Spend, SpendProvider } from './agentStats'

// What the Agents app's paid models cost the account (server/agentSpend.ts), for the provider
// cards: spend from the ledger, the credit left as an estimate, and the ChatGPT plan's usage.

export type { PlanUsage, PlanWindow, ProviderSpend, Spend, SpendProvider }

export const getSpend = () => api<Spend>('/api/agents/spend')
export const setCredit = (provider: SpendProvider, patch: { balance?: number; low?: number | null }) => api<Spend>(`/api/agents/spend/credit/${provider}`, { method: 'PUT', json: patch })
export const clearCredit = (provider: SpendProvider) => api<Spend>(`/api/agents/spend/credit/${provider}`, { method: 'DELETE' })
