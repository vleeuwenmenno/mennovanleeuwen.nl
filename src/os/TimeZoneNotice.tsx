import { useState } from 'react'
import { zoneGap, zonePlace } from '../data/timeZone'
import { closeZoneQuestion, keepZone, switchAccountZone, type ZoneQuestion } from './accountZone'

/** "You seem to be in Tokyo": a notice in the corner's stack (src/os/Notifications.tsx) that stays until it is answered. When it comes and goes: src/os/accountZone.ts. */
export function TimeZoneNotice({ q }: { q: ZoneQuestion }) {
  const [move, setMove] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [here, home] = [zonePlace(q.device), zonePlace(q.account)]
  const gap = zoneGap(q.account, q.device)
  const change = async () => {
    setBusy(true)
    setError(null)
    try {
      await switchAccountZone(q.device, move && q.tasks > 0)
    } catch (e) {
      setError(`Nothing changed, your agent tasks could not be moved: ${(e as Error).message}`)
      setBusy(false)
    }
  }
  return (
    <div className="notice tz-notice" role="group" aria-label="Time zone">
      <div className="notice-main">
        <span className="notice-text">
          <strong>You seem to be in {here}</strong>
          <span className="muted">
            Your account is on {home} time, {gap ?? 'the same now but not all year'}.
          </span>
        </span>
      </div>
      {q.tasks > 0 && (
        <label className="tz-notice-tasks">
          <input type="checkbox" checked={move} disabled={busy} onChange={(e) => setMove(e.target.checked)} />
          Also move {q.tasks} scheduled agent task{q.tasks === 1 ? '' : 's'}
        </label>
      )}
      {error && (
        <p className="t-red tz-notice-error" role="alert">
          {error}
        </p>
      )}
      <div className="notice-buttons">
        <button className="btn btn-small" disabled={busy} onClick={() => keepZone({ device: q.device, account: q.account })}>
          Keep {home}
        </button>
        <button className="btn btn-small btn-primary" disabled={busy} onClick={() => void change()}>
          Switch to {here}
        </button>
      </div>
      <button className="notice-close" onClick={closeZoneQuestion} aria-label="Not now" title="Not now">
        <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden stroke="currentColor" strokeWidth="1.6" strokeLinecap="square">
          <path d="M2 2l8 8M10 2l-8 8" />
        </svg>
      </button>
    </div>
  )
}
