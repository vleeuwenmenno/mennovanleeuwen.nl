// Steering (server/agentSteer.ts): a message for the turn under way, read at its next step. Against a
// real server and stand-ins for Ollama, Anthropic's API and OpenAI's Responses API that refuse a
// conversation in an order the real ones refuse: what each model is sent (tool results right after
// their calls, thinking blocks whole, only ever added to), and what becomes of the message when the
// turn ends first (an answer, Stop, a failure, a restart, a crash, a compaction, an edit, a ban).
// The window's side is in agents-queue.ts.
//
//   pnpm check:agents-steer
//
// Exits 1 on any failure. No real API is called.

import { createHash, randomBytes } from 'node:crypto'
import { createServer, type ServerResponse } from 'node:http'
import { Server, sleep } from './empires-harness.ts'
import { asPage } from './as-page.ts'

let failed = 0
const check = (what: string, ok: boolean, extra?: unknown) => {
  console.log(ok ? '  PASS' : '  FAIL', what, ok || extra === undefined ? '' : JSON.stringify(extra).slice(0, 700))
  if (!ok) failed++
}
const waitFor = async (what: string, test: () => boolean | Promise<boolean>, ms = 8000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(40)) if (await test()) return
  throw new Error(`waited too long: ${what}`)
}

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const send = (res: ServerResponse, status: number, body: unknown) => void res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))
const sign = (thinking: string) => createHash('sha256').update(thinking).digest('hex').slice(0, 24)

// --- the model -----------------------------------------------------------------------------------------
// One mind behind the three. It goes by your last message that starts with a word it knows: "Work n"
// searches n times first (the searches hang until `release`), "Twice" searches twice in one reply,
// "Slow" writes until `release`, "Fail" fails once released. Then it says what it heard since.

type Said = { role: 'user' | 'assistant' | 'tool'; text: string }
type Step = { child?: boolean; spawn?: boolean; search?: string[]; todos?: boolean; fetch?: string; write?: string; slow?: boolean; fail?: boolean }
let gate: (() => void)[] = []
let open = false
/** What hangs goes on, now and until `hold`. */
const release = () => ((open = true), gate.splice(0).forEach((f) => f()))
const hold = () => (open = false)
const once = () => gate.splice(0).forEach((f) => f())
const wait = () => (open ? Promise.resolve() : new Promise<void>((r) => gate.push(r)))
const hanging = () => gate.length

/** A subagent ("Child …") writes until `childDone`. */
let children: (() => void)[] = []
const childDone = () => children.splice(0).forEach((f) => f())

const KNOWN = /^(Child|Spawn|Work \d|Twice|Slow|Fail|Visit|Todo)/
function mind(said: Said[]): Step {
  const from = said.findLastIndex((m) => m.role === 'user' && KNOWN.test(m.text))
  const [word, n] = (said[from]?.text ?? '').split(/\s+/)
  const done = said.slice(from + 1).filter((m) => m.role === 'tool').length
  const heard = said.slice(from + 1).filter((m) => m.role === 'user').map((m) => m.text)
  const url = heard.join(' ').match(/https:\/\/\S+/)?.[0]
  if (word === 'Work' && done < Number(n)) return { search: [`lanterns ${done + 1}`] }
  if (word === 'Child') return { write: 'CHILD ANSWER', child: true }
  if (word === 'Spawn' && !done) return { spawn: true }
  if (word === 'Spawn' && done < 3) return { search: ['after spawning'] }
  if (word === 'Todo' && !done) return { todos: true }
  if (word === 'Todo' && !heard.length) return { write: 'Half done', slow: true }
  if (word === 'Twice' && !done) return { search: ['one', 'two'] }
  if (word === 'Visit' && !done) return { search: ['where'] }
  if (word === 'Visit' && done === 1 && url) return { fetch: url }
  const write = `Heard: ${heard.map((t) => t.split('\n')[0]).join(' | ') || 'nothing more'}`
  if (word === 'Fail') return done ? { fail: true } : { search: ['first'] }
  return { write, slow: word === 'Slow' && !heard.length }
}
const isNote = (t: string) => t.startsWith('(A note from the app') && !t.includes('<from_parent_agent>')
const unwrapped = (t: string) => t.replace(/^[\s\S]*<from_parent_agent>\n/, '')

// --- Ollama ---------------------------------------------------------------------------------------------

