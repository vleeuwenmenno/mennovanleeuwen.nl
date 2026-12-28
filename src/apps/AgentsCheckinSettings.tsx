import './AgentsCheckin.css'
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { checkinNow, deleteLooseEnd, editLooseEnd, forgetLooseEnds, getCheckin, setCheckinPrefs, useCheckinPrefs } from '../data/checkin'
import type { CheckinReport, CheckinStatus, LooseEnd } from '../data/checkinPrefs'
import { useTasksChanged } from '../data/agentTasks'
import { zonePlace } from '../data/timeZone'
import { useAccount, hasCalendar } from '../os/account'
import { ask } from '../os/Dialogs'
import { Select } from '../os/Select'

// Settings → Agents → Assistant → Morning check-in (server/agentCheckin.ts): the switch and what it
// may read, "Do it now" with what it considered, and the loose ends the night runs keep.

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
/** Monday first, as the days are picked. */
const ORDER = [1, 2, 3, 4, 5, 6, 0]
const STATE: Record<LooseEnd['state'], string> = { open: 'Open', done: 'Done', dismissed: 'Dismissed', snoozed: 'Snoozed' }
const SOURCE: Record<LooseEnd['source']['kind'], string> = { chat: 'Chat', event: 'Calendar', todo: 'To-do', task: 'Task' }
const dayName = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })

