import { getAccount } from '../os/account'
import { getMessage, type AgentMessage, type Older, type Page, type Thread } from './agents'
import { ASSISTANT_DELETED, ASSISTANT_FRESH } from './assistant'
import { lastAnswered } from './modelSwitch'

// Threads read a part at a time (server/agentWindows.ts): the windows the app asks for, how a
// newer one goes over what is on screen, the full text of a message that came short, and the last
// window of the threads opened this session, shown at once when you come back to one.
//
// All of it stays in memory, never in the browser's storage (a thread can have bank data in it),
// within a limit, and goes when the account signs out or another one signs in.

/** What a thread opens with: its latest turns. */
export const OPEN_PAGE: Page = { tail: 30, lean: true }
/** One step further back. */
export const OLDER_PAGE: Page = { tail: 60, lean: true }
/** The turn going now, to join it: what came before is on screen already. */
export const TURN_PAGE: Page = { tail: 1, lean: true }
/** Every message, with its long texts short. */
export const WHOLE_LEAN: Page = { lean: true }

/**
 * A reload's latest window laid over what is on screen: older messages already read stay, as long
 * as the two meet (`kept`). Else what came stands on its own. An id alone is no proof that they
 * meet: after a rewind on another device new messages can have the ids of the ones that went.
 */
export function mergeWindow<T extends { id: number; createdAt: number }>(have: T[], got: T[]): { messages: T[]; kept: boolean } {
  const at = got.length ? have.findIndex((m) => m.id === got[0].id && m.createdAt === got[0].createdAt) : -1
  return at > 0 ? { messages: [...have.slice(0, at), ...got], kept: true } : { messages: got, kept: false }
}

const charsOf = (m: AgentMessage) => m.content.length + (m.thinking?.length ?? 0) + (m.toolCalls ? JSON.stringify(m.toolCalls).length : 0) + 200

/** A map that holds at most `most` characters in `entries` things, the ones used longest ago gone first. */
class Kept<T> {
  private map = new Map<string, { value: T; chars: number }>()
  private chars = 0
  private entries: number
  private most: number
  constructor(entries: number, most: number) {
    this.entries = entries
    this.most = most
  }
  get(key: string): T | undefined {
    const e = this.map.get(key)
    if (!e) return undefined
    this.map.delete(key)
    this.map.set(key, e)
    return e.value
  }
  set(key: string, value: T, chars: number) {
    this.delete(key)
    if (chars > this.most / 2) return
    this.map.set(key, { value, chars })
    this.chars += chars
    for (const old of this.map.keys()) {
      if (this.map.size <= this.entries && this.chars <= this.most) break
      this.delete(old)
    }
  }
  delete(key: string) {
    this.chars -= this.map.get(key)?.chars ?? 0
    this.map.delete(key)
  }
  clear() {
    this.map.clear()
    this.chars = 0
  }
}

/** What a thread showed when it was left. */
export type LastWindow = { thread: Thread; messages: AgentMessage[]; older: Older | null }
const windows = new Kept<LastWindow>(12, 3_000_000)
const full = new Kept<AgentMessage>(60, 6_000_000)
/** Threads deleted here: a window still open on one must not bring it back as it closes. */
const gone = new Set<string>()

let owner: number | null = null
let forgotten = false
const forget = () => {
  windows.clear()
  full.clear()
}
/** Whether what is kept is this account's; another account's goes first. */
function mine(): boolean {
  const now = getAccount().user?.id ?? null
  if (now !== owner) {
    forget()
    owner = now
  }
  return !forgotten && now !== null
}
if (typeof window !== 'undefined') {
  // Signing out (src/os/account.ts): nothing may be kept from here on.
  window.addEventListener('mvlos:forget', () => ((forgotten = true), forget()))
  // Start fresh can move the assistant's messages away, and its history can be deleted.
  window.addEventListener(ASSISTANT_FRESH, forget)
  window.addEventListener(ASSISTANT_DELETED, forget)
}

/** Its last window from earlier this session, if there is one. */
export const lastWindow = (id: string): LastWindow | null => (mine() ? (windows.get(id) ?? null) : null)
export const forgetWindow = (id: string) => (gone.add(id), windows.delete(id))

const TURN = new Set(['user', 'compact', 'report', 'agent', 'subagent'])
/** Keeps a thread's latest turns as they are on screen, for coming back to it. */
export function keepWindow({ thread, messages, older }: LastWindow) {
  if (!mine() || gone.has(thread.id) || !messages.length) return
  let from = messages.length
  for (let i = messages.length - 1, n = 1; i >= 0; i--, n++) {
    if (i && !TURN.has(messages[i].role)) continue
    from = i
    if (n >= OPEN_PAGE.tail!) break
  }
  const before = messages.slice(0, from)
  const last = [...before].reverse().find((m) => m.role === 'user' || m.compact?.fresh)
  const rest = messages.slice(from)
  windows.set(
    thread.id,
    { thread, messages: rest, older: from ? { more: true, by: lastAnswered(before, older?.by ?? null), turn: last ? (last.role === 'user' ? 'user' : 'fresh') : (older?.turn ?? null) } : older },
    rest.reduce((n, m) => n + charsOf(m), 0),
  )
}

/** Whether any of it came short. */
export const isShort = (m: AgentMessage | undefined): m is AgentMessage => !!m?.cut
/** The message in full: itself, unless its long texts came short. */
export async function wholeMessage(thread: string, m: AgentMessage): Promise<AgentMessage> {
  if (!isShort(m)) return m
  const key = `${thread}:${m.id}:${m.createdAt}`
  const known = mine() ? full.get(key) : undefined
  if (known) return known
  const got = await getMessage(thread, m.id)
  // Another message by now: the thread was rewound elsewhere and went on.
  if (got.createdAt !== m.createdAt) throw new Error('That message is not in this thread any more')
  if (mine()) full.set(key, got, charsOf(got))
  return got
}
