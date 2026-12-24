import type { IncomingMessage, ServerResponse } from 'node:http'
import type { User } from './auth.ts'
import { database } from './db.ts'
import { HttpError, json, readJson } from './http.ts'
import { costUsd, priceOf } from './agentPrices.ts'
import { withoutPrivateRequest } from './privateRequest.ts'
import type { CallStats } from './agentStats.ts'
import { coveredSince, nextRenewal, outsideUse, periodStart, spentBefore, type IncludedPlan, type LedgerDay } from './includedCredit.ts'
import type { IncludedCredit, PlanUsage, PlanWindow, ProviderSpend, Spend, SpendProvider } from '../src/data/agentStats.ts'

// Money, for the Agents app: what each call to a paid provider cost (tokens times the price then,
// server/agentPrices.ts), a ledger of it per account that outlives threads, the balance an account
// says it has with a provider, and the ChatGPT plan's usage windows. Neither Anthropic nor OpenAI
// tells what is left of a prepaid balance, so "credit left" is the entered balance less what was
// spent here since; the monthly API credit of a Claude plan (server/includedCredit.ts), which the
// account also enters itself, pays before that balance does. Everything is the account's own; nothing
// of it is shown to anyone else.
//
//   GET    /api/agents/spend
//   PUT    /api/agents/spend/credit/<anthropic|openai>  { balance?: number, low?: number | null }
//   DELETE /api/agents/spend/credit/<anthropic|openai>
//   PUT    /api/agents/spend/included  { amount?: number, renews?: 1-31, used?: number }   (Anthropic only)
//   DELETE /api/agents/spend/included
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
function totals(user: Pick<User, 'id'>, provider: SpendProvider, now: number): Totals {
  const day = utcDay(now)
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

/** The included monthly credit as set over time, oldest first; the last one counts now unless it ended. */
const plansOf = (user: Pick<User, 'id'>, provider: SpendProvider) =>
  database().prepare('SELECT from_day AS "from", amount, renews, outside, ended FROM agent_included WHERE user_id = ? AND provider = ? ORDER BY from_day').all(user.id, provider) as IncludedPlan[]
const current = (plans: IncludedPlan[]) => (plans.at(-1)?.ended === null ? plans.at(-1)! : null)
const ledgerOf = (user: Pick<User, 'id'>, provider: SpendProvider) =>
  database().prepare('SELECT day, SUM(micro) AS micro, SUM(unpriced) AS unpriced FROM agent_spend WHERE user_id = ? AND provider = ? GROUP BY day ORDER BY day').all(user.id, provider) as (LedgerDay & { unpriced: number })[]

/** Whether the account has a Claude plan's monthly credit set (for /api/me). */
export const hasIncluded = (user: Pick<User, 'id'>) => !!current(plansOf(user, 'anthropic'))

/** This period: how much of the included credit is used, and when it renews. */
function includedView(plan: IncludedPlan, ledger: ReturnType<typeof ledgerOf>, total: number, today: string): IncludedCredit {
  const start = periodStart(today, plan.renews)
  const own = total - spentBefore(ledger, start)
  return {
    amount: dollars(plan.amount),
    renews: plan.renews,
    used: dollars(Math.max(0, own + (start === plan.from ? plan.outside : 0))),
    unpriced: ledger.reduce((n, d) => (d.day >= start ? n + d.unpriced : n), 0),
    renewsAt: Date.parse(nextRenewal(start, plan.renews)),
  }
}

function providerSpend(user: Pick<User, 'id'>, provider: SpendProvider, now: number): ProviderSpend {
  const t = totals(user, provider, now)
  const c = creditRow(user, provider)
  const plans = plansOf(user, provider)
  const ledger = plans.length ? ledgerOf(user, provider) : []
  const plan = current(plans)
  // The purchased balance pays only for what the included credit didn't.
  const covered = c && plans.length ? coveredSince(plans, ledger, c.spent, utcDay(now)) : 0
  return {
    today: dollars(t.today),
    month: dollars(t.month),
    total: dollars(t.total),
    since: t.since,
    unpriced: t.unpriced,
    credit: c ? { balance: dollars(c.balance), left: dollars(c.balance - (t.total - c.spent - covered)), unpriced: t.unpriced - c.unpriced, at: c.at, low: c.low === null ? null : dollars(c.low) } : null,
    included: plan ? includedView(plan, ledger, t.total, utcDay(now)) : null,
  }
}

export function spendView(user: Pick<User, 'id'>, now = Date.now()): Spend {
  return { anthropic: providerSpend(user, 'anthropic', now), openai: providerSpend(user, 'openai', now), chatgpt: planUsage(user) }
}

/** An amount of dollars as entered, in millionths. */
function amount(v: unknown, what: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1_000_000) throw new HttpError(400, `${what} is an amount in dollars, from 0 to 1,000,000`)
  return Math.round(v * 1e6)
}

