import { api } from '../os/account'

// Client helpers for custom OpenAI-compatible API endpoints (server/agentCustomOpenAI.ts).
// API keys stay encrypted on the server; the browser only sees whether an endpoint has one.

export type CustomOpenAIModel = {
  /** Model ID sent to the endpoint. */
  id: string
  /** Pretty name shown in the model picker. */
  label?: string
  contextLength?: number
  vision?: boolean
  thinking?: boolean
  /** Thinking effort levels the model takes, sent as `reasoning_effort` (clamped to the nearest). */
  efforts?: CustomOpenAIEffort[]
}

/** The levels a custom model can list (OpenAI's `reasoning_effort` values), lowest first. */
export const CUSTOM_OPENAI_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const
export type CustomOpenAIEffort = (typeof CUSTOM_OPENAI_EFFORTS)[number]

export type CustomOpenAIEndpoint = {
  id: string
  name: string
  url: string
  hasKey: boolean
  customModels: CustomOpenAIModel[]
  /** Model IDs only, for older clients. */
  manualModels: string[]
}

export type CustomOpenAIInput = {
  name: string
  url: string
  apiKey?: string
  clearKey?: boolean
  customModels?: CustomOpenAIModel[]
  /** Legacy: model IDs only. */
  manualModels?: string[]
}

export const listCustomOpenAI = () => api<{ endpoints: CustomOpenAIEndpoint[] }>('/api/agents/custom-openai').then((r) => r.endpoints)
export const addCustomOpenAI = (input: CustomOpenAIInput) =>
  api<{ endpoints: CustomOpenAIEndpoint[]; endpoint: CustomOpenAIEndpoint; discovered: string[] }>('/api/agents/custom-openai', { method: 'POST', json: input })
export const updateCustomOpenAI = (id: string, input: CustomOpenAIInput) =>
  api<{ endpoints: CustomOpenAIEndpoint[]; endpoint: CustomOpenAIEndpoint; discovered: string[] }>(`/api/agents/custom-openai/${encodeURIComponent(id)}`, { method: 'PUT', json: input })
export const deleteCustomOpenAI = (id: string) =>
  api<{ endpoints: CustomOpenAIEndpoint[] }>(`/api/agents/custom-openai/${encodeURIComponent(id)}`, { method: 'DELETE' }).then((r) => r.endpoints)
export const testCustomOpenAI = (id: string) =>
  api<{ ok: boolean; models: string[]; error?: string }>(`/api/agents/custom-openai/${encodeURIComponent(id)}/test`, { method: 'POST', json: {} })
