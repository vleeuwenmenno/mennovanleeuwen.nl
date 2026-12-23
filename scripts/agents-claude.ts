// Checks Claude as a model provider for the Agents app (server/agentClaude.ts), and what came with it:
// titles and the safety check on any provider's model, and default thinking efforts. Against a
// stand-in for Anthropic's API that refuses what the real one refuses (message order, empty text,
// unpaired tool results, thinking settings a model does not take, altered thinking blocks), and
// stand-ins for Ollama and a custom OpenAI-compatible server:
//
// - the key: refused, saved, never sent back, tested, removed (which ends a running call), the
//   server's own for admins only
// - the model list: every page, capabilities, thinking levels, a model without any
// - a turn: the request, streamed text and thinking, pictures, usage and stats, Stop
// - parallel tools: results in one message, thinking sent back within the turn, not after a restart,
//   a refused block, and budget models
// - refusals, cut-off replies and calls, a broken-off stream, 429, 529 and too long (which compacts)
// - titles, suggested replies and the safety check on a custom and a Claude model without an Ollama key
// - quick, deep, title and check efforts on Ollama, custom and Claude models, on threads that exist already,
//   in subagents and in background tasks
//
//   node scripts/agents-claude.ts
//
// Exits 1 on any failure. No real API is called.

import { createHash, randomBytes } from 'node:crypto'
import { createServer, type ServerResponse } from 'node:http'
import { Server, check, finish, sleep, waitFor } from './empires-harness.ts'
import { asPage } from './as-page.ts'

const KEY = 'sk-ant-check-1111'
const SERVER_KEY = 'sk-ant-server-2222'
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const send = (res: ServerResponse, status: number, body: unknown) => void res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))
const listen = async (s: ReturnType<typeof createServer>) => (await new Promise<void>((r) => s.listen(0, '127.0.0.1', r)), `http://127.0.0.1:${(s.address() as { port: number }).port}`)
const isTitle = (system: string) => /title of a chat thread|suggest what a user could answer|title/i.test(system.slice(0, 200)) && !isCheck(system)
const isCheck = (system: string) => system.startsWith('You are a safety check')

// --- a stand-in Ollama ------------------------------------------------------------------------------

type OllamaBody = { model: string; think?: unknown; format?: unknown; options?: { num_predict?: number }; messages: { role: string; content: string }[] }
const ollamaChats: OllamaBody[] = []
const ollama = createServer((req, res) => {
  let raw = ''
  req.on('data', (d) => (raw += d))
  req.on('end', () => {
    if (req.url === '/api/me') return send(res, 200, {})
    if (req.url === '/api/tags') return send(res, 200, { models: [{ name: 'glm-5.3-flash' }, { name: 'gpt-oss:120b' }] })
    if (req.url === '/api/show') return send(res, 200, { capabilities: ['tools', 'thinking'], model_info: { 'x.context_length': 200_000 } })
    if (req.url !== '/api/chat') return send(res, 404, {})
    const body = JSON.parse(raw) as OllamaBody
    ollamaChats.push(body)
    const system = body.messages[0].content
    const content = isCheck(system) ? '{"verdict":"safe","reason":"ok"}' : isTitle(system) ? '{"title":"Ollama Title"}' : 'OLLAMA DONE'
    res.writeHead(200).end(`${JSON.stringify({ message: { content }, done: true, prompt_eval_count: 10, eval_count: 5 })}\n`)
  })
})

// --- a stand-in custom endpoint ------------------------------------------------------------------------

