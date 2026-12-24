import { money, type IncludedCredit, type OllamaPlan, type PlanUsage, type PlanWindow, type ProviderSpend, type Spend, type SpendProvider } from './agentStats.ts'

// What is left of each connected provider, in a few words: the account menu's rows on the Agents
// page (src/apps/agentsPage/usage.tsx) and the dot on its chip, from the numbers the provider cards
// show (src/apps/AgentsSpend.tsx). No browser in here: scripts/agents-usage-menu.ts runs it as is.

/** From here a window counts as nearly used up, as on the provider cards. */
export const NEARLY = 90

/** The plan's monthly credit as a window, like Ollama's. */
export const includedWindow = (i: IncludedCredit): PlanWindow => ({ name: 'Monthly credit', used: Math.min(100, (i.used / i.amount) * 100), minutes: null, resetAt: i.renewsAt, credit: { used: Math.min(i.used, i.amount), of: i.amount }, estimate: true })

/** What is left of the plan's monthly credit; all of it once it renewed since the numbers were read. */
const includedLeft = (i: IncludedCredit, now: number) => (i.renewsAt <= now ? i.amount : Math.max(0, i.amount - i.used))

/** All the credit there is to spend: the plan's this month, and what was purchased. */
export const creditLeft = (own: ProviderSpend, now = Date.now()) => (own.included ? includedLeft(own.included, now) + Math.max(0, own.credit?.left ?? 0) : (own.credit?.left ?? 0))

/** Whether the credit left is at or under what the account wants to be warned at, or used up; with nothing but a plan's monthly credit, whether that nearly is. */
export const lowCredit = (spend: Spend | null, provider: SpendProvider, now = Date.now()) => {
  const own = spend?.[provider]
  if (!own?.credit) return !!own?.included && own.included.renewsAt > now && includedWindow(own.included).used >= NEARLY
  const left = creditLeft(own, now)
  return left <= 0 || (own.credit.low !== null && left < own.credit.low)
}

/** "$100", "$12.40", never rounded up. */
export const dollarsShort = (usd: number) => `$${(Math.floor(usd * 100 + 1e-6) / 100).toFixed(2).replace(/\.00$/, '')}`
/** A renewal is a UTC day, whatever the time here: "15 Jan". */
export const renewalDay = (at: number, year = false) => new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC', ...(year ? { year: 'numeric' } : {}) })

/** "5-hour limit", "Weekly limit", as the window's length says. */
export function windowName(w: PlanWindow, k: number) {
  if (w.name) return w.name
  const m = w.minutes
  if (!m) return k ? 'Second limit' : 'Limit'
  if (m === 10_080) return 'Weekly limit'
  if (m % 1440 === 0) return `${m / 1440}-day limit`
  if (m % 60 === 0) return `${m / 60}-hour limit`
  return `${m}-minute limit`
}

/** The same in a word, beside a small bar: "5h", "week", "month". */
export function windowShort(w: PlanWindow) {
  if (w.name) return { 'Session limit': 'session', 'Weekly limit': 'week', 'Monthly credit': 'month' }[w.name] ?? 'limit'
  const m = w.minutes
  if (!m) return 'limit'
  if (m === 10_080) return 'week'
  if (m % 1440 === 0) return `${m / 1440}d`
  return m % 60 === 0 ? `${m / 60}h` : `${m}m`
}

export const clock = (at: number) => {
  const d = new Date(at)
  const today = d.toDateString() === new Date().toDateString()
  return d.toLocaleString(undefined, { ...(today ? {} : { weekday: 'short', day: 'numeric', month: 'short' }), hour: '2-digit', minute: '2-digit' })
}

/** "14:20", "Mon 14:20" within a week, "3 Oct" beyond. */
export function clockShort(at: number, now = Date.now()) {
  const d = new Date(at)
  if (Math.abs(at - now) > 6 * 86400_000) return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
  const time = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
  return d.toDateString() === new Date(now).toDateString() ? time : `${d.toLocaleDateString(undefined, { weekday: 'short' })} ${time}`
}

const cents = (usd: number) => `$${usd.toFixed(2)}`
/** 99.6 is not yet all of it. */
const pct = (used: number) => (used >= 100 ? 100 : Math.min(99, Math.round(used)))

/** Which providers the account is connected to (`integrations` of /api/me). */
export type Connected = { claude: boolean; chatgpt: boolean; openai: boolean; ollama: boolean; /** The Claude plan's monthly credit is set: known before the numbers are, so its row has its height */ claudeCredit?: boolean }
/** The last numbers. `failed`: the last time they were asked for, no answer came, so they may be old. */
export type UsageNumbers = { spend: Spend | null; spendFailed: boolean; ollama: OllamaPlan | null; ollamaFailed: boolean }
export const NO_NUMBERS: UsageNumbers = { spend: null, spendFailed: false, ollama: null, ollamaFailed: false }

