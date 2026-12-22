// What happens when a model can't be reached (server/agentUnreachable.ts says what counts).
//
// - The user may name one backup model (Settings → Agents → Models), and a task its own, or none.
//   It only ever takes over for work nobody is watching (tasks, the morning check-in) and, quietly,
//   for the short calls beside a conversation (titles, suggestions, the safety check, compaction).
//   A chat turn with someone at the screen never switches by itself: its error offers the backup.
// - Bank rules win: a backup that may not see bank data is never given any (bankAllows, and the
//   gate in front of every call, server/agentBank.ts).
// - Work nobody watches tries again for a moment first (a restart takes a minute or two).
// - A model that was just found unreachable is remembered for a few minutes, so that ten runs do
//   not each wait out the same failure. One notification says it is down, one that it is back.

import { shortModelName, type Effort } from '../src/data/agentModelNames.ts'
import { BACKUP_KEY, backupPrefsOf, NEVER_BACKUP, type BackupPrefs, type Fallback } from '../src/data/backupPrefs.ts'
import { bankMarked, bankMayRun, bankModelAllowed } from './agentBank.ts'
import { providerOf } from './agentChatGPT.ts'
import { customModelThere, listCustomOpenAI, parseCustomModel } from './agentCustomOpenAI.ts'
import { isUnreachable, type UnreachableKind } from './agentUnreachable.ts'
import { accounts, type User } from './auth.ts'
import { database } from './db.ts'
import { notify } from './notifier.ts'
import { readState } from './state.ts'

export const backupPrefs = (userId: number): BackupPrefs => backupPrefsOf(readState({ id: userId } as User)[BACKUP_KEY]?.value)

export type Backup = { model: string; effort: Effort | null }

/** The backup for work on `model`: a task's own choice, else the account's; null: none. */
export function backupFor(userId: number, model: string, own?: string | null): Backup | null {
  if (own === NEVER_BACKUP) return null
  const prefs = own ? null : backupPrefs(userId)
  const pick = own ?? prefs!.model
  return pick && pick !== model ? { model: pick, effort: prefs?.effort ?? null } : null
}

/** Whether a backup may be given what this thread holds. `bankTask`: its task may read the bank, so it may hold some any moment. */
export const bankAllows = (userId: number, thread: string | null, model: string, bankTask = false): boolean =>
  !(bankTask || bankMarked(thread)) || bankModelAllowed(userId, model) || (!!thread && bankMarked(thread) && bankMayRun(thread, model))

// --- names -----------------------------------------------------------------------------------------

/** A model as the user reads it: "Muse", "Opus 5.5". */
export function nameOf(user: User, model: string): string {
  const parsed = parseCustomModel(model)
  if (!parsed) return shortModelName(model)
  const endpoint = listCustomOpenAI(user).find((e) => e.id === parsed.endpointId)
  return shortModelName(model, endpoint?.customModels?.find((m) => m.id === parsed.modelId)?.label)
}

export const fallbackOf = (user: User, from: string, to: string, why: UnreachableKind): Fallback => ({ from, fromName: nameOf(user, from), to, toName: nameOf(user, to), ...(why === 'rate' ? { rate: true } : {}) })

// --- timing ----------------------------------------------------------------------------------------

const num = (raw: string | undefined, usual: number) => (raw !== undefined && Number.isFinite(Number(raw)) && raw !== '' ? Math.max(0, Number(raw)) : usual)
const list = (raw: string | undefined, usual: number[]) => (raw ? raw.split(',').map(Number).filter((n) => Number.isFinite(n) && n >= 0) : usual)

export const timing = {
  /** Tries again within a run: a restart of a local model server takes a minute or two */
  brief: () => list(process.env.AGENT_BACKUP_BRIEF_MS, [15_000, 45_000, 90_000]),
  /** Then, with no backup to run on, the run waits: each wait in turn, the last repeating */
  later: () => list(process.env.AGENT_BACKUP_LATER_MS, [5, 15, 30, 60].map((m) => m * 60_000)),
  /** How long a run waits in all before it fails */
  window: () => num(process.env.AGENT_BACKUP_WINDOW_MS, 6 * 3600_000),
  /** How long an unreachable endpoint is remembered */
  down: () => num(process.env.AGENT_BACKUP_DOWN_MS, 3 * 60_000),
  /** How often one that was told about is looked at again */
  probe: () => num(process.env.AGENT_BACKUP_PROBE_MS, 5 * 60_000),
  /** A usage limit's wait that is still worth sitting out, and the wait taken when none is said */
  rateShort: () => num(process.env.AGENT_BACKUP_RATE_SHORT_MS, 2 * 60_000),
  rateUsual: () => num(process.env.AGENT_BACKUP_RATE_MS, 30_000),
}

