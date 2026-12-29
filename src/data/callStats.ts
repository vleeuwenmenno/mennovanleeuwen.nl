// How fast a voice call answers: what is measured per spoken answer and per call (server/agentCall.ts
// keeps it in agent_calls, numbers only), and how the thread's stats show it (the window's Stats tab
// and /stats in the terminal).
//
// Every number is a duration on one clock. The page measures what the user goes through: from the
// end of their last word to the first sound out of the speaker, and how long sound waited to be
// played. The server measures its own steps. The network is what is left of the page's total when the
// server's time and the page's own waiting are taken off it; no time of day is ever compared.

import { duration } from './agentStats.ts'

/** One spoken answer, in milliseconds. The parts add up to `total`. */
export type CallTiming = {
  /** The message it answers aloud (the reply its first sentence is in) */
  message: number | null
  /** From the last word to the first sound of the answer, as heard at the page */
  total: number
  /** The silence that ended the turn */
  pause: number
  /** Writing it down, as far as that took longer than the pause (it starts during it) */
  hearing: number
  /** From then until the model was asked (saving the message, the prompt) */
  prepare: number
  /** Rounds with tools before the one that spoke */
  tools: number
  /** The model until its first token, and from there to its first whole sentence */
  token: number
  sentence: number
  /** The voice until its first sound */
  voice: number
  /** Both ways */
  network: number
  /** The first sound waiting in the page to be played */
  buffer: number
  /** Not a part: how long writing it down took in all */
  transcribed: number
  /** Not a part: "One moment…" was heard first, this long after the last word */
  filler?: number
}
export const PARTS = ['pause', 'hearing', 'prepare', 'tools', 'token', 'sentence', 'voice', 'network', 'buffer'] as const
export const PART_NAMES: Record<(typeof PARTS)[number], string> = {
  pause: 'Pause',
  hearing: 'Writing it down',
  prepare: 'Preparing',
  tools: 'Tools',
  token: 'First token',
  sentence: 'First sentence',
  voice: 'Voice',
  network: 'Network',
  buffer: 'Buffer',
}

/** One call. `cuts`: from the first voiced frame of an interruption to silence; `stops`: until it was sure. */
export type CallNumbers = {
  answers: CallTiming[]
  cuts: number[]
  stops: number[]
  /** The voice went quiet for a noise and came back */
  falseAlarms: number
  /** It stopped for a sound in which nothing was said */
  nothing: number
  rtt: number[]
  /** Playback ran dry in the middle of a sentence, for how long each time */
  stalls: number[]
}
export type CallRecord = CallNumbers & { id: string; at: number; ms: number }
/** In ThreadStats: this thread's calls, and all of the account's (the latest, newest first). */
export type VoiceStats = { calls: CallRecord[]; all: CallRecord[] }

/** The value below which `p` (0 to 1) of them are; null for none. */
export function percentile(list: readonly number[], p: number): number | null {
  if (!list.length) return null
  const s = [...list].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))]
}

const both = (list: readonly number[]) => (list.length ? `${duration(percentile(list, 0.5))} · 95%: ${duration(percentile(list, 0.95))}` : '—')
const times = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** A set of calls in lines: the time to the first sound, its parts, interruptions and the connection. */
export function callLines(calls: readonly CallNumbers[]): [string, string][] {
  const answers = calls.flatMap((c) => c.answers)
  const flat = (k: 'cuts' | 'stops' | 'rtt' | 'stalls') => calls.flatMap((c) => c[k])
  const plain = answers.filter((a) => !a.tools)
  const used = PARTS.filter((p) => answers.some((a) => a[p] > 0))
  const cuts = flat('cuts')
  const stalls = flat('stalls')
  const alarms = calls.reduce((n, c) => n + c.falseAlarms, 0)
  const nothing = calls.reduce((n, c) => n + c.nothing, 0)
  return [
    ['Last word to first sound', `median ${both(answers.map((a) => a.total))} (${times(answers.length, 'answer')})`],
    ...(plain.length && plain.length < answers.length ? [['Without tools', `median ${both(plain.map((a) => a.total))} (${times(plain.length, 'answer')})`] as [string, string]] : []),
    ...(answers.length ? [['Without the network', `median ${both(answers.map((a) => a.total - a.network))}`] as [string, string]] : []),
    ...used.map((p): [string, string] => [PART_NAMES[p], `median ${both(answers.map((a) => a[p]))}`]),
    ['Interruptions', cuts.length ? `${cuts.length}, silent after median ${both(cuts)}` : '0'],
    ['False alarms', `${alarms}${nothing ? `, and ${times(nothing, 'stop')} for a sound without words` : ''}`],
    ['Round trip', `median ${both(flat('rtt'))}`],
    ['Stalls', stalls.length ? `${stalls.length}, ${duration(stalls.reduce((a, b) => a + b, 0))} in all` : '0'],
  ]
}

/** One answer on a line: "1.4s to the first sound: pause 500ms · first token 420ms · …". */
export function answerLine(a: CallTiming): string {
  const parts = PARTS.filter((p) => a[p] >= 1).map((p) => `${PART_NAMES[p].toLowerCase()} ${duration(a[p])}`)
  return `${duration(a.total)} from last word to first sound: ${parts.join(' · ')}${a.filler ? ` · “one moment” after ${duration(a.filler)}` : ''}`
}