export type UsageTone = 'normal' | 'high' | 'out'
/** `used` null: the window has reset since, so how much of it is used now isn't known. */
export type UsageBar = { label: string; used: number | null; text: string; tone: UsageTone }
export type UsageRow = {
  id: Exclude<keyof Connected, 'claudeCredit'>
  name: string
  icon: 'claude' | 'openai' | 'ollama'
  /** Two lines (a plan's bars) or one (money): known before the numbers are, so the row keeps its height */
  kind: 'plan' | 'key'
  /** At the right of the name */
  note: string
  tone: UsageTone
  bars: UsageBar[]
  /** The whole row in words, for a screen reader */
  spoken: string
  /** What needs attention, in words: a limit nearly reached, credit low or used up */
  alert?: string
  /** The monthly credit is used up, but purchased credit pays on */
  goesOn?: boolean
}

/** From here a window says when it resets. */
const SAY_RESET = 80
/** Numbers older than this say from when they are. */
const OLD = 3600_000
const LOADING = '…'

const toneOf = (used: number): UsageTone => (used >= 100 ? 'out' : used >= NEARLY ? 'high' : 'normal')
const hasReset = (w: PlanWindow, now: number) => w.resetAt !== null && w.resetAt <= now

type Row = Pick<UsageRow, 'id' | 'name' | 'icon'>

/** `none`: what to say without numbers; `failed`: these are from before the last try. */
function planRow(row: Row, usage: PlanUsage | null, none: string, failed: boolean, now: number): UsageRow {
  if (!usage || (!usage.windows.length && usage.purchased === undefined)) return { ...row, kind: 'plan', note: none, tone: 'normal', bars: [], spoken: `${row.name}: ${none === LOADING ? 'loading' : none}` }
  const windows = usage.windows.slice(0, 2)
  const live = windows.filter((w) => !hasReset(w, now))
  // The one nearest its limit; of two as near, the one that holds things up longest.
  const worst = live.reduce<PlanWindow | null>((a, w) => (!a || w.used > a.used || (w.used === a.used && (w.resetAt ?? 0) > (a.resetAt ?? 0)) ? w : a), null)
  const extra = usage.purchased === undefined ? null : cents(usage.purchased)
  const old = windows.length > 0 && (failed || now - usage.at > OLD)
  let note = ''
  if (extra && !windows.length) note = `${extra} left`
  else if (extra && worst && worst.used >= 100) note = `${extra} extra left`
  else if (worst && worst.used >= SAY_RESET && worst.resetAt !== null) note = worst.estimate ? `renews ${renewalDay(worst.resetAt)}` : `resets ${clockShort(worst.resetAt, now)}`
  else if (old) note = `as of ${clockShort(usage.at, now)}`
  const amount = (w: PlanWindow, percent: string) => {
    if (!w.credit) return `${pct(w.used)}${percent}`
    const usd = w.estimate ? dollarsShort : cents
    return `${usd(w.credit.used)} of ${usd(w.credit.of)}`
  }
  const spoken = windows.map((w, k) => {
    const name = k ? windowName(w, k).toLowerCase() : windowName(w, k)
    if (w.estimate && !hasReset(w, now)) return `${name} about ${amount(w, '')} used, renews ${renewalDay(w.resetAt!)}`
    return hasReset(w, now) ? `${name} has reset since` : `${name} ${amount(w, ' percent')} used${w.resetAt === null ? '' : `, resets ${clock(w.resetAt)}`}`
  })
  if (extra) spoken.push(`${extra} purchased credit left`)
  if (old) spoken.push(`as of ${clock(usage.at)}`)
  const near = live.filter((w) => w.used >= NEARLY)
  return {
    ...row,
    kind: 'plan',
    note,
    tone: 'normal',
    bars: windows.map((w) => (hasReset(w, now) ? { label: windowShort(w), used: null, text: 'reset', tone: 'normal' } : { label: windowShort(w), used: w.used, text: amount(w, '%'), tone: toneOf(w.used) })),
    spoken: `${row.name}: ${spoken.join('; ')}`,
    ...(near.length ? { alert: `${row.name}: ${near.map((w) => `${windowName(w, windows.indexOf(w)).toLowerCase()} ${w.used >= 100 ? 'used up' : `${pct(w.used)} percent used`}`).join(', ')}` } : {}),
  }
}

/** An estimate, so no cents once they say nothing. */
const about = (usd: number) => `about ${usd >= 100 ? `$${Math.round(usd)}` : money(usd)}`