export const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((done, fail) => {
    if (signal.aborted) return fail(signal.reason)
    const stop = () => (clearTimeout(t), fail(signal.reason))
    const t = setTimeout(() => (signal.removeEventListener('abort', stop), done()), ms)
    signal.addEventListener('abort', stop, { once: true })
  })

// --- what is down ----------------------------------------------------------------------------------

type Outage = { user_id: number; key: string; model: string; since: number; until: number; tried: number; notified: number; checked_at: number }

/** What a failure says something about: the whole endpoint or provider, or only the one model. */
const endpointKey = (model: string) => {
  const parsed = parseCustomModel(model)
  return parsed ? `custom/${parsed.endpointId}` : providerOf(model)
}
const keyOf = (model: string, kind: UnreachableKind) => (kind === 'missing' ? model : endpointKey(model))

const outagesOf = (userId: number, model: string) => database().prepare('SELECT * FROM agent_outages WHERE user_id = ? AND key IN (?, ?)').all(userId, endpointKey(model), model) as Outage[]

/** Whether a model was found unreachable a moment ago. `tried`: and work already tried it again for a while. */
export const isDown = (userId: number, model: string, tried = false): boolean => outagesOf(userId, model).some((o) => o.until > Date.now() && (!tried || !!o.tried))

export function markDown(userId: number, model: string, kind: UnreachableKind, tried = false) {
  // A usage limit is not an outage: the model is there.
  if (kind === 'rate') return
  const now = Date.now()
  database()
    .prepare(
      `INSERT INTO agent_outages (user_id, key, model, since, until, tried, notified, checked_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?)
       ON CONFLICT (user_id, key) DO UPDATE SET model = excluded.model, until = excluded.until, tried = MAX(tried, excluded.tried)`,
    )
    .run(userId, keyOf(model, kind), model, now, now + timing.down(), tried ? 1 : 0, now)
}

const listeners = new Set<(userId: number) => void>()
/** Called when a model that was down answers again (agentTasks wakes the runs that wait for one). */
export const onReachable = (fn: (userId: number) => void) => void listeners.add(fn)

/** A model answered: whatever was marked down about it is over. */
export function markUp(user: User, model: string) {
  const down = outagesOf(user.id, model)
  if (!down.length) return
  database().prepare('DELETE FROM agent_outages WHERE user_id = ? AND key IN (?, ?)').run(user.id, endpointKey(model), model)
  const told = down.find((o) => o.notified)
  if (told) notify(user, { source: 'agents.reach', title: `${nameOf(user, told.model)} can be reached again`, action: { app: 'agents', props: { tab: 'tasks' } }, tag: `model-reach-${told.key}` })
  for (const fn of listeners) fn(user.id)
}

/** The one notification for an outage that work nobody watches ran into. */
export function tellDown(user: User, model: string, meanwhile: string) {
  const row = outagesOf(user.id, model).find((o) => !o.notified)
  if (!row || outagesOf(user.id, model).some((o) => o.notified)) return
  // Said once per outage, also when the user has it switched off now.
  database().prepare('UPDATE agent_outages SET notified = 1 WHERE user_id = ? AND key = ?').run(user.id, row.key)
  notify(user, { source: 'agents.reach', title: `${nameOf(user, model)} can’t be reached`, body: meanwhile, action: { app: 'agents', props: { tab: 'tasks' } }, tag: `model-reach-${row.key}` })
}

/** Looks again at what was told about (only a custom endpoint can be looked at without sending it anything). */
export async function probeOutages() {
  const now = Date.now()
  const rows = database().prepare('SELECT * FROM agent_outages WHERE notified = 1 AND checked_at <= ?').all(now - timing.probe()) as Outage[]
  for (const o of rows) {
    database().prepare('UPDATE agent_outages SET checked_at = ? WHERE user_id = ? AND key = ?').run(now, o.user_id, o.key)
    const user = accounts().find((u) => u.id === o.user_id)
    if (user && parseCustomModel(o.model) && (await customModelThere(user, o.model))) markUp(user, o.model)
  }
}

// --- work nobody watches ---------------------------------------------------------------------------

/** Nothing can be reached now: the work waits and is tried again later. */
export class Waiting extends Error {
  model: string
  constructor(model: string, message: string) {
    super(message)
    this.model = model
  }
}

type Attempt<T> = { ok: true; value: T } | { ok: false; kind: UnreachableKind }

