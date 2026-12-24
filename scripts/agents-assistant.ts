// Checks the Agents app's assistant (server/agentAssistant.ts) end to end: nothing is made until first use, one per account and no
// account sees another's; it is not renamed, archived, moved or deleted like a thread, by the routes
// or by the agent's thread tools; it is never auto-titled; its prompt lines and cached prefix; it
// compacts itself whatever Settings says; Start fresh; windows of a long thread; switched off and on;
// its name, default model and address; where task reports go (the assistant by default, a deleted
// thread's too), and what it does with bank data; deleting its history. It starts the real server
// (server/index.ts) on a free port with a scratch DATA_DIR and a stand-in for Ollama (OLLAMA_URL).
//
//   node scripts/agents-assistant.ts
//
// Exits 1 on any failure.

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { randomBytes } from 'node:crypto'
import { Server, check, finish, sleep } from './empires-harness.ts'
import { asPage } from './as-page.ts'
import { assistantName, assistantPrefsOf } from '../src/data/assistantPrefs.ts'

type J = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

check('settings: on unless switched off, "Assistant" unless named', assistantPrefsOf(undefined).on && assistantPrefsOf({}).open === 'last' && assistantName(assistantPrefsOf({ name: '  ' })) === 'Assistant' && assistantName({ name: ' Nova\n ' }) === 'Nova' && !assistantPrefsOf({ on: false }).on)

// --- 2. The stand-in for Ollama -------------------------------------------------------------------

const A = 'assist-a'
const B = 'assist-b'
const SMALL = 'assist-small'
const chats: J[] = []
let titleAsks = 0
/** A "HOLD" turn waits for release(), answering with what it is given. */
let release: ((step: { content?: string; calls?: { name: string; arguments: J }[] }) => void) | null = null
const json = (res: ServerResponse, body: unknown, status = 200) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))
const answerWith = (res: ServerResponse, model: string, step: { content?: string; calls?: { name: string; arguments: J }[] }) => {
  if (!res.headersSent) res.writeHead(200, { 'Content-Type': 'application/x-ndjson' })
  res.write(`${JSON.stringify({ model, message: { role: 'assistant', content: step.content ?? '', ...(step.calls ? { tool_calls: step.calls.map((c) => ({ function: c })) } : {}) }, done: false })}\n`)
  res.end(`${JSON.stringify({ model, message: { role: 'assistant', content: '' }, done: true, prompt_eval_count: 1000, eval_count: 10 })}\n`)
}
const ollama = createServer(async (req: IncomingMessage, res: ServerResponse) => {
  let raw = ''
  for await (const d of req) raw += d
  const path = new URL(req.url ?? '/', 'http://x').pathname
  if (path === '/api/tags') return void json(res, { models: [{ name: A }, { name: B }, { name: SMALL }] })
  if (path === '/api/show') {
    const name = (JSON.parse(raw) as J).model
    return void json(res, { capabilities: ['completion', 'tools', 'thinking'], model_info: { 'test.context_length': name === SMALL ? 24_000 : 1_000_000 } })
  }
  if (path !== '/api/chat') return void res.writeHead(404).end()
  const body = JSON.parse(raw) as J
  const msgs = body.messages as J[]
  if (body.stream === false) return void (titleAsks++, json(res, { message: { role: 'assistant', content: '{"title":"Made up"}' }, done: true }))
  if (msgs[0]?.content.startsWith('You compact a conversation')) return void answerWith(res, body.model, { content: '## User goals and requests\nFAKE SUMMARY' })
  chats.push(body)
  const asked = [...msgs].reverse().find((m) => m.role === 'user' && !String(m.content).startsWith('(A note'))
  const text = String(asked?.content ?? '')
  // Tool results after your message: the job is done.
  if (msgs.slice(msgs.lastIndexOf(asked!)).some((m) => m.role === 'tool')) return void answerWith(res, body.model, { content: 'DONE' })
  if ((body.tools ?? []).some((t: J) => t.function.name === 'task_report')) return void answerWith(res, body.model, { calls: [{ name: 'task_report', arguments: { report: true, reason: 'Found news', summary: msgs.some((m) => String(m.content).includes('SECRET')) ? 'BALANCE 1234' : 'There is news for you.' } }] })
  const call = /^TOOL (\w+) (\{.*\})/s.exec(text)
  if (call) return void answerWith(res, body.model, { calls: [{ name: call[1], arguments: JSON.parse(call[2]) }] })
  if (text.startsWith('HOLD') && !release) {
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson' })
    res.write(`${JSON.stringify({ model: body.model, message: { role: 'assistant', content: '' }, done: false })}\n`)
    release = (step) => ((release = null), answerWith(res, body.model, step))
    return
  }
  return void answerWith(res, body.model, { content: `ANSWER from ${body.model} to ${text.slice(0, 40)}` })
})
await new Promise<void>((r) => ollama.listen(0, '127.0.0.1', r))
const ollamaUrl = `http://127.0.0.1:${(ollama.address() as { port: number }).port}`

