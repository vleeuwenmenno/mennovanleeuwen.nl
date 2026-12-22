import './AgentsAssistant.css'
import { useState } from 'react'
import { ASSISTANT_DELETED, ASSISTANT_FRESH, deleteAssistantHistory, freshQuestion, setAssistantPrefs, startFresh, stillMarked, useAssistantPrefs } from '../data/assistant'
import { ASSISTANT_NAME, ASSISTANT_NAME_MAX, assistantName } from '../data/assistantPrefs'
import { effortFor, EFFORT_NAMES, type Effort } from '../data/agentModelNames'
import type { ModelInfo } from '../data/agents'
import { openContextMenu, openMenuAt } from '../os/ContextMenu'
import { ask, tell } from '../os/Dialogs'
import { Select } from '../os/Select'
import { THREADS_CHANGED } from './AgentsArchived'
import { Icon } from './agentsSidebar/bits'
import { CheckinSettings } from './AgentsCheckinSettings'
import type { SideCtx } from './agentsSidebar/ctx'
import { STATUS_LABEL, statusOf } from './agentsSidebar/model'

// The assistant in the window and on the Agents page: its row above the thread lists (every sidebar
// style, and a chip in the rail), the day lines in its conversation, and Settings → Agents →
// Assistant. The thread itself is an ordinary one (server/agentAssistant.ts).

export function AssistantIcon({ size = 15 }: { size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden className="agt-svg agt-assistant-icon">
      <path d="M12 3a9 9 0 0 1 9 8.5 9 9 0 0 1-9 8.5 10 10 0 0 1-3.5-.6L3 21l1.6-4.6A8 8 0 0 1 3 11.5 9 9 0 0 1 12 3z" />
      <path d="M12 7.5l1.2 2.8L16 11.5l-2.8 1.2L12 15.5l-1.2-2.8L8 11.5l2.8-1.2z" fill="currentColor" stroke="none" />
    </svg>
  )
}

/** Running, stopped or with a new answer, as the other rows have it. */
const entryStatus = (ctx: SideCtx) => (ctx.assistant?.thread ? statusOf(ctx, ctx.assistant.thread) : null)

/** The assistant's row, fixed above the projects and the recent threads. */
export function AssistantEntry({ ctx }: { ctx: SideCtx }) {
  const status = entryStatus(ctx)
  const a = ctx.assistant
  if (!a) return null
  const says = [a.name, status ? STATUS_LABEL[status] : ''].filter(Boolean).join(', ')
  return (
    <div className="agt-assistant">
      <button
        type="button"
        className={`agt-item agt-assistant-entry ${a.active ? 'is-active' : ''}`}
        onClick={a.open}
        onContextMenu={(e) => openContextMenu(e, a.menu())}
        title={`${a.name}: your personal assistant, one conversation that stays`}
        aria-label={says}
        aria-current={a.active ? 'true' : undefined}
      >
        <AssistantIcon size={16} />
        <span className="agt-item-title">{a.name}</span>
        {status && <span className={`agt-assistant-state is-${status}`} title={STATUS_LABEL[status]} aria-hidden />}
      </button>
      <button type="button" className="agt-icon agt-mini agt-assistant-more" onClick={(e) => openMenuAt(e.currentTarget, a.menu())} title="More" aria-label={`${a.name}: more`}>
        <Icon name="more" size={13} />
      </button>
    </div>
  )
}

/** The same in the folded sidebar. */
export function AssistantRailChip({ ctx }: { ctx: SideCtx }) {
  const status = entryStatus(ctx)
  const a = ctx.assistant
  if (!a) return null
  const says = [a.name, status ? STATUS_LABEL[status] : ''].filter(Boolean).join(' · ')
  return (
    <button type="button" className={`agt-rail-chip agt-assistant-chip ${a.active ? 'is-active' : ''}`} onClick={a.open} onContextMenu={(e) => openContextMenu(e, a.menu())} title={says} aria-label={says} aria-current={a.active ? 'true' : undefined}>
      <AssistantIcon size={16} />
      {status && <span className={`agt-rail-dot is-${status}`} aria-hidden />}
    </button>
  )
}

// --- days ----------------------------------------------------------------------------------------

export const dayKey = (ms: number) => new Date(ms).toDateString()

/** "Today", "Yesterday", "Monday 14 December", and the year when it is another one. */
export function dayLabel(ms: number, now = Date.now()): string {
  const d = new Date(ms)
  const y = new Date(now)
  if (d.toDateString() === y.toDateString()) return 'Today'
  y.setDate(y.getDate() - 1)
  if (d.toDateString() === y.toDateString()) return 'Yesterday'
  return d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', ...(d.getFullYear() === new Date(now).getFullYear() ? {} : { year: 'numeric' }) }).replace(',', '')
}

export function DaySeparator({ at }: { at: number }) {
  const label = dayLabel(at)
  return (
    <div className="agt-daysep" role="separator" aria-label={label}>
      <span>{label}</span>
    </div>
  )
}

// --- start fresh and delete history --------------------------------------------------------------