type CustomBody = { model: string; reasoning_effort?: string; messages: { role: string; content: string }[] }
const customChats: CustomBody[] = []
let customVerdict = '```json\n{"verdict": "safe", "reason": "A documentation page"}\n```\nHope that helps!'
let fetchUrl = ''
const custom = createServer((req, res) => {
  let raw = ''
  req.on('data', (d) => (raw += d))
  req.on('end', () => {
    if (req.url === '/v1/models') return send(res, 200, { data: [{ id: 'muse' }] })
    const body = JSON.parse(raw) as CustomBody
    customChats.push(body)
    const system = String(body.messages[0].content)
    const content = isCheck(system) ? customVerdict : isTitle(system) ? 'Sure! Here it is: {"title": "Muse Title"}' : 'MUSE DONE'
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\ndata: [DONE]\n\n`)
  })
})

// --- a stand-in Anthropic ------------------------------------------------------------------------------

type Block = { type: string; text?: string; thinking?: string; signature?: string; data?: string; id?: string; name?: string; input?: unknown; tool_use_id?: string; content?: unknown; is_error?: boolean; source?: { media_type: string; data: string }; cache_control?: unknown }
type Msg = { role: string; content: Block[] }
type Body = { model: string; max_tokens: number; stream: boolean; system?: Block[]; tools?: { name: string; input_schema: { type: string }; cache_control?: unknown }[]; tool_choice?: { type: string }; thinking?: { type: string; display?: string; budget_tokens?: number; block_binding?: { prefix_mismatch_behavior: string } }; output_config?: { effort: string }; messages: Msg[] }
type Call = { body: Body; beta: string; key: string; version: string }

const on = { supported: true }
const off = { supported: false }
const caps = (types: string[], levels: string[], image = true) => ({
  image_input: image ? on : off,
  thinking: { supported: types.length > 0, types: Object.fromEntries(['adaptive', 'enabled', 'disabled', 'between_tools'].map((t) => [t, types.includes(t) ? on : off])) },
  effort: { supported: levels.length > 0, ...Object.fromEntries(['low', 'medium', 'high', 'xhigh', 'max'].map((l) => [l, levels.includes(l) ? on : off])) },
})
const ALL = ['low', 'medium', 'high', 'xhigh', 'max']
const MODELS = [
  { id: 'claude-opus-9', display_name: 'Claude Opus 9', max_input_tokens: 1_000_000, max_tokens: 128_000, capabilities: caps(['adaptive'], ALL) },
  { id: 'claude-sonnet-9', display_name: 'Claude Sonnet 9', max_input_tokens: 1_000_000, max_tokens: 128_000, capabilities: caps(['adaptive', 'disabled'], ['low', 'medium', 'high', 'max']) },
  { id: 'claude-haiku-4-9', display_name: 'Claude Haiku 4.9', max_input_tokens: 200_000, max_tokens: 20_000, capabilities: caps(['enabled', 'disabled'], []) },
  { id: 'claude-blind-1', display_name: 'Claude Blind', max_input_tokens: 100_000, max_tokens: 8_000, capabilities: caps(['disabled'], [], false) },
  { id: 'claude-mystery-1', display_name: 'Claude Mystery', max_input_tokens: null, max_tokens: null, capabilities: null },
  { id: 'claude-gone-1', display_name: 'Gone', lifecycle: 'retired', max_input_tokens: 1, max_tokens: 1, capabilities: null },
]

const calls: Call[] = []
const listed: string[] = []
const validKeys = new Set([KEY, SERVER_KEY])
let signatureTrouble = false
let slowStarted = false
let slowClosed = false
let claudeTitle = '{"title": "Claude Title"}'
let claudeVerdict = '{"verdict": "safe", "reason": "Plain documentation"}'

/** The fields the API knows, for what we send: anything else is refused, as the real one does. */
const FIELDS: Record<string, string[]> = {
  request: ['model', 'max_tokens', 'stream', 'system', 'tools', 'tool_choice', 'thinking', 'output_config', 'messages'],
  message: ['role', 'content'],
  tool: ['name', 'description', 'input_schema', 'cache_control'],
  text: ['type', 'text', 'cache_control'],
  image: ['type', 'source', 'cache_control'],
  thinking: ['type', 'thinking', 'signature'],
  redacted_thinking: ['type', 'data'],
  tool_use: ['type', 'id', 'name', 'input', 'cache_control'],
  tool_result: ['type', 'tool_use_id', 'content', 'is_error', 'cache_control'],
}
function extraField(b: Body): string {
  const extra = (o: object, kind: string, at: string) => {
    const key = Object.keys(o).find((k) => !FIELDS[kind]?.includes(k))
    return key ? `${at}${key}: Extra inputs are not permitted` : ''
  }
  return [
    extra(b, 'request', ''),
    ...(b.system ?? []).map((c, i) => extra(c, 'text', `system.${i}.`)),
    ...(b.tools ?? []).map((t, i) => extra(t, 'tool', `tools.${i}.`)),
    ...b.messages.flatMap((m, i) => [extra(m, 'message', `messages.${i}.`), ...m.content.map((c, j) => extra(c, c.type, `messages.${i}.content.${j}.`))]),
  ].find(Boolean) ?? ''
}

/** What the real API would refuse about a request, or ''. */
function wrong(b: Body, beta: string): string {
  const extra = extraField(b)
  if (extra) return extra
  const types = MODELS.find((m) => m.id === b.model)?.capabilities?.thinking.types
  if (!MODELS.some((m) => m.id === b.model)) return `model: ${b.model}`
  if ('temperature' in b || 'top_p' in b || 'top_k' in b) return 'sampling parameters are not supported'
  const marks = JSON.stringify(b).match(/"cache_control"/g)?.length ?? 0
  if (marks > 4) return `A maximum of 4 blocks with cache_control may be provided. Found ${marks}.`
  const t = b.thinking
  if (t && types && !types[t.type]?.supported) return `"thinking.type.${t.type}" is not supported for this model.`
  if (t?.type === 'disabled' && Object.keys(t).length > 1) return 'thinking.disabled: Extra inputs are not permitted'
  if (t?.block_binding && !beta.includes('thinking-binding-controls-2026-08-01')) return 'block_binding: Extra inputs are not permitted'
  if (t?.type === 'enabled' && !(t.budget_tokens! >= 1024 && t.budget_tokens! < b.max_tokens)) return 'budget_tokens must be at least 1024 and less than max_tokens'
  if (b.tool_choice && !['auto', 'none'].includes(b.tool_choice.type)) return 'tool_choice: not supported'
  if (b.tool_choice && !b.tools?.length) return 'tool_choice may only be specified while providing tools'
  if (b.messages[0]?.role !== 'user') return 'messages: first message must use the "user" role'
  if (b.messages.at(-1)?.role !== 'user') return 'This model does not support assistant message prefill'
  if (!b.tools?.length && b.messages.some((m) => m.content.some((c) => c.type === 'tool_use'))) return 'Requests which include `tool_use` blocks must define tools'
  for (const [i, m] of b.messages.entries()) {
    if (!m.content.length) return `messages.${i}: content must be non-empty`
    if (m.content.some((c) => c.type === 'text' && !c.text?.trim())) return `messages.${i}: text content blocks must contain non-whitespace text`
    if (m.content.some((c) => /thinking$/.test(c.type) && c.cache_control)) return 'cache_control cannot be set on thinking blocks'
    if (m.role === 'user' && m.content.some((c) => /thinking$/.test(c.type))) return 'thinking blocks belong to the assistant'
    const uses = b.messages[i - 1]?.role === 'assistant' ? b.messages[i - 1].content.filter((c) => c.type === 'tool_use').map((c) => c.id) : []
    if (m.role === 'user') {
      const results = m.content.filter((c) => c.type === 'tool_result').map((c) => c.tool_use_id)
      if (m.content.slice(0, results.length).some((c) => c.type !== 'tool_result')) return `messages.${i}: tool_result blocks must come first`
      if ([...uses].sort().join() !== [...results].sort().join()) return `messages.${i}: \`tool_use\` ids were found without \`tool_result\` blocks immediately after`
    }
    for (const c of m.content) if (c.type === 'thinking' && c.signature !== sign(b.model, c.thinking ?? '')) return `messages.${i}.content.0: Invalid \`signature\` in \`thinking\` block`
  }
  if (signatureTrouble && b.messages.some((m) => m.content.some((c) => c.type === 'thinking'))) return 'messages.1.content.0: Invalid `signature` in `thinking` block. The block is bound to a different conversation.'
  // A budget model goes on with thinking only in a turn that starts with a thinking block.
  if (t?.type === 'enabled') {
    const start = b.messages.map((m) => m.role === 'user' && !m.content.some((c) => c.type === 'tool_result')).lastIndexOf(true)
    const first = b.messages.slice(start + 1).find((m) => m.role === 'assistant')
    if (first && !/thinking$/.test(first.content[0].type)) return 'Expected `thinking` or `redacted_thinking`, but found `tool_use`'
  }
  return ''
}
const sign = (model: string, thinking: string) => createHash('sha256').update(`${model}:${thinking}`).digest('hex').slice(0, 24)

const anthropic = createServer((req, res) => {
  let raw = ''
  req.on('data', (d) => (raw += d))
  req.on('end', () => {
    const url = new URL(req.url ?? '/', 'http://x')
    const key = String(req.headers['x-api-key'] ?? '')
    const fail = (status: number, type: string, message: string) => send(res, status, { type: 'error', error: { type, message } })
    if (!validKeys.has(key)) return fail(401, 'authentication_error', 'invalid x-api-key')
    if (url.pathname === '/v1/models') {
      listed.push(url.search)
      const start = MODELS.findIndex((m) => m.id === url.searchParams.get('after_id')) + 1
      const data = MODELS.slice(start, start + 2) // two to a page, whatever was asked for
      return send(res, 200, { data, has_more: start + 2 < MODELS.length, first_id: data[0]?.id, last_id: data.at(-1)?.id })
    }
    if (url.pathname !== '/v1/messages') return fail(404, 'not_found_error', 'no')
    const body = JSON.parse(raw) as Body
    const beta = String(req.headers['anthropic-beta'] ?? '')
    calls.push({ body, beta, key, version: String(req.headers['anthropic-version'] ?? '') })
    const bad = wrong(body, beta)
    if (bad) return fail(400, 'invalid_request_error', bad)

    const event = (e: Record<string, unknown>) => res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`)
    let index = 0
    const text = (...parts: string[]) => {
      event({ type: 'content_block_start', index, content_block: { type: 'text', text: '' } })
      for (const t of parts) event({ type: 'content_block_delta', index, delta: { type: 'text_delta', text: t } })
      event({ type: 'content_block_stop', index: index++ })
    }
    const think = (...parts: string[]) => {
      if (!body.thinking || !['adaptive', 'enabled'].includes(body.thinking.type)) return
      event({ type: 'content_block_start', index, content_block: { type: 'thinking', thinking: '', signature: '' } })
      for (const t of parts) event({ type: 'content_block_delta', index, delta: { type: 'thinking_delta', thinking: t } })
      event({ type: 'content_block_delta', index, delta: { type: 'signature_delta', signature: sign(body.model, parts.join('')) } })
      event({ type: 'content_block_stop', index: index++ })
    }
    const tool = (name: string, ...json: string[]) => {
      event({ type: 'content_block_start', index, content_block: { type: 'tool_use', id: `toolu_${index}`, name, input: {} } })
      for (const j of json) event({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: j } })
      event({ type: 'content_block_stop', index: index++ })
    }
    const start = () => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      event({ type: 'message_start', message: { id: 'msg_1', role: 'assistant', content: [], usage: { input_tokens: 100, cache_read_input_tokens: 700, cache_creation_input_tokens: 200, output_tokens: 1 } } })
      event({ type: 'ping' })
    }
    const end = (stop_reason: string, extra: Record<string, unknown> = {}) => {
      event({ type: 'message_delta', delta: { stop_reason, ...extra }, usage: { output_tokens: 150, output_tokens_details: { thinking_tokens: 50 } } })
      event({ type: 'message_stop' })
      res.end()
    }

    const system = body.system?.map((s) => s.text).join('\n') ?? ''
    if (isCheck(system) || isTitle(system)) {
      start(), think('Hm.'), text(isCheck(system) ? claudeVerdict : claudeTitle), end('end_turn')
      return
    }
    const texts = body.messages.map((m) => m.content.filter((c) => c.type === 'text').map((c) => c.text ?? '').join('\n'))
    const from = texts.findLastIndex((t) => t.includes('SCENARIO '))
    // Failed turns leave their question unanswered, so one message can hold several.
    const name = [...(texts[from] ?? '').matchAll(/SCENARIO (\S+)/g)].at(-1)?.[1] ?? ''
    const round = body.messages.slice(from + 1).filter((m) => m.role === 'assistant').length
    if (/^You compact/.test(system)) return start(), text('## Current state: summary of it all'), end('end_turn')
    if (name === 'toolong' && !texts.join().includes('<summary>')) return fail(400, 'invalid_request_error', 'prompt is too long: 1000001 tokens > 1000000 maximum')
    if (name === 'limited') return fail(429, 'rate_limit_error', 'This request would exceed your rate limit')
    if (name === 'busy') return fail(529, 'overloaded_error', 'Overloaded')
    if (name === 'forbidden') return fail(403, 'permission_error', 'Not in your region')
    start()
    if (name === 'busylater') return text('Half '), event({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }), void res.end()
    if (name === 'brokenoff') return text('Half '), tool('search_threads', '{"query":"x"}'), void res.end()
    if (name === 'refused') return text('I will '), end('refusal', { stop_details: { type: 'refusal', category: 'cyber', explanation: 'This looks like a request to break into a system.' } })
    if (name === 'slow') {
      slowStarted = true
      text('Working ')
      res.on('close', () => (slowClosed = true))
      return
    }
    if (name === 'cuttext') return text('A long story'), end('max_tokens')
    if (name === 'cutcall' && round === 0) return think('Two.'), tool('search_threads', '{"query":"whole"}'), tool('search_threads', '{"query":"cut'), end('max_tokens')
    if (name === 'cutonly') return text('Let me look.'), tool('search_threads', '{"que'), end('max_tokens')
    if (name === 'writes' && round === 0) {
      event({ type: 'content_block_start', index, content_block: { type: 'tool_use', id: 'toolu_w', name: 'python_run', input: {} } })
      const piece = (partial_json: string) => event({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json } })
      piece('{"descr')
      // Its line breaks and quotes are escaped, and an escape can be cut in two; \\\\n is not a line break.
      piece('iption":"Count \\u201cbelts\\u201d","code":"SECRET \\')
      piece('nSECRET \\\\n \\"description\\": \\nSECRET')
      setTimeout(() => (piece(' '), piece('"}'), event({ type: 'content_block_stop', index: index++ }), end('tool_use')), 400)
      return
    }
    if (name === 'tools' && round < 2) {
      think(`Round ${round} thought. `, 'More.')
      if (round === 0) text('Looking.'), tool('search_threads', '{"que', 'ry":"alpha"}'), tool('list_threads'), tool('search_threads', '{"query":"beta"}')
      else tool('search_threads', '{"query":"gamma"}')
      return end('tool_use')
    }
    if (name === 'spawn' && round === 0) return tool('spawn_agent', JSON.stringify({ name: 'helper', instruction: 'SCENARIO child' })), end('tool_use')
    if (name === 'fetch' && round === 0) return tool('web_fetch', JSON.stringify({ url: fetchUrl })), end('tool_use')
    think('Step 1. ', 'Step 2.')
    think('Another.')
    text('DONE ', name || 'nothing')
    end('end_turn')
  })
})

const [ollamaUrl, customUrl, anthropicUrl] = await Promise.all([listen(ollama), listen(custom), listen(anthropic)])

// --- the server, with an admin (user 1) and someone else (user 2) ----------------------------------------

const server = new Server({ OLLAMA_URL: ollamaUrl, OLLAMA_API_KEY: '', OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '', ANTHROPIC_URL: anthropicUrl, GITHUB_CLIENT_ID: 'x', GITHUB_CLIENT_SECRET: 'x', ADMIN_GITHUB_IDS: '1' })
const serverWithKey = (key: string) => ((server as unknown as { env: Record<string, string> }).env.ANTHROPIC_API_KEY = key)
process.env.DATA_DIR = server.data
const { database, encrypt, sha256 } = await import('../server/db.ts')
const now = Date.now()
const sids = [1, 2].map((id) => {
  const sid = randomBytes(24).toString('hex')
  database().prepare('INSERT INTO users (id, github_id, login, github_token, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, id, `check-${id}`, encrypt('none'), now, now)
  database().prepare('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(sha256(sid), id, now, now + 86400_000)
  return sid
})
await server.start()

const callAs = async (user: number, method: string, path: string, body?: unknown) =>
  fetch(`${server.origin}${path}`, { method, headers: { Cookie: `mvlos_sid=${sids[user - 1]}`, ...(await asPage(sids[user - 1])), 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
const api = async <T = Record<string, any>>(method: string, path: string, body?: unknown): Promise<T> => {
  const res = await callAs(1, method, path, body)
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`)
  return (await res.json()) as T
}
const settings = (value: Record<string, unknown>) => api('PUT', '/api/state/agents', { value: { replySuggestions: false, titleRefresh: false, ...value } })
type Model = { name: string; label?: string; provider?: string; contextLength: number | null; vision: boolean; thinking: boolean; efforts?: string[] }
type Saved = { role: string; content: string; thinking?: string; toolName?: string; checked?: string; toolCalls?: { name: string; arguments: Record<string, unknown> }[] }
type Ev = { type: string; error?: string; content?: string; thinking?: string; callId?: string; writing?: { tool: string; chars: number; lines: number; path?: string; description?: string } | null }
const newThread = async (body: Record<string, unknown>) => (await api<{ id: string }>('POST', '/api/agents/threads', { mode: 'quick', tools: [], ...body })).id
async function turn(id: string, scenario: string, attachments: unknown[] = []) {
  const at = calls.length
  const res = await callAs(1, 'POST', `/api/agents/threads/${id}/messages`, { text: `SCENARIO ${scenario}`, attachments })
  const text = await res.text()
  const events = res.ok ? text.split('\n').filter(Boolean).map((l) => JSON.parse(l) as Ev) : []
  const t = await api<{ thread: { contextTokens: number | null; title: string; suggestedReply: string | null }; messages: Saved[] }>('GET', `/api/agents/threads/${id}`)
  const mine = calls.slice(at).filter((c) => !isTitle(c.body.system?.[0].text ?? '') && !isCheck(c.body.system?.[0].text ?? ''))
  return { events, error: res.ok ? events.find((e) => e.type === 'error')?.error : text, calls: mine, ...t, last: t.messages.at(-1) }
}
const titled = async (id: string, want: string) => {
  let title = ''
  for (let i = 0; i < 60 && title !== want; i++) (title = (await api<{ thread: { title: string } }>('GET', `/api/agents/threads/${id}`)).thread.title), title === want || (await sleep(100))
  return title
}
const thinkingIn = (c: Call | undefined) => (c?.body.messages ?? []).flatMap((m) => m.content.filter((b) => b.type === 'thinking').map((b) => b.thinking))

try {
  // --- the key
  const none = await api<{ integrations: { claude: string | null } }>('GET', '/api/me')
  check('no key: /api/me says none, and there are no models', none.integrations.claude === null && (await api<Model[]>('GET', '/api/agents/models')).length === 0)
  const refused = await callAs(1, 'PUT', '/api/integrations/claude', { key: 'sk-ant-wrong' })
  check('a refused key is not saved', refused.status === 400 && /refused/.test(await refused.text()) && (await api<{ integrations: { claude: string | null } }>('GET', '/api/me')).integrations.claude === null)
  check('a key with spaces in it is not even tried', (await callAs(1, 'PUT', '/api/integrations/claude', { key: 'sk ant' })).status === 400)
  check('Test without a key says so', /No Claude API key/.test((await api<{ error: string }>('POST', '/api/integrations/claude/test', {})).error))
  const saved = await callAs(1, 'PUT', '/api/integrations/claude', { key: ` ${KEY} ` })
  const me = await callAs(1, 'GET', '/api/me').then((r) => r.text())
  check('a good key is saved, and never sent back', saved.ok && !(await saved.text()).includes(KEY) && !me.includes(KEY) && JSON.parse(me).integrations.claude === 'settings')
  const stored = database().prepare("SELECT secret FROM integrations WHERE user_id = 1 AND name = 'anthropic'").get() as { secret: string }
  check('it is stored encrypted', !stored.secret.includes(KEY))
  check('Test says it works', (await api<{ ok: boolean }>('POST', '/api/integrations/claude/test', {})).ok)
  check("it is not anyone else's", JSON.parse(await callAs(2, 'GET', '/api/me').then((r) => r.text())).integrations.claude === null)

  // --- models
  listed.length = 0
  const models = await api<Model[]>('GET', '/api/agents/models')
  const get = (id: string) => models.find((m) => m.name === `anthropic/${id}`)
  check(`every page of the list is read (${listed.length} asked for)`, models.length === 5 && listed.length === 3 && listed[1].includes('after_id=claude-sonnet-9'))
  const opus = get('claude-opus-9')
  check('name, window, vision and levels come from the list', opus?.label === 'Claude Opus 9' && opus.provider === 'anthropic' && opus.contextLength === 1_000_000 && opus.vision && opus.efforts?.join() === ALL.join())
  check('off is offered only where thinking can be turned off', get('claude-sonnet-9')?.efforts?.join() === 'off,low,medium,high,max')
  check('a budget model takes off, low, medium and high', get('claude-haiku-4-9')?.efforts?.join() === 'off,low,medium,high')
  check('a model that cannot see or think says so', get('claude-blind-1')?.vision === false && get('claude-blind-1')?.thinking === false && !get('claude-blind-1')?.efforts)
  check('one without capabilities still has a window and no thinking settings', get('claude-mystery-1')?.contextLength === 200_000 && !get('claude-mystery-1')?.efforts)
  check('a retired model is left out', !get('claude-gone-1'))
  const defaults = await api<Record<string, string>>('GET', '/api/agents/defaults')
  check('with only Claude: Quick on a Haiku, Deep on an Opus, nothing for titles and the check', defaults.quick === 'anthropic/claude-haiku-4-9' && defaults.deep === 'anthropic/claude-opus-9' && defaults.title === '' && defaults.check === '')

  // --- a second question that uses tools, in a thread with earlier answers and tool calls
  await settings({})
  for (const model of ['claude-opus-9', 'claude-haiku-4-9']) {
    const id = await newThread({ model: `anthropic/${model}`, tools: ['threads'], effort: 'medium' })
    const first = await turn(id, 'tools')
    const second = await turn(id, 'tools')
    check(`${model}: tools work in a second question too (${first.error ?? second.error ?? second.last?.content})`, !first.error && !second.error && second.last?.content === 'DONE tools' && second.calls.length === 3)
    check(`${model}: with that question's thinking sent back, not the first one's`, thinkingIn(second.calls[2]).join('|') === 'Round 0 thought. More.|Round 1 thought. More.')
  }

  // --- what it is writing while it writes a call
  await settings({})
  const w = await turn(await newThread({ model: 'anthropic/claude-opus-9' }), 'writes')
  const written = w.events.flatMap((e) => (e.type === 'delta' && e.writing ? [e.writing] : []))
  check(`a call being written is told: its tool, how much, what it is for (${w.error ?? JSON.stringify(written)})`, written[0]?.tool === 'python_run' && written[0].chars === 0 && written.some((x) => x.lines === 3 && x.description === 'Count “belts”') && !JSON.stringify(written).includes('SECRET'))

  // --- one turn
  const plain = await newThread({ model: 'anthropic/claude-opus-9' })
  const a = await turn(plain, 'text')
  const ask = a.calls[0]
  check(`a turn answers (${a.error ?? a.last?.content})`, a.last?.content === 'DONE text' && a.events.filter((e) => e.type === 'delta' && e.content).length === 2)
  check('the thinking streams and is kept, blocks apart', a.last?.thinking === 'Step 1. Step 2.\n\nAnother.')
  check('the request: model, key, version, system apart, streamed, no sampling', ask.body.model === 'claude-opus-9' && ask.key === KEY && ask.version === '2026-10-21' && ask.body.stream && !!ask.body.system?.[0].text && ask.body.max_tokens === 64_000 && ask.body.messages.every((m) => m.role !== 'system'))
  check('Quick thinks low, summarized, and a changed prefix drops blocks instead of failing', ask.body.output_config?.effort === 'low' && ask.body.thinking?.type === 'adaptive' && ask.body.thinking.display === 'summarized' && ask.body.thinking.block_binding?.prefix_mismatch_behavior === 'drop_block' && ask.beta === 'thinking-binding-controls-2026-08-01')
  check('the system prompt and the message are marked for the cache', !!ask.body.system?.at(-1)?.cache_control && !!ask.body.messages.at(-1)?.content.at(-1)?.cache_control)
  check('without an Ollama key or a title model, the question names the thread', /^SCENARIO text/i.test(a.thread.title))
  check('the context counts cached tokens too', a.thread.contextTokens === 1150)
  const stats = await api<{ turns: { calls: { stats: Record<string, unknown> }[] }[] }>('GET', `/api/agents/threads/${plain}/stats`)
  const s = stats.turns[0].calls[0].stats
  check('stats: input with cache reads and writes, cached, output, thinking', s.provider === 'anthropic' && s.input === 1000 && s.cached === 700 && s.output === 150 && s.reasoning === 50)
  const b = await turn(plain, 'picture', [{ name: 'dot.png', source: 'x', kind: 'image', mime: 'image/png', size: 68, data: PNG }])
  const image = b.calls[0].body.messages.at(-1)?.content.find((c) => c.type === 'image')
  check(`a picture goes as base64 with its type (${b.error ?? 'ok'})`, image?.source?.media_type === 'image/png' && image.source.data === PNG)
  check('the last answer goes back as text, without its thinking', b.calls[0].body.messages[1].content.map((c) => c.type).join() === 'text' && thinkingIn(b.calls[0]).length === 0)
  const small = await turn(await newThread({ model: 'anthropic/claude-blind-1' }), 'text')
  check("a reply is kept within the model's own limit, with no thinking settings it lacks", small.calls[0].body.max_tokens === 8_000 && !small.calls[0].body.thinking && !small.calls[0].body.output_config && !small.error)
  check('a model without capabilities answers too', (await turn(await newThread({ model: 'anthropic/claude-mystery-1' }), 'text')).last?.content === 'DONE text')
  const offThread = await turn(await newThread({ model: 'anthropic/claude-sonnet-9', effort: 'off' }), 'text')
  check('Off turns thinking off', offThread.calls[0].body.thinking?.type === 'disabled' && !offThread.calls[0].body.output_config && offThread.calls[0].beta === '' && !offThread.last?.thinking)

  // --- tools
  const tools = await newThread({ model: 'anthropic/claude-opus-9', tools: ['threads'] })
  const t = await turn(tools, 'tools')
  check(`a turn with parallel calls and two rounds of tools ends (${t.error ?? t.last?.content})`, t.last?.content === 'DONE tools' && t.calls.length === 3)
  const first = t.messages.find((m) => m.toolCalls?.length)
  check('three calls at once, their streamed arguments whole', first?.toolCalls?.map((c) => c.arguments.query ?? '-').join() === 'alpha,-,beta')
  const second = t.calls[1].body
  check('tools go with a schema, marked for the cache', !!second.tools?.length && second.tools.every((x) => x.input_schema.type === 'object') && !!second.tools.at(-1)?.cache_control && second.tool_choice?.type === 'auto')
  check('all results come back in one user message', second.messages.length === 3 && second.messages[2].content.filter((c) => c.type === 'tool_result').length === 3)
  check('the thinking goes back first in its message, unchanged', second.messages[1].content.map((c) => c.type).join() === 'thinking,text,tool_use,tool_use,tool_use' && thinkingIn(t.calls[1])[0] === 'Round 0 thought. More.')
  check('and that of both rounds in the third request', thinkingIn(t.calls[2]).join('|') === 'Round 0 thought. More.|Round 1 thought. More.')
  const next = await turn(tools, 'text')
  check('the next turn leaves it out', thinkingIn(next.calls[0]).length === 0 && !next.error)
  signatureTrouble = true
  const trouble = await turn(tools, 'tools')
  signatureTrouble = false
  check(`thinking that is refused is left out and the turn goes on (${trouble.error ?? 'ok'})`, trouble.last?.content === 'DONE tools' && trouble.calls.length === 5)

  const budget = await newThread({ model: 'anthropic/claude-haiku-4-9', tools: ['threads'], effort: 'high' })
  const h = await turn(budget, 'tools')
  check(`a budget model: tokens under the reply's limit, no effort (${h.calls[0].body.thinking?.budget_tokens} of ${h.calls[0].body.max_tokens})`, !h.error && h.calls[0].body.thinking?.type === 'enabled' && h.calls[0].body.thinking.budget_tokens === 15_000 && h.calls[0].body.max_tokens === 20_000 && !h.calls[0].body.output_config)
  check('it thinks on through the turn', h.calls.every((c) => c.body.thinking?.type === 'enabled') && thinkingIn(h.calls[2]).length === 2)
  // A turn stopped after its tools ran and gone on with after a restart: the blocks are gone.
  database().prepare("DELETE FROM agent_messages WHERE thread_id = ? AND id = (SELECT MAX(id) FROM agent_messages WHERE thread_id = ?)").run(budget, budget)
  database().prepare("DELETE FROM agent_messages WHERE thread_id = ? AND id = (SELECT MAX(id) FROM agent_messages WHERE thread_id = ?)").run(tools, tools)
  await server.stop()
  await server.start()
  const again = await turn(budget, 'text')
  check(`after a restart it goes on without thinking for that turn (${again.error ?? again.last?.content})`, again.last?.content === 'DONE text' && again.calls[0].body.thinking?.type === 'disabled' && thinkingIn(again.calls[0]).length === 0)
  const adaptive = await turn(tools, 'text')
  check('an adaptive model still thinks', adaptive.last?.content === 'DONE text' && adaptive.calls[0].body.thinking?.type === 'adaptive' && thinkingIn(adaptive.calls[0]).length === 0)

  // --- endings
  const odd = await newThread({ model: 'anthropic/claude-opus-9', tools: ['threads'] })
  const no = await turn(odd, 'refused')
  check(`a refusal says why (${no.error})`, /declined/.test(no.error ?? '') && /break into a system/.test(no.error ?? '') && no.calls.length === 1)
  const cut = await turn(odd, 'cuttext')
  check('a cut-off answer says it was cut off', /^A long story\n\n\(The reply was cut off/.test(cut.last?.content ?? ''))
  const cutCall = await turn(odd, 'cutcall')
  const ran = cutCall.messages.filter((m) => m.toolCalls?.length).at(-1)?.toolCalls
  check(`of two calls, the one cut off never runs (${cutCall.error ?? JSON.stringify(ran)})`, ran?.length === 1 && ran[0].arguments.query === 'whole' && cutCall.last?.content === 'DONE cutcall')
  const cutOnly = await turn(odd, 'cutonly')
  check('a cut-off call alone ends the turn with a note', !cutOnly.last?.toolCalls && /^Let me look\.\n\n\(The reply was cut off/.test(cutOnly.last?.content ?? '') && cutOnly.calls.length === 1)
  const broken = await turn(odd, 'brokenoff')
  check(`a stream that breaks off fails, and runs nothing (${broken.error})`, /broke off/.test(broken.error ?? '') && broken.calls.length === 1)
  for (const [name, says] of [['limited', /rate limit/], ['busy', /overloaded/], ['busylater', /overloaded/], ['forbidden', /Not in your region/]] as const) {
    const e = await turn(odd, name)
    check(`${name}: ${e.error}`, says.test(e.error ?? '') && e.calls.length === 1)
  }
  const long = await turn(odd, 'toolong')
  check(`too long: compacted and tried again (${long.error ?? long.last?.content})`, long.last?.content === 'DONE toolong' && long.messages.some((m) => m.role === 'compact'))

  const slow = await newThread({ model: 'anthropic/claude-opus-9' })
  const running = callAs(1, 'POST', `/api/agents/threads/${slow}/messages`, { text: 'SCENARIO slow' }).then((r) => r.text())
  await waitFor('a slow answer started', () => slowStarted, 8000)
  await api('POST', `/api/agents/threads/${slow}/stop`)
  await running
  await waitFor('Stop ends the request', () => slowClosed, 5000)

  // --- titles, replies and the safety check without an Ollama key
  const { endpoint } = await api<{ endpoint: { id: string } }>('POST', '/api/agents/custom-openai', { name: 'Home', url: `${customUrl}/v1`, customModels: [{ id: 'muse', efforts: ['low', 'medium', 'high'] }] })
  const muse = `custom/${endpoint.id}/muse`
  const lastFor = <T extends { messages: { content: unknown }[] }>(list: T[], is: (s: string) => boolean) => list.filter((c) => is(String(c.messages[0].content))).at(-1)
  const lastClaude = (is: (s: string) => boolean) => calls.filter((c) => is(c.body.system?.[0].text ?? '')).at(-1)?.body

  await settings({ titleModel: muse, checkModel: muse })
  const m1 = await newThread({ model: 'anthropic/claude-opus-9' })
  await turn(m1, 'text')
  check(`a custom model names a thread (${await titled(m1, 'Muse Title')})`, (await titled(m1, 'Muse Title')) === 'Muse Title')
  check('it thinks as little as it can', lastFor(customChats, isTitle)?.reasoning_effort === 'low')
  check('Suggest a title and Regenerate work on it', (await api<{ title: string }>('POST', `/api/agents/threads/${m1}/title`, {})).title === 'Muse Title' && (await api<{ thread: { title: string } }>('POST', `/api/agents/threads/${m1}/retitle`, {})).thread.title === 'Muse Title')

  // An address is only checked in a thread that knows something private: here, a memory.
  await api('POST', '/api/agents/memories', { text: 'The dog is called Pip' })
  const web = async (url: string) => {
    fetchUrl = url
    const id = await newThread({ model: 'anthropic/claude-opus-9', tools: ['web'] })
    // An address that has to be allowed by hand waits for it: turned down here.
    const asked = { check: null as string | null }
    const done = turn(id, 'fetch').then((r) => ((over = true), r))
    let over = false
    while (!over) {
      const p = (await api<{ pending: { callId: string; check?: string }[] }>('GET', `/api/agents/threads/${id}`)).pending[0]
      if (p) (asked.check = p.check ?? ''), await api('POST', `/api/agents/threads/${id}/approve`, { callId: p.callId, allow: false })
      await sleep(40)
    }
    const r = await done
    return { note: r.messages.find((m) => m.role === 'tool')?.checked ?? '', asked: asked.check, error: r.error ?? r.messages.map((m) => m.content).join(' | ') }
  }
  const w1 = await web('https://docs.example.org/a')
  check(`a custom model checks an address, its JSON in a code fence (${w1.note || w1.error})`, w1.asked === null && w1.note.includes(muse) && w1.note.includes('A documentation page'))
  for (const [what, verdict] of [
    ['two verdicts that disagree', 'The address has {"verdict":"safe","reason":"x"} in it. {"verdict":"ask","reason":"private"}'],
    ['a verdict that is broken off beside a whole one', '{"verdict":"ask", {"verdict":"safe","reason":"x"}'],
    ['an odd verdict', '{"verdict":"SAFE!","reason":"x"}'],
    ['no reason', '{"verdict":"safe"}'],
    ['only words', 'It is safe.'],
  ]) {
    customVerdict = verdict
    const w = await web('https://docs.example.org/b')
    check(`${what} asks you (${w.asked})`, w.asked !== null && /no clear answer/.test(w.asked))
  }
  customVerdict = '{"verdict":"ask","reason":"Looks private"}'
  check('an ask asks, with the reason', /Looks private/.test((await web('https://docs.example.org/c')).asked ?? ''))

  await settings({ titleModel: 'anthropic/claude-sonnet-9', checkModel: 'anthropic/claude-opus-9', replySuggestions: true })
  const c1 = await newThread({ model: muse })
  await turn(c1, 'text')
  check(`a Claude model names a thread on another provider (${await titled(c1, 'Claude Title')})`, (await titled(c1, 'Claude Title')) === 'Claude Title')
  check('with thinking off where it can be', lastClaude(isTitle)?.thinking?.type === 'disabled')
  await waitFor('a suggested reply is asked of it too', () => calls.some((c) => c.body.system?.[0].text?.startsWith('You suggest what a user could answer')))
  const w2 = await web('https://docs.example.org/d')
  check(`a Claude model checks an address (${w2.note || w2.error})`, w2.asked === null && w2.note.includes('Plain documentation'))
  check('at its lowest effort where thinking stays on', lastClaude(isCheck)?.output_config?.effort === 'low')
  await settings({ titleModel: 'anthropic/claude-sonnet-9', checkModel: 'anthropic/claude-opus-9', titleEffort: 'max', checkEffort: 'high' })
  await api('POST', `/api/agents/threads/${c1}/title`, {})
  await web('https://docs.example.org/e')
  check('or at the effort set for each', lastClaude(isTitle)?.output_config?.effort === 'max' && lastClaude(isCheck)?.output_config?.effort === 'high')
  await settings({ titleModel: muse, titleEffort: 'max' })
  await api('POST', `/api/agents/threads/${c1}/title`, {})
  check('a level a custom model lacks goes to the nearest', lastFor(customChats, isTitle)?.reasoning_effort === 'high')
  await settings({ titleModel: 'openai/gpt-5.5', checkModel: 'chatgpt/gpt-5.5' })
  const f1 = await turn(await newThread({ model: 'anthropic/claude-opus-9' }), 'text')
  check('a title model whose provider is gone never fails a turn', !f1.error && f1.last?.content === 'DONE text')
  check('and asking for a title says what to do', /Pick a model for thread titles/.test(await callAs(1, 'POST', `/api/agents/threads/${c1}/title`, {}).then((r) => r.text())))

  // --- default efforts
  const efforts = async (id: string) => (await turn(id, 'text')).calls[0]?.body.output_config?.effort
  const quick = await newThread({ model: 'anthropic/claude-opus-9' })
  const deep = await newThread({ model: 'anthropic/claude-opus-9', mode: 'deep' })
  await settings({})
  check('Claude: Quick low, Deep high as they come', (await efforts(quick)) === 'low' && (await efforts(deep)) === 'high')
  await settings({ quickEffort: 'medium', deepEffort: 'max' })
  check('the settings count for threads that were there already', (await efforts(quick)) === 'medium' && (await efforts(deep)) === 'max')
  await api('PATCH', `/api/agents/threads/${quick}`, { effort: 'xhigh' })
  check("a thread's own pick wins", (await efforts(quick)) === 'xhigh')
  const sent = (scenario: string) => calls.filter((c) => JSON.stringify(c.body.messages[0]).includes(`SCENARIO ${scenario}`))
  await turn(await newThread({ model: 'anthropic/claude-opus-9', mode: 'deep', effort: 'low', tools: ['threads'] }), 'spawn')
  await waitFor('a subagent runs', () => sent('child').length > 0, 8000)
  check('a subagent follows its mode', sent('child')[0].body.output_config?.effort === 'max')
  const task = await api<{ id: string }>('POST', '/api/agents/tasks', { spec: { title: 'Job', instruction: 'SCENARIO job', schedule: { kind: 'once', at: null }, timezone: 'UTC', model: 'anthropic/claude-opus-9' } })
  if (!sent('job').length) await callAs(1, 'POST', `/api/agents/tasks/${task.id}/run`, {})
  await waitFor('a task runs', () => sent('job').length > 0, 8000)
  check('a background task thinks as Deep research does', sent('job')[0].body.output_config?.effort === 'max')
  await settings({ quickEffort: 'nonsense', deepEffort: 7 })
  check('a setting that is no effort counts as none', (await efforts(deep)) === 'high')
  const museThread = await newThread({ model: muse })
  await settings({ quickEffort: 'max' })
  await turn(museThread, 'text')
  check('custom: the setting, at the nearest level it has', customChats.at(-1)?.reasoning_effort === 'high')
  await settings({})
  await turn(museThread, 'text')
  check('custom: low without one', customChats.at(-1)?.reasoning_effort === 'low')

  await api('PUT', '/api/integrations/ollama', { key: 'k' })
  const glm = await newThread({ model: 'glm-5.3-flash' })
  const oss = await newThread({ model: 'gpt-oss:120b', mode: 'deep' })
  const think = async (id: string) => (await turn(id, 'text'), ollamaChats.filter((c) => c.messages.at(-1)?.content.includes('SCENARIO') && !isTitle(c.messages[0].content)).at(-1)?.think)
  check('Ollama: on, and high for a deep gpt-oss, as they come', (await think(glm)) === true && (await think(oss)) === 'high')
  await settings({ quickEffort: 'off', deepEffort: 'medium' })
  check('Ollama: the settings', (await think(glm)) === false && (await think(oss)) === 'medium')
  await settings({})
  await api('POST', `/api/agents/threads/${glm}/title`, {})
  const t0 = lastFor(ollamaChats, isTitle)
  check('Ollama titles as before: the quick model, no thinking, held to a schema and a short answer', t0?.model === 'glm-5.3-flash' && t0.think === false && !!t0.format && t0.options?.num_predict === 60)
  await settings({ titleEffort: 'on' })
  await api('POST', `/api/agents/threads/${glm}/title`, {})
  const t1 = lastFor(ollamaChats, isTitle)
  check('asked to think, they get room for it', t1?.think === true && t1.options!.num_predict! > 1000)
  await settings({ titleModel: 'openai/gpt-5.5' })
  check('a title model whose provider is gone falls back to the automatic one', (await api<{ title: string }>('POST', `/api/agents/threads/${glm}/title`, {})).title === 'Ollama Title')

  // --- removing the key
  slowStarted = slowClosed = false
  const ending = callAs(1, 'POST', `/api/agents/threads/${slow}/messages`, { text: 'SCENARIO slow' }).then((r) => r.text())
  await waitFor('another slow answer started', () => slowStarted, 8000)
  await api('DELETE', '/api/integrations/claude')
  const ended = await ending
  check('removing the key ends a running call', /API key changed|account changed/.test(ended))
  await waitFor('and its request', () => slowClosed, 5000)
  check('its models are gone at once', !(await api<Model[]>('GET', '/api/agents/models')).some((m) => m.provider === 'anthropic'))
  const gone = await callAs(1, 'POST', `/api/agents/threads/${plain}/messages`, { text: 'SCENARIO text' })
  const goneText = await gone.text()
  check('a thread on one says to add a key', /Claude \(Anthropic\) API key/.test(goneText))
  await server.stop()
  serverWithKey(SERVER_KEY)
  await server.start()
  check("the server's own key is the admin's only", JSON.parse(await callAs(1, 'GET', '/api/me').then((r) => r.text())).integrations.claude === 'server' && JSON.parse(await callAs(2, 'GET', '/api/me').then((r) => r.text())).integrations.claude === null)
  check('and answers', (await turn(plain, 'text')).calls[0]?.key === SERVER_KEY)
  check('no key in the log', !server.log.includes(KEY) && !server.log.includes(SERVER_KEY))
} catch (e) {
  check(`ran to the end (${(e as Error).stack})`, false)
  console.error(server.log.slice(-3000))
} finally {
  await server.dispose()
  for (const s of [ollama, custom, anthropic]) s.closeAllConnections(), s.close()
}
finish()
