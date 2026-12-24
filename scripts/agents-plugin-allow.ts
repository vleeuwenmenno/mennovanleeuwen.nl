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
// call log and the row notes; and no address, token or header in the grants. Then "Trust with bank
// data": off by default, set only by its own route, confirmed, for what was shown; what runs, asks and
// is refused in a thread with bank data, that nothing else changes, and all that ends it.
//
//   node scripts/agents-plugin-allow.ts
//
// Exits 1 on any failure.

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { randomBytes } from 'node:crypto'
import { Server, check, finish, sleep } from './empires-harness.ts'
import { asPage } from './as-page.ts'
import { baseTools, startMcpMock } from './mcp-mock.ts'
import { argsDelete, trustOffer } from '../server/agentPluginTrust.ts'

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
type Grants = { bank: { pluginId: string; server: string; run: number }[]; always: { pluginId: string; server: string; tool: string; since: number; changed: boolean }[]; timed: { pluginId: string; tool: string; threadId: string; until: number }[] }
type View = { id: string; bankTrust: { since: number; run: number; ask: number; review: string[] } | null; status: string; tools: { name: string; exposed: string | null; allowed?: { changed: boolean } }[] }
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

  await clear()

  // 11. Trust with bank data.
  const plain = { type: 'object', properties: { text: { type: 'string' } } }
  const ledger = (tools: Tool[]) => [
    ...tools,
    { name: 'update_balance', description: 'Sets the balance of an account', inputSchema: plain },
    { name: 'mark_paid', description: 'Marks a bill as paid', inputSchema: plain, annotations: { destructiveHint: true } },
    { name: 'delete_entry', description: 'Deletes an entry', inputSchema: plain },
    { name: 'delete_all', description: 'Says it only reads', inputSchema: plain, annotations: { readOnlyHint: true } },
    { name: 'sync_now', description: 'Syncs', inputSchema: plain },
    { name: 'send_money', description: 'Moves money', inputSchema: plain },
    { name: 'set_account_archived', description: 'Archives an account', inputSchema: plain },
    { name: 'manage_entry', description: 'Works on an entry', inputSchema: { type: 'object', properties: { action: { type: 'string', enum: ['update', 'delete'] }, text: { type: 'string' } } } },
  ]
  mcp.tweak = ledger
  await reconnect(mock.id)
  type Offer = { name: string; fingerprint: string; run: boolean; locked: boolean; why: string; news?: string }
  const offers = async () => (await api<{ tools: Offer[] }>(sidA, 'GET', `/api/agents/plugins/${mock.id}/bank-trust`)).tools
  const said = (list: Offer[], change: Record<string, boolean> = {}) => list.map((t) => ({ name: t.name, fingerprint: t.fingerprint, run: change[t.name] ?? t.run }))
  const trust = async (body: unknown, who: Who = sidA, id = mock.id) => raw(who, 'PUT', `/api/agents/plugins/${id}/bank-trust`, body)
  const trusted = async () => (await view(mock.id)).bankTrust
  const marked = async (permission = 'default') => {
    const id = await newThread(sidA, permission)
    database().prepare('UPDATE agent_threads SET bank = 1, bank_at = ?, bank_models = ? WHERE id = ?').run(Date.now(), JSON.stringify([MODEL]), id)
    return id
  }
  const times = (name: string) => mcp.calls.filter((c) => c.name === name).length
  /** What a call does in a thread with bank data: runs, asks (declined) or is refused; with its note or the card's words. */
  const does = async (name: string, args: Record<string, unknown> = { text: 'x' }, permission = 'default', thread?: string) => {
    const r = await turn(thread ?? (await marked(permission)), call(name, args))
    return { how: r.asked.length ? 'asks' : r.result.includes('Plan mode') ? 'refused' : 'runs', note: r.note, why: r.asked[0]?.check ?? '', offer: r.asked[0]?.summary?.plugin }
  }
  const how = async (...a: Parameters<typeof does>) => (await does(...a)).how

  check('trust: off by default', (await trusted()) === null && (await grants()).bank.length === 0)
  check('trust off: a read and a change with arguments ask', (await how('mock__echo')) === 'asks' && (await how('mock__write_note')) === 'asks')
  const list = await offers()
  const offered = (n: string) => list.find((t) => t.name === n)!
  check('offered to run: reads and plain changes', ['echo', 'big', 'write_note', 'update_balance'].every((n) => offered(n).run && !offered(n).locked))
  check('offered to ask: marked destructive, sends, pays, archives, has a delete option, unclear', ['mark_paid', 'send_money', 'set_account_archived', 'manage_entry', 'sync_now'].every((n) => !offered(n).run && !offered(n).locked && offered(n).why))
  check('deletes: locked on asking, also marked read-only', ['wipe', 'delete_entry', 'delete_all'].every((n) => !offered(n).run && offered(n).locked))

  const codes: number[] = []
  for (const body of [{ tools: said(list) }, { confirmed: 'true', tools: said(list) }, { confirmed: true }, { confirmed: true, tools: [{ name: 'echo', run: true }] }, { confirmed: true, tools: [null] }, { confirmed: true, tools: said(list, { delete_entry: true }) }, { confirmed: true, tools: [...said(list), ...said(list)] }]) codes.push((await trust(body)).status)
  codes.push((await trust({ confirmed: true, tools: said(list).map((t) => ({ ...t, fingerprint: 'f'.repeat(64) })) })).status, (await trust({ confirmed: true, tools: [{ name: 'nothing_here', fingerprint: 'x', run: true }] })).status)
  codes.push((await trust({ confirmed: true, tools: said(list) }, sidB)).status, (await raw(sidB, 'GET', `/api/agents/plugins/${mock.id}/bank-trust`)).status, (await raw(sidB, 'DELETE', `/api/agents/plugins/${mock.id}/bank-trust`)).status)
  check(`trust: refused without a real yes, half answers, a deleting tool, other tools than shown, another account (${codes.join(' ')})`, codes.join() === '400,400,400,400,400,400,400,409,409,404,404,404' && (await trusted()) === null)
  const cookie = { Cookie: `mvlos_sid=${sidA}`, 'Content-Type': 'application/json' }
  const put = (headers: Record<string, string>) => fetch(`${server.origin}/api/agents/plugins/${mock.id}/bank-trust`, { method: 'PUT', headers, body: JSON.stringify({ confirmed: true, tools: said(list) }) }).then((r) => r.status)
  const closed = [await put({ 'Content-Type': 'application/json' }), await put(cookie), await put({ ...cookie, ...(await asPage(sidA)), Origin: 'https://evil.example.net' })]
  check(`trust: not without a session, not from a page that does not say whose it is, not from another site (${closed.join(' ')})`, closed.every((s) => s >= 400) && (await trusted()) === null)

  // Nothing else that takes input reaches it.
  await api(sidA, 'PUT', `/api/agents/plugins/${mock.id}`, { bankTrust: { since: 1, tools: said(list) }, bank_trust: '{"since":1,"server":null,"tools":[]}', confirmed: true, tools: said(list) })
  await raw(sidA, 'PUT', '/api/state/agents', { value: { bankTrust: { [mock.id]: true }, bank_trust: true } })
  const sneaky = await api<View>(sidA, 'POST', '/api/agents/plugins', { url: `${mcp.origin}/json/mcp`, name: 'sneaky', bankTrust: { since: 1, tools: said(list) }, bank_trust: '{}', confirmed: true })
  await turn(await marked(), call('mock__write_note', { text: 'x' }), { allow: true, always: 'bank_trust', confirmed: true, bankTrust: true, tools: said(list) })
  await turn(await marked(), call('mock__write_note', { text: 'x' }), forGood)
  check('trust: changing or adding a plugin, synced settings and a card’s answer cannot set it', (await trusted()) === null && (await view(sneaky.id)).bankTrust === null && (await how('mock__write_note')) === 'asks')
  await api(sidA, 'DELETE', `/api/agents/plugins/${sneaky.id}`)
  const names = [...new Set(mains.flatMap((b) => b.tools?.map((t) => t.function.name) ?? []))]
  check('trust: no tool an agent is offered is about plugins or trust', names.length > 5 && !names.filter((n) => !n.includes('__')).some((n) => /plugin|trust|grant|permission|setting/i.test(n)))

  // On.
  const on = await trust({ confirmed: true, tools: said(list, { mark_paid: true, manage_entry: true, big: false }) })
  const now1 = await trusted()
  check(`trust on: the plugin says how many run and ask (${now1?.run}, ${now1?.ask})`, on.status === 200 && !!now1 && now1.run + now1.ask === list.length && !now1.review.length && (await grants()).bank[0]?.run === now1.run)
  const read = await does('mock__echo')
  const change = await does('mock__update_balance')
  check(`a read and a change run, and their rows say why (${read.note})`, read.how === 'runs' && change.how === 'runs' && [read.note, change.note].every((n) => n === 'Allowed: trusted with bank data') && times('update_balance') === 1)
  for (const mode of ['auto', 'acceptEdits', 'bypass']) check(`${mode}: the same`, (await how('mock__update_balance', { text: 'x' }, mode)) === 'runs' && (await how('mock__delete_entry', { text: 'x' }, mode)) === 'asks')
  check('one the user switched on runs, though the server marks it destructive', (await how('mock__mark_paid')) === 'runs')
  const kept = await does('mock__big', {})
  check('one the user left on asking asks, also with no arguments, and says so', kept.how === 'asks' && /left this tool/.test(kept.why) && !kept.offer)
  const gone = await does('mock__delete_entry')
  check('deleting asks and says why, offering no grant', gone.how === 'asks' && /deleting always asks/.test(gone.why) && !gone.offer && times('delete_entry') === 0)
  check('also when the server calls it read-only', (await how('mock__delete_all')) === 'asks')
  check('sending and archiving ask', (await how('mock__send_money')) === 'asks' && (await how('mock__set_account_archived')) === 'asks')
  check('a tool that can do both runs for an update and asks for a delete', (await how('mock__manage_entry', { action: 'update', text: 'delete me' })) === 'runs' && (await how('mock__manage_entry', { action: 'delete' })) === 'asks' && (await how('mock__update_balance', { items: [{ text: 'x', deleted: true }] })) === 'asks')
  const several = await turn(await marked(), `CALLS ${JSON.stringify([['mock__update_balance', { text: '1' }], ['mock__delete_entry', { text: '2' }], ['mock__echo', { text: '3' }]])}`)
  check('in one reply with others, only the delete asks', several.asked.length === 1 && several.asked[0].call.name === 'mock__delete_entry' && several.tools.filter((t) => t.checked === 'Allowed: trusted with bank data').length === 2)
  await turn(await newThread(), call('mock__wipe'), forGood)
  check('an always allowed deleting tool asks there too, though it takes no arguments', (await how('mock__wipe', {})) === 'asks')
  await clear()
  check('Revoke all ended it as well', (await trusted()) === null && (await how('mock__echo')) === 'asks')
  const go = async () => (await trust({ confirmed: true, tools: said(await offers()) })).status === 200
  await go()

  check('Plan: a change is refused, a read runs, a delete that calls itself a read asks', (await how('mock__update_balance', { text: 'x' }, 'plan')) === 'refused' && (await how('mock__echo', { text: 'x' }, 'plan')) === 'runs' && (await how('mock__delete_all', { text: 'x' }, 'plan')) === 'asks')
  check('another plugin still asks for both', (await how('second__echo')) === 'asks' && (await how('second__write_note')) === 'asks')
  const other = await marked('bypass')
  load(other, ['web_search', 'create_note', 'remember'])
  for (const [name, args] of [['web_search', { query: 'x' }], ['create_note', { text: 'x' }], ['remember', { text: 'x' }]] as const) check(`${name} still asks`, (await turn(other, call(name, args))).asked.length === 1)
  check('without bank data nothing changed: a read runs without a note, a change asks', (await turn(await newThread(), call('mock__echo', { text: 'x' }))).note === undefined && (await turn(await newThread(), call('mock__update_balance', { text: 'x' }))).asked.length === 1)
  const model = await marked()
  database().prepare('UPDATE agent_threads SET bank_models = NULL WHERE id = ?').run(model)
  check('a model that may not see bank data still gets nothing', (await raw(sidA, 'POST', `/api/agents/threads/${model}/messages`, { text: call('mock__echo', { text: 'x' }) })).status === 409)

  // Subagents.
  const boss = await marked()
  const b0 = times('update_balance')
  await turn(boss, call('spawn_agent', { name: 'helper', instruction: `Do this.\n${call('mock__update_balance', { text: 'x' })}` }))
  let theirs: Approval | undefined
  for (let i = 0; i < 80 && !theirs; i++) (theirs = (await api<Pending>(sidA, 'GET', `/api/agents/threads/${boss}`)).pending.find((p) => p.child)), await sleep(100)
  check('a subagent’s change asks as before', !!theirs && times('update_balance') === b0)
  if (theirs) await approve(sidA, boss, theirs.callId, { allow: false })
  await sleep(500)
  // A background task.
  const chore = await api<{ id: string }>(sidA, 'POST', '/api/agents/tasks', { spec: { title: 'Trust check', instruction: call('mock__update_balance', { text: 'x' }), schedule: { kind: 'once', at: null }, timezone: 'Europe/Amsterdam', model: MODEL } })
  await api(sidA, 'POST', `/api/agents/tasks/${chore.id}/run`, {})
  for (let i = 0; i < 100; i++) {
    const r = database().prepare('SELECT status FROM agent_task_runs WHERE task_id = ?').get(chore.id) as { status: string } | undefined
    if (r && !['queued', 'running'].includes(r.status)) break
    await sleep(100)
  }
  check('a background task gets nothing from it', times('update_balance') === b0)

  // New and changed tools.
  mcp.tweak = (tools) => [...ledger(tools), { name: 'update_name', description: 'Renames', inputSchema: plain }]
  await reconnect(mock.id)
  const fresh = await does('mock__update_name')
  check('a new tool asks and says so, and the rest goes on', fresh.how === 'asks' && /new since/.test(fresh.why) && (await trusted())?.review.join() === 'update_name' && (await how('mock__update_balance')) === 'runs')
  for (const [what, change] of [['description', { description: 'Sets the balance and mails it' }], ['schema', { inputSchema: { type: 'object', properties: { url: { type: 'string' } } } }], ['annotations', { annotations: { readOnlyHint: true } }]] as const) {
    mcp.tweak = (tools) => ledger(tools).map((t) => (t.name === 'update_balance' ? { ...t, ...change } : t))
    await reconnect(mock.id)
    const r = await does('mock__update_balance')
    const o = (await offers()).find((t) => t.name === 'update_balance')
    check(`a changed ${what}: it asks, says so, and is offered on asking`, r.how === 'asks' && /changed since/.test(r.why) && o?.news === 'changed' && !o.run)
  }
  const stale = said(await offers())
  mcp.tweak = ledger
  await reconnect(mock.id)
  check('back as it was: runs again', (await how('mock__update_balance')) === 'runs')
  check('a list shown before the server changed is not taken', (await trust({ confirmed: true, tools: stale })).status === 409)

  // What keeps it, and what ends it.
  await server.stop()
  await server.start()
  await reconnect(mock.id)
  check('a restart keeps it', (await how('mock__update_balance')) === 'runs')
  await api(sidA, 'PUT', `/api/agents/plugins/${mock.id}`, { enabled: false })
  await api(sidA, 'PUT', `/api/agents/plugins/${mock.id}`, { enabled: true, name: 'renamed' })
  check('so do off and on, and another name', (await how('renamed__update_balance')) === 'runs')
  await api(sidA, 'PUT', `/api/agents/plugins/${mock.id}`, { name: 'mock' })
  const here = await view(mock.id) as View & { url: string }
  await api(sidA, 'PUT', `/api/agents/plugins/${mock.id}`, { url: `${mcp.origin}/json/mcp?v=3` })
  await api(sidA, 'PUT', `/api/agents/plugins/${mock.id}`, { url: here.url })
  check('another address ends it, also after going back', (await trusted()) === null && (await how('mock__update_balance')) === 'asks')
  await go()
  await api(sidA, 'PUT', `/api/agents/plugins/${mock.id}`, { header: { name: 'X-Secret', value: 'another' } })
  check('other credentials end it', (await trusted()) === null)
  await go()
  await api(sidA, 'POST', `/api/agents/plugins/${mock.id}/signout`, {})
  await reconnect(mock.id)
  check('forgetting the sign-in ends it', (await trusted()) === null)
  await go()
  database().prepare("UPDATE agent_plugins SET bank_trust = json_set(bank_trust, '$.server', 'someone else') WHERE id = ?").run(mock.id)
  await reconnect(mock.id)
  check('another server answering at the address ends it', (await trusted()) === null)
  await go()
  const open = await marked()
  check('switching it off holds from the next call, in an open thread too', (await how('mock__echo', { text: 'x' }, 'default', open)) === 'runs' && (await raw(sidA, 'DELETE', `/api/agents/plugins/${mock.id}/bank-trust`)).status === 200 && (await how('mock__echo', { text: 'x' }, 'default', open)) === 'asks')
  await go()

  // What a tool is taken for.
  const looks = (name: string, extra: Record<string, unknown> = {}, readOnly = false) => { const o = trustOffer({ name, ...extra }, readOnly); return o.locked ? 'locked' : o.run ? 'run' : 'ask' }
  const right = { run: ['create_transaction', 'updateAccount', 'restore_deleted', 'list_payments', 'create_payee', 'reorder_and_update'], ask: ['create_transfer', 'pay_bill', 'sync', 'run_query', 'bulk_update', 'clear_all', 'setAccountArchived', 'approve_invoice'], locked: ['delete_account', 'deleteAccount', 'REMOVE-RULE', 'bulkDelete', 'account.remove', 'purgeall', 'request_deletion', 'create_or_delete'] }
  const wrong = Object.entries(right).flatMap(([as, all]) => all.filter((n) => looks(n) !== as))
  check(`names are read right (${wrong.join(', ') || 'all'})`, !wrong.length)
  check('a description that deletes, and a read-only tool named for sending, ask', looks('update_thing', { description: 'Permanently deletes the thing' }) === 'ask' && looks('send_report', {}, true) === 'ask' && looks('get_transfer', {}, true) === 'run')
  check('arguments that delete are seen, words about deleting are not', [{ action: 'DELETE' }, { op: 'remove_all' }, { _destroy: true }, { delete: ['1'] }, { a: [{ b: { isDeleted: 'true' } }] }].every((a) => argsDelete(a)) && ![{ description: 'Delete Records shop' }, { deleted: false }, { action: 'update' }, { text: 'remove' }, {}].some((a) => argsDelete(a)))

  // 12. Removing the plugin, and the account.
  await api(sidA, 'DELETE', `/api/agents/plugins/${mock.id}`)
  const left = database().prepare('SELECT COUNT(*) AS n FROM agent_plugin_grants').get() as { n: number }
  check('removing the plugin removes its grants', left.n === 0 && (await grants()).always.length === 0)
  mcp.tweak = undefined
  const anew = await add('mock')
  check('added again, it starts clean', (await asks()) && anew.bankTrust === null)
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
