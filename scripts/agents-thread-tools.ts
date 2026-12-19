// Checks the agent's thread-management tools (server/agents.ts): list_threads over the user's own
// chat threads, and create_thread, rename_thread, archive_thread, pin_thread, stop_thread,
// delete_thread and move_thread with a thread_id. Runs the real server (server/index.ts) over HTTP
// against a stand-in for Ollama, with a scratch database and two accounts.
//
// 1. Pure rules: decide() for the thread tools in every permission mode, the task policy and the
//    share labels.
// 2. Over HTTP: list_threads shows only the account's own normal chat threads (never a subagent's,
//    task run's, Spotlight's or the Image Studio's hidden thread, never another account's), filters
//    by project, archive state and title, and marks the current thread. create_thread asks on a card
//    in Ask first (declining makes nothing), runs in Bypass, is refused and not offered in Plan (which
//    still offers list_threads), inherits the parent's model, mode, tools, permission, work folder and
//    project, names the thread as the user would, starts a turn with a message, leaves no empty thread
//    when the account has no turn room, and is capped per message. rename, archive, restore, pin,
//    unpin and move change another thread (and move_thread still moves this one); stop_thread stops
//    another working thread and refuses this one; delete_thread asks, refuses this one and cannot
//    reach another account's thread. Subagents are offered none of the thread writes.
//
//   node scripts/agents-thread-tools.ts
//
// Exits 1 on any failure.

import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { createServer as httpServer, type ServerResponse } from 'node:http'
import { join } from 'node:path'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { DEFERRED_TOOLS } from '../server/agentToolLoad.ts'
import { Server, check, finish, sleep } from './empires-harness.ts'
import { defaultPolicy, TASK_TOOLS, taskDecide, toolVerdict } from '../src/data/agentTaskPolicy.ts'

type J = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
const MODEL = 'thread-tools-test'
process.env.SESSION_SECRET ||= randomBytes(32).toString('hex')
const scratch = mkdtempSync(join(tmpdir(), 'agent-thread-tools-check-'))
process.env.DATA_DIR = scratch
const { encrypt } = await import('../server/db.ts')
const { decide } = await import('../server/agents.ts')
const { stepLabel } = await import('../server/shares.ts')
const WRITES = ['create_thread', 'rename_thread', 'archive_thread', 'pin_thread', 'stop_thread', 'delete_thread', 'move_thread']
const CARDED = ['create_thread', 'delete_thread']

// --- 1. Pure rules ------------------------------------------------------------------------------------

{
  for (const name of WRITES) check(`Plan refuses ${name}`, decide('t', 'plan', { name, arguments: {} }) === 'refuse')
  for (const mode of ['default', 'auto', 'acceptEdits'] as const) check(`${mode}: starting and deleting a thread ask, the other thread changes run`, CARDED.every((n) => decide('t', mode, { name: n, arguments: {} }) === 'ask') && WRITES.filter((n) => !CARDED.includes(n)).every((n) => decide('t', mode, { name: n, arguments: {} }) === 'run'))
  check('Bypass runs every thread change', WRITES.every((n) => decide('t', 'bypass', { name: n, arguments: {} }) === 'run'))
  check('list_threads runs in every mode', (['default', 'auto', 'acceptEdits', 'plan', 'bypass'] as const).every((m) => decide('t', m, { name: 'list_threads', arguments: {} }) === 'run'))
  check('Shares stay generic', stepLabel('list_threads', { query: 'private' }) === 'Looked through past threads' && WRITES.every((n) => stepLabel(n, { thread_id: 'x' }) === (n === 'move_thread' ? 'Organised projects' : 'Managed threads')))
  const open = { ...defaultPolicy(), tools: Object.fromEntries([...WRITES, 'list_threads'].map((n) => [n, 'allow'])) } as J
  const ctx = { holdsPrivate: false, given: () => false, dryRun: false }
  check('task runs: every thread tool is classified, the writes are unavailable whatever the policy says, list_threads asks by default', [...WRITES, 'list_threads'].every((n) => !!TASK_TOOLS[n]) && WRITES.every((n) => TASK_TOOLS[n].unavailable && toolVerdict(open, n) === 'block' && taskDecide(open, { name: n }, ctx).verdict === 'block') && toolVerdict(defaultPolicy(), 'list_threads') === 'ask')
}

