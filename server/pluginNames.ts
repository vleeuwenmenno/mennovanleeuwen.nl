import { visibleText } from '../src/data/artifactGit.ts'
import { isOpaqueId, isLink, isRecord, nameWords, readText, unfence, type AboutItem, type AboutRow, type AboutValue, type PluginAbout } from '../src/data/toolCard.ts'
import { callOf } from './agentRecall.ts'
import { database } from './db.ts'

// What a plugin call is about, in names instead of ids: for its approval card and its finished step
// (server/agentPlugins.ts, server/agents.ts). Read only from what that same connection returned
// earlier in this chat, as the server stored it (the `from` mark on the tool message), never from the
// agent's words and never by asking the server. A wrong name is much worse than none: whatever can't
// be told for sure is unknown. All of it is text from outside, for the user's eyes only: it goes into
// no prompt, log, title or notification.

/** One stored result, newest first. `args`: what the call that got it was given. */
export type Source = { tool: string; content: string; at: number; reads: boolean; args: () => Record<string, unknown> | undefined }

const MAX_RESULTS = 200
const MAX_CHARS = 4_000_000
const MAX_NODES = 200_000
const MAX_IDS = 500
const MAX_ITEMS = 100
const MAX_ROWS = 60
const MAX_DETAILS = 5

// --- words -------------------------------------------------------------------------------------------

/** Text from outside on one line (`lines`: with its line breaks), nothing hidden or turned around in it, and not too long. */
export function plain(v: unknown, max = 200, lines = false): string {
  const s = String(v).slice(0, max * 4).replace(lines ? /[^\S\n]+/g : /\s+/g, ' ').trim()
  const seen = visibleText(s.replace(/[­؜᠎ㅤ￹-￻]|[\ud800-\udbff](?![\udc00-\udfff])|\udb40[\udc00-\udfff]/g, ''))
  const chars = [...seen]
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : seen
}

const wordsOf = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
const one = (w: string) => (/[^aeiou]ies$/.test(w) ? `${w.slice(0, -3)}y` : /(?:ss|x|ch|sh)es$/.test(w) ? w.slice(0, -2) : /[^sui]s$/.test(w) ? w.slice(0, -1) : w)

/** Words that say how something is wrapped, not what it is. */
const WRAPS = new Set(['data', 'item', 'entry', 'record', 'result', 'row', 'list', 'object', 'value', 'content', 'node', 'edge', 'response', 'payload', 'page', 'output', 'bulk', 'batch', 'multiple', 'many', 'all'])
/** Words that say which one of a kind it is, not the kind. */
const WHICH = new Set(['from', 'to', 'source', 'destination', 'dest', 'target', 'parent', 'new', 'old', 'default', 'main', 'linked', 'current', 'previous', 'next', 'other', 'counter'])
/** Tools whose own id is a new one. An "add" can as well be to something that is there. */
const MAKES = new Set(['create', 'insert', 'register', 'import', 'new'])
const ADDS = new Set(['create', 'add', 'new', 'insert', 'import', 'register', 'open', 'start', 'make', 'post'])
const VERBS = new Set([...ADDS, 'get', 'list', 'find', 'search', 'read', 'view', 'show', 'fetch', 'lookup', 'query', 'count', 'update', 'edit', 'set', 'change', 'adjust', 'modify', 'patch', 'put', 'upsert', 'save', 'write', 'mark', 'match', 'link', 'unlink', 'assign', 'rename', 'move', 'copy', 'duplicate', 'delete', 'remove', 'archive', 'unarchive', 'restore', 'close', 'cancel', 'complete', 'pay', 'send', 'skip', 'pause', 'resume', 'stop', 'enable', 'disable', 'merge', 'split', 'transfer'])
/** Words that say how a thing is, not what it is: mark_paid is about no kind it names. */
const STATES = new Set(['paid', 'unpaid', 'open', 'closed', 'done', 'completed', 'active', 'inactive', 'archived', 'unread', 'due', 'overdue', 'upcoming', 'recent', 'pending', 'approved', 'visible', 'hidden', 'starred', 'status', 'state'])
const PREPOSITIONS = new Set(['by', 'for', 'in', 'of', 'from', 'to', 'with', 'on', 'at'])

