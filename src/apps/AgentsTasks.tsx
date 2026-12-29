import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import './AgentsTasks.css'
import { Icon } from './agentsSidebar/bits'
import { HoldPictures } from '../data/markdown/MarkdownPreview'
import { MarkdownPreview } from './Zed'
import { Select } from '../os/Select'
import { newTaskZone } from '../os/accountZone'
import { ask, tell } from '../os/Dialogs'
import { hasCalendar, useAccount } from '../os/account'
import { agentModels, clearedText, compactionText, followThread, getThread, listThreads, liveAfter, toolLabel, useAgentModelsVersion, type AgentMessage, type LiveReply, type ModelInfo, type Thread, type ToolCall, type TurnEvent } from '../data/agents'
import { WHOLE_LEAN } from '../data/agentWindows'
import { useWholeCall, useWholeText, wholeCall, wholeThoughts, WholeText, type WholeCall } from './AgentsThreadLoading'
import { StepNames, ToolCallView } from './AgentsToolCall'
import { useAssistantPrefs } from '../data/assistant'
import { useBackupPrefs } from '../data/backup'
import { fallbackLine, NEVER_BACKUP } from '../data/backupPrefs'
import { assistantName } from '../data/assistantPrefs'
import { ModelSelect } from './AgentsModelPicker'
import { WaitingLine } from './AgentsWaiting'
import { waitingFor } from '../data/agentSteps'
import { modelName } from '../data/agentModelNames'
import { useHiddenNames } from '../data/agentHidden'
import { shownModels } from '../data/agentModelSet'
import { approveRun, cancelRun, clearPastTasks, continueRun, createTask, deleteTask, getRun, getTask, listRuns, listTasks, runTask, taskOptions, updateTask, useTasksChanged, type TaskOptionsInfo, type TasksChange } from '../data/agentTasks'
import {
  askArgLines,
  callVerdictKind,
  CALL_VERDICTS,
  DEFAULT_CAPS,
  DEFAULT_EXPIRY_MS,
  DEFAULT_OPTIONS,
  DEFAULT_REPORT,
  defaultPolicy,
  policySummary,
  RETENTION,
  RUN_STATUS_LABEL,
  samePolicy,
  taskEndNote,
  taskIsPast,
  taskState,
  TASK_GROUPS,
  TASK_TOOLS,
  toolVerdict,
  type CallVerdictKind,
  type RunStatus,
  type Task,
  type TaskGroup,
  type TaskPolicy,
  type TaskRunInfo,
  type TaskSpec,
  type TaskState,
  type ThreadTools,
  type Verdict,
} from '../data/agentTaskPolicy'
import { describeSchedule, fromWall, rawCron, upcoming, wallAt, type Schedule } from '../data/agentTaskSchedule'
import { cleanZone } from '../data/timeZone'
import { blankMailTrigger, describeMailTrigger, MAIL_TASK_TOKENS, MAX_PER_HOUR, MAX_WINDOW_MS, NEVER_ROLES, type MailTrigger, type RunMail } from '../data/agentTaskMail'
import { bootstrap, openMail, type Mailbox } from '../data/mail'

// The Agents app's Tasks tab: background tasks (server/agentTasks.ts) that run an agent once or on a
// schedule and report back. The list (needing you, running, scheduled, one-off, paused, done), a
// task (what it does, its policy in plain words, its state note, its runs), a run (what happened:
// every tool call with how it was decided, the report, live while it runs, with its questions to
// answer), and the editor, which the approval card of the agent's create_task uses too.

export type TasksFocus = { task?: string; run?: string }