type OllamaMessage = { role: string; content: string; thinking?: string; images?: string[]; tool_calls?: unknown[] }
type Asked = { model: string; raw: unknown[]; note: string; refused?: string }
const asked: Asked[] = []
let contextLength = 1_000_000
const ollama = createServer((req, res) => {
  let raw = ''
  req.on('data', (d) => (raw += d))
  req.on('end', async () => {
    if (req.url === '/api/me') return send(res, 200, {})
    if (req.url === '/api/tags') return send(res, 200, { models: [{ name: 'local' }, { name: 'small' }] })
    if (req.url === '/api/show') return send(res, 200, { capabilities: ['tools', 'thinking', 'vision'], model_info: { 'x.context_length': raw.includes('small') ? 40_000 : contextLength } })
    if (req.url === '/api/web_search') return await wait(), send(res, 200, { results: [{ title: 'Lanterns', url: 'https://lanterns.example/', content: 'Paper lanterns.' }] })
    if (req.url === '/api/web_fetch') return send(res, 200, { title: 'A page', content: 'The page itself.', links: [] })
    if (req.url !== '/api/chat') return send(res, 404, {})
    const body = JSON.parse(raw) as { model: string; stream?: boolean; messages: OllamaMessage[] }
    if (!body.stream) return send(res, 200, { message: { role: 'assistant', content: '{"title":"A title"}' }, done: true })
    const line = (message: object, done = false) => res.write(`${JSON.stringify({ message: { role: 'assistant', content: '', ...message }, done, ...(done ? { prompt_eval_count: 10, eval_count: 10 } : {}) })}\n`)
    res.writeHead(200)
    if (/^You compact/.test(body.messages[0].content)) return line({ content: 'SUMMARY of it' }), line({}, true), void res.end()
    const messages = body.messages.slice(1)
    // Every result follows its call, before anything else is said.
    let owed = 0
    let refused = ''
    for (const m of messages) {
      if (m.role === 'tool') owed ? owed-- : (refused = 'a result without its call')
      else if (owed) refused = `${owed} calls without a result before a ${m.role} message`
      if (m.role === 'assistant') owed = m.tool_calls?.length ?? 0
    }
    const last = messages.at(-1)!
    const note = last.role === 'user' && isNote(last.content) ? last.content : ''
    asked.push({ model: body.model, raw: note ? messages.slice(0, -1) : messages, note, ...(refused ? { refused } : {}) })
    const step = mind(messages.filter((m) => !(m.role === 'user' && isNote(m.content))).map((m) => ({ role: m.role as Said['role'], text: unwrapped(m.content) })))
    line({ thinking: `Thought ${asked.length}. ` })
    if (step.fail) return res.write(`${JSON.stringify({ error: 'It broke' })}\n`), void res.end()
    if (step.search) line({ tool_calls: step.search.map((query) => ({ function: { name: 'web_search', arguments: { query } } })) })
    else if (step.spawn) line({ tool_calls: [{ function: { name: 'spawn_agent', arguments: { name: 'helper', instruction: 'Child of the agent' } } }] })
    else if (step.todos) line({ tool_calls: [{ function: { name: 'update_todos', arguments: { todos: [{ text: 'Hang the lamps', status: 'active' }] } } }] })
    else if (step.fetch) line({ tool_calls: [{ function: { name: 'web_fetch', arguments: { url: step.fetch } } }] })
    else {
      if (step.child) await new Promise<void>((r) => children.push(r))
      if (step.slow) line({ content: 'Writing… ' }), await wait()
      line({ content: step.write })
    }
    line({}, true)
    res.end()
  })
})

// --- Anthropic -------------------------------------------------------------------------------------------