/** A new balance counts from this moment; the warning amount alone leaves the count as it is. */
export function setCredit(user: Pick<User, 'id'>, provider: SpendProvider, body: { balance?: unknown; low?: unknown }, now = Date.now()) {
  const have = creditRow(user, provider)
  const balance = body.balance === undefined || body.balance === null ? null : amount(body.balance, 'The balance')
  const low = body.low === undefined ? (have?.low ?? null) : body.low === null ? null : amount(body.low, 'The warning amount')
  if (balance === null && !have) throw new HttpError(400, 'Enter the balance first')
  const t = totals(user, provider, now)
  database()
    .prepare('INSERT INTO agent_credit (user_id, provider, balance, spent, unpriced, low, at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (user_id, provider) DO UPDATE SET balance = excluded.balance, spent = excluded.spent, unpriced = excluded.unpriced, low = excluded.low, at = excluded.at')
    .run(user.id, provider, balance ?? have!.balance, balance === null ? have!.spent : t.total, balance === null ? have!.unpriced : t.unpriced, low, balance === null ? have!.at : now)
}

/**
 * The included monthly credit, from the period we are in on: what was spent in it before now counts
 * too, unless `used` says how much is gone, which holds until it renews. Periods before keep what
 * was set for them.
 */
export function setIncluded(user: Pick<User, 'id'>, body: { amount?: unknown; renews?: unknown; used?: unknown }, now = Date.now()) {
  const provider = 'anthropic'
  const plans = plansOf(user, provider)
  const have = current(plans)
  const given = (v: unknown) => v !== undefined && v !== null
  if (!have && !(given(body.amount) && given(body.renews))) throw new HttpError(400, 'Enter the monthly credit and the day it renews')
  const size = given(body.amount) ? amount(body.amount, 'The monthly credit') : have!.amount
  if (!size) throw new HttpError(400, 'The monthly credit is more than 0 dollars')
  const renews = given(body.renews) ? body.renews : have!.renews
  if (typeof renews !== 'number' || !Number.isInteger(renews) || renews < 1 || renews > 31) throw new HttpError(400, 'The renewal day is a day of the month, from 1 to 31')
  const used = given(body.used) ? amount(body.used, 'What is already used') : null
  if (used !== null && used > size) throw new HttpError(400, 'What is already used can’t be more than the monthly credit')
  const today = utcDay(now)
  const ledger = ledgerOf(user, provider)
  const total = totals(user, provider, now).total
  const ownSince = (day: string) => total - spentBefore(ledger, day)
  const start = periodStart(today, renews)
  let outside = 0
  if (used !== null) outside = outsideUse(used, size, ownSince(start))
  // An amount entered earlier in this period still holds; with another renewal day, as it stands now.
  else if (have?.outside && have.from === periodStart(today, have.renews)) outside = have.from === start ? have.outside : outsideUse(ownSince(have.from) + have.outside, size, ownSince(start))
  const db = database()
  db.exec('SAVEPOINT included')
  try {
    db.prepare('DELETE FROM agent_included WHERE user_id = ? AND provider = ? AND from_day >= ?').run(user.id, provider, start)
    db.prepare('INSERT INTO agent_included (user_id, provider, from_day, amount, renews, outside) VALUES (?, ?, ?, ?, ?, ?)').run(user.id, provider, start, size, renews, outside)
    db.exec('RELEASE included')
  } catch (e) {
    db.exec('ROLLBACK TO included; RELEASE included')
    throw e
  }
}

/** Turned off: from now on the purchased balance pays for everything, and what was included stays so. */
export function endIncluded(user: Pick<User, 'id'>, now = Date.now()) {
  database().prepare("UPDATE agent_included SET ended = ? WHERE user_id = ? AND provider = 'anthropic' AND ended IS NULL").run(totals(user, 'anthropic', now).total, user.id)
  forgetEnded(user, 'anthropic')
}

/** Without a balance to count for, or after it was cleared, what has ended says nothing any more. */
function forgetEnded(user: Pick<User, 'id'>, provider: SpendProvider) {
  if (!creditRow(user, provider) && !current(plansOf(user, provider))) database().prepare('DELETE FROM agent_included WHERE user_id = ? AND provider = ?').run(user.id, provider)
}

export async function handleSpendApi(req: IncomingMessage, res: ServerResponse, path: string, method: string, user: User): Promise<boolean> {
  if (path === '/api/agents/spend' && (method === 'GET' || method === 'HEAD')) return json(res, 200, spendView(user)), true
  if (path === '/api/agents/spend/included') {
    if (method === 'PUT') return setIncluded(user, (await readJson<Record<string, unknown> | null>(req, 512)) ?? {}), json(res, 200, spendView(user)), true
    if (method === 'DELETE') return endIncluded(user), json(res, 200, spendView(user)), true
    return false
  }
  const provider = /^\/api\/agents\/spend\/credit\/(\w+)$/.exec(path)?.[1]
  if (!isPaid(provider)) return false
  if (method === 'PUT') return setCredit(user, provider, (await readJson<{ balance?: unknown; low?: unknown } | null>(req, 512)) ?? {}), json(res, 200, spendView(user)), true
  if (method === 'DELETE') {
    database().prepare('DELETE FROM agent_credit WHERE user_id = ? AND provider = ?').run(user.id, provider)
    forgetEnded(user, provider)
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

function planUsage(user: Pick<User, 'id'>): PlanUsage | null {
  const row = database().prepare('SELECT data, at FROM agent_plan_usage WHERE user_id = ?').get(user.id) as { data: string; at: number } | undefined
  if (!row) return null
  try {
    return { at: row.at, windows: JSON.parse(row.data) as PlanWindow[] }
  } catch {
    return null
  }
}
