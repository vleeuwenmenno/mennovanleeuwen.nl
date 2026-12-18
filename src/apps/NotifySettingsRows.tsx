import { useEffect, useState } from 'react'
import { AppIcon } from '../os/icons'
import { ACTIVITY_WINDOWS, CALENDAR_LEADS, isOff, setNotifyPrefs, setOn, useNotifyPrefs, type NotifySource as NotifySourceDef } from '../os/notifyPrefs'
import { disablePush, enablePush, pushState, sendTestPush, type PushState } from '../os/push'
import type { AppId } from '../os/wm'

// Rows of Settings → Notifications that Agents settings shows too (its Notifications section, for
// Agents and Agent tasks), so the Agents page can set them without the Settings app.

function Toggle({ on, onChange, label }: { on: boolean; onChange: (on: boolean) => void; label: string }) {
  return <button role="switch" aria-checked={on} aria-label={label} className={`set-toggle ${on ? 'is-on' : ''}`} onClick={() => onChange(!on)} />
}

/**
 * Push on this device (src/os/push.ts): Agents answers and questions as system notifications, also
 * with MvL OS closed. iPhone and iPad only have it in the app added to the Home Screen.
 */
export function PushRow() {
  const [state, setState] = useState<PushState | null>(null)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  useEffect(() => void pushState().then(setState), [])
  const run = (job: () => Promise<PushState>) => {
    setBusy(true)
    setNote(null)
    job()
      .then(setState, (e: Error) => setNote(e.message))
      .finally(() => setBusy(false))
  }
  const test = () => {
    setBusy(true)
    sendTestPush()
      .then((r) => setNote(r.sent ? `Sent to ${r.sent} device${r.sent === 1 ? '' : 's'}: it should show in a moment.` : 'No device took it: turn push off and on again here.'), (e: Error) => setNote(e.message))
      .finally(() => setBusy(false))
  }
  const text: Record<PushState, string> = {
    on: 'On: Agents answers and questions reach this device, also with MvL OS closed',
    off: 'Agents answers and questions as notifications on this device, also with MvL OS closed',
    denied: "Blocked: allow notifications for this site in the browser's (or the phone's) settings",
    install: 'On iPhone and iPad: Share → Add to Home Screen, open MvL OS from there, and turn this on in it',
    unsupported: 'Not in this browser',
  }
  return (
    <li className="set-row">
      <span className="set-row-text">
        <strong>Push notifications on this device</strong>
        {/* Wraps: the iPhone steps, or what to do about a browser without push, take a sentence or two. */}
        <span className="muted set-row-wrap">{note ?? (state ? text[state] : 'Checking…')}</span>
      </span>
      {state === 'on' && (
        <>
          <button className="btn btn-small" disabled={busy} onClick={test}>
            Send a test
          </button>
          <button className="btn btn-small" disabled={busy} onClick={() => run(disablePush)}>
            Turn off
          </button>
        </>
      )}
      {state === 'off' && (
        <button className="btn btn-small" disabled={busy} onClick={() => run(enablePush)}>
          Turn on
        </button>
      )}
    </li>
  )
}

/**
 * One app in Settings → Notifications: a switch for all of it, and for an app with several kinds
 * of notification, a fold-out list to pick single kinds (and, for Activity, how recent).
 */
export function NotifySourceRows({ src }: { src: NotifySourceDef }) {
  const prefs = useNotifyPrefs()
  const [open, setOpenRows] = useState(false)
  const appOn = !isOff(prefs, src.app)
  const kindOn = (id: string) => appOn && !isOff(prefs, `${src.app}.${id}`)
  const single = src.kinds.length === 1
  // Activity and Calendar have a setting of their own under Choose…, besides their kinds.
  const extra = src.app === 'activity' || src.app === 'calendar'
  const on = src.kinds.filter((k) => kindOn(k.id)).length
  const summary = single ? src.kinds[0].hint : !appOn ? 'Off' : on === src.kinds.length ? `All ${src.kinds.length} kinds` : on ? `${on} of ${src.kinds.length} kinds: ${src.kinds.filter((k) => kindOn(k.id)).map((k) => k.label.toLowerCase()).join(', ')}` : 'No kinds chosen'
  return (
    <>
      <li className="set-row">
        {src.icon ? <AppIcon app={src.icon as AppId} size={22} tone /> : <span className="set-glyph">M</span>}
        <span className="set-row-text">
          <strong>{src.label}</strong>
          <span className="muted">{summary}</span>
        </span>
        {(!single || extra) && (
          <button className="btn btn-small set-fold" onClick={() => setOpenRows((o) => !o)} aria-expanded={open} disabled={!appOn}>
            {open && appOn ? 'Done' : 'Choose…'}
          </button>
        )}
        <Toggle on={appOn} onChange={(v) => setOn(src.app, v)} label={`${src.label} notifications`} />
      </li>
      {open && appOn && (
        <>
          {!single && src.kinds.map((k) => (
            <li key={k.id} className="set-row set-row-sub">
              <span className="set-row-text">
                <strong>{k.label}</strong>
                <span className="muted">{k.hint}</span>
              </span>
              <Toggle on={kindOn(k.id)} onChange={(v) => setOn(`${src.app}.${k.id}`, v)} label={`${src.label}: ${k.label}`} />
            </li>
          ))}
          {src.app === 'calendar' && (
            <li className="set-row set-row-sub set-row-stack">
              <span className="set-row-text">
                <strong>Remind me</strong>
                <span className="muted">Events with a start time; the server reminds you, also with MvL OS closed</span>
              </span>
              <div className="seg set-seg" role="radiogroup" aria-label="Remind me">
                {CALENDAR_LEADS.map((m) => (
                  <button key={m} role="radio" aria-checked={prefs.calendarLead === m} className={prefs.calendarLead === m ? 'is-active' : ''} onClick={() => setNotifyPrefs({ calendarLead: m })}>
                    {m ? `${m} min before` : 'When it starts'}
                  </button>
                ))}
              </div>
            </li>
          )}
          {src.app === 'activity' && (
            <li className="set-row set-row-sub set-row-stack">
              <span className="set-row-text">
                <strong>How recent</strong>
                <span className="muted">Older activity stays quiet when MvL OS opens</span>
              </span>
              <div className="seg set-seg" role="radiogroup" aria-label="Notify about activity from the last">
                {ACTIVITY_WINDOWS.map(([id, label]) => (
                  <button key={id} role="radio" aria-checked={prefs.activityWindow === id} className={prefs.activityWindow === id ? 'is-active' : ''} onClick={() => setNotifyPrefs({ activityWindow: id })}>
                    {label}
                  </button>
                ))}
              </div>
            </li>
          )}
        </>
      )}
    </>
  )
}