type Block = { type: string; text?: string; id?: string; tool_use_id?: string; thinking?: string; signature?: string; content?: string; cache_control?: unknown }
const bare = (b: Block) => ({ ...b, cache_control: undefined })
const anthropic = createServer((req, res) => {
  let raw = ''
  req.on('data', (d) => (raw += d))
  req.on('end', async () => {
    if (req.url?.startsWith('/v1/models')) return send(res, 200, { data: [{ id: 'claude-check-9', display_name: 'Claude Check', max_input_tokens: 1_000_000, max_tokens: 64_000, capabilities: { image_input: { supported: true }, thinking: { types: { adaptive: { supported: true } } }, effort: { high: { supported: true } } } }], has_more: false })
    const body = JSON.parse(raw) as { system?: { text: string }[]; messages: { role: string; content: Block[] }[] }
    let refused = ''
    body.messages.forEach((m, i) => {
      const uses = (body.messages[i - 1]?.content ?? []).filter((b) => b.type === 'tool_use').map((b) => b.id)
      const results = m.content.filter((b) => b.type === 'tool_result').map((b) => b.tool_use_id)
      if (m.role === (body.messages[i - 1]?.role ?? 'assistant')) refused = `two ${m.role} messages in a row`
      if (m.role === 'user' && uses.join() !== results.join()) refused = 'tool_use ids without tool_result blocks immediately after'
      if (m.content.slice(0, results.length).some((b) => b.type !== 'tool_result')) refused = 'tool_result blocks must come first'
      for (const b of m.content) if (b.type === 'thinking' && b.signature !== sign(b.thinking ?? '')) refused = 'Invalid signature in thinking block'
    })
    if (/title|suggest/i.test(body.system?.[0]?.text.slice(0, 200) ?? '')) refused = 'title'
    if (refused) {
      if (refused !== 'title') asked.push({ model: 'claude', raw: body.messages, note: '', refused })
      return send(res, 400, { type: 'error', error: { type: 'invalid_request_error', message: refused } })
    }
    const end = body.messages.at(-1)!.content.at(-1)!
    const note = end.type === 'text' && isNote(end.text ?? '') ? end.text! : ''
    const blocks = body.messages.flatMap((m) => m.content.map((b) => ({ role: m.role, ...bare(b) })))
    asked.push({ model: 'claude', raw: note ? blocks.slice(0, -1) : blocks, note })
    const step = mind(blocks.flatMap((b): Said[] => (b.type === 'tool_result' ? [{ role: 'tool', text: b.content ?? '' }] : b.type === 'text' && !isNote(b.text ?? '') ? [{ role: b.role as 'user', text: b.text ?? '' }] : [])))
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const event = (e: Record<string, unknown>) => res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`)
    let index = 0
    const block = (content_block: object, ...deltas: object[]) => {
      event({ type: 'content_block_start', index, content_block })
      for (const delta of deltas) event({ type: 'content_block_delta', index, delta })
      event({ type: 'content_block_stop', index: index++ })
    }
    event({ type: 'message_start', message: { id: 'm', role: 'assistant', content: [], usage: { input_tokens: 10, output_tokens: 1 } } })
    const thinking = `Thought ${asked.length}. `
    block({ type: 'thinking', thinking: '', signature: '' }, { type: 'thinking_delta', thinking }, { type: 'signature_delta', signature: sign(thinking) })
    for (const query of step.search ?? []) block({ type: 'tool_use', id: `toolu_${index}`, name: 'web_search', input: {} }, { type: 'input_json_delta', partial_json: JSON.stringify({ query }) })
    if (step.write) {
      if (step.child) await new Promise<void>((r) => children.push(r))
      if (step.slow) block({ type: 'text', text: '' }, { type: 'text_delta', text: 'Writing… ' }), await wait()
      block({ type: 'text', text: '' }, { type: 'text_delta', text: step.write })
    }
    event({ type: 'message_delta', delta: { stop_reason: step.search ? 'tool_use' : 'end_turn' }, usage: { output_tokens: 10 } })
    event({ type: 'message_stop' })
    res.end()
  })
})

// --- OpenAI ---------------------------------------------------------------------------------------------

type Item = { type: string; role?: string; call_id?: string; output?: string; content?: { type: string; text?: string }[] }
const openai = createServer((req, res) => {
  let raw = ''
  req.on('data', (d) => (raw += d))
  req.on('end', async () => {
    if (req.url?.startsWith('/v1/models')) return send(res, 200, { data: [{ id: 'gpt-5.2', object: 'model' }] })
    if (req.url !== '/v1/responses') return send(res, 404, {})
    const body = JSON.parse(raw) as { instructions?: string; input: Item[] }
    const text = (i: Item) => (i.content ?? []).map((c) => c.text ?? '').join('\n')
    const input = body.input.filter((i) => i.role !== 'developer')
    const title = /title|suggest/i.test(`${body.instructions ?? ''}${body.input.filter((i) => i.role === 'developer').map(text).join()}`.slice(0, 200))
    let refused = ''
    let owed: string[] = []
    for (const i of input) {
      if (i.type === 'function_call') owed.push(i.call_id!)
      else if (i.type === 'function_call_output') owed.includes(i.call_id!) ? (owed = owed.filter((c) => c !== i.call_id)) : (refused = 'No tool call found for function call output')
      else if (owed.length) refused = `No tool output found for function call ${owed[0]} before a message`
    }
    if (owed.length) refused = `No tool output found for function call ${owed[0]}`
    const last = input.at(-1)!
    const note = last.role === 'user' && isNote(text(last)) ? text(last) : ''
    if (!title) asked.push({ model: 'openai', raw: note ? input.slice(0, -1) : input, note, ...(refused ? { refused } : {}) })
    if (refused) return send(res, 400, { error: { message: refused } })
    const step: Step = title ? { write: '{"title":"A title"}' } : mind(input.flatMap((i): Said[] => (i.type === 'function_call_output' ? [{ role: 'tool', text: i.output ?? '' }] : i.type === 'message' && !isNote(text(i)) ? [{ role: i.role as 'user', text: text(i) }] : [])))
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const event = (e: Record<string, unknown>) => res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`)
    for (const [k, query] of (step.search ?? []).entries()) event({ type: 'response.output_item.done', output_index: k, item: { type: 'function_call', call_id: `c${k}`, name: 'web_search', arguments: JSON.stringify({ query }) } })
    if (step.write) {
      if (step.child) await new Promise<void>((r) => children.push(r))
      if (step.slow) event({ type: 'response.output_text.delta', delta: 'Writing… ' }), await wait()
      event({ type: 'response.output_text.delta', delta: step.write })
    }
    event({ type: 'response.completed', response: { usage: { input_tokens: 10, output_tokens: 10, total_tokens: 20 } } })
    res.end()
  })
})

// --- the server -------------------------------------------------------------------------------------------

