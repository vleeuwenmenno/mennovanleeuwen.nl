// Checks the model-change dividers of the Agents app (src/data/modelSwitch.ts): which message a
// change shows before after a switch, a Retry, a Rewind, with a queue, while a turn runs (and what
// a subagent started meanwhile gets), on shared pages, on the stream and in a branch, with replies
// that say nothing, and the pending line. The pure rules first, then the real server
// (server/index.ts) on a free port with a scratch DATA_DIR and a stand-in for Ollama (OLLAMA_URL).
//
//   node scripts/agents-model-switch.ts
//
// Exits 1 on any failure.

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { randomBytes } from 'node:crypto'
import { Server, check, finish, sleep } from './empires-harness.ts'
import { asPage } from './as-page.ts'
import { lastAnswered, modelSwitches, pendingModel, type SwitchRow } from '../src/data/modelSwitch.ts'

type J = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

// --- 1. Pure rules --------------------------------------------------------------------------------

{
  const u = (id: number): SwitchRow => ({ id, role: 'user', content: 'q' })
  const a = (id: number, model?: string): SwitchRow => ({ id, role: 'assistant', content: 'answer', ...(model ? { answeredBy: { model } } : {}) })
  const at = (rows: SwitchRow[], o?: Parameters<typeof modelSwitches>[1]) => [...modelSwitches(rows, o)].map(([id, s]) => `${id}:${s.from?.model ?? '?'}>${s.to.model}`).join(' ')
  check('no divider before the first answer', at([u(1), a(2, 'A')]) === '')
  check('a change between turns goes above your message', at([u(1), a(2, 'A'), u(3), a(4, 'B')]) === '3:A>B')
  check('a change between two replies of one turn goes above the second', at([u(1), a(2, 'A'), a(3, 'B')]) === '3:A>B')
  check('the same model again shows nothing', at([u(1), a(2, 'A'), u(3), a(4, 'A')]) === '')
  check('replies that say nothing are no change of their own', at([u(1), a(2), u(3), a(4), u(5), a(6, 'A')]) === '' && at([u(1), a(2, 'A'), u(3), a(4), u(5), a(6, 'A')]) === '')
  check('a change seen across a reply that says nothing names only the new model', at([u(1), a(2, 'A'), u(3), a(4), u(5), a(6, 'B')]) === '5:?>B')
  check('a picture job (a reply with only its call) is no unknown reply', at([u(1), a(2, 'A'), u(3), { id: 4, role: 'assistant', content: '' }, u(5), a(6, 'B')]) === '5:A>B')
  check('a turn running on another model shows above your message before anything is saved', at([u(1), a(2, 'A'), u(3)], { running: { model: 'B' } }) === '3:A>B')
  check('…as pending, until a reply of the new model is in', modelSwitches([u(1), a(2, 'A'), u(3)], { running: { model: 'B' } }).get(3)?.pending === true && !modelSwitches([u(1), a(2, 'A'), u(3), a(4, 'B')], { running: { model: 'B' } }).get(3)?.pending)
  check('…but done once its text is coming in', !modelSwitches([u(1), a(2, 'A'), u(3)], { running: { model: 'B' }, writing: true }).get(3)?.pending)
  check('…and adds nothing once it has saved a reply', at([u(1), a(2, 'A'), u(3), a(4, 'B')], { running: { model: 'B' } }) === '3:A>B')
  check('a window of a long thread compares with what was before it', at([u(10), a(11, 'B')], { before: { model: 'A' } }) === '10:A>B')
  check('a report or a compaction between turns does not move it', at([u(1), a(2, 'A'), { id: 3, role: 'compact' }, { id: 4, role: 'report' }, u(5), a(6, 'B')]) === '5:A>B')
  check('last answered skips replies that say nothing', lastAnswered([a(1, 'A'), a(2)])?.model === 'A' && lastAnswered([a(2)], { model: 'Z' })?.model === 'Z')
  const p = (set: string, busy: boolean, answering: string | null, last: string | null) => pendingModel({ set, busy, answering, last: last ? { model: last } : null })
  check('pending: while answering and set to another model', p('B', true, 'A', null)?.next === 'B')
  check('pending: picking the answering model again removes it', p('A', true, 'A', 'B') === null)
  check('pending: nothing running and nothing waiting leaves no trace', p('B', false, null, 'A') === null)
  check('pending: a queue at rest goes to the set model', p('B', true, null, 'A')?.current === 'A')
  check('pending: never before anything answered', p('B', true, null, null) === null)
}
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
const switches = (messages: J[], o?: Parameters<typeof modelSwitches>[1]) => [...modelSwitches(messages as SwitchRow[], o)].map(([id, s]) => ({ id, from: s.from?.model, to: s.to.model }))

/** Waits for something to become true (an async look at the server). */
async function until(what: string, test: () => unknown, ms = 10_000) {
  const end = Date.now() + ms
  while (!(await test())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await sleep(50)
  }
}

