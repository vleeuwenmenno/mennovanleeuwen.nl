import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import './AgentsSubagents.css'
import { MarkdownPreview } from './Zed'
import { Transcript } from './AgentsTasks'
import { AboutCall } from './AgentsToolCall'
import { BottomSheet } from './AgentsSheet'
import { ModelSelect } from './AgentsModelPicker'
import { Toggle } from './AppSettings'
import { ask } from '../os/Dialogs'
import { useIsMobile } from '../os/useIsMobile'
import { Icon } from './agentsSidebar/bits'
import { longWhen } from './agentsSidebar/model'
import { branchThread, dismissSubagents, followThread, getThread, liveAfter, messageSubagent, stopSubagent, subagentName, toolNow, type AgentMessage, type LiveReply, type MessageMeta, type ModelInfo, type PendingApproval, type Thread, type ThreadTaskRun, type TurnEvent } from '../data/agents'
import { WHOLE_LEAN } from '../data/agentWindows'
import { approveRun, cancelRun, getRun } from '../data/agentTasks'
import { askArgLines, TASK_TOOLS, type TaskRunInfo } from '../data/agentTaskPolicy'
import { overviewLine, plainGist, shortCount, shortDuration, SUBAGENT_STATUS_LABEL, type SubagentInfo } from '../data/agentSubagents'
import { useStep } from '../data/subagentLive'

// The thread side of subagents and of tasks that continue a thread (server/agents.ts):
//
// - SubagentsButton: in the thread's top bar once it has any: the way to all of them.
// - SubagentsHome: what it opens, a sheet on a phone and a panel under the bar elsewhere: the list
//   (working, earlier), one of them (its work live, its questions, a box to go on with it), and
//   giving one a task yourself.
// - SubagentCard: above the message box, only about now: who works on what, who asks, what just
//   finished (one line, with a × ). Its rows open the home.
// - TaskRunStrip: runs of tasks that continue this thread, while they go: the live run, its
//   questions to answer, Cancel.
// - TaskRunBlock / TaskQuietLine / SubagentResult / ParentMessage: how those land in the thread.

const STATUS_TONE: Record<SubagentInfo['status'], string> = { running: 'is-busy', idle: 'is-ok', stopped: 'is-off', failed: 'is-bad', interrupted: 'is-off' }

/** Opens one of the open thread's subagents, for the conversation's steps and results. */
export const OpenSubagent = createContext<((id: string) => void) | null>(null)

