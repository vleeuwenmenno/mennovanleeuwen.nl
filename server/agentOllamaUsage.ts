import { createHash } from 'node:crypto'
import { readCapped } from './egress.ts'
import { privateFetch, withoutPrivateRequest } from './privateRequest.ts'
import type { OllamaPlan, PlanUsage, PlanWindow } from '../src/data/agentStats.ts'

// What is left of an Ollama Cloud plan, for its card in Settings → Agents → Providers
// (https://docs.ollama.com/api/balance): monthly credit in dollars, or a session and a weekly limit
// on older plans, and purchased credit. Whose key it is and who may see it is up to the caller
// (server/agents.ts ollamaPlan). The key only ever goes to ollama.com itself: a self-hosted Ollama
// (OLLAMA_URL) has no balance and is not asked, and a redirect is not followed.
//
// Ollama allows 10 requests a minute per user, so an answer, a failure too, is kept in memory for
// a minute, and requests at the same time share one.

const CLOUD = 'https://ollama.com'
const TIMEOUT = 5_000
const MAX_BYTES = 64 * 1024
const KEEP = 60_000
/** The longest a Retry-After is honoured: a bad one must not hide the usage for the day. */
const MAX_WAIT = 15 * 60_000

const UNAVAILABLE = 'Ollama didn’t say how much of the plan is used. Try again later.'
const REFUSED = 'Ollama refused the key when asked for the plan’s usage.'

/** Whether this Ollama is Ollama Cloud itself, the only one with a balance. */
export function isOllamaCloud(base: string): boolean {
  try {
    return new URL(base).origin === CLOUD
  } catch {
    return false
  }
}

// --- the answer ------------------------------------------------------------------------------------

const record = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null)
const number = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) < 1e9 ? v : null)
const time = (v: unknown): number | null => {
  const at = typeof v === 'string' ? Date.parse(v) : NaN
  return at > 1e12 && at < 1e13 ? at : null
}
const percent = (v: number) => Math.min(100, Math.max(0, Math.round(v * 10) / 10))

/** An older plan's limit: Ollama says what remains, the bars show what is used. */
function limit(raw: unknown, name: string): PlanWindow[] {
  const l = record(raw)
  const remaining = number(l?.remaining_percent)
  if (remaining === null || remaining < 0 || remaining > 100) return []
  return [{ name, used: percent(100 - remaining), minutes: null, resetAt: time(l?.resets_at) }]
}

/** The balance as the card shows it, by what the answer holds; null when it holds nothing to show. */
export function readBalance(body: unknown, at: number): PlanUsage | null {
  const included = record(record(body)?.included)
  const balance = number(included?.balance_usd)
  const allowance = number(included?.allowance_usd)
  let windows: PlanWindow[]
  if (balance !== null && allowance !== null && allowance > 0) {
    const used = Math.max(0, allowance - balance)
    windows = [{ name: 'Monthly credit', used: percent((used / allowance) * 100), minutes: null, resetAt: time(record(included?.period)?.until), credit: { used, of: allowance } }]
  } else windows = [...limit(included?.session, 'Session limit'), ...limit(included?.weekly, 'Weekly limit')]
  const purchased = number(record(record(body)?.purchased)?.balance_usd)
  // Under half a cent would read as $0.00.
  const extra = purchased !== null && purchased >= 0.005 ? { purchased } : {}
  return windows.length || 'purchased' in extra ? { at, windows, ...extra } : null
}

/** Retry-After (seconds or a date) in milliseconds, within reason; a minute when it does not say. */
function retryAfter(header: string | null, now: number): number {
  const raw = header?.trim()
  if (!raw) return KEEP
  const ms = /^\d+$/.test(raw) ? Number(raw) * 1000 : Date.parse(raw) - now
  return Number.isNaN(ms) ? KEEP : Math.min(MAX_WAIT, Math.max(KEEP, ms))
}

// --- asking ----------------------------------------------------------------------------------------

/** One request. Never throws, and says nothing of the key or of what Ollama answered to it. */
async function ask(key: string, now: number): Promise<{ plan: OllamaPlan; keep: number }> {
  const failed = (error: string, keep = KEEP) => ({ plan: { usage: null, error }, keep })
  try {
    const res = await privateFetch(`${CLOUD}/api/balance`, { headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' }, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT) })
    if (!res.ok) {
      await res.body?.cancel().catch(() => {})
      if (res.status === 429) return failed(UNAVAILABLE, retryAfter(res.headers.get('retry-after'), now))
      return failed(res.status === 401 || res.status === 403 ? REFUSED : UNAVAILABLE)
    }
    const body: unknown = JSON.parse((await readCapped(res, MAX_BYTES)).toString('utf8'))
    return record(body) ? { plan: { usage: readBalance(body, now) }, keep: KEEP } : failed(UNAVAILABLE)
  } catch {
    return failed(UNAVAILABLE)
  }
}

/** `until`: when to ask again; Infinity while asking. */
type Entry = { plan: Promise<OllamaPlan>; until: number }
const cache = new Map<string, Entry>()

/**
 * The plan behind `key`, asked at most once a minute. `owner` is whose key it is (an account's own,
 * or the server's), so accounts never share an answer. `base` is the Ollama in use.
 */
export function ollamaUsage(base: string, owner: string, key: string, now = Date.now()): Promise<OllamaPlan> {
  if (!isOllamaCloud(base)) return Promise.resolve({ usage: null })
  // By a hash of the key: another key is another entry, and the key itself isn't kept here.
  const id = createHash('sha256').update(`${owner}\0${key}`).digest('hex')
  const have = cache.get(id)
  if (have && now < have.until) return have.plan
  for (const [k, e] of cache) if (now >= e.until) cache.delete(k)
  const entry: Entry = { until: Infinity, plan: Promise.resolve({ usage: null }) }
  // Shared by whoever asks meanwhile, so it doesn't end with the request that happened to be first.
  entry.plan = withoutPrivateRequest(() => ask(key, now)).then(({ plan, keep }) => {
    entry.until = now + keep
    return plan
  })
  cache.set(id, entry)
  return entry.plan
}
