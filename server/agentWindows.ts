import type { AgentMessage, ToolCall } from './agents.ts'
import type { AnsweredBy } from '../src/data/modelSwitch.ts'
import { database } from './db.ts'

// Reading a thread a part at a time, for a window that opens it over a slow connection: which
// messages a window holds (its latest turns, or the ones before an id), and the short form of the
// long things in them (what a tool was given, what it answered, the model's thoughts), whose full
// text the app asks for when it is opened (GET …/messages/<id>). Nothing here checks who may read:
// getThread and getMessage (server/agents.ts) do, the same way.

/** `lean`: long texts come short, any thread may be windowed, and a window has a size limit too. `to`: back to at least this message. */
export type Page = { tail?: number; before?: number; to?: number; lean?: boolean }
/** What a window says of what is before it: whether there is anything, and what wrote the last reply there. */
export type Older = { more: boolean; by: AnsweredBy | null; /** The last of yours, or a fresh start, before the window */ turn: 'user' | 'fresh' | null }

const whole = (q: URLSearchParams, key: string) => {
  const n = Number(q.get(key))
  return Number.isSafeInteger(n) && n > 0 ? n : undefined
}
/** ?tail=N&before=ID&to=ID&lean=1 of a thread's address: the window asked for, or none for all of it as it is. */
export function pageQuery(q: URLSearchParams): Page | undefined {
  const tail = whole(q, 'tail')
  const lean = q.get('lean') === '1'
  if (!tail) return lean ? { lean } : undefined
  const before = whole(q, 'before')
  const to = whole(q, 'to')
  return { tail: Math.min(tail, 200), ...(before ? { before } : {}), ...(to ? { to } : {}), ...(lean ? { lean } : {}) }
}

/** About how many characters a lean window holds, before a turn that would go over it is left for the next one. */
const WINDOW_CHARS = 48_000
/** Where a window can begin so that it reads as a whole. */
const TURN = new Set(['user', 'compact', 'report', 'agent', 'subagent'])

/**
 * A window of a long thread: from the start of the turn that holds its `tail`th newest message
 * (before `before`), so a reply's tool calls and their results stay together. A lean one also stops
 * at the last turn that fits WINDOW_CHARS. When the newest turn alone is longer than that (or than
 * three times `tail`), it begins at one of that turn's steps: a reply, with the results of its calls.
 */
export function pageOf(thread: string, page: Page): { from: number } & Older {
  const { tail = 1, before = Number.MAX_SAFE_INTEGER, to, lean } = page
  // The lengths are of what is sent: the long texts of a lean window go short.
  const most = lean ? SHORT : Number.MAX_SAFE_INTEGER / 4
  const rows = database()
    .prepare(
      `SELECT id, role, CASE role WHEN 'tool' THEN min(length(content), ?) ELSE length(content) END + min(length(coalesce(thinking, '')), ?) + min(length(coalesce(tool_calls, '')), ?) AS chars
       FROM agent_messages WHERE thread_id = ? AND id < ? ORDER BY id DESC`,
    )
    .iterate(most * 4, most, most * 4, thread, before) as Iterable<{ id: number; role: string; chars: number }>
  let from = 0
  let fits: number | null = null
  let count = 0
  let chars = 0
  let there = to === undefined
  for (const r of rows) {
    if (!there) {
      if (r.id > to!) continue
      // At the message asked for: the limits count from here, for the rest of its turn.
      there = true
      count = tail
    }
    count++
    chars += r.chars
    const over = !!lean && (chars > WINDOW_CHARS || count > tail * 3)
    if (over && fits !== null) {
      from = fits
      break
    }
    if (TURN.has(r.role)) {
      if (count >= tail || over) {
        from = r.id
        break
      }
      fits = r.id
    } else if (over && r.role === 'assistant') {
      from = r.id
      break
    }
  }
  return { from, ...olderThan(thread, from) }
}

