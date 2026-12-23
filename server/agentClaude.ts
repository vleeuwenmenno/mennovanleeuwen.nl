import { createHash } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { serverKey, type User } from './auth.ts'
import { database, decrypt, encrypt, onUserGone } from './db.ts'
import { HttpError, json, readJson } from './http.ts'
import { brokeOff, networkError, retryAfterMs, unreachableStatus, unreachableText, UnreachableError } from './agentUnreachable.ts'
import { privateFetch as fetch, privateRequestAuthority, withProviderLifetime } from './privateRequest.ts'
import { claudeStats, meter, type CallStats, type ClaudeUsage } from './agentStats.ts'
import { refreshPrices } from './agentPrices.ts'
import { charge } from './agentSpend.ts'
import { callWriting, type ReplyDelta } from './agentCallWriting.ts'
import type { Effort, ProviderModel } from './agentChatGPT.ts'
import { effortFor } from '../src/data/agentModelNames.ts'

// Anthropic's Claude models as a chat provider for the Agents app (server/agents.ts), with the
// account's own API key: model ids `anthropic/<id>`. Admins may fall back to ANTHROPIC_API_KEY on the
// server. The key is stored encrypted, checked with the (free) model list, and never sent back.
//
// Plain HTTP rather than Anthropic's SDK: the server has no npm packages but tldts, and every
// provider call goes through privateFetch, which holds it to the request and account it is for.
//
// What a model can do (its window, longest reply, vision, thinking types, effort levels) comes from
// GET /v1/models, so new models need no change here. Replies stream from POST /v1/messages and come
// back in the shape Ollama's chat gives. ANTHROPIC_URL points at a stand-in for tests.

const URL_BASE = () => (process.env.ANTHROPIC_URL || 'https://api.anthropic.com').replace(/\/+$/, '')
const API_VERSION = '2026-10-21'
/** Lets a request say what happens to thinking blocks whose conversation changed since (see `binding`). */
const BINDING_BETA = 'thinking-binding-controls-2026-08-01'
const NAME = 'anthropic'
const PREFIX = 'anthropic/'
const WHO = 'Claude'
const WHERE = 'Settings → Agents → Providers'

/** Tokens a reply may take at most (thinking included), within the model's own limit. */
const MAX_TOKENS = 64_000
/** For models that take a thinking budget rather than an effort (Haiku 4.5 and older). */
const BUDGETS: Partial<Record<Effort, number>> = { low: 4_096, medium: 12_000, high: 24_000 }
const MIN_BUDGET = 1_024

type ToolCall = { name: string; arguments: Record<string, unknown> }
type ChatMessage = { role: string; content: string; thinking?: string; tool_calls?: { function: ToolCall }[]; tool_name?: string; images?: string[] }
type ToolDef = { type: 'function'; function: { name: string; description: string; parameters: unknown } }
type Reply = { content: string; thinking: string; calls: ToolCall[]; used: number | null; stats?: CallStats }

// --- the key -------------------------------------------------------------------------------------

function savedKey(user: Pick<User, 'id'>): string | null {
  const row = database().prepare('SELECT secret FROM integrations WHERE user_id = ? AND name = ?').get(user.id, NAME) as { secret: string } | undefined
  if (!row) return null
  try {
    const { key } = JSON.parse(decrypt(row.secret)) as { key?: unknown }
    return typeof key === 'string' && key ? key : null
  } catch {
    return null
  }
}
const keyOf = (user: User): string | null => savedKey(user) ?? serverKey(user, 'ANTHROPIC_API_KEY')

/** Where the key comes from, for Settings: saved there, or (admins only) the server's environment. */
export const claudeSource = (user: User): 'settings' | 'server' | null => (savedKey(user) ? 'settings' : serverKey(user, 'ANTHROPIC_API_KEY') ? 'server' : null)
export const claudeReady = (user: User) => !!keyOf(user)

const headersOf = (key: string): Record<string, string> => ({ 'x-api-key': key, 'anthropic-version': API_VERSION })

/** Asks Anthropic whether a key works (its model list, which costs nothing): null when it does, else why not. */
async function keyProblem(key: string): Promise<{ refused: boolean; error: string } | null> {
  const res = await fetch(`${URL_BASE()}/v1/models?limit=1`, { headers: headersOf(key), signal: AbortSignal.timeout(10_000) }).catch(() => null)
  if (!res) return { refused: false, error: 'Anthropic did not answer' }
  await res.body?.cancel()
  if (res.status === 401 || res.status === 403) return { refused: true, error: 'Anthropic refused that key' }
  return res.ok ? null : { refused: false, error: `Anthropic answered ${res.status}` }
}

