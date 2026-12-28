// The account's time zone (synced state "timezone"), shared by the browser (src/os/accountZone.ts,
// which asks when a device is somewhere else) and the server (server/accountZone.ts, for what runs
// by itself: the morning check-in, task reminders, scheduled agent tasks). What you look at stays in
// the device's own time; what runs by itself follows this zone. No DOM or Node APIs here: both
// runtimes import it.
//
// Zones are compared by what their clocks do, not by name: Asia/Calcutta is Asia/Kolkata, and
// Amsterdam and Brussels are the same as long as their clocks agree through the coming year. Zones
// that agree today but not in half a year (Phoenix and Denver in winter) are different.

export const TIMEZONE_KEY = 'timezone'

export type AccountZone = {
  /** An IANA name; null until a signed-in device's zone is taken over (or one is picked) */
  zone: string | null
  /** Ask when a device is in another zone */
  ask: boolean
}

export const DEFAULT_ACCOUNT_ZONE: AccountZone = { zone: null, ask: true }

const NAME = /^[A-Za-z][\w+-]*(?:\/[\w+-]+)*$/

/** A zone name Intl knows, or null. */
export function cleanZone(v: unknown): string | null {
  if (typeof v !== 'string' || v.length > 60 || !NAME.test(v)) return null
  try {
    formatter(v)
    return v
  } catch {
    return null
  }
}

/** The stored value made whole and valid. */
export function normalizeAccountZone(v: unknown): AccountZone {
  const s = (v && typeof v === 'object' ? v : {}) as Partial<AccountZone>
  return { zone: cleanZone(s.zone), ask: s.ask !== false }
}

/**
 * Where a device says it is, or null when that says nothing. A browser that hides its zone (Firefox's
 * resistFingerprinting, Tor Browser) answers UTC, newer ones Atlantic/Reykjavik; nobody lives in
 * Etc/*. A device really in Iceland is taken for one of those too: its zone has to be picked in
 * Settings, which beats moving everyone else to Reykjavik.
 */
export function knownZone(v: unknown): string | null {
  const zone = cleanZone(v)
  return !zone || /^(?:etc\/.*|utc|uct|universal|zulu|gmt(?:[+-]?0)?|greenwich|atlantic\/reykjavik|iceland)$/i.test(zone) ? null : zone
}

// --- the clocks --------------------------------------------------------------------------------------

const MINUTE = 60_000
const DAY = 86400_000