// --- the stand-in for Ollama --------------------------------------------------------------------------
//
// A user message is the script: "RUN <call>" makes the one tool call, "RUNMANY <calls>" several
// at once, "SLOW …" takes three seconds to answer; anything else is echoed as "said: …".

const chats: { tools: string[]; system: string }[] = []
const json = (res: ServerResponse, body: unknown) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))
const ollama = httpServer(async (req, res) => {
  let raw = ''
  for await (const chunk of req) raw += chunk
  if (req.url === '/api/tags') return void json(res, { models: [{ name: MODEL }] })
  if (req.url === '/api/show') return void json(res, { capabilities: ['completion', 'tools'], model_info: { 'x.context_length': 131072 } })
  if (req.url !== '/api/chat') return void res.writeHead(404).end()
  const body = JSON.parse(raw) as J
  if (body.stream === false) return void json(res, { message: { role: 'assistant', content: '{"title":"Thread tools check"}' }, done: true })
  chats.push({ tools: (body.tools ?? []).map((t: J) => t.function.name), system: String(body.messages?.[0]?.content ?? '') })
  const at = body.messages.findLastIndex((m: J) => m.role === 'user')
  const text = String(body.messages[at]?.content ?? '')
  const answered = body.messages.slice(at + 1).some((m: J) => m.role === 'tool' || m.role === 'assistant')
  const call = (c: J) => ({ function: c })
  let message: J
  if (text.startsWith('RUN ') || text.startsWith('RUNMANY ')) {
    const parsed = JSON.parse(text.slice(text.indexOf(' ') + 1)) as J | J[]
    const calls = Array.isArray(parsed) ? parsed : [parsed]
    message = answered ? { role: 'assistant', content: 'Finished.' } : { role: 'assistant', content: '', tool_calls: calls.map(call) }
  } else if (text.startsWith('SLOW')) { await sleep(3000); message = { role: 'assistant', content: `slowly: ${text}` } }
  else message = { role: 'assistant', content: `said: ${text}` }
  res.writeHead(200, { 'Content-Type': 'application/x-ndjson' })
  res.end(JSON.stringify({ message, done: false }) + '\n' + JSON.stringify({ message: { role: 'assistant', content: '' }, done: true, prompt_eval_count: 100, eval_count: 10 }) + '\n')
})
await new Promise<void>((resolve) => ollama.listen(0, '127.0.0.1', resolve))
const OLLAMA_URL = `http://127.0.0.1:${(ollama.address() as { port: number }).port}`

// --- 2. The real server over HTTP ----------------------------------------------------------------------

