// Checks what happens when a model can't be reached (server/agentUnreachable.ts, agentBackup.ts),
// against the real server and stand-ins (agents-backup-fixture.ts): a chat never switches by itself
// but offers the backup; the short calls beside it use the backup quietly; tasks try again, then run
// on the backup or wait, without running a tool call twice; bank rules win; one notification says a
// model is down and one that it is back; what the backup costs is recorded.
//
//   node scripts/agents-backup.ts
//
// Exits 1 on any failure.

import { randomBytes } from 'node:crypto'
import { Server, check, finish, sleep } from './empires-harness.ts'
import { asPage } from './as-page.ts'
import { Local, startPaid, startSearch, type Ask, type Say } from './agents-backup-fixture.ts'

type J = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
const PAID = 'openai/gpt-5.5'

const report = (summary: string): Say => ({ calls: [{ name: 'task_report', arguments: { report: true, reason: 'Done', summary } }] })
/** Both stand-ins play the same parts, told apart by what they are asked. */
const play = (who: 'local' | 'backup') => (ask: Ask): Say => {
  if (ask.system.startsWith('You write the title')) return { content: JSON.stringify({ title: `Title from ${who}` }) }
  if (ask.system.startsWith('You suggest what a user')) return { content: '{"reply": ""}' }
  if (ask.system.startsWith('You compact')) return { content: `## Current state: summary by ${who}` }
  if (ask.tools.includes('task_report')) {
    if (ask.text.some((t) => t.includes('SEARCH FIRST')) && !ask.results) return { calls: [{ name: 'web_search', arguments: { query: 'once' } }] }
    return report(`Answered by ${who}.`)
  }
  if (ask.lastUser.startsWith('SEARCH') && !ask.results) return { calls: [{ name: 'web_search', arguments: { query: 'chat' } }] }
  return { content: `${who} says hello` }
}

const local = new Local(play('local'))
await local.start()
const paid = await startPaid(play('backup'))
const search = await startSearch()

const server = new Server({
  OLLAMA_URL: search.url, OLLAMA_API_KEY: 'fake-ollama', OPENAI_URL: paid.url, OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '',
  GITHUB_CLIENT_ID: 'x', GITHUB_CLIENT_SECRET: 'x', ADMIN_GITHUB_IDS: '1', AGENT_TASKS: 'on', AGENT_TASKS_TICK_MS: '200', NOTIFY_WATCH: 'off',
  AGENT_BACKUP_BRIEF_MS: '200,400', AGENT_BACKUP_LATER_MS: '700,700', AGENT_BACKUP_WINDOW_MS: '6000', AGENT_BACKUP_DOWN_MS: '1500',
  AGENT_BACKUP_PROBE_MS: '500', AGENT_PROBE_AFTER_MS: '300', AGENT_CONNECT_MS: '300', AGENT_FIRST_BYTE_MS: '1200', AGENT_BACKUP_RATE_SHORT_MS: '2000',
})
process.env.DATA_DIR = server.data
process.env.SESSION_SECRET ||= randomBytes(32).toString('hex')
const { database, encrypt, sha256 } = await import('../server/db.ts')
const now = Date.now()
const sid = randomBytes(24).toString('hex')
database().prepare('INSERT INTO users (id, github_id, login, github_token, created_at, updated_at) VALUES (1, 1, ?, ?, ?, ?)').run('admin-check', encrypt('none'), now, now)
database().prepare('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, 1, ?, ?)').run(sha256(sid), now, now + 86400_000)
await server.start()

