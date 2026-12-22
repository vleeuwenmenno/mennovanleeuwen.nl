import { limitDef, type LimitId } from '../src/data/limits.ts'
import { HttpError } from './http.ts'

// The hourly limits (src/data/limits.ts, `hourly`): when each account started what in the past
// hour. In memory, so a restart forgets it. The caller passes the account's limit (server/limits.ts
// reads the counts for Settings, so this module must not import it).

const HOUR = 60 * 60 * 1000
const recent = new Map<string, number[]>()

/** The account's starts in the past hour, oldest first. */
function starts(id: LimitId, userId: number, now: number): number[] {
  return (recent.get(`${id}:${userId}`) ?? []).filter((t) => now - t < HOUR)
}

export const usedThisHour = (id: LimitId, userId: number, now = Date.now()) => starts(id, userId, now).length

/**
 * Counts `n` starts against the account's `limit` (Infinity: Unlimited), or refuses them all (429)
 * saying when they would fit. `advice` tells the model what to do instead of retrying.
 */
export function takeHourly(id: LimitId, user: { id: number; admin: boolean }, limit: number, n: number, advice: string, now = Date.now()): void {
  const list = starts(id, user.id, now)
  if (list.length + n > limit) {
    const { noun } = limitDef(id)
    const named = (count: number) => `${count} ${count === 1 ? noun.slice(0, -1) : noun}`
    const where = user.admin ? ' The limit is in Settings → Users → Limits.' : ''
    if (n > limit) throw new HttpError(429, `This call needs ${named(n)}, more than this hour's limit of ${limit}: ask for fewer, or tell the user.${where}`)
    // Room for n appears when this many of the oldest starts are an hour old: more than one
    // when the limit was lowered below what is already used.
    const wait = Math.ceil((HOUR - (now - list[list.length + n - limit - 1]!)) / 60_000)
    const left = limit - list.length
    const said = left > 0 ? `This call needs ${n} of this hour's ${named(limit)} and ${left} ${left === 1 ? 'is' : 'are'} left: it can run` : `You have used this hour's ${named(limit)}: the next one is possible`
    throw new HttpError(429, `${said} in about ${wait} minute${wait === 1 ? '' : 's'}. Don't retry before then: ${advice}.${where}`)
  }
  for (let i = 0; i < n; i++) list.push(now)
  recent.set(`${id}:${user.id}`, list)
}
