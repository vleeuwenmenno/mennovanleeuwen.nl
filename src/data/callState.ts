import { useSyncExternalStore } from 'react'

// The voice call this page is in, for whatever shows it (src/apps/AgentsCall.tsx). One at most, and it
// belongs to the page, not to the conversation on screen: another thread can be looked at meanwhile.
// The call itself (src/data/voiceCall.ts, with the voice detection) only loads when one starts.

/** `working`: the answer has begun or a tool runs, but there is nothing to hear; `card`: something waits for a tap. */
export type CallPhase = 'connecting' | 'listening' | 'hearing' | 'thinking' | 'speaking' | 'card' | 'ended'
export type CallView = {
  thread: string
  title: string
  phase: CallPhase
  muted: boolean
  /** What is being said now: by you, or by the voice */
  words: { by: 'you' | 'voice'; text: string } | null
  /** Why it ended, or what went wrong in it */
  note: string | null
  /** Seconds until it ends by itself for silence */
  warn: number | null
  /** Since when it is connected (ms) */
  since: number | null
  /** Counts the turns that began: the conversation follows each */
  turns: number
}

let view: CallView | null = null
const listeners = new Set<() => void>()
export const callNow = () => view
export function setCall(next: CallView | null | ((v: CallView) => CallView)) {
  const v = typeof next === 'function' ? (view ? next(view) : null) : next
  if (v === view) return
  view = v
  for (const l of [...listeners]) l()
}
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l))
export const useCall = () => useSyncExternalStore(subscribe, callNow, () => null)

type Controls = { hangUp: () => void; mute: (on: boolean) => void; hold: (on: boolean) => void; stay: () => void }
let controls: Controls | null = null
export const setControls = (c: Controls | null) => void (controls = c)
export const callControls = {
  hangUp: () => (controls ? controls.hangUp() : setCall(null)),
  mute: (on: boolean) => controls?.mute(on),
  /** Dictation has the microphone for a moment: the call doesn't listen. */
  hold: (on: boolean) => controls?.hold(on),
  stay: () => controls?.stay(),
}

/** In a call, connecting included (a note of one that ended does not count). */
export const inCall = (v = view) => !!v && v.phase !== 'ended'

/** Starts a call. To be called from a tap or a key press: only then may the page make sound. */
export function startCall(thread: string, title: string) {
  if (inCall()) return
  const was = view
  setCall({ thread, title, phase: 'connecting', muted: false, words: null, note: null, warn: null, since: null, turns: was?.turns ?? 0 })
  // Made here, in the tap itself: what is made later may stay silent on a phone.
  let sound: AudioContext
  try {
    sound = new AudioContext({ latencyHint: 'interactive' })
    void sound.resume()
  } catch {
    return setCall((v) => ({ ...v, phase: 'ended', note: 'This browser cannot make calls.' }))
  }
  void import('./voiceCall').then(
    (m) => m.runCall(sound, thread),
    () => {
      void sound.close().catch(() => {})
      setCall((v) => ({ ...v, phase: 'ended', note: 'The call could not be loaded. Check the connection and try again.' }))
    },
  )
}