async function setKey(user: User, body: { key?: unknown }) {
  const key = typeof body.key === 'string' ? body.key.trim() : ''
  if (!key || key.length > 400 || !/^[\x21-\x7e]+$/.test(key)) throw new HttpError(400, 'Paste a Claude (Anthropic) API key')
  const problem = await keyProblem(key)
  if (problem) throw new HttpError(problem.refused ? 400 : 502, problem.error)
  database()
    .prepare('INSERT INTO integrations (user_id, name, secret, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (user_id, name) DO UPDATE SET secret = excluded.secret')
    .run(user.id, NAME, encrypt(JSON.stringify({ key })), Date.now())
  invalidate(user.id)
}

function removeKey(user: User) {
  database().prepare('DELETE FROM integrations WHERE user_id = ? AND name = ?').run(user.id, NAME)
  invalidate(user.id)
}

/** The key's version per account: it moves when the key does, which ends calls still running on the old one. */
const versions = new Map<number, number>()
const versionOf = (id: number) => versions.get(id) ?? 0
const changed = new Set<(id: number) => void>()
function onChanged(fn: (id: number) => void) {
  changed.add(fn)
  return () => void changed.delete(fn)
}
function invalidate(id: number) {
  versions.set(id, versionOf(id) + 1)
  modelCache.delete(id)
  forgetThinking(id)
  for (const fn of changed) fn(id)
}
onUserGone((id) => invalidate(id))
function assertVersion(user: User, version: number) {
  if (versionOf(user.id) !== version || !database().prepare('SELECT 1 FROM users WHERE id=? AND banned_at IS NULL').get(user.id)) throw new HttpError(409, 'The Claude API key changed while this was running: try again')
}

// --- models --------------------------------------------------------------------------------------

type Supported = { supported?: unknown } | null
type RawModel = {
  id?: unknown
  display_name?: unknown
  lifecycle?: unknown
  max_input_tokens?: unknown
  max_tokens?: unknown
  capabilities?: { image_input?: Supported; thinking?: { types?: Record<string, Supported> }; effort?: Record<string, unknown> } | null
}
/**
 * How a model thinks: `adaptive` (by effort), `budget` (a number of tokens), or null (unknown or not
 * at all: nothing about thinking is sent). `off` is the setting that turns it off, when it has one.
 */
type ClaudeModel = ProviderModel & { maxTokens: number; think: 'adaptive' | 'budget' | null; off: 'disabled' | 'between_tools' | null; levels: Effort[] }

const yes = (c: unknown) => (c as Supported)?.supported === true
const tokenCount = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : null)
const LEVELS: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max']

/** What is used for a model whose list entry says nothing: every Claude model takes at least this. */
const unknownModel = (id: string): ClaudeModel => ({ name: PREFIX + id, thinking: false, vision: true, contextLength: 200_000, provider: 'anthropic', maxTokens: 32_000, think: null, off: null, levels: [] })

function toModel(raw: RawModel): ClaudeModel | null {
  if (typeof raw?.id !== 'string' || !/^[\w.:@-]{1,120}$/.test(raw.id) || raw.lifecycle === 'retired') return null
  const base = unknownModel(raw.id)
  const caps = raw.capabilities
  const types = caps?.thinking?.types ?? {}
  const think = yes(types.adaptive) ? 'adaptive' : yes(types.enabled) ? 'budget' : null
  const off = !think ? null : yes(types.disabled) ? 'disabled' : yes(types.between_tools) ? 'between_tools' : null
  const levels = LEVELS.filter((l) => yes(caps?.effort?.[l]))
  // Off first, then the levels; an adaptive thinker without levels is only off or on.
  const own: Effort[] = think === 'budget' ? ['low', 'medium', 'high'] : think ? (levels.length ? levels : off ? ['on'] : []) : []
  const efforts: Effort[] = [...(off ? (['off'] as const) : []), ...own]
  return {
    ...base,
    ...(typeof raw.display_name === 'string' && raw.display_name.trim() ? { label: raw.display_name.trim().slice(0, 60) } : {}),
    thinking: !!think,
    vision: caps?.image_input ? yes(caps.image_input) : base.vision,
    contextLength: tokenCount(raw.max_input_tokens) ?? base.contextLength,
    maxTokens: tokenCount(raw.max_tokens) ?? base.maxTokens,
    think,
    off,
    levels,
    ...(efforts.length ? { efforts } : {}),
  }
}