/** What kind of thing a word names ("from_accounts" is "account"): '' when only its wrapping, null when only which one. */
function kindOf(words: string[]): string | null {
  const rest = words.map(one).filter((w) => !WRAPS.has(w) && !STATES.has(w))
  if (!rest.length) return ''
  return rest.filter((w) => !WHICH.has(w)).join(' ') || null
}
/** What a tool is about, by its name: update_planned_item is "planned". */
function toolKind(tool: string): string | null {
  const words = wordsOf(tool).filter((w) => !VERBS.has(w))
  const end = words.findIndex((w) => PREPOSITIONS.has(w))
  return kindOf(end < 0 ? words : words.slice(0, end)) || null
}

// --- which arguments are ids -------------------------------------------------------------------------

/** For a name that says it holds ids: what comes before that ("from_account" of from_account_id), else null. */
function idKey(key: string): string | null {
  const m = /^(?:(.*)[_\-. ])?(?:ids?|uuids?|guids?|gid|uid)$/i.exec(key) ?? /^(.*[a-z0-9])(?:I[dD]s?|Uuids?|UUIDs?|Guids?|GUIDs?)$/.exec(key)
  return m ? (m[1] ?? '') : null
}
const ownKey = (key: string) => idKey(key.replace(/^_/, '')) === ''

/** What a call carries for the server's bookkeeping: not an id of something, and nothing anyone reads. */
const QUIET = new Set(['idempotency', 'cursor', 'token', 'hash', 'etag', 'checksum', 'digest', 'signature', 'nonce', 'sha', 'request', 'correlation', 'trace'])
const isQuiet = (key: string, v: unknown) => {
  const words = wordsOf(key)
  if (/^(?:if (?:none )?match|if (?:un)?modified since|(?:last )?(?:updated|modified)(?: at| on| time)?|last updated(?: at)?)$/.test(words.join(' '))) return typeof v === 'string' || typeof v === 'number'
  return typeof v === 'string' && !/\s/.test(v) && words.some((w) => QUIET.has(one(w)))
}
/** Said in words where an id goes: it is what it says. */
const SPOKEN = /^(?:me|self|current|default|root|primary|main|latest|today|all|none|any)$/i
const isId = (key: string, v: unknown): v is string | number =>
  (typeof v === 'number' ? Number.isSafeInteger(v) : typeof v === 'string' && v.length > 0 && v.length <= 200 && !/[\s@]/.test(v) && !SPOKEN.test(v) && !isLink(v)) && !isQuiet(key, v) && (idKey(key) !== null || isOpaqueId('', v))
/** One of a kind wherever it turns up. A short one (12, "acc_1") can be an account and a category at once. */
const isStrong = (id: string) => isOpaqueId('id', id)

// --- what came back earlier --------------------------------------------------------------------------

type Found = { kind: string | null; fields: Record<string, unknown>; name?: string; own: boolean; at: number; order: number; args?: Record<string, unknown> }

/** The start of data that was cut to fit (server/mcp.ts truncateMiddle), up to the last whole value; what follows the cut can't be read safely. */
function readCut(text: string): unknown {
  const m = /\n\[… \d+ characters truncated …\]\n/.exec(text)
  if (!m) return undefined
  const stack: string[] = []
  let string = false
  let end: [number, string] | null = null
  for (let i = 0; i < m.index; i++) {
    const c = text[i]
    if (string) c === '\\' ? i++ : c === '"' && (string = false)
    else if (c === '"') string = true
    else if (c === '{' || c === '[') stack.push(c === '{' ? '}' : ']')
    else if (c === '}' || c === ']') stack.pop()
    else if (c === ',') end = [i, [...stack].reverse().join('')]
  }
  try {
    return end ? JSON.parse(text.slice(0, end[0]) + end[1]) : undefined
  } catch {
    return undefined
  }
}

