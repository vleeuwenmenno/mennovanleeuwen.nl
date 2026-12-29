import { checkLimitValue, isLimitId, LIMITS, limitDef, type EffectiveLimit, type LimitDefaults, type LimitId, type LimitTier, type LimitValues, type TierDefault } from '../src/data/limits.ts'
import { isAdmin } from './auth.ts'
import { appSetting, database, setAppSetting } from './db.ts'
import { usedThisHour } from './hourlyBudget.ts'
import { HttpError } from './http.ts'

// Per-account limits (src/data/limits.ts lists them). An account's limit is, in this order:
//   1. its own override (user_limits, set by an admin in Settings → Users → the account),
//   2. its tier's default: admins (ADMIN_GITHUB_IDS) or regular accounts, set by an admin
//      (app_settings `limits_admin` / `limits_user`, JSON {id: number | null}),
//   3. its environment variable: for the hourly limits (RUNNER_RUNS_PER_HOUR,
//      BROWSER_VIEWS_PER_HOUR) on both tiers; for storage on regular accounts only, after the older
//      `user_storage_mb` setting (USER_STORAGE_MB),
//   4. the built-in default.
// null is Unlimited. Read on every check (a few primary-key lookups), so a change applies at once.

/** Who a limit applies to: an account by id and whether it is an admin. A bare id is looked up. */
export type LimitSubject = { id: number; admin: boolean } | number

const tierKey = (tier: LimitTier) => (tier === 'admin' ? 'limits_admin' : 'limits_user')

function readTier(tier: LimitTier): LimitValues {
  try {
    const raw = JSON.parse(appSetting(tierKey(tier)) ?? '{}') as Record<string, unknown>
    const out: LimitValues = {}
    for (const [k, v] of Object.entries(raw ?? {})) {
      if (!isLimitId(k)) continue
      const checked = checkLimitValue(k, v)
      if (checked.ok) out[k] = checked.value
    }
    return out
  } catch {
    return {}
  }
}

/** A limit's environment variable as a default; empty or not a whole number above 0 is not set. */
function envDefault(id: LimitId): TierDefault | null {
  const { env, max } = limitDef(id)
  const n = Number((env && process.env[env]) || NaN)
  return Number.isInteger(n) && n > 0 ? { value: Math.min(n, max), source: 'env' } : null
}

/** The older single storage setting (Settings → Users before per-tier limits). */
function legacyStorage(): TierDefault | null {
  const set = Number(appSetting('user_storage_mb'))
  return Number.isInteger(set) && set > 0 ? { value: set, source: 'set' } : null
}

function tierDefault(tier: LimitTier, id: LimitId, values = readTier(tier)): TierDefault {
  if (id in values) return { value: values[id]!, source: 'set' }
  // Storage's older sources were for regular accounts only: admins stay Unlimited.
  if (id !== 'storageMb' || tier === 'user') {
    const other = (id === 'storageMb' ? legacyStorage() : null) ?? envDefault(id)
    if (other) return other
  }
  return { value: limitDef(id)[tier], source: 'builtin' }
}

export function limitDefaults(): LimitDefaults {
  const out = {} as LimitDefaults
  for (const tier of ['user', 'admin'] as const) {
    const values = readTier(tier)
    out[tier] = Object.fromEntries(LIMITS.map((l) => [l.id, tierDefault(tier, l.id, values)])) as Record<LimitId, TierDefault>
  }
  return out
}

function subject(who: LimitSubject): { id: number; admin: boolean } {
  if (typeof who !== 'number') return who
  const row = database().prepare('SELECT github_id FROM users WHERE id = ?').get(who) as { github_id: number | null } | undefined
  return { id: who, admin: isAdmin(row?.github_id ?? null) }
}

function override(userId: number, id: LimitId): { value: number | null } | null {
  const row = database().prepare('SELECT value FROM user_limits WHERE user_id = ? AND limit_id = ?').get(userId, id) as { value: number | null } | undefined
  return row ? { value: row.value === null ? null : Number(row.value) } : null
}

/** The account's limit as a number: Infinity when Unlimited. */
export function limitFor(who: LimitSubject, id: LimitId): number {
  const s = subject(who)
  const own = override(s.id, id)
  const value = own ? own.value : tierDefault(s.admin ? 'admin' : 'user', id).value
  return value === null ? Infinity : value
}

/** The error for an account at a limit, naming the limit: `Memory is full: your account's limit is 1,000 Agents memories. …` */
export function atLimit(id: LimitId, value: number, status: number, what: string, hint: string): HttpError {
  const def = limitDef(id)
  return new HttpError(status, `${what}: your account's limit is ${value.toLocaleString('en-US')} ${def.noun} (${def.label})${hint ? `. ${hint}` : ''}`)
}