function olderThan(thread: string, from: number): Older {
  const db = database()
  const more = from > 0 && !!db.prepare('SELECT 1 FROM agent_messages WHERE thread_id = ? AND id < ? LIMIT 1').get(thread, from)
  if (!more) return { more, by: null, turn: null }
  // A branch keeps what wrote a reply as a note, not as its call's stats.
  const prev = db.prepare("SELECT coalesce(stats, meta) AS said FROM agent_messages WHERE thread_id = ? AND id < ? AND role = 'assistant' AND coalesce(stats, meta) IS NOT NULL ORDER BY id DESC LIMIT 1").get(thread, from) as { said: string } | undefined
  const last = prev ? (JSON.parse(prev.said) as { model?: string; effort?: string; insteadOf?: string }) : null
  const turn = db.prepare("SELECT role FROM agent_messages WHERE thread_id = ? AND id < ? AND (role = 'user' OR (role = 'compact' AND json_extract(compact, '$.fresh') = 1)) ORDER BY id DESC LIMIT 1").get(thread, from) as { role: string } | undefined
  return { more, by: last?.model ? { model: last.model, ...(last.effort ? { effort: last.effort } : {}), ...(last.insteadOf ? { insteadOf: last.insteadOf } : {}) } : null, turn: turn ? (turn.role === 'user' ? 'user' : 'fresh') : null }
}

// --- the short form -------------------------------------------------------------------------------

/** A text longer than this goes short: its beginning and its end. */
const SHORT = 600
const HEAD = 300
const TAIL = 150
const cutText = (s: string, head = HEAD) => (s.length > Math.max(SHORT, head + TAIL) ? `${s.slice(0, head)}\n…\n${s.slice(-TAIL)}` : s)
/** A script's name can come from its first lines (src/data/agentSteps.ts scriptSays). */
const headOf = (key: string) => (key === 'code' ? 4000 : HEAD)
/** A list in an answer keeps this many when the answer is still long with its texts cut. */
const LIST = 20

const cutDeep = (v: unknown, list: number, key = ''): unknown => {
  if (typeof v === 'string') return cutText(v, headOf(key))
  if (Array.isArray(v)) return (v.length > list ? v.slice(0, list) : v).map((x) => cutDeep(x, list))
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, cutDeep(x, list, k)]))
  return v
}

/** Tools whose cards show all of what came back without being opened: never cut. */
const AS_IT_IS = new Set(['ask_user', 'generate_image', 'gpt_image', 'make_image_mask', 'list_image_masks', 'plan_video', 'render_video'])
/** Tools whose closed cards say how many entries came back, or list them: only their texts are cut. */
const COUNTED = new Set(['web_search', 'calendar_list_events', 'mail_search', 'find_image', 'model_details', 'python_run', 'artifact_view', 'artifact_console', 'photos_search'])

function cutResult(tool: string, content: string): string {
  if (content.length <= SHORT || AS_IT_IS.has(tool)) return content
  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch {
    return cutText(content)
  }
  const texts = JSON.stringify(cutDeep(parsed, Infinity))
  const out = texts.length > 4000 && !COUNTED.has(tool) ? JSON.stringify(cutDeep(parsed, LIST)) : texts
  return out.length < content.length ? out : content
}

function cutCall(call: ToolCall): ToolCall {
  const size = JSON.stringify(call.arguments ?? {}).length
  if (size <= SHORT || AS_IT_IS.has(call.name)) return call
  const args = cutDeep(call.arguments, Infinity) as Record<string, unknown>
  if (JSON.stringify(args).length >= size) return call
  // What a step's label counts: a written file's size and lines (src/data/agents.ts toolLabel).
  const was: Record<string, { bytes: number; lines: number }> = {}
  for (const [k, v] of Object.entries(call.arguments)) if (typeof v === 'string' && v !== args[k]) was[k] = { bytes: Buffer.byteLength(v), lines: v.split('\n').length }
  return { ...call, arguments: args, cut: was }
}

/** A message with its long parts short; `cut` says there is more of it, and how many words its thoughts had. */
export function leanMessage(m: AgentMessage): AgentMessage {
  if (m.role === 'tool') {
    const content = cutResult(m.toolName ?? '', m.content)
    return content === m.content ? m : { ...m, content, cut: {} }
  }
  if (m.role !== 'assistant') return m
  const words = m.thinking && m.thinking.length > SHORT ? m.thinking.trim().split(/\s+/).length : 0
  const toolCalls = m.toolCalls?.map(cutCall)
  if (!words && !toolCalls?.some((c) => c.cut)) return m
  return { ...m, ...(toolCalls ? { toolCalls } : {}), ...(words ? { thinking: '…' } : {}), cut: words ? { words } : {} }
}