const NAMES = ['name', 'title', 'displayname', 'fullname', 'label', 'subject', 'summary', 'description', 'payee', 'merchant', 'email', 'username', 'login', 'filename', 'key', 'number']
const isText = (v: unknown): v is string => typeof v === 'string' && v.trim() !== ''
function nameKey(o: Record<string, unknown>): string | undefined {
  const keys = new Map(Object.keys(o).reverse().map((k) => [k.toLowerCase().replace(/[_-]/g, ''), k]))
  for (const n of NAMES) {
    const k = keys.get(n)
    if (k !== undefined && (typeof o[k] === 'number' || (isText(o[k]) && !isOpaqueId('', o[k])))) return k
  }
}

/** Everything the results say about these ids: things that are one of them, and names given beside a reference to one. */
function collect(sources: Source[], ids: Set<string>): Map<string, Found[]> {
  const found = new Map<string, Found[]>()
  let nodes = 0
  let order = 0
  for (const s of sources) {
    if (nodes > MAX_NODES) break
    order++
    const text = unfence(s.content)
    if (text === null) continue
    const here = [...ids].filter((id) => text.includes(id))
    if (!here.length) continue
    const args = s.args()
    const sent = s.reads && args ? JSON.stringify(args) : ''
    const tool = toolKind(s.tool)
    const add = (id: unknown, f: Pick<Found, 'kind' | 'fields' | 'name' | 'own'>) => {
      if (typeof id === 'number' ? !Number.isSafeInteger(id) : typeof id !== 'string') return
      if (!ids.has(String(id))) return
      // A lookup that only says back what it was given is the agent's word, not the server's.
      if (f.name !== undefined && sent.includes(JSON.stringify(f.name).slice(1, -1)) && sent.includes(String(id))) return
      const list = found.get(String(id)) ?? []
      list.push({ ...f, at: s.at, order, args })
      found.set(String(id), list)
    }
    const walk = (v: unknown, kind: string | null, depth: number) => {
      if (nodes++ > MAX_NODES || depth > 8) return
      if (Array.isArray(v)) return v.forEach((x) => typeof x === 'object' && walk(x, kind, depth + 1))
      if (!isRecord(v)) return
      const keys = Object.keys(v)
      const called = nameKey(v)
      const name = called === undefined ? undefined : String(v[called])
      const has = keys.some(ownKey)
      for (const k of keys) {
        const prefix = idKey(k)
        if (prefix === null || typeof v[k] === 'object') continue
        const of = kindOf(wordsOf(prefix))
        // Its own id; or, where it has none, the id named after what it is (account_id in "accounts").
        if (ownKey(k) || (!has && of && of === kind)) add(v[k], { kind, fields: v, name, own: true })
        else {
          // A reference: named only by a field that is plainly its name (account_name, or account).
          const beside = new Set(keys.filter((x) => [`${prefix}name`, `${prefix}title`, prefix].map((y) => y.toLowerCase().replace(/[_\-. ]/g, '')).includes(x.toLowerCase().replace(/[_\-. ]/g, ''))).map((x) => v[x]).filter((x) => isText(x) && x !== v[k]))
          if (beside.size === 1) add(v[k], { kind: of || null, fields: {}, name: String([...beside][0]), own: false })
        }
      }
      for (const k of keys) {
        const child = v[k]
        if (child && typeof child === 'object') {
          const own = kindOf(wordsOf(k))
          walk(child, own === '' ? kind : own, depth + 1)
        }
      }
    }
    const read = readText(text, true, JSON.parse).value
    walk(typeof read === 'string' ? readCut(text) : read, tool, 0)
  }
  return found
}