const modelCache = new Map<number, { at: number; pending: boolean; authority: object | undefined; value: Promise<ClaudeModel[]> }>()
const MODELS_TTL = 30 * 60_000

/** Every page of the account's model list, newest first as Anthropic lists them. */
async function fetchModels(key: string): Promise<ClaudeModel[]> {
  const out: ClaudeModel[] = []
  let after = ''
  // The cap only stops a server that never says it is done.
  for (let page = 0; page < 20; page++) {
    const res = await fetch(`${URL_BASE()}/v1/models?limit=100${after ? `&after_id=${encodeURIComponent(after)}` : ''}`, { headers: headersOf(key), signal: AbortSignal.timeout(10_000) })
    if (!res.ok) {
      await res.body?.cancel()
      throw new HttpError(502, `Anthropic answered ${res.status} for the model list`)
    }
    const body = (await res.json()) as { data?: RawModel[]; has_more?: boolean; last_id?: string | null }
    for (const raw of Array.isArray(body.data) ? body.data : []) {
      const m = toModel(raw)
      if (m && !out.some((x) => x.name === m.name)) out.push(m)
    }
    if (!body.has_more || !body.last_id || body.last_id === after) break
    after = body.last_id
  }
  return out
}

function listModels(user: User): Promise<ClaudeModel[]> {
  const key = keyOf(user)
  if (!key) return Promise.resolve([])
  const hit = modelCache.get(user.id)
  if (hit && Date.now() - hit.at < MODELS_TTL && (!hit.pending || hit.authority === privateRequestAuthority())) return hit.value
  const entry = { at: Date.now(), pending: true, authority: privateRequestAuthority(), value: fetchModels(key) }
  entry.value.then(
    () => { entry.pending = false },
    () => { if (modelCache.get(user.id) === entry) modelCache.delete(user.id) },
  )
  modelCache.set(user.id, entry)
  return entry.value
}

/** The Claude models this account can chat with: none without a key or when Anthropic does not answer. Never throws. */
export async function claudeModels(user: User): Promise<ProviderModel[]> {
  const list = await listModels(user).catch(() => [] as ClaudeModel[])
  return list.map(({ maxTokens: _m, think: _t, off: _o, levels: _l, ...m }) => m)
}

/** The Claude model an account with only a Claude key starts with: a small one for quick, a strong one for deep. */
export function usualClaude(list: ProviderModel[], mode: 'quick' | 'deep'): string | undefined {
  const lines = mode === 'deep' ? ['opus', 'sonnet'] : ['haiku', 'sonnet']
  return (lines.map((l) => list.find((m) => m.name.includes(l))).find(Boolean) ?? list[0])?.name
}

// --- the conversation -----------------------------------------------------------------------------

type Block = Record<string, unknown> & { type: string }
type Message = { role: 'user' | 'assistant'; content: Block[] }
type Assistant = Message & { reply: { content: string; calls: ToolCall[] } }

const CUT_SHORT = '{"error":"No result: the turn was cut short"}'
/** Anthropic refuses a text block with nothing (or only spaces) in it. */
const textBlock = (text: string): Block[] => (text.trim() ? [{ type: 'text', text }] : [])
const toolName = (name: string) => name.replace(/[^\w-]/g, '_').slice(0, 128) || 'tool'

function imageBlock(data: string): Block {
  const media_type = data.startsWith('/9j/') ? 'image/jpeg' : data.startsWith('R0lG') ? 'image/gif' : data.startsWith('UklGR') ? 'image/webp' : 'image/png'
  return { type: 'image', source: { type: 'base64', media_type, data } }
}

/**
 * Ollama-style messages as Anthropic's: the system text apart, and user and assistant messages in
 * turn. Our tool results carry no call id, so each call gets one here and the results that follow
 * take them by name, else in order. All results of a reply go in one user message, before anything
 * else in it; a call left without one (a turn cut short) gets an error, and a result whose call is
 * gone becomes a note. `stable` is how many messages and blocks come before the last source message:
 * that one may be a note for this round only, so the cache is also marked in front of it.
 */