const listen = async (s: ReturnType<typeof createServer>) => (await new Promise<void>((r) => s.listen(0, '127.0.0.1', r)), `http://127.0.0.1:${(s.address() as { port: number }).port}`)
const [ollamaUrl, anthropicUrl, openaiUrl] = await Promise.all([listen(ollama), listen(anthropic), listen(openai)])
const server = new Server({ OLLAMA_URL: ollamaUrl, OLLAMA_API_KEY: 'k', ANTHROPIC_URL: anthropicUrl, ANTHROPIC_API_KEY: '', OPENAI_URL: openaiUrl, OPENAI_API_KEY: '', GITHUB_CLIENT_ID: 'x', GITHUB_CLIENT_SECRET: 'x', ADMIN_GITHUB_IDS: '1' })
process.env.DATA_DIR = server.data
const { database, encrypt, sha256 } = await import('../server/db.ts')
const db = database()
db.exec('PRAGMA busy_timeout = 5000')
const now = Date.now()
const sid = randomBytes(24).toString('hex')
db.prepare('INSERT INTO users (id, github_id, login, github_token, created_at, updated_at) VALUES (1, 1, ?, ?, ?, ?)').run('steer-check', encrypt('none'), now, now)
db.prepare('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, 1, ?, ?)').run(sha256(sid), now, now + 86400_000)
await server.start()

