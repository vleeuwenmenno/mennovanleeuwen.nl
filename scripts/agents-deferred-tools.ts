// Checks deferred tools (server/agentToolLoad.ts): rarely used and plugin tools go as a one-line list
// in the system prompt until the model loads them with load_tools.
//
// 1. Pure rules: what is deferred, the order a round sends tools in, the compact list, load_tools by
//    name and by query, a call to a tool that was not loaded, and the stored set (old threads: none).
// 2. The real server (server/index.ts) over HTTP, against a stand-in for Ollama: the list follows
//    the thread's tool groups and plan mode, load_tools loads a tool for the next round, an unloaded
//    call does not run but loads it, a tool the thread may not use stays refused, the set survives a
//    new turn, a restart and a branch, and the Context panel counts what is sent and what is listed.
//
//   node scripts/agents-deferred-tools.ts
//
// Exits 1 on any failure.

import { createServer, type ServerResponse } from 'node:http'
import { join } from 'node:path'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { createHash, randomBytes } from 'node:crypto'
import { Server, check, finish, sleep } from './empires-harness.ts'
import { DEFERRED_TOOLS, deferredPrompt, isDeferred, LOAD_TOOLS, loadTools, parseLoaded, splitTools, summaryOf, unloadedCall } from '../server/agentToolLoad.ts'

type J = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
const MODEL = 'deferred-test'
process.env.SESSION_SECRET ||= randomBytes(32).toString('hex')

// --- 1. Pure rules ------------------------------------------------------------------------------------

{
  const def = (name: string, description = `${name} does a thing. More detail here.`) => ({ type: 'function' as const, function: { name, description, parameters: { type: 'object' as const, properties: { x: { type: 'string' } }, required: [] } } })
  const all = [def('web_search'), def('plan_video'), def('notes_read'), def('github__create_issue', 'Create an issue on GitHub. With labels.'), def('cancel_task')]
  check('plugin tools and the listed built-ins are deferred; everyday ones are not', isDeferred('github__create_issue') && isDeferred('plan_video') && isDeferred('create_task') && !isDeferred('web_search') && !isDeferred('generate_image') && !isDeferred('search_threads') && !isDeferred('update_todos'))
  check('the deferred list is one table', Object.keys(DEFERRED_TOOLS).length > 10)
  const none = splitTools(all, [])
  check('nothing loaded: always-loaded tools, then load_tools', JSON.stringify(none.sent.map((t) => t.function.name)) === JSON.stringify(['web_search', 'notes_read', LOAD_TOOLS]))
  check('the listed tools are all the allowed deferred ones', JSON.stringify(none.deferred.map((t) => t.function.name)) === JSON.stringify(['plan_video', 'github__create_issue', 'cancel_task']))
  const some = splitTools(all, ['cancel_task', 'plan_video', 'not_allowed'])
  check('loaded tools are appended in load order, and only allowed ones', JSON.stringify(some.sent.map((t) => t.function.name)) === JSON.stringify(['web_search', 'notes_read', LOAD_TOOLS, 'cancel_task', 'plan_video']))
  check('the listed set does not change when something is loaded (stable prompt)', deferredPrompt(some.deferred) === deferredPrompt(none.deferred))
  check('with nothing deferred, no load_tools and no list', splitTools([def('web_search')], []).sent.length === 1 && deferredPrompt([]) === '')
  const list = deferredPrompt(none.deferred)
  check('the list has a heading per plugin and kind, one line a tool', list.includes('Plugin github:\n- github__create_issue: Create an issue on GitHub.') && list.includes('Video:\n- plan_video: plan_video does a thing.') && !list.includes('More detail'))
  check('a summary is the first sentence, at most about 100 characters', summaryOf('Short one. Second.') === 'Short one.' && summaryOf('x'.repeat(50) + ' ' + 'y'.repeat(80)).length <= 100)
  const byName = loadTools({ names: ['cancel_task', 'web_search'] }, none.deferred, [])
  const out = JSON.parse(byName.output)
  check('load_tools by name answers the schema and marks it loaded', out.loaded?.[0]?.name === 'cancel_task' && out.loaded[0].parameters?.properties?.x && JSON.stringify(byName.loaded) === '["cancel_task"]')
  check('load_tools names what it could not load (not deferred / not allowed)', JSON.stringify(out.unknown) === '["web_search"]')
  const byQuery = loadTools({ query: 'github issue' }, none.deferred, ['cancel_task'])
  check('load_tools by query finds and adds to the set', JSON.parse(byQuery.output).loaded?.[0]?.name === 'github__create_issue' && JSON.stringify(byQuery.loaded) === '["cancel_task","github__create_issue"]')
  check('load_tools with nothing usable is an error and loads nothing', 'error' in JSON.parse(loadTools({ names: ['nope'] }, none.deferred, []).output) && loadTools({}, none.deferred, []).loaded.length === 0)
  const un = unloadedCall('plan_video', none.deferred, [])
  check('an unloaded call does not run: an error with the schema, and it is loaded now', !!un && /did not run/.test(JSON.parse(un.output).error) && JSON.parse(un.output).tool?.parameters && JSON.stringify(un.loaded) === '["plan_video"]')
  check('an unloaded call to a tool the thread may not use is not loaded', unloadedCall('delete_thread', none.deferred, []) === null)
  check('the stored set: NULL (old threads) and junk are none', parseLoaded(null).length === 0 && parseLoaded('{bad').length === 0 && parseLoaded('{"a":1}').length === 0 && JSON.stringify(parseLoaded('["a",2,"b"]')) === '["a","b"]')
}

