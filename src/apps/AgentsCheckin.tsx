import './AgentsCheckin.css'
import { useEffect, useState, type ReactNode } from 'react'
import { pressCheckinCard } from '../data/checkin'
import type { CheckinMeta, CheckinPoint } from '../data/checkinPrefs'
import { setDraft } from '../data/agentDrafts'
import { createTask } from '../data/agentTasks'
import { DEFAULT_CAPS, DEFAULT_EXPIRY_MS, DEFAULT_OPTIONS, DEFAULT_REPORT, defaultPolicy, type TaskSpec } from '../data/agentTaskPolicy'
import { TaskEditDialog, zonedMoment } from './AgentsTasks'
import { newTaskZone } from '../os/accountZone'
import type { AgentMessage } from '../data/agents'

// The morning check-in as it stands in the assistant (server/agentCheckin.ts): a greeting, a few
// points, and under a point at most one ready action, shown as it will happen. Pressing it carries
// out what was stored with the message, once; "Not now" puts it away.

type Card = NonNullable<CheckinPoint['card']> & { data?: { type: string; title?: string; instruction?: string; date?: string | null; question?: string; thread?: string } }

/** The form a task card opens, filled in: once, on its date (or now), reporting to the assistant. */
function specFor(data: NonNullable<Card['data']>): TaskSpec {
  const timezone = newTaskZone()
  const at = data.date ? zonedMoment(`${data.date}T09:00`, timezone) : null
  return {
    title: data.title ?? '',
    instruction: data.instruction ?? '',
    condition: '',
    doneWhen: '',
    schedule: { kind: 'once', at: at && at > Date.now() ? at : null },
    timezone,
    policy: defaultPolicy(),
    report: { ...DEFAULT_REPORT, thread: 'assistant', threadId: null },
    caps: { ...DEFAULT_CAPS },
    model: null,
    backup: null,
    workdir: null,
    options: { ...DEFAULT_OPTIONS },
    expiresAt: Date.now() + DEFAULT_EXPIRY_MS,
  }
}

const Mark = () => (
  <svg className="agt-ci-mark" viewBox="0 0 24 24" width={26} height={26} fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" aria-hidden focusable="false">
    <path d="M4 17h16M7 17a5 5 0 0 1 10 0M12 6V4M5.6 9.6L4.2 8.2M18.4 9.6l1.4-1.4M7 20.5h10" />
  </svg>
)

export function CheckinMessage({ m, onOpenThread, onOpenRun, actions }: { m: AgentMessage; onOpenThread?: (id: string) => void; onOpenRun: (task: string, run: string) => void; actions: ReactNode }) {
  const stored = m.meta as CheckinMeta
  const [meta, setMeta] = useState(stored)
  useEffect(() => setMeta(stored), [stored])
  return (
    <div className="agt-act-host agt-ci" data-msg={m.id} role="note" aria-label="Morning check-in">
      <div className="agt-ci-message">
        <Mark />
        {meta.greeting && <p className="agt-ci-greeting copyable">{meta.greeting}</p>}
        <ul className="agt-ci-points">
          {meta.points.map((p, i) => (
            <li key={i}>
              {p.source?.kind === 'chat' && onOpenThread ? (
                <button type="button" className="agt-ci-title is-link" onClick={() => onOpenThread(p.source!.id)} title={`From the chat “${p.source.title}”`}>
                  {p.title}
                </button>
              ) : p.source?.kind === 'task' ? (
                <button type="button" className="agt-ci-title is-link" onClick={() => onOpenRun(p.source!.id, '')} title={`The task “${p.source.title}”`}>
                  {p.title}
                </button>
              ) : (
                <strong className="agt-ci-title">{p.title}</strong>
              )}
              <p className="copyable">{p.text}</p>
              {p.source && (p.source.kind === 'event' || p.source.kind === 'todo') && (
                <p className="muted agt-ci-from">
                  From your {p.source.kind === 'event' ? 'calendar' : 'to-dos'}: {p.source.title}
                </p>
              )}
            </li>
          ))}
        </ul>
      </div>
      {meta.points.map((p, i) => p.card && <CheckinCardView key={i} message={m.id} point={i} card={p.card as Card} onMeta={setMeta} onOpenThread={onOpenThread} />)}
      {actions}
    </div>
  )
}

function CheckinCardView({ message, point, card, onMeta, onOpenThread }: { message: number; point: number; card: Card; onMeta: (m: CheckinMeta) => void; onOpenThread?: (id: string) => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [form, setForm] = useState(false)
  const press = async (action: 'do' | 'not_now' | 'undo' | 'filled', task?: string) => {
    setBusy(true)
    setError(null)
    try {
      const { meta } = await pressCheckinCard(message, point, action, task)
      onMeta(meta)
      // The prepared question waits in the new chat's message box: nothing is sent.
      const done = meta.points[point]?.card as Card | undefined
      if (action === 'do' && done?.state === 'done' && done.data?.type === 'chat' && done.data.thread) {
        setDraft(done.data.thread, done.data.question ?? '', [])
        onOpenThread?.(done.data.thread)
      }
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className={`agt-ci-card is-${card.state}`} aria-label={card.title}>
      <h4>{card.title}</h4>
      <dl>
        {card.rows.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd className="copyable">{v}</dd>
          </div>
        ))}
      </dl>
      {card.body && <blockquote className="copyable">{card.body}</blockquote>}
      {card.state === 'open' ? (
        <div className="agt-ci-buttons">
          <button type="button" className="btn btn-small" disabled={busy} onClick={() => void press('not_now')}>
            Not now
          </button>
          <button type="button" className="btn btn-small btn-primary" disabled={busy} onClick={() => (card.data?.type === 'task' ? setForm(true) : void press('do'))}>
            {card.verb}
          </button>
        </div>
      ) : (
        <div className="agt-ci-buttons is-after">
          <span className={card.state === 'failed' ? 't-red' : 'muted'} role="status">
            {card.state === 'declined' ? 'Not now.' : card.result?.text}
          </span>
          {card.state === 'done' && card.result?.thread && onOpenThread && (
            <button type="button" className="btn btn-small" onClick={() => onOpenThread(card.result!.thread!)}>
              Open the chat
            </button>
          )}
          {card.state === 'done' && card.result?.undo && (
            <button type="button" className="btn btn-small" disabled={busy} onClick={() => void press('undo')}>
              Undo
            </button>
          )}
        </div>
      )}
      {error && <p className="t-red">{error}</p>}
      {form && card.data && (
        <TaskEditDialog
          spec={specFor(card.data)}
          title="Set up the task"
          saveLabel="Make the task"
          onCancel={() => setForm(false)}
          onDone={(spec) => {
            setForm(false)
            setBusy(true)
            createTask(spec, null).then((t) => press('filled', t.id), (e: Error) => (setError(e.message), setBusy(false)))
          }}
        />
      )}
    </section>
  )
}

/** The line in the assistant above what arrived since you last looked. */
export const NewLine = () => (
  <div className="agt-new-line" role="separator" aria-label="New since you last looked">
    <span>New</span>
  </div>
)
