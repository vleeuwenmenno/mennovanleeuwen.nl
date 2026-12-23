import type { IncomingMessage, ServerResponse } from 'node:http'
import type { User } from './auth.ts'
import { database } from './db.ts'
import { HttpError, json, readJson } from './http.ts'
import { costUsd, priceOf } from './agentPrices.ts'
import { withoutPrivateRequest } from './privateRequest.ts'
import type { CallStats } from './agentStats.ts'
import type { PlanUsage, PlanWindow, ProviderSpend, Spend, SpendProvider } from '../src/data/agentStats.ts'

// Money, for the Agents app: what each call to a paid provider cost (tokens times the price then,
// server/agentPrices.ts), a ledger of it per account that outlives threads, the balance an account
// says it has with a provider, and the ChatGPT plan's usage windows. Neither Anthropic nor OpenAI
// tells what is left of a prepaid balance, so "credit left" is the entered balance less what was
// spent here since. Everything is the account's own; nothing of it is shown to anyone else.
//
//   GET    /api/agents/spend
//   PUT    /api/agents/spend/credit/<anthropic|openai>  { balance?: number, low?: number | null }
//   DELETE /api/agents/spend/credit/<anthropic|openai>
//
// Ollama Cloud's plan has a request of its own (server/agentOllamaUsage.ts), so it can't hold these up.

const PAID: readonly SpendProvider[] = ['anthropic', 'openai']
const isPaid = (p: unknown): p is SpendProvider => PAID.includes(p as SpendProvider)
const utcDay = (at: number) => new Date(at).toISOString().slice(0, 10)

/**
 * A paid call that just ended (or stopped after the provider counted it): its cost goes on `stats`,
 * to be saved with the reply, and into the account's ledger. Exactly once per request sent. Never
 * throws: the reply matters more than the bookkeeping.
 */
export function charge(user: Pick<User, 'id'>, stats: CallStats) {
  if (!isPaid(stats.provider)) return
  try {
    const cost = costUsd(priceOf(stats.model), stats)
    stats.cost = cost
    // Money already spent is written down also when the session or key it ran under is gone by now.
    withoutPrivateRequest(() =>
      database()
        .prepare('INSERT INTO agent_spend (user_id, provider, model, day, micro, calls, unpriced) VALUES (?, ?, ?, ?, ?, 1, ?) ON CONFLICT (user_id, provider, day, model) DO UPDATE SET micro = micro + excluded.micro, calls = calls + 1, unpriced = unpriced + excluded.unpriced')
        .run(user.id, stats.provider, stats.model.slice(0, 160), utcDay(Date.now()), Math.round((cost ?? 0) * 1e6), cost === null ? 1 : 0),
    )
  } catch (e) {
    console.warn('[agents] could not record what a call cost:', (e as Error).message)
  }
}

/** A saved call's stats; one from before costs were kept gets today's price, marked as an estimate. */
export function withEstimate(s: CallStats | null): CallStats | null {
  if (!s || !isPaid(s.provider) || s.cost !== undefined) return s
  return { ...s, cost: costUsd(priceOf(s.model), s), estimated: true }
}

type Totals = { total: number; unpriced: number; today: number; month: number; since: string | null }
function totals(user: Pick<User, 'id'>, provider: SpendProvider): Totals {
  const day = utcDay(Date.now())
  return database()
    .prepare(
      `SELECT COALESCE(SUM(micro), 0) AS total, COALESCE(SUM(unpriced), 0) AS unpriced,
        COALESCE(SUM(CASE WHEN day = ? THEN micro END), 0) AS today,
        COALESCE(SUM(CASE WHEN substr(day, 1, 7) = ? THEN micro END), 0) AS month,
        MIN(day) AS since
      FROM agent_spend WHERE user_id = ? AND provider = ?`,
    )
    .get(day, day.slice(0, 7), user.id, provider) as Totals
}

type CreditRow = { balance: number; spent: number; unpriced: number; low: number | null; at: number }
const creditRow = (user: Pick<User, 'id'>, provider: SpendProvider) => database().prepare('SELECT balance, spent, unpriced, low, at FROM agent_credit WHERE user_id = ? AND provider = ?').get(user.id, provider) as CreditRow | undefined

const dollars = (micro: number) => micro / 1e6

function providerSpend(user: User, provider: SpendProvider): ProviderSpend {
  const t = totals(user, provider)
  const c = creditRow(user, provider)
  return {
    today: dollars(t.today),
    month: dollars(t.month),
    total: dollars(t.total),
    since: t.since,
    unpriced: t.unpriced,
    credit: c ? { balance: dollars(c.balance), left: dollars(c.balance - (t.total - c.spent)), unpriced: t.unpriced - c.unpriced, at: c.at, low: c.low === null ? null : dollars(c.low) } : null,
  }
}

