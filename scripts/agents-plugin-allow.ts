// Checks what a user can allow a plugin (MCP) tool to do without asking (server/agentPlugins.ts and
// approve in server/agents.ts): for a while in one thread, or always. The real server
// (server/index.ts) on a free port with a scratch DATA_DIR, two signed-in accounts, a stand-in for
// Ollama that plays the tool calls a message asks for, and a made-up MCP server (scripts/mcp-mock.ts)
// whose tools can be redefined while it runs.
//
// Covered: only that tool of that plugin, only that thread (for a while) and only from a plugin
// call's card, allowed, by its owner; the confirmation "always" needs; Plan and bank data still
// stopping it; the fingerprint (description, schema, annotations and address, but not key order);
// expiry, restart, revoke, removing the plugin or the account; subagents (their card stays answer
// once, their parent's grant covers them); background tasks (no plugin tools, grant or not); the
// call log and the row notes; and no address, token or header in the grants.
//
//   node scripts/agents-plugin-allow.ts
//
// Exits 1 on any failure.

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { randomBytes } from 'node:crypto'
import { Server, check, finish, sleep } from './empires-harness.ts'
import { asPage } from './as-page.ts'
import { baseTools, startMcpMock } from './mcp-mock.ts'

type Message = { role: string; content: string }
type ChatBody = { model: string; messages: Message[]; stream?: boolean; tools?: { function: { name: string } }[] }

const MODEL = 'main-model'
/** A "minute" of a timed grant in this check. */
const MINUTE = 1000
const FOR_A_WHILE = 'You allowed this for a while'
const ALWAYS = 'You always allow this (Settings → Agents → Permissions)'

// --- The stand-in for Ollama: "CALL <tool> <json>" plays that call, "CALLS [[tool, args], …]" several. ---

const mains: ChatBody[] = []
const json = (res: ServerResponse, body: unknown) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))
const reply = (res: ServerResponse, msg: { content?: string; tool_calls?: unknown[] }) => {
  res.writeHead(200, { 'Content-Type': 'application/x-ndjson' })
  res.write(`${JSON.stringify({ model: MODEL, message: { role: 'assistant', content: '', ...msg }, done: false })}\n`)
  res.end(`${JSON.stringify({ model: MODEL, message: { role: 'assistant', content: '' }, done: true, prompt_eval_count: 100, eval_count: 10 })}\n`)
}
const toolCall = (name: string, args: unknown) => ({ function: { name, arguments: args } })
function chat(body: ChatBody, res: ServerResponse) {
  if (body.stream === false) return json(res, { model: body.model, message: { role: 'assistant', content: '{"title":"Grants check"}' }, done: true })
  mains.push(body)
  const asks = /(?:^|\n)(CALLS? .*)$/m
  const at = body.messages.map((m) => m.role === 'user' && asks.test(m.content)).lastIndexOf(true)
  const said = at >= 0 ? asks.exec(body.messages[at].content)![1] : ''
  const round = at >= 0 ? body.messages.slice(at + 1).filter((m) => m.role === 'assistant').length : 1
  if (said && round === 0) {
    if (said.startsWith('CALLS ')) return reply(res, { tool_calls: (JSON.parse(said.slice(6)) as [string, unknown][]).map(([n, a]) => toolCall(n, a)) })
    const [, name, args] = /^CALL (\S+)(?: (.*))?$/.exec(said)!
    return reply(res, { tool_calls: [toolCall(name, args ? JSON.parse(args) : {})] })
  }
  if (body.tools?.some((t) => t.function.name === 'task_report')) return reply(res, { tool_calls: [toolCall('task_report', { status: 'done', summary: 'FINAL' })] })
  return reply(res, { content: 'FINAL' })
}
const ollama = createServer((req: IncomingMessage, res: ServerResponse) => {
  let raw = ''
  req.on('data', (d) => (raw += d))
  req.on('end', () => {
    const path = new URL(req.url ?? '/', 'http://x').pathname
    if (path === '/api/me') return void json(res, { name: 'someone' })
    if (path === '/api/tags') return void json(res, { models: [{ name: MODEL }] })
    if (path === '/api/show') return void json(res, { capabilities: ['completion', 'tools'], model_info: { 'x.context_length': 131072 } })
    if (path === '/api/chat') return chat(JSON.parse(raw) as ChatBody, res)
    res.writeHead(404).end()
  })
})
await new Promise<void>((r) => ollama.listen(0, '127.0.0.1', r))