const server = new Server({ GITHUB_CLIENT_ID: 'x', GITHUB_CLIENT_SECRET: 'x', ADMIN_GITHUB_IDS: '1,2', NOTIFY_WATCH: 'off', OLLAMA_URL, OLLAMA_API_KEY: 'fake-key', AGENT_TASKS: 'off', SESSION_SECRET: process.env.SESSION_SECRET! })
try {
  await server.start()
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(join(server.data, 'mvlos.db'))
  const sha = (s: string) => createHash('sha256').update(s).digest('hex')
  const sid = randomBytes(24).toString('hex')
  const otherSid = randomBytes(24).toString('hex')
  const now = Date.now()
  for (const [id, name, token] of [[1, 'tools-one', sid], [2, 'tools-two', otherSid]] as const) {
    db.prepare('INSERT INTO users (id, github_id, login, github_token, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, id, name, encrypt('none'), now, now)
    db.prepare('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(sha(token), id, now, now + 86400_000)
  }
  const headers = (who: string) => ({ Cookie: `mvlos_sid=${who}`, 'X-MvL-Account': who === sid ? '1' : '2', Origin: server.origin, 'Content-Type': 'application/json' })
  const api = async (method: string, path: string, body?: unknown, who = sid): Promise<{ status: number; body: J }> => {
    const res = await fetch(server.origin + path, { method, headers: headers(who), body: body === undefined ? undefined : JSON.stringify(body) })
    const text = await res.text()
    let parsed: J = {}
    try { parsed = JSON.parse(text) } catch { parsed = { text } }
    return { status: res.status, body: parsed }
  }
  // The deferred tools (server/agentToolLoad.ts) count as loaded already, as after load_tools (that
  // itself is checked in scripts/agents-deferred-tools.ts).
  const newThread = async (extra: J = {}, who = sid) => {
    const t = (await api('POST', '/api/agents/threads', { model: MODEL, permission: 'default', ...extra }, who)).body as J
    if (t?.id) db.prepare('UPDATE agent_threads SET loaded_tools = ? WHERE id = ?').run(JSON.stringify(Object.keys(DEFERRED_TOOLS)), t.id)
    return t
  }
  const get = async (thread: string, who = sid) => (await api('GET', `/api/agents/threads/${thread}`, undefined, who)).body as J
  const view = async (thread: string, who = sid) => (await get(thread, who)).thread as J | undefined
  const sleep100 = () => sleep(100)
  async function until(what: string, test: () => Promise<boolean> | boolean, ms = 12_000): Promise<boolean> {
    const end = Date.now() + ms
    while (Date.now() < end) {
      if (await test()) return true
      await sleep100()
    }
    check(`${what} (timed out)`, false)
    return false
  }
  const atRest = async (thread: string, who = sid) => until(`the thread ${thread.slice(0, 8)} is at rest`, async () => { const t = await view(thread, who); return !!t && !t.running })
  /** A turn, streamed to its end, that answers every card as it comes with `allow` (or a decline). Answers its events. */
  async function turn(thread: string, text: string, allow = true, who = sid): Promise<J[]> {
    for (let i = 0; i < 100 && (await view(thread, who))?.running; i++) await sleep100()
    const res = await fetch(`${server.origin}/api/agents/threads/${thread}/messages`, { method: 'POST', headers: headers(who), body: JSON.stringify({ text, client: { timeZone: 'Europe/Amsterdam' } }) })
    const reader = res.body!.getReader()
    const dec = new TextDecoder()
    const events: J[] = []
    let buf = ''
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buf += dec.decode(value, { stream: true })
      let nl
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl)
        buf = buf.slice(nl + 1)
        if (!line.trim()) continue
        const e = JSON.parse(line)
        events.push(e)
        if (e.type === 'approval') await api('POST', `/api/agents/threads/${thread}/approve`, { callId: e.callId, allow }, who)
      }
    }
    if (res.status !== 200) events.push({ type: 'status', status: res.status })
    return events
  }
  /** What one tool (or every call of it, in order) answered in a turn; throws on a card the stand-in did not expect. */
  const results = (events: J[], name: string) => events.filter((e) => e.type === 'message' && e.message.role === 'tool' && e.message.toolName === name).map((e) => JSON.parse(e.message.content) as J)
  const run = (call: J) => `RUN ${JSON.stringify(call)}`
  const runMany = (calls: J[]) => `RUNMANY ${JSON.stringify(calls)}`
  const threadCount = async (who = sid) => (await api('GET', '/api/agents/threads', undefined, who)).body.length as number
  const approvals = (events: J[]) => events.filter((e) => e.type === 'approval').length

  // Hidden threads of every kind, and another account's thread: never listed, never reached.
  const project = (await api('POST', '/api/agents/projects', { name: 'Kitchen plans' })).body as J
  const parent = await newThread({ tools: ['threads', 'notes', 'projects'] })
  await api('PATCH', `/api/agents/threads/${parent.id}`, { projectId: project.id, workdir: { repo: randomUUID(), path: '/scratch', label: 'scratch' } })
  const archived = await newThread({ title: 'Older thread' })
  await api('PATCH', `/api/agents/threads/${archived.id}`, { archived: true, title: 'Older thread' })
  const pinned = await newThread()
  await api('PATCH', `/api/agents/threads/${pinned.id}`, { pinned: true })
  const foreign = await newThread({}, otherSid)
  const hidden = (quick: number, user: number) => db.prepare('INSERT INTO agent_threads (id, user_id, title, mode, model, archived, quick, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)').run(randomUUID(), user, `hidden ${quick}`, 'quick', MODEL, quick, now, now)
  hidden(1, 1); hidden(2, 1); hidden(3, 1); hidden(4, 1)

  {
    const e = await turn(parent.id, run({ name: 'list_threads', arguments: {} }))
    const r = results(e, 'list_threads')[0]
    const ids = (r?.threads ?? []).map((t: J) => t.id) as string[]
    check('list_threads answers without a card', approvals(e) === 0 && Array.isArray(r?.threads) && r.total === 2 && r.more === false)
    check('list_threads lists only this account\'s normal chat threads, archived ones excluded by default', ids.length === 2 && ids.includes(parent.id) && ids.includes(pinned.id) && !ids.includes(archived.id) && ![foreign.id].some((id) => ids.includes(id)))
    const mine = r.threads.find((t: J) => t.id === parent.id)
    check('each thread says its title, project, state, times and whether it is this thread', mine.this_thread === true && mine.project?.id === project.id && mine.project?.name === 'Kitchen plans' && mine.archived === false && mine.pinned === false && mine.running === true && typeof mine.created_at === 'string' && Number.isFinite(Date.parse(mine.updated_at)) && r.threads.find((t: J) => t.id === pinned.id).pinned === true && r.threads.find((t: J) => t.id === pinned.id).this_thread === false)
    const inc = results(await turn(parent.id, run({ name: 'list_threads', arguments: { archived: 'include' } })), 'list_threads')[0]
    const only = results(await turn(parent.id, run({ name: 'list_threads', arguments: { archived: 'only' } })), 'list_threads')[0]
    check('archived: include adds them (marked), only lists them alone', inc.threads.length === 3 && inc.threads.find((t: J) => t.id === archived.id).archived === true && only.threads.length === 1 && only.threads[0].id === archived.id)
    const byName = results(await turn(parent.id, run({ name: 'list_threads', arguments: { project: 'Kitchen plans' } })), 'list_threads')[0]
    const none = results(await turn(parent.id, run({ name: 'list_threads', arguments: { project: 'none', archived: 'include' } })), 'list_threads')[0]
    const byQuery = results(await turn(parent.id, run({ name: 'list_threads', arguments: { query: 'older', archived: 'include' } })), 'list_threads')[0]
    const missed = results(await turn(parent.id, run({ name: 'list_threads', arguments: { query: 'zebra' } })), 'list_threads')[0]
    const limited = results(await turn(parent.id, run({ name: 'list_threads', arguments: { limit: 1 } })), 'list_threads')[0]
    check('project: by name narrows, "none" lists those outside projects', byName.threads.length === 1 && byName.threads[0].id === parent.id && none.threads.length === 2 && !none.threads.some((t: J) => t.id === parent.id))
    check('query: a literal partial match on the title, case-folded; a miss is an empty list', byQuery.threads.length === 1 && byQuery.threads[0].id === archived.id && missed.threads.length === 0 && missed.total === 0)
    check('limit bounds the list, and says there is more', limited.threads.length === 1 && limited.more === true && limited.total === 2)
    const bad = results(await turn(parent.id, run({ name: 'list_threads', arguments: { archived: 'sometimes' } })), 'list_threads')[0]
    const noProject = results(await turn(parent.id, run({ name: 'list_threads', arguments: { project: 'no such project' } })), 'list_threads')[0]
    check('a bad archived value or unknown project is an error', /exclude, include or only/.test(bad.error) && /No project "no such project"/.test(noProject.error))
  }
  await atRest(parent.id)

  // Other accounts' threads and hidden threads are never reached, by id or by prefix.
  {
    const e = await turn(parent.id, runMany([
      { name: 'rename_thread', arguments: { thread_id: foreign.id, title: 'Stolen' } },
      { name: 'archive_thread', arguments: { thread_id: foreign.id } },
      { name: 'delete_thread', arguments: { thread_id: foreign.id } },
      { name: 'stop_thread', arguments: { thread_id: foreign.id } },
      { name: 'move_thread', arguments: { thread_id: foreign.id, project: 'none' } },
      { name: 'rename_thread', arguments: { thread_id: db.prepare('SELECT id FROM agent_threads WHERE quick = 4 AND user_id = 1').get() as J, title: 'Hidden' } },
      { name: 'rename_thread', arguments: { thread_id: 'nonsense', title: 'x' } },
      { name: 'rename_thread', arguments: { title: 'x' } },
    ]))
    const renamed = results(e, 'rename_thread'), del = results(e, 'delete_thread')[0]
    check('another account\'s thread is never renamed, archived, deleted, stopped or moved (only the delete asks first, as always)', e.filter((x) => x.type === 'approval').length === 1 && [renamed[0], results(e, 'archive_thread')[0], results(e, 'stop_thread')[0], results(e, 'move_thread')[0], del].every((r) => r.error === 'No such thread'))
    check('a hidden thread (a subagent\'s here) is not found either', renamed[1].error === 'No such thread')
    check('an unknown or missing thread is a clear error', renamed[2].error === 'No such thread' && /Say which thread/.test(renamed[3].error))
    const f = await view(foreign.id, otherSid)
    check('and the other account\'s thread is untouched', f.title === 'New thread' && f.archived === false && !!f)
    await atRest(parent.id)
  }

  // An ambiguous prefix, and a thread of this account reached by the start of its id.
  {
    const twin = randomUUID().slice(0, 8)
    db.prepare('INSERT INTO agent_threads (id, user_id, title, mode, model, archived, quick, created_at, updated_at) VALUES (?, 1, ?, ?, ?, 0, 0, ?, ?)').run(`${twin}-0000-4000-8000-000000000001`, 'twin a', 'quick', MODEL, now, now)
    db.prepare('INSERT INTO agent_threads (id, user_id, title, mode, model, archived, quick, created_at, updated_at) VALUES (?, 1, ?, ?, ?, 0, 0, ?, ?)').run(`${twin}-0000-4000-8000-000000000002`, 'twin b', 'quick', MODEL, now, now)
    const e = await turn(parent.id, runMany([
      { name: 'rename_thread', arguments: { thread_id: twin, title: 'Which' } },
      { name: 'rename_thread', arguments: { thread_id: twin.slice(0, 6), title: 'Which' } },
      { name: 'rename_thread', arguments: { thread_id: pinned.id.slice(0, 10), title: 'Pinned and named' } },
    ]))
    const r = results(e, 'rename_thread')
    check('an ambiguous start of an id is refused, and one shorter than 8 characters finds nothing', /matches several threads/.test(r[0].error) && r[1].error === 'No such thread')
    check('a thread is found by the start of its id', r[2].renamed?.title === 'Pinned and named' && (await view(pinned.id))?.title === 'Pinned and named')
  }

  // create_thread: a card in Ask first; declining makes nothing.
  {
    const before = await threadCount()
    const e = await turn(parent.id, run({ name: 'create_thread', arguments: { title: 'Declined', message: 'never sent' } }), false)
    const r = results(e, 'create_thread')[0]
    check('create_thread waits for the user on a card in Ask first', approvals(e) === 1 && e.some((x) => x.type === 'message' && x.message.role === 'tool' && x.message.toolName === 'create_thread'))
    check('declining creates nothing', /declined/.test(r.error) && (await threadCount()) === before)
    await atRest(parent.id)
  }

  // create_thread: allowed, with a title and a message: inherits, is named as the user's, starts a turn.
  {
    const e = await turn(parent.id, run({ name: 'create_thread', arguments: { title: '  Soup schedule  ', message: 'What soups on Thursday?' } }))
    const r = results(e, 'create_thread')[0]
    check('allowed, it creates a visible thread and says so', approvals(e) === 1 && /^[0-9a-f-]{36}$/.test(r.created?.id) && r.created.title === 'Soup schedule' && r.created.running === true && r.created.project?.id === project.id && /answering/.test(r.note))
    const made = (await view(r.created.id))!
    const madeMessages = (await get(r.created.id)).messages as J[]
    check('the new thread inherits the model, mode, tools, permission, work folder and project, and never more tools', made.model === MODEL && made.mode === parent.mode && made.permission === 'default' && made.projectId === project.id && made.workdir?.path === '/scratch' && JSON.stringify(made.tools) === JSON.stringify((await view(parent.id))?.tools) && !made.tools.includes('mail') && !made.tools.includes('images'))
    check('its title is the user\'s (the title model leaves it alone)', made.titleSource === 'user' && made.title === 'Soup schedule')
    check('the message is the user\'s first message, and it is answered there', madeMessages[0].role === 'user' && madeMessages[0].content === 'What soups on Thursday?' && await until('the new thread answers', async () => ((await get(r.created.id)).messages as J[]).some((m: J) => m.role === 'assistant' && m.content === 'said: What soups on Thursday?')))
    await atRest(r.created.id)
    check('the title model did not rename it afterwards', (await view(r.created.id))?.title === 'Soup schedule')
    const listed = results(await turn(parent.id, run({ name: 'list_threads', arguments: { query: 'soup' } })), 'list_threads')[0]
    check('list_threads and the thread list both show it', listed.threads.length === 1 && listed.threads[0].id === r.created.id && ((await api('GET', '/api/agents/threads')).body as J[]).some((t) => t.id === r.created.id))
    await atRest(parent.id)
  }

  // create_thread without a message: an idle thread the user can open; into "none"; and in Bypass without a card.
  {
    const e = await turn(parent.id, run({ name: 'create_thread', arguments: { title: 'Idle ideas', project: 'none' } }))
    const r = results(e, 'create_thread')[0]
    const made = await view(r.created.id)
    check('without a message the new thread waits, idle, in no project', approvals(e) === 1 && r.created.running === false && /waits for the user/.test(r.note) && made.projectId === null && made.running === false && ((await get(r.created.id)).messages as J[]).length === 0 && made.title === 'Idle ideas')
    await atRest(parent.id)
    const bypass = await newThread({ tools: ['threads'], permission: 'bypass' })
    const be = await turn(bypass.id, run({ name: 'create_thread', arguments: { title: 'No card' } }))
    const bm = await view(results(be, 'create_thread')[0].created.id)
    check('Bypass starts a thread without a card, which inherits Bypass', approvals(be) === 0 && bm.title === 'No card' && bm.permission === 'bypass')
    const declinedAgain = await turn(bypass.id, run({ name: 'create_thread', arguments: { title: 'Bad', message: '' } }))
    check('an empty message or title is an error', /empty/.test(results(declinedAgain, 'create_thread')[0].error))
    await atRest(bypass.id)
  }

  // Plan: no thread writes offered, list_threads is; a stale call is refused.
  {
    const plan = await newThread({ tools: ['threads', 'projects'], permission: 'plan' })
    const e = await turn(plan.id, run({ name: 'create_thread', arguments: { title: 'Not in plan' } }))
    const offered = chats.at(-1)!.tools
    check('Plan offers list_threads but none of the thread writes, and says it may only read', offered.includes('list_threads') && !offered.some((n) => WRITES.includes(n)) && /Plan mode is on/.test(chats.at(-1)!.system))
    check('a stale create_thread in Plan is refused and creates nothing', /switched off|Plan mode/.test(results(e, 'create_thread')[0].error) && !(await api('GET', '/api/agents/threads')).body.some((t: J) => t.title === 'Not in plan'))
    await atRest(plan.id)
  }

  // rename, archive, restore, pin, unpin and move another thread; move_thread still moves this one.
  {
    const target = await newThread({ title: 'To manage' })
    await api('PATCH', `/api/agents/threads/${target.id}`, { title: 'To manage' })
    const e = await turn(parent.id, runMany([
      { name: 'rename_thread', arguments: { thread_id: target.id, title: 'Managed well' } },
      { name: 'archive_thread', arguments: { thread_id: target.id } },
      { name: 'pin_thread', arguments: { thread_id: target.id } },
      { name: 'move_thread', arguments: { thread_id: target.id, project: 'Kitchen plans' } },
    ]))
    const r = (n: string) => results(e, n)[0]
    check('rename, archive, pin and move of another thread run without a card', approvals(e) === 0 && r('rename_thread').renamed?.title === 'Managed well' && r('archive_thread').archived === true && r('pin_thread').pinned === true && r('move_thread').moved?.id === project.id)
    const after = results(await turn(parent.id, run({ name: 'list_threads', arguments: { archived: 'include' } })), 'list_threads')[0].threads.find((t: J) => t.id === target.id)
    const tv = await view(target.id)
    check('list_threads and the thread itself show the changes', after.title === 'Managed well' && after.archived === true && after.pinned === true && after.project?.id === project.id && tv.titleSource === 'user' && tv.aliases.some((a: J) => a.title === 'To manage'))
    await atRest(parent.id)
    const e2 = await turn(parent.id, runMany([
      { name: 'archive_thread', arguments: { thread_id: target.id, archived: false } },
      { name: 'pin_thread', arguments: { thread_id: target.id, pinned: false } },
      { name: 'move_thread', arguments: { project: 'none' } },
      { name: 'archive_thread', arguments: { thread_id: target.id, archived: 'yes' } },
      { name: 'rename_thread', arguments: { thread_id: target.id, title: '' } },
    ]))
    const r2 = (n: string) => results(e2, n)[0]
    check('restore, unpin and moving this thread out of its project work; bad values are errors', r2('archive_thread').archived === false && r2('pin_thread').pinned === false && /out of any project/.test(r2('move_thread').moved) && r2('move_thread').thread === parent.id && /true or false/.test(results(e2, 'archive_thread')[1].error) && /empty/.test(results(e2, 'rename_thread')[0].error))
    const tv2 = await view(target.id)
    const pv = await view(parent.id)
    check('the thread is restored, unpinned and in its project; the parent is in none', tv2.archived === false && tv2.pinned === false && tv2.projectId === project.id && pv.projectId === null)
    await atRest(parent.id)
  }

  // stop_thread: stops another working thread; refuses this one.
  {
    const busy = await newThread({ title: 'Busy one' })
    void fetch(`${server.origin}/api/agents/threads/${busy.id}/messages`, { method: 'POST', headers: headers(sid), body: JSON.stringify({ text: 'SLOW 3s', client: { timeZone: 'Europe/Amsterdam' } }) })
    await until('the busy thread is running', async () => (await view(busy.id))?.running)
    const e = await turn(parent.id, runMany([
      { name: 'stop_thread', arguments: { thread_id: busy.id } },
      { name: 'stop_thread', arguments: { thread_id: parent.id } },
    ]))
    const r = results(e, 'stop_thread')
    check('stop_thread stops a working thread and says it was working', r[0].state === 'working' && r[0].stopped === true && r[0].thread === busy.id)
    check('it refuses this thread', /cannot stop itself/.test(r[1].error))
    await atRest(busy.id)
    check('the stopped thread is at rest and marked stopped', !(await view(busy.id))?.running && (await view(busy.id))?.interrupted?.reason === 'stopped')
    const again = results(await turn(parent.id, run({ name: 'stop_thread', arguments: { thread_id: busy.id } })), 'stop_thread')[0]
    check('stopping a thread at rest says there was nothing to stop', again.state === 'not working' && again.stopped === false && /nothing to stop/.test(again.note))
    await atRest(parent.id)
  }

  // No turn room: the account already has its two turns going; the message is not started and no empty thread stays.
  {
    const busy = await newThread({ title: 'Busy two' })
    void fetch(`${server.origin}/api/agents/threads/${busy.id}/messages`, { method: 'POST', headers: headers(sid), body: JSON.stringify({ text: 'SLOW 3s again', client: { timeZone: 'Europe/Amsterdam' } }) })
    await until('the busy thread is running', async () => (await view(busy.id))?.running)
    const before = await threadCount()
    const e = await turn(parent.id, run({ name: 'create_thread', arguments: { title: 'No room', message: 'SLOW never' } }))
    const r = results(e, 'create_thread')[0]
    check('with no turn room left the thread is not made, and the error says why', approvals(e) === 1 && /At most 2 threads answer at once/.test(r.error) && (await threadCount()) === before && !(await api('GET', '/api/agents/threads')).body.some((t: J) => t.title === 'No room'))
    await atRest(busy.id)
    await atRest(parent.id)
  }

  // The cap: at most four threads per message of the user; a new message resets it.
  {
    const before = await threadCount()
    const e = await turn(parent.id, runMany(Array.from({ length: 5 }, (_, i) => ({ name: 'create_thread', arguments: { title: `Capped ${i}` } }))))
    const r = results(e, 'create_thread')
    check('four threads can be started per message, the fifth is refused and nothing extra is made', r.length === 5 && r.slice(0, 4).every((x) => /^[0-9a-f-]{36}$/.test(x.created?.id)) && /At most 4 threads can be started per message/.test(r[4].error) && (await threadCount()) === before + 4)
    await atRest(parent.id)
    const next = await turn(parent.id, run({ name: 'create_thread', arguments: { title: 'Fresh budget' } }))
    check('the next message of the user has a fresh budget', /^[0-9a-f-]{36}$/.test(results(next, 'create_thread')[0].created?.id))
    await atRest(parent.id)
  }

  // delete_thread: a card; this one is refused; another one goes, with its messages.
  {
    const victim = await newThread()
    await turn(victim.id, 'keep me')
    const before = await threadCount()
    const declined = await turn(parent.id, run({ name: 'delete_thread', arguments: { thread_id: victim.id } }), false)
    check('delete_thread waits for a card, and a decline keeps the thread', approvals(declined) === 1 && /declined/.test(results(declined, 'delete_thread')[0].error) && (await threadCount()) === before)
    await atRest(parent.id)
    const e = await turn(parent.id, runMany([
      { name: 'delete_thread', arguments: { thread_id: parent.id } },
      { name: 'delete_thread', arguments: { thread_id: victim.id } },
    ]))
    const r = results(e, 'delete_thread')
    check('it refuses this thread and deletes another on approval', approvals(e) === 2 && /cannot delete itself/.test(r[0].error) && r[1].deleted?.id === victim.id && (await threadCount()) === before - 1 && (await api('GET', `/api/agents/threads/${victim.id}`)).status === 404)
    const gone = await api('GET', `/api/agents/threads/${victim.id}`, undefined, otherSid)
    check('and nothing of it is left in the database', (db.prepare('SELECT count(*) AS n FROM agent_messages WHERE thread_id = ?').get(victim.id) as J).n === 0 && (db.prepare('SELECT count(*) AS n FROM agent_threads WHERE id = ?').get(victim.id) as J).n === 0 && gone.status === 404)
    await atRest(parent.id)
  }

  // A subagent is offered none of the thread writes.
  {
    const host = await newThread({ tools: ['threads', 'notes'] })
    await atRest(host.id)
    const e = await turn(host.id, run({ name: 'spawn_agent', arguments: { name: 'lister', instruction: 'List the threads you can reach.' } }))
    const spawned = results(e, 'spawn_agent')[0]
    const childId = spawned?.id as string | undefined
    await until('the subagent has been asked', async () => chats.some((c) => /You are a subagent called/.test(c.system) && c.system.includes('lister')))
    const childTools = chats.find((c) => /You are a subagent called/.test(c.system) && c.system.includes('lister'))?.tools ?? []
    check('a subagent gets list_threads at most, and none of the thread writes', /^[0-9a-f-]{36}$/.test(childId ?? '') && childTools.includes('list_threads') && childTools.includes('search_threads') && !childTools.some((n) => WRITES.includes(n)))
    await atRest(host.id)
  }
  db.close()
} catch (e) {
  check(`HTTP checks threw: ${(e as Error).stack}\n${server.log.slice(-3000)}`, false)
} finally {
  await server.dispose().catch(() => {})
  ollama.close()
  rmSync(scratch, { recursive: true, force: true })
}
finish()