export function claudeMessages(messages: ChatMessage[]): { system: string; messages: Message[]; stable: { message: number; block: number } | null } {
  const system: string[] = []
  const out: Message[] = []
  let open: { id: string; name: string }[] = []
  // The user message being put together: results first, then what else was said.
  let results: Block[] = []
  let rest: Block[] = []
  let stable: { message: number; block: number } | null = null
  const flushUser = () => {
    for (const c of open) results.push({ type: 'tool_result', tool_use_id: c.id, content: CUT_SHORT, is_error: true })
    open = []
    if (results.length || rest.length) out.push({ role: 'user', content: [...results, ...rest] })
    results = []
    rest = []
  }
  messages.forEach((m, i) => {
    if (m.role === 'system') return void (m.content.trim() && system.push(m.content))
    if (i === messages.length - 1 && m.role !== 'assistant' && m.role !== 'tool') {
      if (results.length || rest.length) stable = { message: out.length, block: results.length + rest.length + open.length - 1 }
      else if (out.length) stable = { message: out.length - 1, block: out[out.length - 1].content.length - 1 }
    }
    if (m.role === 'tool') {
      const named = open.findIndex((c) => c.name === m.tool_name)
      const call = open.splice(Math.max(0, named), 1)[0]
      if (call) results.push({ type: 'tool_result', tool_use_id: call.id, content: m.content.trim() ? m.content : '(no output)' })
      else rest.push(...textBlock(`(A tool result for ${m.tool_name || 'a tool'}, from earlier.)\n${m.content}`))
      return
    }
    if (m.role === 'assistant') {
      const calls = (m.tool_calls ?? []).map((c) => c.function)
      if (!m.content.trim() && !calls.length) return
      flushUser()
      // The first message has to be the user's.
      if (!out.length) out.push({ role: 'user', content: textBlock('(The conversation starts with your own message.)') })
      open = calls.map((c, j) => ({ id: `call_${i}_${j}`, name: c.name }))
      const message: Assistant = {
        role: 'assistant',
        content: [...textBlock(m.content), ...calls.map((c, j) => ({ type: 'tool_use', id: `call_${i}_${j}`, name: toolName(c.name), input: c.arguments ?? {} }))],
        reply: { content: m.content, calls },
      }
      out.push(message)
      return
    }
    rest.push(...textBlock(m.content), ...(m.images ?? []).map(imageBlock))
  })
  flushUser()
  // Never empty, and never ending on Claude's own message, which it refuses.
  if (out.at(-1)?.role !== 'user') out.push({ role: 'user', content: textBlock('Continue.') })
  return { system: system.join('\n\n'), messages: out, stable }
}

// --- thinking, sent back during a turn --------------------------------------------------------------
//
// Between tool calls Claude goes on from its own thinking, when the blocks it came in are sent back
// unchanged. They are signed and opaque, and the thread's database keeps only their readable text, so
// the blocks themselves are held here, in memory: per account, thread and model, under a hash of the
// replies of the turn up to and including the one they belong to. A turn's blocks go back all
// together or not at all (leaving some out is refused). After a restart, or on another model, they
// are simply not there and the turn goes on without them.

/** A reply's blocks in order: a thinking block as it came, or where the text or a call goes. */
type Layout = (Block | { at: 'text'; text: string } | { at: 'call'; index: number })[]
const kept = new Map<string, { layout: Layout; size: number }>()
let keptBytes = 0
const KEEP_BYTES = 32 * 1024 * 1024
const KEEP_REPLIES = 2_000

function dropThinking(key: string) {
  keptBytes -= kept.get(key)?.size ?? 0
  kept.delete(key)
}
function keepThinking(key: string, layout: Layout) {
  dropThinking(key)
  const size = JSON.stringify(layout).length + key.length
  kept.set(key, { layout, size })
  keptBytes += size
  for (const oldest of kept.keys()) {
    if (keptBytes <= KEEP_BYTES && kept.size <= KEEP_REPLIES) break
    dropThinking(oldest)
  }
}
function forgetThinking(user: number) {
  for (const key of kept.keys()) if (key.startsWith(`${user}:`)) dropThinking(key)
}

const isThinking = (b: Layout[number]): b is Block => 'type' in b
const nextHash = (hash: string, reply: { content: string; calls: ToolCall[] }) =>
  createHash('sha256').update(JSON.stringify([hash, reply.content, reply.calls.map((c) => [c.name, c.arguments ?? {}])])).digest('hex')

/** The replies of the turn in progress: those since the last user message that carries no tool results. */
function turnReplies(messages: Message[]): Assistant[] {
  const start = messages.map((m) => m.role === 'user' && !m.content.some((b) => b.type === 'tool_result')).lastIndexOf(true)
  return messages.slice(start + 1).filter((m): m is Assistant => m.role === 'assistant')
}