/** Counts what each limit counts for one account, for Settings; null where it can't be read. */
function usage(userId: number, storageBytes: number | null): Record<LimitId, number | null> {
  const db = database()
  const count = (sql: string) => {
    try { return Number((db.prepare(sql).get(userId) as { n: number }).n) } catch { return null }
  }
  return {
    storageMb: storageBytes === null ? null : Math.round((storageBytes / 1024 / 1024) * 10) / 10,
    artifacts: count('SELECT COUNT(*) AS n FROM artifacts WHERE user_id = ?'),
    artifactVersions: null,
    memories: count('SELECT COUNT(*) AS n FROM agent_memories WHERE user_id = ?'),
    taskItems: count('SELECT COUNT(*) AS n FROM task_items i JOIN task_lists l ON l.id = i.list_id WHERE l.user_id = ?'),
    taskLists: count('SELECT COUNT(*) AS n FROM task_lists WHERE user_id = ?'),
    backgroundTasks: count("SELECT COUNT(*) AS n FROM agent_tasks WHERE user_id = ? AND status = 'active'"),
    sharedLinks: count('SELECT COUNT(*) AS n FROM agent_shares WHERE user_id = ?'),
    plugins: count('SELECT COUNT(*) AS n FROM agent_plugins WHERE user_id = ?'),
    mailAccounts: count('SELECT COUNT(*) AS n FROM jmap_accounts WHERE user_id = ?'),
    pythonRuns: usedThisHour('pythonRuns', userId),
    artifactViews: usedThisHour('artifactViews', userId),
    pdfReads: usedThisHour('pdfReads', userId),
  }
}

/** Every limit of one account, with where it comes from and how much of it is used. */
export function effectiveLimits(who: LimitSubject, storageBytes: number | null): EffectiveLimit[] {
  const s = subject(who)
  const rows = database().prepare('SELECT limit_id, value FROM user_limits WHERE user_id = ?').all(s.id) as { limit_id: string; value: number | null }[]
  const own = new Map(rows.map((r) => [r.limit_id, r.value === null ? null : Number(r.value)]))
  const tier = s.admin ? 'admin' : 'user'
  const values = readTier(tier)
  const used = usage(s.id, storageBytes)
  return LIMITS.map((l) => {
    const def = tierDefault(tier, l.id, values).value
    return own.has(l.id)
      ? { id: l.id, value: own.get(l.id)!, source: 'override' as const, tierDefault: def, used: used[l.id] }
      : { id: l.id, value: def, source: 'default' as const, tierDefault: def, used: used[l.id] }
  })
}

/** Checks a body of {id: number | null}; unknown ids and bad values are refused (400). */
function cleanValues(body: unknown): LimitValues {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Limits are an object of {limit: number or null}')
  const out: LimitValues = {}
  for (const [k, v] of Object.entries(body)) {
    if (!isLimitId(k)) throw new HttpError(400, `No such limit: ${k.slice(0, 40)}`)
    const checked = checkLimitValue(k, v)
    if (!checked.ok) throw new HttpError(400, checked.reason)
    out[k] = checked.value
  }
  return out
}

/**
 * Sets defaults for one or both tiers: `{user?: {...}, admin?: {...}}`, merged into what is set.
 * A value of the string "default" removes the setting (the built-in default applies again).
 */
export function setLimitDefaults(body: { user?: unknown; admin?: unknown }): LimitDefaults {
  const next: Partial<Record<LimitTier, LimitValues>> = {}
  const resets: Partial<Record<LimitTier, LimitId[]>> = {}
  for (const tier of ['user', 'admin'] as const) {
    const raw = body?.[tier]
    if (raw === undefined) continue
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new HttpError(400, `${tier} is an object of {limit: number or null}`)
    const entries = Object.entries(raw as Record<string, unknown>)
    resets[tier] = entries.filter(([, v]) => v === 'default').map(([k]) => k).filter(isLimitId)
    next[tier] = cleanValues(Object.fromEntries(entries.filter(([, v]) => v !== 'default')))
  }
  for (const tier of ['user', 'admin'] as const) {
    if (!next[tier]) continue
    const merged: LimitValues = { ...readTier(tier), ...next[tier] }
    for (const id of resets[tier] ?? []) delete merged[id]
    setAppSetting(tierKey(tier), JSON.stringify(merged))
  }
  return limitDefaults()
}

function existingUser(raw: string): number {
  const id = Number(raw)
  if (!Number.isInteger(id) || !database().prepare('SELECT 1 FROM users WHERE id = ?').get(id)) throw new HttpError(404, 'No such user')
  return id
}

/**
 * Sets an account's overrides: {id: number | null | "default"}; "default" removes the override.
 * Any account, admins (and yourself) included: a limit is not an action against the account.
 */
export function setUserLimits(raw: string, body: unknown): void {
  const userId = existingUser(raw)
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Limits are an object of {limit: number, null or "default"}')
  const entries = Object.entries(body as Record<string, unknown>)
  const clear = entries.filter(([, v]) => v === 'default').map(([k]) => k)
  for (const k of clear) if (!isLimitId(k)) throw new HttpError(400, `No such limit: ${k.slice(0, 40)}`)
  const set = cleanValues(Object.fromEntries(entries.filter(([, v]) => v !== 'default')))
  const db = database()
  const del = db.prepare('DELETE FROM user_limits WHERE user_id = ? AND limit_id = ?')
  const put = db.prepare('INSERT INTO user_limits (user_id, limit_id, value) VALUES (?, ?, ?) ON CONFLICT (user_id, limit_id) DO UPDATE SET value = excluded.value')
  for (const k of clear) del.run(userId, k)
  for (const [k, v] of Object.entries(set)) put.run(userId, k, v)
}

/** Removes every override of an account: all its limits follow the defaults again. */
export function clearUserLimits(raw: string): void {
  database().prepare('DELETE FROM user_limits WHERE user_id = ?').run(existingUser(raw))
}
