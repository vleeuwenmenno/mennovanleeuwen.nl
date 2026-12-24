// The API credit a Claude plan includes each month, counted against this server's own ledger
// (server/agentSpend.ts): which period a day falls in, and how much of what was spent the included
// credit paid for. Arithmetic only: UTC days as YYYY-MM-DD, money in millionths of a dollar.

/** What the account said, from the start of a period on. Setting it again adds a line rather than rewriting the periods before. */
export type IncludedPlan = {
  /** The first day of the period it was set in */
  from: string
  amount: number
  /** The day of the month it renews, 1 to 31 */
  renews: number
  /** Used in that first period beyond what the ledger has (elsewhere, say); below zero when the ledger has more than was entered */
  outside: number
  /** What had been spent here in all when it was turned off, or null */
  ended: number | null
}
/** The ledger, a line per day, oldest first. */
export type LedgerDay = { day: string; micro: number }

/** The renewal day in a month (`month` may run past the year's ends): the 31st is the 30th in April. */
function renewal(year: number, month: number, renews: number) {
  const days = new Date(Date.UTC(year, month + 1, 0)).getUTCDate()
  return new Date(Date.UTC(year, month, Math.min(renews, days))).toISOString().slice(0, 10)
}
const parts = (day: string) => [Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1] as const

/** The first day of the period `day` is in. */
export function periodStart(day: string, renews: number) {
  const [y, m] = parts(day)
  const own = renewal(y, m, renews)
  return own <= day ? own : renewal(y, m - 1, renews)
}

/** The day the period starting on `start` ends, which is the next one's first. */
export function nextRenewal(start: string, renews: number) {
  const [y, m] = parts(start)
  return renewal(y, m + 1, renews)
}

/** Spent on the days before `day`. */
export const spentBefore = (ledger: LedgerDay[], day: string) => ledger.reduce((sum, d) => (d.day < day ? sum + d.micro : sum), 0)

/** What an entered "already used" adds to what the ledger has for the period. */
export const outsideUse = (used: number, amount: number, own: number) =>
  // All of it used: whatever the ledger has beyond that was paid for otherwise.
  used >= amount ? Math.max(0, used - own) : used - own

/**
 * How much of what was spent after the first `since` (a running total, as the purchased balance keeps)
 * the included credit paid for. In each period it pays first, up to its amount. As the ledger only
 * grows, a period is a stretch of the running total, and its included part the start of that.
 */
export function coveredSince(plans: IncludedPlan[], ledger: LedgerDay[], since: number, today: string) {
  let covered = 0
  plans.forEach((plan, k) => {
    const until = plans[k + 1]?.from
    const stop = Math.min(plan.ended ?? Infinity, until ? spentBefore(ledger, until) : Infinity)
    for (let start = plan.from; start <= today && (!until || start < until); ) {
      const end = nextRenewal(start, plan.renews)
      const at = spentBefore(ledger, start)
      const pays = Math.max(0, plan.amount - (start === plan.from ? plan.outside : 0))
      covered += Math.max(0, Math.min(spentBefore(ledger, end), stop, at + pays) - Math.max(at, since))
      start = end
    }
  })
  return covered
}
