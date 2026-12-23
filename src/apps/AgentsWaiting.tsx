// The line under a conversation that says what its turn is doing now (src/data/agentSteps.ts
// waitingFor): writing a script, running a step, waiting for you or for the model. It counts its own
// seconds and hears about the call being written by itself, so the messages above don't render again.

import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { waitedText, waitingFor, type CallWriting, type Wait } from '../data/agentSteps'
import './AgentsWaiting.css'

/** The call a turn is writing, kept outside React's state: it changes a few times a second. */
export type WritingNow = { get: () => CallWriting | null; set: (w: CallWriting | null) => void; subscribe: (fn: () => void) => () => void }
export function writingNow(): WritingNow {
  let now: CallWriting | null = null
  const heard = new Set<() => void>()
  return {
    get: () => now,
    set: (w) => {
      if (w === now) return
      now = w
      for (const fn of heard) fn()
    },
    subscribe: (fn) => (heard.add(fn), () => void heard.delete(fn)),
  }
}
export const useWriting = (w: WritingNow) => useSyncExternalStore(w.subscribe, w.get)

/** `ahead`: how far the server's clock is ahead of this one, to count from when the wait really began (a turn joined later). */
export function WaitingLine({ wait, ahead }: { wait: Wait; ahead?: number | null }) {
  const began = useRef<{ id: string; at: number } | null>(null)
  if (began.current?.id !== wait.id) {
    const joined = !began.current && wait.since && typeof ahead === 'number'
    began.current = { id: wait.id, at: joined ? Math.min(Date.now(), wait.since! - ahead!) : Date.now() }
  }
  const [, tick] = useState(0)
  useEffect(() => {
    if (!wait.timed) return
    const t = setInterval(() => tick((n) => n + 1), 1000)
    return () => clearInterval(t)
  }, [wait.timed, wait.id])
  const amount = wait.amount || (wait.timed ? waitedText(Date.now() - began.current.at) : '')
  return (
    <p className="agt-wait agt-waiting muted" role="status">
      <span className="agt-waiting-text">{wait.text}</span>
      {/* Not read out: it changes every second, or faster. */}
      {amount && (
        <span className="agt-waiting-amount" aria-hidden>
          {amount}
        </span>
      )}
    </p>
  )
}

/** The line for a turn whose call being written comes from `writing`. */
export function TurnWaiting({ writing, ahead, ...o }: Omit<Parameters<typeof waitingFor>[0], 'writing'> & { writing: WritingNow; ahead?: number | null }) {
  return <WaitingLine wait={waitingFor({ ...o, writing: useWriting(writing) })} ahead={ahead} />
}