try {
  await agents({ titleRefresh: false, autoCompact: true, compactAt: 85, replySuggestions: false })
  const me = await newThread()
  await say(me, 'first question about apples')
  await say(me, 'second question about pears')

  // Model switches, from what answered. The effort is kept with each reply.
  let t = await thread(me)
  check('replies say what wrote them, with the effort', t.messages.filter((m) => m.role === 'assistant').every((m) => m.answeredBy?.model === A && m.answeredBy.effort === 'on'))
  check('no divider while one model answered', switches(t.messages).length === 0)
  await api('PATCH', `/api/agents/threads/${me}`, { model: B })
  await api('PATCH', `/api/agents/threads/${me}`, { model: A })
  await api('PATCH', `/api/agents/threads/${me}`, { model: B })
  check('switching without sending leaves no trace', switches((await thread(me)).messages).length === 0)
  const streamed = await say(me, 'third question for the other model')
  check('the reply as it streams says what wrote it too', streamed.find((e) => e.type === 'message' && e.message.role === 'assistant')?.message.answeredBy?.model === B)
  t = await thread(me)
  const third = t.messages.findLast((m) => m.role === 'user')!
  check('a switch shows above the message it first answered', JSON.stringify(switches(t.messages)) === JSON.stringify([{ id: third.id, from: A, to: B }]))
  const stats = await api('GET', `/api/agents/threads/${me}/stats`)
  check('stats keep the effort of each call', stats.turns.at(-1).calls[0].stats.effort === 'on' && stats.turns.at(-1).calls[0].stats.model === B)

  // Retry and Rewind.
  await api('PATCH', `/api/agents/threads/${me}`, { model: A })
  await events(await call('POST', `/api/agents/threads/${me}/retry`, {}))
  t = await thread(me)
  check('retried on the old model, the divider goes', switches(t.messages).length === 0 && t.messages.findLast((m) => m.role === 'assistant')!.answeredBy.model === A)
  await api('PATCH', `/api/agents/threads/${me}`, { model: B })
  await events(await call('POST', `/api/agents/threads/${me}/retry`, {}))
  check('retried on the other, it is back', switches((await thread(me)).messages).length === 1)
  await api('POST', `/api/agents/threads/${me}/rewind`, { messageId: (await thread(me)).messages.findLast((m) => m.role === 'user')!.id })
  check('rewound past it, it is gone', switches((await thread(me)).messages).length === 0)

  // While a turn runs: the answer keeps its model, what is queued gets the new one, and so does a
  // subagent started after the pick.
  await api('PATCH', `/api/agents/threads/${me}`, { model: A, permission: 'bypass' })
  await say(me, 'TOOL load_tools {"tools":["spawn_agent"]}')
  const running = say(me, 'HOLD while I change my mind')
  await until('the held turn', () => release)
  check('a turn says which model it answers on', (await thread(me)).thread.answeringModel === A)
  await api('PATCH', `/api/agents/threads/${me}`, { model: B })
  const mid = (await thread(me)).thread
  check('the model can be changed while it answers', mid.model === B && mid.answeringModel === A)
  await api('POST', `/api/agents/threads/${me}/queue`, { text: 'queued question' })
  check('pending: the next one goes to the new model', pendingModel({ set: mid.model, busy: true, answering: mid.answeringModel, last: null })?.next === B)
  const before = chats.length
  release!({ calls: [{ name: 'spawn_agent', arguments: { instruction: 'SUBAGENT job: say hello' } }] })
  const streamedQueue = await running
  // Off the queue before it is saved: named as on its way, so its bubble stays put.
  const onItsWay = streamedQueue.findIndex((e) => e.type === 'queue' && e.sending?.text === 'queued question')
  const saved = streamedQueue.findIndex((e) => e.type === 'message' && e.message.content === 'queued question')
  check('a queued message is named while it is on its way, before it is saved', onItsWay >= 0 && saved > onItsWay && streamedQueue[onItsWay].queue.length === 0)
  check('…and no longer once it is saved', streamedQueue.slice(saved).every((e) => (e.type !== 'queue' || !e.sending) && (e.type !== 'thread' || !e.thread.sending)))
  // The subagent's result starts a turn of its own a moment later: that one too.
  await sleep(2500)
  await until('the chain', async () => { const x = (await thread(me)).thread; return !x.running && !x.queue.length && x.subagents.every((s: J) => s.status !== 'running') })
  const later = chats.slice(before)
  // Without the app's own trailing notes.
  const lastOf = (c: J) => (c.messages as J[]).filter((m) => !String(m.content).startsWith('(A note')).at(-1)!
  const parents = later.filter((c) => !said(c).includes('<from_parent_agent>'))
  check("the running turn's next round stays on its model", parents.find((c) => lastOf(c).role === 'tool')?.model === A)
  check('a subagent started after the pick uses the new model', later.find((c) => said(c).includes('<from_parent_agent>'))?.model === B)
  check('the queued message is answered by the new model', parents.find((c) => String(lastOf(c).content).startsWith('queued question'))?.model === B)
  t = await thread(me)
  const queued = t.messages.find((m) => m.role === 'user' && m.content === 'queued question')!
  check('the divider sits above the queued message', switches(t.messages)[0]?.id === queued.id && switches(t.messages)[0]?.to === B)
  check('at rest, no turn model is left', t.thread.answeringModel === null)

  // A branch keeps what wrote its replies.
  const branch = await api('POST', `/api/agents/threads/${me}/branch`, { messageId: t.messages.at(-1)!.id })
  check('a branch keeps the dividers', JSON.stringify(switches(branch.messages).map((x) => [x.from, x.to])) === JSON.stringify(switches(t.messages).map((x) => [x.from, x.to])))

  // Shared pages say it too.
  const share = await api('POST', `/api/agents/threads/${me}/share`, { kind: 'thread' })
  const page = await (await fetch(`${server.origin}/s/${share.token}`)).text()
  check('a shared thread marks the switch, from the old model to the new', new RegExp(`role="separator" aria-label="Switched model from [^"]*a[^"]* to [^"]*b[^"]*"`, 'i').test(page) && page.includes(`Models: ${A}, ${B}`) && /class="model from"><svg[\s\S]*?class="model to"><svg/.test(page))

} catch (e) {
  check(`the run finished (${(e as Error).message})`, false)
  console.log(server.log.slice(-4000))
} finally {
  await server.stop()
  ollama.close()
}
finish()