export function CheckinSettings({ assistant, assistantOn, modelSelect, toggle, onOpenThread }: {
  /** The assistant's name */
  assistant: string
  assistantOn: boolean
  modelSelect: (value: string | null, fallback: string | undefined, onChange: (v: string | null) => void, label: string) => ReactNode
  toggle: (on: boolean, onChange: (on: boolean) => void, label: string) => ReactNode
  onOpenThread?: (id: string) => void
}) {
  const prefs = useCheckinPrefs()
  const account = useAccount()
  const [status, setStatus] = useState<CheckinStatus | null>(null)
  const [ends, setEnds] = useState<LooseEnd[]>([])
  const [running, setRunning] = useState(false)
  const [result, setResult] = useState<CheckinReport | null>(null)
  const [error, setError] = useState<string | null>(null)
  const load = useCallback(() => {
    getCheckin().then((r) => (setStatus(r.status), setEnds(r.ends)), (e: Error) => setError(e.message))
  }, [])
  useEffect(load, [load, prefs.on, assistantOn, prefs.pace])
  useTasksChanged(load)
  const on = prefs.on && assistantOn
  const act = (p: Promise<unknown>) => void p.then(load, (e: Error) => setError(e.message))
  const run = () => {
    setRunning(true)
    setError(null)
    setResult(null)
    checkinNow()
      .then((r) => (setResult(r), load()), (e: Error) => setError(e.message))
      .finally(() => setRunning(false))
  }
  const off = on ? '' : 'is-off'
  const source = (label: string, hint: string, key: 'chats' | 'calendar' | 'tasks') => (
    <li className={`set-row ${off}`}>
      <span className="set-row-text">
        <strong>{label}</strong>
        <span className="muted">{hint}</span>
      </span>
      {toggle(prefs[key], (v) => setCheckinPrefs({ [key]: v }), `Morning check-in may read ${label.toLowerCase()}`)}
    </li>
  )
  return (
    <div className="agt-ci-set">
      <h4 className="set-subhead">Morning check-in</h4>
      <ul className="set-list agt-assistant-set">
        <li className={`set-row ${assistantOn ? '' : 'is-off'}`}>
          <span className="set-row-text">
            <strong>Morning check-in</strong>
            <span className="muted">At night it notes what is still open; in the morning {assistant} tells you, only when something is worth it.</span>
          </span>
          {toggle(on, (v) => setCheckinPrefs({ on: v }), 'Morning check-in')}
        </li>
        <li className={`set-row ${off}`}>
          <span className="set-row-text">
            <strong>How often</strong>
            <span className="muted">Most mornings stay quiet. When messages go unanswered it says less; answering brings it back.</span>
          </span>
          <Select className="set-select" disabled={!on} value={prefs.pace} onChange={(pace) => setCheckinPrefs({ pace })} aria-label="How often the check-in may speak" options={[{ value: 'matters', label: 'Only when it matters' }, { value: 'more', label: 'A bit more often' }]} />
        </li>
        <li className={`set-row ${off}`}>
          <span className="set-row-text">
            <strong>Time</strong>
            <span className="muted">{status ? `In ${zonePlace(status.zone)}, your account’s time zone` : 'In your account’s time zone'}</span>
          </span>
          <input type="time" className="agt-ci-time" value={prefs.time} disabled={!on} onChange={(e) => e.target.value && setCheckinPrefs({ time: e.target.value })} aria-label="Time of the morning message" />
        </li>
        <li className={`set-row agt-ci-days-row ${off}`}>
          <span className="set-row-text">
            <strong>Days</strong>
          </span>
          <span className="agt-ci-days" role="group" aria-label="Days it may send a message">
            {ORDER.map((d) => (
              <button key={d} type="button" className={`btn btn-small ${prefs.days.includes(d) ? 'is-on' : ''}`} aria-pressed={prefs.days.includes(d)} disabled={!on} onClick={() => setCheckinPrefs({ days: prefs.days.includes(d) ? prefs.days.filter((x) => x !== d) : [...prefs.days, d] })}>
                {DAYS[d]}
              </button>
            ))}
          </span>
        </li>
        <li className={`set-row ${off}`}>
          <span className="set-row-text">
            <strong>Notification</strong>
            <span className="muted">When a message is sent. Never for a quiet morning</span>
          </span>
          {toggle(prefs.notify, (v) => setCheckinPrefs({ notify: v }), 'Notify for the morning check-in')}
        </li>
      </ul>

      <h4 className="set-subhead">What it may read</h4>
      <ul className="set-list agt-assistant-set">
        {source('Chats', 'What you and the agent wrote since last time. Not tool results, task reports, memories, or threads with bank data', 'chats')}
        {source('Calendar', hasCalendar(account) ? 'Yesterday to a week ahead' : 'No calendar is connected yet', 'calendar')}
        {source('To-dos and tasks', 'Open to-dos, and your background tasks by name', 'tasks')}
      </ul>
      <p className="muted set-help">Mail is never read. What is read goes to the model below, and to your backup model when that one can’t be reached. These runs can only read: no web, plugins or terminal.</p>

      <ul className="set-list agt-assistant-set">
        <li className={`set-row ${off}`}>
          <span className="set-row-text">
            <strong>Night model</strong>
            <span className="muted">Keeps the list of loose ends</span>
          </span>
          <span className="agt-model-row-picks">{modelSelect(prefs.nightModel, undefined, (nightModel) => setCheckinPrefs({ nightModel }), 'Model for the night run')}</span>
        </li>
        <li className={`set-row ${off}`}>
          <span className="set-row-text">
            <strong>Morning model</strong>
            <span className="muted">Decides whether to say anything, and writes it</span>
          </span>
          <span className="agt-model-row-picks">{modelSelect(prefs.morningModel, undefined, (morningModel) => setCheckinPrefs({ morningModel }), 'Model for the morning message')}</span>
        </li>
      </ul>
      <p className="muted set-help">Automatic: the Quick model at night, the assistant’s in the morning. At most about 60,000 tokens a day, and only what changed is read.</p>

      {status?.blocked && on && <p className="muted set-help">{status.blocked}</p>}
      {status?.quieter && on && <p className="muted set-help">The last messages went unanswered, so only deadlines and clashes get through for now.</p>}
      <div className="agt-ci-now">
        <button type="button" className="btn btn-small btn-primary" disabled={!on || running} onClick={run}>
          {running ? 'Looking…' : 'Do it now'}
        </button>
        <span className="muted">Reads what is new and says what it made of it</span>
      </div>
      {error && <p className="t-red copyable">{error}</p>}
      {(result ?? status?.last) && <Result report={(result ?? status!.last)!} fresh={!!result} />}

      <h4 className="set-subhead agt-ci-ends-head">
        Loose ends
        {!!ends.length && (
          <button
            type="button"
            className="btn btn-small"
            onClick={() => void ask({ title: 'Forget all loose ends?', body: 'The list, and what was already said, is forgotten. Your chats and calendar stay.', confirm: 'Forget all', danger: true }).then((yes) => yes && act(forgetLooseEnds()))}
          >
            Forget all
          </button>
        )}
      </h4>
      {ends.length ? (
        <ul className="set-list agt-ci-ends">
          {ends.map((e) => (
            <End key={e.id} end={e} act={act} onOpenThread={onOpenThread} />
          ))}
        </ul>
      ) : (
        <p className="muted set-help">Nothing yet. The night run notes things you meant to do, answers still missing and dates coming up.</p>
      )}
    </div>
  )
}

