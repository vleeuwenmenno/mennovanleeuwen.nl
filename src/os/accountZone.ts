import { useSyncExternalStore } from 'react'
import { countTasksZone, moveTasksZone, TASKS_EVENT } from '../data/agentTasks'
import { checkZone, DEFAULT_ACCOUNT_ZONE, knownZone, normalizeAccountZone, sameZone, TIMEZONE_KEY, zonePlace, type AccountZone, type ZonePair } from '../data/timeZone'
import { signedIn, subscribeAccount } from './account'
import { localPref } from './localPref'
import { notify } from './notify'
import { notifyPrefs } from './notifyPrefs'
import { getSyncedHydration, onSyncedHydration, synced } from './synced'

// The account's time zone (src/data/timeZone.ts) in the browser, and the question when this device
// is in another one: "You seem to be in Tokyo", a notice in the corner (TimeZoneNotice.tsx).
//
// The first signed-in desktop gives the account its zone without asking. Neither that nor the
// question happens before the account's state really came in from the server. The question needs
// someone at the page (a touch, a click, a key, coming back to it) in the last minute: a screen
// left on at home stays quiet while you are abroad. It goes away by itself when another tab or
// device settles it, and only the desktop asks (startZoneWatch, src/os/Shell.tsx): not a game's
// page, the Agents page or an artifact's own.

export const accountZone = synced<AccountZone>(TIMEZONE_KEY, DEFAULT_ACCOUNT_ZONE, { normalize: normalizeAccountZone, yieldWhenNew: true })

/** This browser's zone as it says it, read again each time: a laptop wakes up in another country. */
export const deviceZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'

/** The zone a new agent task starts with: the account's, else this device's. */
export const newTaskZone = () => accountZone.get().zone ?? deviceZone()

/** The account's zone when its clocks differ from this device's, for what shows both (the Calendar). */
export function useOtherZone(): string | null {
  const { zone } = accountZone.use()
  const device = knownZone(deviceZone())
  return zone && device && !sameZone(zone, device) ? zone : null
}

// "Keep": remembered in this browser for that pair of zones, until it is back in the account's.
const kept = localPref<ZonePair | null>(
  'mvlos.timezone-kept',
  (raw) => {
    try {
      const v = raw ? (JSON.parse(raw) as Partial<ZonePair>) : null
      return typeof v?.device === 'string' && typeof v.account === 'string' ? { device: v.device, account: v.account } : null
    } catch {
      return null
    }
  },
  undefined,
  { account: true },
)

/** Says no to the question for this device's zone as long as the account is on `account`. */
export const keepZone = (pair: ZonePair) => kept.set(pair)

/** What the notice asks: the two zones, and how many scheduled agent tasks run by the account's. */
export type ZoneQuestion = ZonePair & { tasks: number }

let question: ZoneQuestion | null = null
/** Closed without an answer: not again on this page for these zones. */
let closed: ZonePair | null = null
const listeners = new Set<() => void>()
const show = (q: ZoneQuestion | null) => {
  if (question === q) return
  question = q
  listeners.forEach((l) => l())
}
export const useZoneQuestion = () =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => void listeners.delete(l)
    },
    () => question,
  )

export function closeZoneQuestion() {
  if (question) closed = { device: question.device, account: question.account }
  show(null)
}

/**
 * Puts the account on another zone, with its scheduled agent tasks when `tasks`. The tasks go first:
 * when that fails nothing has changed, and the error says so to whoever asked. Moving them again
 * after an answer that got lost finds none left and is no harm.
 */
export async function switchAccountZone(to: string, tasks: boolean) {
  const from = accountZone.get().zone
  const moved = tasks && from ? await moveTasksZone(from, to) : 0
  accountZone.set((s) => ({ ...s, zone: to }))
  if (moved) notify({ title: `Your account is on ${zonePlace(to)} time`, body: `${moved} scheduled agent task${moved === 1 ? '' : 's'} moved along.` })
}

const USED_MS = 60_000
const THROTTLE_MS = 5000
let lastUse = -Infinity
let lastCheck = -Infinity
/** The pair whose tasks are being counted, so one question is worked out at a time. */
let counting = false

function check() {
  const now = Date.now()
  lastCheck = now
  clearTimeout(later)
  later = undefined
  const visible = document.visibilityState === 'visible'
  const answer = checkZone({
    loaded: signedIn() && getSyncedHydration() !== null,
    device: deviceZone(),
    stored: accountZone.get(),
    // One that shows already stays, also when nobody touches the page for a while. Do not disturb holds a new one back.
    used: !!question || (visible && now - lastUse < USED_MS && notifyPrefs().popups),
    settled: [kept.get(), closed].filter((p) => p !== null),
  })
  if (answer.do === 'adopt') accountZone.set((s) => ({ ...s, zone: answer.zone }))
  if (answer.do === 'nothing' && answer.home) {
    closed = null
    if (kept.get()) kept.set(null)
  }
  if (answer.do !== 'ask') return show(null)
  const { pair } = answer
  if (question && question.device === pair.device && question.account === pair.account) return
  // Other zones than the ones on screen: that question is over; the new one waits for someone at the page.
  if (question) {
    show(null)
    return check()
  }
  void ask(pair)
}

/** Shows the question once the server said how many tasks it is about. Without an answer from it, a later look tries again. */
async function ask(pair: ZonePair) {
  if (counting) return
  counting = true
  try {
    const tasks = await countTasksZone(pair.account, pair.device)
    const again = checkZone({ loaded: signedIn(), device: deviceZone(), stored: accountZone.get(), used: true, settled: [kept.get(), closed].filter((p) => p !== null) })
    if (again.do === 'ask' && again.pair.device === pair.device && again.pair.account === pair.account) show({ ...pair, tasks })
  } catch {
    // Offline, or the server is away: nothing could be changed either. Use of the page looks again in a minute.
    lastCheck = Date.now() + USED_MS - THROTTLE_MS
  } finally {
    counting = false
  }
}

/** A task made, paused or removed while the question is up: its number follows. */
async function recount() {
  const q = question
  if (!q) return
  const tasks = await countTasksZone(q.account, q.device).catch(() => q.tasks)
  if (question === q && tasks !== q.tasks) show({ ...q, tasks })
}

/** Looks at most every few seconds; a use in between is looked at when that is over (one click may be all there is). */
let later: ReturnType<typeof setTimeout> | undefined
const onUse = () => {
  lastUse = Date.now()
  const wait = lastCheck + THROTTLE_MS - lastUse
  if (wait <= 0) check()
  else later ??= setTimeout(check, wait)
}
const onVisibility = () => {
  if (document.visibilityState !== 'visible') return
  lastUse = Date.now()
  check()
}

/** Follows this device's zone and the account's while the desktop is open. Answers how to stop. */
export function startZoneWatch(): () => void {
  const off = [onSyncedHydration(check), accountZone.subscribe(check), kept.subscribe(check), subscribeAccount(check)]
  document.addEventListener('visibilitychange', onVisibility)
  window.addEventListener(TASKS_EVENT, recount)
  for (const type of ['pointerdown', 'keydown'] as const) window.addEventListener(type, onUse, { capture: true, passive: true })
  return () => {
    off.forEach((f) => f())
    clearTimeout(later)
    later = undefined
    document.removeEventListener('visibilitychange', onVisibility)
    window.removeEventListener(TASKS_EVENT, recount)
    for (const type of ['pointerdown', 'keydown'] as const) window.removeEventListener(type, onUse, { capture: true })
    show(null)
  }
}