type Known = { fields: Record<string, unknown>; name?: string; at: number }
/** The one thing an id stands for, or null when nothing says so, or more than one thing could be it. */
function pick(id: string, wanted: string | null, all: Found[] | undefined, args: Record<string, unknown>): Known | null {
  if (!all) return null
  const named = (list: Found[]) => new Set(list.flatMap((f) => (f.name === undefined ? [] : [f.name])))
  const choose = (list: Found[]): Known | null => {
    if (isStrong(id)) {
      if (new Set(list.map((f) => f.kind).filter(Boolean)).size > 1 && named(list).size > 1) {
        list = wanted ? list.filter((f) => f.kind === wanted) : []
      }
    } else {
      // A short id is only unique among its own kind, and only within what was looked in: rows of another sheet don't count.
      const elsewhere = (f: Found) => Object.keys(f.args ?? {}).some((k) => Object.hasOwn(args, k) && isId(k, args[k]) && String(args[k]) !== id && isId(k, f.args![k]) && String(f.args![k]) !== String(args[k]))
      list = list.filter((f) => !elsewhere(f))
      const alike = wanted ? list.filter((f) => f.kind === wanted) : []
      // "b1" may do without its kind, as long as nothing says it is another one; a bare number, counted anew for every kind, may not.
      list = alike.length || !/[a-z]/i.test(id) ? alike : list.filter((f) => !wanted || !f.kind)
      if (named(list).size > 1) return null
    }
    const best = list.find((f) => f.name !== undefined) ?? (isStrong(id) ? list.find((f) => detailsOf(f.fields).length > 0) : undefined)
    if (!best) return null
    // Two names for it in one answer: no telling which.
    const same = list.filter((f) => f.order === best.order && f.kind === best.kind)
    if (named(same).size > 1) return null
    const full = same.reduce((a, b) => (Object.keys(b.fields).length > Object.keys(a.fields).length ? b : a), best)
    // What a later answer said of it without its name (what a change gave back) is newer.
    const later = list.filter((f) => f.order < best.order && f.kind === best.kind).reverse()
    return { fields: Object.assign({}, full.fields, ...later.map((f) => f.fields)), name: best.name, at: best.at }
  }
  const own = all.filter((f) => f.own)
  return own.length ? choose(own) : choose(all)
}

const isScalar = (v: unknown): v is AboutValue => v === null || ['string', 'number', 'boolean'].includes(typeof v)
const TELLING = ['amount', 'price', 'total', 'balance', 'cost', 'currency', 'date', 'due', 'start', 'end', 'account', 'category', 'status', 'type']
/** A few of a thing's own fields that tell it from another, `first` before the rest, `without` those said elsewhere. Never ids, and nothing worked out from them. */
function detailsOf(o: Record<string, unknown>, first: string[] = [], without: string[] = []): AboutRow[] {
  const called = nameKey(o)
  const rank = (k: string) => {
    if (first.includes(k)) return -1
    const at = TELLING.findIndex((t) => wordsOf(k).includes(t))
    return at < 0 ? TELLING.length : at
  }
  return Object.keys(o)
    .filter((k) => k !== called && !without.includes(k) && idKey(k) === null)
    .flatMap((k) => {
      const inner = isRecord(o[k]) ? nameKey(o[k]) : undefined
      const v = inner === undefined ? o[k] : (o[k] as Record<string, unknown>)[inner]
      if (!isScalar(v) || v === null || v === '' || isOpaqueId(k, v) || (typeof v === 'number' && Number.isInteger(v) && !Number.isSafeInteger(v)) || (isQuiet(k, v) && !first.includes(k)) || /^created/i.test(k)) return []
      return [{ k, row: { label: label(k), value: typeof v === 'string' ? plain(v, 120) : v } }]
    })
    .sort((a, b) => rank(a.k) - rank(b.k))
    .slice(0, Math.max(MAX_DETAILS, Math.min(first.length, 12)))
    .map((x) => x.row)
}
const label = (key: string) => plain(nameWords(key), 60)

// --- the call ----------------------------------------------------------------------------------------

/** What to look up in the arguments: every id in them, wherever a card can show it. */
function idsIn(v: unknown, key = '', depth = 0, out = new Set<string>()): Set<string> {
  if (out.size >= MAX_IDS || depth > 5) return out
  if (Array.isArray(v)) for (const x of v) idsIn(x, key, depth + 1, out)
  else if (isRecord(v)) for (const [k, x] of Object.entries(v)) idsIn(x, k, depth + 1, out)
  else if (isId(key, v)) out.add(String(v))
  return out
}