/** The kept blocks of every reply in the turn, or null when any is missing. `hash` is where the next reply's goes. */
function turnThinking(scope: string | null, replies: Assistant[]): { hash: string; layouts: Layout[] | null } {
  let hash = ''
  let layouts: Layout[] | null = scope ? [] : null
  for (const r of replies) {
    hash = nextHash(hash, r.reply)
    const hit = scope ? kept.get(scope + hash) : undefined
    if (hit && layouts) layouts.push(hit.layout)
    else layouts = null
  }
  return { hash, layouts }
}

/** The messages with the turn's thinking blocks back where they were. */
function withThinking(messages: Message[], replies: Assistant[], layouts: Layout[]): Message[] {
  return messages.map((m) => {
    const layout = layouts[replies.indexOf(m as Assistant)]
    // Never `m` itself: it carries our own `reply`, which Anthropic refuses as an extra field.
    if (!layout?.some(isThinking)) return { role: m.role, content: m.content }
    const calls = m.content.filter((b) => b.type === 'tool_use')
    return { role: m.role, content: layout.flatMap((b) => (isThinking(b) ? [b] : b.at === 'text' ? textBlock(b.text) : [calls[b.index]])) }
  })
}

// --- the request ----------------------------------------------------------------------------------

const TOO_LONG = /prompt is too long|input length|too long for|exceeds?.{0,40}context|context (window|limit|length)|too many (input )?tokens/i

/** An error from Anthropic, worded for the window; a too-long one so the turn compacts (tooLong in agents.ts). */
function failure(status: number, type: string, text: string, retryAfter?: number): HttpError {
  const message = text.replace(/\s+/g, ' ').trim().slice(0, 300)
  const said = message ? `: ${message}` : ''
  if (type === 'request_too_large' || status === 413 || ((status === 400 || type === 'invalid_request_error') && TOO_LONG.test(message))) return new HttpError(502, `${WHO}: the conversation is too long for the model's context window${message ? ` (${message})` : ''}`)
  if (type === 'authentication_error' || status === 401) return new HttpError(409, `Anthropic refused the API key: set it again in ${WHERE}`)
  if (type === 'permission_error' || status === 403) return new HttpError(409, `Anthropic refused the request${said}`)
  if (type === 'billing_error' || status === 402) return new HttpError(409, `Anthropic says there is a problem with the account's billing${said}`)
  if (type === 'rate_limit_error' || status === 429) return new UnreachableError(429, message ? `${WHO}: ${message}` : 'Anthropic says the usage limit is reached for now', 'rate', retryAfter)
  if (type === 'overloaded_error' || status === 529) return new UnreachableError(503, `${WHO} is overloaded right now: try again in a moment`, 'overloaded')
  if (type === 'not_found_error' && /model/i.test(message)) return new UnreachableError(400, `${WHO}${said}`, 'missing')
  // Not a 502: that status with wording like "exceeds the maximum" would read as too long.
  if (status === 400 || status === 404 || type === 'invalid_request_error' || type === 'not_found_error') return new HttpError(400, `${WHO}${said || ' refused the request'}`)
  const last = message ? `${WHO}: ${message}` : `Anthropic answered ${status}`
  // An error inside a stream that began well has no status of its own.
  return (status >= 500 || type === 'api_error' ? unreachableStatus(Math.max(status, 500), '', last) : unreachableText(`${type} ${message}`, last)) ?? new HttpError(502, last)
}

function failureOf(status: number, text: string, retryAfter?: number): { type: string; message: string; error: HttpError } {
  let type = ''
  let message = ''
  try {
    const body = JSON.parse(text) as { error?: { type?: unknown; message?: unknown } }
    type = String(body.error?.type ?? '')
    message = String(body.error?.message ?? '')
  } catch {
    message = text.slice(0, 200)
  }
  return { type, message, error: failure(status, type, message, retryAfter) }
}

type StreamEvent = {
  type?: string
  index?: number
  message?: { usage?: ClaudeUsage }
  content_block?: Block
  delta?: { type?: string; text?: string; thinking?: string; signature?: string; partial_json?: string; stop_reason?: string | null; stop_details?: { category?: string | null; explanation?: string | null } | null }
  usage?: ClaudeUsage
  error?: { type?: string; message?: string }
}

const CUT_OFF = "(The reply was cut off here: it reached the model's output limit.)"