/** On a step that started (or wrote to, or looked at) one: opens it. */
export function OpenSubagentButton({ id, name }: { id: string; name: string }) {
  const open = useContext(OpenSubagent)
  if (!open) return null
  return (
    <button
      type="button"
      className="agt-act agt-sub-open"
      aria-label={`Open the subagent ${name}`}
      onClick={(e) => {
        // It sits in a fold's summary: only this opens.
        e.preventDefault()
        e.stopPropagation()
        open(id)
      }}
    >
      Open
    </button>
  )
}
/** The subagent a finished subagent step was about, from its answer. */
export function subagentOfStep(name: string, result: string | undefined): { id: string; name: string } | null {
  if (!['spawn_agent', 'message_agent', 'stop_agent', 'agent_status'].includes(name) || !result) return null
  const id = /^\{"id":"([0-9a-f-]{36})"/.exec(result)?.[1]
  return id ? { id, name: subagentName(result) } : null
}

/**
 * A finished subagent's answer in its parent's thread (role 'subagent'): folded when the agent
 * started it (it is its data to go on from), open and whole when the user did (it is the answer).
 */
export function SubagentResult({ m, actions }: { m: AgentMessage; actions: ReactNode }) {
  const meta = m.meta?.kind === 'subagent' ? m.meta : null
  const answer = m.content.replace(/^Subagent "[^"]*" \(id [0-9a-f]+\): [^\n]*\n\n/, '')
  const mine = meta?.by === 'user'
  return (
    <div className={`agt-act-host agt-sub-result ${mine ? 'is-mine' : ''}`} data-msg={m.id} role="note" aria-label="A subagent's result">
      <details open={mine && meta?.status !== 'stopped'}>
        <summary>
          <span className={`agt-tk-chip ${meta ? STATUS_TONE[meta.status] : ''}`}>{meta ? SUBAGENT_STATUS_LABEL[meta.status] : 'Done'}</span>
          <strong>{meta?.name ?? 'Subagent'}</strong>
          <span className="muted agt-sub-line">{meta ? overviewLine(meta).split(' · ').slice(1).join(' · ') : ''}</span>
          {meta && <OpenSubagentButton id={meta.id} name={meta.name} />}
        </summary>
        {mine && meta?.task && meta.task !== meta.name && <p className="muted agt-sub-task">You asked it: {meta.task}</p>}
        <article className="zed-preview agt-answer">
          <MarkdownPreview text={answer} />
        </article>
      </details>
      {actions}
    </div>
  )
}

/** In a subagent's own thread (or a branch of it): what its parent agent wrote to it. */
export function ParentMessage({ m }: { m: AgentMessage }) {
  return (
    <div className="agt-user-wrap agt-sub-parent" data-msg={m.id}>
      <div className="agt-user">
        <p className="muted agt-sub-from">From the parent agent</p>
        <div className="zed-preview agt-user-text">
          <MarkdownPreview text={m.content} breaks />
        </div>
      </div>
    </div>
  )
}

const TRIGGER: Record<string, string> = { schedule: 'on schedule', manual: 'run by hand', dry: 'dry run', retry: 'tried again', catchup: 'catching up', mail: 'new mail' }

/** A run of a task that continues this thread, landed here: a header, the report, its transcript on demand. */
export function TaskRunBlock({ m, actions, onOpenRun }: { m: AgentMessage; actions: ReactNode; onOpenRun: (task: string, run: string) => void }) {
  const meta = m.meta as Extract<MessageMeta, { kind: 'taskRun' }>
  const [open, setOpen] = useState(false)
  const [transcript, setTranscript] = useState<AgentMessage[] | null>(null)
  useEffect(() => {
    if (!open || transcript || !meta.runThread) return
    getThread(meta.runThread, WHOLE_LEAN).then((r) => setTranscript(r.messages), () => setTranscript([]))
  }, [open, transcript, meta.runThread])
  const body = m.content.replace(/^Task “[^”]*”, run #[^\n]*\n\n/, '')
  return (
    <div className="agt-act-host agt-task-report-msg agt-task-run-block" data-msg={m.id} role="note" aria-label="Task run">
      <p className="agt-task-report-head">
        <span>
          Task: <strong>{meta.title}</strong> · run #{meta.number ?? '?'} · {TRIGGER[meta.trigger] ?? meta.trigger}
          {meta.status === 'failed' ? ' · failed' : meta.status === 'denied' ? ' · needs you' : ''}
        </span>
        <button type="button" className="btn btn-small agt-tk-link" onClick={() => onOpenRun(meta.task, meta.run)}>
          Open run
        </button>
      </p>
      <article className="zed-preview agt-answer">
        <MarkdownPreview text={body} />
      </article>
      {meta.runThread && (
        <details className="agt-task-run-transcript" onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
          <summary className="muted">What it did</summary>
          {transcript ? <Transcript thread={meta.runThread} messages={transcript} live={null} /> : <p className="muted">Loading…</p>}
        </details>
      )}
      {actions}
    </div>
  )
}

/** The one muted line quiet runs of a task keep up to date in this thread. */
export function TaskQuietLine({ m, onOpenRun }: { m: AgentMessage; onOpenRun: (task: string, run: string) => void }) {
  const meta = m.meta as Extract<MessageMeta, { kind: 'taskQuiet' }>
  const since = new Date(meta.since).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
  return (
    <details className="agt-task-quiet" data-msg={m.id}>
      <summary className="muted">
        {meta.title}: checked{meta.count > 1 ? ` ${meta.count}×` : ''} — nothing new{meta.count > 1 ? ` · since ${since}` : ''}
      </summary>
      <p className="muted">
        Quiet runs of this task land here as this one line; a run that reports lands as a block.{' '}
        <button type="button" className="btn btn-small agt-tk-link" onClick={() => onOpenRun(meta.task, meta.run)}>
          Open the last run
        </button>
      </p>
    </details>
  )
}

/** A subagent's card (a change to allow, a page it was not given) in its parent's thread: Allow or Decline, nothing "always". */
function ChildCard({ p, onDecide }: { p: PendingApproval; onDecide: (callId: string, allow: boolean) => void }) {
  const call = p.call
  const label = p.summary?.title ?? (call ? (TASK_TOOLS[call.name]?.label.replace(/ \(.*\)$/, '') ?? call.name) : 'A call')
  // It can't be told what this changes: Decline comes first, as the main one.
  const careful = p.summary?.about?.warn
  const decline = (
    <button type="button" className={`btn btn-small ${careful ? 'btn-primary' : ''}`} onClick={() => onDecide(p.callId, false)}>
      Decline
    </button>
  )
  return (
    <div className="agt-tool is-asking agt-sub-card" role="group" aria-label={`${p.child?.name ?? 'A subagent'} asks`}>
      <p className="agt-ask-title">
        <span className="agt-tool-icon" aria-hidden>
          ?
        </span>
        <span className="agt-tool-label">
          <strong>{p.child?.name}</strong> wants to: {label}
        </span>
      </p>
      {p.summary?.about && <AboutCall summary={p.summary} />}
      {p.summary && !p.summary.about && (
        <dl className="agt-answers agt-ask-summary">
          {p.summary.rows.map(([k, v], i) => (
            <div key={i}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      )}
      {call && !p.summary?.about && (
        <dl className="agt-answers agt-ask-summary agt-tk-args">
          {askArgLines(call.arguments ?? {}, 1500).map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v.length > 200 || v.includes('\n') ? <pre className="agt-tool-body">{v}</pre> : v}</dd>
            </div>
          ))}
        </dl>
      )}
      {p.check && <p className="muted agt-ask-why">{p.check}</p>}
      <div className="agt-ask-actions">
        {careful && decline}
        <button type="button" className={`btn btn-small ${careful ? '' : 'btn-primary'}`} onClick={() => onDecide(p.callId, true)}>
          Allow
        </button>
        {!careful && decline}
      </div>
    </div>
  )
}

/** Seconds that pass, in a leaf of its own: nothing else renders with them, and no screen reader hears them. */
function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  return (
    <span className="agt-sub-time" aria-hidden>
      {shortDuration(now - since)}
    </span>
  )
}

const stepLabel = (call: { name: string; arguments: Record<string, unknown> }) => toolNow({ name: call.name, arguments: call.arguments })

/** What one says about itself in a line: its question, what it does now, or what it found. */
function useGist(s: SubagentInfo, asks: PendingApproval | undefined): string {
  const step = useStep(s.id)
  if (asks) return `wants to: ${asks.summary?.title ?? (asks.call ? (TASK_TOOLS[asks.call.name]?.label.replace(/ \(.*\)$/, '') ?? asks.call.name) : 'make a change')}`
  if (s.status === 'running') return step?.doing ? stepLabel(step.doing) : 'Thinking…'
  if (s.status === 'failed') return s.error ?? 'Something went wrong'
  if (s.status === 'interrupted') return 'The server restarted while it worked'
  return plainGist(s.lastOutput ?? '') || plainGist(s.instruction)
}

/** One subagent as a row: state, name, what it is about now, how long. `full`: the home's list, with when and what it took. */
function SubagentRow({ s, asks, full, onOpen }: { s: SubagentInfo; asks: PendingApproval | undefined; full?: boolean; onOpen: () => void }) {
  const gist = useGist(s, asks)
  const step = useStep(s.id)
  const running = s.status === 'running'
  const took = [running ? '' : longWhen(s.endedAt ?? s.createdAt), `${shortCount(running && step ? step.tokens : s.tokensIn + s.tokensOut)} tokens`, running ? '' : shortDuration(s.activeMs), s.by === 'user' ? 'started by you' : ''].filter(Boolean).join(' · ')
  return (
    <button type="button" className={`agt-sub-row ${full ? 'is-full' : ''} ${asks ? 'is-asking' : ''}`} data-subagent={s.id} onClick={onOpen} title={full ? undefined : gist}>
      <span className={`agt-tk-chip ${asks ? 'is-ask' : STATUS_TONE[s.status]}`}>
        {running && !asks && <span className="agt-sub-pulse" aria-hidden />}
        {asks ? 'Asks you' : SUBAGENT_STATUS_LABEL[s.status]}
      </span>
      <strong>{s.name}</strong>
      <span className="muted agt-sub-line">{gist}</span>
      {running && step && <Elapsed since={step.at - step.runMs} />}
      {full && <span className="muted agt-sub-took">{took}</span>}
    </button>
  )
}

const asksOf = (approvals: PendingApproval[], id: string) => approvals.find((a) => a.child?.id === id && a.kind === 'approval')
/** Working ones first (a question before the rest), then the finished, newest first. */
const byNow = (list: SubagentInfo[], approvals: PendingApproval[]) => {
  const rank = (s: SubagentInfo) => (asksOf(approvals, s.id) ? 0 : s.status === 'running' ? 1 : 2)
  return [...list].sort((a, b) => rank(a) - rank(b) || (rank(a) < 2 ? a.createdAt - b.createdAt : (b.endedAt ?? b.createdAt) - (a.endedAt ?? a.createdAt)))
}
const countWords = (list: SubagentInfo[], asks: number) => {
  const n = (st: SubagentInfo['status'][]) => list.filter((s) => st.includes(s.status)).length
  const working = n(['running'])
  return [asks && `${asks} ${asks === 1 ? 'asks' : 'ask'} you`, working - asks > 0 && `${working - asks} working`, n(['failed', 'interrupted']) && `${n(['failed', 'interrupted'])} failed`, n(['idle', 'stopped']) && `${n(['idle', 'stopped'])} done`].filter(Boolean).join(' · ')
}

/**
 * Above the message box, only about now: who works on what, who asks, and (as one line, with a ×)
 * what just finished. The rows, and the line, open the home. Gone with ×, or with your next
 * message once all have finished well: they stay in the home.
 */
export function SubagentCard({ thread, approvals, onDecide, onOpen, onError }: { thread: Thread; approvals: PendingApproval[]; onDecide: (callId: string, allow: boolean) => void; onOpen: (id: string | null) => void; onError: (e: string) => void }) {
  const phone = useIsMobile()
  const [folded, setFolded] = useState(false)
  const cards = approvals.filter((a) => a.child && a.kind === 'approval')
  const list = byNow((thread.subagents ?? []).filter((s) => s.status === 'running' || !s.dismissed), approvals)
  const active = cards.length > 0 || list.some((s) => s.status === 'running')
  // A new one, or a new question: worth unfolding for.
  const news = `${list.filter((s) => s.status === 'running').length}:${cards.length}`
  useEffect(() => setFolded(false), [news])
  if (!list.length) return null
  const asking = new Set(cards.map((c) => c.child!.id)).size
  const only = list.length === 1 ? list[0] : null
  const dismiss = () => dismissSubagents(thread.id).catch((e: Error) => onError(e.message))
  // With the keyboard up on a phone only the head is left (CSS): it then opens the home instead of folding.
  const head = () => (active && !document.documentElement.classList.contains('keyboard-open') ? setFolded((f) => !f) : onOpen(only?.id ?? null))
  return (
    <section className={`agt-sub-strip agt-sub-card-now ${phone ? 'is-phone' : ''} ${active ? 'is-active' : 'is-rest'} ${only ? 'is-one' : ''} ${asking ? 'has-ask' : ''}`} aria-label="Subagents">
      <div className="agt-sub-bar">
        <button type="button" className="agt-sub-head" {...(active ? { 'aria-expanded': !folded } : {})} onClick={head}>
          {active && (
            <span className="agt-chev" aria-hidden>
              {folded ? '▸' : '▾'}
            </span>
          )}
          <span className="agt-sub-title">{!active && only ? only.name : 'Subagents'}</span>
          <span className="muted agt-sub-count">· {countWords(list, asking)}</span>
        </button>
        {!active && (
          <button type="button" className="agt-icon agt-sub-x" onClick={dismiss} aria-label="Dismiss the finished subagents" title="Dismiss (they stay under the subagents button at the top)">
            <Icon name="close" size={16} />
          </button>
        )}
      </div>
      {active && !folded && (
        <div className="agt-sub-now">
          {/* A phone answers in the home, where the whole question fits; here its card stands for its row. */}
          {!phone && cards.map((p) => <ChildCard key={p.callId} p={p} onDecide={onDecide} />)}
          <ul className="agt-sub-list">
            {list.filter((s) => phone || !asksOf(approvals, s.id)).map((s) => (
              <li key={s.id}>
                <SubagentRow s={s} asks={asksOf(approvals, s.id)} onOpen={() => onOpen(s.id)} />
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  )
}

/** Says to a screen reader what started, finished or asks (never what ticks). Always in the page, so it is heard. */
export function SubagentNews({ thread, approvals }: { thread: Thread; approvals: PendingApproval[] }) {
  const [said, setSaid] = useState('')
  const before = useRef<{ thread: string; state: Map<string, string> } | null>(null)
  const list = thread.subagents
  useEffect(() => {
    const state = new Map((list ?? []).map((s) => [s.id, asksOf(approvals, s.id) ? 'asks' : s.status]))
    const old = before.current
    before.current = { thread: thread.id, state }
    if (!old || old.thread !== thread.id) return
    const words = (list ?? []).flatMap((s) => {
      const now = state.get(s.id)!
      if (old.state.get(s.id) === now) return []
      if (now === 'asks') return [`The subagent ${s.name} asks you something`]
      if (now === 'running') return old.state.get(s.id) === 'asks' ? [] : [`The subagent ${s.name} started`]
      return [`The subagent ${s.name} ${now === 'idle' ? 'finished' : now === 'stopped' ? 'was stopped' : 'failed'}`]
    })
    if (words.length) setSaid(words.join('. '))
  }, [thread.id, list, approvals])
  return (
    <span className="agt-sub-news" role="status">
      {said}
    </span>
  )
}

/** The top bar's button to a thread's subagents, there once it has any: how many work, or that one asks. */
export function SubagentsButton({ list, asks, open, onToggle }: { list: SubagentInfo[]; asks: number; open: boolean; onToggle: () => void }) {
  if (!list.length) return null
  const working = list.filter((s) => s.status === 'running').length
  const label = `Subagents: ${countWords(list, asks)}`
  return (
    <button type="button" className={`agt-icon agt-sub-btn ${asks ? 'is-ask' : working ? 'is-busy' : ''} ${open ? 'is-on' : ''}`} onClick={onToggle} aria-label={label} title={label} aria-haspopup="dialog" aria-expanded={open}>
      <svg viewBox="0 0 24 24" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden className="agt-svg">
        <circle cx="12" cy="6" r="3" />
        <circle cx="5.5" cy="18" r="2.5" />
        <circle cx="18.5" cy="18" r="2.5" />
        <path d="M12 9v3M5.5 15.5V12h13v3.5" />
      </svg>
      {working > 0 && <span className="agt-sub-n">{working}</span>}
    </button>
  )
}

// --- the home: all of them, one of them, or a new one ---------------------------------------------

/** What the home shows: the list (null), one by id, or giving a task to a new one. */
export type HomeView = { at: 'list' } | { at: 'one'; id: string } | { at: 'new' }

/** What a new one is given, by the form (src/apps/Agents.tsx starts it). */
export type GiveOptions = { model: string | null; chat: boolean; writeFiles: boolean }

type HomeProps = {
  thread: Thread | null
  view: HomeView
  onView: (v: HomeView) => void
  onClose: () => void
  approvals: PendingApproval[]
  onDecide: (callId: string, allow: boolean) => void
  onOpenThread: (id: string) => void
  /** The task is the message box's own text (and its files): what is typed here is there too, so nothing is lost. */
  task: string
  onTask: (t: string) => void
  files: string[]
  models: ModelInfo[]
  /** The model a new one runs on when none is picked, and whether Settings says so */
  usual: { model: string | null; set: boolean }
  /** There is a chat to give along */
  hasChat: boolean
  /** It could change files: a work folder, its tools on, not planning */
  canWrite: boolean
  planning: boolean
  onGive: (o: GiveOptions) => Promise<void>
}

/** All of a thread's subagents in one place: a sheet on a phone, a panel under the top bar elsewhere. */
export function SubagentsHome(props: HomeProps) {
  const { thread, view, onView, onClose, approvals } = props
  const phone = useIsMobile()
  const [error, setError] = useState<string | null>(null)
  const close = useRef(onClose)
  close.current = onClose
  const shut = useCallback(() => close.current(), [])
  const list = thread?.subagents ?? []
  const one = view.at === 'one' ? list.find((s) => s.id === view.id) : undefined
  // Gone (a rewind, or an old one let go): back to the list.
  useEffect(() => { if (view.at === 'one' && !one) onView({ at: 'list' }) }, [view, one, onView])
  useEffect(() => setError(null), [view.at, one?.id])
  const title = view.at === 'new' ? 'Give to a subagent' : (one?.name ?? 'Subagents')
  const head = (
    <div className="ash-head agt-home-head">
      {(view.at === 'new' || one) && (
        <button type="button" className="ash-back" onClick={() => onView({ at: 'list' })} aria-label="Back to all subagents">
          <Icon name="back" size={18} />
        </button>
      )}
      <span className="ash-title">{title}</span>
      {one?.status === 'running' && thread && (
        <button type="button" className="btn btn-small agt-home-stop" onClick={() => void stopSubagent(thread.id, one.id).catch((e: Error) => setError(e.message))}>
          Stop
        </button>
      )}
      <button type="button" className="agt-icon agt-home-x" onClick={onClose} aria-label="Close" title="Close (Esc)">
        <Icon name="close" size={16} />
      </button>
    </div>
  )
  const body = (
    <>
      {error && <p className="agt-home-error t-red copyable" role="alert">{error}</p>}
      {view.at === 'new' ? <GiveForm {...props} /> : one && thread ? <OneSubagent key={one.id} s={one} thread={thread} cards={approvals.filter((a) => a.child?.id === one.id && a.kind === 'approval')} onDecide={props.onDecide} onError={setError} /> : <SubagentList list={list} approvals={approvals} onView={onView} />}
    </>
  )
  const foot = one && thread ? <GoOn key={one.id} thread={thread} s={one} onOpenThread={(id) => (onClose(), props.onOpenThread(id))} onError={setError} /> : null
  if (phone)
    return (
      <BottomSheet label={title} onClose={shut} head={head} foot={foot} className="agt-home">
        {body}
      </BottomSheet>
    )
  return (
    <HomePanel label={title} onClose={shut} head={head} foot={foot}>
      {body}
    </HomePanel>
  )
}

/** The desktop's form of the home: over the conversation's right side, no taller than it. */
function HomePanel({ label, onClose, head, foot, children }: { label: string; onClose: () => void; head: ReactNode; foot: ReactNode; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  const [room, setRoom] = useState<number | null>(null)
  useLayoutEffect(() => {
    const at = box.current?.parentElement
    const pane = at?.parentElement
    if (!at || !pane) return
    const fit = () => setRoom(Math.max(180, pane.getBoundingClientRect().height - (at.getBoundingClientRect().top - pane.getBoundingClientRect().top) - 12))
    fit()
    const ro = new ResizeObserver(fit)
    ro.observe(pane)
    return () => ro.disconnect()
  }, [])
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    box.current?.focus({ preventScroll: true })
    return () => before?.isConnected ? before.focus({ preventScroll: true }) : undefined
  }, [])
  useEffect(() => {
    const over = '.agt-sub-pop, .dlg-modal, .ctx-menu, .amp, .ash, .ash-backdrop, .agt-sub-btn'
    const away = (e: PointerEvent) => !(e.target as Element | null)?.closest?.(over) && onClose()
    document.addEventListener('pointerdown', away)
    return () => document.removeEventListener('pointerdown', away)
  }, [onClose])
  return (
    <div
      ref={box}
      className="agt-sub-pop agt-home"
      role="dialog"
      aria-label={label}
      tabIndex={-1}
      style={room ? { maxHeight: `min(${room}px, 640px)` } : undefined}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.defaultPrevented) return
        e.preventDefault()
        e.stopPropagation()
        onClose()
      }}
    >
      {head}
      <div className="ash-body">{children}</div>
      {foot && <div className="ash-foot">{foot}</div>}
    </div>
  )
}

function SubagentList({ list, approvals, onView }: { list: SubagentInfo[]; approvals: PendingApproval[]; onView: (v: HomeView) => void }) {
  const all = byNow(list, approvals)
  const group = (title: string, some: SubagentInfo[]) =>
    some.length > 0 && (
      <section aria-label={title}>
        <h4 className="agt-home-group">{title}</h4>
        <ul className="agt-sub-list">
          {some.map((s) => (
            <li key={s.id}>
              <SubagentRow full s={s} asks={asksOf(approvals, s.id)} onOpen={() => onView({ at: 'one', id: s.id })} />
            </li>
          ))}
        </ul>
      </section>
    )
  return (
    <>
      <button type="button" className="agt-home-new" onClick={() => onView({ at: 'new' })}>
        <Icon name="plus" size={16} /> Give to a subagent…
      </button>
      {group('Working', all.filter((s) => s.status === 'running'))}
      {group('Earlier', all.filter((s) => s.status !== 'running'))}
      {!list.length && <p className="muted agt-home-help">Subagents are helpers that work on a task of their own beside this chat. None has worked here yet.</p>}
    </>
  )
}

/** One subagent's whole work, live while it works, with its questions on top. */
function OneSubagent({ s, thread, cards, onDecide, onError }: { s: SubagentInfo; thread: Thread; cards: PendingApproval[]; onDecide: (callId: string, allow: boolean) => void; onError: (e: string) => void }) {
  const [messages, setMessages] = useState<AgentMessage[] | null>(null)
  const [live, setLive] = useState<LiveReply | null>(null)
  const step = useStep(s.id)
  const calls = step?.toolCalls ?? s.toolCalls
  const end = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  const going = s.status === 'running'
  // One that failed has been looked at now: it need not stay above the message box.
  const unseen = !s.dismissed && (s.status === 'failed' || s.status === 'interrupted')
  useEffect(() => { if (unseen) void dismissSubagents(thread.id, s.id).catch(() => {}) }, [unseen, thread.id, s.id])
  useEffect(() => {
    const ctl = new AbortController()
    if (going)
      void followThread(
        s.id,
        (e: TurnEvent) => {
          setLive((l) => liveAfter(l, e))
          if (e.type === 'snapshot') setMessages(e.messages)
          else if (e.type === 'message') setMessages((m) => [...(m ?? []).filter((x) => x.id !== e.message.id), e.message])
        },
        ctl.signal,
        { page: WHOLE_LEAN },
      )
        .catch(() => setMessages((m) => m ?? []))
        .finally(() => !ctl.signal.aborted && (setLive(null), void getThread(s.id, WHOLE_LEAN).then((r) => setMessages(r.messages), () => setMessages((m) => m ?? []))))
    else getThread(s.id, WHOLE_LEAN).then((r) => setMessages(r.messages), (e: Error) => (onError(e.message), setMessages((m) => m ?? [])))
    return () => ctl.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.id, going])
  // At its latest words, and on with them, unless scrolled up to read.
  useEffect(() => {
    const box = end.current?.closest('.ash-body')
    if (!box) return
    const on = () => void (pinned.current = box.scrollHeight - box.scrollTop - box.clientHeight < 60)
    box.addEventListener('scroll', on, { passive: true })
    return () => box.removeEventListener('scroll', on)
  }, [])
  useEffect(() => {
    const box = end.current?.closest('.ash-body')
    if (box && pinned.current && !cards.length) box.scrollTop = box.scrollHeight
  }, [messages, live, cards.length])
  return (
    <div className="agt-sub-panel">
      {cards.map((p) => (
        <ChildCard key={p.callId} p={p} onDecide={onDecide} />
      ))}
      <p className="muted agt-sub-meta">
        <span className={`agt-tk-chip ${cards.length ? 'is-ask' : STATUS_TONE[s.status]}`}>{cards.length ? 'Asks you' : SUBAGENT_STATUS_LABEL[s.status]}</span> {s.by === 'user' ? 'Started by you' : 'Started by the agent'} · {s.model} · {s.tools.length ? s.tools.join(', ') : 'no tool groups'}
        {s.permission === 'plan' ? ' · only looks (Plan mode)' : s.writeFiles ? ' · may change files' : ''} · {shortCount(step?.tokens ?? s.tokensIn + s.tokensOut)} tokens · {calls} tool {calls === 1 ? 'call' : 'calls'}{going ? '' : ` · ${shortDuration(s.activeMs)}`}
      </p>
      <div className="agt-sub-transcript">
        <Transcript thread={s.id} messages={messages} live={live} model={s.model} asking={cards.length > 0} userLabel="From you" />
      </div>
      {s.error && <p className="t-red copyable">{s.error}</p>}
      <div ref={end} />
    </div>
  )
}

/** What is typed to a subagent and not sent yet, while the page is open: closing the home does not lose it. */
const unsent = new Map<string, string>()

/** Under one: a box to go on with it here, or its work as a chat of its own. */
function GoOn({ thread, s, onOpenThread, onError }: { thread: Thread; s: SubagentInfo; onOpenThread: (id: string) => void; onError: (e: string) => void }) {
  const [text, setText] = useState(unsent.get(s.id) ?? '')
  const [busy, setBusy] = useState(false)
  const going = s.status === 'running'
  const type = (t: string) => (setText(t), t ? unsent.set(s.id, t) : unsent.delete(s.id))
  const send = () => {
    const t = text.trim()
    if (!t || busy) return
    setBusy(true)
    messageSubagent(thread.id, s.id, t)
      .then(() => type(''), (e: Error) => onError(e.message))
      .finally(() => setBusy(false))
  }
  const openAsThread = () => {
    setBusy(true)
    getThread(s.id, { tail: 1, lean: true })
      .then((r) => branchThread(s.id, r.messages.at(-1)?.id ?? 0))
      .then((r) => onOpenThread(r.thread.id), (e: Error) => onError(e.message))
      .finally(() => setBusy(false))
  }
  return (
    <form
      className="agt-sub-say"
      onSubmit={(e) => {
        e.preventDefault()
        send()
      }}
    >
      <input value={text} onChange={(e) => type(e.target.value)} placeholder={going ? 'Tell it something' : 'Go on with it here'} aria-label={`Message ${s.name}`} maxLength={20_000} enterKeyHint="send" />
      <button type="submit" className="btn btn-small btn-primary" disabled={busy || !text.trim()}>
        Send
      </button>
      <p className="muted agt-sub-ways">
        {going ? 'It reads this at its next step.' : 'Its answer comes back to this chat.'}
        {!going && (
          <>
            {' '}
            <button type="button" className="agt-sub-link" disabled={busy} onClick={openAsThread}>
              Open as thread
            </button>{' '}
            makes a separate chat that goes its own way.
          </>
        )}
      </p>
    </form>
  )
}

/** Giving a task to a new subagent: the task, its model, whether it gets this chat along. */
function GiveForm({ thread, task, onTask, files, models, usual, hasChat, canWrite, planning, onGive }: HomeProps) {
  const [model, setModel] = useState<string | null>(null)
  const [chat, setChat] = useState(true)
  const [write, setWrite] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const box = useRef<HTMLTextAreaElement>(null)
  useEffect(() => { if (!box.current?.value) box.current?.focus({ preventScroll: true }) }, [])
  const give = () => {
    if (!task.trim() || busy) return
    setBusy(true)
    setError(null)
    onGive({ model, chat: hasChat && chat, writeFiles: canWrite && write }).catch((e: Error) => (setError(e.message), setBusy(false)))
  }
  return (
    <form
      className="agt-give"
      onSubmit={(e) => {
        e.preventDefault()
        give()
      }}
    >
      <p className="muted agt-home-help">It works on this beside the chat, with this chat’s tools{thread?.running ? ', while the agent goes on' : ''}. Its answer lands here when it is done.</p>
      <textarea
        ref={box}
        rows={4}
        value={task}
        onChange={(e) => onTask(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) (e.preventDefault(), give())
        }}
        placeholder="What should it do?"
        aria-label="The subagent’s task"
        maxLength={20_000}
      />
      {files.length > 0 && <p className="muted agt-home-help">Goes along: {files.join(', ')}</p>}
      <ul className="agt-give-options">
        <li>
          <span>Model</span>
          <ModelSelect models={models} value={model} automaticLabel={usual.set ? 'Usual for subagents' : 'This chat’s model'} automaticHint={usual.set ? 'As set in Settings → Agents → Models' : 'The one this chat runs on'} automatic={usual.model ?? undefined} onChange={setModel} label="Model for the subagent" />
        </li>
        {hasChat && (
          <li>
            <span>
              Include this chat
              <small className="muted">{chat ? 'It reads the latest part of it, to know what this is about' : 'It sees only the task'}</small>
            </span>
            <Toggle on={chat} onChange={setChat} label="Include this chat" />
          </li>
        )}
        {canWrite && (
          <li>
            <span>
              May change files
              <small className="muted">{write ? 'In the work folder, asking as this chat does' : 'It only reads in the work folder'}</small>
            </span>
            <Toggle on={write} onChange={setWrite} label="May change files in the work folder" />
          </li>
        )}
      </ul>
      {planning && <p className="muted agt-home-help">This chat is in Plan mode: the subagent can only look around, also after the plan.</p>}
      {error && <p className="t-red copyable agt-home-help" role="alert">{error}</p>}
      <button type="submit" className="btn btn-primary agt-give-go" disabled={busy || !task.trim()}>
        {busy ? 'Starting…' : 'Start'}
      </button>
    </form>
  )
}

const RUN_STATE: Record<ThreadTaskRun['status'], string> = { queued: 'Queued', running: 'Running', waiting: 'Needs you' }

/** One run of a task that continues this thread, opened: its questions, its work live. */
function TaskRunPanel({ id, onError }: { id: string; onError: (e: string) => void }) {
  const [run, setRun] = useState<TaskRunInfo | null>(null)
  const [messages, setMessages] = useState<AgentMessage[] | null>(null)
  const [live, setLive] = useState<LiveReply | null>(null)
  const [tick, setTick] = useState(0)
  useEffect(() => void getRun(id).then((r) => setRun(r.run), (e: Error) => onError(e.message)), [id, tick, onError])
  const thread = run?.threadId ?? null
  const going = run?.status === 'running'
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
        .finally(() => !ctl.signal.aborted && (setLive(null), setTick((n) => n + 1)))
    else getThread(thread, WHOLE_LEAN).then((r) => setMessages(r.messages), () => setMessages((m) => m ?? []))
    return () => ctl.abort()
  }, [thread, going])
  if (!run) return <p className="muted">Loading…</p>
  return (
    <div className="agt-sub-panel">
      {run.asks.map((a) => (
        <div key={a.index} className="agt-tool is-asking agt-sub-card">
          <p className="agt-ask-title">
            <span className="agt-tool-icon" aria-hidden>
              ?
            </span>
            <span className="agt-tool-label">{a.summary?.title ?? TASK_TOOLS[a.name]?.label ?? a.name}</span>
          </p>
          <dl className="agt-answers agt-ask-summary agt-tk-args">
            {[...(a.summary?.rows ?? []), ...askArgLines(a.arguments, 1500)].map(([k, v], i) => (
              <div key={i}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
          <p className="muted agt-ask-why">{a.reason}</p>
          <div className="agt-ask-actions">
            <button type="button" className="btn btn-small btn-primary" onClick={() => approveRun(run.id, a.index, true).then((r) => setRun(r), (e: Error) => onError(e.message))}>
              Allow
            </button>
            <button type="button" className="btn btn-small" onClick={() => approveRun(run.id, a.index, false).then((r) => setRun(r), (e: Error) => onError(e.message))}>
              Deny
            </button>
          </div>
        </div>
      ))}
      <div className="agt-sub-transcript">
        <Transcript thread={thread} messages={thread ? messages && messages.filter((m) => !(m.role === 'compact' && m.compact?.seed)) : []} live={live} model={run.model} />
      </div>
    </div>
  )
}

/** Runs of tasks that continue this thread, while they go: what they do, what they ask, Cancel. They land here when done. */
export function TaskRunStrip({ thread, onOpenRun, onError }: { thread: Thread; onOpenRun: (task: string, run: string) => void; onError: (e: string) => void }) {
  const runs = thread.taskRuns ?? []
  const [open, setOpen] = useState<string | null>(null)
  if (!runs.length) return null
  return (
    <section className="agt-sub-strip agt-task-strip" aria-label="Tasks running for this thread">
      <ul className="agt-sub-list">
        {runs.map((r) => (
          <li key={r.run}>
            <div className="agt-sub-row-wrap">
              <button type="button" className="agt-sub-row" aria-expanded={open === r.run} onClick={() => setOpen(open === r.run ? null : r.run)}>
                <span className={`agt-tk-chip ${r.status === 'waiting' ? 'is-ask' : 'is-busy'}`}>{RUN_STATE[r.status]}</span>
                <strong>Task: {r.title}</strong>
                <span className="muted agt-sub-line">
                  run #{r.number ?? '?'}
                  {r.asks ? ` · ${r.asks} ${r.asks === 1 ? 'question' : 'questions'} for you` : ''}
                </span>
              </button>
              <button type="button" className="btn btn-small" onClick={() => onOpenRun(r.task, r.run)}>
                Open
              </button>
              <button
                type="button"
                className="btn btn-small"
                onClick={async () => {
                  if (await ask({ title: `Cancel this run of “${r.title}”?`, body: 'What it finished stays in its transcript; nothing lands in the thread.', confirm: 'Cancel run' })) cancelRun(r.run).catch((e: Error) => onError(e.message))
                }}
              >
                Cancel
              </button>
            </div>
            {open === r.run && <TaskRunPanel id={r.run} onError={onError} />}
          </li>
        ))}
      </ul>
    </section>
  )
}