/** A Claude key with the plan's monthly credit: its bar, and the purchased credit that pays after it, when a balance was entered. */
function includedRow(row: Row, spend: Spend, included: IncludedCredit, now: number): UsageRow {
  const bar = planRow(row, { at: now, windows: [includedWindow(included)] }, '', false, now)
  const own = spend.anthropic
  const c = own.credit
  if (!c) return bar
  const usedUp = includedLeft(included, now) <= 0
  const spoken = `${bar.spoken}; ${c.left <= 0 ? 'purchased credit used up' : `${about(c.left)} purchased credit left`}`
  // Nothing left at all: the note stays when the monthly credit renews, which is what helps.
  if (usedUp && c.left <= 0) return { ...bar, spoken, alert: `${row.name}: credit used up` }
  const low = lowCredit(spend, 'anthropic', now)
  if (usedUp) return { ...bar, note: `${about(c.left)} ${low ? '' : 'extra '}left`, tone: low ? 'high' : 'normal', spoken, alert: `${row.name}: monthly credit used up, ${low ? 'purchased credit low, ' : ''}${about(c.left)} purchased credit left`, goesOn: true }
  if (!low) return { ...bar, spoken }
  const left = `${about(creditLeft(own, now))} left`
  return { ...bar, note: left, tone: 'high', spoken: `${spoken}; credit low, ${left} in all`, alert: `${bar.alert ? `${bar.alert}, ` : `${row.name}: `}credit low, ${left} in all` }
}

/** A key has no limit to show: the credit left when a balance was entered, else what the month cost. Both are estimates. */
function keyRow(row: Row, provider: SpendProvider, n: UsageNumbers): UsageRow {
  // Beside ChatGPT's row the short name is clear enough; read out, it is the key's.
  const full = provider === 'openai' ? 'OpenAI API' : row.name
  const say = (note: string, spoken = note, tone: UsageTone = 'normal', alert?: string): UsageRow => ({ ...row, kind: 'key', note, tone, bars: [], spoken: `${full}: ${spoken}`, ...(alert ? { alert: `${full}: ${alert}` } : {}) })
  const own = n.spend?.[provider]
  if (!own) return n.spendFailed ? say('not available') : say(LOADING, 'loading')
  const c = own.credit
  if (!c) return own.month > 0 ? say(`${about(own.month)} this month`, `${about(own.month)} spent this month`) : say(`${money(0)} this month`, 'nothing spent this month')
  if (c.left <= 0) return say('credit used up', 'credit used up, by estimate', 'out', 'credit used up')
  const left = `${about(c.left)} left`
  return lowCredit(n.spend, provider) ? say(left, `credit low, ${left}`, 'high', `credit low, ${left}`) : say(left, `${left} of the credit`)
}

/** A row per connected provider, always in the same order. */
export function usageRows(on: Connected, n: UsageNumbers, now = Date.now()): UsageRow[] {
  const rows: UsageRow[] = []
  if (on.claude) {
    const row: Row = { id: 'claude', name: 'Claude', icon: 'claude' }
    const included = n.spend?.anthropic.included
    if (n.spend && included) rows.push(includedRow(row, n.spend, included, now))
    else if (!n.spend && on.claudeCredit) rows.push(planRow(row, null, n.spendFailed ? 'not available' : LOADING, false, now))
    else rows.push(keyRow(row, 'anthropic', n))
  }
  if (on.chatgpt) rows.push(planRow({ id: 'chatgpt', name: 'ChatGPT', icon: 'openai' }, n.spend?.chatgpt ?? null, n.spend ? 'known after a reply' : n.spendFailed ? 'not available' : LOADING, false, now))
  if (on.openai) rows.push(keyRow({ id: 'openai', name: 'OpenAI', icon: 'openai' }, 'openai', n))
  if (on.ollama) rows.push(planRow({ id: 'ollama', name: 'Ollama', icon: 'ollama' }, n.ollama?.usage ?? null, n.ollama || n.ollamaFailed ? 'not available' : LOADING, n.ollamaFailed, now))
  return rows
}

/** An Ollama that said it has no plan (one's own server): nothing to show, and nothing wrong either. */
export const noOllamaPlan = (n: UsageNumbers) => !!n.ollama && !n.ollama.usage && !n.ollamaFailed

/** The next time a window on show resets, or null: what is said about it changes then. */
export function nextReset(n: UsageNumbers, now = Date.now()): number | null {
  const included = n.spend?.anthropic.included
  const all = [...(included ? [includedWindow(included)] : []), ...(n.spend?.chatgpt?.windows ?? []), ...(n.ollama?.usage?.windows ?? [])].flatMap((w) => (w.resetAt !== null && w.resetAt > now ? [w.resetAt] : []))
  return all.length ? Math.min(...all) : null
}