// --- The site, with two accounts ---------------------------------------------------------------------

const server = new Server({ OLLAMA_URL: `http://127.0.0.1:${(ollama.address() as { port: number }).port}`, OLLAMA_API_KEY: 'fake-key', GITHUB_CLIENT_ID: 'x', GITHUB_CLIENT_SECRET: 'x', ADMIN_GITHUB_IDS: '1', PLUGIN_GRANT_MINUTE_MS: String(MINUTE) })
process.env.DATA_DIR = server.data
const { database, encrypt, sha256 } = await import('../server/db.ts')
const sidA = randomBytes(24).toString('hex')
const sidB = randomBytes(24).toString('hex')
const now = Date.now()
for (const [id, login, sid] of [[1, 'grant-admin', sidA], [2, 'grant-other', sidB]] as const) {
  database().prepare('INSERT INTO users (id, github_id, login, github_token, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, id, login, encrypt('none'), now, now)
  database().prepare('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(sha256(sid), id, now, now + 86400_000)
}
await server.start()
const mcp = await startMcpMock()

type Who = string
const raw = async (who: Who, method: string, path: string, body?: unknown) =>
  fetch(`${server.origin}${path}`, { method, redirect: 'manual', headers: { Cookie: `mvlos_sid=${who}`, ...(await asPage(who)), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) })
const api = async <T>(who: Who, method: string, path: string, body?: unknown) => {
  const res = await raw(who, method, path, body)
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`)
  return (await res.json()) as T
}

type Summary = { plugin?: { server: string; tool: string; destructive: boolean }; rows: [string, string][] }
type Approval = { callId: string; call: { name: string }; summary?: Summary; check?: string; child?: { id: string } }
type Saved = { role: string; content: string; checked?: string; toolName?: string }
type Thread = { id: string; pluginGrants: { pluginId: string; server: string; tool: string; until: number }[] }
type Grants = { always: { pluginId: string; server: string; tool: string; since: number; changed: boolean }[]; timed: { pluginId: string; tool: string; threadId: string; until: number }[] }
type View = { id: string; status: string; tools: { name: string; exposed: string | null; allowed?: { changed: boolean } }[] }
type Answer = Record<string, unknown> | ((a: Approval) => Record<string, unknown> | Promise<Record<string, unknown>>)

const approve = (who: Who, thread: string, callId: string, extra: Record<string, unknown>) => raw(who, 'POST', `/api/agents/threads/${thread}/approve`, { callId, ...extra })
const newThread = async (who: Who = sidA, permission = 'default') => (await api<Thread>(who, 'POST', '/api/agents/threads', { model: MODEL, mode: 'quick', permission })).id
/** The tools this check calls count as loaded already (plugin tools are deferred). */
function load(thread: string, names: string[]) {
  const row = database().prepare('SELECT loaded_tools FROM agent_threads WHERE id = ?').get(thread) as { loaded_tools: string | null } | undefined
  database().prepare('UPDATE agent_threads SET loaded_tools = ? WHERE id = ?').run(JSON.stringify([...new Set([...(row?.loaded_tools ? (JSON.parse(row.loaded_tools) as string[]) : []), ...names])]), thread)
}
/** One turn: what it asked, what the calls gave back. `answer` is what each card gets (default: decline). */
async function turn(thread: string, text: string, answer: Answer = { allow: false }, who: Who = sidA) {
  load(thread, [...text.matchAll(/[a-z0-9]+__[A-Za-z0-9_]+/g)].map((m) => m[0]))
  const asked: Approval[] = []
  const res = await raw(who, 'POST', `/api/agents/threads/${thread}/messages`, { text })
  if (!res.ok) throw new Error(`turn: ${res.status} ${await res.text()}`)
  const reader = res.body!.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  const answering: Promise<unknown>[] = []
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    let nl
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).trim()
      buffer = buffer.slice(nl + 1)
      if (!line) continue
      const e = JSON.parse(line) as Approval & { type: string }
      if (e.type === 'approval') {
        asked.push(e)
        answering.push((async () => approve(who, thread, e.callId, typeof answer === 'function' ? await answer(e) : answer))())
      }
    }
  }
  await Promise.all(answering)
  const t = await api<{ messages: Saved[] }>(who, 'GET', `/api/agents/threads/${thread}`)
  const last = t.messages.map((m) => m.role).lastIndexOf('user')
  const tools = t.messages.slice(last + 1).filter((m) => m.role === 'tool')
  return { asked, tools, result: tools[0]?.content ?? '', note: tools[0]?.checked }
}
const call = (name: string, args: Record<string, unknown> = {}) => `CALL ${name} ${JSON.stringify(args)}`
const write = (server = 'mock', text = 'hi') => call(`${server}__write_note`, { text })
const forA = (minutes: unknown) => ({ allow: true, always: 'plugin', minutes })
const forGood = { allow: true, always: 'plugin_always', confirmed: true }
const grants = (who: Who = sidA) => api<Grants>(who, 'GET', '/api/agents/plugin-grants')
const threadOf = async (id: string) => (await api<{ thread: Thread }>(sidA, 'GET', `/api/agents/threads/${id}`)).thread
const view = (id: string) => api<View>(sidA, 'GET', `/api/agents/plugins/${id}`)
const reconnect = (id: string) => api<View>(sidA, 'POST', `/api/agents/plugins/${id}/connect`, {})
const clear = () => api<Grants>(sidA, 'DELETE', '/api/agents/plugin-grants')
/** Whether a write in a new thread asks (it is declined). */
const asks = async (server = 'mock', permission = 'default') => (await turn(await newThread(sidA, permission), write(server))).asked.length === 1
const wrote = () => mcp.calls.filter((c) => c.name === 'write_note').length

try {
  const add = (name: string, extra: Record<string, unknown> = {}, path = '/json/mcp') => api<View>(sidA, 'POST', '/api/agents/plugins', { url: `${mcp.origin}${path}`, name, ...extra })
  const mock = await add('mock', { header: { name: 'X-Secret', value: 'SECRET-HEADER' } }, '/json/mcp?token=SECRET-QUERY')
  const second = await add('second')
  check('the made-up server is connected twice', mock.status === 'connected' && second.status === 'connected')

  // 1. The card, and what is refused or ignored.
  const t1 = await newThread()
  const first = await turn(t1, write())
  check('a write asks, and its card can be allowed', first.asked.length === 1 && first.asked[0].summary?.plugin?.tool === 'write_note' && first.asked[0].summary.plugin.server === 'mock' && !first.asked[0].summary.plugin.destructive && wrote() === 0)
  const wipe = await turn(t1, call('mock__wipe'))
  check('a destructive tool’s card says so', wipe.asked[0]?.summary?.plugin?.destructive === true)

  const statuses: number[] = []
  const refused = await turn(t1, write(), async (a) => {
    for (const extra of [{ always: 'plugin_always' }, { always: 'plugin_always', confirmed: 'yes' }, { always: 'plugin' }, forA(0), forA('15'), forA(1.5), forA(-5)]) statuses.push((await approve(sidA, t1, a.callId, { allow: true, ...extra })).status)
    statuses.push((await approve(sidB, t1, a.callId, forGood)).status)
    return { allow: false }
  })
  check(`without confirmed: true, or a whole number of minutes, it is a 400; another account gets a 404 (${statuses.join(' ')})`, statuses.join() === '400,400,400,400,400,400,400,404')
  check('a refused answer leaves the card waiting: it could still be declined, and nothing ran', refused.result.includes('declined') && wrote() === 0 && (await grants()).always.length === 0)

  await turn(t1, write(), { allow: false, always: 'plugin_always', confirmed: true })
  await turn(t1, write(), { allow: false, always: 'plugin', minutes: 15 })
  check('declined with a grant asked for: nothing is granted', (await grants()).always.length === 0 && (await grants()).timed.length === 0)
  load(t1, ['add_vocabulary_term'])
  const vocab = await turn(t1, call('add_vocabulary_term', { term: 'Quillfern' }), forGood)
  check('on a card that is no plugin call’s, a plugin grant is ignored', vocab.asked.length === 1 && !vocab.asked[0].summary?.plugin && (await grants()).always.length === 0 && (await asks()))

  // 2. For a while.
  const t2 = await newThread()
  const gave = await turn(t2, write(), forA(60))
  check('allow for 60 minutes: it runs', gave.asked.length === 1 && gave.result.includes('wrote hi'))
  const again = await turn(t2, write())
  check(`the same tool in the same thread runs without asking, and its row says why (${again.note})`, again.asked.length === 0 && again.result.includes('wrote hi') && again.note === FOR_A_WHILE)
  check('another tool of that plugin still asks', (await turn(t2, call('mock__wipe'))).asked.length === 1)
  check('the same tool of another plugin still asks', (await turn(t2, write('second'))).asked.length === 1)
  check('another thread still asks', await asks())
  const g2 = (await threadOf(t2)).pluginGrants
  check('the thread says what is allowed and until when', g2.length === 1 && g2[0].server === 'mock' && g2[0].tool === 'write_note' && g2[0].until > Date.now() && g2[0].until <= Date.now() + 60 * MINUTE)
  await api(sidA, 'PATCH', `/api/agents/threads/${t2}`, { permission: 'plan' })
  const n = wrote()
  const planned = await turn(t2, write())
  check('Plan mode refuses it all the same', planned.asked.length === 0 && planned.result.includes('Plan mode') && wrote() === n)
  await api(sidA, 'PATCH', `/api/agents/threads/${t2}`, { permission: 'bypass' })
  check('Bypass runs it on the grant', (await turn(t2, write())).asked.length === 0)
  await api(sidA, 'DELETE', `/api/agents/threads/${t2}/plugin-grants?plugin=${mock.id}&tool=write_note`)
  check('stop allowing: the next call asks', (await turn(t2, write())).asked.length === 1)

  const t3 = await newThread()
  await turn(t3, write(), forA(100000))
  const capped = (await threadOf(t3)).pluginGrants[0]
  check(`the minutes are capped at 60 (${Math.round((capped.until - Date.now()) / MINUTE)})`, capped.until <= Date.now() + 60 * MINUTE)
  await clear()
  await turn(t3, write(), forA(2))
  await sleep(2 * MINUTE + 200)
  check('it runs out: the call asks again and the thread no longer says it is allowed', (await turn(t3, write())).asked.length === 1 && (await threadOf(t3)).pluginGrants.length === 0)

  // 3. Two calls of the same tool in one reply: one answer covers both.
  const t4 = await newThread()
  let yes = 0
  const both = await turn(t4, `CALLS ${JSON.stringify([['mock__write_note', { text: 'one' }], ['mock__write_note', { text: 'two' }]])}`, () => (yes++, forA(15)))
  check(`two calls in one reply: one answer, both ran (${yes} cards, ${both.asked.length}, ${both.tools.map((t) => t.checked).join(' | ')})`, both.tools.length === 2 && both.tools.every((t) => t.content.includes('wrote')) && both.tools[1].checked === FOR_A_WHILE)
  await clear()

  // 4. Always.
  const t5 = await newThread()
  const always = await turn(t5, write(), forGood)
  check('always allow, confirmed: it runs', always.result.includes('wrote hi'))
  for (const mode of ['default', 'auto', 'acceptEdits', 'bypass']) {
    const t = await turn(await newThread(sidA, mode), write())
    check(`${mode}: runs without asking in a new thread, and says why`, t.asked.length === 0 && t.result.includes('wrote hi') && t.note === ALWAYS)
  }
  const inPlan = await turn(await newThread(sidA, 'plan'), write())
  check('plan: still refused', inPlan.asked.length === 0 && inPlan.result.includes('Plan mode'))
  check('another tool and another plugin still ask', (await turn(await newThread(), call('mock__wipe'))).asked.length === 1 && (await asks('second')))
  const logged = (await api<{ calls: { tool: string; status: string }[] }>(sidA, 'GET', `/api/agents/plugins/${mock.id}/calls`)).calls
  check('every call is in the plugin’s log', logged.filter((c) => c.tool === 'write_note' && c.status === 'ok').length >= 5)

  const listed = await grants()
  check('the grants name the server and tool, with since when', listed.always.length === 1 && listed.always[0].server === 'mock' && listed.always[0].tool === 'write_note' && !listed.always[0].changed && listed.always[0].since > now)
  check('and never an address, a token or a header', !/SECRET|127\.0\.0\.1|X-Secret|https?:/.test(JSON.stringify(listed)))
  check('another account sees none of them and can revoke none', (await grants(sidB)).always.length === 0 && (await api<Grants>(sidB, 'DELETE', `/api/agents/plugin-grants?plugin=${mock.id}&tool=write_note`)).always.length === 0 && (await grants()).always.length === 1)
  check('half a name revokes nothing', (await raw(sidA, 'DELETE', `/api/agents/plugin-grants?plugin=${mock.id}`)).status === 400 && (await grants()).always.length === 1)

  // 5. The fingerprint.
  type Tool = ReturnType<typeof baseTools>[number]
  const edit = (change: (t: Tool) => unknown) => (tools: Tool[]) => tools.map((t) => (t.name === 'write_note' ? change(t) : t))
  const reorder = (v: unknown): unknown => (Array.isArray(v) ? v.map(reorder) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).reverse().map(([k, x]) => [k, reorder(x)])) : v)
  mcp.tweak = edit(reorder as (t: Tool) => unknown)
  await reconnect(mock.id)
  check('the same tool with its keys in another order is not a change', !(await grants()).always[0].changed && !(await asks()))
  const changes: [string, (t: Tool) => unknown][] = [
    ['description', (t) => ({ ...t, description: 'Writes a note and emails it' })],
    ['input schema', (t) => ({ ...t, inputSchema: { type: 'object', properties: { text: { type: 'string' }, to: { type: 'string' } } } })],
    ['annotations', (t) => ({ ...t, annotations: { destructiveHint: true } })],
  ]
  for (const [what, change] of changes) {
    mcp.tweak = edit(change)
    await reconnect(mock.id)
    check(`a changed ${what}: it asks again`, await asks())
    check(`and the settings say it changed, without forgetting it`, (await grants()).always[0]?.changed === true && (await view(mock.id)).tools.find((t) => t.name === 'write_note')?.allowed?.changed === true)
    mcp.tweak = undefined
    await reconnect(mock.id)
    check(`changed back: allowed again (${what})`, !(await asks()))
  }
  await api(sidA, 'PUT', `/api/agents/plugins/${mock.id}`, { url: `${mcp.origin}/json/mcp?v=2` })
  check('another address: it asks again', (await asks()) && (await grants()).always[0].changed)
  await turn(await newThread(), write(), forGood)
  check('allowed anew: the grant is the new one', !(await asks()) && !(await grants()).always[0].changed)

  // 6. A restart keeps "always" and ends "for a while".
  const t6 = await newThread()
  await turn(t6, write('second'), forA(60))
  await server.stop()
  await server.start()
  await reconnect(mock.id)
  await reconnect(second.id)
  check('after a restart the always grant holds', !(await asks()))
  check('and the timed one is gone', (await turn(t6, write('second'))).asked.length === 1 && (await grants()).timed.length === 0)

  // 7. Revoke applies from the next call, in open threads too.
  const t7 = await newThread()
  check('before revoking: runs', (await turn(t7, write())).asked.length === 0)
  await api(sidA, 'DELETE', `/api/agents/plugin-grants?plugin=${mock.id}&tool=write_note`)
  check('after revoking: asks in the same thread', (await turn(t7, write())).asked.length === 1)
  await turn(t7, write(), forGood)
  await turn(t7, write('second'), forA(15))
  const emptied = await clear()
  check('revoke all ends the always and the timed ones', !emptied.always.length && !emptied.timed.length && (await asks()) && (await turn(t7, write('second'))).asked.length === 1)

  // 8. Bank data in the thread still asks.
  await turn(await newThread(), write(), forGood)
  await turn(await newThread(), call('mock__wipe'), forGood)
  const t8 = await newThread()
  await turn(t8, write('second'), forA(60))
  database().prepare('UPDATE agent_threads SET bank = 1, bank_at = ?, bank_models = ? WHERE id = ?').run(Date.now(), JSON.stringify([MODEL]), t8)
  const k = wrote()
  const banked = await turn(t8, write())
  check('bank data: an always allowed tool with arguments asks, says why, and offers no grant', banked.asked.length === 1 && !banked.asked[0].summary?.plugin && !!banked.asked[0].check && wrote() === k)
  check('bank data: a timed one asks too', (await turn(t8, write('second'))).asked.length === 1)
  check('bank data: a call with no arguments runs on its grant, as a read would', (await turn(t8, call('mock__wipe'))).asked.length === 0)
  await clear()

  // 9. Subagents: their card is answered once; their parent's grant covers them.
  type Pending = { pending: Approval[]; thread: { subagents?: { status: string }[] } }
  const parent = await newThread()
  const spawn = () => turn(parent, call('spawn_agent', { name: 'helper', instruction: `Do this.\n${write()}` }))
  const childCard = async () => {
    for (let i = 0; i < 80; i++) {
      const found = (await api<Pending>(sidA, 'GET', `/api/agents/threads/${parent}`)).pending.find((p) => p.child)
      if (found) return found
      await sleep(100)
    }
    return null
  }
  const settled = async () => {
    for (let i = 0; i < 100; i++) {
      const t = await api<Pending & { thread: { running: boolean } }>(sidA, 'GET', `/api/agents/threads/${parent}`)
      if (!t.thread.running && !t.thread.subagents?.some((s) => s.status === 'running' || s.status === 'waiting')) return
      await sleep(100)
    }
  }
  const w0 = wrote()
  await spawn()
  const card = await childCard()
  check('a subagent’s write asks, without the grant buttons', !!card && !card.summary?.plugin)
  if (card) await approve(sidA, parent, card.callId, forGood)
  await settled()
  check('its answer covers that one call only', wrote() === w0 + 1 && (await grants()).always.length === 0)
  await turn(parent, write(), forA(60))
  const w1 = wrote()
  await spawn()
  for (let i = 0; i < 80 && wrote() === w1; i++) await sleep(100)
  check('the parent’s grant covers its subagent', wrote() === w1 + 1)
  await settled()
  await clear()

  // 10. Background tasks have no plugin tools, whatever is allowed.
  await turn(await newThread(), write(), forGood)
  const task = await api<{ id: string }>(sidA, 'POST', '/api/agents/tasks', { spec: { title: 'Grants check', instruction: write(), schedule: { kind: 'once', at: null }, timezone: 'Europe/Amsterdam', model: MODEL } })
  const w2 = wrote()
  const seen = mains.length
  await api(sidA, 'POST', `/api/agents/tasks/${task.id}/run`, {})
  type Run = { status: string; thread_id: string | null }
  let run: Run | undefined
  for (let i = 0; i < 100; i++) {
    run = database().prepare('SELECT status, thread_id FROM agent_task_runs WHERE task_id = ?').get(task.id) as Run | undefined
    if (run && !['queued', 'running'].includes(run.status)) break
    await sleep(100)
  }
  const ran = database().prepare("SELECT content FROM agent_messages WHERE thread_id = ? AND role = 'tool'").all(run?.thread_id ?? '') as { content: string }[]
  check(`a background task is offered no plugin tool and its call does not run (${run?.status})`, ran.some((r) => r.content.includes('mock__write_note is not available in this task')) && !mains.slice(seen).some((b) => b.tools?.some((t) => t.function.name.includes('__'))) && wrote() === w2)

  // 11. Removing the plugin, and the account.
  await api(sidA, 'DELETE', `/api/agents/plugins/${mock.id}`)
  const left = database().prepare('SELECT COUNT(*) AS n FROM agent_plugin_grants').get() as { n: number }
  check('removing the plugin removes its grants', left.n === 0 && (await grants()).always.length === 0)
  await add('mock')
  check('added again, it starts clean', await asks())
  // The other account is no admin, so it has no plain-http server: its grant is written as approve would.
  database().prepare("INSERT INTO agent_plugin_grants (user_id, plugin_id, tool, fingerprint, created_at) VALUES (2, 'p000000000000', 'write_note', 'x', ?)").run(Date.now())
  await raw(sidB, 'DELETE', '/api/me')
  check('deleting the account removes its grants', (database().prepare('SELECT COUNT(*) AS n FROM agent_plugin_grants WHERE user_id = 2').get() as { n: number }).n === 0)
} catch (e) {
  check(`the check ran to its end (${(e as Error).stack})`, false)
  console.log(server.log.slice(-3000))
} finally {
  await server.stop()
  ollama.close()
  mcp.close()
}
finish()
