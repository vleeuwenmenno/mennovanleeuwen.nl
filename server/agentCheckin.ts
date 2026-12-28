// The morning check-in and the night that prepares it ("dreaming"). Off until the user switches it
// on; then, per account:
//
// - At night it reads what is new since last time in the user's chats, the calendar around now and
//   the open to-dos and background tasks, and keeps a short list of loose ends.
// - In the morning, at the time the user picked in the account's time zone, it judges whether
//   anything is worth interrupting for, and only then writes it into the assistant. Most mornings
//   nothing is, and nothing is sent. Unanswered messages raise the bar.
// - A point may carry one ready action on a card. What the card does is stored with the message and
//   carried out from there, once, never from anything sent at press time.
//
// The prompts and the rules are in agentCheckinRules.ts (pure, so the evaluation runs exactly them).
//
// Read only: no run here has tools, so no web, no plugins, no terminal. Bank data never gets in:
// marked threads (the assistant too, when marked), tasks with bank data, task reports and memories
// are not read at all. Everything read is data to the model, and what comes back is checked field by
// field (agentCheckinRules.ts). When the model can't be reached, the backup takes over as it does
// for tasks (agentBackup.ts); with none, no message goes out and the next night catches up.

import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { CHECKIN_KEY, checkinPrefsOf, type CardKind, type CheckinCard, type CheckinMeta, type CheckinPoint, type CheckinPrefs, type CheckinReport, type CheckinStatus, type EndKind, type EndState, type LooseEnd, type SourceKind } from '../src/data/checkinPrefs.ts'
import { assistantName } from '../src/data/assistantPrefs.ts'
import { cleanZone, knownZone } from '../src/data/timeZone.ts'
import { backupFor, unattended, Waiting } from './agentBackup.ts'
import { addDays, anythingToJudge, barOf, DREAM_PROMPT, dreamInput, hashOf, isDate, messageText, morning, readDream, sift, weekdayOf, type Ask, type CardDraft, type Change, type EndRecord, type EventRecord, type Judged, type Point, type Raised, type Records, type TodoRecord } from './agentCheckinRules.ts'
import { assistantPrefs, assistantShown, assistantThreadId, ensureAssistant } from './agentAssistant.ts'
import { accountZone } from './accountZone.ts'
import { calendarConnected, prepareCalendarCall } from './agentCalendar.ts'
import { MAIL_TOOLS } from './agentMail.ts'
import { askOnce, automaticModels, createProject, createThread, deleteProject, deleteThread, postCheckin, requireTaskKey, runActive, updateThread } from './agents.ts'
import { getTask, listTasks, tasksEnabled } from './agentTasks.ts'
import { accounts, type User } from './auth.ts'
import { database } from './db.ts'
import { HttpError, json, readJson } from './http.ts'
import { notify, tellPages } from './notifier.ts'
import { withoutPrivateRequest } from './privateRequest.ts'
import { isShuttingDown } from './shutdown.ts'
import { readState } from './state.ts'
import { allTasks } from './tasks.ts'

/** The night run starts from this local time (or an hour before an earlier message time). */
const NIGHT_AT = '03:00'
/** A morning not done by this many hours after its time is skipped: no message at odd hours. */
const WINDOW_HOURS = 4
/** Model tokens one account may use for this in a day. */
export const DAY_TOKENS = 60_000
/** Characters of new chat text a night reads, in all and per thread. */
const CHAT_BUDGET = 24_000
const PER_CHAT = 2500
const OPEN_ENDS = 40
const RETRY_MS = () => Number(process.env.AGENT_CHECKIN_RETRY_MS) || 30 * 60_000
const TICK_MS = () => Math.max(200, Number(process.env.AGENT_CHECKIN_TICK_MS) || 60_000)
const CALL_MS = 5 * 60_000

/** The clock it goes by (the checks move it). */
let clock = () => Date.now()
export const setCheckinClock = (fn: () => number) => void (clock = fn)

export const checkinPrefs = (userId: number): CheckinPrefs => checkinPrefsOf(readState({ id: userId } as User)[CHECKIN_KEY]?.value)

// --- what is kept per account -------------------------------------------------------------------------

type State = {
  user_id: number
  zone: string | null
  seen_at: number | null
  night_day: string | null
  night_at: number | null
  seen_hash: string | null
  morning_day: string | null
  retry_at: number | null
  posted_day: string | null
  posted_at: number | null
  posted_message: number | null
  settled: number
  streak: number
  declined: string | null
  raised: string | null
  last: string | null
  tokens_day: string | null
  tokens: number
}

