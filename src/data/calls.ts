import { useEffect, useState } from 'react'
import { api, useAccount } from '../os/account'
import { synced } from '../os/synced'
import { CALL_DEFAULTS, callPrefsOf, CALLS_KEY, type CallLanguage, type CallPrefs, type CallVoice } from './callPrefs'

// Voice calls' settings (Settings → Agents → Calls), synced with the account, and whether this account
// has calls at all. The call itself is src/data/voiceCall.ts, which loads when the first one starts.

const prefs = synced<CallPrefs>(CALLS_KEY, CALL_DEFAULTS, { normalize: callPrefsOf })
export const useCallPrefs = prefs.use
export const setCallPrefs = (patch: Partial<CallPrefs>) => prefs.set((p) => ({ ...p, ...patch }))

let answer: { user: number; ok: Promise<boolean> } | null = null
/** Whether calls are offered: to admins, where the server has the speech service. Null while that is not known. */
export function useCallsAvailable(): boolean | null {
  const user = useAccount().user
  const [ok, setOk] = useState<boolean | null>(null)
  const id = user?.admin ? user.id : null
  useEffect(() => {
    if (id === null) return setOk(false)
    let alive = true
    if (answer?.user !== id) answer = { user: id, ok: api<{ available: boolean }>('/api/agents/call').then((r) => r.available, () => ((answer = null), false)) }
    void answer.ok.then((v) => alive && setOk(v))
    return () => {
      alive = false
    }
  }, [id])
  return ok
}

/** A voice's few words, to try it. */
export const callSample = (voice: CallVoice, language: CallLanguage) => api<Blob>('/api/agents/call/sample', { method: 'POST', json: { voice, language }, decode: (r) => (r.ok ? r.blob() : r.json()) })
