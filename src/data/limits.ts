// Per-account limits (Settings → Users, server/limits.ts): how much each account may store, how
// many of a few things it may keep, and how often an hour it may use a few costly tools. Each limit has a default for regular accounts, a default for
// admins, and can be overridden per account; a value is a whole number or null for Unlimited.
//
// The single list of what is settable, shared by the server (which enforces every limit) and the
// client (which only shows and edits them). The server imports this file, so it is in the
// Dockerfile's COPY list. No browser or Node APIs here.
//
// Per-item sizes and safety caps (a task's bytes, a file in an artifact, upload sizes, …) are not
// here: they stay fixed in the code that checks them.

export type LimitId =
  | 'storageMb'
  | 'artifacts'
  | 'artifactVersions'
  | 'memories'
  | 'taskItems'
  | 'taskLists'
  | 'backgroundTasks'
  | 'sharedLinks'
  | 'plugins'
  | 'mailAccounts'
  | 'pythonRuns'
  | 'artifactViews'
  | 'pdfReads'

export type LimitDef = {
  id: LimitId
  /** As shown in Settings, and named in the error when an account reaches it. */
  label: string
  unit: 'MB' | 'count'
  /** What is counted, plural: "memories", "artifacts". */
  noun: string
  /** Built-in defaults: null is Unlimited. */
  user: number | null
  admin: number | null
  min: number
  max: number
  help: string
  /** Counts starts in the past hour (server/hourlyBudget.ts), not things kept. */
  hourly?: true
  /** Server environment variable that gives the default while no admin has set one. */
  env?: string
}

export const LIMITS: readonly LimitDef[] = [
  { id: 'storageMb', label: 'Storage', unit: 'MB', noun: 'MB', user: 2048, admin: null, min: 1, max: 10_000_000, env: 'USER_STORAGE_MB', help: 'Everything the account stores: settings, Agents threads and files, pictures, videos, artifacts, tasks, shared links and more.' },
  { id: 'artifacts', label: 'Artifacts', unit: 'count', noun: 'artifacts', user: 200, admin: 200, min: 0, max: 100_000, help: 'Artifacts the account may have.' },
  { id: 'artifactVersions', label: 'Artifact versions kept', unit: 'count', noun: 'versions', user: 50, admin: 50, min: 1, max: 10_000, help: 'Versions kept per artifact; older ones are pruned, except pinned, current and shared ones.' },
  { id: 'memories', label: 'Agents memories', unit: 'count', noun: 'memories', user: 1000, admin: 1000, min: 0, max: 1_000_000, help: 'What Agents may remember about the account.' },
  { id: 'taskItems', label: 'Tasks', unit: 'count', noun: 'tasks', user: 5000, admin: 5000, min: 0, max: 1_000_000, help: 'Tasks in the Tasks app’s lists kept on this site (not CalDAV or Google lists).' },
  { id: 'taskLists', label: 'Task lists', unit: 'count', noun: 'lists', user: 50, admin: 50, min: 0, max: 10_000, help: 'Task lists kept on this site.' },
  { id: 'backgroundTasks', label: 'Active background tasks', unit: 'count', noun: 'active tasks', user: 20, admin: 20, min: 0, max: 10_000, help: 'Agents background tasks that may be active at once.' },
  { id: 'sharedLinks', label: 'Shared links', unit: 'count', noun: 'shared links', user: 500, admin: 500, min: 0, max: 100_000, help: 'Shared links to Agents threads or answers.' },
  { id: 'plugins', label: 'Agents plugins', unit: 'count', noun: 'plugins', user: 50, admin: 50, min: 0, max: 10_000, help: 'Plugins (MCP servers) the account may add to Agents.' },
  { id: 'mailAccounts', label: 'Mail accounts', unit: 'count', noun: 'mail accounts', user: 5, admin: 5, min: 0, max: 1_000, help: 'JMAP mail accounts the Mail app may link.' },
  { id: 'pythonRuns', label: 'Python runs an hour', unit: 'count', noun: 'Python runs', user: 120, admin: 1200, min: 1, max: 100_000, hourly: true, env: 'RUNNER_RUNS_PER_HOUR', help: 'Python scripts Agents may run for the account in any 60 minutes.' },
  { id: 'artifactViews', label: 'Artifact views an hour', unit: 'count', noun: 'artifact views', user: 240, admin: 1200, min: 1, max: 100_000, hourly: true, env: 'BROWSER_VIEWS_PER_HOUR', help: 'Times Agents may look at the account’s artifacts in any 60 minutes; each size compared counts.' },
  { id: 'pdfReads', label: 'PDF reads an hour', unit: 'count', noun: 'PDF reads', user: 120, admin: 1200, min: 1, max: 100_000, hourly: true, help: 'Times Agents may read pages of a PDF in the account’s Seafile in any 60 minutes; each part of a long one counts.' },
]

export const LIMIT_IDS = LIMITS.map((l) => l.id)
export const limitDef = (id: LimitId) => LIMITS.find((l) => l.id === id)!
export const isLimitId = (v: unknown): v is LimitId => typeof v === 'string' && (LIMIT_IDS as string[]).includes(v)

export type LimitTier = 'user' | 'admin'
/** A set of values by limit: a number, or null for Unlimited. A missing key is not set. */
export type LimitValues = Partial<Record<LimitId, number | null>>

/** Where an account's limit comes from: its own override, or its tier's default. */
export type EffectiveLimit = { id: LimitId; value: number | null; source: 'override' | 'default'; tierDefault: number | null; used: number | null }

/** One limit's default for a tier: what the admin set, else its environment variable (USER_STORAGE_MB: regular accounts only), else built in. */
export type TierDefault = { value: number | null; source: 'set' | 'env' | 'builtin' }
export type LimitDefaults = Record<LimitTier, Record<LimitId, TierDefault>>

/** The value checked and cleaned, or a reason it is refused. */
export function checkLimitValue(id: LimitId, raw: unknown): { ok: true; value: number | null } | { ok: false; reason: string } {
  const def = limitDef(id)
  if (raw === null) return { ok: true, value: null }
  const n = Number(raw)
  if (typeof raw === 'boolean' || raw === '' || !Number.isInteger(n) || n < def.min || n > def.max) {
    return { ok: false, reason: `${def.label} is a whole number${def.unit === 'MB' ? ' of MB' : ''} from ${def.min} to ${def.max}, or Unlimited` }
  }
  return { ok: true, value: n }
}

/** A limit's value as written: `2 GB`, `500 MB`, `200`, `Unlimited`. */
export function formatLimit(id: LimitId, value: number | null): string {
  if (value === null) return 'Unlimited'
  if (limitDef(id).unit === 'MB') return value >= 1024 ? `${Math.round((value / 1024) * 10) / 10} GB` : `${value} MB`
  return value.toLocaleString('en-US')
}