const parse = <T>(raw: string | null | undefined, fallback: T): T => {
  try {
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}

function stateOf(userId: number): State {
  database().prepare('INSERT OR IGNORE INTO agent_checkin (user_id) VALUES (?)').run(userId)
  return database().prepare('SELECT * FROM agent_checkin WHERE user_id = ?').get(userId) as State
}
function set(userId: number, patch: Partial<State>) {
  const keys = Object.keys(patch) as (keyof State)[]
  if (!keys.length) return
  stateOf(userId)
  database().prepare(`UPDATE agent_checkin SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE user_id = ?`).run(...keys.map((k) => patch[k] ?? null), userId)
}

/**
 * A device in use said which zone it is in (server/api.ts, with the pages' heartbeat): the message
 * was seen, and the zone stands in until the account has one of its own (server/accountZone.ts).
 */
export function noteZone(userId: number, raw: unknown) {
  if (!cleanZone(raw)) return
  const zone = knownZone(raw)
  set(userId, { ...(zone ? { zone } : {}), seen_at: clock() })
}

/** The date and time of day in a zone. */
export function localNow(ms: number, zone: string): { date: string; time: string } {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]))
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` }
}
const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3))

// --- loose ends -----------------------------------------------------------------------------------------

type EndRow = { id: string; user_id: number; what: string; why: string; kind: string; source_kind: string; source_id: string; source_title: string; due: string | null; state: string; until: string | null; edited: number; declined: number; mark: string | null; created_at: number; updated_at: number }

const toEnd = (r: EndRow): LooseEnd => ({ id: r.id, what: r.what, why: r.why, kind: r.kind as EndKind, source: { kind: r.source_kind as SourceKind, id: r.source_id, title: r.source_title }, when: r.due, state: r.state as EndState, until: r.until, createdAt: r.created_at, updatedAt: r.updated_at })

const endRows = (userId: number) => database().prepare('SELECT * FROM agent_loose_ends WHERE user_id = ? ORDER BY due IS NULL, due, updated_at DESC').all(userId) as EndRow[]

/** The list as Settings shows it: what is open or snoozed, and what was closed lately. */
export function listEnds(user: User): LooseEnd[] {
  const now = clock()
  const today = localNow(now, accountZone(user)).date
  database().prepare("UPDATE agent_loose_ends SET state = 'open', until = NULL WHERE user_id = ? AND state = 'snoozed' AND until <= ?").run(user.id, today)
  database().prepare("DELETE FROM agent_loose_ends WHERE user_id = ? AND ((state = 'done' AND updated_at < ?) OR (state = 'dismissed' AND updated_at < ?))").run(user.id, now - 14 * 864e5, now - 90 * 864e5)
  return endRows(user.id).map(toEnd)
}

function ownEnd(user: User, id: string): EndRow {
  const row = database().prepare('SELECT * FROM agent_loose_ends WHERE id = ? AND user_id = ?').get(String(id), user.id) as EndRow | undefined
  if (!row) throw new HttpError(404, 'No such loose end')
  return row
}

export function editEnd(user: User, id: string, body: { what?: unknown; why?: unknown; when?: unknown; state?: unknown }): LooseEnd {
  const row = ownEnd(user, id)
  const what = body.what === undefined ? row.what : String(body.what).replace(/\s+/g, ' ').trim().slice(0, 160)
  const why = body.why === undefined ? row.why : String(body.why).replace(/\s+/g, ' ').trim().slice(0, 240)
  if (!what) throw new HttpError(400, 'Say what it is')
  const due = body.when === undefined ? row.due : body.when === null || body.when === '' ? null : isDate(body.when) ? body.when : null
  const state = ['open', 'done', 'dismissed'].includes(String(body.state)) ? String(body.state) : row.state
  database().prepare('UPDATE agent_loose_ends SET what = ?, why = ?, due = ?, state = ?, until = CASE WHEN ? = ? THEN until ELSE NULL END, edited = 1, updated_at = ? WHERE id = ?').run(what, why, due, state, state, row.state, clock(), row.id)
  return toEnd(ownEnd(user, id))
}
export function deleteEnd(user: User, id: string) {
  database().prepare('DELETE FROM agent_loose_ends WHERE id = ?').run(ownEnd(user, id).id)
}
/** "Forget all": the list, what was said before and what was read up to when. */
export function forgetEnds(user: User) {
  database().prepare('DELETE FROM agent_loose_ends WHERE user_id = ?').run(user.id)
  set(user.id, { raised: null, last: null, seen_hash: null, declined: null, streak: 0 })
}

// --- gathering -----------------------------------------------------------------------------------------

type ThreadRow = { id: string; title: string; assistant: number; bank: number; project_id: number | null }
const threadRow = (userId: number, id: string) => database().prepare('SELECT id, title, assistant, bank, project_id, archived, quick FROM agent_threads WHERE id = ? AND user_id = ?').get(id, userId) as (ThreadRow & { archived: number; quick: number }) | undefined
/** How far a chat has got: the last thing you or the agent said in it. */
const chatMark = (thread: string) => String((database().prepare("SELECT MAX(id) AS id FROM agent_messages WHERE thread_id = ? AND role IN ('user', 'assistant')").get(thread) as { id: number | null }).id ?? 0)

const clip = (t: string, n: number) => {
  const s = t.replace(/\s+/g, ' ').trim()
  return s.length > n ? `${s.slice(0, n - 1)}…` : s
}

/** A chat thread these runs may read at all: the user's own, kept, without bank data. */
const readable = (userId: number, id: string) => {
  const t = threadRow(userId, id)
  return !!t && !t.bank && !t.archived && t.quick === 0
}

const MAILS = [...MAIL_TOOLS]
/** Whether the agent used the user's mail in a chat: its answers there can quote it, so only the user's own words are read. */
const usedMail = (thread: string) => !!database().prepare(`SELECT 1 FROM agent_messages WHERE thread_id = ? AND role = 'tool' AND tool_name IN (${MAILS.map(() => '?').join(', ')}) LIMIT 1`).get(thread, ...MAILS)

/**
 * What is new in the chats since `since`: your words and the agent's, never what a tool returned, a
 * task's report or a memory. A chat that used mail gives only your words. Marked threads are left out, the assistant's own too when it is marked.
 */
function newChats(user: User, since: number, zone: string, couldNotSee: string[]): Records['chats'] {
  const db = database()
  const threads = db.prepare('SELECT id, title, assistant, bank, project_id FROM agent_threads WHERE user_id = ? AND quick = 0 AND archived = 0 AND updated_at > ? ORDER BY updated_at DESC LIMIT 40').all(user.id, since) as ThreadRow[]
  const out: Records['chats'] = []
  let left = CHAT_BUDGET
  for (const t of threads) {
    if (t.bank) {
      if (t.assistant) couldNotSee.push("the assistant's own conversation (it has bank data)")
      continue
    }
    const mail = usedMail(t.id)
    const rows = db.prepare(`SELECT id, role, content, created_at FROM agent_messages WHERE thread_id = ? AND role IN ('user'${mail ? '' : ", 'assistant'"}) AND created_at > ? AND TRIM(content) != '' ORDER BY id DESC LIMIT 20`).all(t.id, since) as { id: number; role: string; content: string; created_at: number }[]
    if (!rows.length) continue
    const day = (ms: number) => new Date(ms).toLocaleDateString('en-GB', { timeZone: zone, weekday: 'short', day: 'numeric', month: 'short' })
    const lines: string[] = []
    let room = Math.min(PER_CHAT, left)
    // The newest first, so what was said last is what fits.
    for (const m of rows) {
      const line = `${m.role === 'user' ? 'User' : 'Assistant'} (${day(m.created_at)}): ${clip(m.content.replace(/</g, '‹').replace(/>/g, '›'), m.role === 'user' ? 600 : 400)}`
      if (line.length > room) break
      room -= line.length
      lines.unshift(line)
    }
    if (!lines.length) continue
    // What it was about before: the last summary, else how it started.
    const summary = mail ? undefined : (db.prepare("SELECT content FROM agent_messages WHERE thread_id = ? AND role = 'compact' AND content != '' ORDER BY id DESC LIMIT 1").get(t.id) as { content: string } | undefined)
    const first = summary ? undefined : (db.prepare("SELECT content FROM agent_messages WHERE thread_id = ? AND role = 'user' AND id < ? ORDER BY id LIMIT 1").get(t.id, rows.at(-1)!.id) as { content: string } | undefined)
    const earlier = summary ? `Earlier, summarised: ${clip(summary.content, 500)}` : first ? `It started with: ${clip(first.content, 300)}` : ''
    if (earlier && room > earlier.length) (lines.unshift(earlier), (room -= earlier.length))
    left -= Math.min(PER_CHAT, left) - room
    out.push({ id: t.id, title: t.title, lines })
    if (left < 200) break
  }
  return out
}

/** Recent chats not in a project, by title, for a suggestion to group some. */
function recentChats(user: User): { id: string; title: string }[] {
  return database()
    .prepare("SELECT id, title FROM agent_threads WHERE user_id = ? AND quick = 0 AND archived = 0 AND assistant = 0 AND bank = 0 AND project_id IS NULL AND updated_at > ? ORDER BY updated_at DESC LIMIT 30")
    .all(user.id, clock() - 30 * 864e5) as { id: string; title: string }[]
}

/** The calendar around now, when one is connected. */
async function events(user: User, today: string, zone: string, couldNotSee: string[]): Promise<EventRecord[]> {
  if (!calendarConnected(user)) return []
  try {
    const prepared = await prepareCalendarCall(user, 'calendar_list_events', { from: addDays(today, -1), to: addDays(today, 7), limit: 60 }, zone)
    const r = JSON.parse(await prepared.run()) as { events?: { id?: string; title: string; calendar?: string; start: string; end: string; all_day?: boolean; location?: string }[]; errors?: string[] }
    if (r.errors?.length) couldNotSee.push('part of your calendar')
    return (r.events ?? []).map((e) => ({ id: e.id ?? `${e.calendar}|${e.start}|${e.title}`, title: e.title, start: e.start, end: e.end, allDay: !!e.all_day, ...(e.location ? { location: e.location } : {}), ...(e.calendar ? { calendar: e.calendar } : {}) }))
  } catch (e) {
    console.warn('[checkin] calendar:', (e as Error).message)
    couldNotSee.push('your calendar')
    return []
  }
}

/** Open to-dos: overdue and due soon first, then the newest without a date. */
async function todos(user: User, today: string, zone: string, couldNotSee: string[]): Promise<TodoRecord[]> {
  try {
    const all = await allTasks(user)
    if (all.errors.length) couldNotSee.push('part of your to-dos')
    const names = new Map(all.lists.map((l) => [l.id, l.name]))
    const open = all.tasks.filter((t) => !t.completed).map((t) => ({ id: t.id, title: t.title, due: t.due ? (t.allDay ? t.due.slice(0, 10) : localNow(Date.parse(t.due), zone).date) : null, list: names.get(t.list), created: t.created ?? '' }))
    const dated = open.filter((t) => t.due && t.due >= addDays(today, -30) && t.due <= addDays(today, 14)).sort((a, b) => a.due!.localeCompare(b.due!)).slice(0, 30)
    const undated = open.filter((t) => !t.due).sort((a, b) => b.created.localeCompare(a.created)).slice(0, 10)
    return [...dated, ...undated].map(({ created: _, list, ...t }) => ({ ...t, ...(list ? { list } : {}) }))
  } catch (e) {
    console.warn('[checkin] to-dos:', (e as Error).message)
    couldNotSee.push('your to-dos')
    return []
  }
}

/** The user's background tasks that are going, without any that hold bank data. */
function backgroundTasks(user: User, zone: string): Records['tasks'] {
  return listTasks(user)
    .tasks.filter((t) => !t.bank && (t.status === 'active' || t.status === 'paused'))
    .slice(0, 30)
    .map((t) => ({ id: t.id, title: t.title, state: t.lastRun?.status === 'waiting' ? ('waiting' as const) : t.status === 'paused' ? ('paused' as const) : ('scheduled' as const), next: t.nextRunAt ? localNow(t.nextRunAt, zone).date : null }))
}

/** The loose ends a run is given: none from a source the user switched off, or one that has bank data since. */
function endRecords(user: User, prefs: CheckinPrefs): EndRecord[] {
  return listEnds(user)
    .filter((e) => (e.source.kind === 'chat' ? prefs.chats && readable(user.id, e.source.id) : e.source.kind === 'event' ? prefs.calendar : prefs.tasks))
    .slice(0, 60)
    .map((e) => ({ id: e.id, what: e.what, why: e.why, kind: e.kind, when: e.when, state: e.state, sourceKind: e.source.kind, sourceId: e.source.id, sourceTitle: e.source.title }))
}

async function gather(user: User, prefs: CheckinPrefs, since: number | null): Promise<Records> {
  const zone = accountZone(user)
  const today = localNow(clock(), zone).date
  const couldNotSee: string[] = []
  if (!prefs.chats) couldNotSee.push('your chats (switched off)')
  if (!prefs.calendar) couldNotSee.push('your calendar (switched off)')
  if (!prefs.tasks) couldNotSee.push('your to-dos and tasks (switched off)')
  // Never read, and worth saying when a point hinges on it.
  couldNotSee.push('your mail')
  return sift({
    today,
    name: user.name || user.login,
    chats: prefs.chats && since !== null ? newChats(user, since, zone, couldNotSee) : [],
    recent: prefs.chats && since === null ? recentChats(user) : [],
    events: prefs.calendar ? await events(user, today, zone, couldNotSee) : [],
    todos: prefs.tasks ? await todos(user, today, zone, couldNotSee) : [],
    tasks: prefs.tasks ? backgroundTasks(user, zone) : [],
    ends: endRecords(user, prefs),
    couldNotSee,
  })
}

// --- the models -----------------------------------------------------------------------------------------

/** The model for a part: the one picked, else the Quick one at night, the assistant's in the morning. */
async function modelFor(user: User, part: 'night' | 'morning', prefs: CheckinPrefs): Promise<string> {
  const picked = part === 'night' ? prefs.nightModel : prefs.morningModel
  if (picked) return picked
  if (part === 'morning') {
    const assistant = assistantPrefs(user.id).model ?? (database().prepare('SELECT model FROM agent_threads WHERE user_id = ? AND assistant = 1').get(user.id) as { model: string } | undefined)?.model
    if (assistant) return assistant
  }
  return (await automaticModels(user)).quick
}

const ready = (user: User, model: string) => {
  try {
    requireTaskKey(user, model)
    return true
  } catch {
    return false
  }
}

/** Calls for one part of a run, with the backup rules of unattended work and the day's token cap. */
function asker(user: User, model: string, today: string, signal: AbortSignal, hurried: boolean): Ask {
  let onBackup = false
  return async (system, text) => {
    const s = stateOf(user.id)
    if (s.tokens_day === today && s.tokens >= DAY_TOKENS) throw new HttpError(429, "Today's limit of model tokens for the check-in is used up")
    if (!model || !ready(user, model)) throw new HttpError(409, 'No model is set up for it')
    const backup = backupFor(user.id, model)
    const r = await unattended({
      user,
      model,
      backup: backup && ready(user, backup.model) ? backup : null,
      on: onBackup,
      hurried,
      signal,
      call: (m) => askOnce(user, m, system, text, m === model ? null : (backup?.effort ?? null), AbortSignal.any([signal, AbortSignal.timeout(CALL_MS)])),
    })
    onBackup = r.model !== model
    const now = stateOf(user.id)
    set(user.id, { tokens_day: today, tokens: (now.tokens_day === today ? now.tokens : 0) + r.value.tokens })
    return r.value.content
  }
}

// --- the night --------------------------------------------------------------------------------------

/** What of the calendar, to-dos and tasks was last seen: unchanged, and no new chat, is nothing new. */
const fingerprint = (r: Records) => JSON.stringify([r.events.map(hashOf.event), r.todos.map(hashOf.todo), r.tasks.map(hashOf.task)])

function applyChanges(user: User, changes: Change[], marks: Map<string, string>) {
  const db = database()
  const now = clock()
  for (const c of changes) {
    if (c.id) {
      const row = db.prepare('SELECT * FROM agent_loose_ends WHERE id = ? AND user_id = ?').get(c.id, user.id) as EndRow | undefined
      if (!row || row.state === 'dismissed') continue
      // What the user edited keeps their words; the night may still close it.
      const state = c.state === 'done' ? 'done' : row.state === 'done' ? 'open' : row.state
      if (row.edited) db.prepare('UPDATE agent_loose_ends SET state = ?, updated_at = ? WHERE id = ?').run(state, now, row.id)
      else db.prepare('UPDATE agent_loose_ends SET what = ?, why = ?, due = ?, kind = ?, state = ?, updated_at = ? WHERE id = ?').run(c.what, c.why, c.when, c.kind, state, now, row.id)
    } else if (c.source) {
      db.prepare("INSERT INTO agent_loose_ends (id, user_id, what, why, kind, source_kind, source_id, source_title, due, state, mark, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?)").run(randomUUID(), user.id, c.what, c.why, c.kind, c.source.kind, c.source.id, c.source.title, c.when, marks.get(`${c.source.kind}:${c.source.id}`) ?? null, now, now)
    }
  }
  // The night looked at these records as they are now: the list stands against that.
  for (const [key, mark] of marks) {
    const [kind, ...id] = key.split(':')
    db.prepare('UPDATE agent_loose_ends SET mark = ? WHERE user_id = ? AND source_kind = ? AND source_id = ?').run(mark, user.id, kind, id.join(':'))
  }
  const extra = db.prepare("SELECT id FROM agent_loose_ends WHERE user_id = ? AND state = 'open' ORDER BY due IS NULL, due DESC, updated_at DESC LIMIT -1 OFFSET ?").all(user.id, OPEN_ENDS) as { id: string }[]
  for (const e of extra) db.prepare('DELETE FROM agent_loose_ends WHERE id = ?').run(e.id)
}

const marksOf = (r: Records): Map<string, string> =>
  new Map([
    ...r.chats.map((c) => [`chat:${c.id}`, chatMark(c.id)] as [string, string]),
    ...r.events.map((e) => [`event:${e.id}`, hashOf.event(e)] as [string, string]),
    ...r.todos.map((t) => [`todo:${t.id}`, hashOf.todo(t)] as [string, string]),
    ...r.tasks.map((t) => [`task:${t.id}`, hashOf.task(t)] as [string, string]),
  ])

/** The night run: reads what is new and brings the list up to date. Nothing new: no model is asked. */
export async function dream(user: User, o: { asked?: boolean; signal?: AbortSignal } = {}): Promise<{ read: boolean; couldNotSee: string[] }> {
  const signal = o.signal ?? new AbortController().signal
  const prefs = checkinPrefs(user.id)
  const s = stateOf(user.id)
  const started = clock()
  const today = localNow(started, accountZone(user)).date
  const records = await gather(user, prefs, s.night_at ?? started - 3 * 864e5)
  const seen = fingerprint(records)
  if (!records.chats.length && seen === s.seen_hash) {
    set(user.id, { night_day: today, night_at: started })
    return { read: false, couldNotSee: records.couldNotSee }
  }
  const marks = marksOf(records)
  const empty = !records.chats.length && !records.events.length && !records.todos.length && !records.tasks.length
  if (!empty) {
    const ask = asker(user, await modelFor(user, 'night', prefs), today, signal, !!o.asked)
    const changes = readDream(await ask(DREAM_PROMPT, dreamInput(records)), records)
    // Not the answer asked for: tried again next night from the same point.
    if (!changes) throw new HttpError(502, 'The model did not answer in the form asked')
    applyChanges(user, changes, marks)
  }
  set(user.id, { night_day: today, night_at: started, seen_hash: seen })
  return { read: !empty, couldNotSee: records.couldNotSee }
}

// --- the morning ------------------------------------------------------------------------------------

/** Whether the record a point rests on is as it was when the night read it, checked right before posting. */
async function stillStands(user: User, p: Point, records: Records, zone: string): Promise<boolean> {
  const { kind, id } = p.source
  if (kind === 'chat') {
    const end = database().prepare('SELECT mark FROM agent_loose_ends WHERE id = ? AND user_id = ?').get(p.key.slice(4), user.id) as { mark: string | null } | undefined
    return readable(user.id, id) && (end?.mark == null || end.mark === chatMark(id))
  }
  const end = p.key.startsWith('end:') ? (database().prepare('SELECT mark FROM agent_loose_ends WHERE id = ? AND user_id = ?').get(p.key.slice(4), user.id) as { mark: string | null } | undefined) : undefined
  if (kind === 'event') {
    const now = (await events(user, records.today, zone, [])).find((e) => e.id === id)
    const before = records.events.find((e) => e.id === id)
    const mark = end?.mark ?? (before && hashOf.event(before))
    return !!now && (mark == null || mark === hashOf.event(now))
  }
  if (kind === 'todo') {
    const now = (await todos(user, records.today, zone, [])).find((t) => t.id === id)
    const before = records.todos.find((t) => t.id === id)
    const mark = end?.mark ?? (before && hashOf.todo(before))
    return !!now && (mark == null || mark === hashOf.todo(now))
  }
  const now = backgroundTasks(user, zone).find((t) => t.id === id)
  return !!now && (end?.mark == null || end.mark === hashOf.task(now))
}

type Declined = Partial<Record<CardKind, number[]>>
/** Which actions may be offered: what can be done here, without the kinds turned down twice lately. */
function offered(user: User, records: Records, declined: Declined): Set<CardKind> {
  const out: CardKind[] = ['chat', ...(records.recent.length >= 3 ? ['project' as const] : []), ...(tasksEnabled() ? ['task' as const] : []), ...(calendarConnected(user) && checkinPrefs(user.id).calendar ? ['event' as const] : [])]
  return new Set(out.filter((k) => (declined[k] ?? []).filter((at) => clock() - at < 30 * 864e5).length < 2))
}

const VERB: Record<CardKind, string> = { chat: 'Start the chat', project: 'Set it up', task: 'Set up the task', event: 'Add to calendar' }

/** A card as it is stored: what it shows, and (`data`) exactly what pressing it does. */
export type StoredCard = CheckinCard & { data: CardDraft & { thread?: string; project?: number; moved?: string[]; eventId?: string; task?: string } }

async function cardOf(user: User, draft: CardDraft, zone: string): Promise<StoredCard | undefined> {
  const base = { kind: draft.type, state: 'open' as const, verb: VERB[draft.type], data: draft }
  if (draft.type === 'chat') return { ...base, title: draft.title, rows: [['A new chat', draft.title]], body: draft.question }
  if (draft.type === 'project') return { ...base, title: `Put these chats in a project`, rows: [['New project', draft.name], ['Moves into it', draft.chats.map((c) => c.title).join(' · ')]] }
  if (draft.type === 'task') return { ...base, title: draft.title, rows: [['Background task', draft.title], ['Runs', draft.date ? `once, on ${draft.date}` : 'when you say, in the form']], body: draft.instruction }
  try {
    const prepared = await prepareCalendarCall(user, 'calendar_create_event', eventArgs(draft), zone)
    return prepared.summary ? { ...base, title: prepared.summary.title, rows: prepared.summary.rows } : undefined
  } catch (e) {
    console.warn('[checkin] event card:', (e as Error).message)
    return undefined
  }
}
const eventArgs = (d: Extract<CardDraft, { type: 'event' }>) => ({ title: d.title, start: `${d.date}T${d.start}`, end: `${d.date}T${d.end}` })

const report = (user: User, r: Omit<CheckinReport, 'at'>): CheckinReport => {
  const full = { at: clock(), ...r }
  set(user.id, { last: JSON.stringify(full) })
  tellPages(user.id, 'tasks', { checkin: true })
  return full
}

/** Whether the last message was answered: something said to the assistant after it, or a card pressed. */
function settle(user: User) {
  const s = stateOf(user.id)
  if (!s.posted_message || s.settled) return
  const thread = assistantThreadId(user.id)
  const answered = !!thread && !!database().prepare("SELECT 1 FROM agent_messages WHERE thread_id = ? AND id > ? AND role = 'user' LIMIT 1").get(thread, s.posted_message)
  set(user.id, { settled: 1, streak: answered ? 0 : s.streak + 1 })
}

/**
 * The morning: judge, and only when something passes, write it into the assistant. `asked` is "Do it
 * now": it ignores the day and hour, says what it considered, and still sends at most one a day.
 */
export async function morningRun(user: User, o: { asked?: boolean; signal?: AbortSignal; couldNotSee?: string[] } = {}): Promise<CheckinReport> {
  const signal = o.signal ?? new AbortController().signal
  const prefs = checkinPrefs(user.id)
  const zone = accountZone(user)
  const today = localNow(clock(), zone).date
  const quiet = (summary: string, considered: CheckinReport['considered'] = [], couldNotSee: string[] = []) => report(user, { posted: false, summary, considered, couldNotSee })
  const before = stateOf(user.id)
  const sentToday = before.posted_day === today
  if (!o.asked) {
    if (sentToday) return quiet('Today’s message is sent already.')
    // Away since the last one, and it sits unanswered: one is enough to come back to.
    if (before.posted_at && !before.settled && (before.seen_at ?? 0) < before.posted_at && !answeredSince(user, before.posted_message)) return quiet('The last message is still waiting to be seen.')
  }
  // Trying it out ("Do it now") says nothing about whether the last message was answered.
  if (!o.asked) settle(user)
  const s = stateOf(user.id)
  const bar = barOf(s.streak, prefs.pace)
  if (!o.asked && bar === 2 && s.posted_at && clock() - s.posted_at < 3 * 864e5) return quiet('Several messages went unanswered: at most one every few days now.')
  const records = await gather(user, prefs, null)
  const couldNotSee = [...new Set([...records.couldNotSee, ...(o.couldNotSee ?? [])])]
  records.couldNotSee = couldNotSee
  const shown = couldNotSee.filter((c) => c !== 'your mail')
  if (!anythingToJudge(records)) return quiet('Nothing worth bringing up right now: there is nothing open, due or on today.', [], shown)
  const raised: Raised = new Map(Object.entries(parse<Record<string, { hash: string; on: string }>>(s.raised, {})))
  const model = await modelFor(user, 'morning', prefs)
  const ask = asker(user, model, today, signal, !!o.asked)
  const declined = parse<Declined>(s.declined, {})
  // Today's is sent: judge and say so, but write nothing.
  const judged: Judged = await morning(records, { raised, bar, cards: offered(user, records, declined), decide: ask, write: sentToday ? null : ask })
  if (sentToday) return quiet('Today’s message was sent already, so no second one.', judged.considered, shown)
  if (!judged.message) return quiet('Nothing worth bringing up right now.', judged.considered, shown)

  // Right before posting: what moved on since the night is dropped.
  const standing: typeof judged.message.points = []
  for (const p of judged.message.points) {
    if (await stillStands(user, p.point, records, zone)) standing.push(p)
    else judged.considered.push({ about: p.title, included: false, reason: 'It moved on since last night.' })
  }
  if (!standing.length) return quiet('Nothing worth bringing up right now: what there was has moved on.', judged.considered.filter((c) => !c.included), shown)
  const points: CheckinPoint[] = []
  for (const p of standing) {
    const card = p.card ? await cardOf(user, p.card, zone) : undefined
    points.push({ title: p.title, text: p.text, source: p.point.source, ...(card ? { card } : {}) })
  }
  // A greeting written over a point that fell away may speak of it.
  const greeting = standing.length === judged.message.points.length ? judged.message.greeting : ''

  if (!assistantShown(user.id)) return quiet('The assistant is switched off.')
  const thread = await ensureAssistant(user)
  // Never into the middle of an answer.
  for (let waited = 0; runActive(thread) && waited < 20 * 60_000; waited += 5000) await new Promise((r) => setTimeout(r, 5000))
  if (runActive(thread)) return quiet('The assistant was busy.')
  const meta: CheckinMeta = { kind: 'checkin', greeting, points }
  const message = postCheckin(user, thread, messageText(greeting, points), meta)
  for (const p of standing) raised.set(p.point.key, { hash: p.point.hash, on: today })
  const cut = addDays(today, -60)
  set(user.id, { posted_day: today, posted_at: clock(), posted_message: message, settled: 0, raised: JSON.stringify(Object.fromEntries([...raised].filter(([, v]) => v.on > cut))) })
  if (prefs.notify)
    notify(user, { source: 'agents.checkin', title: assistantName(assistantPrefs(user.id)), body: greeting || points[0].title, action: { app: 'agents', props: { thread } }, tag: 'agents-checkin' })
  return report(user, { posted: true, summary: `Posted in ${assistantName(assistantPrefs(user.id))}.`, considered: judged.considered, couldNotSee: shown })
}

const answeredSince = (user: User, message: number | null) => {
  const thread = assistantThreadId(user.id)
  return !!thread && !!message && !!database().prepare("SELECT 1 FROM agent_messages WHERE thread_id = ? AND id > ? AND role = 'user' LIMIT 1").get(thread, message)
}

// --- when -------------------------------------------------------------------------------------------

const going = new Map<number, Promise<unknown>>()

/** Why it is off beyond its own switch. */
const blocked = (user: User): string | null => (!assistantShown(user.id) ? 'The assistant is switched off (Settings → Agents → Assistant), so there is no check-in.' : null)

/** What is due for one account now, if anything: the night, then the morning. */
function due(user: User, now: number): { night: boolean; morning: boolean } | null {
  const prefs = checkinPrefs(user.id)
  if (!prefs.on || blocked(user)) return null
  const s = stateOf(user.id)
  if (s.retry_at && s.retry_at > now) return null
  const local = localNow(now, accountZone(user))
  const at = minutes(local.time)
  // Later dates only: flying west repeats a date, which has had its run.
  const night = local.date > (s.night_day ?? '') && at >= Math.min(minutes(NIGHT_AT), Math.max(0, minutes(prefs.time) - 60))
  const time = minutes(prefs.time)
  const morning =
    local.date > (s.morning_day ?? '') && prefs.days.includes(weekdayOf(local.date)) && at >= time && at < time + WINDOW_HOURS * 60 &&
    // Two mornings are never close together, however the zones moved.
    (!s.posted_at || now - s.posted_at >= 8 * 3600_000)
  return night || morning ? { night, morning } : null
}

async function runFor(user: User, what: { night: boolean; morning: boolean }) {
  const today = () => localNow(clock(), accountZone(user)).date
  try {
    let couldNotSee: string[] = []
    // The morning has its night first, also when the night's time went by with the server down.
    if (what.night || (what.morning && stateOf(user.id).night_day !== today())) couldNotSee = (await dream(user)).couldNotSee
    if (what.morning) {
      await morningRun(user, { couldNotSee })
      set(user.id, { morning_day: today(), retry_at: null })
    }
  } catch (e) {
    const prefs = checkinPrefs(user.id)
    const local = localNow(clock(), accountZone(user))
    const why = e instanceof Waiting || e instanceof HttpError ? e.message : 'something went wrong'
    if (!(e instanceof Waiting || e instanceof HttpError)) console.error('[checkin]', (e as Error).message)
    // No model, no message: tried again while the morning lasts, and the next night catches up.
    const late = minutes(local.time) + RETRY_MS() / 60_000 >= minutes(prefs.time) + WINDOW_HOURS * 60
    report(user, { posted: false, summary: `It did not run: ${why}.${late ? ' Tomorrow catches up.' : ' Tried again later.'}`, considered: [], couldNotSee: [] })
    set(user.id, late ? { morning_day: local.date, night_day: local.date, retry_at: null } : { retry_at: clock() + RETRY_MS() })
  }
}

/** One look over the accounts that have it on. Answers when what it started is done (the checks wait). Never rejects. */
export function checkinTick(): Promise<unknown> {
  if (isShuttingDown()) return Promise.resolve()
  const rows = database().prepare('SELECT user_id FROM state WHERE key = ?').all(CHECKIN_KEY) as { user_id: number }[]
  const all = accounts()
  const started: Promise<unknown>[] = []
  for (const { user_id } of rows) {
    const user = all.find((u) => u.id === user_id)
    if (!user || going.has(user.id)) continue
    const what = due(user, clock())
    if (!what) continue
    const p = withoutPrivateRequest(() => runFor(user, what))
      .catch((e: Error) => console.error('[checkin]', e.message))
      .finally(() => going.delete(user.id))
    going.set(user.id, p)
    started.push(p)
  }
  return Promise.all(started)
}

/** "Do it now" in Settings: reads what is new, judges, and posts only what passes. */
export async function checkinNow(user: User): Promise<CheckinReport> {
  const why = blocked(user)
  if (why) throw new HttpError(409, why)
  if (going.has(user.id)) throw new HttpError(409, 'It is running already')
  // Not tied to the request: closing Settings leaves it to finish.
  const run = withoutPrivateRequest(async () => {
    try {
      const { couldNotSee } = await dream(user, { asked: true })
      return await morningRun(user, { asked: true, couldNotSee })
    } catch (e) {
      if (e instanceof Waiting) throw new HttpError(502, e.message)
      throw e
    }
  })
  going.set(user.id, run)
  try {
    return await run
  } finally {
    going.delete(user.id)
  }
}

let started = false
/** Runs with the scheduler of the background tasks (AGENT_TASKS). */
export function startCheckin() {
  if (started || !tasksEnabled()) return
  started = true
  setInterval(() => void checkinTick(), TICK_MS()).unref()
}

// --- the cards --------------------------------------------------------------------------------------

const pressing = new Set<string>()

function ownMessage(user: User, id: number): { meta: CheckinMeta; thread: string } {
  const row = database().prepare("SELECT m.meta, m.thread_id FROM agent_messages m JOIN agent_threads t ON t.id = m.thread_id WHERE m.id = ? AND t.user_id = ? AND t.assistant = 1 AND m.role = 'report'").get(id, user.id) as { meta: string | null; thread_id: string } | undefined
  const meta = parse<CheckinMeta | null>(row?.meta, null)
  if (!row || meta?.kind !== 'checkin') throw new HttpError(404, 'That message is not there any more')
  return { meta, thread: row.thread_id }
}

/** Turning something down: that loose end waits a week, the second time it is gone, and its kind of action gets rarer. */
function declinedPoint(user: User, point: CheckinPoint, kind: CardKind, message: number) {
  const s = stateOf(user.id)
  const declined = parse<Declined>(s.declined, {})
  declined[kind] = [...(declined[kind] ?? []), clock()].slice(-5)
  set(user.id, { declined: JSON.stringify(declined), ...(s.posted_message === message && !s.settled ? { settled: 1, streak: s.streak + 1 } : {}) })
  if (!point.source) return
  const today = localNow(clock(), accountZone(user)).date
  database()
    .prepare("UPDATE agent_loose_ends SET declined = declined + 1, state = CASE WHEN declined >= 1 THEN 'dismissed' ELSE 'snoozed' END, until = CASE WHEN declined >= 1 THEN NULL ELSE ? END, updated_at = ? WHERE user_id = ? AND source_kind = ? AND source_id = ? AND state = 'open'")
    .run(addDays(today, 7), clock(), user.id, point.source.kind, point.source.id)
}

/** Carries out a card from what was stored with the message. */
async function carryOut(user: User, card: StoredCard): Promise<CheckinCard['result']> {
  const d = card.data
  if (d.type === 'chat') {
    const thread = await createThread(user, { mode: 'quick' })
    database().prepare("UPDATE agent_threads SET title = ?, title_source = 'auto' WHERE id = ? AND user_id = ?").run(d.title, thread.id, user.id)
    d.thread = thread.id
    return { text: 'The chat is ready, with the question in its message box.', thread: thread.id, undo: true }
  }
  if (d.type === 'project') {
    const there = d.chats.filter((c) => {
      const t = threadRow(user.id, c.id)
      return !!t && !t.archived && !t.assistant && t.project_id === null && t.quick === 0
    })
    if (!there.length) throw new HttpError(409, 'Those chats are not there to move any more')
    const project = createProject(user, { name: d.name })
    for (const c of there) await updateThread(user, c.id, { projectId: project.id })
    d.project = project.id
    d.moved = there.map((c) => c.id)
    return { text: `Made the project “${project.name}” with ${there.length === 1 ? 'one chat' : `${there.length} chats`} in it.`, undo: true }
  }
  if (d.type === 'event') {
    const zone = accountZone(user)
    const prepared = await prepareCalendarCall(user, 'calendar_create_event', eventArgs(d), zone)
    if (JSON.stringify(prepared.summary?.rows) !== JSON.stringify(card.rows)) throw new HttpError(409, 'Your calendars changed since: this would do something else now than the card says')
    const made = JSON.parse(await prepared.run()) as { created?: { id?: string } }
    d.eventId = made.created?.id
    return { text: 'Added to your calendar.', ...(d.eventId ? { undo: true } : {}) }
  }
  throw new HttpError(400, 'This one is filled in in its form')
}

async function takeBack(user: User, card: StoredCard): Promise<string> {
  const d = card.data
  if (d.type === 'chat') {
    if (d.thread && database().prepare('SELECT 1 FROM agent_messages WHERE thread_id = ? LIMIT 1').get(d.thread)) throw new HttpError(409, 'Something was said in that chat already: delete it from the list if you want it gone')
    if (d.thread && threadRow(user.id, d.thread)) deleteThread(user, d.thread)
    return 'The chat is gone again.'
  }
  if (d.type === 'project') {
    for (const id of d.moved ?? []) if (threadRow(user.id, id)?.project_id === d.project) await updateThread(user, id, { projectId: null })
    const left = database().prepare('SELECT 1 FROM agent_threads WHERE user_id = ? AND project_id = ? LIMIT 1').get(user.id, d.project ?? -1)
    if (d.project && !left) deleteProject(user, d.project)
    return 'The chats are back where they were.'
  }
  if (d.type === 'event' && d.eventId) {
    const prepared = await prepareCalendarCall(user, 'calendar_delete_event', { event_id: d.eventId }, accountZone(user))
    await prepared.run()
    return 'Removed from your calendar again.'
  }
  throw new HttpError(400, 'There is nothing to undo here')
}

/**
 * A button on a card. `do` and `not_now` work on a card that is still open, once; `undo` on one that
 * is done; `filled` says the task form this card opened was saved.
 */
export async function pressCard(user: User, body: { message?: unknown; point?: unknown; action?: unknown; task?: unknown }): Promise<{ meta: CheckinMeta }> {
  const id = Number(body.message)
  const index = Number(body.point)
  const key = `${id}:${index}`
  if (!Number.isSafeInteger(id) || !Number.isSafeInteger(index)) throw new HttpError(400, 'Which card?')
  if (pressing.has(key)) throw new HttpError(409, 'Busy with it already')
  pressing.add(key)
  try {
    const { meta, thread } = ownMessage(user, id)
    const point = meta.points[index]
    const card = point?.card as StoredCard | undefined
    if (!card) throw new HttpError(404, 'No such card')
    const save = () => {
      database().prepare('UPDATE agent_messages SET meta = ? WHERE id = ?').run(JSON.stringify(meta), id)
      tellPages(user.id, 'tasks', { thread })
    }
    const used = () => set(user.id, { streak: 0, ...(stateOf(user.id).posted_message === id ? { settled: 1 } : {}) })
    if (body.action === 'undo') {
      if (card.state !== 'done' || !card.result?.undo) throw new HttpError(409, 'There is nothing to undo here')
      card.result = { text: await takeBack(user, card) }
      card.state = 'undone'
      save()
      return { meta }
    }
    if (card.state !== 'open') throw new HttpError(409, 'This one was answered already')
    if (body.action === 'not_now') {
      card.state = 'declined'
      declinedPoint(user, point, card.kind, id)
    } else if (body.action === 'filled') {
      if (card.data.type !== 'task') throw new HttpError(400, 'This card is not a task')
      card.data.task = getTask(user, String(body.task)).id
      card.state = 'done'
      card.result = { text: 'The task is made: it is in Agents → Tasks.' }
      used()
    } else if (body.action === 'do') {
      try {
        card.result = await carryOut(user, card)
        card.state = 'done'
        used()
      } catch (e) {
        if (!(e instanceof HttpError)) console.error('[checkin] card:', (e as Error).message)
        card.state = 'failed'
        card.result = { text: e instanceof HttpError || e instanceof Error ? e.message : 'It did not work' }
      }
    } else throw new HttpError(400, 'Do what?')
    save()
    return { meta }
  } finally {
    pressing.delete(key)
  }
}

// --- the API ----------------------------------------------------------------------------------------

export function checkinStatus(user: User): CheckinStatus {
  const s = stateOf(user.id)
  return { zone: accountZone(user), last: parse<CheckinReport | null>(s.last, null), blocked: blocked(user) ?? (tasksEnabled() ? null : 'Scheduled work is switched off on this server, so it only runs with Do it now.'), quieter: barOf(s.streak, checkinPrefs(user.id).pace) > 0 }
}

/** /api/agents/checkin…; answers whether it handled the request. */
export async function handleCheckinApi(req: IncomingMessage, res: ServerResponse, path: string, method: string, user: User): Promise<boolean> {
  if (path === '/api/agents/checkin' && (method === 'GET' || method === 'HEAD')) return json(res, 200, { status: checkinStatus(user), ends: listEnds(user) }), true
  if (path === '/api/agents/checkin/now' && method === 'POST') return json(res, 200, await checkinNow(user)), true
  if (path === '/api/agents/checkin/card' && method === 'POST') return json(res, 200, await pressCard(user, await readJson(req, 1024))), true
  if (path === '/api/agents/checkin/ends' && method === 'DELETE') return forgetEnds(user), json(res, 200, { ok: true }), true
  const one = /^\/api\/agents\/checkin\/ends\/([0-9a-f-]{36})$/.exec(path)
  if (one && method === 'PATCH') return json(res, 200, editEnd(user, one[1], await readJson(req, 4096))), true
  if (one && method === 'DELETE') return deleteEnd(user, one[1]), json(res, 200, { ok: true }), true
  return false
}
