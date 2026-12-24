// What an Agents conversation shows while it is being read: a quiet outline while a thread opens
// (never the new-thread screen), what went wrong with Retry, the row above the oldest message on
// screen, and the full text of a step or a thought that came short (src/data/agentWindows.ts).

import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { isDropped, type AgentMessage, type ToolCall } from '../data/agents'
import { isShort, wholeMessage } from '../data/agentWindows'
import './AgentsThreadLoading.css'

/** Shown only after this long, so a quick answer doesn't flash it. */
const SHOW_AFTER = 150
/** When to say that it takes long. */
const SLOW_AFTER = 8000

/** Why something could not be read, in plain words. */
export function whyNot(e: Error): string {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return 'You are offline.'
  if (isDropped(e)) return 'The server could not be reached.'
  return /no such thread/i.test(e.message) ? 'This thread is not there any more.' : `${e.message.replace(/[.\s]+$/, '')}.`
}

/** Runs `retry` once the browser is back online, while something is wrong. */
export function useBackOnline(wrong: boolean, retry: () => void) {
  useEffect(() => {
    if (!wrong) return
    window.addEventListener('online', retry)
    return () => window.removeEventListener('online', retry)
  }, [wrong, retry])
}

/** In place of the messages while a thread opens. */
export function ThreadOpening({ error, onRetry }: { error: Error | null; onRetry: () => void }) {
  const [stage, setStage] = useState<'wait' | 'show' | 'slow'>('wait')
  useEffect(() => {
    const show = setTimeout(() => setStage('show'), SHOW_AFTER)
    const slow = setTimeout(() => setStage('slow'), SLOW_AFTER)
    return () => (clearTimeout(show), clearTimeout(slow))
  }, [])
  if (error)
    return (
      <div className="agt-opening is-failed" role="alert">
        <p className="agt-opening-title">This thread could not be opened</p>
        <p className="muted">{whyNot(error)} What you type below is kept.</p>
        <button type="button" className="btn" onClick={onRetry}>
          Retry
        </button>
      </div>
    )
  return (
    <div className="agt-opening">
      <p className={stage === 'slow' ? 'agt-opening-slow muted' : 'agt-sr'} role="status">
        {stage === 'wait' ? '' : stage === 'show' ? 'Opening the thread…' : 'This takes longer than usual: the connection is slow.'}
      </p>
      {stage === 'slow' && (
        <button type="button" className="btn btn-small" onClick={onRetry}>
          Try again
        </button>
      )}
      {stage !== 'wait' && (
        <div className="agt-skeleton" aria-hidden>
          <span className="is-mine" />
          <span />
          <span />
          <span className="is-short" />
          <span className="is-mine is-short" />
          <span />
          <span />
          <span className="is-short" />
        </div>
      )}
    </div>
  )
}

/** Under a thread shown as it was earlier this session, when reading it again failed. */
export function NotRefreshed({ error, onRetry }: { error: Error; onRetry: () => void }) {
  return (
    <div className="agt-notfresh" role="status">
      <span className="muted">Shown as it was when you last had it open. {whyNot(error)}</span>
      <button type="button" className="btn btn-small" onClick={onRetry}>
        Retry
      </button>
    </div>
  )
}

/** Above the oldest message on screen while there are earlier ones: they come by themselves, or with this. */
export function OlderRow({ state, onLoad }: { state: 'idle' | 'busy' | 'failed'; onLoad: () => void }) {
  return (
    <div className="agt-older">
      {state === 'failed' && (
        <span className="muted" role="status">
          Earlier messages could not be loaded.
        </span>
      )}
      {/* Not `disabled` while it loads: that would take the keyboard's focus away. */}
      <button type="button" className="btn btn-small" onClick={onLoad} aria-disabled={state === 'busy' || undefined} aria-busy={state === 'busy' || undefined}>
        {state === 'busy' ? 'Loading earlier messages…' : state === 'failed' ? 'Retry' : 'Earlier messages'}
      </button>
    </div>
  )
}

/** The full text of messages that came short, read when it is opened. `load`: null when nothing is missing. */
function useWhole<T>(load: (() => Promise<T>) | null) {
  const [got, setGot] = useState<T | null>(null)
  const [state, setState] = useState<'idle' | 'busy' | 'failed'>('idle')
  const read = useCallback(() => {
    if (!load || got || state === 'busy') return
    setState('busy')
    load().then(
      (v) => (setGot(() => v), setState('idle')),
      () => setState('failed'),
    )
  }, [load, got, state])
  return { got, state, read, missing: !!load && !got }
}
export type WholeCall = { call: ToolCall; result?: string }
/** A step in full, for its card: null when neither its call nor its result came short. */
export const wholeCall = (thread: string | null, m: AgentMessage, index: number, result: AgentMessage | undefined): (() => Promise<WholeCall>) | null =>
  thread && (m.toolCalls?.[index]?.cut || isShort(result))
    ? async () => {
        const [asked, answered] = await Promise.all([wholeMessage(thread, m), result ? wholeMessage(thread, result) : undefined])
        return { call: asked.toolCalls?.[index] ?? m.toolCalls![index], result: answered?.content }
      }
    : null
export const useWholeCall = (load: (() => Promise<WholeCall>) | null) => useWhole(load)
/** A message's thoughts in full. */
export const wholeThoughts = (thread: string | null, m: AgentMessage): (() => Promise<string>) | null => (thread && m.cut?.words ? () => wholeMessage(thread, m).then((x) => x.thinking ?? '') : null)
export const useWholeText = (load: (() => Promise<string>) | null) => useWhole(load)

/** What an opened card says until its full text is in; the text itself once it is. */
export function WholeText({ of, children }: { of: { missing: boolean; state: 'idle' | 'busy' | 'failed'; read: () => void }; children: ReactNode }) {
  if (!of.missing) return children
  return (
    <p className="muted agt-whole" role="status">
      {of.state === 'failed' ? 'The rest could not be loaded. ' : 'Loading…'}
      {of.state === 'failed' && (
        <button type="button" className="btn btn-small" onClick={of.read}>
          Retry
        </button>
      )}
    </p>
  )
}
