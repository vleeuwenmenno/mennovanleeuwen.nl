// Checks the feedback on the model's own ```visual blocks (server/agentVisualFeedback.ts): the
// note's wording and limits on its own, then end to end in the Agents app (server/agents.ts): a
// reply with a broken block makes the next request end with one short note from the app naming the
// problem, after the unchanged system prompt and history (so the cached prefix stays the same); the
// request after that has no note; a clean block adds nothing; the note is never saved in the
// thread. It starts the real server (server/index.ts) on a free port with a scratch DATA_DIR, a
// signed-in admin and a stand-in for Ollama that answers with scripted replies.
//
//   node scripts/agents-visual-feedback.ts
//
// Exits 1 on any failure.

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { randomBytes } from 'node:crypto'
import { Server, check, finish } from './empires-harness.ts'
import { asPage } from './as-page.ts'
import { visualBlocks, visualFeedback } from '../server/agentVisualFeedback.ts'

const NOTE = '(A note from the app, not from the user.)'
const fence = (body: string) => `\n\`\`\`visual\n${body}\n\`\`\`\n`
// Parses with a warning (a value that is not a number is left out), or not at all (no numbers).
const WARNS = fence('{"type":"chart","chart":"bar","data":[{"label":"Mon","value":3},{"label":"Tue","value":"x"}]}')
const BROKEN = fence('{"type":"chart","chart":"bar","data":[{"label":"Mon"}]}')
const NOT_JSON = fence('{"type":"tree", "root": {"label": "x"')
const CLEAN = fence('{"type":"tree","root":{"label":"Animals","children":[{"label":"Cats"}]}}')

// --- The helper on its own ------------------------------------------------------------------------