type Queued = { id: string; text: string; steer?: boolean; editing: boolean }
type Saved = { id: number; role: string; content: string; meta?: { kind: string }; attachments?: { name: string }[]; compact?: { request?: string } }
type Got = { thread: { id: string; running: boolean; queue: Queued[]; interrupted: { reason: string } | null }; messages: Saved[]; pending: unknown[]; item?: string }
const call = async (method: string, path: string, body?: unknown) =>
  fetch(`${server.origin}/api${path}`, { method, headers: { Cookie: `mvlos_sid=${sid}`, ...(await asPage(sid)), 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
const api = async <T = Got>(method: string, path: string, body?: unknown): Promise<T> => {
  const res = await call(method, path, body)
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`)
  return (await res.json()) as T
}
await api('PUT', '/state/agents', { value: { replySuggestions: false, titleRefresh: false } })
await api('PUT', '/integrations/claude', { key: 'sk-ant-check' })
await api('PUT', '/agents/openai/key', { key: 'sk-check' })

const newThread = async (model: string, tools = ['web']) => (await api<{ id: string }>('POST', '/agents/threads', { mode: 'quick', tools, model })).id
const at = (id: string, rest = '') => `/agents/threads/${id}${rest}`
const get = (id: string) => api('GET', at(id))
/** Asks and reads the stream to its end; the events so far are in `events`. */
function ask(id: string, text: string, path = '/messages', body: Record<string, unknown> = { text }) {
  const events: { type: string; message?: Saved; error?: string; queue?: Queued[] }[] = []
  const done = (async () => {
    const res = await call('POST', at(id, path), body)
    if (!res.ok) throw new Error(`${res.status} ${await res.text()}`)
    let rest = ''
    const decoder = new TextDecoder()
    try {
      for await (const piece of res.body as unknown as AsyncIterable<Uint8Array>) {
        rest += decoder.decode(piece, { stream: true })
        const lines = rest.split('\n')
        rest = lines.pop()!
        for (const l of lines) if (l.trim()) events.push(JSON.parse(l))
      }
    } catch {
      /* the server went away */
    }
  })()
  return { events, done }
}
const queue = (id: string, text: string, how: string, attachments: unknown[] = []) => api('POST', at(id, '/queue'), { text, attachments, how })
const roles = (ms: Saved[]) => ms.map((m) => (m.meta?.kind === 'steer' ? 'steer' : m.role)).join(' ')
const yours = (ms: Saved[]) => ms.filter((m) => m.role === 'user').map((m) => m.content).join(' | ')
const waiting = (g: Got) => g.thread.queue.map((q) => `${q.steer ? 'steer:' : ''}${q.text}`).join(' | ')
const eventsOf = (events: { type: string; message?: Saved }[]) => events.flatMap((e) => (e.type === 'message' && e.message ? [e.message] : []))
const rest = async (id: string) => void (await waitFor('the thread is at rest', async () => !(await get(id)).thread.running, 10_000))
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const upTo = (longer: unknown[], shorter: unknown[]) => same(longer.slice(0, shorter.length), shorter)
const only = process.env.STEER_ONLY
async function part(name: string, run: () => Promise<void>) {
  if (only && !name.includes(only)) return
  console.log(`\n${name}`)
  hold()
  asked.length = 0
  await run().catch((e) => check(`${name}: it ran through`, false, String((e as Error).stack ?? e).slice(0, 500)))
  release()
  childDone()
}

try {
  for (const model of ['local', 'anthropic/claude-check-9', 'openai/gpt-5.2'])
    await part(`the order, on ${model}`, async () => {
      const id = await newThread(model)
      const t = ask(id, 'Work 3 lamps')
      await waitFor('the first search', () => hanging() === 1)
      await queue(id, 'wait for later', 'queue')
      const r = await queue(id, 'also blue ones', 'steer', [{ name: 'blue.txt', source: 'This device', kind: 'text', mime: 'text/plain', size: 9, text: 'BLUE FILE' }, { name: 'dot.png', source: 'This device', kind: 'image', mime: 'image/png', size: 70, data: PNG }])
      check('it waits ahead of the queued one, marked', waiting(r) === 'steer:also blue ones | wait for later', waiting(r))
      once()
      await waitFor('the second search', () => hanging() === 1)
      const mid = await get(id)
      check('read right after the first step, with the turn going on', roles(mid.messages) === 'user assistant tool steer assistant' && waiting(mid) === 'wait for later' && mid.thread.running, [roles(mid.messages), waiting(mid)])
      release()
      await t.done
      const got = await get(id)
      check('the thread has it once, where it was read, and the queued one after the answer', roles(got.messages) === 'user assistant tool steer assistant tool assistant tool assistant user assistant', roles(got.messages))
      check('its files are with it', got.messages[3].attachments?.map((a) => a.name).join() === 'blue.txt,dot.png', got.messages[3].attachments)
      check('every message came once on the stream', new Set(eventsOf(t.events).map((m) => m.id)).size === got.messages.length && eventsOf(t.events).length === got.messages.length, eventsOf(t.events).length)
      check('nothing in an order the model refuses', asked.length === 5 && !asked.some((a) => a.refused), asked.map((a) => a.refused ?? 'ok'))
      check('the model read it at the next step, its file and picture too', /also blue ones/.test(JSON.stringify(asked[1]?.raw)) && /BLUE FILE/.test(JSON.stringify(asked[1]?.raw)) && JSON.stringify(asked[1]?.raw).includes(PNG))
      check('each request only adds to the one before (within the turn)', upTo(asked[1].raw, asked[0].raw) && upTo(asked[2].raw, asked[1].raw) && upTo(asked[3].raw, asked[2].raw))
      check('told once that it came in halfway', asked.map((a) => a.note.includes('while you were working')).join() === 'false,true,false,false,false', asked.map((a) => a.note.slice(0, 90)))
      if (model !== 'openai/gpt-5.2') check('its thinking from before is still there after it', JSON.stringify(asked[3].raw).includes('Thought 1. ') && JSON.stringify(asked[3].raw).includes('Thought 3. '))
      check('the answer knows of it', got.messages.at(-3)?.content.startsWith('Heard: also blue ones') === true, got.messages.at(-3)?.content)
    })

  for (const model of ['local', 'anthropic/claude-check-9', 'openai/gpt-5.2'])
    await part(`two calls in one reply, two messages, on ${model}`, async () => {
      const id = await newThread(model)
      const t = ask(id, 'Twice')
      await waitFor('both searches', () => hanging() === 2)
      await queue(id, 'first thing', 'steer')
      await queue(id, 'second thing', 'steer')
      release()
      await t.done
      const got = await get(id)
      check('after both results, in the order they were written', roles(got.messages) === 'user assistant tool tool steer steer assistant' && yours(got.messages) === 'Twice | first thing | second thing', [roles(got.messages), yours(got.messages)])
      check('in an order the model takes', asked.length === 2 && !asked.some((a) => a.refused), asked.map((a) => a.refused ?? 'ok'))
    })

  for (const model of ['local', 'anthropic/claude-check-9', 'openai/gpt-5.2'])
    await part(`while it writes its last answer, on ${model}`, async () => {
      const id = await newThread(model)
      const t = ask(id, 'Slow')
      await waitFor('writing', () => hanging() === 1)
      await queue(id, 'queued one', 'queue')
      await queue(id, 'steered one', 'steer')
      await queue(id, 'steered two', 'steer')
      release()
      await t.done
      const got = await get(id)
      check('it is the next turn at once, ahead of the queue', yours(got.messages) === 'Slow | steered one | steered two | queued one' && got.thread.queue.length === 0, [yours(got.messages), waiting(got)])
      check('and nothing is in an order the model refuses', !asked.some((a) => a.refused), asked.map((a) => a.refused ?? 'ok'))
    })

  await part('with a plan still open', async () => {
    const id = await newThread('local')
    const t = ask(id, 'Todo')
    await waitFor('writing', () => hanging() === 1)
    await queue(id, 'one more', 'steer')
    release()
    await t.done
    const got = await get(id)
    check('it is answered before the plan is tidied', yours(got.messages) === 'Todo | one more' && /one more/.test(JSON.stringify(asked[2]?.raw)) && !asked[2].note.includes('You have answered'), [yours(got.messages), asked.map((a) => a.note.slice(0, 120))])
  })

  type Sub = { id: string; status: string; dismissed: number | null }
  const subs = (id: string) => db.prepare('SELECT id, status, dismissed FROM agent_subagents WHERE parent_thread = ?').all(id) as Sub[]
  for (const model of ['local', 'anthropic/claude-check-9', 'openai/gpt-5.2'])
    await part(`your own subagent finishes in the same round, on ${model}`, async () => {
      const id = await newThread(model)
      const t = ask(id, 'Work 2')
      await waitFor('the search', () => hanging() === 1)
      await api('POST', at(id, '/subagents'), { task: 'Child of yours' })
      await waitFor('the subagent works', () => children.length === 1)
      await queue(id, 'also this', 'steer')
      childDone()
      await waitFor('it is done', () => subs(id)[0]?.status === 'idle')
      release()
      await t.done
      const got = await get(id)
      check('its result comes after the tool result, then what you said, each once', roles(got.messages) === 'user assistant tool subagent steer assistant tool assistant', roles(got.messages))
      check('in an order the model takes, with both in it', !asked.some((a) => a.refused) && asked.some((a) => ((j) => j.includes('CHILD ANSWER') && j.includes('also this'))(JSON.stringify(a.raw))), asked.map((a) => a.refused ?? 'ok'))
      check('the finished one leaves the card, as after any message of yours', !!subs(id)[0].dismissed, subs(id))
    })
  await part("the agent's subagent works on", async () => {
    const id = await newThread('local', ['web', 'subagents'])
    const t = ask(id, 'Spawn')
    await waitFor('both work', () => hanging() === 1 && children.length === 1)
    await queue(id, 'keep going', 'steer')
    once()
    await waitFor('it was read', async () => (await get(id)).messages.some((m) => m.meta?.kind === 'steer') && hanging() === 1)
    check('steering leaves it at work', subs(id)[0]?.status === 'running' && !subs(id)[0].dismissed, subs(id))
    childDone()
    await waitFor('it is done', () => subs(id)[0].status === 'idle')
    release()
    await t.done
    await rest(id)
    const got = await get(id)
    check('its result is read once, after what you said', roles(got.messages) === 'user assistant tool assistant tool steer assistant tool subagent assistant', roles(got.messages))
    await ask(id, '', '/retry', {}).done
    await rest(id)
    const again = await get(id)
    check('Retry from there keeps it and its result', subs(id).length === 1 && again.messages.filter((m) => m.role === 'subagent').length === 1 && yours(again.messages) === 'Spawn | keep going' && !asked.some((a) => a.refused), [roles(again.messages), subs(id)])
  })

  /** A turn at its first search, with one queued and one to steer with. */
  const busy = async (text = 'Work 2', model = 'local') => {
    const id = await newThread(model)
    const t = ask(id, text)
    await waitFor('the search', () => hanging() === 1)
    await queue(id, 'later', 'queue')
    const { item } = await queue(id, 'steer me', 'steer')
    return { id, t, item: item! }
  }
  const backInFront = async (id: string, what: string, reason: string) => {
    const got = await get(id)
    check(`${what}: it waits at the front of the queue, as a queued one`, waiting(got) === 'steer me | later' && yours(got.messages) === got.messages[0].content && got.thread.interrupted?.reason === reason, [waiting(got), yours(got.messages), got.thread.interrupted])
    return got
  }

  await part('Stop', async () => {
    const { id, t } = await busy()
    await api('POST', at(id, '/stop'))
    await t.done
    const got = await backInFront(id, 'Stop', 'stopped')
    release()
    await api('POST', at(id, `/queue/${got.thread.queue[0].id}/send`))
    await rest(id)
    const after = await get(id)
    check('and is sent once from there', yours(after.messages) === 'Work 2 | steer me | later' && !after.thread.queue.length, yours(after.messages))
  })
  await part('a failure', async () => {
    const id = await newThread('local')
    const t = ask(id, 'Fail')
    await waitFor('the search', () => hanging() === 1)
    await queue(id, 'read this', 'steer')
    once()
    await t.done
    const got = await get(id)
    check('one that was read stays in the thread, where Retry begins', roles(got.messages) === 'user assistant tool steer' && got.thread.interrupted?.reason === 'failed', [roles(got.messages), got.thread.interrupted])
    const again = ask(id, '', '/retry', {})
    await again.done
    const after = await get(id)
    check('Retry asks it again, once, and keeps the work before it', roles(after.messages) === 'user assistant tool user' && yours(after.messages) === 'Fail | read this' && !asked.some((a) => a.refused), [roles(after.messages), asked.map((a) => a.refused ?? 'ok')])
  })
  await part('a restart', async () => {
    const { id, t } = await busy()
    await server.stop()
    await t.done
    await server.start()
    const got = await backInFront(id, 'A restart', 'restart')
    release()
    // Your next message is only that: what waited goes when it is asked to.
    await ask(id, 'Slow').done
    check('A restart: a new turn does not pick it up as it starts', !(await get(id)).messages.some((m) => m.meta?.kind === 'steer'))
    check('A restart: then it goes by itself, like any queued one', yours((await get(id)).messages) === 'Work 2 | Slow | steer me | later', got.thread.queue.length)
  })
  await part('a crash', async () => {
    const { id, t } = await busy()
    ;(server as unknown as { child: { kill: (s: string) => void } }).child.kill('SIGKILL')
    await t.done
    await server.start()
    await backInFront(id, 'A crash', 'crash')
  })
  await part('a second message sent now', async () => {
    const { id, t } = await busy()
    const r = await queue(id, 'now this', 'now')
    check('Stop and send now: on its way at once', (r.thread as unknown as { sending: { text: string } | null }).sending?.text === 'now this', r.thread)
    release()
    await t.done
    await rest(id)
    const got = await get(id)
    check('Stop and send now: it goes first, the waiting ones after it, each once', yours(got.messages) === 'Work 2 | now this | steer me | later' && !got.thread.queue.length, yours(got.messages))
  })
  await part('switching', async () => {
    const { id, t, item } = await busy()
    const second = (await get(id)).thread.queue[1].id
    await api('PATCH', at(id, `/queue/${item}`), { steer: false })
    check('to a queued one: ahead of what was queued', waiting(await get(id)) === 'steer me | later')
    await api('PATCH', at(id, `/queue/${second}`), { steer: true })
    check('a queued one to steer with goes to the front', waiting(await get(id)) === 'steer:later | steer me')
    once()
    await waitFor('the second search', () => hanging() === 1)
    check('and is read at the next step', roles((await get(id)).messages) === 'user assistant tool steer assistant' && waiting(await get(id)) === 'steer me', waiting(await get(id)))
    const c = await queue(id, '/compact', 'steer')
    check('/compact only queues', waiting(c) === 'steer me | /compact' && (await call('PATCH', at(id, `/queue/${c.thread.queue[1].id}`), { steer: true })).status === 409)
    await api('DELETE', at(id, `/queue/${c.thread.queue[1].id}`))
    const gone = await queue(id, 'never mind', 'steer')
    await api('DELETE', at(id, `/queue/${gone.item}`))
    release()
    await t.done
    check('one taken back is not read', yours((await get(id)).messages) === 'Work 2 | later | steer me', yours((await get(id)).messages))
  })
  await part('while it is being edited', async () => {
    const { id, t, item } = await busy('Work 3')
    await api('PATCH', at(id, `/queue/${item}`), { editing: true })
    once()
    await waitFor('the second search', () => hanging() === 1)
    check('it is not read halfway through the edit', roles((await get(id)).messages) === 'user assistant tool assistant')
    await api('PATCH', at(id, `/queue/${item}`), { text: 'steer me left' })
    release()
    await t.done
    await rest(id)
    const got = await get(id)
    check('saved, it is read at the step after that', yours(got.messages) === 'Work 3 | steer me left | later' && got.messages[5]?.meta?.kind === 'steer', roles(got.messages))
  })
  await part('an edit still going when the turn ends', async () => {
    const { id, t, item } = await busy('Work 1')
    await api('PATCH', at(id, `/queue/${item}`), { editing: true })
    release()
    await t.done
    check('the queue holds still for it', waiting(await get(id)) === 'steer me | later' && !(await get(id)).thread.running, waiting(await get(id)))
    await api('PATCH', at(id, `/queue/${item}`), { text: 'steer me left' })
    await rest(id)
    check('and goes on after', yours((await get(id)).messages) === 'Work 1 | steer me left | later', yours((await get(id)).messages))
  })
  await part('a compaction in the middle', async () => {
    const id = await newThread('small')
    const t = ask(id, 'Work 2 with care')
    await waitFor('the search', () => hanging() === 1)
    // The step before it filled the window: what came before is compacted, and the message comes after it whole.
    const long = `STEERLONG ${'word '.repeat(3000)}END`
    db.prepare("INSERT INTO agent_messages (thread_id, role, content, created_at) VALUES (?, 'assistant', ?, ?)").run(id, '', now)
    db.prepare("DELETE FROM agent_messages WHERE thread_id = ? AND role = 'assistant' AND content = '' AND tool_calls IS NULL").run(id)
    db.prepare("UPDATE agent_messages SET content = 'Work 2 with care ' || ? WHERE thread_id = ? AND role = 'user'").run('lamp '.repeat(20_000), id)
    await queue(id, long, 'steer')
    once()
    await waitFor('it went on', () => hanging() === 1 || asked.length > 1, 10_000)
    release()
    await t.done
    const got = await get(id)
    const mark = got.messages.findIndex((m) => m.role === 'compact')
    check('compacted first, then the message, whole, once', mark > 0 && got.messages[mark + 1]?.meta?.kind === 'steer' && got.messages.filter((m) => m.content.startsWith('STEERLONG')).length === 1 && got.messages[mark + 1].content.endsWith('END'), roles(got.messages))
    check('the summary keeps what was asked first', got.messages[mark]?.compact?.request?.startsWith('Work 2 with care') === true, got.messages[mark]?.compact?.request?.slice(0, 80))
    check('and the model takes it', !asked.some((a) => a.refused), asked.map((a) => a.refused ?? 'ok'))
  })
  await part('what a compaction keeps of a turn that was steered', async () => {
    const { turnRequest, turnStart } = await import('../server/agentSteer.ts')
    const u = (content: string, steer = false) => ({ role: 'user', content, ...(steer ? { meta: { kind: 'steer' } } : {}) })
    const a = { role: 'assistant', content: '' }
    const whole = (t: string) => t
    check('the message it began with and those since', turnRequest([u('old'), a, u('do A'), a, u('and B', true), a], undefined, whole) === 'do A\n\n(Then, while you were working on that:)\nand B')
    check('one kept by an earlier compaction in the turn too', turnRequest([a, u('and C', true)], 'do A', whole) === 'do A\n\n(Then, while you were working on that:)\nand C' && turnRequest([a], 'do A', whole) === 'do A')
    check('an older one is not brought back', turnRequest([u('do D'), a], 'do A', whole) === 'do D')
    check('a turn starts at its first message', turnStart([u('old'), a, u('do A'), a, u('and B', true), a]) === 2 && turnStart([a, u('x', true)]) === -1)
  })
  await part('an address in it', async () => {
    const id = await newThread('local')
    const t = ask(id, 'Visit it')
    await waitFor('the search', () => hanging() === 1)
    await queue(id, 'look at https://given.example/page', 'steer')
    release()
    await waitFor('it ended or asks', async () => ((g) => !g.thread.running || g.pending.length > 0)(await get(id)), 10_000)
    const got = await get(id)
    check('counts as given by you: read without asking', !got.pending.length && got.messages.some((m) => m.role === 'tool' && m.content.includes('The page itself')), [got.pending, roles(got.messages)])
    await t.done
  })
  await part('the thread afterwards', async () => {
    const { id, t } = await busy('Work 2')
    release()
    await t.done
    const got = await get(id)
    const steer = got.messages.find((m) => m.meta?.kind === 'steer')!
    const answer = got.messages[got.messages.findIndex((m) => m.content === 'later') - 1]
    const stats = await api<{ turns: { text: string; calls: unknown[]; tools: unknown[] }[] }>('GET', at(id, '/stats'))
    check('stats count every call once, each under the message it came after', stats.turns.map((x) => `${x.text}:${x.calls.length}:${x.tools.length}`).join() === 'Work 2:1:1,steer me:2:1,later:1:0', stats.turns)
    const page = await api<Got & { more?: boolean; turn?: string }>('GET', at(id, '?tail=3&lean=1'))
    check('a window of its end begins at a message of yours', page.messages[0].role === 'user', roles(page.messages))
    const older = await api<Got>('GET', at(id, `?tail=2&lean=1&before=${steer.id}`))
    check('and the part before it reads as a whole', roles(older.messages) === 'user assistant tool', roles(older.messages))
    const branch = await api('POST', at(id, '/branch'), { messageId: answer.id })
    check('a branch keeps it as it was', roles(branch.messages) === 'user assistant tool steer assistant tool assistant', roles(branch.messages))
    const share = await api<{ url: string }>('POST', at(id, '/share'), { kind: 'response', messageId: answer.id })
    const page2 = await (await fetch(share.url.replace(/^https?:\/\/[^/]+/, server.origin))).text()
    check('a shared answer shows what was asked first and what came in', /Work 2/.test(page2) && /steer me/.test(page2) && !/later/.test(page2.replace(/<style[\s\S]*?<\/style>/g, '')), page2.length)
    const back = await api<{ message: { text: string }; removed: number }>('POST', at(id, '/rewind'), { messageId: steer.id })
    const left = await get(id)
    check('rewinding to it takes it and what followed', back.message.text === 'steer me' && roles(left.messages) === 'user assistant tool', roles(left.messages))
    asked.length = 0
    await ask(id, 'Slow').done
    check('and the thread goes on from there', !asked.some((a) => a.refused) && roles((await get(id)).messages) === 'user assistant tool user assistant', asked.map((a) => a.refused ?? 'ok'))
  })
  await part('a deleted thread, and a banned account', async () => {
    const { id, t } = await busy()
    await api('DELETE', at(id))
    await t.done
    check('deleting it mid-turn takes the message with it', (await call('GET', at(id))).status === 404 && !/unhandled|TypeError/i.test(server.log), server.log.slice(-300))
    const second = await busy()
    db.prepare('UPDATE users SET banned_at = ? WHERE id = 1').run(Date.now())
    release()
    await second.t.done
    await waitFor('its turn ended', () => !(db.prepare('SELECT turn_at FROM agent_threads WHERE id = ?').get(second.id) as { turn_at: number | null }).turn_at, 10_000)
    await sleep(300)
    const mine = (db.prepare("SELECT content FROM agent_messages WHERE thread_id = ? AND role = 'user' AND meta IS NULL").all(second.id) as { content: string }[]).map((m) => m.content)
    check('a banned account starts no turn with what waits', mine.join() === 'Work 2', mine)
    db.prepare('UPDATE users SET banned_at = NULL WHERE id = 1').run()
  })
} finally {
  release()
  await server.dispose()
  for (const s of [ollama, anthropic, openai]) s.closeAllConnections(), s.close()
}
console.log(failed ? `${failed} failed` : 'All good')
process.exit(failed ? 1 : 0)