/** Reads a message stream: text and thinking go out as they come, calls and usage at the end. */
async function readStream(res: Response, model: string, onDelta: (d: ReplyDelta) => void, timer: ReturnType<typeof meter>, seen: { usage: ClaudeUsage | null }): Promise<Reply & { layout: Layout | null }> {
  const blocks = new Map<number, { block: Block; json: string; done: boolean }>()
  let content = ''
  let thinking = ''
  let thinkingBlock = -1
  let usage: ClaudeUsage | null = null
  let stop: string | null = null
  let details: NonNullable<StreamEvent['delta']>['stop_details'] = null
  const say = (text: string) => ((content += text), onDelta({ content: text }))
  const writing = callWriting(onDelta)
  const take = (e: StreamEvent) => {
    const at = e.index ?? 0
    switch (e.type) {
      case 'message_start':
        usage = seen.usage = { ...e.message?.usage }
        break
      case 'content_block_start':
        if (!e.content_block) break
        blocks.set(at, { block: { ...e.content_block }, json: '', done: false })
        if (e.content_block.type === 'tool_use') timer.first(), writing(at, String(e.content_block.name ?? ''))
        break
      case 'content_block_delta': {
        const b = blocks.get(at)
        const d = e.delta
        if (!b || !d) break
        if (d.type === 'text_delta' && d.text) {
          timer.first()
          b.block.text = `${(b.block.text as string | undefined) ?? ''}${d.text}`
          say(d.text)
        } else if (d.type === 'thinking_delta' && d.thinking) {
          timer.first()
          b.block.thinking = `${(b.block.thinking as string | undefined) ?? ''}${d.thinking}`
          // Another block of thinking starts on a line of its own.
          const text = thinking && thinkingBlock !== at ? `\n\n${d.thinking}` : d.thinking
          thinkingBlock = at
          thinking += text
          onDelta({ thinking: text })
        } else if (d.type === 'signature_delta' && d.signature) b.block.signature = `${(b.block.signature as string | undefined) ?? ''}${d.signature}`
        else if (d.type === 'input_json_delta') {
          timer.first()
          b.json += d.partial_json ?? ''
          if (b.block.type === 'tool_use') writing(at, String(b.block.name ?? ''), d.partial_json)
        }
        break
      }
      case 'content_block_stop': {
        const b = blocks.get(at)
        if (b) b.done = true
        break
      }
      case 'message_delta':
        if (e.delta?.stop_reason) stop = e.delta.stop_reason
        if (e.delta?.stop_details) details = e.delta.stop_details
        // Counts are totals so far; one left out (or null) keeps what message_start said.
        usage = seen.usage = { ...usage, ...Object.fromEntries(Object.entries(e.usage ?? {}).filter(([, v]) => v !== null && v !== undefined)) }
        break
      case 'error':
        throw failure(0, e.error?.type ?? '', e.error?.message ?? 'the reply failed')
    }
  }
  const event = (raw: string) => {
    const data = raw.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart()).join('\n')
    if (!data) return
    let e: StreamEvent
    try {
      e = JSON.parse(data) as StreamEvent
    } catch {
      return
    }
    take(e)
  }
  if (!res.body) throw new HttpError(502, 'Anthropic sent nothing')
  const decoder = new TextDecoder()
  let buffer = ''
  for await (const piece of res.body as unknown as AsyncIterable<Uint8Array>) {
    buffer = (buffer + decoder.decode(piece, { stream: true })).replace(/\r\n/g, '\n')
    let end
    while ((end = buffer.indexOf('\n\n')) >= 0) {
      event(buffer.slice(0, end))
      buffer = buffer.slice(end + 2)
    }
  }
  event(buffer)
  // The connection went before Claude said it was done: what came may be half a sentence or half a call.
  if (!stop) throw new UnreachableError(502, `${WHO}'s reply broke off: try again`, 'broke')
  if (stop === 'refusal') {
    const why = (details as { explanation?: string | null } | null)?.explanation?.replace(/\s+/g, ' ').trim().slice(0, 400)
    throw new HttpError(422, `${WHO} declined to answer this${why ? `: ${why}` : '.'} Rephrase it, or pick another model for this thread.`)
  }
  const cut = stop === 'max_tokens' || stop === 'model_context_window_exceeded'
  const calls: ToolCall[] = []
  const layout: Layout = []
  let dropped = false
  for (const [, { block, json: raw, done }] of [...blocks].sort(([a], [b]) => a - b)) {
    if (block.type === 'thinking' || block.type === 'redacted_thinking') layout.push(block)
    else if (block.type === 'text') layout.push({ at: 'text', text: String(block.text ?? '') })
    else if (block.type === 'tool_use') {
      let args: unknown
      try {
        args = JSON.parse(raw || (cut ? '' : '{}'))
      } catch {
        args = undefined
      }
      const whole = done && !!args && typeof args === 'object' && !Array.isArray(args)
      // A call the limit cut off never runs; one that is only malformed is told so by its tool.
      if (cut && !whole) {
        dropped = true
        continue
      }
      layout.push({ at: 'call', index: calls.length })
      calls.push({ name: String(block.name ?? ''), arguments: whole ? (args as Record<string, unknown>) : {} })
    }
  }
  if (stop === 'model_context_window_exceeded' && !content.trim() && !calls.length) throw new HttpError(502, `${WHO}: the conversation is too long for the model's context window`)
  if (cut && (dropped || (content.trim() && !calls.length))) say(`${content ? '\n\n' : ''}${CUT_OFF}`)
  const stats = claudeStats(model, usage, timer.end())
  return { content, thinking, calls, used: usage ? (stats.input ?? 0) + (stats.output ?? 0) : null, stats, layout: cut ? null : layout }
}

