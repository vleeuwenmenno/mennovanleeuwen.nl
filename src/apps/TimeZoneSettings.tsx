import './TimeZoneSettings.css'
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { countTasksZone } from '../data/agentTasks'
import { cleanZone, knownZone, offsetText, sameZone, zoneOffset, zonePlace } from '../data/timeZone'
import { accountZone, closeZoneQuestion, deviceZone, keepZone, switchAccountZone } from '../os/accountZone'
import { choose } from '../os/Dialogs'

// Settings → Language & region → Region: the account's time zone (src/data/timeZone.ts), and whether
// a device somewhere else asks about it. Two rows of the Region list, for a signed-in account.

/** For a browser that can't list its zones: one for every offset people live at. */
const SOME = ['Pacific/Honolulu', 'America/Anchorage', 'America/Los_Angeles', 'America/Denver', 'America/Phoenix', 'America/Chicago', 'America/Mexico_City', 'America/New_York', 'America/Toronto', 'America/Bogota', 'America/Halifax', 'America/St_Johns', 'America/Sao_Paulo', 'America/Argentina/Buenos_Aires', 'Atlantic/Azores', 'Atlantic/Reykjavik', 'Europe/London', 'Europe/Lisbon', 'Europe/Amsterdam', 'Europe/Paris', 'Europe/Berlin', 'Europe/Madrid', 'Europe/Rome', 'Europe/Athens', 'Europe/Istanbul', 'Europe/Moscow', 'Africa/Lagos', 'Africa/Cairo', 'Africa/Johannesburg', 'Africa/Nairobi', 'Asia/Tehran', 'Asia/Dubai', 'Asia/Kabul', 'Asia/Karachi', 'Asia/Kolkata', 'Asia/Kathmandu', 'Asia/Dhaka', 'Asia/Yangon', 'Asia/Bangkok', 'Asia/Jakarta', 'Asia/Singapore', 'Asia/Shanghai', 'Asia/Tokyo', 'Asia/Seoul', 'Australia/Perth', 'Australia/Adelaide', 'Australia/Brisbane', 'Australia/Sydney', 'Pacific/Auckland', 'Pacific/Chatham', 'Pacific/Apia']

function allZones(): string[] {
  try {
    const list = Intl.supportedValuesOf('timeZone')
    if (list.length) return list
  } catch {
    /* an older browser */
  }
  return SOME.filter((z) => cleanZone(z))
}

const plain = (s: string) => s.toLowerCase().replace(/[_/]/g, ' ').replace(/−/g, '-')

type Option = { zone: string; place: string; note: string; find: string }

function options(current: string | null): Option[] {
  const now = Date.now()
  return [...new Set([...allZones(), 'UTC', ...(current ? [current] : [])])]
    .map((zone) => {
      const place = zonePlace(zone)
      const offset = offsetText(zoneOffset(zone, now))
      // "Japan Standard Time": finds a zone by its country too.
      const name = new Intl.DateTimeFormat('en-GB', { timeZone: zone, timeZoneName: 'long' }).formatToParts(now).find((p) => p.type === 'timeZoneName')?.value ?? ''
      const area = zone.includes('/') ? zone.split('/')[0] : ''
      return { zone, place, note: [area, offset].filter(Boolean).join(' · '), find: plain(`${zone} ${place} ${offset} ${name}`) }
    })
    .sort((a, b) => a.place.localeCompare(b.place))
}