function Result({ report, fresh }: { report: CheckinReport; fresh: boolean }) {
  return (
    <div className="agt-ci-result" role="status">
      <p>
        {!fresh && <span className="muted">Last time, {new Date(report.at).toLocaleString('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit' })}: </span>}
        <strong>{report.summary}</strong>
      </p>
      {!!report.considered.length && (
        <ul>
          {report.considered.map((c, i) => (
            <li key={i}>
              <span className={c.included ? 't-green' : 'muted'}>{c.included ? 'Said' : 'Left out'}</span> <b>{c.about}</b> <span className="muted">{c.reason}</span>
            </li>
          ))}
        </ul>
      )}
      {!!report.couldNotSee.length && <p className="muted">Not looked at: {report.couldNotSee.join(', ')}.</p>}
    </div>
  )
}

function End({ end, act, onOpenThread }: { end: LooseEnd; act: (p: Promise<unknown>) => void; onOpenThread?: (id: string) => void }) {
  const [draft, setDraft] = useState<{ what: string; why: string; when: string } | null>(null)
  if (draft)
    return (
      <li className="agt-ci-end">
        <form
          onSubmit={(e) => {
            e.preventDefault()
            act(editLooseEnd(end.id, { what: draft.what, why: draft.why, when: draft.when || null }))
            setDraft(null)
          }}
        >
          <label>
            What
            <input value={draft.what} maxLength={160} onChange={(e) => setDraft({ ...draft, what: e.target.value })} required />
          </label>
          <label>
            Why it matters
            <input value={draft.why} maxLength={240} onChange={(e) => setDraft({ ...draft, why: e.target.value })} />
          </label>
          <label>
            Come back to it
            <input type="date" value={draft.when} onChange={(e) => setDraft({ ...draft, when: e.target.value })} />
          </label>
          <span className="agt-ci-end-buttons">
            <button type="submit" className="btn btn-small btn-primary">
              Save
            </button>
            <button type="button" className="btn btn-small" onClick={() => setDraft(null)}>
              Cancel
            </button>
          </span>
        </form>
      </li>
    )
  return (
    <li className={`agt-ci-end is-${end.state}`}>
      <strong className="copyable">{end.what}</strong>
      {end.why && <span className="muted copyable">{end.why}</span>}
      <span className="muted agt-ci-end-meta">
        {STATE[end.state]}
        {end.state === 'snoozed' && end.until ? ` until ${dayName(end.until)}` : ''}
        {end.when && end.state !== 'snoozed' ? ` · ${dayName(end.when)}` : ''} · {SOURCE[end.source.kind]}:{' '}
        {end.source.kind === 'chat' && onOpenThread ? (
          <button type="button" className="agt-ci-link" onClick={() => onOpenThread(end.source.id)}>
            {end.source.title}
          </button>
        ) : (
          end.source.title
        )}
      </span>
      <span className="agt-ci-end-buttons">
        <button type="button" className="btn btn-small" onClick={() => setDraft({ what: end.what, why: end.why, when: end.when ?? '' })}>
          Edit
        </button>
        {end.state === 'open' || end.state === 'snoozed' ? (
          <button type="button" className="btn btn-small" onClick={() => act(editLooseEnd(end.id, { state: 'done' }))}>
            Done
          </button>
        ) : (
          <button type="button" className="btn btn-small" onClick={() => act(editLooseEnd(end.id, { state: 'open' }))}>
            Reopen
          </button>
        )}
        <button type="button" className="btn btn-small" onClick={() => act(deleteLooseEnd(end.id))}>
          Delete
        </button>
      </span>
    </li>
  )
}
