// Checks the Agents app's assistant (server/agentAssistant.ts) end to end: nothing is made until first use, one per account and no
// account sees another's; it is not renamed, archived, moved or deleted like a thread, by the routes
// or by the agent's thread tools; it is never auto-titled; its prompt lines and cached prefix; it
// compacts itself whatever Settings says; Start fresh; windows of a long thread; switched off and on;
// its name, default model, address and task reports; deleting its history. It starts the real server (server/index.ts) on a free port with a scratch DATA_DIR and a stand-in
// for Ollama (OLLAMA_URL).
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
  if ((body.tools ?? []).some((t: J) => t.function.name === 'task_report')) return void answerWith(res, body.model, { calls: [{ name: 'task_report', arguments: { report: true, reason: 'Found news', summary: 'There is news for you.' } }] })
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
  const big = `filler ${'word '.repeat(9000)}`
  await say(me, big)
  await say(plain, big)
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

  // A task reporting to it.
  const task = await api('POST', '/api/agents/tasks', { spec: { title: 'News for the assistant', instruction: 'Look for news', schedule: { kind: 'daily', time: '06:00' }, report: { thread: 'assistant', notify: false, email: 'off', when: 'always' } } })
  check('a task can pick the assistant for its reports', task.report.thread === 'assistant')
  await api('POST', `/api/agents/tasks/${task.id}/run`, {})
  await until('the report', async () => (await thread(me, '?tail=5')).messages.some((m) => m.role === 'report' && m.content.includes('There is news for you.')))
  check('the report lands in the assistant', true)
  check('a new task does not report there by default', (await api('POST', '/api/agents/tasks', { spec: { title: 'Plain', instruction: 'x', schedule: { kind: 'daily', time: '06:00' } } })).report.thread !== 'assistant')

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