const call = async (method: string, path: string, body?: unknown) =>
  fetch(`${server.origin}${path}`, { method, headers: { Cookie: `mvlos_sid=${sid}`, ...(await asPage(sid)), 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
const api = async <T = J>(method: string, path: string, body?: unknown): Promise<T> => {
  const res = await call(method, path, body)
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`)
  return (await res.json()) as T
}
const setState = (key: string, value: unknown) => api('PUT', `/api/state/${key}`, { value })
const events = async (res: Response) => (await res.text()).split('\n').filter(Boolean).map((l) => JSON.parse(l) as J)
const db = () => database()

try {
  const endpoint = await api('POST', '/api/agents/custom-openai', { name: 'Home machine', url: local.url })
  const LOCAL = `custom/${endpoint.endpoint.id}/muse`
  await api('PUT', '/api/agents/openai/key', { key: 'sk-check' })
  await setState('agents', { quickModel: LOCAL, deepModel: LOCAL, taskModel: LOCAL, titleModel: LOCAL, checkModel: LOCAL, replySuggestions: false })

  const newThread = async (extra: J = {}) => (await api('POST', '/api/agents/threads', { mode: 'quick', model: LOCAL, ...extra })).id as string
  const say = async (thread: string, text: string) => events(await call('POST', `/api/agents/threads/${thread}/messages`, { text }))
  const read = (thread: string) => api<{ thread: J; messages: J[] }>('GET', `/api/agents/threads/${thread}`)
  const retry = async (thread: string, model?: string) => {
    const res = await call('POST', `/api/agents/threads/${thread}/retry`, model ? { model } : {})
    return res.ok ? { status: res.status, events: await events(res), text: '' } : { status: res.status, events: [] as J[], text: await res.text() }
  }
  /** A model found down is remembered a moment: the next case starts clean. */
  const forget = () => db().prepare('DELETE FROM agent_outages').run()

  // --- a chat with someone at the screen -----------------------------------------------------------
  {
    await local.stop()
    const thread = await newThread()
    const before = paid.asked.length
    const ev = await say(thread, 'hello')
    const t = (await read(thread)).thread
    check('no backup set: the error says the connection was refused', /Home machine did not answer \(the connection was refused\)/.test(ev.find((e) => e.type === 'error')?.error ?? ''))
    check('no backup set: the turn says its model is unreachable, with none offered', t.interrupted?.unreachable?.model === LOCAL && !t.interrupted.unreachable.backup)
    await local.start()
    forget()
    await setState('agents-backup', { model: PAID, effort: null })
    await local.stop()
    const thread2 = await newThread()
    await say(thread2, 'hello')
    const t2 = (await read(thread2)).thread
    check('with a backup: it is offered, and nothing was sent to it by itself (but for the title)', t2.interrupted?.unreachable?.backup === PAID && !paid.asked.slice(before).some((a) => a.lastUser.includes('hello') && !a.system.startsWith('You write the title')))
    const again = await retry(thread2, PAID)
    const after = await read(thread2)
    const reply = after.messages.at(-1)!
    check('"Answer with the backup": answered there, this turn', again.status === 200 && reply.content === 'backup says hello' && reply.answeredBy?.model === PAID)
    check('the thread keeps its own model', after.thread.model === LOCAL && !after.thread.interrupted)
    check('the reply says which model it stood in for', reply.answeredBy?.insteadOf === LOCAL)
    check('one message of yours, not two', after.messages.filter((m) => m.role === 'user').length === 1)
    const spent = db().prepare("SELECT calls, micro FROM agent_spend WHERE user_id = 1 AND provider = 'openai'").get() as J | undefined
    check('what the backup cost is recorded', !!spent && spent.calls >= 1)
  }

  // --- cut half way: what ran is not run again -------------------------------------------------------
  {
    await local.start()
    forget()
    const thread = await newThread({ tools: ['web'] })
    local.after = (ask) => {
      if (ask.lastUser.startsWith('SEARCH') && !ask.results) (local.after = null, void local.stop())
    }
    const searches = search.searched.length
    await say(thread, 'SEARCH please')
    check('cut off after a tool call: unreachable, with the backup offered', (await read(thread)).thread.interrupted?.unreachable?.backup === PAID)
    await retry(thread, PAID)
    const after = await read(thread)
    check('the backup goes on from what was saved: the search ran once', search.searched.length === searches + 1 && after.messages.filter((m) => m.role === 'tool').length === 1)
    check('and its request held the result', paid.asked.at(-1)!.results === 1 && after.messages.at(-1)!.content === 'backup says hello')
  }

  // --- Continue: the same model, from where it stopped -----------------------------------------------
  {
    await local.start()
    forget()
    const thread = await newThread({ tools: ['web'] })
    const cutAfterSearch = () => (local.after = (ask) => { if (ask.lastUser.startsWith('SEARCH') && !ask.results) (local.after = null, void local.stop()) })
    const went = async (body: J) => events(await call('POST', `/api/agents/threads/${thread}/retry`, body))
    const searches = () => search.searched.length
    const from = searches()
    cutAfterSearch()
    await say(thread, 'SEARCH please')
    const cut = await read(thread)
    await local.start()
    forget()
    await went({ continue: true })
    const on = await read(thread)
    check('Continue: what it did stays, and is not done again', searches() === from + 1 && cut.messages.every((m) => on.messages.some((x) => x.id === m.id)) && on.messages.filter((m) => m.role === 'user').length === 1, on.messages.map((m) => m.role))
    check('…and it answers with that in front of it', on.messages.at(-1)!.content === 'local says hello' && on.messages.at(-1)!.role === 'assistant' && !on.thread.interrupted && on.thread.model === LOCAL)
    await went({})
    const over = await read(thread)
    check('Start over: the message is answered anew', searches() === from + 2 && !over.messages.some((m) => m.role === 'tool' && on.messages.some((x) => x.id === m.id && x.createdAt === m.createdAt)) && over.messages.filter((m) => m.role === 'user').length === 1)
    await local.stop()
    const plain = await newThread()
    await say(plain, 'hello')
    await local.start()
    forget()
    await events(await call('POST', `/api/agents/threads/${plain}/retry`, { continue: true }))
    const p = await read(plain)
    check('Continue with no step to go on from: a plain retry', p.messages.map((m) => m.role).join() === 'user,assistant' && !p.thread.interrupted, p.messages.map((m) => m.role))
  }

  // --- what counts, and what does not ----------------------------------------------------------------
  {
    await local.start()
    const cases: [string, Local['mode'], boolean][] = [
      ['a server error', { status: 500, body: { error: { message: 'boom' } } }, true],
      ['overloaded', { status: 503, body: { error: { message: 'overloaded' } } }, true],
      ['a model that is not there', { status: 404, body: { error: { message: 'The model `muse` does not exist' } } }, true],
      ['a reply that breaks off', 'cut', true],
      ['nothing streaming in time', 'hang', true],
      ['a wrong key', { status: 401, body: { error: { message: 'bad key' } } }, false],
      ['a bad request', { status: 400, body: { error: { message: 'unknown parameter' } } }, false],
      ['a prompt that is too long', { status: 400, body: { error: { message: 'maximum context length exceeded' } } }, false],
      ['a usage limit, with someone there', { status: 429, body: { error: { message: 'slow down' } } }, false],
    ]
    for (const [what, mode, counts] of cases) {
      forget()
      local.mode = mode
      const thread = await newThread()
      await say(thread, 'hello')
      const i = (await read(thread)).thread.interrupted
      check(`${what} ${counts ? 'counts as unreachable' : 'does not count'}`, i?.reason === 'failed' && !!i.unreachable === counts)
    }
    local.mode = 'up'
    forget()
  }

  // --- the short calls beside a conversation use it quietly -----------------------------------------
  {
    await local.start()
    const thread = await newThread()
    await say(thread, 'something to name and compact')
    await local.stop()
    forget()
    const title = await api('POST', `/api/agents/threads/${thread}/retitle`, {})
    check('a title is made by the backup, quietly', title.thread.title === 'Title from backup')
    forget()
    const ev = await say(thread, '/compact')
    const after = await read(thread)
    const boundary = after.messages.find((m) => m.role === 'compact')
    check('compaction runs on the backup, quietly', !ev.some((e) => e.type === 'error') && boundary?.compact?.model === PAID && /summary by backup/.test(boundary.content))
    await local.start()
  }

  // --- tasks: nobody is watching ----------------------------------------------------------------------
  const spec = (title: string, extra: J = {}) => ({ title, instruction: `${title}`, schedule: { kind: 'once', at: null }, timezone: 'Europe/Amsterdam', report: { thread: 'none', notify: false, when: 'always' }, ...extra })
  const makeTask = async (title: string, extra: J = {}) => (await api('POST', '/api/agents/tasks', { spec: spec(title, extra) })).id as string
  const runs = async (task: string) => (await api('GET', `/api/agents/tasks/${task}/runs`)).runs as J[]
  async function until(what: string, task: string, test: (r: J) => boolean, ms = 12_000): Promise<J> {
    const end = Date.now() + ms
    let last: J | undefined
    while (Date.now() < end) {
      last = (await runs(task))[0]
      if (last && test(last)) return last
      await sleep(100)
    }
    check(`${what} (timed out: ${JSON.stringify(last)})`, false)
    return last ?? {}
  }
  const over = (r: J) => r.status === 'succeeded' || r.status === 'failed'
  const notices = () => db().prepare("SELECT title FROM notifications WHERE user_id = 1 AND source = 'agents.reach' ORDER BY at").all() as { title: string }[]
  const clearNotices = () => db().prepare('DELETE FROM notifications').run()

  {
    // A restart: back within the brief tries, so the run stays on its own model.
    forget()
    clearNotices()
    await local.stop()
    setTimeout(() => void local.start(), 350)
    const run = await until('a run over a short outage', await makeTask('Short outage'), over)
    check('a server that restarts is waited for: no backup, no notification', run.status === 'succeeded' && !run.fallback && run.summary === 'Answered by local.' && notices().length === 0)
  }
  {
    forget()
    clearNotices()
    await local.stop()
    const first = await until('a run with the model down', await makeTask('Down one'), over)
    check('a model that stays down: the run goes on the backup', first.status === 'succeeded' && first.summary === 'Answered by backup.' && first.fallback?.from === LOCAL && first.fallback?.to === PAID)
    const started = Date.now()
    const second = await until('a second run', await makeTask('Down two'), over)
    check('the next one does not wait for the same failure', second.summary === 'Answered by backup.' && Date.now() - started < 3000)
    check('one notification for the outage, not one per task', notices().filter((n) => /can’t be reached/.test(n.title)).length === 1)
    await local.start()
    await sleep(2000)
    check('and one when it is back', notices().filter((n) => /can be reached again/.test(n.title)).length === 1)
  }
  {
    // Half way through: the search ran, then the model went.
    forget()
    local.after = (ask) => {
      if (ask.tools.includes('task_report') && !ask.results) (local.after = null, void local.stop())
    }
    const searches = search.searched.length
    const task = await makeTask('SEARCH FIRST')
    const run = await until('a run cut half way', task, over)
    const messages = db().prepare('SELECT role, tool_name FROM agent_messages WHERE thread_id = ?').all(run.threadId) as J[]
    check('a run cut off half way goes on with the backup', run.status === 'succeeded' && !!run.fallback && paid.asked.at(-1)!.results === 1)
    check('without running the call again, and with one instruction', search.searched.length === searches + 1 && messages.filter((m) => m.role === 'user').length === 1)
    await local.start()
  }
  {
    // No backup: it waits, and goes on when the model is there again.
    forget()
    await setState('agents-backup', { model: null, effort: null })
    local.after = (ask) => {
      if (ask.tools.includes('task_report') && !ask.results) (local.after = null, void local.stop())
    }
    const searches = search.searched.length
    const task = await makeTask('SEARCH FIRST waiting')
    const held = await until('a run that waits', task, (r) => !!r.held)
    check('with no backup the run stays due, saying why', held.status === 'queued' && /could not be reached/.test(held.held.why))
    await local.start()
    const run = await until('it goes on', task, over)
    const messages = db().prepare('SELECT role FROM agent_messages WHERE thread_id = ?').all(run.threadId) as J[]
    check('it goes on when the model is back, once', run.status === 'succeeded' && run.summary === 'Answered by local.' && search.searched.length === searches + 1 && messages.filter((m) => m.role === 'user').length === 1 && (await runs(task)).length === 1)
  }
  {
    forget()
    await local.stop()
    const task = await makeTask('Never there')
    const run = await until('a run that gives up', task, over, 20_000)
    check('after the window it fails, saying why', run.status === 'failed' && /Muse|muse/i.test(run.error) && /could not be reached/.test(run.error) && /waited/i.test(run.error))
    await local.start()
  }
  {
    // A task's own choice: never another model; or a backup of its own.
    forget()
    await setState('agents-backup', { model: PAID, effort: null })
    await local.stop()
    const never = await makeTask('Never another', { backup: 'never' })
    const held = await until('a task that never uses another model', never, (r) => !!r.held || over(r))
    check('"never use another one" waits, whatever the account says', !!held.held && !held.fallback)
    await api('POST', `/api/agents/task-runs/${held.id}/cancel`)
    check('a waiting run can be cancelled', (await runs(never))[0].status === 'cancelled')
    forget()
    await setState('agents-backup', { model: null, effort: null })
    const own = await until('a task with its own backup', await makeTask('Own backup', { backup: PAID }), over)
    check('a task can name its own backup', own.status === 'succeeded' && own.fallback?.to === PAID)
    await local.start()
  }
  {
    // Bank rules win.
    forget()
    await setState('agents-backup', { model: PAID, effort: null })
    await local.stop()
    const before = paid.asked.length
    const task = await makeTask('Money', { policy: { groups: { bank: 'allow' } } })
    const held = await until('a bank task with the model down', task, (r) => !!r.held || over(r))
    check('a task with the bank group never goes to a backup that may not see bank data', !!held.held && /may not see bank data/.test(held.held.why) && paid.asked.length === before)
    await api('POST', `/api/agents/task-runs/${held.id}/cancel`)
    forget()
    await local.start()
    const thread = await newThread()
    await say(thread, 'hello')
    db().prepare('UPDATE agent_threads SET bank = 1, bank_at = ? WHERE id = ?').run(Date.now(), thread)
    await local.stop()
    const calls = paid.asked.length
    await say(thread, 'and my money?')
    const i = (await read(thread)).thread.interrupted
    check('a chat with bank data is not offered that backup, and says why', i?.unreachable?.barred === true && !i.unreachable.backup)
    const forced = await retry(thread, PAID)
    check('and asking for it anyway is refused by the gate', forced.status === 409 && /bank data/.test(forced.text))
    check('nothing of the thread reached the backup, not even a title', paid.asked.length === calls)
    await local.start()
  }
  {
    // A usage limit counts only for work nobody watches: short ones are sat out.
    forget()
    await setState('agents-backup', { model: PAID, effort: null })
    local.mode = { status: 429, body: { error: { message: 'slow down' } }, headers: { 'Retry-After': '1' } }
    setTimeout(() => (local.mode = 'up'), 600)
    const short = await until('a short usage limit', await makeTask('Short limit'), over)
    check('a short usage limit is waited out', short.status === 'succeeded' && !short.fallback)
    local.mode = { status: 429, body: { error: { message: 'slow down' } }, headers: { 'Retry-After': '3600' } }
    const long = await until('a long usage limit', await makeTask('Long limit'), over)
    check('a long one goes to the backup, saying so', long.fallback?.rate === true)
    local.mode = 'up'
  }
  {
    // A report says what it ran on.
    forget()
    await local.stop()
    const task = await makeTask('Reported', { report: { thread: 'new', notify: false, when: 'always' } })
    const run = await until('a reported run', task, (r) => over(r) && r.delivered.length > 0)
    const posted = db().prepare("SELECT content FROM agent_messages WHERE role = 'report' ORDER BY id DESC LIMIT 1").get() as { content: string }
    check('the report says it ran on the backup, and why', !!run.fallback && /Ran on GPT.*because .* could not be reached\./.test(posted.content))
    await local.start()
  }
} catch (e) {
  check(`the run got through: ${(e as Error).stack}\n${server.log.slice(-3000)}`, false)
} finally {
  await server.stop()
  await local.stop()
  paid.close()
  search.close()
}
finish()