export async function askStartFresh(name: string, marked = false): Promise<void> {
  if (!(await ask({ title: 'Start fresh?', body: freshQuestion(name, marked), confirm: 'Start fresh' }))) return
  let done: Awaited<ReturnType<typeof startFresh>>
  try {
    done = await startFresh()
  } catch (e) {
    return void tell({ title: 'Not started fresh', body: (e as Error).message })
  }
  window.dispatchEvent(new Event(ASSISTANT_FRESH))
  if (done.moved) window.dispatchEvent(new Event(THREADS_CHANGED))
  if (done.kept) void tell({ title: 'Started fresh, with bank data', body: stillMarked(name, done.kept) })
}

// --- settings ------------------------------------------------------------------------------------

/** Asked, then everything the assistant was told and answered is deleted. */
export async function confirmDeleteHistory(name: string): Promise<boolean> {
  if (!(await ask({ title: `Delete ${name}’s history?`, body: 'Every message in this conversation is deleted for good, with its shared links. What it remembered stays in Memory. The next time you open it, it starts as new.', confirm: 'Delete history', danger: true }))) return false
  try {
    await deleteAssistantHistory()
  } catch (e) {
    await tell({ title: 'Not deleted', body: (e as Error).message })
    return false
  }
  window.dispatchEvent(new Event(ASSISTANT_DELETED))
  window.dispatchEvent(new Event(THREADS_CHANGED))
  return true
}

export function AssistantSettings({ models, auto, modelSelect, toggle, onOpenThread }: {
  models: ModelInfo[]
  auto: string | undefined
  modelSelect: (value: string | null, fallback: string | undefined, onChange: (v: string | null) => void, label: string) => React.ReactNode
  toggle: (on: boolean, onChange: (on: boolean) => void, label: string) => React.ReactNode
  /** Opens the chat a loose end came from */
  onOpenThread?: (id: string) => void
}) {
  const prefs = useAssistantPrefs()
  const [name, setName] = useState<string | null>(null)
  const efforts = (models.find((m) => m.name === prefs.model) ?? models.find((m) => m.name === auto))?.efforts
  const usual = effortFor(efforts, null, 'quick')
  const saveName = () => {
    if (name !== null) setAssistantPrefs({ name: name.replace(/\s+/g, ' ').trim() })
    setName(null)
  }
  return (
    <>
      <ul className="set-list agt-assistant-set">
        <li className="set-row">
          <span className="set-row-text">
            <strong>Show the assistant</strong>
            <span className="muted">One conversation that stays, above your threads, in Spotlight and as a place for task reports. Switched off it is hidden everywhere; nothing is deleted</span>
          </span>
          {toggle(prefs.on, (on) => (setAssistantPrefs({ on }), window.dispatchEvent(new Event(THREADS_CHANGED))), 'Show the assistant')}
        </li>
        <li className={`set-row ${prefs.on ? '' : 'is-off'}`}>
          <span className="set-row-text">
            <strong>Name</strong>
            <span className="muted">What it is called in the lists, in notifications and to itself</span>
          </span>
          <input className="agt-assistant-name" value={name ?? prefs.name} placeholder={ASSISTANT_NAME} maxLength={ASSISTANT_NAME_MAX} disabled={!prefs.on} onChange={(e) => setName(e.target.value)} onBlur={saveName} onKeyDown={(e) => e.key === 'Enter' && saveName()} aria-label="The assistant's name" />
        </li>
        <li className={`set-row ${prefs.on ? '' : 'is-off'}`}>
          <span className="set-row-text">
            <strong>Model</strong>
            <span className="muted">What it starts with, and goes back to on Start fresh when you pick one here. Automatic is what a new Quick thread gets. Change it any time in its message box</span>
          </span>
          <span className="agt-model-row-picks">
            {modelSelect(prefs.model, auto, (model) => setAssistantPrefs({ model }), 'Model for the assistant')}
            {!!efforts?.length && usual && (
              <Select<Effort | ''>
                className="set-select"
                value={prefs.effort ? effortFor(efforts, prefs.effort, 'quick') ?? '' : ''}
                onChange={(v) => setAssistantPrefs({ effort: v || null })}
                aria-label="Thinking effort for the assistant"
                options={[{ value: '', label: `Automatic (${EFFORT_NAMES[usual]})` }, ...efforts.map((e) => ({ value: e, label: EFFORT_NAMES[e] }))]}
              />
            )}
          </span>
        </li>
        <li className={`set-row ${prefs.on ? '' : 'is-off'}`}>
          <span className="set-row-text">
            <strong>When Agents opens</strong>
            <span className="muted">The window and the Agents page, when nothing else was asked for</span>
          </span>
          <Select className="set-select" disabled={!prefs.on} value={prefs.open} onChange={(open) => setAssistantPrefs({ open })} aria-label="When Agents opens" options={[{ value: 'last', label: 'Where I left off' }, { value: 'assistant', label: `Open ${assistantName(prefs)}` }]} />
        </li>
        <li className="set-row">
          <span className="set-row-text">
            <strong>History</strong>
            <span className="muted">Start fresh, in its menu, clears what it has in mind and keeps the messages. This deletes them for good</span>
          </span>
          <button type="button" className="btn btn-small" onClick={() => void confirmDeleteHistory(assistantName(prefs))}>
            Delete history…
          </button>
        </li>
      </ul>
      <CheckinSettings assistant={assistantName(prefs)} assistantOn={prefs.on} modelSelect={modelSelect} toggle={toggle} onOpenThread={onOpenThread} />
    </>
  )
}