check('blocks: found in lists and quotes, ```vis too, open fences skipped', visualBlocks(`a\n- item\n\n  \`\`\`vis\n  {}\n  \`\`\`\n\n> \`\`\`visual\n> {"x":1}\n> \`\`\`\n\n\`\`\`visual\n{"open":true}`).length === 2)
check('clean: no note', visualFeedback(`Here:${CLEAN}Done.`) === '')
check('no blocks: no note', visualFeedback('Just words, and ```js\nconsole.log(1)\n``` code.') === '')
const warned = visualFeedback(`See${WARNS}`)
console.log(`  note (warning): ${warned}`)
check('warning: a note naming the type and the path', warned.includes('(type "chart")') && /series\[0\]/.test(warned) && /drawn without the faulty parts/.test(warned))
check('warning: the prompt\'s own shape for the type', /Next time use this shape: \{"type":"chart"/.test(warned))
const broken = visualFeedback(`See${BROKEN}`)
console.log(`  note (error): ${broken}`)
check('error: says it could not be drawn and names the field', /could not be drawn/.test(broken) && /data: /.test(broken))
const json = visualFeedback(`See${NOT_JSON}`)
check('not JSON: names the line and column', /line \d+, column \d+/.test(json) && /could not be drawn/.test(json))
const many = visualFeedback(fence(`{"visuals":[${Array.from({ length: 6 }, (_, i) => `{"type":"chart","chart":"bar","data":[{"label":"${'x'.repeat(100)}${i}"}]}`).join(',')}]}`))
console.log(`  note (many): ${many}`)
check(`many problems: at most 3 named and the rest counted (${many.length} chars)`, (many.split('; ').length <= 3) && /\(and \d+ more\)/.test(many) && many.length < 900)
// The new types share one prompt line; each still finds its own shape. Aliases and guessed types use the resolved type.
const shapes: [string, string, string][] = [
  ['progress', 'progress', '{"type":"progress","items":[{"label":"Food","value":82,"max":125},{"label":"Rent"}]}'],
  ['stats', 'stats', '{"type":"stats","stats":[{"label":"Spent","value":"€192"},{"label":"Saved"}]}'],
  ['compare', 'compare', '{"type":"compare","items":[{"label":"Food","a":312,"b":380},{"label":"Rent","a":"x","b":"y"}]}'],
  ['calendar', 'calendar', '{"type":"calendar","month":"2026-12","days":{"3":{"value":"lots"},"4":{"value":2}}}'],
  ['heatmap', 'heatmap', '{"type":"heatmap","rows":["Food"],"columns":["Mon","Tue"],"values":[[12,"x"]]}'],
  ['status', 'status', '{"type":"status","items":[{"label":"VPN","state":"down"},{"label":"Mail","state":"wobbly"}]}'],
  ['waterfall', 'waterfall', '{"type":"cashflow","items":[{"label":"Pay","value":3000},{"label":"Rent"}]}'],
  ['breakdown', 'breakdown', '{"type":"split","items":[{"label":"Rent","value":900},{"label":"Fun","value":-5}]}'],
  ['matrix', 'matrix', '{"type":"matrix","options":["A","B"],"criteria":["Price"],"scores":[[4,3]],"best":"C"}'],
  ['alias "budget"', 'progress', '{"type":"budget","items":[{"label":"Food","value":82,"max":125},{"label":"Rent"}]}'],
  ['alias "kpi"', 'stats', '{"type":"kpi","stats":[{"label":"Spent","value":"€192"},{"label":"Saved"}]}'],
  ['alias "bar"', 'chart', '{"type":"bar","data":[{"label":"Mon","value":3},{"label":"Tue","value":"x"}]}'],
  ['no type (guessed)', 'compare', '{"items":[{"label":"Food","a":312,"b":380},{"label":"Rent","a":"x","b":"y"}]}'],
]
for (const [name, type, spec] of shapes) {
  const note = visualFeedback(fence(spec))
  check(`shape for ${name}: a note with the ${type} example`, note.includes(`(type "${type}")`) && note.includes(`Next time use this shape: {"type":"${type}"`))
}
// A spec that drew fine but says it poorly: worded as "drew, but", with the shape of the type that says it better.
const HINT_CARDS = fence('{"type":"cards","cards":[{"label":"Oct","text":"In €2,900, bills €900, food €310"},{"label":"Nov","text":"In €2,950, bills €940, food €400"}]}')
const HINT_PROGRESS = fence('{"type":"progress","unit":"€","items":[{"label":"Rent","value":900,"max":3000},{"label":"Food","value":400,"max":3000},{"label":"Fun","value":100,"max":3000}]}')
const HINT_FLOW = fence('{"type":"progress","unit":"€","items":[{"label":"Salary","value":3000,"max":3000},{"label":"Rent","value":900,"max":3000},{"label":"Food","value":400,"max":3000}]}')
const HINT_COMPARE = fence('{"type":"compare","unit":"€","items":[{"label":"Food","a":312,"b":380}]}')
const hinted: [string, string, string, string][] = [
  ['cards full of amounts', HINT_CARDS, 'cards', 'compare'],
  ['progress against one total', HINT_PROGRESS, 'progress', 'breakdown'],
  ['progress with the income as a row', HINT_FLOW, 'progress', 'waterfall'],
  ['compare without names', HINT_COMPARE, 'compare', 'compare'],
]
for (const [name, block, type, suggest] of hinted) {
  const note = visualFeedback(`See${block}`)
  if (type === 'cards') console.log(`  note (hint): ${note}`)
  check(`hint for ${name}: "drew, but", and the ${suggest} example`, note.startsWith(`Your last \`\`\`visual block (type "${type}") drew, but `) && note.includes(`Next time use this shape: {"type":"${suggest}"`) && !/had problems|could not/.test(note) && note.length < 700)
}
check('hint for cards: the example has named columns', /"columns":\["\w+","\w+","\w+"\]/.test(visualFeedback(HINT_CARDS)))
const mixed = visualFeedback(`${HINT_CARDS}${WARNS}`)
console.log(`  note (hint and problem): ${mixed}`)
check('a problem and a hint: the problem first, with its own example', mixed.startsWith('Your last ```visual block (type "chart") had problems') && mixed.indexOf('drew, but') > mixed.indexOf('series[0]') && mixed.includes('Next time use this shape: {"type":"chart"') && mixed.length < 900)
const failedToo = visualFeedback(fence('[{"type":"compare","items":[{"label":"x","a":1,"b":2}]},{"type":"chart","data":[{"label":"Mon"}]}]'))
check('a hint in a block that could not be drawn is not said', /could not be drawn/.test(failedToo) && !/drew, but/.test(failedToo))
const mismatch = visualFeedback(fence('{"type":"waterfall","unit":"€","start":400,"items":[{"label":"Salary","value":3000},{"label":"Bills","value":-1600}],"end":1750}'))
check('a waterfall that does not add up: a real problem naming both sums', /had problems/.test(mismatch) && mismatch.includes('€1,800') && mismatch.includes('€1,750') && mismatch.includes('{"type":"waterfall"'))
const goodSpecs = [
  '{"type":"waterfall","unit":"€","start":100,"items":[{"label":"Rent","value":-250}],"end":-150}',
  '{"type":"breakdown","unit":"€","total":1000,"items":[{"label":"a","value":700},{"label":"b","value":450}]}',
  '{"type":"compare","unit":"€","columns":["Oct","Nov","Dec"],"items":[{"label":"Bills","values":[900,null,940],"good":"down"}]}',
  '{"type":"progress","unit":"€","items":[{"label":"Food","value":82,"max":125},{"label":"Fun","value":40,"max":60},{"label":"Travel","value":10,"max":80}]}',
]
check('good numbers (below zero, over the total, a null): no note', goodSpecs.every((x) => visualFeedback(fence(x)) === ''))
// Size caps are not the model's mistake: a block whose only warning is a truncation adds no note.
const points = Array.from({ length: 450 }, (_, i) => `{"label":"d${i}","value":${i}}`).join(',')
check('truncation only: no note', visualFeedback(fence(`{"type":"chart","chart":"line","data":[${points}]}`)) === '')
const tiles = Array.from({ length: 14 }, (_, i) => `{"label":"T${i}","value":${i}}`).join(',')
check('too many tiles only: no note', visualFeedback(fence(`{"type":"stats","stats":[${tiles}]}`)) === '')
const capPlusReal = visualFeedback(fence(`{"type":"stats","stats":[{"label":"Odd"},${tiles}]}`))
check('a cap next to a real problem: only the real one is named', /Missing: the value/.test(capPlusReal) && !/Only the first/.test(capPlusReal) && !/more\)/.test(capPlusReal))
check('two blocks: both problems, one note', /blocks/.test(visualFeedback(`${WARNS}${BROKEN}`)))

