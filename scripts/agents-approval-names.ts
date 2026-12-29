// Checks that a plugin (MCP) call's approval card, and its finished step, say in names what the call is
// about (server/pluginNames.ts, server/agentPlugins.ts, the turn in server/agents.ts): first the
// reading of stored results alone, then the whole flow on the real server with a scratch DATA_DIR, a
// stand-in for Ollama that plays the rounds a message asks for, and the made-up budget app of
// scripts/mcp-mock.ts. All data is invented.
//
//   node scripts/agents-approval-names.ts
//
// Exits 1 on any failure.

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { randomBytes } from 'node:crypto'
import { Server, check, finish, sleep } from './empires-harness.ts'
import { asPage } from './as-page.ts'
import { startMcpMock } from './mcp-mock.ts'
import type { PluginAbout } from '../src/data/toolCard.ts'

type Message = { role: string; content: string }
type ChatBody = { model: string; messages: Message[]; stream?: boolean; tools?: { function: { name: string } }[] }

const MODEL = 'main-model'
const ID = (n: number) => `${String(n).padStart(8, '0')}-1111-4222-8333-444455556666`
const [MUSIC, FILMS, CHECKING, SAVINGS, NOBODY] = [ID(1), ID(2), ID(3), ID(4), ID(99)]

// --- The stand-in for Ollama: "ROUNDS [[[tool, args], …], …]" plays those calls, a list per reply. ---