// --- the stand-in for Ollama --------------------------------------------------------------------------

const requests: { thread: string; tools: string[]; system: string; messages: J[] }[] = []
const json = (res: ServerResponse, body: unknown) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))
type Reply = { calls?: { name: string; arguments: J }[]; content?: string }
function play(msgs: J[], tools: string[]): Reply {
  const at = msgs.findLastIndex((m) => m.role === 'user' && !String(m.content).startsWith('(A note from the app'))
  const text = String(msgs[at]?.content ?? '').replace(/\n\n\[Sent [^\]]*\]$/, '')
  const round = msgs.slice(at + 1).filter((m) => m.role === 'assistant').length
  const result = () => String(msgs.slice(at + 1).findLast((m) => m.role === 'tool')?.content ?? '')
  const [script, arg] = [text.split(' ')[0], text.slice(text.indexOf(' ') + 1)]
  // LOAD <tool>: load it, then (if it is offered now) call it, then answer with what came back.
  if (script === 'LOAD') {
    if (round === 0) return { calls: [{ name: LOAD_TOOLS, arguments: { names: [arg] } }] }
    if (round === 1) return tools.includes(arg) ? { calls: [{ name: arg, arguments: { task: 'no such task' } }] } : { content: `NOT OFFERED ${arg}` }
    return { content: `RESULT ${result().slice(0, 300)}` }
  }
  // CALL <tool>: call it straight away, then answer with what came back.
  if (script === 'CALL') return round === 0 ? { calls: [{ name: arg, arguments: { task: 'no such task', thread_id: 'x' } }] } : { content: `RESULT ${result().slice(0, 400)}` }
  return { content: 'ok' }
}
const ollama = createServer(async (req, res) => {
  let raw = ''
  for await (const chunk of req) raw += chunk
  if (req.url === '/api/tags') return void json(res, { models: [{ name: MODEL }] })
  if (req.url === '/api/show') return void json(res, { capabilities: ['completion', 'tools'], model_info: { 'x.context_length': 131072 } })
  if (req.url !== '/api/chat') return void res.writeHead(404).end()
  const body = JSON.parse(raw) as J
  if (body.stream === false) return void json(res, { message: { role: 'assistant', content: '{"title":"Deferred check"}' }, done: true })
  const system = String(body.messages?.[0]?.content ?? '')
  const thread = /current thread ID: ([0-9a-f-]{36})/.exec(system)?.[1] ?? ''
  const tools = (body.tools ?? []).map((t: J) => t.function.name)
  requests.push({ thread, tools, system, messages: body.messages })
  const step = play(body.messages, tools)
  const message = step.calls ? { role: 'assistant', content: '', tool_calls: step.calls.map((c) => ({ function: c })) } : { role: 'assistant', content: step.content ?? '' }
  res.writeHead(200, { 'Content-Type': 'application/x-ndjson' })
  res.end(JSON.stringify({ message, done: false }) + '\n' + JSON.stringify({ message: { role: 'assistant', content: '' }, done: true, prompt_eval_count: 100, eval_count: 10 }) + '\n')
})
await new Promise<void>((resolve) => ollama.listen(0, '127.0.0.1', resolve))
const OLLAMA_URL = `http://127.0.0.1:${(ollama.address() as { port: number }).port}`

