import { signedIn, subscribeAccount } from './account'
import { applyChange, receive, setAccountList } from './notify'
import { calendarChangedElsewhere } from '../data/calendar'
import { mailChangedElsewhere } from '../data/mail'
import { pullAll } from './synced'
import { TASKS_EVENT } from '../data/agentTasks'
import { accountGuard, TAB_ACCOUNT } from './accountSpace'

// The live line to the server's notification hub (server/notifier.ts) while signed in: new
// notifications for the account (a pop-up when this page is in view), and other pages reading or
// clearing them. The page also tells the hub whether it is in view, with a heartbeat: when no page
// is, the hub pushes to the account's devices instead (server/webpush.ts).

const PAGE = crypto.randomUUID()
const HEARTBEAT_MS = 30_000
let stream: EventSource | null = null
let beat: ReturnType<typeof setInterval> | null = null

const inView = () => document.visibilityState === 'visible'

// The device's time zone goes along only after someone used this page (opened it, brought it back,
// touched it): a screen left on at home must not say where you are. The morning check-in counts its
// time in that zone (server/agentCheckin.ts).
let used = true
const onUse = () => void (used = true)
const USE = ['pointerdown', 'keydown'] as const

/** Whether this page is in view. keepalive, so going out of view still arrives as the page sleeps. */
function presence() {
  if (!stream) return
  const zone = used && inView() ? Intl.DateTimeFormat().resolvedOptions().timeZone : undefined
  if (zone) used = false
  void fetch('/api/notifications/presence', { method: 'POST', keepalive: true, credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ page: PAGE, visible: inView(), ...(zone ? { timeZone: zone } : {}) }) }).catch(() => {})
}
const onVisibility = () => {
  if (inView()) used = true
  presence()
}

function connect() {
  if (stream) return
  // A stream can't carry the header: it says whose page this is in its address (server/api.ts).
  if (!accountGuard()) return
  stream = new EventSource(`/api/notifications/stream?page=${PAGE}&holds=${TAB_ACCOUNT}`, { withCredentials: true })
  // Each (re)connection: the list again, for anything missed while away, and where this page stands.
  stream.addEventListener('hello', () => {
    void setAccountList(true)
    presence()
  })
  stream.addEventListener('notice', (e) => {
    const { entry, popup } = JSON.parse((e as MessageEvent).data)
    receive(entry, popup)
  })
  for (const kind of ['read', 'remove', 'clear'] as const) stream.addEventListener(kind, (e) => applyChange(kind, JSON.parse((e as MessageEvent).data)))
  // An event added, changed or deleted anywhere (an agent did it, or another device): views of
  // the calendar fetch again.
  stream.addEventListener('calendar', () => calendarChangedElsewhere())
  // New mail, or mail changed elsewhere (server/jmap.ts): Mail windows fetch again.
  stream.addEventListener('mail', (e) => mailChangedElsewhere(JSON.parse((e as MessageEvent).data)))
  // Synced state the server changed itself (an agent made or linked a note): load it now, not at the next poll.
  stream.addEventListener('state', () => void pullAll())
  // An agent task or run changed (server/agentTasks.ts): the Tasks tab and its badge look again.
  stream.addEventListener('tasks', (e) => window.dispatchEvent(new CustomEvent(TASKS_EVENT, { detail: JSON.parse((e as MessageEvent).data) })))
  document.addEventListener('visibilitychange', onVisibility)
  for (const type of USE) window.addEventListener(type, onUse, { capture: true, passive: true })
  beat = setInterval(() => inView() && presence(), HEARTBEAT_MS)
}

function disconnect() {
  stream?.close()
  stream = null
  if (beat) clearInterval(beat)
  beat = null
  document.removeEventListener('visibilitychange', onVisibility)
  for (const type of USE) window.removeEventListener(type, onUse, { capture: true })
}

let started = false

/** Follows sign-in: the account's list and stream when signed in, this browser's list otherwise. */
export function startNotifyStream() {
  if (started) return
  started = true
  let was: boolean | null = null
  const sync = () => {
    const now = signedIn()
    if (now === was) return
    was = now
    if (now) connect()
    else (disconnect(), void setAccountList(false))
  }
  sync()
  subscribeAccount(sync)
}
