// The backup model (Settings → Agents → Models → "If a model can't be reached"), as the app saves it
// and the server reads it (server/agentBackup.ts). A synced key of its own, not part of the Agents
// settings: a tab still running an older version saves those without the keys it does not know.

import { EFFORTS, type Effort } from './agentModelNames.ts'

export const BACKUP_KEY = 'agents-backup'
/** A task's `backup`: a model, null for the account's setting, or this: never another model. */
export const NEVER_BACKUP = 'never'

export type BackupPrefs = {
  /** Where prompts go when a model can't be reached; null: nowhere, the default */
  model: string | null
  /** Its thinking effort (null: as for Deep research) */
  effort: Effort | null
}

export const BACKUP_DEFAULTS: BackupPrefs = { model: null, effort: null }

export function backupPrefsOf(v: unknown): BackupPrefs {
  const p = (v && typeof v === 'object' ? v : {}) as Partial<BackupPrefs>
  return {
    model: typeof p.model === 'string' && /^[\w.:/@+-]{1,160}$/.test(p.model) ? p.model : null,
    effort: EFFORTS.find((e) => e === p.effort) ?? null,
  }
}

/** A run or reply that another model wrote because its own could not be reached. */
export type Fallback = { from: string; fromName: string; to: string; toName: string; rate?: boolean }

export const fallbackLine = (f: Fallback) => `Ran on ${f.toName} because ${f.fromName} ${f.rate ? 'had reached its usage limit' : 'could not be reached'}.`
