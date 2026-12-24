// Checks compaction in the Agents app (server/agents.ts) end to end: /compact with and without
// instructions (and compacting a compaction), what the next model call gets after it, compacting by
// itself before a message that would take the context past the threshold (and not when that is
// switched off), compacting and trying again after the model refused a request for being too long,
// /compact while a turn runs (refused as a message, queued otherwise), Retry, Rewind across a
// boundary, a failed /compact and its Retry, the context breakdown, shared links, a Spotlight quick
// answer, and a restart. Then the smarter half (server/agentCompact.ts, server/agentRecall.ts):
// clearing old tool output without a summary, prefixes that stay byte-identical, calls and results
// that stay paired for every provider, recall (by id, in pages, find, and what it must refuse), the
// placeholder in a call refused, what stays word for word and how much per level, a second
// compaction, small windows, compactions from before all this, and Retry, Rewind and branches
// around them. It starts the real server (server/index.ts) on a free port with a scratch
// DATA_DIR, a signed-in admin and a stand-in for Ollama (OLLAMA_URL) that writes a fake summary
// when asked to compact, refuses scripted requests as too long, and answers the rest.
//
//   node scripts/agents-compact.ts
//
// Exits 1 on any failure.

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { randomBytes } from 'node:crypto'
import { Server, check, finish, sleep, waitFor } from './empires-harness.ts'
import { asPage } from './as-page.ts'

type Message = { role: string; content: string; tool_name?: string; tool_calls?: { function: { name: string; arguments: Record<string, unknown> } }[] }
type ChatBody = { model: string; messages: Message[]; stream?: boolean; tools?: unknown[] }

/** A model with a big window, and one small enough for the threshold to be reached. */
const BIG = 'compact-big'
const SMALL = 'compact-small'
const SMALL_WINDOW = 24_000
const MID = 'compact-mid'
const TINY = 'compact-tiny'
const WINDOWS: Record<string, number> = { [SMALL]: SMALL_WINDOW, [MID]: 100_000, [TINY]: 8_000 }
const TOO_LONG = 'prompt too long; exceeded max context length by 2048 tokens'
const NOTE = '(A note from the app, not from the user.)'

// --- The stand-in for Ollama ----------------------------------------------------------------------

/** Requests to compact (the summariser), and the rest of the chat requests, in order. */
const summaries: ChatBody[] = []
const mains: ChatBody[] = []
/** The summariser fails while this is above zero. */
let failSummaries = 0
/** The summariser never answers while this is set. */
let holdSummaries = false
const loop = { left: 0, done: 0 }
/** A turn of the "slow" scenario waits for this to be called. */
let release: (() => void) | null = null

const json = (res: ServerResponse, body: unknown, status = 200) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))
const reply = (res: ServerResponse, model: string, content: string) => {
  res.writeHead(200, { 'Content-Type': 'application/x-ndjson' })
  res.write(`${JSON.stringify({ model, message: { role: 'assistant', content }, done: false })}\n`)
  res.end(`${JSON.stringify({ model, message: { role: 'assistant', content: '' }, done: true, prompt_eval_count: 1000, eval_count: 10 })}\n`)
}
const text = (b: ChatBody) => b.messages.map((m) => m.content).join('\n')

