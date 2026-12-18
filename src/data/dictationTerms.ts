import { api } from '../os/account'
import type { Term } from './vocabulary'

// The account's dictation vocabulary on the server (server/dictationTerms.ts): Settings → Agents →
// Dictation lists and edits it, and the message box adds what the user corrected.

const BASE = '/api/agents/dictation/terms'
/** Said on window when the list changed here, so an open list reloads. */
export const TERMS_EVENT = 'mvlos:dictation-terms'
const changed = <T>(v: T) => (window.dispatchEvent(new Event(TERMS_EVENT)), v)

let cache: { at: number; terms: Promise<Term[]> } | null = null
export function listTerms(fresh = false): Promise<Term[]> {
  if (fresh || !cache || Date.now() - cache.at > 60_000) {
    const terms = api<{ terms: Term[] }>(BASE).then((r) => r.terms)
    cache = { at: Date.now(), terms }
    terms.catch(() => (cache = null))
  }
  return cache.terms
}
const drop = <T>(v: T) => ((cache = null), changed(v))
export const addTerm = (term: string, variants: string[] = [], source: 'manual' | 'correction' = 'manual') => api<Term>(BASE, { method: 'POST', json: { term, variants, source } }).then(drop)
export const editTerm = (id: number, body: { term?: string; variants?: string[] }) => api<Term>(`${BASE}/${id}`, { method: 'PUT', json: body }).then(drop)
export const deleteTerm = (id: number) => api<{ ok: true }>(`${BASE}/${id}`, { method: 'DELETE' }).then(drop)
export const deleteAutoTerms = () => api<{ removed: number }>(`${BASE}?source=auto`, { method: 'DELETE' }).then(drop)
