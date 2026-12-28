// The account's time zone (src/data/timeZone.ts, server/accountZone.ts): which zones count as the
// same, what a stored value is made of, when a device's zone is taken over, asked about or left
// alone, the Calendar's second hour column on days the clocks change, which zone the server goes by,
// and moving scheduled agent tasks to another zone. Everything happens in this process and a scratch
// DATA_DIR; nothing leaves the machine.
//
//   pnpm check:time-zone

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ZoneCheck } from '../src/data/timeZone.ts'

// The device's clock, for hoursIn: set before the first Date.
process.env.TZ = 'Europe/Amsterdam'
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'mvlos-time-zone-'))
process.env.AGENT_TASKS = 'off'

let failed = 0
const check = (what: string, ok: boolean, extra?: unknown) => {
  console.log(ok ? 'PASS' : 'FAIL', what, ok || extra === undefined ? '' : JSON.stringify(extra))
  if (!ok) failed++
}

try {
  const z = await import('../src/data/timeZone.ts')
  const winter = Date.UTC(2026, 11, 28, 12)

  // --- comparing --------------------------------------------------------------------------------------
  check('an old name is the same zone', z.sameZone('Asia/Calcutta', 'Asia/Kolkata', winter))
  check('zones whose clocks agree all year are the same', z.sameZone('Europe/Amsterdam', 'Europe/Brussels', winter) && z.sameZone('Asia/Tokyo', 'Asia/Seoul', winter))
  check('equal now, different in summer: not the same', !z.sameZone('America/Denver', 'America/Phoenix', winter) && !z.sameZone('Europe/Amsterdam', 'Africa/Lagos', winter))
  check('the same offsets, changing on other days: not the same', !z.sameZone('Europe/Athens', 'Asia/Beirut', winter))
  check('and not the same the other way round, seen in summer', !z.sameZone('America/Los_Angeles', 'America/Phoenix', Date.UTC(2026, 6, 1)))
  check('a zone nobody knows is only itself', !z.sameZone('Not/AZone', 'UTC', winter) && z.sameZone('Not/AZone', 'Not/AZone', winter))

  // --- the stored value ---------------------------------------------------------------------------------
  const norm = (v: unknown) => JSON.stringify(z.normalizeAccountZone(v))
  check('nothing stored: no zone, asking', [undefined, null, 'x', 3, {}].every((v) => norm(v) === '{"zone":null,"ask":true}'))
  check('a stored zone and switch are kept', norm({ zone: 'Asia/Tokyo', ask: false }) === '{"zone":"Asia/Tokyo","ask":false}')
  check('junk zones are dropped', ['Not/AZone', '../etc', '+02:00', '', 'x'.repeat(200), 7].every((zone) => z.normalizeAccountZone({ zone }).zone === null))
  check('browsers that hide their zone say nothing', ['UTC', 'Etc/UTC', 'Etc/GMT+3', 'GMT', 'Atlantic/Reykjavik', '', undefined].every((v) => z.knownZone(v) === null) && z.knownZone('Europe/London') === 'Europe/London')

  // --- in words -----------------------------------------------------------------------------------------
  check('places', z.zonePlace('America/Argentina/Buenos_Aires') === 'Buenos Aires' && z.zonePlace('Asia/Calcutta') === 'Kolkata' && z.zonePlace('UTC') === 'UTC')
  check('gaps', z.zoneGap('Europe/Amsterdam', 'Asia/Tokyo', winter) === '8 hours behind' && z.zoneGap('Asia/Kolkata', 'Europe/Amsterdam', winter) === '4 hours 30 minutes ahead' && z.zoneGap('Europe/London', 'Europe/Amsterdam', winter) === '1 hour behind' && z.zoneGap('America/Denver', 'America/Phoenix', winter) === null)
  check('offsets', z.offsetText(330) === 'UTC+5:30' && z.offsetText(-180) === 'UTC−3' && z.offsetText(0) === 'UTC')

  // --- ask, adopt or stay quiet ---------------------------------------------------------------------------
  const ams = { zone: 'Europe/Amsterdam', ask: true }
  const answer = (o: Partial<ZoneCheck>) => z.checkZone({ loaded: true, device: 'Asia/Tokyo', stored: ams, used: true, settled: [], ...o }, winter)
  const quiet = (o: Partial<ZoneCheck>) => answer(o).do === 'nothing'
  const asked = answer({})
  check('a device somewhere else asks', asked.do === 'ask' && asked.pair.device === 'Asia/Tokyo' && asked.pair.account === 'Europe/Amsterdam')
  check('not before the account has loaded, nor taking a zone over then', quiet({ loaded: false }) && quiet({ loaded: false, stored: z.DEFAULT_ACCOUNT_ZONE }))
  const first = answer({ stored: z.DEFAULT_ACCOUNT_ZONE, used: false })
  check('the first device gives the account its zone', first.do === 'adopt' && first.zone === 'Asia/Tokyo')
  check('a hidden zone neither asks nor is taken over', ['UTC', 'Atlantic/Reykjavik'].every((device) => quiet({ device }) && quiet({ device, stored: z.DEFAULT_ACCOUNT_ZONE })))
  check('nobody at the page: quiet', quiet({ used: false }))
  check('switched off: quiet', quiet({ stored: { ...ams, ask: false } }))
  const home = answer({ device: 'Europe/Brussels' })
  check('at home, under another name too: quiet, and an earlier Keep is forgotten', home.do === 'nothing' && home.home)
  const kept = { device: 'Asia/Tokyo', account: 'Europe/Amsterdam' }
  const stay = answer({ settled: [kept] })
  check('kept for this pair: quiet, and still kept', stay.do === 'nothing' && !stay.home && quiet({ settled: [kept], device: 'Asia/Seoul' }))
  check('kept for another pair: asks', !quiet({ settled: [kept], device: 'America/New_York' }) && !quiet({ settled: [kept], stored: { zone: 'Europe/London', ask: true } }))

  // --- the Calendar's second column -------------------------------------------------------------------------
  const line = (hours: string[], h: number) => hours[h - 1]
  const plain = z.hoursIn('Asia/Kolkata', new Date(2026, 11, 28))
  check('half hours', plain.length === 23 && line(plain, 9) === '13:30' && line(z.hoursIn('Asia/Kathmandu', new Date(2026, 11, 28)), 9) === '13:45')
  const spring = z.hoursIn('Asia/Tokyo', new Date(2026, 2, 29))
  check('the day the clocks go forward: 02:00 is skipped, later hours are one less apart', line(spring, 1) === '09:00' && line(spring, 2) === '' && line(spring, 3) === '10:00' && line(spring, 23) === '06:00', spring)
  const autumn = z.hoursIn('Asia/Tokyo', new Date(2026, 9, 25))
  check('the day they go back', line(autumn, 1) === '08:00' && line(autumn, 2) === '09:00' && line(autumn, 3) === '11:00', autumn)
  const newYork = z.hoursIn('America/New_York', new Date(2026, 2, 8))
  check('the day the other zone\'s clocks change', line(newYork, 7) === '01:00' && line(newYork, 8) === '03:00', newYork)
  const week = z.zoneColumn('Asia/Tokyo', Array.from({ length: 7 }, (_, i) => new Date(2026, 2, 23 + i)))
  check('a week with a change: the column is the other days\', that day has its own hours', line(week.hours, 9) === '17:00' && week.own.slice(0, 6).every((x) => x === null) && line(week.own[6]!, 1) === '' && line(week.own[6]!, 9) === '16:00', week.own[6])

  // --- the server ---------------------------------------------------------------------------------------------
  const { database, encrypt } = await import('../server/db.ts')
  const { accounts } = await import('../server/auth.ts')
  const { writeState } = await import('../server/state.ts')
  const { accountZone } = await import('../server/accountZone.ts')
  const { taskPrefsOf, reminderTimes } = await import('../server/tasks.ts')
  const checkin = await import('../server/agentCheckin.ts')
  const tasks = await import('../server/agentTasks.ts')
  const db = database()
  for (const id of [1, 2]) db.prepare('INSERT INTO users (id, github_id, login, github_token, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, id, `zone-${id}`, encrypt('none'), winter, winter)
  const [ann, ben] = [1, 2].map((id) => accounts().find((u) => u.id === id)!)

  check('no zone anywhere: UTC', accountZone(ann) === 'UTC')
  writeState(ann, 'tasks', { value: { morning: '08:30', timeZone: 'America/New_York' } })
  check('then what the Tasks app kept', accountZone(ann) === 'America/New_York')
  checkin.noteZone(ann.id, 'Europe/London')
  check('then where a device was last used', accountZone(ann) === 'Europe/London')
  checkin.noteZone(ann.id, 'UTC')
  check('a hidden zone does not replace that', accountZone(ann) === 'Europe/London')
  writeState(ann, 'timezone', { value: { zone: null, ask: false } })
  check('a stored value without a zone changes nothing', accountZone(ann) === 'Europe/London')
  writeState(ann, 'timezone', { value: { zone: 'Asia/Tokyo', ask: true } })
  checkin.noteZone(ann.id, 'Europe/London')
  check('the account\'s own zone comes first, wherever a device is', accountZone(ann) === 'Asia/Tokyo' && checkin.checkinStatus(ann).zone === 'Asia/Tokyo' && accountZone(ben) === 'UTC')
  check('reminders of all-day tasks come in the account\'s morning', reminderTimes({ due: '2026-12-29', allDay: true, completed: false }, taskPrefsOf(ann))[0] === Date.parse('2026-12-29T08:30:00+09:00'))

  // --- moving agent tasks ----------------------------------------------------------------------------------------
  let now = Date.UTC(2026, 11, 28, 12)
  tasks.setTaskClock(() => now)
  const make = (user: typeof ann, title: string, schedule: unknown, timezone = 'Europe/Amsterdam') => tasks.createTask(user, { title, instruction: 'x', schedule, timezone }).id
  const row = (id: string) => db.prepare('SELECT * FROM agent_tasks WHERE id = ?').get(id) as Record<string, any>
  const daily = make(ann, 'daily', { kind: 'daily', time: '09:00' })
  const weekdays = make(ann, 'weekdays', { kind: 'weekdays', time: '09:00' })
  const weekly = make(ann, 'weekly, in Brussels', { kind: 'weekly', time: '09:00', days: [3] }, 'Europe/Brussels')
  const cron = make(ann, 'cron', { kind: 'cron', expr: '30 6 * * *' })
  const paused = make(ann, 'paused', { kind: 'daily', time: '10:00' })
  tasks.updateTask(ann, paused, { status: 'paused' })
  const once = make(ann, 'once', { kind: 'once', at: now + 86400_000 })
  const elsewhere = make(ann, 'elsewhere', { kind: 'daily', time: '09:00' }, 'America/New_York')
  const over = make(ann, 'over', { kind: 'daily', time: '09:00' })
  db.prepare("UPDATE agent_tasks SET status = 'completed', next_run_at = NULL WHERE id = ?").run(over)
  const theirs = make(ben, 'theirs', { kind: 'daily', time: '09:00' })
  // A mail task with mail waiting (there is no mail account here, so its schedule is written straight in).
  const mail = make(ann, 'mail', { kind: 'daily', time: '09:00' })
  db.prepare('UPDATE agent_tasks SET schedule = ?, next_run_at = NULL, mail_dropped = 2 WHERE id = ?').run(JSON.stringify({ kind: 'mail', account: 1, accountLabel: 'Mail', mailbox: null, filters: {}, windowMs: 60_000, maxPerHour: 4 }), mail)
  db.prepare("INSERT INTO agent_task_mail (task_id, user_id, account_id, email_id, received_at, added_at, meta) VALUES (?, 1, 1, 'm1', ?, ?, '{}')").run(mail, now, now)
  // One whose time has come, its start still spread out over the next minutes.
  const starting = make(ann, 'starting', { kind: 'daily', time: '12:59' })
  db.prepare('UPDATE agent_tasks SET next_run_at = ? WHERE id = ?').run(now - 1, starting)

  const untouched = [once, elsewhere, over, theirs, mail]
  const before = untouched.map((id) => JSON.stringify(row(id)))
  const versions = [daily, weekly].map((id) => row(id).policy_version)
  check('the count says what would move', tasks.countTasksZone(ann, 'Europe/Amsterdam', 'Asia/Tokyo').count === 6, tasks.countTasksZone(ann, 'Europe/Amsterdam', 'Asia/Tokyo'))
  check('nothing to move between zones that are the same', tasks.countTasksZone(ann, 'Europe/Amsterdam', 'Europe/Brussels').count === 0 && tasks.moveTasksZone(ann, 'Europe/Amsterdam', 'Europe/Brussels').moved === 0 && row(daily).timezone === 'Europe/Amsterdam')
  const refused = (f: () => unknown) => {
    try {
      return f(), false
    } catch (e) {
      return (e as { status?: number }).status === 400
    }
  }
  check('an unknown zone is refused', refused(() => tasks.moveTasksZone(ann, 'Europe/Amsterdam', 'Not/AZone')) && refused(() => tasks.countTasksZone(ann, null, 'Asia/Tokyo')) && row(daily).timezone === 'Europe/Amsterdam')

  // Something fails half way: none have moved.
  db.exec(`CREATE TRIGGER stop_move BEFORE UPDATE ON agent_tasks WHEN NEW.id = '${paused}' BEGIN SELECT RAISE(ABORT, 'no'); END`)
  let threw = false
  try {
    tasks.moveTasksZone(ann, 'Europe/Amsterdam', 'Asia/Tokyo')
  } catch {
    threw = true
  }
  db.exec('DROP TRIGGER stop_move')
  check('all of them or none', threw && [daily, weekdays, cron, paused, starting].every((id) => row(id).timezone === 'Europe/Amsterdam'))

  const dueAt = row(starting).next_run_at
  check('they move', tasks.moveTasksZone(ann, 'Europe/Amsterdam', 'Asia/Tokyo').moved === 6 && [daily, weekdays, weekly, cron, paused, starting].every((id) => row(id).timezone === 'Asia/Tokyo'))
  // Runs start up to three minutes after their time.
  const near = (id: string, iso: string) => row(id).next_run_at >= Date.parse(iso) && row(id).next_run_at < Date.parse(iso) + 3 * 60_000
  check('at the same time of day, in the new zone', near(daily, '2026-12-29T09:00:00+09:00') && near(weekdays, '2026-12-29T09:00:00+09:00') && near(weekly, '2026-12-30T09:00:00+09:00') && near(cron, '2026-12-29T06:30:00+09:00'), [daily, weekdays, weekly, cron].map((id) => new Date(row(id).next_run_at).toISOString()))
  check('a paused one has no next run, and is still paused', row(paused).next_run_at === null && row(paused).status === 'paused')
  check('one about to start still does', row(starting).next_run_at === dueAt)
  check('one-offs, mail tasks, other zones, past tasks and other accounts are untouched', untouched.every((id, i) => JSON.stringify(row(id)) === before[i]))
  check('waiting mail is still waiting', (db.prepare('SELECT COUNT(*) AS n FROM agent_task_mail WHERE task_id = ? AND run_id IS NULL').get(mail) as { n: number }).n === 1)
  check('the policy version stays', [daily, weekly].every((id, i) => row(id).policy_version === versions[i]))
  check('asked again, there is nothing left to move', tasks.moveTasksZone(ann, 'Europe/Amsterdam', 'Asia/Tokyo').moved === 0)
} finally {
  rmSync(process.env.DATA_DIR!, { recursive: true, force: true })
}
console.log(failed ? `\n${failed} failed` : '\nAll good')
process.exit(failed ? 1 : 0)