/** What to send about thinking for the effort asked for (null: as the model has it). */
function thinkingOf(m: ClaudeModel, want: Effort | null, maxTokens: number): { thinking?: Record<string, unknown>; effort?: Effort; on: boolean } {
  const effort = want ? effortFor(m.efforts, want, 'quick') : null
  if (effort === 'off' && m.off) return { thinking: { type: m.off }, on: false }
  if (m.think === 'adaptive')
    return {
      // Our history changes between requests (notes for one round, compaction, tools loaded later).
      // A block that no longer fits what came before it is then dropped, not a refusal of the request.
      thinking: { type: 'adaptive', display: 'summarized', block_binding: { prefix_mismatch_behavior: 'drop_block' } },
      ...(effort && m.levels.includes(effort) ? { effort } : {}),
      on: true,
    }
  if (m.think === 'budget' && effort) {
    const budget = Math.min(BUDGETS[effort] ?? BUDGETS.medium!, Math.floor(maxTokens * 0.75))
    if (budget >= MIN_BUDGET) return { thinking: { type: 'enabled', budget_tokens: budget, display: 'summarized' }, ...(m.levels.includes(effort) ? { effort } : {}), on: true }
  }
  return { on: false }
}

const CACHE = { type: 'ephemeral' }
/** The message with its block `at` (or the last before it that may carry one) marked for the cache. */
function markCache(messages: Message[], message: number, at: number) {
  const m = messages[message]
  if (!m) return
  const i = m.content.map((b, k) => k <= at && !/thinking$/.test(b.type)).lastIndexOf(true)
  if (i >= 0) messages[message] = { role: m.role, content: m.content.map((b, k) => (k === i ? { ...b, cache_control: CACHE } : b)) }
}

type ClaudeRequest = { model: string; messages: ChatMessage[]; tools?: ToolDef[]; toolChoice?: 'auto' | 'none'; effort?: Effort | null; session?: string }

function requestBody(req: ClaudeRequest, m: ClaudeModel, talk: ReturnType<typeof claudeMessages>, layouts: Layout[] | null, replies: Assistant[]) {
  const maxTokens = Math.min(MAX_TOKENS, m.maxTokens)
  let t = thinkingOf(m, req.effort ?? null, maxTokens)
  // With a budget, a turn has to start with its thinking block to go on thinking: without one, off.
  const started = !!layouts && !!layouts[0]?.[0] && isThinking(layouts[0][0])
  if (m.think === 'budget' && t.on && replies.length && !started) t = { on: false }
  if (m.think === 'budget' && !t.on && m.off) t = { thinking: { type: m.off }, on: false }
  const replay = t.on && !!layouts?.some((l) => l.some(isThinking))
  const messages = replay ? withThinking(talk.messages, replies, layouts!) : talk.messages.map(({ role, content }) => ({ role, content }))
  // The cache is marked after the tools, the system prompt and the conversation: at its end, and
  // before the last message, which may be a note that is gone next round (four marks at most).
  if (talk.stable) markCache(messages, talk.stable.message, talk.stable.block)
  markCache(messages, messages.length - 1, Infinity)
  // Calls in the history need their tools named, also when none are offered any more.
  const past = req.tools?.length ? [] : [...new Set(talk.messages.flatMap((x) => x.content.flatMap((b) => (b.type === 'tool_use' ? [String(b.name)] : []))))]
  const tools: Record<string, unknown>[] = req.tools?.length
    ? req.tools.map((d) => ({ name: d.function.name, description: d.function.description, input_schema: { type: 'object', ...(d.function.parameters as object) } }))
    : past.map((name) => ({ name, input_schema: { type: 'object' } }))
  if (tools.length) tools[tools.length - 1].cache_control = CACHE
  const body = {
    model: req.model.slice(PREFIX.length),
    max_tokens: maxTokens,
    stream: true,
    ...(talk.system ? { system: [{ type: 'text', text: talk.system, cache_control: CACHE }] } : {}),
    ...(tools.length ? { tools, tool_choice: { type: past.length || req.toolChoice === 'none' ? 'none' : 'auto' } } : {}),
    ...(t.thinking ? { thinking: t.thinking } : {}),
    ...(t.effort ? { output_config: { effort: t.effort } } : {}),
    messages,
  }
  return { body, replay, binding: !!t.thinking?.block_binding }
}