// --- 3. The real server ---------------------------------------------------------------------------

const server = new Server({ OLLAMA_URL: ollamaUrl, OLLAMA_API_KEY: 'fake-key', GITHUB_CLIENT_ID: 'x', GITHUB_CLIENT_SECRET: 'x', ADMIN_GITHUB_IDS: '1,2', NOTIFY_WATCH: 'off', AGENT_TASKS: 'on', AGENT_TASKS_TICK_MS: '200' })
process.env.DATA_DIR = server.data
const { database, encrypt, sha256 } = await import('../server/db.ts')
const { markBank } = await import('../server/agentBank.ts')
const sids = [randomBytes(24).toString('hex'), randomBytes(24).toString('hex')]
const now = Date.now()
sids.forEach((sid, i) => {
  database().prepare('INSERT INTO users (id, github_id, login, github_token, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(i + 1, i + 1, `assistant-check-${i + 1}`, encrypt('none'), now, now)
  database().prepare('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(sha256(sid), i + 1, now, now + 86400_000)
})
await server.start()

const call = async (method: string, path: string, body?: unknown, sid = sids[0]) =>
  fetch(`${server.origin}${path}`, { method, headers: { Cookie: `mvlos_sid=${sid}`, ...(await asPage(sid)), 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
const api = async (method: string, path: string, body?: unknown, sid = sids[0]): Promise<J> => {
  const res = await call(method, path, body, sid)
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`)
  return (await res.json()) as J
}
const status = async (method: string, path: string, body?: unknown, sid = sids[0]) => {
  const res = await call(method, path, body, sid)
  await res.text()
  return res.status
}
const events = async (res: Response) => (await res.text()).split('\n').filter(Boolean).map((l) => JSON.parse(l) as J)
const say = async (id: string, text: string, sid = sids[0]) => events(await call('POST', `/api/agents/threads/${id}/messages`, { text }, sid))
const thread = (id: string, q = '') => api('GET', `/api/agents/threads/${id}${q}`) as Promise<{ thread: J; messages: J[]; more?: boolean; by?: J | null }>
const list = async (sid = sids[0]) => (await api('GET', '/api/agents/threads', undefined, sid)) as unknown as J[]
const newThread = async (extra: J = {}) => (await api('POST', '/api/agents/threads', { model: A, mode: 'quick', ...extra })).id as string
const agents = (value: J) => api('PUT', '/api/state/agents', { value })
const assistant = (value: J) => api('PUT', '/api/state/agents-assistant', { value })
const lastChat = () => chats.at(-1)!
const system = (body: J) => String(body.messages[0].content)
const said = (body: J) => (body.messages as J[]).slice(1).map((m) => String(m.content)).join('\n')

/** Waits for something to become true (an async look at the server). */
async function until(what: string, test: () => unknown, ms = 10_000) {
  const end = Date.now() + ms
  while (!(await test())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await sleep(50)
  }
}

try {
  await agents({ titleRefresh: true, autoCompact: true, compactAt: 85, replySuggestions: false })

  // Creation and isolation.
  check('nothing is made before first use', (await api('GET', '/api/agents/assistant')).thread === null && (await list()).length === 0)
  const [one, two] = await Promise.all([api('POST', '/api/agents/assistant'), api('POST', '/api/agents/assistant')])
  const me = one.thread.id as string
  check('two first uses at once make one', me === two.thread.id && (await list()).length === 1)
  check('it is an ordinary quick thread marked as the assistant, called Assistant', one.thread.assistant === true && one.thread.mode === 'quick' && one.thread.title === 'Assistant' && !one.thread.quick)
  check('opening it again gives the same one', (await api('POST', '/api/agents/assistant')).thread.id === me)
  const other = (await api('POST', '/api/agents/assistant', undefined, sids[1])).thread.id as string
  check('each account has its own', other !== me && !(await list(sids[1])).some((t) => t.id === me) && !(await list()).some((t) => t.id === other))
  check("another account can't read, write, start fresh or delete it", (await status('GET', `/api/agents/threads/${me}`, undefined, sids[1])) === 404 && (await status('POST', `/api/agents/threads/${me}/messages`, { text: 'hi' }, sids[1])) === 404)
  check('signed out, the route refuses', (await fetch(`${server.origin}/api/agents/assistant`)).status === 401)
  check('the page address is served', (await fetch(`${server.origin}/agents/assistant`)).status < 500)

  // Not renamed, archived, moved, pinned or deleted like a thread.
  const project = (await api('POST', '/api/agents/projects', { name: 'Somewhere' })).id as number
  for (const [what, patch] of [['renamed', { title: 'Mine now' }], ['archived', { archived: true }], ['pinned', { pinned: true }], ['moved', { projectId: project }]] as const) {
    check(`it is not ${what} by the thread route`, (await status('PATCH', `/api/agents/threads/${me}`, patch)) === 409)
  }
  check('it is not deleted by the thread route', (await status('DELETE', `/api/agents/threads/${me}`)) === 409 && (await thread(me)).thread.id === me)
  check('its title is not made again', (await status('POST', `/api/agents/threads/${me}/retitle`)) === 409)
  check('its model, mode and tools change as in any thread', (await status('PATCH', `/api/agents/threads/${me}`, { model: A, mode: 'quick' })) === 200)

  // The agent's thread tools, from another thread, in Bypass (which asks for none of them).
  const worker = await newThread({ permission: 'bypass' })
  for (const [name, args] of [['rename_thread', { thread_id: me, title: 'Taken' }], ['archive_thread', { thread_id: me }], ['delete_thread', { thread_id: me }], ['move_thread', { thread_id: me, project: 'Somewhere' }], ['pin_thread', { thread_id: me }]] as const) {
    // The first call of a deferred tool only loads it (server/agentToolLoad.ts).
    await say(worker, `TOOL ${name} ${JSON.stringify(args)}`)
    await say(worker, `TOOL ${name} ${JSON.stringify(args)}`)
    const result = (await thread(worker)).messages.filter((m) => m.role === 'tool' && m.toolName === name).at(-1)?.content ?? ''
    check(`${name} is refused for it`, /assistant/i.test(result) && /"error"/.test(result))
  }
  const after = (await thread(me)).thread
  check('…and it is unchanged', after.title === 'Assistant' && !after.archived && !after.pinned && after.projectId === null)
  await say(worker, 'TOOL list_threads {}')
  const listing = JSON.parse((await thread(worker)).messages.filter((m) => m.role === 'tool' && m.toolName === 'list_threads').at(-1)!.content)
  check('list_threads says which one is the assistant', listing.threads.find((t: J) => t.id === me)?.assistant === true)

  // A turn: its prompt, no title, the same cached prefix.
  const titles = titleAsks
  await say(me, 'first question about apples')
  const first = lastChat()
  check('its system prompt says what it is', system(first).includes('standing personal assistant, called Assistant'))
  check('an ordinary thread does not get those lines', !system(chats.find((c) => said(c).includes('TOOL list_threads'))!).includes('standing personal assistant'))
  const job = 'Do everything the user asked, for every item it covers'
  check('it is told to finish the job, before anything that changes per day', system(first).includes(job) && system(first).indexOf(job) < system(first).indexOf('Today is ') && system(first).includes('A job still gets every step it needs'))
  check('…without counting on a card, and still asking about what was not asked for', system(first).includes('card or not, ask first') && /did not clearly ask for that deletes, sends, pays/.test(system(first)))
  check('…and to say when no tool can do it, not do something else', system(first).includes('never do something else in its place'))
  check('its messages say when they were sent', /apples[\s\S]*\d{4}/.test(said(first)))
  await say(me, 'second question about pears')
  check('the system prompt stays the same between turns', system(lastChat()) === system(first))
  check('it is never titled by the title model', (await thread(me)).thread.title === 'Assistant' && titleAsks === titles)

  // Its name.
  await assistant({ name: 'Nova' })
  check('the name from Settings shows in the list', (await list()).find((t) => t.id === me)?.title === 'Nova')
  await say(me, 'who are you')
  check('…and in its prompt', system(lastChat()).includes('called Nova'))

  let t = await thread(me)
  // Nothing to choose here: a window or terminal that still sends these changes nothing.
  await api('PATCH', `/api/agents/threads/${me}`, { mode: 'deep', permission: 'bypass', workdir: { repo: '11111111-2222-3333-4444-555555555555', path: '/x', label: 'x' } })
  const held = (await thread(me)).thread
  check('it stays on Quick and Auto, without a work folder', held.mode === 'quick' && held.permission === 'auto' && held.workdir === null)

  // Start fresh waits for an answer under way.
  const running = say(me, 'HOLD on')
  await until('the held turn', () => release)
  check('Start fresh waits until it has answered', (await status('POST', '/api/agents/assistant/fresh')) === 409)
  release!({ content: 'Done holding' })
  await running

  // Compaction: by itself, whatever Settings says for other threads.
  await agents({ autoCompact: false, compactAt: 60, replySuggestions: false })
  await api('PATCH', `/api/agents/threads/${me}`, { model: SMALL })
  const plain = await newThread({ model: SMALL })
  // (A message may be 20,000 characters at most.)
  const big = `filler ${'word '.repeat(3900)}`
  for (const id of [me, me, plain, plain]) await say(id, big)
  await say(me, 'and after all that')
  await say(plain, 'and after all that')
  check('the assistant still compacts itself with compacting off', (await thread(me)).messages.some((m) => m.role === 'compact' && m.compact.auto))
  check('an ordinary thread does not', !(await thread(plain)).messages.some((m) => m.role === 'compact'))
  check('the context breakdown says it compacts', (await api('GET', `/api/agents/threads/${me}/context`)).autoCompact === 60)
  await agents({ autoCompact: true, compactAt: 85, replySuggestions: false })

  // Start fresh.
  await api('PATCH', `/api/agents/threads/${me}`, { model: A, permission: 'auto' })
  await say(me, 'TOOL update_todos {"items":[{"text":"buy kumquats","status":"pending"}]}')
  await say(me, 'remember the kumquats')
  const had = (await thread(me)).messages.length
  const updated = (await thread(me)).thread.updatedAt
  const fresh = await api('POST', '/api/agents/assistant/fresh')
  t = await thread(me)
  check('start fresh adds a divider with no summary and keeps every message', t.messages.length === had + 1 && t.messages.at(-1)!.role === 'compact' && t.messages.at(-1)!.compact.fresh === true && t.messages.at(-1)!.content === '')
  check('…clears the plan and is nothing new to read', fresh.thread.todos.length === 0 && fresh.thread.updatedAt === updated)
  await api('POST', '/api/agents/assistant/fresh')
  check('a second one adds nothing', (await thread(me)).messages.length === had + 1)
  check('there is nothing to compact straight after', (await status('POST', `/api/agents/threads/${me}/messages`, { text: '/compact' })) === 409)
  check('…nor to retry', (await status('POST', `/api/agents/threads/${me}/retry`, {})) === 400)
  await say(me, 'a new beginning')
  check('the model gets nothing from before, and no summary', !said(lastChat()).includes('kumquats') && !said(lastChat()).includes('<summary>') && (lastChat().messages as J[]).length === 2)
  check('…and the same system prompt', system(lastChat()).includes('standing personal assistant'))
  check('the context breakdown has no summary', !(await api('GET', `/api/agents/threads/${me}/context`)).parts.some((p: J) => p.label === 'Summary of earlier messages'))
  const counted = (await api('GET', `/api/agents/threads/${me}/stats`)).turns.flatMap((x: J) => x.calls).filter((c: J) => c.stats === null).length
  check('a fresh start is no model call in the stats', counted === 0)
  await say(me, '/compact')
  check('compacting after it summarises only what came since', (await thread(me)).messages.at(-1)!.compact.messages === 2)
  await assistant({ name: 'Nova', model: B })
  await say(me, 'one more before the next fresh start')
  const link = await api('POST', `/api/agents/threads/${me}/share`, { kind: 'thread' })
  const shared = await fetch(`${server.origin}/s/${new URL(link.url).pathname.split('/').pop()}`).then((r) => r.text())
  const older = (await thread(me)).messages.find((m) => m.role === 'user')!.content
  check('a link to it has only what came since the last fresh start', shared.includes('one more before the next fresh start') && older !== 'one more before the next fresh start' && !shared.includes(older))
  await api('POST', '/api/agents/assistant/fresh')
  check("a model named in Settings is what Start fresh goes back to", (await thread(me)).thread.model === B)

  // Windows of a long thread.
  const insert = database().prepare('INSERT INTO agent_messages (thread_id, role, content, tool_calls, tool_name, stats, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
  const by = (m: string) => JSON.stringify({ provider: 'ollama', model: m, ms: 1 })
  database().exec('BEGIN')
  for (let i = 0; i < 700; i++) {
    const at = now - (700 - i) * 3_600_000
    insert.run(me, 'user', `question ${i}${i === 3 ? ' about the zeppelin' : ''}`, null, null, null, at)
    insert.run(me, 'assistant', '', JSON.stringify([{ name: 'web_search', arguments: {} }]), null, by(A), at)
    insert.run(me, 'tool', '[]', null, 'web_search', null, at)
    insert.run(me, 'assistant', `answer ${i}`, null, null, by(i < 690 ? A : B), at)
  }
  database().exec('COMMIT')
  const all = (await thread(me)).messages
  const started = performance.now()
  let window = await thread(me, '?tail=60')
  const ms = performance.now() - started
  check(`opening takes only the latest part (${window.messages.length} of ${all.length}, ${ms.toFixed(0)} ms)`, window.messages.length >= 60 && window.messages.length < 70 && window.messages[0].role === 'user' && window.more === true)
  check('…and ends where the thread ends', window.messages.at(-1)!.id === all.at(-1)!.id)
  const seen = [...window.messages]
  for (let n = 0; window.more && n < 100; n++) {
    window = await thread(me, `?tail=200&before=${seen[0].id}`)
    if (window.messages[0].role !== 'user' && window.more) break
    seen.unshift(...window.messages)
  }
  check('going back reaches every message once, in order', seen.length === all.length && seen.every((m, i) => m.id === all[i].id))
  const cut = await thread(me, '?tail=30')
  check('a window says what answered before it', !!cut.by && typeof cut.by.model === 'string')
  check('an ordinary thread is read whole whatever is asked', (await thread(worker, '?tail=2')).messages.length === (await thread(worker)).messages.length)
  const follow = await events(await call('GET', `/api/agents/threads/${me}/follow?tail=60`))
  check('following sends the latest part too', follow[0].type === 'snapshot' && follow[0].messages.length < 70 && follow[0].more === true)
  const found = await api('POST', '/api/agents/threads/search', { query: 'zeppelin' })
  check('search still finds the oldest messages', JSON.stringify(found).includes('zeppelin') && found.threads?.[0]?.thread_id === me)

  // Switched off and on again.
  await assistant({ name: 'Nova', on: false })
  check('switched off, it is in no list', !(await list()).some((x) => x.id === me) && (await api('GET', '/api/agents/assistant')).thread === null)
  check('…nor in search', !JSON.stringify(await api('POST', '/api/agents/threads/search', { query: 'zeppelin' })).includes(me))
  await say(worker, 'TOOL list_threads {}')
  check('…nor in list_threads', !(await thread(worker)).messages.filter((m) => m.role === 'tool' && m.toolName === 'list_threads').at(-1)!.content.includes(me))
  check('…and is not opened', (await status('POST', '/api/agents/assistant')) === 409)
  await assistant({ name: 'Nova', on: true })
  check('switched on, it is back as it was', (await api('POST', '/api/agents/assistant')).thread.id === me && (await thread(me)).messages.length === all.length)

  // Where reports go: an explicit choice, the saved default, the thread it was made in, else the assistant.
  const made = async (from?: string) => ((await api('GET', `/api/agents/tasks/options${from ? `?thread=${from}` : ''}`)).defaults.report as J).thread as string
  const daily = { kind: 'daily', time: '06:00' }
  const createTask = (report?: J, extra: J = {}, from?: string) =>
    api('POST', '/api/agents/tasks', { spec: { title: 'News', instruction: 'Look for news', schedule: daily, model: A, ...(report ? { report: { notify: false, email: 'off', when: 'always', ...report } } : {}), ...extra }, ...(from ? { thread: from } : {}) })
  check('made outside a thread, a task reports to the assistant', (await made()) === 'assistant' && (await createTask()).report.thread === 'assistant')
  check('made in a thread, it continues that thread, as before', (await made(worker)) === 'origin')
  const prefer = (thread: string) => agents({ titleRefresh: true, autoCompact: true, compactAt: 85, replySuggestions: false, taskReport: { thread, when: 'always', notify: false, email: 'off' } })
  await prefer('origin')
  check('the default every account has saved changes nothing about that', (await made()) === 'assistant' && (await made(worker)) === 'origin')
  await prefer('none')
  check('a saved "No thread" wins', (await made()) === 'none' && (await made(worker)) === 'none')
  await prefer('new')
  check('…as does a new thread each run', (await made()) === 'new' && (await made(worker)) === 'new')
  await prefer('posted')
  check('"reports in its thread": that thread, or the assistant without one', (await made(worker)) === 'fixed' && (await made()) === 'assistant')
  await prefer('assistant')
  check('the assistant can be the saved default', (await made(worker)) === 'assistant')
  check('a choice on the task wins over it', (await createTask({ thread: 'none' })).report.thread === 'none')
  await prefer('origin')

  const reports = async (id: string) => (await thread(id, '?tail=40')).messages.filter((m) => m.role === 'report')
  const reportedAt = (id: string) => (database().prepare('SELECT last_report_at AS at FROM agent_tasks WHERE id = ?').get(id) as { at: number | null }).at ?? 0
  const delivered = (id: string) => (database().prepare('SELECT delivered FROM agent_task_runs WHERE task_id = ? ORDER BY queued_at DESC, rowid DESC LIMIT 1').get(id) as { delivered: string | null }).delivered ?? ''
  const run = async (id: string) => {
    const before = reportedAt(id)
    await sleep(5)
    await api('POST', `/api/agents/tasks/${id}/run`, {})
    await until('the run to report', () => reportedAt(id) > before)
  }

  const task = await createTask({ thread: 'assistant' })
  check('a task can pick the assistant for its reports', task.report.thread === 'assistant')
  const unread = (await list()).find((x) => x.id === me)!.updatedAt as number
  await run(task.id)
  const landed = (await reports(me)).at(-1)!
  check('the report lands in the assistant, as a task report', landed.content.startsWith('Task “News”, run #1') && landed.content.includes('There is news for you.') && landed.meta?.kind === 'taskRun' && !!landed.meta.runThread && delivered(task.id).includes('the assistant'))
  check('…which marks it as new', (await list()).find((x) => x.id === me)!.updatedAt > unread)

  // Not broken into while it answers.
  const answering = say(me, 'HOLD on')
  await until('the held turn', () => release)
  const count = (await reports(me)).length
  await run(task.id)
  check('while it answers, a report waits', (await reports(me)).length === count && delivered(task.id).includes('when it is at rest'))
  release!({ content: 'RELEASED' })
  await answering
  database().prepare("UPDATE agent_task_jobs SET due_at = 0 WHERE kind = 'assistant'").run()
  await until('the waiting report', async () => (await reports(me)).length === count + 1)
  const tail = (await thread(me, '?tail=6')).messages
  check('…and lands after the answer', tail.at(-1)!.role === 'report' && tail.at(-2)!.content === 'RELEASED')

  // A deleted thread: its reports go to the assistant instead of being lost.
  const gone = await newThread()
  const fixed = await createTask({ thread: 'fixed', threadId: gone })
  const continuing = await createTask({ thread: 'origin', threadId: gone }, {}, gone)
  await api('DELETE', `/api/agents/threads/${gone}`)
  await run(fixed.id)
  check('reports meant for a deleted thread land in the assistant', (await reports(me)).at(-1)!.meta?.task === fixed.id)
  await run(continuing.id)
  await until('the continuing run to land', async () => (await reports(me)).at(-1)!.meta?.task === continuing.id)
  check('…as do those of a task that continued it', delivered(continuing.id).includes('the assistant'))

  // Switched off: as before there was an assistant, until it is on again.
  await assistant({ name: 'Nova', on: false })
  check('switched off, a new task made outside a thread reports to none', (await made()) === 'none' && (await made(worker)) === 'origin')
  await prefer('assistant')
  check('…and a saved "assistant" default is passed over', (await made()) === 'none' && (await made(worker)) === 'origin')
  await prefer('origin')
  check('…and asking for it is refused', (await status('POST', '/api/agents/tasks', { spec: { title: 'x', instruction: 'x', schedule: daily, report: { thread: 'assistant' } } })) === 400)
  const quiet = (await thread(me)).messages.length
  await run(task.id)
  check('a task that points at it leaves it alone', (await thread(me)).messages.length === quiet)
  await assistant({ name: 'Nova', on: true })
  await run(task.id)
  check('…and reports there again once it is on', (await reports(me)).at(-1)!.meta?.task === task.id)

  // Bank data. A run that saw it does not mark the assistant: a note arrives, and the run keeps the words.
  database().prepare('INSERT INTO bank_settings (user_id, models) VALUES (1, ?)').run(JSON.stringify({ own: true, models: [A] }))
  const sawBank = async (report: J, from?: string) => {
    const t = await createTask(report, { title: 'Watch the account', instruction: 'SECRET balance watch' }, from)
    database().prepare('UPDATE agent_tasks SET bank = 1 WHERE id = ?').run(t.id)
    await run(t.id)
    return t.id as string
  }
  const marked = (id: string) => !!(database().prepare('SELECT bank FROM agent_threads WHERE id = ?').get(id) as { bank: number }).bank
  const noteOnly = async (id: string) => {
    const last = (await reports(me)).at(-1)!
    return !marked(me) && last.meta?.task === id && last.meta.runThread === null && last.content.includes('not copied here') && !last.content.includes('BALANCE')
  }
  check('a report with bank data reaches the assistant as a note, without marking it', await noteOnly(await sawBank({ thread: 'assistant' })))
  check('…also when the task was told to report "in this thread" there', await noteOnly(await sawBank({ thread: 'fixed', threadId: me })))
  const inside = await sawBank({ thread: 'origin', threadId: me }, me)
  await until('the continuing bank run to land', async () => (await reports(me)).at(-1)!.meta?.task === inside)
  check('…and when its runs continue the assistant', await noteOnly(inside))
  check('nothing of those reports is in the assistant', !(await thread(me)).messages.some((m) => String(m.content).includes('BALANCE')))

  // Marked by the user's own questions: Start fresh moves that conversation out, if it can.
  check('Bank accounts can be switched on in it, by the user', (await api('PATCH', `/api/agents/threads/${me}`, { tools: ['bank', 'threads'] })).tools.includes('bank'))
  await say(me, 'quokka is my account nickname')
  markBank(me)
  check('once marked, a report with bank data arrives whole', (await (async () => (await run(inside), (await reports(me)).at(-1)!.content.includes('BALANCE')))()) && marked(me))
  database().prepare("INSERT INTO agent_memories (user_id, text, category, thread_id, created_at) VALUES (1, 'Salary is 1234', '', ?, ?)").run(me, Date.now())
  const stayed = await api('POST', '/api/agents/assistant/fresh')
  check('with a memory saved since it read the bank, Start fresh leaves it marked, and says so', stayed.kept === 1 && !stayed.moved && marked(me) && (await thread(me)).messages.at(-1)!.compact?.fresh === true)
  database().prepare("DELETE FROM agent_memories WHERE text = 'Salary is 1234'").run()
  const beforeMove = (await thread(me)).messages.length
  const cleared = await api('POST', '/api/agents/assistant/fresh')
  const old = cleared.moved as string
  const left = (await thread(me)).messages
  check('with nothing left to reach it, the conversation moves out and it is unmarked', !!old && !cleared.kept && !marked(me) && left.length === 1 && left[0].compact?.fresh === true && left[0].compact.moved === old)
  check('…with Bank accounts switched off', !cleared.thread.tools.includes('bank') && cleared.thread.tools.includes('threads') && cleared.thread.bank === null)
  const moved = await thread(old)
  check('what was said is in an archived thread of its own, still marked', moved.thread.archived === true && !moved.thread.assistant && marked(old) && moved.messages.length === beforeMove && moved.thread.title.startsWith('Nova, until '))
  await say(me, 'TOOL search_threads {"query":"quokka"}')
  await say(me, `TOOL read_thread {"thread_id":"${old}"}`)
  const tools = (await thread(me)).messages.filter((m) => m.role === 'tool').map((m) => String(m.content))
  check('the assistant cannot search or read its way back to it', tools.length === 2 && !tools[0].includes(old) && /error/i.test(tools[1]) && !tools.join('').includes('quokka is my'))
  check('…and none of it is sent to the model', !chats.slice(-4).some((c) => said(c).includes('nickname') || said(c).includes('BALANCE') || system(c).includes('1234')))
  check('starting fresh again moves nothing', !(await api('POST', '/api/agents/assistant/fresh')).moved)

  // Delete history: its own action.
  check('deleting its history removes it', (await api('DELETE', '/api/agents/assistant')).deleted === true && (await status('GET', `/api/agents/threads/${me}`)) === 404)
  const again = (await api('POST', '/api/agents/assistant')).thread
  check('the next use makes a new one, with the default model from Settings', again.id !== me && again.assistant === true && (await thread(again.id)).messages.length === 0)
  check("the other account's is untouched", (await api('GET', '/api/agents/assistant', undefined, sids[1])).thread.id === other)
} catch (e) {
  check(`the run finished (${(e as Error).message})`, false)
  console.log(server.log.slice(-4000))
} finally {
  await server.stop()
  ollama.close()
}
finish()