const when = (ms: number | null | undefined, zone: string) => (ms ? new Date(ms).toLocaleString('en-GB', { timeZone: zone, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—')
const took = (ms: number) => (ms < 1000 ? `${ms} ms` : ms < 60_000 ? `${Math.round(ms / 1000)} s` : `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`)
const tokens = (n: number) => (n >= 10_000 ? `${Math.round(n / 1000)}k` : String(n))
const STATUS_TONE: Record<RunStatus, string> = { queued: 'is-busy', running: 'is-busy', waiting: 'is-ask', succeeded: 'is-ok', failed: 'is-bad', cancelled: 'is-off', denied: 'is-ask', interrupted: 'is-off' }

/**
 * A task's state in one badge, for the list: what it is doing now (Waiting for you, Running), what
 * it will do (Scheduled, Watching mail, Paused; the next run is on the schedule line, ScheduleLine), or how it ended (Finished: the
 * agent reported it done; Cancelled; Ran once; Failed; Expired; Ended: an older task that does not
 * say). Read from the task's status, end reason and latest run (src/data/agentTaskPolicy.ts); the
 * line under it (taskEndNote) says why it stopped.
 */
const STATE_BADGE: Record<TaskState, { label: string; tone: string }> = {
  waiting: { label: 'Waiting for you', tone: 'is-ask' },
  queued: { label: 'Queued', tone: 'is-busy' },
  running: { label: 'Running', tone: 'is-busy' },
  paused: { label: 'Paused', tone: 'is-off' },
  scheduled: { label: 'Scheduled', tone: 'is-plan' },
  watching: { label: 'Watching mail', tone: 'is-plan' },
  expired: { label: 'Expired', tone: 'is-off' },
  failed: { label: 'Failed', tone: 'is-bad' },
  cancelled: { label: 'Cancelled', tone: 'is-off' },
  finished: { label: 'Finished', tone: 'is-ok' },
  ran_once: { label: 'Ran once', tone: 'is-ok' },
  ended: { label: 'Ended', tone: 'is-off' },
}
const day = (ms: number, zone: string) => new Date(ms).toLocaleDateString('en-GB', { timeZone: zone, day: 'numeric', month: 'short' })
function taskBadge(t: Task): { label: string; tone: string } {
  const state = taskState(t)
  const badge = STATE_BADGE[state]
  if ((state === 'finished' || state === 'cancelled' || state === 'expired') && t.endedAt) return { ...badge, label: `${badge.label} · ${day(t.endedAt, t.timezone)}` }
  return badge
}

/** A run's outcome in words: about that run only, never the task's own state ("OK, nothing to report"). */
const runOutcome = (run: TaskRunInfo) => (run.status === 'succeeded' ? (run.reported ? 'OK, reported' : 'OK, nothing to report') : run.held ? 'Waiting for its model' : RUN_STATUS_LABEL[run.status]) + (run.dry ? ' · dry run' : '')

/** A task that is over (completed or expired): its schedule is no longer current, and nothing runs. */
const taskIsOver = (t: Pick<Task, 'status'>) => t.status === 'completed' || t.status === 'expired'

/**
 * The schedule in words, with a cron line's raw form after it, muted. For a task that is over it
 * reads as the past ("Was every day at 03:00 · no upcoming runs"), without the cron line.
 */
function ScheduleText({ task: t }: { task: Pick<Task, 'schedule' | 'timezone' | 'status'> }) {
  const words = describeSchedule(t.schedule, t.timezone)
  if (taskIsOver(t)) return <>Was {words.replace(/^./, (c) => c.toLowerCase())} · no upcoming runs</>
  const raw = rawCron(t.schedule)
  return (
    <>
      {words}
      {raw && <span className="muted agt-tk-cron"> · cron <code>{raw}</code></span>}
    </>
  )
}

/**
 * A list row's schedule line: whether it runs again, then the schedule. "Next: Sat 20 Dec, 03:00 ·
 * Every day at 03:00", "Paused: no runs until resumed · Every day at 03:00", or for a task that is
 * over "Was every day at 03:00 · no upcoming runs". A mail task's badge already says Watching mail.
 */
function ScheduleLine({ task: t }: { task: Task }) {
  return (
    <>
      {t.status === 'paused' && <>Paused: no runs until resumed · </>}
      {t.status === 'active' && t.schedule.kind !== 'mail' && t.nextRunAt && (
        <>
          <span className="agt-tk-next">Next: {when(t.nextRunAt, t.timezone)}</span> ·{' '}
        </>
      )}
      <ScheduleText task={t} />
    </>
  )
}

/**
 * Asks before a task that is over runs again (Restart): what will happen, in words. A repeating
 * task goes on with its schedule from now (an expired one for six more months); a one-off runs once
 * more, right away.
 */
async function confirmRestart(t: Task): Promise<boolean> {
  const once = t.schedule.kind === 'once'
  const body = once
    ? 'It runs once more, right away, with the same instructions and permissions.'
    : `It runs on its schedule again from now (${describeSchedule(t.schedule, t.timezone).replace(/^./, (c) => c.toLowerCase())})${t.status === 'expired' || (t.expiresAt !== null && t.expiresAt <= Date.now()) ? ', for six more months' : ''}. Earlier runs stay in the history.`
  return ask({ title: `Restart “${t.title}”?`, body, confirm: 'Restart' })
}

/** Which tasks the list shows: the ones with runs still to come (scheduled, running, waiting, paused), the ones that are over, or all. */
type TaskFilter = 'scheduled' | 'past' | 'all'
const FILTERS: [TaskFilter, string][] = [
  ['scheduled', 'Scheduled'],
  ['past', 'Past'],
  ['all', 'All'],
]

/** Asks, then deletes a task: one that is going is stopped first (server/agentTasks.ts deleteTask). */
async function confirmDelete(t: Task): Promise<boolean> {
  const going = t.active > 0
  return ask({
    title: `Delete “${t.title}”?`,
    body: going ? 'It is running now: that run is stopped first. The task and all its runs are gone for good.' : t.status === 'active' ? 'The task and all its runs are gone for good. Pause it instead to keep its history.' : 'The task and all its runs are gone for good.',
    confirm: going ? 'Stop and delete' : 'Delete',
    danger: true,
  })
}

function RunChip({ run }: { run: TaskRunInfo }) {
  return (
    <span className={`agt-tk-chip ${STATUS_TONE[run.status]}`} title={run.held?.why ?? run.reportReason ?? undefined}>
      {runOutcome(run)}
    </span>
  )
}

/** The Tasks tab: the list, a task, a run, or the editor, one at a time (a stack, like on a phone). */
export function TasksView({ focus, fromThread, onBack, onOpenThread }: { focus: TasksFocus | null; /** The thread open when the tab was: New task starts from its tools, model and folder, and continues it */ fromThread?: string | null; onBack: () => void; onOpenThread: (id: string) => void }) {
  const [tasks, setTasks] = useState<Task[] | null>(null)
  const [enabled, setEnabled] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [task, setTask] = useState<string | null>(focus?.task ?? null)
  const [run, setRun] = useState<string | null>(focus?.run ?? null)
  const [editing, setEditing] = useState<Task | 'new' | null>(null)
  const [version, setVersion] = useState(0)
  const [filter, setFilter] = useState<TaskFilter>('scheduled')
  useEffect(() => {
    if (!focus) return
    setTask(focus.task ?? null)
    setRun(focus.run ?? null)
    setEditing(null)
  }, [focus])
  const load = useCallback(() => {
    listTasks().then(
      (r) => (setTasks(r.tasks), setEnabled(r.enabled), setError(null)),
      (e: Error) => setError(e.message),
    )
  }, [])
  useEffect(load, [load])
  useTasksChanged(useCallback((_c: TasksChange) => (load(), setVersion((v) => v + 1)), [load]))
  const options = useTaskOptions(fromThread)

  if (editing)
    return (
      <TaskEditorPane
        initial={editing === 'new' ? null : editing}
        options={options}
        from={editing === 'new' ? (options?.thread?.thread ?? null) : null}
        onCancel={() => setEditing(null)}
        onSaved={(t) => (setEditing(null), setTask(t.id), load())}
      />
    )
  if (run) return <RunView id={run} version={version} onBack={() => setRun(null)} onOpenThread={onOpenThread} onTask={(id) => (setRun(null), setTask(id))} />
  if (task) return <TaskView id={task} version={version} onBack={() => setTask(null)} onRun={setRun} onEdit={(t) => setEditing(t)} onDeleted={() => (setTask(null), load())} onOpenThread={onOpenThread} />

  const list = tasks ?? []
  const past = list.filter(taskIsPast)
  const current = list.filter((t) => !taskIsPast(t))
  const waiting = current.filter((t) => t.lastRun?.status === 'waiting')
  const busy = current.filter((t) => t.active > 0 && t.lastRun?.status !== 'waiting')
  const rest = current.filter((t) => !waiting.includes(t) && !busy.includes(t))
  // Scheduled first (what needs you, what runs, what will run), then Past.
  const activeGroups: { title: string; items: Task[] }[] = [
    { title: 'Needs you', items: waiting },
    { title: 'Running', items: busy },
    { title: 'On new mail', items: rest.filter((t) => t.status === 'active' && t.schedule.kind === 'mail') },
    { title: 'Scheduled', items: rest.filter((t) => t.status === 'active' && t.schedule.kind !== 'once' && t.schedule.kind !== 'mail') },
    { title: 'One-off', items: rest.filter((t) => t.status === 'active' && t.schedule.kind === 'once') },
    { title: 'Paused', items: rest.filter((t) => t.status === 'paused') },
    // Not past yet, but over: a completed task whose run is still being cancelled, say.
    { title: 'Ending', items: rest.filter((t) => t.status === 'completed' || t.status === 'expired') },
  ]
  const groups: { title: string; items: Task[]; past?: boolean }[] = [...(filter === 'past' ? [] : activeGroups), ...(filter === 'scheduled' ? [] : [{ title: 'Past', items: past, past: true }])]
  const remove = async (t: Task) => {
    if (!(await confirmDelete(t))) return
    deleteTask(t.id).then(load, (e: Error) => void tell({ title: 'The task was not deleted', body: e.message }))
  }
  const clearPast = async () => {
    if (!(await ask({ title: `Clear ${past.length === 1 ? 'the past task' : `${past.length} past tasks`}?`, body: 'Completed and expired tasks are deleted with all their runs, for good. Active and paused tasks stay.', confirm: 'Clear', danger: true }))) return
    clearPastTasks().then(load, (e: Error) => void tell({ title: 'Past tasks were not cleared', body: e.message }))
  }
  return (
    <>
      <div className="nb-toolbar agt-toolbar">
        <button className="btn btn-small agt-back" onClick={onBack} aria-label="Back to threads">
          ‹
        </button>
        <span className="agt-title">Tasks</span>
        <span className="nb-spacer" />
        <button className="btn btn-small btn-primary" onClick={() => setEditing('new')}>
          <Icon name="plus" size={13} /> New task
        </button>
      </div>
      <div className="agt-scroll agt-tk">
        {!enabled && <p className="agt-tk-banner">Tasks are switched off on this server (AGENT_TASKS): they are kept, but nothing runs until they are switched on.</p>}
        {tasks && !list.length && (
          <div className="agt-tk-empty">
            <p>Tasks run an agent in the background, once, on a schedule or when new mail arrives, and tell you what it found: “every weekday at 8, check my calendar and mail and give me a summary”, “tell me when a new release of X is out”, “when a receipt arrives, file it”.</p>
            <p className="muted">Make one here, or ask an agent in a thread to make one for you: it always asks you first.</p>
          </div>
        )}
        {list.length > 0 && (
          <div className="agt-tk-filter">
            <div className="seg seg-small" role="radiogroup" aria-label="Show tasks">
              {FILTERS.map(([v, label]) => {
                const n = v === 'scheduled' ? current.length : v === 'past' ? past.length : list.length
                return (
                  <button key={v} type="button" role="radio" aria-checked={filter === v} className={filter === v ? 'is-active' : ''} onClick={() => setFilter(v)}>
                    {label} <span className="muted">{n}</span>
                  </button>
                )
              })}
            </div>
          </div>
        )}
        {tasks && list.length > 0 && filter === 'scheduled' && !current.length && <p className="muted agt-tk-none">Nothing scheduled: no task has an upcoming run, is running or is waiting for you.</p>}
        {tasks && list.length > 0 && filter === 'past' && !past.length && <p className="muted agt-tk-none">No past tasks. Finished one-off tasks and expired ones show here.</p>}
        {groups
          .filter((g) => g.items.length)
          .map((g) => (
            <section key={g.title} className={`agt-tk-group ${g.past ? 'is-past' : ''}`}>
              <h4>
                <span>
                  {g.title} <span className="muted">{g.items.length}</span>
                </span>
                {g.past && (
                  <button type="button" className="btn btn-small agt-tk-clear" onClick={() => void clearPast()}>
                    Clear past tasks
                  </button>
                )}
              </h4>
              <ul className="agt-tk-list">
                {g.items.map((t) => (
                  <TaskRow key={t.id} task={t} onOpen={() => (t.lastRun?.status === 'waiting' ? setRun(t.lastRun.id) : setTask(t.id))} onChanged={load} onDelete={() => void remove(t)} enabled={enabled} />
                ))}
              </ul>
            </section>
          ))}
        {error && <p className="t-red copyable">{error}</p>}
      </div>
    </>
  )
}

/** What the editor can offer; with `thread`, that thread's tools as a task's policy. */
function useTaskOptions(thread?: string | null): TaskOptionsInfo | null {
  const [o, setO] = useState<TaskOptionsInfo | null>(null)
  useEffect(() => void taskOptions(thread).then(setO, () => {}), [thread])
  return o
}

/** The models the account can pick. */
function useModelInfos(): ModelInfo[] {
  const modelsVersion = useAgentModelsVersion()
  const [models, setModels] = useState<ModelInfo[]>([])
  useEffect(() => {
    let alive = true
    agentModels().then(
      (m) => alive && setModels(m),
      () => alive && setModels([]),
    )
    return () => {
      alive = false
    }
  }, [modelsVersion])
  return models
}
/** Run now on another model, this once: a picker that runs as soon as one is picked. */
function RunOnModel({ task, disabled, onRun }: { task: Task; disabled: boolean; onRun: (model: string) => void }) {
  // Those the pickers show (hidden models left out).
  const models = shownModels(useModelInfos(), useHiddenNames()).map((m) => m.name)
  if (!models.length) return null
  return <Select className="agt-tk-runon" value="" disabled={disabled} onChange={(m) => m && onRun(m)} aria-label="Run now on another model" options={[{ value: '', label: 'Run on…' }, ...models.filter((m) => m !== task.model).map((m) => ({ value: m, label: m }))]} />
}

/** Where a task's reports go, in words. */
const reportsTo = (r: TaskSpec['report'], assistant: { on: boolean; name: string }) =>
  [r.thread === 'assistant' ? `${assistantName(assistant)}${assistant.on ? '' : ' (switched off)'}` : r.thread === 'new' ? 'a new thread each run' : r.thread === 'origin' ? 'the thread it was made in: each run continues it' : r.thread === 'fixed' ? 'a thread' : '', r.notify ? 'a notification' : '', r.email === 'always' ? 'email to you' : r.email === 'unseen' ? 'email when the notification is not read in time' : ''].filter(Boolean)

function TaskRow({ task: t, onOpen, onChanged, onDelete, enabled }: { task: Task; onOpen: () => void; onChanged: () => void; onDelete: () => void; enabled: boolean }) {
  const act = (p: Promise<unknown>) => void p.then(onChanged, (e: Error) => void tell({ title: 'That did not work', body: e.message }))
  const badge = taskBadge(t)
  const ended = taskEndNote(t)
  const restart = () => void confirmRestart(t).then((yes) => yes && act(updateTask(t.id, { status: 'active' })))
  return (
    <li className="agt-tk-row">
      <button className="agt-tk-main" onClick={onOpen}>
        <span className="agt-tk-head">
          <strong>{t.title}</strong>
          <span className={`agt-tk-chip agt-tk-state ${badge.tone}`}>{badge.label}</span>
        </span>
        {ended && <span className="agt-tk-ended">{ended}</span>}
        <span className="muted">
          <ScheduleLine task={t} />
          {t.status === 'active' && t.mailPending > 0 ? ` · ${t.mailPending} new ${t.mailPending === 1 ? 'mail' : 'mails'} waiting` : ''}
        </span>
        {t.mailAccountGone && <span className="t-yellow">Mail account unlinked: edit the task to pick another</span>}
        {t.lastRun && (
          <span className="agt-tk-last">
            <span className="muted">Last run:</span> <RunChip run={t.lastRun} /> <span className="muted">{when(t.lastRun.endedAt ?? t.lastRun.startedAt ?? t.lastRun.queuedAt, t.timezone)}</span>
          </span>
        )}
      </button>
      <span className="agt-tk-actions">
        {t.status === 'active' || t.status === 'paused' ? (
          <button className="btn btn-small" disabled={!enabled || t.active > 0} onClick={() => act(runTask(t.id))} title="Run it now">
            Run now
          </button>
        ) : null}
        {t.status === 'active' && (
          <button className="btn btn-small" onClick={() => act(updateTask(t.id, { status: 'paused' }))}>
            Pause
          </button>
        )}
        {t.status === 'paused' && (
          <button className="btn btn-small" onClick={() => act(updateTask(t.id, { status: 'active' }))} title="Go on with the schedule">
            Resume
          </button>
        )}
        {(t.status === 'completed' || t.status === 'expired') && (
          <button className="btn btn-small" onClick={restart} title={t.schedule.kind === 'once' ? 'Run it once more, now' : 'Runs on its schedule again from now'}>
            Restart
          </button>
        )}
        <button className="btn btn-small agt-tk-delete" onClick={onDelete} aria-label={`Delete “${t.title}”`} title={t.active > 0 ? 'Stop and delete' : 'Delete'}>
          <Icon name="trash" size={13} />
        </button>
      </span>
    </li>
  )
}

// --- a task ---------------------------------------------------------------------------------------

const REPORT_WHEN = { always: 'Every run', failure: 'Only when something fails or needs you', condition: 'When the condition is met' } as const

function TaskView({ id, version, onBack, onRun, onEdit, onDeleted, onOpenThread }: { id: string; version: number; onBack: () => void; onRun: (id: string) => void; onEdit: (t: Task) => void; onDeleted: () => void; onOpenThread: (id: string) => void }) {
  const assistant = useAssistantPrefs()
  const [task, setTask] = useState<Task | null>(null)
  const [runs, setRuns] = useState<TaskRunInfo[]>([])
  const [more, setMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  useEffect(() => {
    getTask(id).then(setTask, (e: Error) => setError(e.message))
    listRuns(id).then((r) => (setRuns(r.runs), setMore(r.more)), () => {})
  }, [id, version])
  const act = (p: Promise<unknown>) =>
    void p.then(
      () => (getTask(id).then(setTask, () => {}), listRuns(id).then((r) => (setRuns(r.runs), setMore(r.more)), () => {})),
      (e: Error) => setError(e.message),
    )
  if (!task)
    return (
      <>
        <div className="nb-toolbar agt-toolbar">
          <button className="btn btn-small" onClick={onBack} aria-label="Back to the tasks">
            ‹ Tasks
          </button>
        </div>
        <div className="agt-scroll agt-tk">{error ? <p className="t-red">{error}</p> : <p className="muted">Loading…</p>}</div>
      </>
    )
  const remove = async () => {
    if (!(await confirmDelete(task))) return
    deleteTask(task.id).then(onDeleted, (e: Error) => setError(e.message))
  }
  const to = reportsTo(task.report, assistant)
  return (
    <>
      <div className="nb-toolbar agt-toolbar">
        <button className="btn btn-small" onClick={onBack} aria-label="Back to the tasks">
          ‹ Tasks
        </button>
        <span className="agt-title">{task.title}</span>
        <span className="nb-spacer" />
        <span className="agt-tk-actions">
          {(task.status === 'active' || task.status === 'paused') && (
            <>
              <button className="btn btn-small btn-primary" disabled={task.active > 0} onClick={() => act(runTask(task.id))}>
                Run now
              </button>
              <button className="btn btn-small" disabled={task.active > 0} onClick={() => act(runTask(task.id, true))} title="One run where every change asks you first">
                Dry run
              </button>
              <RunOnModel task={task} disabled={task.active > 0} onRun={(m) => act(runTask(task.id, false, m))} />
            </>
          )}
          {task.status === 'active' ? (
            <button className="btn btn-small" onClick={() => act(updateTask(task.id, { status: 'paused' }))}>
              Pause
            </button>
          ) : task.status === 'paused' ? (
            <button className="btn btn-small" onClick={() => act(updateTask(task.id, { status: 'active' }))} title="Go on with the schedule">
              Resume
            </button>
          ) : (
            <button className="btn btn-small" onClick={() => void confirmRestart(task).then((yes) => yes && act(updateTask(task.id, { status: 'active' })))} title={task.schedule.kind === 'once' ? 'Run it once more, now' : 'Runs on its schedule again from now'}>
              Restart
            </button>
          )}
          <button className="btn btn-small" onClick={() => onEdit(task)}>
            Edit
          </button>
          <button className="btn btn-small" onClick={() => void remove()} aria-label="Delete the task" title="Delete">
            <Icon name="trash" size={13} />
          </button>
        </span>
      </div>
      <div className="agt-scroll agt-tk">
        <dl className="agt-tk-facts">
          <Fact label="Status">
            {task.status === 'active' ? 'Active' : task.status === 'paused' ? 'Paused' : taskBadge(task).label}
            {taskEndNote(task) && <span className="agt-tk-ended">{taskEndNote(task)}</span>}
          </Fact>
          <Fact label={taskIsOver(task) ? 'Schedule (stopped)' : 'Runs'}>
            <ScheduleText task={task} /> {task.schedule.kind !== 'mail' && !taskIsOver(task) && <span className="muted">({task.timezone})</span>}
          </Fact>
          {task.schedule.kind !== 'once' && !task.doneWhen && !taskIsOver(task) && <Fact label="Stops">Only when you stop it{task.expiresAt ? ', or at its end date' : ''}</Fact>}
          {task.status === 'active' && task.schedule.kind !== 'mail' && <Fact label="Next run">{when(task.nextRunAt, task.timezone)}</Fact>}
          {task.status === 'paused' && <Fact label="Next run">None until you resume it</Fact>}
          {taskIsOver(task) && <Fact label="Next run">None</Fact>}
          {task.mailAccountGone && <Fact label="Watch out"><span className="t-yellow">The mail account it watches is unlinked, so it never starts: edit the task to pick another.</span></Fact>}
          {task.status === 'active' && task.schedule.kind === 'mail' && <Fact label="Waiting">{task.mailPending ? `${task.mailPending} new ${task.mailPending === 1 ? 'mail' : 'mails'} for the next run` : 'No new mail yet'}</Fact>}
          <Fact label="Tells you">{task.condition ? `When: ${task.condition}` : REPORT_WHEN[task.report.when]}</Fact>
          {task.doneWhen && <Fact label="Done when">{task.doneWhen}{task.schedule.kind !== 'once' && <span className="muted">{task.options.keepWatching ? ' (then it reports and keeps running)' : ' (then it stops for good)'}</span>}</Fact>}
          <Fact label="Reports to">
            {to.join(', ') || 'only the run history'}
            {(task.report.thread === 'origin' || task.report.thread === 'fixed') && task.report.threadId && (
              <>
                {' '}
                <button className="btn btn-small agt-tk-link" onClick={() => onOpenThread(task.report.threadId!)}>
                  Open the thread
                </button>
              </>
            )}
          </Fact>
          <Fact label="Model">{task.model ?? 'The task model from Settings'}</Fact>
          {task.workdir && <Fact label="Work folder">{task.workdir.label}</Fact>}
          <Fact label="Ends">{task.expiresAt ? when(task.expiresAt, task.timezone) : 'Never'}</Fact>
          {task.failures > 0 && <Fact label="Failures">{task.failures} in a row</Fact>}
        </dl>
        <h4 className="agt-tk-sub">What it does</h4>
        <pre className="agt-tk-instruction">{task.instruction}</pre>
        <h4 className="agt-tk-sub">What it may do</h4>
        <PolicySummary policy={task.policy} />
        <h4 className="agt-tk-sub">State note</h4>
        <p className="muted agt-tk-help">What the agent noted for its next run (it reads it at the start, and writes a new one at the end). Data, not instructions; you can change or clear it.</p>
        <textarea className="agt-tk-note" value={note ?? task.stateNote} onChange={(e) => setNote(e.target.value)} maxLength={2000} rows={4} placeholder="Nothing noted yet" aria-label="State note" />
        {note !== null && note !== task.stateNote && (
          <div className="agt-tk-row-actions">
            <button className="btn btn-small btn-primary" onClick={() => act(updateTask(task.id, { stateNote: note }).then(() => setNote(null)))}>
              Save note
            </button>
            <button className="btn btn-small" onClick={() => setNote(null)}>
              Undo
            </button>
          </div>
        )}
        <h4 className="agt-tk-sub">Runs</h4>
        {!runs.length && <p className="muted">No runs yet.</p>}
        <ul className="agt-tk-runs">
          {runs.map((r) => (
            <li key={r.id}>
              <button className="agt-tk-run" onClick={() => onRun(r.id)}>
                <RunChip run={r} />
                <span>
                  {r.number ? <span className="muted">#{r.number} </span> : null}
                  {when(r.startedAt ?? r.queuedAt, task.timezone)}
                </span>
                <span className="muted">{r.endedAt && r.startedAt ? took(r.endedAt - r.startedAt) : r.status === 'running' ? 'running…' : ''}</span>
                <span className="muted agt-tk-reason">{r.mail ? `${mailCount(r.mail)} · ` : ''}{r.model ? `on ${r.model} · ` : ''}{r.fallback ? `ran on ${r.fallback.toName} · ` : ''}{r.held ? r.held.why : (r.reportReason ?? r.error ?? '')}</span>
              </button>
            </li>
          ))}
        </ul>
        {more && (
          <button className="btn btn-small" onClick={() => listRuns(task.id, runs[runs.length - 1]?.queuedAt).then((r) => (setRuns((x) => [...x, ...r.runs]), setMore(r.more)), () => {})}>
            Older runs
          </button>
        )}
        {error && <p className="t-red copyable">{error}</p>}
      </div>
    </>
  )
}

const mailCount = (m: RunMail | null) => (m ? `${m.mails.length} ${m.mails.length === 1 ? 'mail' : 'mails'}` : 'mail')

/** The mail that started a run: sender and subject, each opening the message in Mail. */
function RunMailList({ mail, zone }: { mail: RunMail; zone: string }) {
  return (
    <section aria-label="The mail that started this run">
      <h4 className="agt-tk-sub">Mail that started it</h4>
      <ul className="agt-tk-mails">
        {mail.mails.map((m) => (
          <li key={`${m.account}.${m.id}`}>
            <button type="button" className="agt-tk-mail" onClick={() => openMail(m.id, { account: m.account })} title="Open in Mail">
              <strong>{m.subject || '(no subject)'}</strong>
              <span className="muted">
                {m.from || '(nobody)'} · {when(m.receivedAt, zone)} · {m.mailbox}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {mail.dropped > 0 && <p className="muted agt-tk-help">{mail.dropped} older {mail.dropped === 1 ? 'mail was' : 'mails were'} dropped while waiting (more than 200, or older than a week).</p>}
    </section>
  )
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  )
}

function PolicySummary({ policy }: { policy: TaskPolicy }) {
  const s = policySummary(policy)
  return (
    <div className="agt-tk-summary">
      {s.lines.map((l, i) => (
        <p key={i}>{l}</p>
      ))}
      {s.warnings.map((w, i) => (
        <p key={`w${i}`} className="agt-tk-warn" role="note">
          {w}
        </p>
      ))}
    </div>
  )
}

// --- a run ----------------------------------------------------------------------------------------

const VERDICT_LABEL: Record<CallVerdictKind, string> = { allowed: 'Allowed by policy', approved: 'Approved by you', denied: 'Denied', expired: 'Denied (no answer)', blocked: 'Blocked by policy' }

function RunView({ id, version, onBack, onOpenThread, onTask }: { id: string; version: number; onBack: () => void; onOpenThread: (id: string) => void; onTask: (id: string) => void }) {
  const [data, setData] = useState<{ run: TaskRunInfo; task: Task } | null>(null)
  const [messages, setMessages] = useState<AgentMessage[] | null>(null)
  const [live, setLive] = useState<LiveReply | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const load = useCallback(() => getRun(id).then(setData, (e: Error) => setError(e.message)), [id])
  useEffect(() => void load(), [load, version])
  const run = data?.run
  const thread = run?.threadId ?? null
  const going = run?.status === 'running'
  // Read again whenever the run moves on (an answer, the end), not only while it is followed.
  const stage = `${run?.status}:${run?.toolCalls}:${run?.endedAt}`
  // The transcript: read once, and followed live while the run goes.
  useEffect(() => {
    if (!thread) return
    const ctl = new AbortController()
    if (going)
      void followThread(
        thread,
        (e: TurnEvent) => {
          setLive((l) => liveAfter(l, e))
          if (e.type === 'snapshot') setMessages(e.messages)
          else if (e.type === 'message') setMessages((m) => [...(m ?? []).filter((x) => x.id !== e.message.id), e.message])
        },
        ctl.signal,
        { page: WHOLE_LEAN },
      )
        .catch(() => setMessages((m) => m ?? []))
        .finally(() => !ctl.signal.aborted && (setLive(null), void load()))
    else getThread(thread, WHOLE_LEAN).then((r) => setMessages(r.messages), () => setMessages((m) => m ?? []))
    return () => ctl.abort()
  }, [thread, going, load, stage])
  if (!data || !run)
    return (
      <>
        <div className="nb-toolbar agt-toolbar">
          <button className="btn btn-small" onClick={onBack}>
            ‹ Back
          </button>
        </div>
        <div className="agt-scroll agt-tk">{error ? <p className="t-red">{error}</p> : <p className="muted">Loading…</p>}</div>
      </>
    )
  const { task } = data
  const active = run.status === 'running' || run.status === 'queued' || run.status === 'waiting'
  const act = (p: Promise<unknown>) => {
    setBusy(true)
    void p.then(load, (e: Error) => setError(e.message)).finally(() => setBusy(false))
  }
  const cont = () => {
    setBusy(true)
    continueRun(run.id).then(
      (r) => onOpenThread(r.thread.id),
      (e: Error) => (setError(e.message), setBusy(false)),
    )
  }
  return (
    // A run with bank data shows pictures from other sites only when asked, like a thread does.
    <HoldPictures.Provider value={!!task.bank}>
      <div className="nb-toolbar agt-toolbar">
        <button className="btn btn-small" onClick={onBack} aria-label="Back">
          ‹ Back
        </button>
        <span className="agt-title">
          {task.title} <span className="muted">· {when(run.startedAt ?? run.queuedAt, task.timezone)}</span>
        </span>
        <span className="nb-spacer" />
        <span className="agt-tk-actions">
          {run.held && (
            <button className="btn btn-small btn-primary" disabled={busy} onClick={() => act(runTask(task.id))} title="Try its model now, without waiting">
              Try now
            </button>
          )}
          {active && (
            <button className="btn btn-small" disabled={busy} onClick={() => act(cancelRun(run.id))}>
              Cancel run
            </button>
          )}
          {!active && thread && (
            <button className="btn btn-small btn-primary" disabled={busy} onClick={cont} title="Open this run as a normal thread to follow up (the run stays as it was)">
              Continue in thread
            </button>
          )}
          <button className="btn btn-small" onClick={() => onTask(task.id)}>
            Task
          </button>
        </span>
      </div>
      <div className="agt-scroll agt-tk">
        <dl className="agt-tk-facts">
          <Fact label="Status">
            <RunChip run={run} />
          </Fact>
          <Fact label="Started">{when(run.startedAt ?? run.queuedAt, task.timezone)}</Fact>
          {run.endedAt && <Fact label="Ended">{when(run.endedAt, task.timezone)}</Fact>}
          {run.endedAt && run.startedAt && <Fact label="Took">{took(run.endedAt - run.startedAt)}</Fact>}
          <Fact label="Tokens">
            {tokens(run.tokensIn)} in · {tokens(run.tokensOut)} out
          </Fact>
          <Fact label="Tool calls">{run.toolCalls}</Fact>
          <Fact label="Started by">{run.trigger === 'schedule' ? 'The schedule' : run.trigger === 'mail' ? `New mail (${mailCount(run.mail)})` : run.trigger === 'catchup' ? 'Catching up after downtime' : run.trigger === 'retry' ? 'A retry after a restart' : run.dry ? 'You (dry run)' : 'You (Run now)'}{run.number ? ` · run #${run.number}` : ''}</Fact>
          <Fact label="Model">{run.model ? `${run.model} (this run only)` : (task.model ?? 'The task model from Settings')}</Fact>
          {run.originThread && (
            <Fact label="Continues">
              <button className="btn btn-small agt-tk-link" onClick={() => onOpenThread(run.originThread!)}>
                {run.originMessage ? 'Open where it landed' : 'Open the thread'}
              </button>
            </Fact>
          )}
          <Fact label="Policy">version {run.policyVersion}{run.policyVersion !== task.policyVersion ? ` (now ${task.policyVersion})` : ''}</Fact>
          {run.fallback && <Fact label="Backup">{fallbackLine(run.fallback)}</Fact>}
          {run.held && <Fact label="Waiting">{run.held.why}. Tried again {when(run.held.retryAt, task.timezone)}.</Fact>}
          {run.reportReason && <Fact label={run.reported ? 'Reported' : 'Quiet'}>{run.reportReason}</Fact>}
          {run.delivered.length > 0 && <Fact label="Sent to">{run.delivered.join(', ')}</Fact>}
          {run.error && <Fact label="Error">{run.error}</Fact>}
        </dl>
        {run.mail && <RunMailList mail={run.mail} zone={task.timezone} />}
        {run.asks.length > 0 && (
          <section className="agt-tk-asks" aria-label="Waiting for you">
            <h4 className="agt-tk-sub">Waiting for you{run.deadline ? <span className="muted"> · until {when(run.deadline, task.timezone)}, then denied</span> : null}</h4>
            {run.asks.map((a) => (
              <div key={a.index} className="agt-tool is-asking agt-tk-ask">
                <p className="agt-ask-title">
                  <span className="agt-tool-icon" aria-hidden>
                    ?
                  </span>
                  <span className="agt-tool-label">{a.summary?.title ?? TASK_TOOLS[a.name]?.label ?? a.name}</span>
                </p>
                {a.summary && (
                  <dl className="agt-answers agt-ask-summary">
                    {a.summary.rows.map(([k, v], i) => (
                      <div key={i}>
                        <dt>{k}</dt>
                        <dd>{v}</dd>
                      </div>
                    ))}
                  </dl>
                )}
                {a.summary?.body !== undefined && <pre className="agt-tool-body agt-ask-mail">{a.summary.body || '(no text)'}</pre>}
                {/* The call itself: where it goes (path, address, recipients) first, long text last. */}
                <dl className="agt-answers agt-ask-summary agt-tk-args">
                  {askArgLines(a.arguments).map(([k, v]) => (
                    <div key={k}>
                      <dt>{k}</dt>
                      <dd>{v.length > 300 || v.includes('\n') ? <pre className="agt-tool-body">{v}</pre> : v}</dd>
                    </div>
                  ))}
                </dl>
                <p className="muted agt-ask-why">{a.reason}</p>
                <div className="agt-ask-actions">
                  <button className="btn btn-small btn-primary" disabled={busy} onClick={() => act(approveRun(run.id, a.index, true))}>
                    Allow
                  </button>
                  <button className="btn btn-small" disabled={busy} onClick={() => act(approveRun(run.id, a.index, false))}>
                    Deny
                  </button>
                </div>
              </div>
            ))}
          </section>
        )}
        {(run.summary || run.verdict) && (
          <>
            <h4 className="agt-tk-sub">Report</h4>
            <article className="zed-preview agt-answer agt-tk-report">
              <MarkdownPreview text={run.summary || run.verdict?.summary || ''} />
            </article>
          </>
        )}
        <h4 className="agt-tk-sub">Transcript</h4>
        <Transcript thread={thread} messages={thread ? messages : []} live={live} model={run.model ?? task.model} />
        {error && <p className="t-red copyable">{error}</p>}
      </div>
    </HoldPictures.Provider>
  )
}

function TranscriptThoughts({ text, whole }: { text: string; whole: (() => Promise<string>) | null }) {
  const all = useWholeText(whole)
  return (
    <details className="agt-tk-thinking" onToggle={(e) => e.currentTarget.open && all.read()}>
      <summary className="muted">Thinking</summary>
      <WholeText of={all}>
        <pre>{all.got ?? text}</pre>
      </WholeText>
    </details>
  )
}

/** One tool call: how it was decided, and when opened, what it was given and what came back. */
function TranscriptCall({ call, r, live, whole }: { call: ToolCall; r?: AgentMessage; live: boolean; whole: (() => Promise<WholeCall>) | null }) {
  const all = useWholeCall(whole)
  const c = all.got?.call ?? call
  const result = all.got?.result ?? r?.content ?? ''
  const kind = callVerdictKind(r?.checked)
  const [opened, setOpened] = useState(false)
  let failed = false
  try {
    failed = !!r && 'error' in (JSON.parse(r.content) as object)
  } catch {
    /* text */
  }
  return (
    <details className={`agt-tool ${failed ? 'is-failed' : ''}`} onToggle={(e) => e.target === e.currentTarget && e.currentTarget.open && (setOpened(true), all.read())}>
      <summary>
        <span className="agt-tool-icon" aria-hidden>
          {!r ? '◌' : failed ? '✕' : '✓'}
        </span>
        <span className="agt-tool-label">{c.name === 'task_report' ? 'Report' : c.name === 'python_run' || c.name === 'terminal' ? toolLabel(c) : (TASK_TOOLS[c.name]?.label.replace(/ \(.*\)$/, '') ?? toolLabel(c))}</span>
        <StepNames meta={r?.meta} />
        {kind && <span className={`agt-tk-verdict is-${kind}`}>{VERDICT_LABEL[kind]}</span>}
        {!r && !live && <span className="muted"> · waiting</span>}
      </summary>
      <WholeText of={all}>
        {opened && <ToolCallView call={c} result={r ? result : undefined} none="No result yet" />}
        {r?.checked && r.checked !== CALL_VERDICTS[kind!] && <p className="muted agt-ask-why">{r.checked}</p>}
      </WholeText>
    </details>
  )
}

/** The run's messages: the instruction, the agent's words, and each tool call with how it was decided and what came back. */
export function Transcript({ thread, messages, live, model, asking, userLabel = 'Instruction' }: { /** Whose messages these are, to read a long text that came short in full */ thread: string | null; /** null: not read yet */ messages: AgentMessage[] | null; /** The reply being written, while it works */ live: LiveReply | null; /** Who writes it, when known */ model?: string | null; /** It asks for something to be allowed */ asking?: boolean; /** What a user message is here: a run's instruction, or (a subagent's) the user writing to it */ userLabel?: string }) {
  if (!messages) return <p className="muted" role="status">Loading…</p>
  const out: ReactNode[] = []
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i]
    if (m.role === 'compact' && m.compact?.seed)
      out.push(
        <details key={m.id} className="agt-tk-msg agt-tk-seed">
          <summary className="muted">{m.compact.helper ? 'The part of the chat it was given' : 'Context from the thread it continues'}</summary>
          <pre>{m.content}</pre>
        </details>,
      )
    else if (m.role === 'compact' || m.role === 'cleared')
      out.push(
        <p key={m.id} className="agt-tk-msg muted">
          {m.role === 'cleared' ? clearedText(m) : compactionText(m.compact)}
        </p>,
      )
    else if (m.role === 'user' || m.role === 'agent')
      out.push(
        <div key={m.id} className="agt-tk-msg is-user">
          <span className="muted">{m.role === 'agent' ? 'From the parent agent' : userLabel}</span>
          <pre>{m.content}</pre>
        </div>,
      )
    else if (m.role === 'assistant') {
      const results: AgentMessage[] = []
      let j = i + 1
      while (j < messages.length && messages[j].role === 'tool') results.push(messages[j++])
      out.push(
        <div key={m.id} className="agt-tk-msg">
          {m.thinking && (
            <TranscriptThoughts text={m.thinking} whole={wholeThoughts(thread, m)} />
          )}
          {m.content.trim() && (
            <article className="zed-preview agt-answer">
              <MarkdownPreview text={m.content} />
            </article>
          )}
          {(m.toolCalls ?? []).map((c, k) => {
            return <TranscriptCall key={k} call={c} r={results[k]} live={!!live} whole={wholeCall(thread, m, k, results[k])} />
          })}
        </div>,
      )
      i = j - 1
    }
  }
  if (live && (live.content || live.thinking))
    out.push(
      <div key="live" className="agt-tk-msg is-live">
        {live.thinking && <pre className="muted agt-tk-live-thinking">{live.thinking.slice(-600)}</pre>}
        {live.content && (
          <article className="zed-preview agt-answer">
            <MarkdownPreview text={live.content} />
          </article>
        )}
      </div>,
    )
  if (live && (live.writing || (!live.content && !live.thinking))) out.push(<WaitingLine key="waiting" wait={waitingFor({ messages, approvals: asking ? [{ kind: 'approval' }] : [], writing: live.writing, model: model ? modelName(model).name : null })} />)
  if (!out.length) return <p className="muted">Nothing yet.</p>
  return <div className="agt-tk-transcript">{out}</div>
}

// --- the editor -----------------------------------------------------------------------------------

/**
 * A task to start from: a new one, with Settings' defaults; made while a thread is open, with that
 * thread's tools (a snapshot), work folder and model, its runs continuing it.
 */
export function blankSpec(options: TaskOptionsInfo | null): TaskSpec {
  const t = options?.thread
  const report = { ...DEFAULT_REPORT, ...(options?.defaults.report ?? {}) }
  return {
    title: '',
    instruction: '',
    condition: '',
    doneWhen: '',
    schedule: { kind: 'daily', time: '08:00' },
    timezone: newTaskZone(),
    policy: t ? structuredClone(t.policy) : defaultPolicy(),
    report: t && report.threadId === t.thread ? report : { ...report, thread: report.thread === 'origin' || report.thread === 'fixed' ? 'none' : report.thread, threadId: null },
    caps: { ...DEFAULT_CAPS },
    model: t?.model ?? null,
    backup: null,
    workdir: t?.workdir ?? null,
    options: { ...DEFAULT_OPTIONS },
    expiresAt: Date.now() + DEFAULT_EXPIRY_MS,
  }
}

function TaskEditorPane({ initial, options, from, onCancel, onSaved }: { initial: Task | null; options: TaskOptionsInfo | null; from: string | null; onCancel: () => void; onSaved: (t: Task) => void }) {
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // A task made in a thread: that thread's tools as they are now, to compare with and take again.
  const made = useTaskOptions(initial?.createdFromThread ?? null)
  const threadTools = initial ? (initial.createdFromThread ? (made?.thread ?? null) : null) : (options?.thread ?? null)
  const save = (spec: TaskSpec) => {
    setBusy(true)
    setError(null)
    ;(initial ? updateTask(initial.id, spec) : createTask(spec, from)).then(onSaved, (e: Error) => (setError(e.message), setBusy(false)))
  }
  return (
    <>
      <div className="nb-toolbar agt-toolbar">
        <button className="btn btn-small" onClick={onCancel}>
          ‹ Cancel
        </button>
        <span className="agt-title">{initial ? `Edit “${initial.title}”` : 'New task'}</span>
      </div>
      <div className="agt-scroll agt-tk">
        {options ? <TaskEditor initial={initial ?? blankSpec(options)} options={options} threadTools={threadTools} busy={busy} error={error} saveLabel={initial ? 'Save' : 'Make the task'} onSave={save} onCancel={onCancel} /> : <p className="muted">Loading…</p>}
      </div>
    </>
  )
}

const KIND_LABEL: Record<Exclude<Schedule['kind'], 'mail'> | 'at', string> = { once: 'Once, right away', at: 'Once, at a time', daily: 'Every day', weekdays: 'Every weekday', weekly: 'On some days of the week', cron: 'Cron line' }
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const VERDICT_TEXT: Record<Verdict, string> = { allow: 'Allow', ask: 'Ask', block: 'Block' }
/** A moment as the date and time field has it, on the clock of the task's own zone (its Time zone field), and back. */
const zonedInput = (ms: number, zone: string) => {
  const w = wallAt(ms, cleanZone(zone) ?? newTaskZone())
  const p = (n: number) => String(n).padStart(2, '0')
  return `${w.y}-${p(w.mo)}-${p(w.d)}T${p(w.h)}:${p(w.mi)}`
}
export function zonedMoment(input: string, zone: string): number {
  const [y, mo, d, h, mi] = input.split(/\D/).map(Number)
  return fromWall({ y, mo, d, h, mi }, cleanZone(zone) ?? newTaskZone())
}

/** The task editor: what it does, when, what it may do, where reports go, its limits. */
export function TaskEditor({ initial, options, threadTools, busy, error, saveLabel, onSave, onCancel }: { initial: TaskSpec; options: TaskOptionsInfo | null; /** The thread it was made in, its tools as they are now: "differs · Use thread's tools again" */ threadTools?: ThreadTools | null; busy?: boolean; error?: string | null; saveLabel: string; onSave: (spec: TaskSpec) => void; onCancel: () => void }) {
  const [spec, setSpec] = useState<TaskSpec>(() => structuredClone(initial))
  const set = <K extends keyof TaskSpec>(k: K, v: TaskSpec[K]) => setSpec((s) => ({ ...s, [k]: v }))
  const setPolicy = (p: Partial<TaskPolicy>) => setSpec((s) => ({ ...s, policy: { ...s.policy, ...p } }))
  const [threads, setThreads] = useState<Thread[]>([])
  const modelInfos = useModelInfos()
  const accountBackup = useBackupPrefs().model
  useEffect(() => void listThreads(false).then(setThreads, () => {}), [])
  // The assistant is a choice of its own, whatever its thread is (made at the first report if need be).
  const assistant = useAssistantPrefs()
  // The thread a task continues or reports to: the one it was made in, kept as an option while it is set.
  const origin = spec.report.threadId ?? threadTools?.thread ?? null
  const sameTools = !!threadTools && samePolicy(spec.policy, threadTools.policy) && JSON.stringify(spec.workdir) === JSON.stringify(threadTools.workdir)
  const kind = spec.schedule.kind === 'once' && spec.schedule.at !== null ? 'at' : spec.schedule.kind
  const pickKind = (k: string) => {
    const time = 'time' in spec.schedule ? spec.schedule.time : '08:00'
    const s: Schedule = k === 'once' ? { kind: 'once', at: null } : k === 'at' ? { kind: 'once', at: Date.now() + 3600_000 } : k === 'weekly' ? { kind: 'weekly', time, days: [1] } : k === 'cron' ? { kind: 'cron', expr: '0 8 * * 1-5' } : { kind: k as 'daily' | 'weekdays', time }
    set('schedule', s)
  }
  // Schedule or new mail: switching back and forth keeps what was picked on each side.
  const other = useRef<Schedule | null>(null)
  const pickWhen = (w: string) => {
    if ((w === 'mail') === (spec.schedule.kind === 'mail')) return
    const back = other.current
    other.current = spec.schedule
    // A mail task starts with a lower token limit (mail can come often), unless one was picked.
    setSpec((s) => ({
      ...s,
      schedule: back ?? (w === 'mail' ? blankMailTrigger(mail[0]) : { kind: 'daily', time: '08:00' }),
      caps: w === 'mail' && s.caps.tokens === DEFAULT_CAPS.tokens ? { ...s.caps, tokens: MAIL_TASK_TOKENS } : w !== 'mail' && s.caps.tokens === MAIL_TASK_TOKENS ? { ...s.caps, tokens: DEFAULT_CAPS.tokens } : s.caps,
    }))
  }
  const next = useMemo(() => {
    try {
      return { runs: upcoming(spec.schedule, spec.timezone, Date.now(), 3), error: null }
    } catch (e) {
      return { runs: [], error: (e as Error).message }
    }
  }, [spec.schedule, spec.timezone])
  const mail = options?.mail ?? []
  return (
    <form
      className="agt-tk-form"
      onSubmit={(e) => {
        e.preventDefault()
        onSave(spec)
      }}
    >
      <label className="agt-tk-field">
        <span>Title</span>
        <input value={spec.title} onChange={(e) => set('title', e.target.value)} maxLength={120} required placeholder="Morning briefing" />
      </label>
      <label className="agt-tk-field">
        <span>What it does each run</span>
        <textarea value={spec.instruction} onChange={(e) => set('instruction', e.target.value)} rows={5} maxLength={8000} required placeholder="Look at today's calendar and my unread mail, and give me a short summary of what needs me." />
      </label>
      <label className="agt-tk-field">
        <span>Tell me when… <span className="muted">(optional)</span></span>
        <input value={spec.condition} onChange={(e) => set('condition', e.target.value)} maxLength={2000} placeholder="a new release is out" />
      </label>
      <label className="agt-tk-field">
        <span>Done when… <span className="muted">(optional)</span></span>
        <input value={spec.doneWhen} onChange={(e) => set('doneWhen', e.target.value)} maxLength={2000} placeholder="the tickets are on sale" />
        {spec.schedule.kind !== 'once' && <span className="muted agt-tk-help">{spec.doneWhen.trim() ? 'The task stops for good once a run reports this met.' : 'Empty: it runs on its schedule until you stop it, whatever a run reports.'}</span>}
      </label>

      <fieldset className="agt-tk-set">
        <legend>When it runs</legend>
        <div className="agt-tk-when" role="radiogroup" aria-label="What starts it">
          {[
            ['schedule', 'On a schedule'],
            ['mail', 'When new mail arrives'],
          ].map(([v, label]) => {
            const on = (v === 'mail') === (spec.schedule.kind === 'mail')
            return (
              <button type="button" key={v} role="radio" aria-checked={on} className={`agt-tk-day ${on ? 'is-on' : ''}`} disabled={v === 'mail' && !mail.length} title={v === 'mail' && !mail.length ? 'Link a mail account first (Settings → Integrations → Mail)' : undefined} onClick={() => pickWhen(v)}>
                {label}
              </button>
            )
          })}
        </div>
        {spec.schedule.kind === 'mail' ? (
          <MailTriggerFields trigger={spec.schedule} accounts={mail} policy={spec.policy} onChange={(t) => set('schedule', t)} />
        ) : (
        <>
        <div className="agt-tk-inline">
          <Select value={kind} onChange={pickKind} aria-label="When it runs" options={(Object.keys(KIND_LABEL) as (keyof typeof KIND_LABEL)[]).map((k) => ({ value: k, label: KIND_LABEL[k] }))} />
          {spec.schedule.kind === 'once' && spec.schedule.at !== null && <input type="datetime-local" value={zonedInput(spec.schedule.at, spec.timezone)} onChange={(e) => e.target.value && set('schedule', { kind: 'once', at: zonedMoment(e.target.value, spec.timezone) })} aria-label="When" />}
          {'time' in spec.schedule && <input type="time" value={spec.schedule.time} onChange={(e) => (spec.schedule.kind === 'daily' || spec.schedule.kind === 'weekdays' || spec.schedule.kind === 'weekly') && set('schedule', { ...spec.schedule, time: e.target.value })} aria-label="At" />}
          {spec.schedule.kind === 'cron' && <input className="agt-tk-cron" value={spec.schedule.expr} onChange={(e) => set('schedule', { kind: 'cron', expr: e.target.value })} aria-label="Cron line" placeholder="minute hour day month weekday" spellCheck={false} />}
        </div>
        {spec.schedule.kind === 'weekly' && (
          <div className="agt-tk-days" role="group" aria-label="Days">
            {DAYS.map((d, i) => {
              const s = spec.schedule as Extract<Schedule, { kind: 'weekly' }>
              const on = s.days.includes(i)
              return (
                <button type="button" key={d} className={`agt-tk-day ${on ? 'is-on' : ''}`} aria-pressed={on} onClick={() => set('schedule', { ...s, days: on ? s.days.filter((x) => x !== i) : [...s.days, i].sort() })}>
                  {d}
                </button>
              )
            })}
          </div>
        )}
        <label className="agt-tk-field">
          <span>Time zone</span>
          <input value={spec.timezone} onChange={(e) => set('timezone', e.target.value)} spellCheck={false} />
        </label>
        <p className="muted agt-tk-help">{next.error ? <span className="t-red">{next.error}</span> : next.runs.length ? `Next: ${next.runs.map((t) => when(t, spec.timezone)).join(' · ')}` : spec.schedule.kind === 'once' && spec.schedule.at === null ? 'Runs as soon as it is saved.' : 'No runs ahead.'}</p>
        </>
        )}
        <div className="agt-tk-grid">
          {spec.schedule.kind !== 'mail' && (
            <>
              <label className="agt-tk-field">
                <span>A run still going when the next is due</span>
                <Select value={spec.options.overlap} onChange={(overlap) => set('options', { ...spec.options, overlap })} options={[{ value: 'skip', label: 'Skip the next one' }, { value: 'queue', label: 'Run it after' }]} />
              </label>
              <label className="agt-tk-field">
                <span>Missed while the server was down</span>
                <Select value={spec.options.missed} onChange={(missed) => set('options', { ...spec.options, missed })} options={[{ value: 'once', label: 'Catch up once' }, { value: 'skip', label: 'Skip' }]} />
              </label>
            </>
          )}
          <label className="agt-tk-field">
            <span>Ends</span>
            <span className="agt-tk-inline">
              <input type="date" value={spec.expiresAt ? new Date(spec.expiresAt).toISOString().slice(0, 10) : ''} disabled={spec.expiresAt === null} onChange={(e) => e.target.value && set('expiresAt', new Date(`${e.target.value}T23:59:00`).getTime())} aria-label="End date" />
              <label className="agt-tk-check">
                <input type="checkbox" checked={spec.expiresAt === null} onChange={(e) => set('expiresAt', e.target.checked ? null : Date.now() + DEFAULT_EXPIRY_MS)} /> Never
              </label>
            </span>
          </label>
        </div>
      </fieldset>

      <fieldset className="agt-tk-set">
        <legend>Reports</legend>
        <div className="agt-tk-grid">
          <label className="agt-tk-field">
            <span>Tell me</span>
            <Select value={spec.report.when} onChange={(w) => set('report', { ...spec.report, when: w })} options={[{ value: 'condition', label: REPORT_WHEN.condition }, { value: 'always', label: REPORT_WHEN.always }, { value: 'failure', label: REPORT_WHEN.failure }]} />
          </label>
          <label className="agt-tk-field">
            <span>Reports to</span>
            <Select
              value={spec.report.thread === 'fixed' ? `t:${spec.report.threadId ?? ''}` : spec.report.thread}
              onChange={(v) => set('report', v.startsWith('t:') ? { ...spec.report, thread: 'fixed', threadId: v.slice(2) || null } : v === 'origin' ? { ...spec.report, thread: 'origin', threadId: origin } : { ...spec.report, thread: v as 'none' | 'new' | 'assistant', threadId: null })}
              options={[
                ...(origin ? [{ value: 'origin', label: 'Continue in the thread it was made in' }] : []),
                { value: 'none', label: 'No thread' },
                { value: 'new', label: 'A new thread each run' },
                ...(assistant.on || spec.report.thread === 'assistant' ? [{ value: 'assistant', label: assistantName(assistant) }] : []),
                ...threads.filter((t) => !t.assistant || t.id === spec.report.threadId).slice(0, 50).map((t) => ({ value: `t:${t.id}`, label: `Reports in: ${t.title}` })),
                ...(spec.report.thread === 'fixed' && spec.report.threadId && !threads.some((t) => t.id === spec.report.threadId) ? [{ value: `t:${spec.report.threadId}`, label: 'Reports in the thread it was made in' }] : []),
              ]}
            />
          </label>
          <label className="agt-tk-check">
            <input type="checkbox" checked={spec.report.notify} onChange={(e) => set('report', { ...spec.report, notify: e.target.checked })} /> Notification
          </label>
          {mail.length > 0 && (
            <label className="agt-tk-field">
              <span>Email to yourself</span>
              <Select value={spec.report.email} onChange={(email) => set('report', { ...spec.report, email, emailAccount: spec.report.emailAccount ?? mail[0].id })} options={[{ value: 'off', label: 'No email' }, { value: 'always', label: 'Always' }, { value: 'unseen', label: 'Only if the notification is not read in 15 min' }]} />
            </label>
          )}
          {mail.length > 1 && spec.report.email !== 'off' && (
            <label className="agt-tk-field">
              <span>From</span>
              <Select value={spec.report.emailAccount ?? mail[0].id} onChange={(emailAccount) => set('report', { ...spec.report, emailAccount })} options={mail.map((a) => ({ value: a.id, label: a.label }))} />
            </label>
          )}
          <label className="agt-tk-field">
            <span>Still watching note</span>
            <Select value={spec.options.heartbeat} onChange={(heartbeat) => set('options', { ...spec.options, heartbeat })} options={[{ value: 'off', label: 'Never' }, { value: 'weekly', label: 'After a quiet week' }, { value: 'monthly', label: 'After a quiet month' }]} />
          </label>
          {spec.doneWhen && (
            <label className="agt-tk-check">
              <input type="checkbox" checked={spec.options.keepWatching} onChange={(e) => set('options', { ...spec.options, keepWatching: e.target.checked })} /> Keep watching once done
            </label>
          )}
        </div>
      </fieldset>

      <fieldset className="agt-tk-set">
        <legend>What it may do</legend>
        {threadTools && (
          <p className={`agt-tk-help agt-tk-sync ${sameTools ? '' : 'is-differs'}`}>
            {sameTools ? (
              <>Same tools as the thread “{threadTools.title}”{spec.workdir ? `, with its work folder ${spec.workdir.label}` : ''}.</>
            ) : (
              <>
                Differs from the thread “{threadTools.title}”.{' '}
                <button type="button" className="btn btn-small" onClick={() => setSpec((s) => ({ ...s, policy: structuredClone(threadTools.policy), workdir: threadTools.workdir }))}>
                  Use thread's tools again
                </button>
              </>
            )}
            {threadTools.notCarried.length > 0 && <span className="muted"> Not in background runs: {threadTools.notCarried.join(', ')}.</span>}
          </p>
        )}
        {spec.workdir && (
          <p className="agt-tk-help">
            Work folder: {spec.workdir.label}{' '}
            <button type="button" className="btn btn-small" onClick={() => set('workdir', null)} aria-label="No work folder">
              Remove
            </button>
          </p>
        )}
        <PolicyEditor policy={spec.policy} onChange={setPolicy} mail={mail} folder={!!spec.workdir} />
        <PolicySummary policy={spec.policy} />
      </fieldset>

      <fieldset className="agt-tk-set">
        <legend>Limits per run</legend>
        <div className="agt-tk-grid">
          <label className="agt-tk-field">
            <span>Minutes</span>
            <input type="number" min={1} max={60} value={spec.caps.minutes} onChange={(e) => set('caps', { ...spec.caps, minutes: Number(e.target.value) })} />
          </label>
          <label className="agt-tk-field">
            <span>Tool calls</span>
            <input type="number" min={1} max={200} value={spec.caps.toolCalls} onChange={(e) => set('caps', { ...spec.caps, toolCalls: Number(e.target.value) })} />
          </label>
          <label className="agt-tk-field">
            <span>Tokens</span>
            <input type="number" min={10000} max={2000000} step={10000} value={spec.caps.tokens} onChange={(e) => set('caps', { ...spec.caps, tokens: Number(e.target.value) })} />
          </label>
          <label className="agt-tk-field">
            <span>Model</span>
            <ModelSelect models={modelInfos} value={spec.model} automaticLabel="The task model from Settings" onChange={(m) => set('model', m)} label="The model its runs use" />
          </label>
          <div className="agt-tk-field agt-tk-wide agt-tk-backup">
            <span>If its model can’t be reached</span>
            <ModelSelect models={modelInfos} value={spec.backup === NEVER_BACKUP ? null : spec.backup} disabled={spec.backup === NEVER_BACKUP} automaticLabel={accountBackup ? 'Your backup' : 'Wait and try again'} automatic={accountBackup ?? undefined} onChange={(m) => set('backup', m)} label="The backup model for this task" />
            <label className="agt-tk-check">
              <input type="checkbox" checked={spec.backup === NEVER_BACKUP} onChange={(e) => set('backup', e.target.checked ? NEVER_BACKUP : null)} />
              Never use another model
            </label>
            {spec.backup !== NEVER_BACKUP && (spec.backup || accountBackup) && <span className="muted">Its instruction and what it reads then go to that model’s provider, which may cost money.</span>}
          </div>
          <label className="agt-tk-field">
            <span>Runs kept</span>
            <Select value={spec.options.keep ?? 0} onChange={(k) => set('options', { ...spec.options, keep: k || null })} options={[{ value: 0, label: `As in Settings (${options?.defaults.keep ?? 100})` }, ...RETENTION.map((n) => ({ value: n, label: `${n} runs` }))]} />
          </label>
        </div>
      </fieldset>
      {error && <p className="t-red copyable">{error}</p>}
      <div className="agt-tk-row-actions agt-tk-save">
        <button className="btn btn-primary" type="submit" disabled={busy || !spec.title.trim() || !spec.instruction.trim()}>
          {saveLabel}
        </button>
        <button className="btn" type="button" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  )
}

const listText = (xs: string[]) => xs.join(', ')
const textList = (s: string) => s.split(/[,\n]/).map((x) => x.trim()).filter(Boolean)

/** A mailbox with its parents, "Projects/Receipts". */
function boxPath(boxes: Mailbox[], b: Mailbox): string {
  const parts = [b.name]
  for (let up = boxes.find((x) => x.id === b.parentId), i = 0; up && i < 10; up = boxes.find((x) => x.id === up!.parentId), i++) parts.unshift(up.name)
  return parts.join('/')
}

/** The new-mail trigger: account, mailbox, filters, batching, in plain words, and what never starts it. */
function MailTriggerFields({ trigger: t, accounts, policy, onChange }: { trigger: MailTrigger; accounts: { id: number; label: string }[]; policy: TaskPolicy; onChange: (t: MailTrigger) => void }) {
  const [boxes, setBoxes] = useState<Mailbox[] | null>(null)
  useEffect(() => {
    let live = true
    setBoxes(null)
    bootstrap(t.account).then((b) => live && setBoxes(b.mailboxes), () => live && setBoxes([]))
    return () => void (live = false)
  }, [t.account])
  const pickable = (boxes ?? []).filter((b) => !b.role || !NEVER_ROLES.includes(b.role)).filter((b) => b.role !== 'inbox')
  const set = (p: Partial<MailTrigger>) => onChange({ ...t, ...p })
  const reads = toolVerdict(policy, 'mail_read')
  return (
    <div className="agt-tk-mailtrigger">
      <div className="agt-tk-grid">
        <label className="agt-tk-field">
          <span>Account</span>
          <Select value={t.account} onChange={(account) => set({ account, accountLabel: accounts.find((a) => a.id === account)?.label ?? '', mailbox: null, mailboxName: 'Inbox' })} options={[...accounts.map((a) => ({ value: a.id, label: a.label })), ...(accounts.some((a) => a.id === t.account) ? [] : [{ value: t.account, label: t.accountLabel || 'An account that is gone' }])]} />
        </label>
        <label className="agt-tk-field">
          <span>Mailbox</span>
          <Select
            value={t.mailbox ?? ''}
            onChange={(id) => set({ mailbox: id || null, mailboxName: id ? boxPath(boxes ?? [], (boxes ?? []).find((b) => b.id === id)!) : 'Inbox' })}
            options={[{ value: '', label: 'Inbox' }, ...pickable.map((b) => ({ value: b.id, label: boxPath(boxes ?? [], b) })), ...(t.mailbox && boxes && !pickable.some((b) => b.id === t.mailbox) ? [{ value: t.mailbox, label: t.mailboxName }] : [])]}
          />
        </label>
        <label className="agt-tk-field">
          <span>From <span className="muted">(addresses or @domains, comma-separated; empty: anyone)</span></span>
          <input key={`f${t.account}`} defaultValue={listText(t.from)} onChange={(e) => set({ from: textList(e.target.value).map((x) => x.toLowerCase()) })} placeholder="@steampowered.com, boss@example.org" spellCheck={false} />
        </label>
        <label className="agt-tk-field">
          <span>To or Cc contains <span className="muted">(any of these)</span></span>
          <input defaultValue={listText(t.to)} onChange={(e) => set({ to: textList(e.target.value) })} placeholder="billing@" spellCheck={false} />
        </label>
        <label className="agt-tk-field">
          <span>Subject contains <span className="muted">(any of these, any case)</span></span>
          <input defaultValue={listText(t.subject)} onChange={(e) => set({ subject: textList(e.target.value) })} placeholder="invoice, receipt" />
        </label>
        <label className="agt-tk-field">
          <span>Attachment</span>
          <Select value={t.attachment} onChange={(attachment) => set({ attachment })} options={[{ value: 'any', label: "Doesn't matter" }, { value: 'yes', label: 'Has one' }, { value: 'no', label: 'Has none' }]} />
        </label>
        <label className="agt-tk-field">
          <span>Handle mail together within <span className="muted">(minutes)</span></span>
          <input type="number" min={0} max={MAX_WINDOW_MS / 60_000} step={1} value={Math.round(t.windowMs / 60_000)} onChange={(e) => set({ windowMs: Math.max(0, Math.min(MAX_WINDOW_MS, Number(e.target.value) * 60_000 || 0)) })} />
        </label>
        <label className="agt-tk-field">
          <span>At most, runs an hour</span>
          <input type="number" min={1} max={MAX_PER_HOUR} value={t.maxPerHour} onChange={(e) => set({ maxPerHour: Math.max(1, Math.min(MAX_PER_HOUR, Math.round(Number(e.target.value)) || 1)) })} />
        </label>
      </div>
      <p className="agt-tk-help">{describeMailTrigger(t)}. More mail than that waits for the next run.</p>
      <p className="agt-tk-warn" role="note">
        Mail from outside starts this task and the agent reads it: a mail can try to talk it into something (send, change, delete). Mails arriving together are handled in one run and it may read all of them, so one bad mail can sway what it does with the others. Keep changes and sends on Ask unless you trust everyone who can mail you.
      </p>
      {!accounts.some((a) => a.id === t.account) && <p className="agt-tk-warn" role="alert">The account it watched is unlinked: pick another, or switch to a schedule.</p>}
      <p className="muted agt-tk-help">
        Never a trigger: drafts, mail in Sent, Drafts, Trash or Junk, mail tasks send (email reports, mail a run sends) and replies to it, automatic mail (auto-replies, bounces, delivery reports), and mail received more than two days before it shows up. Only mail delivered into the mailbox counts, not mail moved there later. {reads === 'block' ? 'Mail reads are blocked below, so a run only sees who wrote and the subject.' : 'A run reads the mail that started it without asking; any other mail it reads follows Mail below.'}
      </p>
    </div>
  )
}

/** Allow, Ask or Block, as three buttons; a cap or an unavailable tool greys what it can't be. */
function Verdicts({ value, onChange, cap, disabled, label, mixed }: { value: Verdict | null; onChange: (v: Verdict) => void; cap?: Verdict; disabled?: string; label: string; mixed?: boolean }) {
  return (
    <span className="agt-tk-verdicts" role="group" aria-label={label} title={disabled}>
      {(['allow', 'ask', 'block'] as Verdict[]).map((v) => {
        const over = cap === 'ask' && v === 'allow'
        return (
          <button type="button" key={v} className={`is-${v} ${value === v ? 'is-on' : ''} ${mixed && value === null ? 'is-mixed' : ''}`} aria-pressed={value === v} disabled={!!disabled || over} title={over ? 'Never runs without asking' : undefined} onClick={() => onChange(v)}>
            {VERDICT_TEXT[v]}
          </button>
        )
      })}
    </span>
  )
}

const HIDDEN_GROUPS = new Set<TaskGroup>(['run'])

function PolicyEditor({ policy, onChange, mail, folder }: { policy: TaskPolicy; onChange: (p: Partial<TaskPolicy>) => void; mail: { id: number; label: string }[]; /** Whether the task has a work folder (its file tools are only there with one) */ folder: boolean }) {
  const [open, setOpen] = useState<TaskGroup | null>(null)
  const account = useAccount()
  const linked = (g: TaskGroup) => (g === 'mail' ? mail.length > 0 : g === 'calendar' ? hasCalendar(account) : g === 'seafile' || g === 'seafile_write' ? !!account.seafile : g === 'photos' ? !!account.integrations.immich : g === 'files' ? folder : g === 'bank' ? !!account.integrations.bank : true)
  const sites = useRef(policy.sites.join('\n'))
  return (
    <>
      <ul className="agt-tk-policy">
        {TASK_GROUPS.filter((g) => !HIDDEN_GROUPS.has(g.id)).map((g) => {
          const tools = Object.entries(TASK_TOOLS).filter(([, t]) => t.group === g.id)
          const usable = tools.filter(([, t]) => !t.unavailable)
          const verdicts = new Set(usable.map(([n]) => toolVerdict(policy, n)))
          const value = verdicts.size === 1 ? [...verdicts][0] : null
          const setGroup = (v: Verdict) => {
            const t = { ...policy.tools }
            for (const [n] of tools) delete t[n]
            onChange({ groups: { ...policy.groups, [g.id]: v }, tools: t })
          }
          return (
            <li key={g.id} className={!usable.length ? 'is-off' : ''}>
              <div className="agt-tk-prow">
                <button type="button" className="agt-tk-pname" onClick={() => setOpen(open === g.id ? null : g.id)} aria-expanded={open === g.id} disabled={!usable.length}>
                  <span className="agt-chev" aria-hidden>
                    {usable.length ? (open === g.id ? '▾' : '▸') : ''}
                  </span>
                  {g.name}
                  {!usable.length ? <span className="muted"> · not in tasks</span> : !linked(g.id) ? <span className="muted"> · {g.id === 'files' ? 'no work folder' : 'not linked'}</span> : value === null ? <span className="muted"> · mixed</span> : null}
                </button>
                {usable.length > 0 && <Verdicts value={value} mixed onChange={setGroup} label={`${g.name}: allow, ask or block`} />}
              </div>
              {open === g.id && (
                <ul className="agt-tk-tools">
                  {tools.map(([n, t]) => (
                    <li key={n} className={t.unavailable ? 'is-off' : ''}>
                      <span>
                        {t.label}
                        {t.unavailable && <span className="muted"> · {t.unavailable}</span>}
                        {t.cap === 'ask' && !t.unavailable && <span className="muted"> · always asks at most</span>}
                      </span>
                      <Verdicts value={toolVerdict(policy, n)} cap={t.cap} disabled={t.unavailable} onChange={(v) => onChange({ tools: { ...policy.tools, [n]: v }, seen: [...new Set([...policy.seen, n])] })} label={t.label} />
                    </li>
                  ))}
                </ul>
              )}
            </li>
          )
        })}
      </ul>
      <div className="agt-tk-grid">
        <label className="agt-tk-field agt-tk-wide">
          <span>Web sites it reads without asking <span className="muted">(one per line; * for any)</span></span>
          <textarea
            rows={3}
            defaultValue={sites.current}
            onChange={(e) => onChange({ sites: e.target.value.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean) })}
            placeholder={'github.com\nnews.ycombinator.com'}
            spellCheck={false}
          />
        </label>
        <label className="agt-tk-field">
          <span>Pages on other sites</span>
          <Select value={policy.otherSites} onChange={(otherSites) => onChange({ otherSites })} options={[{ value: 'ask', label: 'Ask me' }, { value: 'block', label: 'Never' }]} />
        </label>
        <label className="agt-tk-check">
          <input type="checkbox" checked={policy.memories} onChange={(e) => onChange({ memories: e.target.checked })} /> It knows what the agent remembers about me
        </label>
      </div>
      <details className="agt-tk-scopes">
        <summary>Folders, calendars and mail</summary>
        <div className="agt-tk-folders">
          <span className="muted">Seafile: only these folders (none: anywhere it may go)</span>
          {policy.seafile.map((f, i) => (
            <div key={i} className="agt-tk-inline">
              <input value={f.library} onChange={(e) => onChange({ seafile: policy.seafile.map((x, j) => (j === i ? { ...x, library: e.target.value } : x)) })} placeholder="Library" aria-label="Library" />
              <input value={f.path} onChange={(e) => onChange({ seafile: policy.seafile.map((x, j) => (j === i ? { ...x, path: e.target.value } : x)) })} placeholder="/folder" aria-label="Folder" />
              <label className="agt-tk-check">
                <input type="checkbox" checked={f.write} onChange={(e) => onChange({ seafile: policy.seafile.map((x, j) => (j === i ? { ...x, write: e.target.checked } : x)) })} /> may change
              </label>
              <button type="button" className="btn btn-small" onClick={() => onChange({ seafile: policy.seafile.filter((_, j) => j !== i) })} aria-label="Remove the folder">
                ×
              </button>
            </div>
          ))}
          <button type="button" className="btn btn-small" onClick={() => onChange({ seafile: [...policy.seafile, { library: '', path: '/', write: false }] })}>
            Add a folder
          </button>
        </div>
        <label className="agt-tk-field">
          <span>Calendar changes only in <span className="muted">(names, comma-separated; empty: any)</span></span>
          <input defaultValue={policy.calendars.join(', ')} onChange={(e) => onChange({ calendars: e.target.value.split(',').map((s) => s.trim()).filter(Boolean) })} placeholder="Family, Work" />
        </label>
        {mail.length > 0 && (
          <div className="agt-tk-field">
            <span>Mail accounts it may use <span className="muted">(none ticked: any)</span></span>
            <span className="agt-tk-inline">
              {mail.map((a) => (
                <label key={a.id} className="agt-tk-check">
                  <input type="checkbox" checked={policy.mail.accounts.includes(String(a.id))} onChange={(e) => onChange({ mail: { ...policy.mail, accounts: e.target.checked ? [...policy.mail.accounts, String(a.id)] : policy.mail.accounts.filter((x) => x !== String(a.id)) } })} /> {a.label}
                </label>
              ))}
            </span>
          </div>
        )}
        <label className="agt-tk-field">
          <span>Mail it sends goes to</span>
          <Select value={policy.mail.send} onChange={(send) => onChange({ mail: { ...policy.mail, send } })} options={[{ value: 'self', label: 'Only me' }, { value: 'listed', label: 'Me and the people below' }]} />
        </label>
        {policy.mail.send === 'listed' && (
          <label className="agt-tk-field">
            <span>People it may mail</span>
            <input defaultValue={policy.mail.recipients.join(', ')} onChange={(e) => onChange({ mail: { ...policy.mail, recipients: e.target.value.split(/[\s,]+/).map((s) => s.trim().toLowerCase()).filter(Boolean) } })} placeholder="someone@example.org" />
          </label>
        )}
      </details>
    </>
  )
}

/** The editor in a dialog, for the agent's create_task and update_task cards: Allow saves what is shown. */
export function TaskEditDialog({ spec, onDone, onCancel, title = 'Change the task, then allow it', saveLabel = 'Allow with these changes' }: { spec: TaskSpec; onDone: (spec: TaskSpec) => void; onCancel: () => void; /** For a form opened for something else than an approval card (the morning check-in) */ title?: string; saveLabel?: string }) {
  const options = useTaskOptions()
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onCancel()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onCancel])
  return (
    <div className="agt-tk-dialog-back" onClick={(e) => e.target === e.currentTarget && onCancel()}>
      <div className="agt-tk-dialog" role="dialog" aria-modal="true" aria-label={title}>
        <h3>{title}</h3>
        <TaskEditor initial={{ ...spec, workdir: spec.workdir ?? null }} options={options} saveLabel={saveLabel} onSave={onDone} onCancel={onCancel} />
      </div>
    </div>
  )
}