// --- End to end -----------------------------------------------------------------------------------

type Message = { role: string; content: string }
type ChatBody = { model: string; messages: Message[]; stream?: boolean }
const MODEL = 'visual-check'
const mains: ChatBody[] = []
const json200 = (res: ServerResponse, body: unknown, status = 200) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))
function chat(body: ChatBody, res: ServerResponse) {
  if (body.stream === false) return json200(res, { model: body.model, message: { role: 'assistant', content: '{"title":"Visual check"}' }, done: true })
  mains.push(body)
  const last = [...body.messages].reverse().find((m) => m.role === 'user' && !m.content.startsWith(NOTE))?.content ?? ''
  const content = last.includes('BROKEN') ? `A chart:${BROKEN}That is it.` : last.includes('CLEAN') ? `A tree:${CLEAN}` : 'Plain words.'
  res.writeHead(200, { 'Content-Type': 'application/x-ndjson' })
  res.write(`${JSON.stringify({ model: body.model, message: { role: 'assistant', content }, done: false })}\n`)
  res.end(`${JSON.stringify({ model: body.model, message: { role: 'assistant', content: '' }, done: true, prompt_eval_count: 1000, eval_count: 10 })}\n`)
}
const ollama = createServer((req: IncomingMessage, res: ServerResponse) => {
  let raw = ''
  req.on('data', (d) => (raw += d))
  req.on('end', () => {
    const path = new URL(req.url ?? '/', 'http://x').pathname
    if (path === '/api/tags') return json200(res, { models: [{ name: MODEL }] })
    if (path === '/api/show') return json200(res, { capabilities: ['completion', 'tools'], model_info: { 'test.context_length': 1_000_000 } })
    if (path === '/api/chat') return chat(JSON.parse(raw) as ChatBody, res)
    res.writeHead(404).end()
  })
})
await new Promise<void>((r) => ollama.listen(0, '127.0.0.1', r))
const server = new Server({ OLLAMA_URL: `http://127.0.0.1:${(ollama.address() as { port: number }).port}`, OLLAMA_API_KEY: 'fake-key', GITHUB_CLIENT_ID: 'x', GITHUB_CLIENT_SECRET: 'x', ADMIN_GITHUB_IDS: '1' })
process.env.DATA_DIR = server.data
const { database, encrypt, sha256 } = await import('../server/db.ts')
const sid = randomBytes(24).toString('hex')
const now = Date.now()
database().prepare('INSERT INTO users (id, github_id, login, github_token, created_at, updated_at) VALUES (1, 1, ?, ?, ?, ?)').run('visual-check', encrypt('none'), now, now)
database().prepare('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, 1, ?, ?)').run(sha256(sid), now, now + 86400_000)
await server.start()