/** One model, tried again after each of `waits` while it can't be reached. `waited`: told the time spent waiting, which is not the run's work. */
async function attempt<T>(user: User, model: string, call: (model: string) => Promise<T>, waits: number[], signal: AbortSignal, waited: (ms: number) => void): Promise<Attempt<T>> {
  let limits = 0
  for (let i = 0; ; i++) {
    try {
      const value = await call(model)
      markUp(user, model)
      return { ok: true, value }
    } catch (e) {
      if (signal.aborted || !isUnreachable(e, true)) throw e
      let wait: number | undefined = waits[i]
      if (e.kind === 'rate') {
        const asked = e.retryAfterMs ?? timing.rateUsual()
        wait = asked <= timing.rateShort() && limits++ < 2 ? asked : undefined
        i-- // a limit's wait is not one of the tries for an outage
      }
      if (wait === undefined) return { ok: false, kind: e.kind }
      await sleep(wait, signal)
      waited(wait)
    }
  }
}

export type Unattended<T> = { value: T; model: string; fallback?: Fallback }

/**
 * A call for work nobody watches: the model, tried again for a while, then the backup. Throws
 * Waiting when neither can be reached (or the backup may not be used), anything else as it came.
 * `on`: the backup the work has already moved to, which it stays on.
 */
export async function unattended<T>(o: { user: User; model: string; backup: Backup | null; /** Why the backup may not be used, when it may not */ barred?: string; on?: boolean; /** Someone is waiting for this one ("Do it now"): no waiting for a restart, and no notification */ hurried?: boolean; signal: AbortSignal; call: (model: string) => Promise<T>; waited?: (ms: number) => void }): Promise<Unattended<T>> {
  const { user, model, backup, signal } = o
  const waited = o.waited ?? (() => {})
  const name = nameOf(user, model)
  const usable = backup && !o.barred ? backup : null
  const brief = o.hurried ? [] : timing.brief()
  const tried = !o.hurried
  const tell = (m: string, meanwhile: string) => void (o.hurried || tellDown(user, m, meanwhile))
  if (o.on && usable) {
    const r = await attempt(user, usable.model, o.call, isDown(user.id, usable.model, true) ? [] : brief, signal, waited)
    if (r.ok) return { value: r.value, model: usable.model }
    markDown(user.id, usable.model, r.kind, tried)
    const why = `${name} and ${nameOf(user, usable.model)}, its backup, could not be reached`
    tell(usable.model, 'Background work waits and is tried again.')
    throw new Waiting(usable.model, why)
  }
  // Found down a moment ago, after being tried for a while: not waited for again.
  let kind: UnreachableKind = 'network'
  if (o.hurried || !isDown(user.id, model, true)) {
    const r = await attempt(user, model, o.call, brief, signal, waited)
    if (r.ok) return { value: r.value, model }
    kind = r.kind
    markDown(user.id, model, kind, tried)
  }
  if (usable && (o.hurried || !isDown(user.id, usable.model, true))) {
    const r = await attempt(user, usable.model, o.call, brief.slice(0, 1), signal, waited)
    if (r.ok) {
      tell(model, `Background work that uses it runs on ${nameOf(user, usable.model)} meanwhile.`)
      return { value: r.value, model: usable.model, fallback: fallbackOf(user, model, usable.model, kind) }
    }
    markDown(user.id, usable.model, r.kind, tried)
  }
  const why = `${name} could not be reached${o.barred ? `, and ${o.barred}` : usable ? `, nor could ${nameOf(user, usable.model)}, its backup` : ''}`
  tell(model, o.barred ? `Background work that uses it waits and is tried again: ${o.barred}.` : 'Background work that uses it waits and is tried again.')
  throw new Waiting(model, why)
}

// --- the short calls beside a conversation ----------------------------------------------------------

/**
 * A title, a suggestion, a safety check or a compaction: on the backup, quietly, when its model
 * can't be reached. `ready`: whether the account can run the backup; `thread`: whose words go.
 */
export async function quietly<T>(user: User, thread: string | null, model: string, ready: (model: string) => boolean, call: (model: string, backup: Backup | null) => Promise<T>): Promise<T> {
  const picked = backupFor(user.id, model)
  const backup = picked && ready(picked.model) && bankAllows(user.id, thread, picked.model) ? picked : null
  if (backup && isDown(user.id, model)) return call(backup.model, backup)
  try {
    const value = await call(model, null)
    markUp(user, model)
    return value
  } catch (e) {
    if (!isUnreachable(e)) throw e
    markDown(user.id, model, e.kind)
    if (!backup) throw e
    return call(backup.model, backup)
  }
}