function ZonePicker({ current, onPick, onClose }: { current: string | null; onPick: (zone: string) => void; onClose: () => void }) {
  const all = useMemo(() => options(current), [current])
  const [query, setQuery] = useState('')
  const [at, setAt] = useState(0)
  const list = useRef<HTMLUListElement>(null)
  const shown = useMemo(() => {
    const words = plain(query).split(/\s+/).filter(Boolean)
    return all.filter((o) => words.every((w) => o.find.includes(w)))
  }, [all, query])
  const move = (i: number) => {
    setAt(i)
    list.current?.children[i]?.scrollIntoView({ block: 'nearest' })
  }
  // It opens on the zone it is on.
  useEffect(() => move(Math.max(0, all.findIndex((o) => o.zone === current))), []) // eslint-disable-line react-hooks/exhaustive-deps
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (shown.length) move((at + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % shown.length)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (shown[at]) onPick(shown[at].zone)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      onClose()
    }
  }
  return (
    <div className="tz-panel">
      <input
        autoFocus
        value={query}
        onChange={(e) => (setQuery(e.target.value), setAt(0), list.current?.scrollTo(0, 0))}
        onKeyDown={onKey}
        placeholder="City, region or UTC+9"
        aria-label="Find a time zone"
        role="combobox"
        aria-expanded
        aria-controls="tz-options"
        aria-activedescendant={shown[at] ? `tz-option-${at}` : undefined}
        spellCheck={false}
        autoComplete="off"
      />
      {shown.length ? (
        <ul ref={list} id="tz-options" className="tz-options" role="listbox" aria-label="Time zones">
          {shown.map((o, i) => (
            <li key={o.zone} id={`tz-option-${i}`} role="option" aria-selected={o.zone === current} className={`tz-option ${i === at ? 'is-at' : ''}`} title={o.zone} onClick={() => onPick(o.zone)}>
              <span>{o.place}</span>
              <span className="muted">{o.note}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted set-help">No time zone found.</p>
      )}
    </div>
  )
}

export function TimeZoneRows() {
  const { zone, ask } = accountZone.use()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const button = useRef<HTMLButtonElement>(null)
  const device = knownZone(deviceZone())
  const away = device && (!zone || !sameZone(zone, device)) ? device : null

  const pick = async (to: string) => {
    setOpen(false)
    button.current?.focus()
    if (to === zone) return
    // It is being settled here: the notice asking the same goes.
    closeZoneQuestion()
    setBusy(true)
    setError(null)
    try {
      const n = zone ? await countTasksZone(zone, to) : 0
      const them = n === 1 ? 'it' : 'them'
      const answer = n
        ? await choose({
            title: `Also move ${n} scheduled agent task${n === 1 ? '' : 's'}?`,
            body: `On ${zonePlace(zone!)} time now. Moved, ${n === 1 ? 'it keeps its' : 'each keeps its'} time of day, on ${zonePlace(to)} time.`,
            buttons: [
              { id: 'cancel', label: 'Cancel' },
              { id: 'leave', label: `Leave ${them}` },
              { id: 'move', label: `Move ${them}`, primary: true },
            ],
          })
        : 'leave'
      if (answer !== 'move' && answer !== 'leave') return
      // Picked with this device somewhere else: that is an answer too, so it doesn't ask right away.
      if (device && !sameZone(to, device)) keepZone({ device, account: to })
      await switchAccountZone(to, answer === 'move')
    } catch (e) {
      setError(`The time zone is unchanged: ${(e as Error).message}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <li className="tz-item">
        <div className="set-row tz-row">
          <span className="set-row-text">
            <strong>Time zone</strong>
            <span className="muted">For reminders, the morning check-in and new agent tasks</span>
          </span>
          <button ref={button} type="button" className="ui-select set-select tz-pick" disabled={busy} aria-label="Time zone" aria-expanded={open} onClick={() => setOpen(!open)}>
            <span className="ui-select-label">{zone ? `${zonePlace(zone)} · ${offsetText(zoneOffset(zone, Date.now()))}` : 'Not set yet'}</span>
            <svg className="ui-select-chev" viewBox="0 0 10 6" width="10" height="6" aria-hidden="true">
              <path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" />
            </svg>
          </button>
        </div>
        {open && <ZonePicker current={zone} onPick={(z) => void pick(z)} onClose={() => (setOpen(false), button.current?.focus())} />}
        {error && (
          <p className="t-red set-help tz-panel" role="alert">
            {error}
          </p>
        )}
        {away && !open && (
          <div className="set-row tz-row">
            <span className="set-row-text">
              <span className="muted">
                This device is in {zonePlace(away)} ({offsetText(zoneOffset(away, Date.now()))}).
              </span>
            </span>
            <button type="button" className="btn btn-small" disabled={busy} onClick={() => void pick(away)}>
              Use {zonePlace(away)}
            </button>
          </div>
        )}
      </li>
      <li className="set-row tz-row">
        <span className="set-row-text">
          <strong>Ask when a device is in another time zone</strong>
          <span className="muted">A small notice offers to switch, when you use a device somewhere else</span>
        </span>
        <button role="switch" aria-checked={ask} aria-label="Ask when a device is in another time zone" className={`set-toggle ${ask ? 'is-on' : ''}`} onClick={() => accountZone.set((s) => ({ ...s, ask: !ask }))} />
      </li>
    </>
  )
}