/** One streamed call to a Claude model, answered like Ollama's chat. */
export async function claudeChat(user: User, req: ClaudeRequest, signal: AbortSignal, onDelta: (d: ReplyDelta) => void): Promise<Reply> {
  const version = versionOf(user.id)
  return withProviderLifetime(
    () => assertVersion(user, version),
    (end) => onChanged((id) => { if (id === user.id) end() }),
    async () => {
      assertVersion(user, version)
      const key = keyOf(user)
      if (!key) throw new HttpError(409, `Add a Claude (Anthropic) API key in ${WHERE} first`)
      const model = (await listModels(user).catch(() => [] as ClaudeModel[])).find((m) => m.name === req.model) ?? unknownModel(req.model.slice(PREFIX.length))
      const talk = claudeMessages(req.messages)
      const replies = turnReplies(talk.messages)
      const scope = req.session ? `${user.id}:${createHash('sha256').update(`${req.session}\n${req.model}`).digest('hex')}:` : null
      const { hash, layouts } = turnThinking(scope, replies)
      const send = (withLayouts: Layout[] | null) => {
        const { body, replay, binding } = requestBody(req, model, talk, withLayouts, replies)
        return fetch(`${URL_BASE()}/v1/messages`, {
          method: 'POST',
          headers: { ...headersOf(key), 'Content-Type': 'application/json', Accept: 'text/event-stream', ...(binding ? { 'anthropic-beta': BINDING_BETA } : {}) },
          body: JSON.stringify(body),
          signal,
        }).then(
          (res) => ({ res, replay }),
          (e: Error) => {
            if (signal.aborted || e instanceof HttpError) throw e
            throw networkError('Anthropic did not answer', e)
          },
        )
      }
      void refreshPrices()
      const timer = meter()
      let { res, replay } = await send(layouts)
      if (!res.ok) {
        const failed = failureOf(res.status, await res.text().catch(() => ''), retryAfterMs(res.headers))
        // The thinking sent back was refused after all: once more without it, rather than a failed turn.
        if (res.status !== 400 || !replay || !/thinking|signature/i.test(failed.message)) throw failed.error
        ;({ res } = await send(null))
        if (!res.ok) throw failureOf(res.status, await res.text().catch(() => ''), retryAfterMs(res.headers)).error
      }
      // Paid for once it streams: a reply that is stopped, refused or breaks off is billed for what
      // Anthropic said it used by then.
      const seen: { usage: ClaudeUsage | null } = { usage: null }
      const { layout, ...reply } = await readStream(res, req.model, onDelta, timer, seen).catch((e: Error) => {
        if (seen.usage) charge(user, claudeStats(req.model, seen.usage, timer.end()))
        if (signal.aborted || e instanceof HttpError) throw e
        assertVersion(user, version) // ended because the key changed: says so
        throw brokeOff(WHO, e, signal)
      })
      charge(user, reply.stats!)
      assertVersion(user, version)
      // Only a reply with calls is gone on from in the same turn.
      if (scope && layout && reply.calls.length) keepThinking(scope + nextHash(hash, reply), layout)
      return reply
    },
  )
}

// --- the HTTP API ---------------------------------------------------------------------------------

export async function handleClaudeApi(req: IncomingMessage, res: ServerResponse, path: string, method: string, user: User): Promise<boolean> {
  if (path === '/api/integrations/claude' && method === 'PUT') return await setKey(user, await readJson(req, 2048)), json(res, 200, { ok: true }), true
  if (path === '/api/integrations/claude' && method === 'DELETE') return removeKey(user), json(res, 200, { ok: true }), true
  if (path === '/api/integrations/claude/test' && method === 'POST') {
    const key = keyOf(user)
    const problem = key ? await keyProblem(key) : { error: 'No Claude API key is set' }
    return json(res, 200, problem ? { ok: false, error: problem.error } : { ok: true }), true
  }
  return false
}