const api = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(`${server.origin}${path}`, { method, headers: { Cookie: `mvlos_sid=${sid}`, ...(await asPage(sid)), 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`)
  return res
}
const say = async (id: string, text: string) => (await api('POST', `/api/agents/threads/${id}/messages`, { text })).text()
const notesOf = (b: ChatBody) => b.messages.filter((m) => m.role === 'user' && m.content.startsWith(NOTE)).map((m) => m.content)
const visualNote = (b: ChatBody) => notesOf(b).find((n) => n.includes('```visual block'))

try {
  const id = ((await (await api('POST', '/api/agents/threads', { model: MODEL, mode: 'quick', tools: [] })).json()) as { id: string }).id
  await say(id, 'first: draw me a BROKEN chart')
  check('first request: no note before any reply', !visualNote(mains.at(-1)!))
  await say(id, 'second: thanks')
  const next = mains.at(-1)!
  const note = visualNote(next)
  console.log(`  next-turn note: ${note}`)
  check('next turn: one note from the app about the broken block', !!note && /could not be drawn/.test(note) && /data: /.test(note) && /\(type "chart"\)/.test(note))
  check('next turn: the note is the last message, after the history', next.messages.at(-1)?.content === note && next.messages.at(-2)?.content === 'second: thanks')
  check('next turn: the system prompt is the same as the turn before (cached prefix intact)', next.messages[0].content === mains.at(-2)!.messages[0].content)
  check('next turn: the note is not in the system prompt', !next.messages[0].content.includes('could not be drawn'))
  check('next turn: the request is short (under 400 chars of problems)', note!.length < 900)
  await say(id, 'third: and again')
  check('the turn after: no note again (once only)', !visualNote(mains.at(-1)!))
  await say(id, 'fourth: a CLEAN tree please')
  await say(id, 'fifth: ok')
  check('clean block: no note on the next turn', !visualNote(mains.at(-1)!) && !notesOf(mains.at(-1)!).length)
  const saved = ((await (await api('GET', `/api/agents/threads/${id}`)).json()) as { messages: { content: string }[] }).messages
  check('the note is never saved in the thread', !saved.some((m) => m.content.includes('```visual block') || m.content.startsWith(NOTE)))
} catch (e) {
  check(`ran to the end (${(e as Error).message})`, false)
  console.error(server.log)
} finally {
  await server.dispose()
  ollama.close()
}
finish()
