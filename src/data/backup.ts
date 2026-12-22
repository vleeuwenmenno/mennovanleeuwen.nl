import { synced } from '../os/synced'
import { BACKUP_DEFAULTS, BACKUP_KEY, backupPrefsOf, type BackupPrefs } from './backupPrefs'

// The app's side of the backup model (src/data/backupPrefs.ts), synced with the account.

const prefs = synced<BackupPrefs>(BACKUP_KEY, BACKUP_DEFAULTS, { normalize: backupPrefsOf })
export const useBackupPrefs = prefs.use
export const setBackupPrefs = (patch: Partial<BackupPrefs>) => prefs.set((p) => ({ ...p, ...patch }))