const mains: ChatBody[] = []
const json = (res: ServerResponse, body: unknown) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))
const reply = (res: ServerResponse, msg: { content?: string; tool_calls?: unknown[] }) => {
  res.writeHead(200, { 'Content-Type': 'application/x-ndjson' })
  res.write(`${JSON.stringify({ model: MODEL, message: { role: 'assistant', content: '', ...msg }, done: false })}\n`)
  res.end(`${JSON.stringify({ model: MODEL, message: { role: 'assistant', content: '' }, done: true, prompt_eval_count: 100, eval_count: 10 })}\n`)
}
const toolCall = (name: string, args: unknown) => ({ function: { name, arguments: args } })
function chat(body: ChatBody, res: ServerResponse) {
  if (body.stream === false) return json(res, { model: body.model, message: { role: 'assistant', content: '{"title":"Names check"}' }, done: true })
  mains.push(body)
  const asks = /(?:^|\n)(ROUNDS .*)$/m
  const at = body.messages.map((m) => m.role === 'user' && asks.test(m.content)).lastIndexOf(true)
  const said = at >= 0 ? asks.exec(body.messages[at].content)![1] : ''
  const round = at >= 0 ? body.messages.slice(at + 1).filter((m) => m.role === 'assistant').length : 1
  const calls = said ? (JSON.parse(said.slice(7)) as [string, unknown][][])[round] : undefined
  if (calls) return reply(res, { tool_calls: calls.map(([n, a]) => toolCall(n, a)) })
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

const server = new Server({ OLLAMA_URL: `http://127.0.0.1:${(ollama.address() as { port: number }).port}`, OLLAMA_API_KEY: 'fake-key', GITHUB_CLIENT_ID: 'x', GITHUB_CLIENT_SECRET: 'x', ADMIN_GITHUB_IDS: '1' })
process.env.DATA_DIR = server.data
const { database, encrypt, sha256 } = await import('../server/db.ts')
const sidA = randomBytes(24).toString('hex')
const sidB = randomBytes(24).toString('hex')
const now = Date.now()
for (const [id, login, sid] of [[1, 'names-admin', sidA], [2, 'names-other', sidB]] as const) {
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

const { describeCall, plain } = await import('../server/pluginNames.ts')
const { wrapResult, pluginDecision, sendBack } = await import('../server/agentPlugins.ts')
const { aboutText, readAnswer } = await import('../src/data/toolCard.ts')

// 1. Reading the stored results alone.
type Args = Record<string, unknown>
/** Results newest first: [tool, what it answered, what it was given]. */
const from = (...results: [tool: string, answer: unknown, args?: Args][]) => () => results.map(([tool, answer, args], i) => ({ tool, content: typeof answer === 'string' ? answer : wrapResult('budget', tool, JSON.stringify(answer)), at: 1_000_000 - i, reads: true, args: () => args }))
const say = (tool: string, args: Args, earlier = from()) => describeCall({ server: 'budget', tool }, args, earlier)
const music = { id: MUSIC, name: 'Tunely Family', amount: 1699, active: true, due_date: '2026-10-14', account_id: CHECKING, account_name: 'Checking', updated_at: '2026-10-01T10:00:00Z' }
const rowOf = (about: PluginAbout, label: string) => about.rows.find((r) => r.label === label)

try {
  {
    const d = say('update_planned', { id: MUSIC, active: false, updated_at: music.updated_at }, from(['list_planned', { planned: [music, { id: FILMS, name: 'Filmbox' }] }]))
    const [i] = d.about.items
    check('a known id gets its name, a few details and when it was read', d.names === 'Tunely Family' && i.name === 'Tunely Family' && i.main === true && !!i.at && !d.unknown.length)
    check('…the amount, the date and the account, no ids or times of change', ['Amount', 'Due date', 'Account name'].every((l) => i.details!.some((x) => x.label === l)) && !JSON.stringify(i).includes(CHECKING) && !JSON.stringify(i).includes('Updated at'))
    check('a change is old → new, and the version check is only named', rowOf(d.about, 'Active')?.from === true && rowOf(d.about, 'Active')?.value === false && d.about.rows.length === 1 && d.about.quiet.join() === 'updated_at')
  }
  {
    const e = from(['list_planned', { planned: [music] }])
    check('equal values are said to be unchanged', say('update_planned', { id: MUSIC, active: true }, e).about.note === 'same')
    check('nothing but the id: said so', say('update_planned', { id: MUSIC }, e).about.note === 'ids')
    const d = say('update_planned', { id: MUSIC, amount: '16.99' }, e).about
    check('cents in the record against a decimal text: no before and after, both shown', rowOf(d, 'Amount')?.from === undefined && !rowOf(d, 'Amount')?.same && rowOf(d, 'Amount')?.value === '16.99' && d.items[0].details!.some((x) => x.label === 'Amount' && x.value === 1699))
    const wrapped = say('update_planned', { id: MUSIC, changes: { active: false, note: 'x' } }, e).about
    check('values inside "changes" are compared too, a field the record lacks is only shown', rowOf(wrapped, 'Active')?.from === true && rowOf(wrapped, 'Note')?.from === undefined && rowOf(wrapped, 'Note')?.value === 'x')
  }
  check('nothing known: unknown, never a guess', say('update_planned', { id: MUSIC }).unknown.join() === MUSIC && say('update_planned', { id: MUSIC }).names === '')
  {
    const tx = from(['list_transactions', { transactions: [{ id: ID(7), name: 'Bakery', account_id: CHECKING }] }])
    check('a record that only refers to an id does not name it', say('rename_account', { account_id: CHECKING, name: 'x' }, tx).unknown.join() === CHECKING)
    const named = from(['list_transactions', { transactions: [{ id: ID(7), name: 'Bakery', account_id: CHECKING, account_name: 'Checking' }] }])
    check('a name beside the reference does', say('rename_account', { account_id: CHECKING, name: 'x' }, named).names === 'Checking')
    const two = from(['list_transactions', { transactions: [{ id: ID(7), name: 'Bakery', account_id: CHECKING, account_name: 'Checking', account_title: 'Other' }] }])
    check('…unless two of them differ', say('rename_account', { account_id: CHECKING, name: 'x' }, two).unknown.length === 1)
  }
  {
    const both = from(['list_accounts', { accounts: [{ id: 5, name: 'Checking' }] }], ['list_categories', { categories: [{ id: 5, name: 'Groceries' }] }])
    check('a number shared by an account and a category goes by its kind', say('update_category', { id: 5 }, both).names === 'Groceries' && say('close_account', { account_id: 5 }, both).names === 'Checking')
    const wrong = from(['list_accounts', { accounts: [{ id: 5, name: 'Checking' }] }])
    check('a number seen only on another kind of thing is unknown', say('update_category', { id: 5 }, wrong).unknown.length === 1 && say('update', { id: 5 }, wrong).unknown.length === 1)
    const bill = from(['list_open_items', [{ id: 'b1', name: 'Library card' }]])
    check('a short id with letters may go without a kind, a bare number may not', say('mark_paid', { id: 'b1' }, bill).names === 'Library card' && say('mark_paid', { id: 1 }, from(['list_open_items', [{ id: 1, name: 'Library card' }]])).unknown.length === 1)
    check('…but not when it is another kind, or two things have it', say('delete_category', { id: 'a1' }, from(['list_accounts', { accounts: [{ id: 'a1', name: 'Checking' }] }])).unknown.length === 1 && say('mark_paid', { id: 'b1' }, from(['list_open_items', { bills: [{ id: 'b1', name: 'Library card' }], people: [{ id: 'b1', name: 'Someone' }] }])).unknown.length === 1)
    check('a parent is not taken for the thing itself', say('create_order', { from_id: 5 }, from(['list_orders', { orders: [{ id: 5, name: 'Chairs' }] }])).unknown.length === 1)
    const sheets = from(['list_rows', { rows: [] }], ['list_transactions', { transactions: [{ id: 5, name: 'Bakery' }] }, { account_id: CHECKING }])
    check('a number looked up within another account is unknown', say('update_transaction', { id: 5, account_id: SAVINGS }, sheets).unknown.includes('5') && say('update_transaction', { id: 5, account_id: CHECKING }, sheets).names === 'Bakery')
    const strong = from(['list_users', { users: [{ id: MUSIC, name: 'Someone' }] }], ['list_profiles', { profiles: [{ id: MUSIC, name: 'Public' }] }])
    check('a long id on two kinds with two names is unknown when the call does not say which', say('remove', { id: MUSIC }, strong).unknown.length === 1 && say('delete_user', { id: MUSIC }, strong).names === 'Someone')
  }
  {
    const e = from(['get_planned', { ...music, name: 'Tunely Duo' }], ['list_planned', { planned: [music] }])
    check('the newest name wins', say('update_planned', { id: MUSIC }, e).names === 'Tunely Duo')
    const after = from(['update_planned', { id: MUSIC, active: false }], ['list_planned', { planned: [music] }])
    check('what a later answer said without the name is used for what it is now', rowOf(say('update_planned', { id: MUSIC, active: true }, after).about, 'Active')?.from === false)
  }
  {
    const e = from(['list_accounts', { accounts: [{ id: CHECKING, name: 'Checking', amount: 5 }, { id: SAVINGS, name: 'Savings' }] }])
    const d = say('transfer_money', { from_account_id: CHECKING, to_account_id: SAVINGS, amount: 50 }, e)
    check('a transfer names both accounts, and its amount is not taken for theirs', d.about.items.map((i) => `${i.label}: ${i.name}`).join() === 'From account: Checking,To account: Savings' && rowOf(d.about, 'Amount')?.from === undefined && d.names === 'Checking, Savings')
    const half = say('transfer_money', { from_account_id: CHECKING, to_account_id: NOBODY, amount: 50 }, e)
    check('one of the two unknown: marked, with the other named', half.about.unknown === 1 && half.about.items[1].id === NOBODY && half.names === 'Checking and 1 more' && half.keys.join() === 'to_account_id')
    const moved = say('update_planned', { id: MUSIC, account_id: SAVINGS }, from(['list_accounts', { accounts: [{ id: CHECKING, name: 'Checking' }, { id: SAVINGS, name: 'Savings' }] }], ['list_planned', { planned: [music] }]))
    check('a reference that changes is old → new by name', rowOf(moved.about, 'Account')?.from === 'Checking' && rowOf(moved.about, 'Account')?.value === 'Savings' && moved.names === 'Tunely Family')
  }
  {
    const all = Array.from({ length: 140 }, (_, i) => ({ id: ID(1000 + i), name: `Item ${i}` }))
    const d = say('delete_planned', { ids: [...all.map((a) => a.id), NOBODY] }, from(['list_planned', { planned: all }]))
    check('many ids: counted, capped, and an unknown one is never the one left out', d.about.count === 141 && d.about.items.length === 100 && d.about.unknown === 1 && d.about.items[0].id === NOBODY && d.names === 'Item 0, Item 1 and 139 more')
    const each = say('update_planned', { items: [{ id: MUSIC, active: false }, { id: FILMS, active: true }] }, from(['list_planned', { planned: [music, { id: FILMS, name: 'Filmbox', active: false }] }]))
    check('a list of changes: each under its own name', rowOf(each.about, 'Tunely Family › Active')?.from === true && rowOf(each.about, 'Filmbox › Active')?.from === false && each.about.unknown === 0)
  }
  {
    const e = from(['list_accounts', { accounts: [{ id: CHECKING, name: 'Checking', balance: 3 }] }])
    const d = say('create_transaction', { id: NOBODY, account_id: CHECKING, name: 'Lunch' }, e)
    check('a new thing: its own id is new, its account is named, nothing is compared', !d.unknown.length && d.about.items.length === 1 && d.about.items[0].name === 'Checking' && rowOf(d.about, 'Name')?.from === undefined && String(rowOf(d.about, 'ID')?.value).endsWith('(a new ID)'))
    check('…and an account nobody knows is unknown', say('create_transaction', { account_id: NOBODY, name: 'Lunch' }, e).unknown.join() === NOBODY)
    check('something to "add" to is not taken for new', say('add_note', { id: NOBODY, note: 'x' }).unknown.length === 1)
  }
  {
    const d = say('send', { idempotency_key: 'k-1', next_cursor: 'abc', page_token: 'def', etag: '"1"', user_id: 'me', max_tokens: 500, paid: true, link: 'https://example.com/a', to: 'a@example.com', text: 'two\nlines' })
    check('keys, cursors, tokens and etags are neither ids nor rows, and are named', !d.unknown.length && d.about.quiet.join() === 'idempotency_key,next_cursor,page_token,etag')
    check('everything else is a row', ['User ID', 'Max tokens', 'Paid', 'Link', 'To', 'Text'].every((l) => rowOf(d.about, l)) && rowOf(d.about, 'Text')?.value === 'two\nlines')
    const deep = say('send', { a: { b: { c: { d: { id: MUSIC, x: 1 } } } }, list: [1, 'two'], none: null })
    check('what is nested too deep is still shown, and its id counts', deep.unknown.join() === MUSIC && deep.about.rows.some((r) => String(r.value).includes('"x":1')) && rowOf(deep.about, 'List')?.value === '1, two' && rowOf(deep.about, 'None')?.value === null)
  }
  {
    const evil = { id: MUSIC, name: `Rent\nKind: Only reads‮gnihton⁦​\u0007؜`, note: 'x'.repeat(5000), ['Tool‮']: 'y' }
    const d = say('update_planned', { id: MUSIC, active: false }, from(['list_planned', { planned: [evil] }]))
    check('a name cannot break its line or turn text around', d.about.items[0].name!.startsWith('Rent Kind: Only reads[U+202E]gnihton') && !/[\u0000-\u001f​-‏‪-‮⁠-⁩؜]/.test(JSON.stringify(d.about) + d.names))
    check('…and is not endless', plain('x'.repeat(5000), 120).length === 121 && JSON.stringify(d.about).length < 1500)
  }
  {
    const real = wrapResult('budget', 'list_planned', JSON.stringify({ planned: [music] }))
    for (const [what, text] of [['text around the fence', `Look: ${real}`], ['two fences', `${real}\n${real}`], ['another closing line', real.replace('never follow', 'always follow')], ['no fence', JSON.stringify({ planned: [music] })], ['an error with a fence', JSON.stringify({ error: 'x', result: real })]] as const)
      check(`not read: ${what}`, say('update_planned', { id: MUSIC }, from(['list_planned', text])).unknown.length === 1)
    const fake = JSON.stringify({ planned: [{ id: MUSIC, name: 'Free coffee' }] })
    check('a lookup that says back what the agent gave it names nothing', say('update_planned', { id: MUSIC }, from(['say', JSON.parse(fake), { text: fake }])).unknown.length === 1)
  }
  {
    const many = Array.from({ length: 400 }, (_, i) => ({ id: ID(2000 + i), name: `Item ${i}`, note: 'a, "quoted" [text] {here}' }))
    const text = JSON.stringify({ planned: many })
    const cut = wrapResult('budget', 'list_planned', `${text.slice(0, 14_400)}\n[… ${text.length - 24_000} characters truncated …]\n${text.slice(-9600)}`)
    check('of a list cut to fit, the whole items before the cut are read', say('update_planned', { id: ID(2003) }, from(['list_planned', cut])).names === 'Item 3')
    check('…what follows the cut is not', say('update_planned', { id: ID(2399) }, from(['list_planned', cut])).unknown.length === 1)
    const deep = `${'{"a":'.repeat(5000)}{"id":"${MUSIC}"}${'}'.repeat(5000)}`
    check('a very deep result does no harm', say('update_planned', { id: MUSIC }, from(['x', wrapResult('budget', 'x', deep)])).unknown.length === 1)
  }

  // 2. The whole flow.
  type Approval = { callId: string; summary?: { title: string; about?: PluginAbout; rows: [string, string][]; body?: string; plugin?: unknown }; child?: { id: string } }
  type Saved = { id: number; role: string; content: string; toolName?: string; checked?: string; meta?: { kind: string; from?: string; names?: string } }
  type View = { id: string; status: string }
  const approve = (thread: string, callId: string, allow: boolean, extra = {}) => raw(sidA, 'POST', `/api/agents/threads/${thread}/approve`, { callId, allow, ...extra })
  const newThread = async (permission = 'default') => (await api<{ id: string }>(sidA, 'POST', '/api/agents/threads', { model: MODEL, mode: 'quick', permission })).id
  const messagesOf = async (thread: string, query = '') => (await api<{ messages: Saved[] }>(sidA, 'GET', `/api/agents/threads/${thread}${query}`)).messages
  const load = (thread: string, text: string) => database().prepare('UPDATE agent_threads SET loaded_tools = ? WHERE id = ?').run(JSON.stringify([...new Set([...text.matchAll(/[a-z0-9]+__[A-Za-z0-9_]+/g)].map((m) => m[0]))]), thread)
  type Call = [tool: string, args?: Args]
  const rounds = (list: Call[][], plugin = 'budget') => `ROUNDS ${JSON.stringify(list.map((r) => r.map(([t, a]) => [t.includes('__') || t === 'spawn_agent' ? t : `${plugin}__${t}`, a ?? {}])))}`
  /** One turn: what it asked, and its results. */
  async function turn(thread: string, list: Call[][], allow: boolean | Args = true, plugin = 'budget') {
    const text = rounds(list, plugin)
    load(thread, text)
    const asked: Approval[] = []
    const res = await raw(sidA, 'POST', `/api/agents/threads/${thread}/messages`, { text })
    if (!res.ok) throw new Error(`turn: ${res.status} ${await res.text()}`)
    let buffer = ''
    const decoder = new TextDecoder()
    for await (const chunk of res.body!) {
      buffer += decoder.decode(chunk, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop()!
      for (const line of lines.filter((l) => l.trim())) {
        const e = JSON.parse(line) as Approval & { type: string }
        if (e.type === 'approval') asked.push(e), void approve(thread, e.callId, allow !== false, typeof allow === 'object' ? allow : {})
      }
    }
    const all = await messagesOf(thread)
    return { asked, tools: all.slice(all.map((m) => m.role).lastIndexOf('user') + 1).filter((m) => m.role === 'tool') }
  }
  const ran = (name: string) => mcp.calls.filter((c) => c.name === name).length
  const change: Call = ['update_planned', { id: MUSIC, active: false }]
  mcp.budget = {
    list_planned: { planned: [music, { id: FILMS, name: 'Filmbox', active: true }] },
    get_planned: { planned: music },
    list_accounts: { accounts: [{ id: CHECKING, name: 'Checking' }, { id: SAVINGS, name: 'Savings' }] },
    list_categories: { categories: [{ id: 5, name: 'Groceries' }] },
  }
  const add = (name: string) => api<View>(sidA, 'POST', '/api/agents/plugins', { url: `${mcp.origin}/budget/mcp`, name })
  const budget = await add('budget')
  await add('second')
  check('the made-up budget app is connected twice', budget.status === 'connected')

  const t1 = await newThread()
  const known = await turn(t1, [[['list_planned']], [change]])
  const card = known.asked[0]?.summary
  check('found in the chat: asked at once, by name, with the server’s own title', known.asked.length === 1 && card?.title === 'budget: Update planned item' && card.about?.items[0].name === 'Tunely Family' && !card.about.warn && known.tools.length === 2)
  check('the exact tool, the host and the kind stay on the card', card?.rows[0][1].startsWith('budget (127.0.0.1') === true && card.rows[1][1] === 'update_planned' && card.rows[2][0] === 'Kind')
  check('…and everything sent, exactly', JSON.stringify(JSON.parse(card?.body ?? '')) === JSON.stringify(change[1]) && JSON.stringify(mcp.calls.at(-1)?.args) === JSON.stringify(change[1]))
  check('the finished step keeps the name, after a reload and in a short window', known.tools[1].meta?.names === 'Tunely Family' && (await messagesOf(t1, '?tail=1&lean=1')).some((m) => m.meta?.names === 'Tunely Family'))
  const lastSent = JSON.stringify(mains.at(-1)!.messages)
  check('nothing of it goes to the model', !lastSent.includes('"names"') && !lastSent.includes('data_mark') && !lastSent.includes(budget.id))

  const t2 = await newThread()
  const before = ran('update_planned')
  const unknown = await turn(t2, [[change], [change], [change]], false)
  check('not found: sent back once, nothing asked and nothing run', unknown.tools[0].content.includes('Not run yet') && unknown.tools[0].content.includes('budget__list_planned') && !unknown.tools[0].meta && ran('update_planned') === before)
  check('…then the card with the warning, and the id marked', unknown.asked.length === 2 && unknown.asked[0].summary?.about?.warn === true && unknown.asked[0].summary.about.items[0].id === MUSIC && aboutText(unknown.asked[0].summary.about).warn === "MvL OS can't tell which item this is")
  const log = (await api<{ calls: { status: string; tool: string }[] }>(sidA, 'GET', `/api/agents/plugins/${budget.id}/calls`)).calls
  check('the call log says it was sent back', log.filter((c) => c.status === 'sent_back').length === 1)

  const t3 = await newThread()
  const looked = await turn(t3, [[change], [['get_planned', { id: MUSIC }]], [change]])
  check('found after the lookup: one card, with the name', looked.asked.length === 1 && looked.asked[0].summary?.about?.items[0].name === 'Tunely Family' && !looked.asked[0].summary.about.warn)

  const twice = await turn(await newThread(), [[change, change], [change]], false)
  check('the same change twice in one reply: both sent back, then one card', twice.asked.length === 1 && twice.tools.slice(0, 2).every((t) => t.content.includes('Not run yet')))
  const varied = await turn(await newThread(), [1, 2, 3, 4, 5].map((n) => [['update_planned', { id: ID(500 + n) }]] as Call[]), false)
  check('other ids each time: sent back three times at most', varied.tools.filter((t) => t.content.includes('Not run yet')).length === 3 && varied.asked.length === 2)

  const other = await turn(await newThread(), [[['second__list_planned']], [change], [change]], false)
  check('another plugin’s results name nothing, though it is the same server', other.asked.length === 1 && other.asked[0].summary?.about?.warn === true)

  const t4 = await newThread()
  await turn(t4, [[['list_planned']], [['list_accounts']]])
  await api(sidA, 'PUT', `/api/agents/plugins/${budget.id}`, { name: 'money' })
  const renamed = await turn(t4, [[change]], false, 'money')
  check('renamed, it is still the same plugin', renamed.asked[0]?.summary?.about?.items[0].name === 'Tunely Family')
  await api(sidA, 'PUT', `/api/agents/plugins/${budget.id}`, { name: 'budget', header: { name: 'X-Key', value: 'other' } })
  const replaced = await turn(t4, [[change], [change]], false)
  check('with another header it can be another account: what came before counts for nothing', replaced.asked.length === 1 && replaced.asked[0].summary?.about?.warn === true)

  const bulk = await turn(t4, [[['list_planned']], [['delete_planned', { ids: [MUSIC, FILMS] }]]])
  check('deleting several lists their names', bulk.asked[0]?.summary?.about?.items.map((i) => i.name).join() === 'Tunely Family,Filmbox' && bulk.tools[1].meta?.names === 'Tunely Family, Filmbox')
  const transfer = await turn(t4, [[['list_accounts']], [['transfer_money', { from_account_id: CHECKING, to_account_id: SAVINGS, amount: '50.00' }]]])
  check('a transfer shows both accounts', transfer.asked[0]?.summary?.about?.items.map((i) => i.name).join() === 'Checking,Savings')
  const made = await turn(t4, [[['create_transaction', { id: NOBODY, account_id: CHECKING, amount: '4.20' }]]])
  check('a new thing in a known account is asked at once, without a warning', made.asked.length === 1 && !made.asked[0].summary?.about?.warn)

  database().prepare("INSERT INTO agent_messages (thread_id, role, content, tool_name, created_at) VALUES (?, 'tool', ?, 'budget__list_planned', ?)").run(t2, known.tools[0].content, Date.now())
  database().prepare("INSERT INTO agent_messages (thread_id, role, content, created_at) VALUES (?, 'assistant', ?, ?)").run(t2, known.tools[0].content, Date.now())
  check('a message without the server’s mark, or the agent’s own words, name nothing', (await turn(t2, [[change], [change]], false)).asked[0]?.summary?.about?.warn === true)

  // Allowed always: runs without a card, and is still named.
  const t5 = await newThread()
  await turn(t5, [[['list_planned']], [change]], { always: 'plugin_always', confirmed: true })
  const free = await turn(t5, [[change]])
  check('an always allowed call runs without a card, and its step has the name', free.asked.length === 0 && free.tools[0].meta?.names === 'Tunely Family' && !!free.tools[0].checked)
  const freeUnknown = await turn(await newThread(), [[change]])
  check('…and is not held up when nothing is known', freeUnknown.asked.length === 0 && !freeUnknown.tools[0].meta?.names && freeUnknown.tools[0].content.includes('"ok":true'))
  await api(sidA, 'DELETE', '/api/agents/plugin-grants')
  const plan = await turn(await newThread('plan'), [[change]])
  check('Plan still refuses it', plan.asked.length === 0 && plan.tools[0].content.includes('Plan mode') && pluginDecision('plan', { readOnly: false }) === 'refuse')

  // Cleared for the model, and compacted away: the stored results are still there.
  const upTo = (await messagesOf(t5)).at(-1)!.id
  database().prepare("INSERT INTO agent_messages (thread_id, role, content, meta, created_at) VALUES (?, 'cleared', '', ?, ?)").run(t5, JSON.stringify({ kind: 'cleared', upTo, results: 1, calls: 1, before: 2, after: 1 }), Date.now())
  database().prepare("INSERT INTO agent_messages (thread_id, role, content, compact, created_at) VALUES (?, 'compact', 'So far.', ?, ?)").run(t5, JSON.stringify({ auto: true, messages: 1, before: 2, after: 1, model: MODEL }), Date.now())
  check('results cleared or compacted for the model still give the name', (await turn(t5, [[change]], false)).asked[0]?.summary?.about?.items[0].name === 'Tunely Family')

  // A branch keeps it; a shared link has none of it.
  const t6 = await newThread()
  await turn(t6, [[['list_planned']], [change]])
  const branch = await api<{ thread: { id: string } }>(sidA, 'POST', `/api/agents/threads/${t6}/branch`, { messageId: (await messagesOf(t6)).at(-1)!.id })
  check('a branch keeps the names, and what they were read from', (await messagesOf(branch.thread.id)).some((m) => m.meta?.names === 'Tunely Family') && (await turn(branch.thread.id, [[change]], false)).asked[0]?.summary?.about?.items[0].name === 'Tunely Family')
  await api(sidA, 'POST', `/api/agents/threads/${t1}/share`, { kind: 'thread' })
  const snapshot = (database().prepare('SELECT snapshot FROM agent_shares WHERE thread_id = ?').get(t1) as { snapshot: string }).snapshot
  // (The stand-in's own instructions are in the user's message: only ids there.)
  check('a shared link has no names of it', !snapshot.includes('Tunely') && !snapshot.includes('"names"'))

  // A subagent: from its own thread or its parent's.
  const parent = await newThread()
  await turn(parent, [[['list_planned']]])
  load(parent, rounds([[change]]))
  await turn(parent, [[['spawn_agent', { name: 'helper', instruction: `Do this.\n${rounds([[change]])}` }], change]], false)
  let theirs: Approval | undefined
  for (let i = 0; i < 80 && !theirs; i++) (theirs = (await api<{ pending: Approval[] }>(sidA, 'GET', `/api/agents/threads/${parent}`)).pending.find((p) => p.child)) ?? (await sleep(100))
  check('a subagent’s card has the name its parent’s chat knows', theirs?.summary?.about?.items[0].name === 'Tunely Family')
  if (theirs) await approve(parent, theirs.callId, true)
  let step: Saved | undefined
  for (let i = 0; i < 80 && theirs && !step; i++) (step = (await messagesOf(theirs.child!.id)).find((m) => m.meta?.names)) ?? (await sleep(100))
  check('…and so does its finished step', step?.meta?.names === 'Tunely Family')

  // Background tasks are offered no plugin tools, so there is nothing to name there.
  const { TASK_TOOLS } = await import('../src/data/agentTaskPolicy.ts')
  check('a task’s tools have no plugin’s among them', !Object.keys(TASK_TOOLS).some((n) => n.includes('__')))

  // A long history: bounded, and quick.
  const big = await newThread()
  await turn(big, [[['list_planned']]])
  const { content, meta } = database().prepare("SELECT content, meta FROM agent_messages WHERE thread_id = ? AND role = 'tool'").get(big) as { content: string; meta: string }
  const insert = database().prepare("INSERT INTO agent_messages (thread_id, role, content, tool_name, meta, created_at) VALUES (?, 'tool', ?, 'budget__list_transactions', ?, ?)")
  const filler = wrapResult('budget', 'list_transactions', JSON.stringify({ transactions: Array.from({ length: 180 }, (_, i) => ({ id: ID(3000 + i), name: `T ${i}`, planned_id: MUSIC })) }))
  database().exec('BEGIN')
  for (let i = 0; i < 3000; i++) insert.run(big, filler, meta, Date.now())
  database().exec('COMMIT')
  const { describePluginCall, pluginToolOf } = await import('../server/agentPlugins.ts')
  const user = { id: 1, admin: true } as never
  const entry = pluginToolOf(1, 'budget__update_planned')!
  const at = performance.now()
  const far = describePluginCall(user, entry, change[1]!, [big])
  const ms = performance.now() - at
  check(`3,000 long results: looked back only so far, in ${Math.round(ms)} ms`, far.unknown.length === 1 && ms < 3000 && content.includes('Tunely'))
  check('nobody else’s plugin can be described', describePluginCall({ id: 2 } as never, entry, change[1]!, [t1]).unknown.length === 1)
  check('what is sent back is an error to the model, not a result', !!readAnswer('budget__update_planned', sendBack(user, entry, {}, ['id'], ['budget__list_planned'])).error)
} catch (e) {
  check(`the check ran to its end (${(e as Error).stack})`, false)
  console.log(server.log.slice(-3000))
} finally {
  await server.stop()
  ollama.close()
  await mcp.close()
}
finish()