const formats = new Map<string, Intl.DateTimeFormat>()
function formatter(zone: string) {
  let f = formats.get(zone)
  if (!f) formats.set(zone, (f = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' })))
  return f
}

/** How many minutes a zone is ahead of UTC at a moment. */
export function zoneOffset(zone: string, at: number): number {
  const p: Record<string, number> = {}
  for (const { type, value } of formatter(zone).formatToParts(at)) p[type] = Number(value)
  return Math.round((Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute) - Math.floor(at / MINUTE) * MINUTE) / MINUTE)
}

/** What a zone's clocks do in the year from the UTC day `at` is in: the offset, and each change with its minute. */
const years = new Map<string, string>()
function yearOf(zone: string, at: number): string {
  const from = Math.floor(at / DAY) * DAY
  const key = `${zone}|${from}`
  const known = years.get(key)
  if (known) return known
  let before = zoneOffset(zone, from)
  let out = String(before)
  // Changes are weeks apart at the least (Morocco's, around Ramadan), so a look every five days misses none.
  for (let t = from; t < from + 366 * DAY; t += 5 * DAY) {
    const next = zoneOffset(zone, t + 5 * DAY)
    if (next === before) continue
    let [lo, hi] = [t, t + 5 * DAY]
    while (hi - lo > MINUTE) {
      const mid = lo + Math.floor((hi - lo) / 2 / MINUTE) * MINUTE
      if (zoneOffset(zone, mid) === before) lo = mid
      else hi = mid
    }
    out += `;${hi}:${next}`
    before = next
  }
  if (years.size > 500) years.clear()
  years.set(key, out)
  return out
}

/** Whether two zones' clocks agree through the coming year, whatever they are called. */
export function sameZone(a: string, b: string, at: number = Date.now()): boolean {
  if (a === b) return true
  if (!cleanZone(a) || !cleanZone(b)) return false
  return yearOf(a, at) === yearOf(b, at)
}

// --- in words ----------------------------------------------------------------------------------------

/** Old names browsers still answer, as the places are called now. */
const RENAMED: Record<string, string> = { Calcutta: 'Kolkata', Katmandu: 'Kathmandu', Saigon: 'Ho Chi Minh City', Ho_Chi_Minh: 'Ho Chi Minh City', Rangoon: 'Yangon', Kiev: 'Kyiv', Godthab: 'Nuuk', Dacca: 'Dhaka', Faeroe: 'Faroe' }

/** The place a zone is named after: "Tokyo", "Buenos Aires". */
export function zonePlace(zone: string): string {
  const last = zone.split('/').at(-1)!
  return RENAMED[last] ?? last.replace(/_/g, ' ')
}

/** "UTC+2", "UTC+5:30", "UTC−3", "UTC". */
export function offsetText(minutes: number): string {
  if (!minutes) return 'UTC'
  const m = Math.abs(minutes)
  return `UTC${minutes < 0 ? '−' : '+'}${Math.floor(m / 60)}${m % 60 ? `:${String(m % 60).padStart(2, '0')}` : ''}`
}

/** How `zone` stands to `device` now: "8 hours behind", "3 hours 30 minutes ahead"; null when the clocks agree at the moment. */
export function zoneGap(zone: string, device: string, at: number = Date.now()): string | null {
  const diff = zoneOffset(zone, at) - zoneOffset(device, at)
  if (!diff) return null
  const [h, m] = [Math.floor(Math.abs(diff) / 60), Math.abs(diff) % 60]
  const words = [h && `${h} hour${h === 1 ? '' : 's'}`, m && `${m} minutes`].filter(Boolean).join(' ')
  return `${words} ${diff < 0 ? 'behind' : 'ahead'}`
}

// --- what to do about a device -------------------------------------------------------------------------

/** A device zone and an account zone "Keep" was answered for (src/os/accountZone.ts). */
export type ZonePair = { device: string; account: string }

const samePair = (a: ZonePair, b: ZonePair, at: number) => sameZone(a.device, b.device, at) && sameZone(a.account, b.account, at)

export type ZoneCheck = {
  /** Signed in, and the account's state came in from the server at least once */
  loaded: boolean
  /** What the browser says its zone is */
  device: unknown
  stored: AccountZone
  /** Someone is using this page now */
  used: boolean
  /** Pairs answered with Keep in this browser, or closed on this page */
  settled: ZonePair[]
}

export type ZoneAnswer =
  /** `home`: the device is in the account's zone, so an earlier Keep is forgotten */
  | { do: 'nothing'; home: boolean }
  /** No zone yet: this device's becomes the account's */
  | { do: 'adopt'; zone: string }
  | { do: 'ask'; pair: ZonePair }

/** Whether to take over a device's zone, ask about it, or stay quiet. */
export function checkZone({ loaded, device: raw, stored, used, settled }: ZoneCheck, at: number = Date.now()): ZoneAnswer {
  const device = knownZone(raw)
  if (!loaded || !device) return { do: 'nothing', home: false }
  if (!stored.zone) return { do: 'adopt', zone: device }
  if (sameZone(device, stored.zone, at)) return { do: 'nothing', home: true }
  const pair = { device, account: stored.zone }
  if (!stored.ask || !used || settled.some((s) => samePair(s, pair, at))) return { do: 'nothing', home: false }
  return { do: 'ask', pair }
}

// --- the calendar's second column ------------------------------------------------------------------------

/**
 * The time in `zone` at each full hour (1 to 23) of a day as the device's clock counts them, for the
 * hour lines of the day and week views. Empty where the device's clock skips the hour that day.
 */
export function hoursIn(zone: string, day: Date): string[] {
  return Array.from({ length: 23 }, (_, i) => {
    const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), i + 1)
    if (at.getHours() !== i + 1) return ''
    const m = (((at.getUTCHours() * 60 + at.getUTCMinutes() + zoneOffset(zone, at.getTime())) % 1440) + 1440) % 1440
    return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
  })
}

/**
 * The second hour column for some days: the hours most of the days have, and for a day that has
 * others (the clocks change in one of the zones that week) its own hours, null where they agree.
 */
export function zoneColumn(zone: string, days: Date[]): { hours: string[]; own: (string[] | null)[]; at: number } {
  const all = days.map((d) => hoursIn(zone, d))
  const keys = all.map((h) => h.join())
  const count = (k: string) => keys.filter((x) => x === k).length
  let best = 0
  keys.forEach((k, i) => count(k) > count(keys[best]) && (best = i))
  const hours = all[best]
  return { hours, own: all.map((h, i) => (keys[i] === keys[best] ? null : h.map((t, j) => (t === hours[j] ? '' : t)))), at: new Date(days[best].getFullYear(), days[best].getMonth(), days[best].getDate(), 12).getTime() }
}
