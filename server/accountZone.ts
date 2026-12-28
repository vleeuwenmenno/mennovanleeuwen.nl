import { normalizeTaskPrefs } from '../src/data/taskPrefs.ts'
import { cleanZone, knownZone, normalizeAccountZone, TIMEZONE_KEY } from '../src/data/timeZone.ts'
import type { User } from './auth.ts'
import { database } from './db.ts'

// The account's time zone, for everything the server does by itself (the morning check-in, task
// reminders). Agent tasks keep a zone of their own, moved along when the account's changes
// (server/agentTasks.ts, moveTasksZone).

function stored(userId: number, key: string): unknown {
  const row = database().prepare('SELECT value FROM state WHERE user_id = ? AND key = ?').get(userId, key) as { value: string } | undefined
  try {
    return row && JSON.parse(row.value)
  } catch {
    return undefined
  }
}

/**
 * The zone picked for the account (synced state "timezone"). Before there is one (no desktop was
 * opened since it exists): where a device was last used (agent_checkin.zone, the pages' heartbeat),
 * else what the Tasks app of older versions kept, else UTC.
 */
export function accountZone(user: Pick<User, 'id'>): string {
  const picked = normalizeAccountZone(stored(user.id, TIMEZONE_KEY)).zone
  if (picked) return picked
  const seen = database().prepare('SELECT zone FROM agent_checkin WHERE user_id = ?').get(user.id) as { zone: string | null } | undefined
  return knownZone(seen?.zone) ?? cleanZone(normalizeTaskPrefs(stored(user.id, 'tasks')).timeZone) ?? 'UTC'
}