// --- 2. The real server over HTTP ----------------------------------------------------------------------

const server = new Server({ GITHUB_CLIENT_ID: 'x', GITHUB_CLIENT_SECRET: 'x', ADMIN_GITHUB_IDS: '1', NOTIFY_WATCH: 'off', OLLAMA_URL, OLLAMA_API_KEY: 'fake-key', AGENT_TASKS: 'off', SESSION_SECRET: process.env.SESSION_SECRET! })
try {
  const { DatabaseSync } = await import('node:sqlite')
  // A scratch database for this process (server/db.ts reads DATA_DIR once), only to seal tokens the server opens.
  process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'agent-deferred-check-'))
  const { encrypt } = await import('../server/db.ts')
  await server.start()
  const db = new DatabaseSync(join(server.data, 'mvlos.db'))
  const sha = (s: string) => createHash('sha256').update(s).digest('hex')
  const sid = randomBytes(24).toString('hex')
  const now = Date.now()
  db.prepare('INSERT INTO users (id, github_id, login, github_token, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(1, 1, 'deferred-one', encrypt('none'), now, now)
  db.prepare('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(sha(sid), 1, now, now + 86400_000)
  const headers = { Cookie: `mvlos_sid=${sid}`, 'X-MvL-Account': '1', Origin: server.origin, 'Content-Type': 'application/json' }
  const api = async (method: string, path: string, body?: unknown): Promise<J> => {
    const res = await fetch(server.origin + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
    const text = await res.text()
    try { return JSON.parse(text) } catch { return { text, status: res.status } }
  }
  const newThread = async (extra: J = {}) => (await api('POST', '/api/agents/threads', { model: MODEL, permission: 'default', ...extra })) as J
  const say = async (thread: string, text: string): Promise<J[]> => {
    const res = await fetch(`${server.origin}/api/agents/threads/${thread}/messages`, { method: 'POST', headers, body: JSON.stringify({ text, client: { timeZone: 'Europe/Amsterdam' } }) })
    return (await res.text()).split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l))
  }
  const of = (thread: string) => requests.filter((r) => r.thread === thread)
  const answer = (events: J[]) => String([...events].reverse().find((e) => e.type === 'message' && e.message.role === 'assistant' && e.message.content)?.message.content ?? '')
  const loadedIn = (thread: string) => (db.prepare('SELECT loaded_tools FROM agent_threads WHERE id = ?').get(thread) as J).loaded_tools

  // A new thread: nothing loaded (NULL), the list in the system prompt, load_tools offered.
  const t = await newThread({ tools: ['notes', 'memory', 'threads'] })
  check('a new thread starts with nothing loaded (NULL)', loadedIn(t.id) === null)
  await say(t.id, 'hello')
  const first = of(t.id)[0]
  check('the first round sends load_tools and not the deferred schemas', !!first && first.tools.includes(LOAD_TOOLS) && !first.tools.includes('cancel_task') && !first.tools.includes('rename_thread') && first.tools.includes('search_threads'))
  check('the system prompt lists the deferred tools the thread may use, one line each', /Tools to load:/.test(first.system) && /- cancel_task: /.test(first.system) && /- rename_thread: /.test(first.system))
  check('deferred tools of groups that are off are not listed', !/- seafile_move: /.test(first.system) && !/- plan_video: /.test(first.system))

  // load_tools, then the tool is offered whole and callable.
  const events = await say(t.id, 'LOAD cancel_task')
  const rounds = of(t.id).slice(1)
  const loadResult = events.find((e) => e.type === 'message' && e.message.role === 'tool' && e.message.toolName === LOAD_TOOLS)?.message
  check('load_tools answers the full schema', !!loadResult && JSON.parse(loadResult.content).loaded?.[0]?.parameters?.properties?.task)
  check('the next round sends the loaded tool, after the others', rounds[1]?.tools.at(-1) === 'cancel_task' && rounds[1].tools.indexOf(LOAD_TOOLS) < rounds[1].tools.indexOf('cancel_task'))
  check('the system prompt did not change when the tool was loaded', rounds[0]?.system === rounds[1]?.system)
  check('the loaded tool runs (its own error, not "switched off" or "not loaded")', /RESULT/.test(answer(events)) && /No task/.test(answer(events)) && !/switched off|not loaded/.test(answer(events)))
  check('the loaded set is stored for the thread', loadedIn(t.id) === '["cancel_task"]')
  await say(t.id, 'hello again')
  check('a new turn still sends it', of(t.id).at(-1)?.tools.includes('cancel_task'))

  // Context panel: what is sent and what is listed.
  const ctx = await api('GET', `/api/agents/threads/${t.id}/context`)
  const labels = (ctx.parts ?? []).map((p: J) => p.label as string)
  const sent = of(t.id).at(-1)!.tools.length
  check('the Context panel counts the tool definitions sent', labels.includes(`Tool definitions (${sent})`))
  check('the Context panel lists the deferred tools apart', labels.some((l: string) => /^Deferred tools \(\d+\)$/.test(l)))
  check('the Context panel counts the rest of the system prompt', labels.includes('Instructions for the tools and answers'))

  // A call to a deferred tool that was not loaded: not run, loaded, schema in the error.
  const u = await newThread({ tools: ['notes', 'memory', 'threads'] })
  const ue = await say(u.id, 'CALL run_task_now')
  const ur = ue.find((e) => e.type === 'message' && e.message.role === 'tool' && e.message.toolName === 'run_task_now')?.message
  check('an unloaded call does not run and says to call it again', !!ur && /did not run/.test(JSON.parse(ur.content).error) && !!JSON.parse(ur.content).tool?.parameters)
  check('an unloaded call loads the tool for the next round', loadedIn(u.id) === '["run_task_now"]' && of(u.id).at(-1)?.tools.includes('run_task_now'))
  // A tool the thread may not use stays refused, deferred or not.
  const v = await newThread({ tools: ['notes'] })
  const ve = await say(v.id, 'CALL delete_thread')
  const vr = ve.find((e) => e.type === 'message' && e.message.role === 'tool')?.message
  check('a deferred tool of a group that is off is refused, not loaded', !!vr && /switched off/.test(vr.content) && loadedIn(v.id) === null)
  // Plan mode: changing tools are neither listed nor loadable.
  const p = await newThread({ tools: ['notes', 'memory', 'threads'], permission: 'plan' })
  const pe = await say(p.id, 'LOAD cancel_task')
  check('plan mode lists no task tools and load_tools refuses them', !/- cancel_task: /.test(of(p.id)[0]?.system ?? '') && /NOT OFFERED/.test(answer(pe)) && loadedIn(p.id) === null)

  // A branch inherits the set; a restart keeps it.
  const msgs = (await api('GET', `/api/agents/threads/${t.id}`)).messages as J[]
  const branch = await api('POST', `/api/agents/threads/${t.id}/branch`, { messageId: msgs.at(-1).id })
  const bid = branch.thread?.id ?? branch.id
  check('a branch inherits the loaded tools', !!bid && loadedIn(bid) === '["cancel_task"]')
  // An old thread from before the column (NULL) works and loads nothing.
  db.prepare('UPDATE agent_threads SET loaded_tools = NULL WHERE id = ?').run(u.id)
  await server.stop()
  await server.start()
  await say(t.id, 'after restart')
  check('after a restart the loaded tool is still sent', of(t.id).at(-1)?.tools.includes('cancel_task'))
  await say(u.id, 'old thread')
  check('a thread with no stored set (old threads) sends no deferred schemas', of(u.id).at(-1)?.tools.includes(LOAD_TOOLS) && !of(u.id).at(-1)?.tools.includes('run_task_now'))
} catch (e) {
  check(`no exception (${(e as Error).message})`, false)
  console.error(server.log.slice(-3000))
} finally {
  if (server.running) await server.stop()
  ollama.close()
}
await sleep(10)
finish()