export function spendView(user: User): Spend {
  return { anthropic: providerSpend(user, 'anthropic'), openai: providerSpend(user, 'openai'), chatgpt: planUsage(user) }
}

/** An amount of dollars as entered, in millionths. */
function amount(v: unknown, what: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1_000_000) throw new HttpError(400, `${what} is an amount in dollars, from 0 to 1,000,000`)
  return Math.round(v * 1e6)
}

/** A new balance counts from this moment; the warning amount alone leaves the count as it is. */
function setCredit(user: User, provider: SpendProvider, body: { balance?: unknown; low?: unknown }) {
  const have = creditRow(user, provider)
  const balance = body.balance === undefined || body.balance === null ? null : amount(body.balance, 'The balance')
  const low = body.low === undefined ? (have?.low ?? null) : body.low === null ? null : amount(body.low, 'The warning amount')
  if (balance === null && !have) throw new HttpError(400, 'Enter the balance first')
  const t = totals(user, provider)
  database()
    .prepare('INSERT INTO agent_credit (user_id, provider, balance, spent, unpriced, low, at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (user_id, provider) DO UPDATE SET balance = excluded.balance, spent = excluded.spent, unpriced = excluded.unpriced, low = excluded.low, at = excluded.at')
    .run(user.id, provider, balance ?? have!.balance, balance === null ? have!.spent : t.total, balance === null ? have!.unpriced : t.unpriced, low, balance === null ? have!.at : Date.now())
}

export async function handleSpendApi(req: IncomingMessage, res: ServerResponse, path: string, method: string, user: User): Promise<boolean> {
  if (path === '/api/agents/spend' && (method === 'GET' || method === 'HEAD')) return json(res, 200, spendView(user)), true
  const provider = /^\/api\/agents\/spend\/credit\/(\w+)$/.exec(path)?.[1]
  if (!isPaid(provider)) return false
  if (method === 'PUT') return setCredit(user, provider, (await readJson<{ balance?: unknown; low?: unknown } | null>(req, 512)) ?? {}), json(res, 200, spendView(user)), true
  if (method === 'DELETE') {
    database().prepare('DELETE FROM agent_credit WHERE user_id = ? AND provider = ?').run(user.id, provider)
    return json(res, 200, spendView(user)), true
  }
  return false
}

// --- the ChatGPT plan ------------------------------------------------------------------------------

/**
 * One usage window from the Codex backend's response headers, as the Codex CLI reads them
 * (codex-rs/codex-api/src/rate_limits.rs): x-codex-<which>-used-percent, -window-minutes and
 * -reset-at (Unix seconds); older answers say -reset-after-seconds. Null when not there.
 */
function planWindow(headers: Headers, which: 'primary' | 'secondary', now: number): PlanWindow | null {
  const num = (name: string) => {
    const raw = headers.get(`x-codex-${which}-${name}`)?.trim()
    const v = raw ? Number(raw) : NaN
    return Number.isFinite(v) && v >= 0 ? v : null
  }
  const used = num('used-percent')
  if (used === null || used > 1000) return null
  const minutes = num('window-minutes')
  const at = num('reset-at')
  const after = num('reset-after-seconds')
  const resetAt = at && at > 1e9 && at < 1e11 ? Math.round(at * 1000) : after !== null && after < 1e8 ? now + Math.round(after * 1000) : null
  // All zeroes and no reset is how a window that does not exist is sent.
  if (!used && !minutes && resetAt === null) return null
  return { used: Math.min(100, Math.round(used * 10) / 10), minutes: minutes && minutes < 1e7 ? Math.round(minutes) : null, resetAt }
}

/** Keeps the plan's usage when an answer carries it; an answer without leaves the last one. */
export function notePlanUsage(userId: number, headers: Headers) {
  const now = Date.now()
  const windows = (['primary', 'secondary'] as const).flatMap((w) => planWindow(headers, w, now) ?? [])
  if (!windows.length) return
  try {
    database().prepare('INSERT INTO agent_plan_usage (user_id, data, at) VALUES (?, ?, ?) ON CONFLICT (user_id) DO UPDATE SET data = excluded.data, at = excluded.at').run(userId, JSON.stringify(windows), now)
  } catch (e) {
    console.warn('[agents] could not keep the plan usage:', (e as Error).message)
  }
}

export function forgetPlanUsage(userId: number) {
  database().prepare('DELETE FROM agent_plan_usage WHERE user_id = ?').run(userId)
}

function planUsage(user: User): PlanUsage | null {
  const row = database().prepare('SELECT data, at FROM agent_plan_usage WHERE user_id = ?').get(user.id) as { data: string; at: number } | undefined
  if (!row) return null
  try {
    return { at: row.at, windows: JSON.parse(row.data) as PlanWindow[] }
  } catch {
    return null
  }
}