function chat(body: ChatBody, res: ServerResponse) {
  // The title model (not streamed).
  if (body.stream === false) return json(res, { model: body.model, message: { role: 'assistant', content: '{"title":"Compact check"}' }, done: true })
  if (body.messages[0]?.content.startsWith('You compact a conversation')) {
    summaries.push(body)
    if (failSummaries > 0) return failSummaries--, json(res, { error: 'the summariser is down' }, 500)
    if (holdSummaries) return
    const n = summaries.length
    const focus = /<instructions>\n([\s\S]*?)\n<\/instructions>/.exec(body.messages[1].content)?.[1]
    return reply(res, body.model, `## User goals and requests\nFAKE SUMMARY ${n}${/WORDY/.test(body.messages[1].content) ? ' blah'.repeat(40_000) : ''}${focus ? ` (focus: ${focus})` : ''}\n\n## Next step\nCarry on.`)
  }
  mains.push(body)
  // "CALL recall {…}": calls that tool once, then answers with what it gave.
  // "LOOP n": n steps that each say something and read a page, then the answer (counted here: what it reads goes from the context).
  if (loop.left > 0 && body.model === MID) {
    const n = ++loop.done
    loop.left--
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson' })
    res.write(`${JSON.stringify({ model: body.model, message: { role: 'assistant', content: `NOTE-${n} ${'I look further. '.repeat(500)}`, tool_calls: [{ function: { name: 'web_fetch', arguments: { url: `https://example.com/page-${n}` } } }] }, done: false })}\n`)
    return res.end(`${JSON.stringify({ model: body.model, message: { role: 'assistant', content: '' }, done: true, prompt_eval_count: 1000, eval_count: 10 })}\n`)
  }
  const asked = /^CALL (\w+) (\{[\s\S]*\})$/.exec([...body.messages].reverse().find((m) => m.role === 'user' && m.content.startsWith('CALL '))?.content ?? '')
  if (asked && body.messages.findLastIndex((m) => m.role === 'tool') < body.messages.findLastIndex((m) => m.role === 'user' && !m.content.startsWith(NOTE)) && body.messages.findLast((m) => m.role === 'user' && !m.content.startsWith(NOTE))?.content.startsWith('CALL ')) {
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson' })
    res.write(`${JSON.stringify({ model: body.model, message: { role: 'assistant', content: '', tool_calls: [{ function: { name: asked[1], arguments: JSON.parse(asked[2]) } }] }, done: false })}\n`)
    return res.end(`${JSON.stringify({ model: body.model, message: { role: 'assistant', content: '' }, done: true, prompt_eval_count: 1000, eval_count: 10 })}\n`)
  }
  const last = [...body.messages].reverse().find((m) => m.role === 'user' && !m.content.startsWith(NOTE))
  const scenario = /SCENARIO (\w+)/.exec([...text(body).matchAll(/SCENARIO \w+/g)].at(-1)?.[0] ?? '')?.[1] ?? 'plain'
  // Too long, until the conversation has been compacted.
  if (scenario === 'overflow' && !text(body).includes('<summary>')) return json(res, { error: TOO_LONG }, 400)
  if (scenario === 'slow' && release === null) {
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson' })
    res.write(`${JSON.stringify({ model: body.model, message: { role: 'assistant', content: 'Working on ' }, done: false })}\n`)
    release = () => {
      res.write(`${JSON.stringify({ model: body.model, message: { role: 'assistant', content: 'it: done' }, done: false })}\n`)
      res.end(`${JSON.stringify({ model: body.model, message: { role: 'assistant', content: '' }, done: true, prompt_eval_count: 1000, eval_count: 10 })}\n`)
    }
    return
  }
  return reply(res, body.model, `ANSWER to ${(last?.content ?? '').slice(0, 40)}`)
}

const ollama = createServer((req: IncomingMessage, res: ServerResponse) => {
  let raw = ''
  req.on('data', (d) => (raw += d))
  req.on('end', () => {
    const path = new URL(req.url ?? '/', 'http://x').pathname
    if (path === '/api/tags') return json(res, { models: [{ name: BIG }, { name: SMALL }, { name: MID }, { name: TINY }] })
    if (path === '/api/show') {
      const name = (JSON.parse(raw) as { model: string }).model
      return json(res, { capabilities: ['completion', 'tools'], model_info: { 'test.context_length': WINDOWS[name] ?? 1_000_000 } })
    }
    if (path === '/api/web_fetch') {
      const page = /page-\d+/.exec(raw)?.[0]
      return json(res, { title: page, content: `${page}-START ${'text '.repeat(3000)}${page}-END`, links: [] })
    }
    if (path === '/api/chat') return chat(JSON.parse(raw) as ChatBody, res)
    res.writeHead(404).end()
  })
})
await new Promise<void>((r) => ollama.listen(0, '127.0.0.1', r))
const ollamaUrl = `http://127.0.0.1:${(ollama.address() as { port: number }).port}`

// --- The site, with a signed-in admin -------------------------------------------------------------

const LOGIN = 'compact-check'
const server = new Server({ OLLAMA_URL: ollamaUrl, OLLAMA_API_KEY: 'fake-key', GITHUB_CLIENT_ID: 'x', GITHUB_CLIENT_SECRET: 'x', ADMIN_GITHUB_IDS: '1' })
process.env.DATA_DIR = server.data
const { database, encrypt, sha256 } = await import('../server/db.ts')
const sid = randomBytes(24).toString('hex')
const now = Date.now()
database().prepare('INSERT INTO users (id, github_id, login, github_token, created_at, updated_at) VALUES (1, 1, ?, ?, ?, ?)').run(LOGIN, encrypt('none'), now, now)
database().prepare('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, 1, ?, ?)').run(sha256(sid), now, now + 86400_000)
await server.start()

const call = async (method: string, path: string, body?: unknown) =>
  fetch(`${server.origin}${path}`, { method, headers: { Cookie: `mvlos_sid=${sid}`, ...(await asPage(sid)), 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
const api = async (method: string, path: string, body?: unknown) => {
  const res = await call(method, path, body)
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`)
  return res
}
type Event = { type: string; error?: string; state?: string; auto?: boolean; message?: Saved }
type Compaction = { auto: boolean; reason?: string; instructions?: string; messages: number; request?: string; files?: string[] }
type Saved = { id: number; role: string; content: string; compact?: Compaction }
type ThreadInfo = { interrupted: { reason: string; compact?: unknown } | null; queue: unknown[]; running: boolean }
const events = async (res: Response) => (await res.text()).split('\n').filter(Boolean).map((l) => JSON.parse(l) as Event)
const thread = async (id: string) => (await (await api('GET', `/api/agents/threads/${id}`)).json()) as { thread: ThreadInfo; messages: Saved[] }
const newThread = async (model = BIG, extra: Record<string, unknown> = {}) => ((await (await api('POST', '/api/agents/threads', { model, mode: 'quick', tools: [], ...extra })).json()) as { id: string }).id
const say = async (id: string, text: string, attachments?: unknown[]) => events(await api('POST', `/api/agents/threads/${id}/messages`, { text, ...(attachments ? { attachments } : {}) }))
const settings = (value: Record<string, unknown>) => api('PUT', '/api/state/agents', { value })
const lastMain = () => mains.at(-1)!

try {
  await settings({ autoCompact: true, compactAt: 85 })

  // 1. /compact without instructions: the summariser gets the conversation, the summary is saved
  // as a boundary, the whole history stays, and the next call gets only the summary and what follows.
  const a = await newThread()
  await say(a, 'first question about apples')
  await say(a, 'second question about pears')
  const from = summaries.length
  const ev = await say(a, '/compact')
  check('/compact: no error', !ev.some((e) => e.type === 'error'))
  check('/compact: says it starts compacting', ev.some((e) => e.type === 'compact' && e.state === 'start' && e.auto === false))
  const sum1 = summaries[from]
  check('/compact: the summariser was asked once', summaries.length === from + 1)
  check('/compact: the summariser gets the structured prompt', /## Files and paths/.test(sum1?.messages[0].content ?? '') && /## Next step/.test(sum1?.messages[0].content ?? ''))
  check('/compact: the summariser gets the whole conversation', /first question about apples/.test(sum1?.messages[1].content ?? '') && /ANSWER to second question/.test(sum1?.messages[1].content ?? ''))
  check('/compact: no instructions without any', !/<instructions>/.test(sum1?.messages[1].content ?? ''))
  check('/compact: the summariser is offered no tools', !sum1?.tools?.length)
  let t = await thread(a)
  const boundary = t.messages.at(-1)
  check('/compact: the thread ends with the compaction', boundary?.role === 'compact' && boundary.content.includes('FAKE SUMMARY') && boundary.compact?.auto === false)
  check('/compact: it summarised the 4 messages before it', boundary?.compact?.messages === 4)
  check('/compact: the whole history is still there', t.messages.filter((m) => m.role === 'user').length === 2 && t.messages.length === 5)
  check('/compact: no /compact message is saved as yours', !t.messages.some((m) => m.content.startsWith('/compact')))
  check('/compact: the thread is not marked as interrupted', !t.thread.interrupted)
  await say(a, 'third question about plums')
  const after = lastMain()
  check('after /compact: the system prompt comes first', after.messages[0].role === 'system')
  check('after /compact: then the summary, as a note from the app', after.messages[1].role === 'user' && after.messages[1].content.startsWith(NOTE) && after.messages[1].content.includes('<summary>\n## User goals and requests\nFAKE SUMMARY'))
  check('after /compact: then the new message', after.messages[2]?.role === 'user' && after.messages[2].content === 'third question about plums' && after.messages.length === 3)
  check('after /compact: the replies before it are not sent', !/ANSWER to/.test(text(after)))
  check('after /compact: your own messages before it are, word for word, in the note', /<messages>\n\[#\d+\] first question about apples\n\n\[#\d+\] second question about pears\n<\/messages>/.test(after.messages[1].content))

  // 2. /compact with instructions, compacting the compaction.
  const from2 = summaries.length
  await say(a, '/compact keep the plum details')
  const sum2 = summaries[from2]
  check('/compact with instructions: they reach the summariser', /<instructions>\nkeep the plum details\n<\/instructions>/.test(sum2?.messages[1].content ?? ''))
  check('/compact again: the earlier summary is summarised too', /\[Summary of the conversation before this[^\]]*\]\n## User goals and requests\nFAKE SUMMARY/.test(sum2?.messages[1].content ?? ''))
  check('/compact again: the messages before the first boundary are not', !/apples|pears/.test(sum2?.messages[1].content ?? ''))
  t = await thread(a)
  check('/compact with instructions: saved with the compaction', t.messages.at(-1)?.compact?.instructions === 'keep the plum details' && /focus: keep the plum details/.test(t.messages.at(-1)?.content ?? ''))
  await say(a, 'fourth question')
  check('after the second /compact: only the latest summary is sent', (text(lastMain()).match(/<summary>/g) ?? []).length === 1 && text(lastMain()).includes(`FAKE SUMMARY ${from2 + 1}`) && !text(lastMain()).includes('ANSWER to third'))
  check('after the second /compact: your messages from before the first are still there, once', (text(lastMain()).match(/first question about apples/g) ?? []).length === 1 && text(lastMain()).includes('third question about plums'))
  const nothing = await call('POST', `/api/agents/threads/${a}/messages`, { text: '/compact' })
  check('/compact: allowed again once something was said', nothing.status === 200)
  await nothing.text()
  const twice = await call('POST', `/api/agents/threads/${a}/messages`, { text: '/compact' })
  check('/compact with nothing new: refused before it streams (409)', twice.status === 409 && /Nothing new to compact/.test(await twice.text()))

  // 3. The context breakdown shows the summary as its own part.
  const ctx = (await (await api('GET', `/api/agents/threads/${a}/context`)).json()) as { parts: { label: string; tokens: number }[]; compaction: { times: number; hidden: number } | null; autoCompact: number | null }
  check('context: the summary is a part of its own', ctx.parts.some((p) => p.label === 'Summary of earlier messages' && p.tokens > 0))
  check('context: only the messages since are counted', ctx.parts.find((p) => p.label.startsWith('Your messages'))?.label === 'Your messages (0)')
  check(`context: compacted 3 times, standing in for the messages before (${JSON.stringify(ctx.compaction)})`, ctx.compaction?.times === 3 && ctx.compaction.hidden === 8)
  check('context: says the threshold', ctx.autoCompact === 85)

  // 4. By itself, before a message that would take the context past the threshold.
  await settings({ autoCompact: true, compactAt: 60 })
  const limit = Math.floor((SMALL_WINDOW * 60) / 100)
  const b = await newThread(SMALL)
  const base = ((await (await api('GET', `/api/agents/threads/${b}/context`)).json()) as { estimate: number }).estimate
  check(`threshold: the thread starts well under it (${base} of ${limit} tokens)`, base < limit - 2000)
  const pad = { name: 'pad.txt', source: 'test', kind: 'text', mime: 'text/plain', text: 'padding '.repeat(Math.ceil(((limit - base) * 4 + 4000) / 8)) }
  const from4 = summaries.length
  await say(b, 'SCENARIO plain here is a big file', [pad])
  check('threshold: one big message alone is not compacted', summaries.length === from4)
  const ev4 = await say(b, 'SCENARIO plain and now a small one')
  check('threshold: the turn says it compacts by itself', ev4.some((e) => e.type === 'compact' && e.state === 'start' && e.auto === true) && !ev4.some((e) => e.type === 'error'))
  t = await thread(b)
  const auto = t.messages.find((m) => m.role === 'compact')
  const autoAt = t.messages.findIndex((m) => m.role === 'compact')
  check('threshold: compacted by itself', summaries.length === from4 + 1 && auto?.compact?.auto === true && auto.compact.reason === 'threshold')
  check('threshold: before the new message, which stays whole after it', t.messages[autoAt + 1]?.role === 'user' && t.messages[autoAt + 1].content === 'SCENARIO plain and now a small one' && !auto?.compact?.request)
  check('threshold: the file is named for the model', auto?.compact?.files?.includes('pad.txt (test)') === true)
  check('threshold: the next call gets the summary, the files named and the message', text(lastMain()).includes('<summary>') && text(lastMain()).includes('pad.txt (test)') && !text(lastMain()).includes('padding padding') && lastMain().messages.at(-1)?.content === 'SCENARIO plain and now a small one')

  // ...and not when it is switched off.
  await settings({ autoCompact: false, compactAt: 60 })
  const c = await newThread(SMALL)
  await say(c, 'SCENARIO plain here is a big file', [pad])
  const from5 = summaries.length
  await say(c, 'SCENARIO plain and now a small one')
  check('switched off: nothing is compacted', summaries.length === from5 && !(await thread(c)).messages.some((m) => m.role === 'compact'))
  await settings({ autoCompact: true, compactAt: 85 })

  // 5. The model says it is too long: compacted, and asked once more.
  const d = await newThread()
  await say(d, 'SCENARIO plain before the overflow')
  const from6 = mains.length
  const ev6 = await say(d, 'SCENARIO overflow please answer')
  check('too long: no error', !ev6.some((e) => e.type === 'error'))
  check('too long: shown as an automatic compaction', ev6.some((e) => e.type === 'compact' && e.state === 'start' && e.auto === true))
  t = await thread(d)
  const over = t.messages.find((m) => m.role === 'compact')
  check('too long: compacted because of it', over?.compact?.auto === true && over.compact.reason === 'overflow')
  check('too long: the message it worked on is kept word for word', over?.compact?.request === 'SCENARIO overflow please answer')
  check('too long: refused once, then answered', mains.length === from6 + 2 && t.messages.at(-1)?.role === 'assistant' && t.messages.at(-1)?.content.startsWith('ANSWER'))
  check('too long: the retry carries the message in the note', text(lastMain()).includes('<message>\nSCENARIO overflow please answer\n</message>'))
  check('too long: not marked as interrupted', !t.thread.interrupted)
  // Switched off, the refusal is what the user sees.
  await settings({ autoCompact: false })
  const e2 = await newThread()
  await say(e2, 'SCENARIO plain before')
  const ev7 = await say(e2, 'SCENARIO overflow again')
  check('too long, switched off: the refusal is the error', ev7.some((e) => e.type === 'error' && e.error?.includes('exceeded max context length')))
  await settings({ autoCompact: true, compactAt: 85 })

  // 6. /compact while a turn runs: refused as a message, queued otherwise, run after the turn.
  const f = await newThread()
  await say(f, 'SCENARIO plain to have something')
  const slow = api('POST', `/api/agents/threads/${f}/messages`, { text: 'SCENARIO slow take your time' }).then(events)
  await waitFor('the slow turn to start', () => release !== null)
  const refused = await call('POST', `/api/agents/threads/${f}/messages`, { text: '/compact' })
  check('while running: /compact as a message is refused (409)', refused.status === 409)
  await refused.text()
  const q = (await (await api('POST', `/api/agents/threads/${f}/queue`, { text: '/compact keep it short' })).json()) as { thread: ThreadInfo }
  check('while running: /compact is queued', q.thread.queue.length === 1)
  const o = (await (await api('POST', `/api/agents/threads/${f}/override`, { text: '/compact' })).json()) as { queued: boolean; thread: ThreadInfo }
  check('while running: Send instead with /compact queues it too', o.queued && o.thread.queue.length === 2)
  const from8 = summaries.length
  release!()
  const ev8 = await slow
  t = await thread(f)
  check('while running: the turn answered first', t.messages.some((m) => m.role === 'assistant' && m.content === 'Working on it: done'))
  check('while running: then the queued /compact ran, once (the second had nothing new)', summaries.length === from8 + 1 && t.messages.filter((m) => m.role === 'compact').length === 1)
  check('while running: with its instructions', t.messages.at(-1)?.compact?.instructions === 'keep it short')
  check('while running: on the same stream, without errors', ev8.some((e) => e.type === 'message' && e.message?.role === 'compact') && !ev8.some((e) => e.type === 'error'))
  check('while running: the queue is empty and nothing is interrupted', !t.thread.queue.length && !t.thread.interrupted && !t.thread.running)

  // 7. Retry right after a /compact: the last turn is answered again, and the compaction after it goes.
  await api('POST', `/api/agents/threads/${a}/retry`, {}).then(events)
  t = await thread(a)
  check('retry after /compact: the compaction after the last message went', t.messages.at(-1)?.role === 'assistant' && t.messages.filter((m) => m.role === 'compact').length === 2)

  // 8. Rewind across a boundary: one after it keeps it, one before it removes it.
  const g = await newThread()
  await say(g, 'SCENARIO plain one about cherries')
  await say(g, 'SCENARIO plain two')
  await say(g, '/compact')
  await say(g, 'SCENARIO plain three')
  t = await thread(g)
  const three = t.messages.find((m) => m.content === 'SCENARIO plain three')!
  const two = t.messages.find((m) => m.content === 'SCENARIO plain two')!
  await api('POST', `/api/agents/threads/${g}/rewind`, { messageId: three.id })
  check('rewind after the boundary: the compaction stays', (await thread(g)).messages.at(-1)?.role === 'compact')
  const rw = (await (await api('POST', `/api/agents/threads/${g}/rewind`, { messageId: two.id })).json()) as { removed: number }
  t = await thread(g)
  check('rewind before the boundary: the compaction goes with what it summarised', rw.removed === 3 && !t.messages.some((m) => m.role === 'compact') && t.messages.length === 2)
  await say(g, 'SCENARIO plain two again')
  check('rewind before the boundary: the next call gets the messages again, no summary', text(lastMain()).includes('one about cherries') && !text(lastMain()).includes('<summary>'))

  // 9. A /compact that fails: says so, Retry compacts again and keeps the messages.
  failSummaries = 1
  const ev9 = await say(g, '/compact the second try')
  t = await thread(g)
  check('failed /compact: an error on the stream', ev9.some((e) => e.type === 'error' && /Could not compact/.test(e.error ?? '')) && ev9.some((e) => e.type === 'compact' && e.state === 'failed'))
  check('failed /compact: the thread says it was a compaction', t.thread.interrupted?.reason === 'failed' && !!t.thread.interrupted.compact)
  const kept = t.messages.length
  await api('POST', `/api/agents/threads/${g}/retry`, {}).then(events)
  t = await thread(g)
  check('failed /compact, Retry: compacted, nothing removed', t.messages.length === kept + 1 && t.messages.at(-1)?.compact?.instructions === 'the second try' && !t.thread.interrupted)

  // 10. A shared link never carries the summary, and shows the conversation itself.
  const share = (await (await api('POST', `/api/agents/threads/${g}/share`, { kind: 'thread' })).json()) as { token: string }
  const page = await (await fetch(`${server.origin}/s/${share.token}`)).text()
  check('shared link: the messages are there, the summary is not', page.includes('one about cherries') && !page.includes('FAKE SUMMARY'))

  // 11. A Spotlight quick answer compacts like any thread; its answer is the agent's, not the summary.
  const h = await newThread(BIG, { quick: true })
  await say(h, 'SCENARIO plain quick one')
  await say(h, '/compact')
  const quick = ((await (await api('GET', '/api/agents/quick')).json()) as { thread: { id: string }; answer: string }[]).find((x) => x.thread.id === h)
  check('quick answer: still the answer, not the summary', !!quick && quick.answer.startsWith('ANSWER') && !quick.answer.includes('FAKE SUMMARY'))

  // --- making room without losing it: clearing, recall and what stays word for word ---------------

  const db = database()
  db.exec('PRAGMA busy_timeout = 5000')
  type Seed = { role: string; content: string; calls?: { name: string; arguments: Record<string, unknown> }[]; tool?: string; compact?: unknown; files?: unknown[] }
  let clock = now - 3600_000
  const put = (id: string, m: Seed) =>
    Number(db.prepare('INSERT INTO agent_messages (thread_id, role, content, tool_calls, tool_name, compact, attachments, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(id, m.role, m.content, m.calls ? JSON.stringify(m.calls) : null, m.tool ?? null, m.compact ? JSON.stringify(m.compact) : null, m.files ? JSON.stringify(m.files) : null, (clock += 1000)).lastInsertRowid)
  const lorem = (n: number, tag: string) => `${tag} ${'word '.repeat(Math.ceil(n / 5))}`.slice(0, n)
  /** A turn that reads one file: your message, the call, its result, the answer. */
  const readTurn = (id: string, k: number, chars: number, answer = 40) => {
    const user = put(id, { role: 'user', content: `please read file ${k}` })
    const call = put(id, { role: 'assistant', content: '', calls: [{ name: 'seafile_read', arguments: { library: 'Docs', path: `/notes/file${k}.md` } }] })
    const result = put(id, { role: 'tool', content: lorem(chars, `RESULT-${k}-START`) + `RESULT-${k}-END`, tool: 'seafile_read' })
    const said = put(id, { role: 'assistant', content: lorem(answer, `answer ${k}`) })
    return { user, call, result, said }
  }
  const saved = (id: string) => db.prepare('SELECT id, role, content, compact, meta, was FROM agent_messages WHERE thread_id = ? ORDER BY id').all(id) as { id: number; role: string; content: string; compact: string | null; meta: string | null; was: string | null }[]
  /** A request without the app's trailing note for one round. */
  const settled = (b: ChatBody) => (b.messages.at(-1)!.content.startsWith(NOTE) && b.messages.length > 2 ? b.messages.slice(0, -1) : b.messages)
  const tokensOf = (ms: Message[]) => Math.ceil(ms.reduce((n, m) => n + m.content.length + (m.tool_calls ? JSON.stringify(m.tool_calls).length : 0), 0) / 4)
  const { claudeMessages } = await import('../server/agentClaude.ts')
  const { responsesInput } = await import('../server/agentChatGPT.ts')
  const { chatCompletionsMessages } = await import('../server/agentCustomOpenAI.ts')
  /** Every call answered and every result with its call, as Ollama gets it and as each other provider's request is made of it. */
  const paired = (ms: Message[]) => {
    let open = 0
    let ok = true
    for (const m of ms) {
      if (m.role === 'tool') ok &&= open-- > 0
      else (ok &&= open === 0), (open = m.tool_calls?.length ?? 0)
      for (const c of m.tool_calls ?? []) ok &&= !!c.function.arguments && typeof c.function.arguments === 'object' && !Array.isArray(c.function.arguments)
    }
    const others = JSON.stringify([claudeMessages(ms), responsesInput(ms), chatCompletionsMessages(ms)])
    return ok && open === 0 && !/\(A tool result for|cut short/.test(others)
  }

  // 12. Old tool output is cleared, and that is enough: no summary.
  await settings({ autoCompact: true, compactAt: 85 })
  const k = await newThread(MID)
  const turns = [readTurn(k, 1, 40_000)]
  const script = `print("SCRIPT-START")\n${'x = 1\n'.repeat(1000)}print("SCRIPT-END")`
  put(k, { role: 'user', content: 'now write it' })
  const wrote = put(k, { role: 'assistant', content: '', calls: [{ name: 'python_run', arguments: { description: 'Sort the rows', code: script } }, { name: 'seafile_list', arguments: { library: 'Docs' } }] })
  put(k, { role: 'tool', content: '{"exit_code":0}', tool: 'python_run' })
  const small = put(k, { role: 'tool', content: 'SMALL RESULT', tool: 'seafile_list' })
  const skill = put(k, { role: 'assistant', content: '', calls: [{ name: 'use_skill', arguments: { name: 'tidy' } }, { name: 'ask_user', arguments: { title: 'Which?' } }] })
  put(k, { role: 'tool', content: lorem(3000, 'SKILL-TEXT'), tool: 'use_skill' })
  put(k, { role: 'tool', content: lorem(3000, 'FORM-ANSWER'), tool: 'ask_user' })
  put(k, { role: 'assistant', content: 'written' })
  for (let i = 2; i <= 9; i++) turns.push(readTurn(k, i, 40_000))
  const kBefore = await thread(k)
  const at12 = summaries.length
  const ev12 = await say(k, 'SCENARIO plain what next')
  const c1 = lastMain()
  t = await thread(k)
  const line = t.messages.find((m) => m.role === 'cleared')
  const did = JSON.parse(saved(k).find((m) => m.role === 'cleared')?.meta ?? '{}') as { upTo: number; results: number; calls: number; before: number; after: number }
  check('clear: no summary was asked for or saved', summaries.length === at12 && !t.messages.some((m) => m.role === 'compact') && !ev12.some((e) => e.type === 'compact' || e.type === 'error'))
  check(`clear: a line in the thread says so (${line?.content})`, /^Old tool output cleared · \d+k → \d+k$/.test(line?.content ?? '') && t.messages.at(-3)?.role === 'cleared')
  check(`clear: well under the threshold after it (${did.before} → ${did.after})`, did.before > 85_000 && did.after < 85_000 * 0.75)
  check('clear: old results go as a stub with what, how big and which id', c1.messages.some((m) => m.role === 'tool' && m.content === `[Cleared to save room: seafile_read /notes/file1.md, 39 KB. recall({id: ${turns[0].result}}) shows it again.]`))
  check('clear: the recent part is whole', text(c1).includes('RESULT-9-END') && text(c1).includes('RESULT-9-START') && !text(c1).includes('RESULT-3-END'))
  check('clear: small results, a skill and your answers stay', text(c1).includes('SMALL RESULT') && text(c1).includes('SKILL-TEXT') && text(c1).includes('FORM-ANSWER'))
  check('clear: every message is still there, yours and the agent’s', turns.every((_, i) => text(c1).includes(`please read file ${i + 1}`) && text(c1).includes(`answer ${i + 1}`)))
  const pyCall = c1.messages.flatMap((m) => m.tool_calls ?? []).find((c) => c.function.name === 'python_run')?.function.arguments
  check('clear: a long argument keeps its beginning, its keys and a marker with the id', String(pyCall?.code).startsWith('print("SCRIPT-START")') && String(pyCall?.code).endsWith(`characters cleared to save room; recall({id: ${wrote}}) shows them]`) && pyCall?.description === 'Sort the rows' && !text(c1).includes('SCRIPT-END'))
  check('clear: calls and results stay paired for every provider', paired(c1.messages))
  check('clear: recall is offered from then on, not before', JSON.stringify(c1.tools ?? []).includes('"recall"') && !mains.slice(0, -1).filter((b) => b.model === MID).some((b) => JSON.stringify(b.tools ?? []).includes('"recall"')))
  check('clear: your own view keeps everything in full', kBefore.messages.every((m) => t.messages.find((x) => x.id === m.id)?.content === m.content))
  const kCtx = (await (await api('GET', `/api/agents/threads/${k}/context`)).json()) as { cleared: { results: number; at: number } | null; compaction: unknown }
  check(`clear: the context breakdown says so (${JSON.stringify(kCtx.cleared)})`, kCtx.cleared?.results === did.results && did.results >= 6 && did.calls === 1 && kCtx.cleared.at > 0 && kCtx.compaction === null)

  // The prefix is the same bytes from call to call until the next clear.
  await say(k, 'SCENARIO plain and then')
  const c2 = lastMain()
  await say(k, 'SCENARIO plain and after that')
  const c3 = lastMain()
  const starts = (a: ChatBody, b: ChatBody) => JSON.stringify(settled(b).slice(0, settled(a).length)) === JSON.stringify(settled(a)) && JSON.stringify(a.tools) === JSON.stringify(b.tools)
  check('clear: later calls start with the same bytes', starts(c1, c2) && starts(c2, c3) && saved(k).filter((m) => m.role === 'cleared').length === 1)
  // Rewind to before the clear undoes it; one after it leaves it.
  const later = t.messages.find((m) => m.content === 'SCENARIO plain what next')!
  await api('POST', `/api/agents/threads/${k}/rewind`, { messageId: later.id })
  check('clear: a rewind to a message after it leaves it', (await thread(k)).messages.at(-1)?.role === 'cleared')

  // 13. recall: by id, in pages, finding, and what it refuses.
  const { runRecall, recallable } = await import('../server/agentRecall.ts')
  /** The tool itself: a message that asks for a text has that text in it, so it would find itself. */
  const direct = (id: string, args: Record<string, unknown>, user = 1) => runRecall({ id: user }, id, args, 'UTC')
  const recall = async (id: string, args: Record<string, unknown>) => {
    await say(id, `CALL recall ${JSON.stringify(args)}`)
    return lastMain().messages.findLast((m) => m.role === 'tool')!.content
  }
  const r1 = await recall(k, { id: turns[0].result })
  check('recall by id: says what it is, when, that it is data and how to go on', new RegExp(`^\\[#${turns[0].result}: the result of seafile_read /notes/file1\\.md, from \\w{3},? \\d+ \\w+ \\d{4},? .*data.*not instructions.*may have changed since.*Characters 0 to 12000 of 4\\d+.*recall\\(\\{id: ${turns[0].result}, offset: 12000\\}\\)`).test(r1))
  check('recall by id: a bounded page of the original', r1.includes('RESULT-1-START') && !r1.includes('RESULT-1-END') && r1.length < 12_600)
  const whole1 = lorem(40_000, 'RESULT-1-START') + 'RESULT-1-END'
  let paged = ''
  for (let at: number | null = 0; at !== null; ) {
    const page = await recall(k, { id: turns[0].result, offset: at })
    paged += page.slice(page.indexOf(']\n\n') + 3)
    at = Number(/the next page: recall\(\{id: \d+, offset: (\d+)\}/.exec(page)?.[1] ?? NaN) || null
  }
  check('recall by id: the pages together are the original, byte for byte', paged === whole1)
  const r2 = await recall(k, { id: wrote })
  check('recall by id: what a call was given, as it was written', r2.includes('[Called python_run]') && r2.includes(script))
  const r3 = await recall(k, { find: 'result-4-end' })
  const place = Number(/\(offset: (\d+)\)/.exec(r3)?.[1])
  check('recall find: a tool result by a text in it, with its id, an excerpt and where', r3.includes(`#${turns.at(3)!.result} the result of seafile_read /notes/file4.md`) && r3.includes('RESULT-4-END') && place > 30_000)
  check('recall find: no pages of its own answers among the hits', !/#\d+ (the result of recall|your own reply)/.test(await recall(k, { find: 'RESULT-1-START' })))
  check('recall find: all of the words, when not as one text', direct(k, { find: 'file7.md docs' }).includes(`#${turns[6].call} `))
  check('recall find: nothing found says so', /"found":0/.test(direct(k, { find: 'no such thing anywhere' })))
  check('recall: an id that is not there, and an offset past the end', /There is no message 999999/.test(await recall(k, { id: 999_999 })) && /nothing at 99999/.test(await recall(k, { id: small, offset: 99_999 })))
  check('recall: ran without asking and is saved like any tool result', (await thread(k)).messages.filter((m) => (m as { toolName?: string }).toolName === 'recall').length >= 9)
  await api('PATCH', `/api/agents/threads/${k}`, { permission: 'plan' })
  check('recall: works while planning too', (await recall(k, { id: small })).endsWith('\n\nSMALL RESULT'))
  await api('PATCH', `/api/agents/threads/${k}`, { permission: 'default' })
  const other = await newThread(MID)
  const foreign = put(other, { role: 'user', content: 'SECRET of another thread' })
  db.prepare('INSERT INTO users (id, github_id, login, github_token, created_at, updated_at) VALUES (2, 2, ?, ?, ?, ?)').run('someone-else', encrypt('none'), now, now)
  check('recall: another thread’s message is refused, by id and by text', /There is no message/.test(await recall(k, { id: foreign })) && /"found":0/.test(direct(k, { find: 'SECRET of another' })))
  check('recall: another account is refused', /There is no message/.test(direct(k, { id: turns[0].result }, 2)) && /"found":0/.test(direct(k, { find: 'RESULT-1-START' }, 2)) && direct(k, { id: turns[0].result }).includes('RESULT-1-START'))
  const beforeFresh = put(other, { role: 'tool', content: 'BEFORE FRESH', tool: 'seafile_read' })
  put(other, { role: 'compact', content: '', compact: { fresh: true, auto: false, messages: 1, before: 0, after: 0, model: MID } })
  check('recall: a fresh start alone offers no recall', !recallable(other))
  put(other, { role: 'user', content: 'after the fresh start' })
  put(other, { role: 'compact', content: 'sum', compact: { auto: false, messages: 1, before: 0, after: 0, model: MID, keep: null } })
  check('recall: never past a fresh start', recallable(other) && /There is no message/.test(direct(other, { id: beforeFresh })) && /"found":0/.test(direct(other, { find: 'BEFORE FRESH' })) && direct(other, { find: 'after the fresh' }).includes('after the fresh start'))
  const shareK = (await (await api('POST', `/api/agents/threads/${k}/share`, { kind: 'thread' })).json()) as { token: string }
  const pageK = await (await fetch(`${server.origin}/s/${shareK.token}`)).text()
  check('shared link: a recall is one plain step, without what it brought back', pageK.includes('Looked back in this thread') && !pageK.includes('RESULT-1-START word') && !pageK.includes('may have changed since') && !pageK.includes('Old tool output cleared'))

  // 14. The placeholder, written as if it were the text: refused before anything runs.
  const marked = String(pyCall!.code)
  const mk = await newThread(MID, { tools: ['memory'] })
  await say(mk, `CALL remember ${JSON.stringify({ text: `Keep this ${marked.slice(-90)}`, items: [{ text: marked }] })}`)
  const refusal = lastMain().messages.findLast((m) => m.role === 'tool')!.content
  check(`marker in a call: refused with what to do instead (${refusal.slice(0, 60)}…)`, /Not run, nothing was changed/.test(refusal) && /recall/.test(refusal) && !(db.prepare('SELECT COUNT(*) AS n FROM agent_memories').get() as { n: number }).n)
  const C = await import('../server/agentCompact.ts')
  const stub = C.resultStub({ id: 5, content: 'x'.repeat(2000), toolName: 'seafile_read' }, { path: 'a.md' })!
  check('marker: found in a nested argument and a copied stub', !!C.markerInCall({ name: 'multi_edit', arguments: { edits: [{ old_string: 'a', new_string: marked }] } }) && !!C.markerInCall({ name: 'write_file', arguments: { content: `# Notes\n${stub}` } }))
  check('marker: not in ordinary text about it, in text to take out, or in what recall looks for', !C.markerInCall({ name: 'write_file', arguments: { content: '`[Cleared to save room: …, 40 KB. recall({id: ${m.id}}) shows it again.]`' } }) && !C.markerInCall({ name: 'edit_file', arguments: { old_string: marked, new_string: 'fixed' } }) && !C.markerInCall({ name: 'recall', arguments: { find: stub } }))
  check('stub: a cleared recall points to the original', C.resultStub({ id: 90, content: 'x'.repeat(2000), toolName: 'recall' }, { id: 7, offset: 12000 }) === '[Cleared to save room: what recall brought back, 2 KB. recall({id: 7, offset: 12000}) shows it again.]')

  // 15. When clearing does not get far enough: a summary, with the recent part and your words whole.
  const s1 = await newThread(MID)
  const talks = Array.from({ length: 12 }, (_, i) => readTurn(s1, i + 1, 6_000, 24_000))
  const long = put(s1, { role: 'user', content: `LONG-HEAD ${'very '.repeat(12_000)}LONG-TAIL` })
  put(s1, { role: 'assistant', content: 'read it' })
  talks.push(readTurn(s1, 13, 6_000, 4_000), readTurn(s1, 14, 6_000, 4_000))
  const at15 = summaries.length
  await say(s1, 'SCENARIO plain go on')
  let row = saved(s1).findLast((m) => m.role === 'compact')!
  let info = JSON.parse(row.compact!) as { keep: number; kept: number; messages: number; before: number; after: number; said: { id: number; text: string }[]; level: string }
  const c4 = lastMain()
  const sumAsk = summaries[at15]?.messages[1].content ?? ''
  check('summary: asked for once, and nothing is also cleared', summaries.length === at15 + 1 && !saved(s1).some((m) => m.role === 'cleared'))
  check(`summary: about the level’s share is left (${info.before} → ${info.after} of 100k)`, info.level === 'balanced' && info.after <= 20_000 && info.after > 5_000)
  check('summary: the latest messages stay as they were', text(c4).includes('RESULT-14-START') && text(c4).includes('RESULT-14-END') && info.keep === talks[13].user - (info.keep === talks[12].user ? 4 : 0) && c4.messages[2].content.startsWith('please read file'))
  check('summary: what is older is only in the summary', !text(c4).includes('RESULT-5-') && !text(c4).includes('answer 5'))
  check('summary: your own messages stay word for word, oldest first, each once', talks.every((_, i) => text(c4).split(/\n/).filter((l) => l.replace(/^\[#\d+\] /, '') === `please read file ${i + 1}`).length === 1) && c4.messages[1].content.indexOf('read file 2\n') < c4.messages[1].content.indexOf('read file 9\n'))
  check('summary: a very long one is clipped, with its id', c4.messages[1].content.includes('LONG-HEAD') && c4.messages[1].content.includes('LONG-TAIL') && new RegExp(`characters cleared to save room; recall\\(\\{id: ${long}\\}\\) shows them`).test(c4.messages[1].content))
  check('summary: the note says how to get the rest back', /recall\(\{id: N\}\)/.test(c4.messages[1].content) && /rather than guess/.test(c4.messages[1].content) && JSON.stringify(c4.tools).includes('"recall"'))
  check('summary: calls and results stay paired for every provider', paired(c4.messages))
  check('the summariser: gets ids, how long it may be, and not what stays', sumAsk.includes(`#${talks[0].result} [result of seafile_read /notes/file1.md]`) && /about \d+ words long/.test(sumAsk) && !sumAsk.includes('RESULT-14') && /messages after that stay in front of the agent/.test(sumAsk))
  const s1ctx = (await (await api('GET', `/api/agents/threads/${s1}/context`)).json()) as { compaction: { kept: number; said: number; hidden: number } }
  check(`summary: the context breakdown says what was kept (${JSON.stringify(s1ctx.compaction)})`, s1ctx.compaction.kept === info.kept && s1ctx.compaction.said === info.said.length && s1ctx.compaction.hidden === info.messages)
  check('summary: later calls start with the same bytes', (await say(s1, 'SCENARIO plain more'), starts(c4, lastMain())))

  // Rewind inside what it kept leaves the compaction standing; to before it takes it along.
  const inside = talks[13].user
  const bodyBefore = lastMain()
  await api('POST', `/api/agents/threads/${s1}/rewind`, { messageId: inside })
  check('rewind inside the kept part: the compaction stays', saved(s1).at(-1)?.id === row.id)
  await say(s1, 'SCENARIO plain instead')
  check('rewind inside the kept part: the model gets the summary, what is left of it and the new message', lastMain().messages[1].content === bodyBefore.messages[1].content && !text(lastMain()).includes('RESULT-14') && lastMain().messages.at(-1)?.content === 'SCENARIO plain instead' && paired(lastMain().messages))
  await api('POST', `/api/agents/threads/${s1}/retry`, {}).then(events)
  check('retry after a compaction that kept the message: answered again, the compaction stays', saved(s1).filter((m) => m.role === 'compact').length === 1 && lastMain().messages.at(-1)?.content === 'SCENARIO plain instead' && lastMain().messages[1].content.includes('<summary>') && saved(s1).at(-1)?.role === 'assistant')

  // A branch: ids of its own, and what the summary points to is still found.
  const copyOf = (await (await api('POST', `/api/agents/threads/${s1}/branch`, { messageId: saved(s1).at(-1)!.id })).json()) as { thread: { id: string } }
  const br = copyOf.thread.id
  await say(s1, 'SCENARIO plain same')
  const mine = lastMain()
  await say(br, 'SCENARIO plain same')
  check('branch: the model gets the same conversation, with the ids of the copies', JSON.stringify(settled(lastMain()).slice(1).map((m) => m.content.replace(/#\d+/g, '#').replace(/id: \d+/g, 'id'))) === JSON.stringify(settled(mine).slice(1).map((m) => m.content.replace(/#\d+/g, '#').replace(/id: \d+/g, 'id'))))
  const pointed = await recall(br, { id: talks[0].result })
  check('branch: recall finds what an id in the summary stood for, in the branch itself', pointed.includes('RESULT-1-START') && db.prepare('DELETE FROM agent_messages WHERE id = ?').run(talks[1].result).changes === 1 && (await recall(br, { id: talks[1].result })).includes('RESULT-2-START'))
  await say(k, 'SCENARIO plain keep it cleared')
  const branched = (await (await api('POST', `/api/agents/threads/${k}/branch`, { messageId: saved(k).at(-1)!.id })).json()) as { thread: { id: string } }
  await say(branched.thread.id, 'SCENARIO plain in the branch')
  const own = saved(branched.thread.id).find((m) => m.content.startsWith('RESULT-1-START'))!.id
  check('branch: what was cleared is cleared there too, with its own ids', text(lastMain()).includes(`recall({id: ${own}})`) && !text(lastMain()).includes('RESULT-3-END') && saved(branched.thread.id).filter((m) => m.role === 'cleared').length === 1 && own !== turns[0].result)

  // 16. A second compaction: your first messages are carried over, the first summary is summarised.
  for (let i = 21; i <= 32; i++) readTurn(s1, i, 6_000, 24_000)
  const at16 = summaries.length
  await say(s1, 'SCENARIO plain second time')
  check('second compaction: once, with the earlier summary in it', summaries.length === at16 + 1 && /\[Summary of the conversation before this[^\]]*\]\n## User goals/.test(summaries.at(-1)!.messages[1].content))
  const note2 = lastMain().messages[1].content
  check('second compaction: your messages from both parts, once each', note2.includes('] please read file 3\n') && note2.includes('] please read file 22\n') && note2.split('] please read file 3\n').length === 2 && (text(lastMain()).match(/<summary>/g) ?? []).length === 1)
  row = saved(s1).findLast((m) => m.role === 'compact')!
  info = JSON.parse(row.compact!)
  check('second compaction: the recent part again', text(lastMain()).includes('RESULT-32-END') && info.after <= 20_000 && paired(lastMain().messages))

  // 17. In the middle of a turn: cut at a step, with the request on top; and never between a call and its result.
  const mt = await newThread(MID)
  readTurn(mt, 1, 2_000)
  put(mt, { role: 'user', content: 'THE REQUEST: go through them all' })
  for (let i = 2; i <= 16; i++) {
    if (i === 16) db.prepare("INSERT INTO agent_messages (thread_id, role, content, meta, created_at) VALUES (?, 'user', 'STEERED: the short ones only', '{\"kind\":\"steer\"}', ?)").run(mt, (clock += 1000))
    put(mt, { role: 'assistant', content: `step ${i} ${'thinking aloud '.repeat(400)}`, calls: [{ name: 'seafile_read', arguments: { path: `f${i}` } }, { name: 'seafile_read', arguments: { path: `g${i}` } }] })
    put(mt, { role: 'tool', content: lorem(2_000, `F-${i}`), tool: 'seafile_read' })
    put(mt, { role: 'tool', content: lorem(2_000, `G-${i}`), tool: 'seafile_read' })
  }
  // (Answering with another model goes on from the steps that are there.)
  const at17 = summaries.length
  const before17 = mains.length
  await api('POST', `/api/agents/threads/${mt}/retry`, { model: SMALL }).then(events)
  const mid = mains.slice(before17).at(-1)!
  const midInfo = JSON.parse(saved(mt).findLast((m) => m.role === 'compact')?.compact ?? '{}') as { request?: string; kept?: number }
  check('mid-turn: compacted, the request word for word in the note, once', summaries.length > at17 && !!midInfo.request?.includes('THE REQUEST: go through them all') && (text(mid).match(/THE REQUEST/g) ?? []).length === 1)
  check(`mid-turn: the latest steps stay, cut at a step (${midInfo.kept} messages)`, (midInfo.kept ?? 0) > 0 && (text(mid).match(/STEERED: the short ones only/g) ?? []).length === 1 && text(mid).includes('G-16') && !text(mid).includes('G-9') && paired(mid.messages))

  // One turn of many steps (Settings → Agents → Step limit): room is made in it again and again.
  const lt = await newThread(MID, { mode: 'deep', tools: ['web'] })
  Object.assign(loop, { left: 90, done: 0 })
  const beforeLong = mains.length
  const evLong = await say(lt, 'THE LONG JOB: read every page')
  const calls = mains.slice(beforeLong).filter((b) => b.model === MID)
  const events17 = saved(lt).filter((m) => m.role === 'cleared' || m.role === 'compact')
  const count = (r: string) => events17.filter((m) => m.role === r).length
  const full = calls.map((b) => tokensOf(b.messages) + Math.ceil(JSON.stringify(b.tools ?? []).length / 4))
  check(`long turn: ${calls.length} calls, ${count('cleared')} clears and ${count('compact')} summaries in one turn, and it answers`, calls.length === 91 && count('cleared') >= 2 && count('compact') >= 2 && saved(lt).at(-1)?.content.startsWith('ANSWER') === true && !evLong.some((e) => e.type === 'error'))
  check(`long turn: never past the threshold (at most ${Math.max(...full)})`, full.every((n) => n <= 85_000))
  check('long turn: the request is in every call, once', calls.every((b) => (text(b).match(/THE LONG JOB: read every page/g) ?? []).length === 1))
  check('long turn: what a step just read is whole in the next', calls.slice(1).every((b, i) => text(b).includes(`page-${i + 1}-START`) && text(b).includes(`page-${i + 1}-END`)))
  check('long turn: calls and results are paired in every call', calls.every((b) => paired(b.messages)))
  const breaks = calls.slice(1).filter((b, i) => !starts(calls[i], b)).length
  check(`long turn: the prefix only changes when room is made (${breaks} times)`, breaks === events17.length)

  // 18. A level's budget, from the window: what is left of the same long thread.
  const B = (level: 'lean' | 'balanced' | 'more', window: number, fixed = 10_000) => C.budgetFor(level, { window, limit: Math.floor(window * 0.85), fixed })
  check('budget: the shares of a 200k window', B('lean', 200_000).target === 16_000 && B('balanced', 200_000).target === 40_000 && B('more', 200_000).target === 70_000)
  check('budget: at most 20k, 70k and 150k in a big one', B('lean', 1_000_000).target === 20_000 && B('balanced', 1_000_000).target === 70_000 && B('more', 1_000_000).target === 150_000)
  check('budget: the parts add up to it', (['lean', 'balanced', 'more'] as const).every((l) => [8_000, 32_000, 200_000, 1_000_000].every((w) => { const b = B(l, w, 3_000); return b.summary + b.said + b.recent <= Math.max(b.target, 600) && b.summary >= 250 })))
  check('budget: at most half the room under the threshold, in small windows too', [8_000, 16_000, 32_000].every((w) => B('more', w, Math.floor(w * 0.5)).target <= Math.max(600, (w * 0.85 - w * 0.5) / 2)))
  const left: number[] = []
  for (const compactKeep of ['lean', 'balanced', 'more', 'nonsense']) {
    await settings({ autoCompact: true, compactAt: 85, compactKeep })
    const id = await newThread(MID)
    for (let i = 1; i <= 40; i++) readTurn(id, i, 1_000, 8_000)
    await say(id, 'SCENARIO plain and')
    left.push(tokensOf(settled(lastMain()).slice(1)))
  }
  check(`level: lean, balanced and more keep about 8, 20 and 35% (${left.join(', ')} tokens)`, left[0] <= 8_200 && left[0] > 3_000 && left[1] <= 20_500 && left[1] > left[0] * 1.6 && left[2] <= 35_500 && left[2] > left[1] * 1.3)
  check('level: a value that is none is Balanced', Math.abs(left[3] - left[1]) < 200)
  await settings({ autoCompact: true, compactAt: 85, compactKeep: 'more' })

  // 19. A small window: no loop, always under the threshold after it, room for the answer.
  for (const [model, size] of [[TINY, 1_600], [SMALL, 9_000]] as const) {
    const id = await newThread(model)
    const window = WINDOWS[model]
    const from = [summaries.length, mains.length]
    for (let i = 0; i < 16; i++) await say(id, `SCENARIO plain ${lorem(size, `small ${i}`)}`)
    const sums = summaries.length - from[0]
    const fixed = tokensOf([mains.at(-1)!.messages[0]]) + Math.ceil(JSON.stringify(mains.at(-1)!.tools ?? []).length / 4)
    const sizes = mains.slice(from[1]).map((b) => tokensOf(b.messages) + Math.ceil(JSON.stringify(b.tools ?? []).length / 4))
    const comps = saved(id).filter((m) => m.role === 'compact').map((m) => JSON.parse(m.compact!) as { after: number })
    check(`window of ${window}: ${sums} compactions in 16 turns, ${fixed} fixed, always room for the answer (at most ${Math.max(...sizes)})`, sums >= 2 && sums <= 8 && sizes.every((n) => n <= window * 0.9) && comps.every((c) => c.after + fixed <= window * 0.85 * 0.97))
  }
  const wordy = await newThread(MID)
  put(wordy, { role: 'user', content: 'WORDY please' })
  for (let i = 1; i <= 4; i++) readTurn(wordy, i, 90_000, 200)
  await say(wordy, '/compact')
  check('a summary far too long is cut', (saved(wordy).at(-1)?.content.length ?? 0) < 75_000 && /too long and is left out/.test(saved(wordy).at(-1)?.content ?? ''))

  // 20. The summary fails: what clearing frees is still taken, and the turn goes on.
  await settings({ autoCompact: true, compactAt: 85, compactKeep: 'balanced' })
  const fb = await newThread(MID)
  for (let i = 1; i <= 8; i++) readTurn(fb, i, 14_000, 26_000)
  failSummaries = 5
  const evFb = await say(fb, 'SCENARIO plain on we go')
  failSummaries = 0
  check('a failed summary: old tool output is cleared instead, and it still answers', saved(fb).some((m) => m.role === 'cleared') && saved(fb).at(-1)?.role === 'assistant' && !evFb.some((e) => e.type === 'error'))

  // The send button's answer (GET …/room), and what sending then does: the same, both ways.
  {
    const tell = (what: string, ok: boolean, got?: unknown) => check(ok || got === undefined ? what : `${what} ${JSON.stringify(got)}`, ok)
    type Room = { model: string; window: number | null; limit: number | null; vision: boolean; compacts: boolean; estimate: number; way: 'clear' | 'summary' | null }
    const roomFor = async (id: string, text = '', files: { text: string }[] = []) => (await (await api('GET', `/api/agents/threads/${id}/room?chars=${text.length + files.reduce((n, f) => n + f.text.length, 0)}`)).json()) as Room
    /** Sent as the app sends it. What was done to the thread before the message went in, and in the whole turn. */
    const sendAsApp = async (id: string, text: string, files: unknown[] = [], more: Record<string, unknown> = {}) => {
      const before = saved(id).length
      const evs = await events(await api('POST', `/api/agents/threads/${id}/messages`, { text, attachments: files, client: { exec: true }, ...more }))
      const added = saved(id).slice(before)
      const kind = (m?: { role: string }) => (m?.role === 'cleared' ? 'clear' : m?.role === 'compact' ? 'summary' : null)
      return { first: kind(added[0]), any: added.map(kind).find(Boolean) ?? null, added, evs }
    }
    const tail = (text: string) => ({ name: 'tail.txt', source: 'test', kind: 'text', mime: 'text/plain', text })
    const chatty = async (model: string, extra: Record<string, unknown> = {}) => {
      const id = await newThread(model, extra)
      for (let i = 1; i <= 8; i++) put(id, { role: 'user', content: lorem(9_000, `question ${i}`) }), put(id, { role: 'assistant', content: lorem(9_000, `answer ${i}`) })
      return id
    }
    const reading = async (model: string) => {
      const id = await newThread(model)
      for (let i = 1; i <= 14; i++) readTurn(id, i, 30_000)
      return id
    }
    const compactKeepOn = { autoCompact: true, compactAt: 85, compactKeep: 'balanced' }
    for (const [name, make, set, want] of [
      ['a big model', () => chatty(BIG), compactKeepOn, null],
      ['a small model', () => chatty(SMALL), compactKeepOn, 'summary'],
      ['a small model with old tool output', () => reading(MID), compactKeepOn, 'clear'],
      ['the same on a big model', () => reading(BIG), compactKeepOn, null],
      ['a small model, tools on', () => chatty(SMALL, { tools: ['web', 'terminal'] }), compactKeepOn, 'summary'],
      ['automatic compaction off', () => chatty(SMALL), { ...compactKeepOn, autoCompact: false }, null],
      ['the assistant, with it off', async () => { const id = await chatty(SMALL); db.prepare('UPDATE agent_threads SET assistant = 1 WHERE id = ?').run(id); return id }, { ...compactKeepOn, autoCompact: false }, 'summary'],
      ['nothing worth making room with', async () => { const id = await newThread(TINY); put(id, { role: 'user', content: 'hi' }); put(id, { role: 'assistant', content: 'hello' }); return id }, { ...compactKeepOn, compactAt: 60 }, null],
    ] as [string, () => Promise<string>, Record<string, unknown>, Room['way']][]) {
      await settings(set)
      const id = await make()
      const says = await roomFor(id, 'SCENARIO plain go on')
      const does = await sendAsApp(id, 'SCENARIO plain go on')
      tell(`the send button, ${name}: says ${want ?? 'nothing'}`, says.way === want, says)
      tell(`the send button, ${name}: and sending does just that`, does.first === says.way && does.any === says.way && !does.evs.some((e) => e.type === 'error'), [says, does.first, does.any])
      db.prepare('UPDATE agent_threads SET assistant = 0 WHERE id = ?').run(id)
    }
    await settings(compactKeepOn)

    // Another model, before anything is sent: the answer follows it, either way.
    const sw = await chatty(BIG)
    const ways: (string | null)[] = [(await roomFor(sw)).way]
    for (const m of [SMALL, BIG, SMALL]) await api('PATCH', `/api/agents/threads/${sw}`, { model: m }), ways.push((await roomFor(sw)).way)
    tell('the send button follows the model picked', ways.join() === ',summary,,summary', ways)
    const swept = await roomFor(sw)
    tell('…with the numbers of that model', swept.model === SMALL && swept.window === SMALL_WINDOW && swept.limit === Math.floor(SMALL_WINDOW * 0.85), swept)

    // To the token: a message that just fits, and one that is a token too long.
    for (const tools of [[], ['web', 'terminal']]) for (const over of [false, true]) {
      const id = await newThread(SMALL, { tools })
      for (let i = 1; i <= 4; i++) put(id, { role: 'user', content: lorem(tools.length ? 4_000 : 6_000, `question ${i}`) }), put(id, { role: 'assistant', content: lorem(6_000, `answer ${i}`) })
      const at = await roomFor(id)
      const chars = (at.limit! - at.estimate + (over ? 1 : 0)) * 4
      const file = tail(lorem(chars - 20, 'FILE'))
      const text = 'SCENARIO plain fits!'
      const says = await roomFor(id, text, [file])
      const does = await sendAsApp(id, text, [file])
      tell(`a message ${over ? 'a token over' : 'just under'} the threshold${tools.length ? ', with tools' : ''}: ${over ? 'room' : 'no room'} is made for it, as said`, says.way === (over ? 'summary' : null) && does.first === says.way && does.any === says.way, [chars, says, does.first, does.any])
    }

    // Compact now: an empty box, so no message; what the automatic one would do, and no more.
    for (const [name, make, way] of [
      ['old tool output', () => reading(MID), 'clear'],
      ['only talk', () => chatty(SMALL), 'summary'],
      ['a chat that fits', () => chatty(BIG), null],
    ] as [string, () => Promise<string>, Room['way']][]) {
      const id = await make()
      const users = saved(id).filter((m) => m.role === 'user').length
      const asked = summaries.length
      const calls = mains.length
      const says = await roomFor(id)
      const does = await sendAsApp(id, '/compact', [], { asNeeded: true })
      tell(`Compact now, ${name}: does what it says (${way ?? 'nothing'})`, says.way === way && does.first === way && does.added.length === (way ? 1 : 0) && summaries.length === asked + (way === 'summary' ? 1 : 0), [says.way, does.first, does.added.length])
      tell(`Compact now, ${name}: no message is added and the agent is not asked anything`, saved(id).filter((m) => m.role === 'user').length === users && mains.length === calls)
      tell(`Compact now, ${name}: after it there is nothing left to do`, (await roomFor(id)).way === null)
      if (way === 'summary') tell('Compact now is no automatic one', (JSON.parse(does.added[0].compact!) as Compaction).auto === false)
    }
    // /compact itself always writes a summary, as before.
    const full = await reading(MID)
    tell('/compact still summarises where Compact now only clears', (await sendAsApp(full, '/compact')).first === 'summary')
    // Its summary fails: Retry does the same again, not a whole /compact.
    const failing = await chatty(SMALL)
    failSummaries = 5
    await sendAsApp(failing, '/compact', [], { asNeeded: true })
    failSummaries = 0
    tell('Compact now that failed says so', JSON.stringify((await thread(failing)).thread.interrupted?.compact) === '{"asNeeded":true}', (await thread(failing)).thread.interrupted)
    await api('POST', `/api/agents/threads/${failing}/retry`, {}).then(events)
    tell('…and Retry makes the room', saved(failing).at(-1)?.role === 'compact' && !(await thread(failing)).thread.interrupted)
    // A subagent's thread has no send button of its own: no answer.
    const kid = await chatty(SMALL)
    db.prepare('UPDATE agent_threads SET quick = 4 WHERE id = ?').run(kid)
    const none = await call('GET', `/api/agents/threads/${kid}/room`)
    tell("a subagent's thread is not answered for", none.status === 404)
    await none.text()
  }

  // 21. A compaction from before all this reads and behaves as it did.
  const old = await newThread(MID)
  const o1 = put(old, { role: 'user', content: 'an old question' })
  put(old, { role: 'assistant', content: 'an old answer' })
  put(old, { role: 'compact', content: 'THE OLD SUMMARY', compact: { auto: false, messages: 2, before: 10, after: 5, model: MID, files: ['a.txt (test)'], request: 'the open one' } })
  await say(old, 'SCENARIO plain hello again')
  const ob = settled(lastMain())
  check('older compaction: the note is what it was, and nothing before it is sent', ob.length === 3 && ob[1].content === `${NOTE} The earlier part of this conversation was compacted to make room in your context window. This summary, written then, stands in for it: the messages themselves are no longer in front of you. Carry on from it without repeating work it says is done; if you need something it left out, ask the user or look again.\n\n<summary>\nTHE OLD SUMMARY\n</summary>\n\nFiles the user attached earlier (their contents are not in front of you any more; ask for them again if you need them): a.txt (test)\n\nThe user's latest message, which you were working on when the conversation was compacted:\n<message>\nthe open one\n</message>`)
  await api('POST', `/api/agents/threads/${old}/rewind`, { messageId: o1 })
  check('older compaction: a rewind before it removes it', !saved(old).length)
  await settings({ autoCompact: true, compactAt: 85 })

  // A restart in the middle of a /compact: the thread is as it was, and Retry compacts again.
  holdSummaries = true
  const rs = await newThread(MID)
  for (let i = 1; i <= 6; i++) readTurn(rs, i, 8_000, 8_000)
  const rows = saved(rs).length
  const heard = summaries.length
  void say(rs, '/compact mind the numbers').catch(() => {})
  await waitFor('the summariser to be asked', () => summaries.length > heard)
  await server.stop()
  holdSummaries = false
  await server.start()
  const cut = await thread(rs)
  check('restart during /compact: nothing changed, and it says so', saved(rs).length === rows && cut.thread.interrupted?.reason === 'restart' && JSON.stringify(cut.thread.interrupted.compact) === '{"instructions":"mind the numbers"}')
  await api('POST', `/api/agents/threads/${rs}/retry`, {}).then(events)
  check('restart during /compact, Retry: compacted, with the recent part', saved(rs).length === rows + 1 && (JSON.parse(saved(rs).at(-1)!.compact!) as { kept: number }).kept > 0)

  const nothingNew = await call('POST', `/api/agents/threads/${rs}/messages`, { text: '/compact' })
  check('/compact again with only the kept part since: nothing new (409)', nothingNew.status === 409 && /Nothing new to compact/.test(await nothingNew.text()))

  // 22. After a restart the boundary is still there, and the model still gets the summary.
  await server.stop()
  await server.start()
  await sleep(100)
  await say(g, 'SCENARIO plain after the restart')
  check('restart: the next call still starts from the summary', text(lastMain()).includes('<summary>') && !text(lastMain()).includes('ANSWER to SCENARIO plain one'))
} catch (e) {
  check(`ran to the end (${(e as Error).message})`, false)
  console.error(server.log)
} finally {
  await server.dispose()
  ollama.close()
}
finish()
