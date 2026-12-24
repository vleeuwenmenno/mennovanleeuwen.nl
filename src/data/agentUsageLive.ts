import { useSyncExternalStore } from 'react'
import { getAccount, subscribeAccount, type Account } from '../os/account'
import { getOllamaPlan, getSpend } from './agentSpend'
import type { Spend } from './agentStats'
import { NO_NUMBERS, nextReset, type Connected, type UsageNumbers } from './agentUsage'

// The numbers behind the Agents page's account menu (src/data/agentUsage.ts), in this tab's memory
// only. They belong to the account and its keys: any change of those forgets them.

/** Asked at most this often, which is also how long the server keeps Ollama's answer. */
const EVERY = 60_000

export type LiveUsage = UsageNumbers & { /** Being asked for now */ busy: boolean }
const EMPTY: LiveUsage = { ...NO_NUMBERS, busy: false }
let live = EMPTY
let askedAt = -Infinity
/** Counts up when the numbers are forgotten: an answer to an earlier question is dropped. */
let turn = 0
let later: ReturnType<typeof setTimeout> | undefined
let resetTimer: ReturnType<typeof setTimeout> | undefined
const listeners = new Set<() => void>()

function set(next: LiveUsage) {
  live = next
  // A window that resets while it is on show stops showing its old percentage.
  clearTimeout(resetTimer)
  const at = nextReset(live)
  if (at !== null && at - Date.now() < 86400_000) resetTimer = setTimeout(() => set({ ...live }), at - Date.now() + 500)
  listeners.forEach((l) => l())
}

export function connectedOf({ status, integrations: i }: Account): Connected {
  const on = status === 'user'
  return { claude: on && !!i.claude, claudeCredit: on && !!i.claudeCredit, chatgpt: on && !!i.chatgpt, openai: on && !!i.openaiKey, ollama: on && !!i.ollama }
}

let account = getAccount()
subscribeAccount(() => {
  if (getAccount() === account) return
  account = getAccount()
  turn++
  askedAt = -Infinity
  clearTimeout(later)
  later = undefined
  set(EMPTY)
})

/** Asks again, unless that was under a minute ago; `soon`: then once the minute is over. Never throws. */
export function refreshUsage(soon = false) {
  const on = connectedOf(getAccount())
  const paid = on.claude || on.chatgpt || on.openai
  if (!paid && !on.ollama) return
  const wait = askedAt + EVERY - performance.now()
  if (wait > 0) {
    if (soon) later ??= setTimeout(() => ((later = undefined), refreshUsage()), wait + 50)
    return
  }
  clearTimeout(later)
  later = undefined
  askedAt = performance.now()
  const mine = turn
  const put = (patch: Partial<LiveUsage>) => mine === turn && set({ ...live, ...patch })
  put({ busy: true })
  // Apart, so a slow Ollama holds up nothing else. What was known stays when no answer comes.
  void Promise.all([
    paid && getSpend().then((spend) => put({ spend, spendFailed: false }), () => put({ spendFailed: true })),
    on.ollama && getOllamaPlan().then((plan) => (plan.error ? put({ ollamaFailed: true }) : put({ ollama: plan, ollamaFailed: false })), () => put({ ollamaFailed: true })),
  ]).then(() => put({ busy: false }))
}

/** What the provider cards read or saved themselves (a new balance, say), so the menu agrees at once. */
export const noteSpend = (spend: Spend) => set({ ...live, spend, spendFailed: false })

export const getUsage = () => live
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l))
export const useUsage = () => useSyncExternalStore(subscribe, getUsage)