/** Objects that hold a thing's new values rather than being one of its fields. */
const CHANGES = new Set(['change', 'data', 'field', 'patch', 'update', 'value', 'attribute', 'property', 'input', 'set'])
/** Before and after only for the same field holding the same type, or nothing: never cents against a decimal text. */
const alike = (was: unknown, v: unknown) => was !== undefined && isScalar(was) && isScalar(v) && (was === null || v === null || typeof was === typeof v)
const listed = (v: unknown) => (Array.isArray(v) && v.every(isScalar) ? v.map((x) => x ?? 'nothing').join(', ') || 'nothing' : JSON.stringify(v))

export type Described = { about: PluginAbout; /** The ids nothing is known of */ unknown: string[]; /** The arguments they are in */ keys: string[]; /** For the finished step: "Tunely Family" */ names: string }

/** What a call is about, from what the same connection returned earlier (newest first; read only when there is an id to look up). */
export function describeCall({ server, tool }: { server: string; tool: string }, args: Record<string, unknown>, earlier: () => Source[]): Described {
  const about: PluginAbout = { server, items: [], count: 0, unknown: 0, rows: [], left: 0, quiet: [] }
  const ids = idsIn(args)
  const sources = ids.size ? earlier() : []
  const found = collect(sources, ids)
  const verb = wordsOf(tool)[0] ?? ''
  const adds = ADDS.has(verb) && !/upsert|update/i.test(tool)
  const items: AboutItem[] = []
  const unknown = new Map<string, string>()
  const row = (r: AboutRow) => void (about.rows.length < MAX_ROWS ? about.rows.push(r) : about.left++)
  /** The kind an argument's name says it holds, or that of what it is in (`id`); null: it doesn't say. */
  const kindIn = (key: string, around: string | null) => {
    const kind = kindOf(wordsOf(idKey(key) ?? key))
    return kind === '' ? around : kind
  }

  /** One id: what it is, or that nobody knows. `beside`: what is sent with it. */
  const item = (key: string, path: string, kind: string | null, v: string | number, main: boolean, beside: Record<string, unknown> = {}): Known | null => {
    const id = String(v)
    const k = pick(id, kindIn(key, kind), found.get(id), args)
    // A new thing's own id: nobody has seen it, and nobody has to.
    if (!k && adds && MAKES.has(verb) && ownKey(key)) return row({ label: path + label(key), value: `${plain(id, 60)} (a new ID)` }), null
    if (!k) unknown.set(id, key)
    const same = Object.keys(beside).filter((x) => k && Object.hasOwn(k.fields, x))
    const compared = main ? same.filter((x) => alike(k!.fields[x], beside[x])) : []
    const said = ownKey(key) ? path.replace(/ › $/, '') : path + label(idKey(key) || key)
    items.push({
      ...(said ? { label: said } : {}),
      ...(main ? { main } : {}),
      ...(k ? { name: k.name === undefined ? detailsOf(k.fields).slice(0, 2).map((d) => `${d.label}: ${String(d.value)}`).join(', ') : plain(k.name, 120), details: detailsOf(k.fields, same, compared), at: k.at } : { id: plain(id, 60) }),
    })
    return k
  }

  const level = (o: Record<string, unknown>, record: Record<string, unknown> | undefined, path: string, kind: string | null, depth: number) => {
    const keys = Object.keys(o)
    // The id of the thing itself: its own, or the one named after what this is about (account_id for rename_account).
    const itself = (k: string) => isId(k, o[k]) && !!kind && kindOf(wordsOf(idKey(k) ?? '')) === kind && !wordsOf(idKey(k)!).some((w) => WHICH.has(w))
    const mine = adds ? undefined : (keys.find((k) => ownKey(k) && isId(k, o[k])) ?? keys.find(itself))
    if (mine !== undefined) {
      const k = item(mine, path, kind, o[mine] as string | number, true, o)
      record = k?.fields
      if (path && k?.name !== undefined) path = `${plain(k.name, 60)} › `
    }
    for (const key of keys) {
      const v = o[key]
      const was = record && Object.hasOwn(record, key) ? record[key] : undefined
      if (key === mine) continue
      if (isQuiet(key, v)) about.quiet.push(plain(key, 40))
      else if (isId(key, v)) {
        const k = item(key, path, kind, v, false, mine === undefined ? o : {})
        if (!k || !isId(key, was)) continue
        // It refers to something else than before: both by name.
        items.pop()
        const same = String(was) === String(v)
        const before = same ? k : pick(String(was), kindIn(key, kind), collect(sources, new Set([String(was)])).get(String(was)), args)
        row({ label: path + label(idKey(key) || key), value: plain(k.name ?? v, 120), ...(same ? { same } : { from: plain(before?.name ?? 'unknown', 120) }) })
      } else if (isScalar(v)) row({ label: path + label(key), value: typeof v === 'string' ? plain(v, 2000, true) : v, ...(!alike(was, v) ? {} : was === v ? { same: true } : { from: typeof was === 'string' ? plain(was, 300) : (was as AboutValue) }) })
      else if (Array.isArray(v) && v.length && v.every((x) => isId(key, x))) for (const x of v) item(key, path, kind, x, !adds && (ownKey(key) || kindIn(key, null) === kind))
      else if (Array.isArray(v) && depth < 3 && v.length && v.length <= MAX_IDS && v.every(isRecord)) v.forEach((x, i) => level(x, undefined, `${path}${label(key)} ${i + 1} › `, kindIn(key, kind), depth + 1))
      else if (isRecord(v) && depth < 3 && Object.keys(v).length) {
        const holds = CHANGES.has(one(key.toLowerCase()))
        level(v, holds ? record : isRecord(was) ? was : undefined, `${path}${holds ? '' : `${label(key)} › `}`, holds ? kind : kindIn(key, kind), depth + 1)
      } else {
        const like = Array.isArray(was) && Array.isArray(v)
        row({ label: path + label(key), value: plain(listed(v), 2000), ...(!like ? {} : JSON.stringify(was) === JSON.stringify(v) ? { same: true } : { from: plain(listed(was), 300) }) })
        for (const id of idsIn(v, key)) item(key, path, null, id, false)
      }
    }
  }
  level(args, undefined, '', toolKind(tool), 0)

  about.count = items.length
  about.unknown = items.filter((i) => i.id !== undefined).length
  // In a list, the unknown ones come first: they are never the ones out of sight.
  about.items = (items.length > 3 ? [...items.filter((i) => i.id !== undefined), ...items.filter((i) => i.id === undefined)] : items).slice(0, MAX_ITEMS)
  if (!about.rows.length) about.note = ids.size || about.quiet.length ? 'ids' : 'nothing'
  else if (!about.left && about.rows.every((r) => r.same)) about.note = 'same'
  const main = items.some((i) => i.main) ? items.filter((i) => i.main) : items
  const names = main.flatMap((i) => (i.name ? [plain(i.name, 60)] : [])).slice(0, 2)
  return { about, unknown: [...unknown.keys()], keys: [...new Set(unknown.values())], names: names.length ? `${names.join(', ')}${main.length > names.length ? ` and ${main.length - names.length} more` : ''}` : '' }
}

/** What this connection returned in these threads, newest first, as far back as the limits go. Results the model sees only a stub of are still whole here. */
export function earlierResults(threads: string[], from: string, reads: (tool: string) => boolean): Source[] {
  const db = database()
  const rows = db
    .prepare(`SELECT id, thread_id FROM agent_messages WHERE thread_id IN (${threads.map(() => '?').join(',')}) AND role = 'tool' AND meta IS NOT NULL AND json_extract(meta, '$.from') = ? ORDER BY id DESC LIMIT ${MAX_RESULTS}`)
    .all(...threads, from) as { id: number; thread_id: string }[]
  const get = db.prepare('SELECT content, tool_name, created_at FROM agent_messages WHERE id = ?')
  const out: Source[] = []
  let chars = 0
  for (const r of rows) {
    const m = get.get(r.id) as { content: string; tool_name: string; created_at: number }
    if ((chars += m.content.length) > MAX_CHARS) break
    out.push({ tool: m.tool_name.slice(m.tool_name.indexOf('__') + 2), content: m.content, at: m.created_at, reads: reads(m.tool_name), args: () => callOf(r.thread_id, r.id)?.arguments })
  }
  return out
}
