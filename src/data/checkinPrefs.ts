// The morning check-in and the night that prepares it (server/agentCheckin.ts): its settings, as the
// app saves them and the server reads them, and what both say about a loose end, a message and its
// cards. A synced key of its own, so a tab on an older version can't drop it.

export const CHECKIN_KEY = 'agents-checkin'

export type CheckinPace = 'matters' | 'more'

export type CheckinPrefs = {
  /** Off until the user switches it on */
  on: boolean
  /** When the message may come, "HH:MM" where the user's devices are */
  time: string
  /** The days a message may come: 0 Sunday to 6 Saturday */
  days: number[]
  /** What it may read. Mail is not one of them. */
  chats: boolean
  calendar: boolean
  tasks: boolean
  /** The model that reads at night (null: the Quick model) */
  nightModel: string | null
  /** The model that decides and writes in the morning (null: the assistant's, else the Quick model) */
  morningModel: string | null
  notify: boolean
  /** How high the bar is. There is no daily message either way. */
  pace: CheckinPace
}

export const CHECKIN_DEFAULTS: CheckinPrefs = { on: false, time: '08:00', days: [1, 2, 3, 4, 5], chats: true, calendar: true, tasks: true, nightModel: null, morningModel: null, notify: true, pace: 'matters' }

const model = (v: unknown) => (typeof v === 'string' && /^[\w.:/@+-]{1,160}$/.test(v) ? v : null)

export function checkinPrefsOf(v: unknown): CheckinPrefs {
  const p = (v && typeof v === 'object' ? v : {}) as Partial<CheckinPrefs>
  const days = Array.isArray(p.days) ? [...new Set(p.days.filter((d): d is number => Number.isInteger(d) && d >= 0 && d <= 6))].sort() : CHECKIN_DEFAULTS.days
  return {
    on: p.on === true,
    time: typeof p.time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(p.time) ? p.time : CHECKIN_DEFAULTS.time,
    days,
    chats: p.chats !== false,
    calendar: p.calendar !== false,
    tasks: p.tasks !== false,
    nightModel: model(p.nightModel),
    morningModel: model(p.morningModel),
    notify: p.notify !== false,
    pace: p.pace === 'more' ? 'more' : 'matters',
  }
}

export type SourceKind = 'chat' | 'event' | 'todo' | 'task'
export type EndKind = 'deadline' | 'followup' | 'prepare' | 'conflict' | 'idea'
export type EndState = 'open' | 'done' | 'dismissed' | 'snoozed'

/** Something still open, kept by the night runs and shown in Settings. */
export type LooseEnd = {
  id: string
  what: string
  why: string
  kind: EndKind
  source: { kind: SourceKind; id: string; title: string }
  /** The date it matters again, "YYYY-MM-DD" (null: none follows from the records) */
  when: string | null
  state: EndState
  /** Snoozed until this date */
  until: string | null
  createdAt: number
  updatedAt: number
}

export type CardKind = 'chat' | 'project' | 'task' | 'event'

/** One ready action under a point: exactly what will happen, decided when the message was written. */
export type CheckinCard = {
  kind: CardKind
  /** 'open': waiting; 'done': carried out; 'declined': "Not now"; 'undone'; 'failed' */
  state: 'open' | 'done' | 'declined' | 'undone' | 'failed'
  /** The button's word */
  verb: string
  title: string
  rows: [string, string][]
  body?: string
  /** What it did, once done */
  result?: { text: string; thread?: string; undo?: boolean }
}

export type CheckinPoint = { title: string; text: string; source?: { kind: SourceKind; id: string; title: string }; card?: CheckinCard }

/** What the message keeps beyond its text (agent_messages.meta of a report). */
export type CheckinMeta = { kind: 'checkin'; greeting: string; points: CheckinPoint[] }

export type Considered = { about: string; included: boolean; reason: string }
/** What "Do it now" answers, and what the last morning came to. */
export type CheckinReport = { at: number; posted: boolean; summary: string; considered: Considered[]; couldNotSee: string[] }

export type CheckinStatus = {
  /** The zone the user's devices are in, which the time counts in */
  zone: string
  last: CheckinReport | null
  /** Why it is off beyond its own switch (the assistant is switched off) */
  blocked: string | null
  /** The bar is up because the last messages went unanswered */
  quieter: boolean
}
