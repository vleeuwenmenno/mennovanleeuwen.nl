// Checks what the Agents app says its paid models cost (server/agentPrices.ts, server/agentSpend.ts,
// src/data/agentStats.ts). Against stand-ins only: the real server on a free port with a scratch
// DATA_DIR, and fakes of models.dev, Anthropic's API, OpenAI's API and ChatGPT's Codex backend. The
// fakes count what each reply they send should cost, so the ledger can be held against that.
//
//   - prices: exact ids, dated ids, nothing look-alike, context tiers, cache reads and writes,
//     reasoning counted once, unknown stays unknown; a list that does not answer or makes no sense
//     leaves the snapshot; one fetch a day, with nothing about the user in it; `off`
//   - a call's cost is saved with it and does not change with the prices; older calls get an estimate
//   - the ledger: replies, titles, suggestions, compaction, a subagent, a background task, stopped,
//     refused, failed and broken-off calls, each once; it outlives threads and goes with the account
//   - one account never sees another's; credit left after an entered balance
//   - a Claude plan's monthly credit: when it renews, that it pays before the purchased balance in
//     each period, an entered used amount, changing it, turning it off, an older database
//   - the ChatGPT plan's usage from response headers
//
//   node scripts/agents-costs.ts
//
// Exits 1 on any failure. No real API is called, models.dev included.

import { randomBytes } from 'node:crypto'
import { createServer, type IncomingHttpHeaders, type ServerResponse } from 'node:http'
import { Server, check, finish, sleep, waitFor } from './empires-harness.ts'
import { asPage } from './as-page.ts'
import { costOf, costText, money, summaryLines, threadSummary, callLine, type Spend, type ThreadStats } from '../src/data/agentStats.ts'

const send = (res: ServerResponse, status: number, body: unknown) => void res.writeHead(status, { 'Content-Type': 'application/json' }).end(typeof body === 'string' ? body : JSON.stringify(body))
const listen = async (s: ReturnType<typeof createServer>) => (await new Promise<void>((r) => s.listen(0, '127.0.0.1', r)), `http://127.0.0.1:${(s.address() as { port: number }).port}`)
const near = (a: number | null | undefined, b: number) => typeof a === 'number' && Math.abs(a - b) < 1e-9
const sse = (res: ServerResponse, e: Record<string, unknown>) => res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`)

// --- a stand-in models.dev ----------------------------------------------------------------------------

const PRICES = {
  anthropic: {
    models: {
      'claude-test-1': { cost: { input: 10, output: 100, cache_read: 1, cache_write: 20, tiers: [{ input: 20, output: 200, cache_read: 2, cache_write: 40, tier: { type: 'context', size: 50_000 } }] } },
      'claude-old-1': { cost: { input: 1, output: 2 } },
    },
  },
  openai: { models: { 'gpt-5-mini': { cost: { input: 1, output: 10, cache_read: 0.1, cache_write: 2 } } } },
  someoneelse: { models: { 'x-1': { cost: { input: 1, output: 1 } } } },
}
let pricesAnswer: { status: number; body: unknown } = { status: 200, body: PRICES }
const priceRequests: IncomingHttpHeaders[] = []
const modelsDev = createServer((req, res) => {
  priceRequests.push(req.headers)
  send(res, pricesAnswer.status, pricesAnswer.body)
})

// --- what the fakes billed, in millionths of a dollar --------------------------------------------------

const billed = { anthropic: new Map<string, { micro: number; calls: number; unpriced: number }>(), openai: new Map<string, { micro: number; calls: number; unpriced: number }>() }
function bill(provider: 'anthropic' | 'openai', key: string, micro: number | null) {
  const b = billed[provider].get(key) ?? { micro: 0, calls: 0, unpriced: 0 }
  billed[provider].set(key, { micro: b.micro + (micro ?? 0), calls: b.calls + 1, unpriced: b.unpriced + (micro === null ? 1 : 0) })
}

// --- a stand-in Anthropic -----------------------------------------------------------------------------

type Block = { type: string; text?: string }
type Body = { model: string; system?: Block[]; messages: { role: string; content: Block[] }[] }
const KEYS = { one: 'sk-ant-costs-1111', two: 'sk-ant-costs-2222' }
let slowStarted = false
/** What one call costs at the fake list's claude-test-1 prices: 100 plain, 700 read, 200 written, then the output. */
const claudeCost = (model: string, input: number, output: number) => {
  if (model === 'claude-mystery-9') return null
  if (model.startsWith('claude-old-1')) return (input + 900) * 1 + output * 2
  const over = input + 900 > 50_000
  return over ? input * 20 + 700 * 2 + 200 * 40 + output * 200 : input * 10 + 700 * 1 + 200 * 20 + output * 100
}
const anthropic = createServer((req, res) => {
  let raw = ''
  req.on('data', (d) => (raw += d))
  req.on('end', async () => {
    const url = new URL(req.url ?? '/', 'http://x')
    const key = String(req.headers['x-api-key'] ?? '')
    const who = key === KEYS.two ? 'two' : 'one'
    if (!Object.values(KEYS).includes(key)) return send(res, 401, { type: 'error', error: { type: 'authentication_error', message: 'bad key' } })
    if (url.pathname === '/v1/models') return send(res, 200, { data: ['claude-test-1', 'claude-old-1-20260101', 'claude-mystery-9'].map((id) => ({ id, display_name: id, max_input_tokens: 200_000, max_tokens: 8_000 })), has_more: false })
    const body = JSON.parse(raw) as Body
    const system = body.system?.map((s) => s.text).join('\n') ?? ''
    const texts = body.messages.map((m) => m.content.filter((c) => c.type === 'text').map((c) => c.text ?? '').join('\n'))
    const from = texts.findLastIndex((t) => t.includes('SCENARIO '))
    const helper = /title|suggest what a user could answer|safety check/i.test(system.slice(0, 300))
    const name = helper ? 'helper' : /^You compact/.test(system) ? 'compact' : ([...(texts[from] ?? '').matchAll(/SCENARIO (\S+)/g)].at(-1)?.[1] ?? '')
    const round = body.messages.slice(from + 1).filter((m) => m.role === 'assistant').length
    if (name === 'limited') return send(res, 429, { type: 'error', error: { type: 'rate_limit_error', message: 'Slow down' } })
    await sleep(100)
    const input = name === 'big' ? 60_000 : 100
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    sse(res, { type: 'message_start', message: { usage: { input_tokens: input, cache_read_input_tokens: 700, cache_creation_input_tokens: 200, output_tokens: 1 } } })
    let index = 0
    const text = (t: string) => {
      sse(res, { type: 'content_block_start', index, content_block: { type: 'text', text: '' } })
      sse(res, { type: 'content_block_delta', index, delta: { type: 'text_delta', text: t } })
      sse(res, { type: 'content_block_stop', index: index++ })
    }
    const end = (stop_reason: string) => {
      bill('anthropic', who, claudeCost(body.model, input, 150))
      sse(res, { type: 'message_delta', delta: { stop_reason }, usage: { output_tokens: 150, output_tokens_details: { thinking_tokens: 50 } } })
      sse(res, { type: 'message_stop' })
      res.end()
    }
    // Billed for what was counted when the reply began: it never says more.
    const cut = () => bill('anthropic', who, claudeCost(body.model, input, 1))
    if (name === 'slow') {
      cut()
      slowStarted = true
      return text('Working ')
    }
    if (name === 'broken') return cut(), text('Half '), void res.end()
    if (name === 'overloaded') return cut(), text('Half '), sse(res, { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }), void res.end()
    if (name === 'refused') return text('I will '), end('refusal')
    if (name === 'spawn' && round === 0) {
      sse(res, { type: 'content_block_start', index, content_block: { type: 'tool_use', id: 'toolu_1', name: 'spawn_agent', input: {} } })
      sse(res, { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify({ name: 'helper', instruction: 'SCENARIO child' }) } })
      sse(res, { type: 'content_block_stop', index: index++ })
      return end('tool_use')
    }
    text(helper ? '{"title":"Costs","verdict":"safe","reason":"ok","reply":"Go on"}' : name === 'compact' ? '## Current state: all of it' : `DONE ${name}`)
    end('end_turn')
  })
})

// --- a stand-in OpenAI: the API and the Codex backend ---------------------------------------------------

const OPENAI_KEY = 'sk-costs-openai'
let limits: Record<string, string> = {}
const codexRequests: string[] = []
const openai = createServer((req, res) => {
  let raw = ''
  req.on('data', (d) => (raw += d))
  req.on('end', async () => {
    const path = new URL(req.url ?? '/', 'http://x').pathname
    if (path === '/v1/models') return send(res, 200, { data: [{ id: 'gpt-5-mini' }] })
    if (path === '/models') return codexRequests.push(path), send(res, 200, { models: [{ slug: 'gpt-5.5', display_name: 'GPT-5.5', visibility: 'list' }] })
    if (path !== '/v1/responses' && path !== '/responses') return send(res, 404, {})
    if (path === '/responses') codexRequests.push(path)
    const body = JSON.parse(raw) as { input: { type: string; role?: string; content?: { text?: string }[] }[] }
    const last = [...body.input].reverse().find((i) => i.type === 'message' && i.role === 'user')?.content?.[0]?.text ?? ''
    const name = /SCENARIO (\S+)/.exec(last)?.[1] ?? ''
    await sleep(100)
    const usage = { input_tokens: 10_000, input_tokens_details: { cached_tokens: 6_000, cache_write_tokens: 1_000 }, output_tokens: 400, output_tokens_details: { reasoning_tokens: 150 }, total_tokens: 10_400 }
    res.writeHead(200, { 'Content-Type': 'text/event-stream', ...(path === '/responses' ? limits : {}) })
    // 3000 plain at 1, 6000 read at 0.1, 1000 written at 2, 400 out at 10 (the reasoning is in it).
    if (path === '/v1/responses') bill('openai', 'one', 9_600)
    if (name === 'failed') return sse(res, { type: 'response.failed', response: { error: { message: 'it broke' }, usage } }), void res.end()
    sse(res, { type: 'response.output_text.delta', delta: 'DONE.' })
    if (name === 'incomplete') sse(res, { type: 'response.incomplete', response: { usage } })
    else sse(res, { type: 'response.completed', response: { usage } })
    res.end()
  })
})

const [pricesUrl, anthropicUrl, openaiUrl] = await Promise.all([listen(modelsDev), listen(anthropic), listen(openai)])

// --- the server, with two accounts ----------------------------------------------------------------------

const server = new Server({ MODELS_DEV_URL: `${pricesUrl}/api.json`, ANTHROPIC_URL: anthropicUrl, ANTHROPIC_API_KEY: '', OPENAI_URL: openaiUrl, OPENAI_AUTH_URL: openaiUrl, CHATGPT_CODEX_URL: openaiUrl, OPENAI_API_KEY: '', OLLAMA_API_KEY: '', GITHUB_CLIENT_ID: 'x', GITHUB_CLIENT_SECRET: 'x', ADMIN_GITHUB_IDS: '1' })
process.env.DATA_DIR = server.data
const { database, encrypt, sha256 } = await import('../server/db.ts')
const prices = await import('../server/agentPrices.ts')
const now = Date.now()
const sids = [1, 2].map((id) => {
  const sid = randomBytes(24).toString('hex')
  database().prepare('INSERT INTO users (id, github_id, login, github_token, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, id, `costs-${id}`, encrypt('none'), now, now)
  database().prepare('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(sha256(sid), id, now, now + 86400_000)
  return sid
})
database().prepare("INSERT INTO integrations (user_id, name, secret, created_at) VALUES (1, 'openai-chatgpt', ?, ?)").run(encrypt(JSON.stringify({ access: 'access-1', refresh: 'refresh-1', accountId: 'acct-1', email: 'checker@example.test', plan: 'plus', expires: now + 3600_000 })), now)

const callAs = async (user: number, method: string, path: string, body?: unknown) =>
  fetch(`${server.origin}${path}`, { method, headers: { Cookie: `mvlos_sid=${sids[user - 1]}`, ...(await asPage(sids[user - 1])), 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
const apiAs = async <T = Record<string, any>>(user: number, method: string, path: string, body?: unknown): Promise<T> => {
  const res = await callAs(user, method, path, body)
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`)
  return (await res.json()) as T
}
const api = <T = Record<string, any>>(method: string, path: string, body?: unknown) => apiAs<T>(1, method, path, body)
const spend = (user = 1) => apiAs<Spend>(user, 'GET', '/api/agents/spend')
const newThread = async (model: string, more: Record<string, unknown> = {}, user = 1) => (await apiAs<{ id: string }>(user, 'POST', '/api/agents/threads', { mode: 'quick', tools: [], model, ...more })).id
async function say(id: string, text: string, user = 1) {
  const res = await callAs(user, 'POST', `/api/agents/threads/${id}/messages`, { text })
  const events = (await res.text()).split('\n').filter(Boolean).map((l) => JSON.parse(l) as { type: string; error?: string })
  return events.find((e) => e.type === 'error')?.error ?? null
}
const stats = (id: string, user = 1) => apiAs<ThreadStats>(user, 'GET', `/api/agents/threads/${id}/stats`)
const lastStats = async (id: string) => (await stats(id)).turns.at(-1)!.calls.at(-1)!.stats!
const sum = (m: Map<string, { micro: number; calls: number; unpriced: number }>, key: string) => m.get(key) ?? { micro: 0, calls: 0, unpriced: 0 }
const ledger = (user: number, provider: string) => database().prepare('SELECT COALESCE(SUM(micro), 0) AS micro, COALESCE(SUM(calls), 0) AS calls, COALESCE(SUM(unpriced), 0) AS unpriced FROM agent_spend WHERE user_id = ? AND provider = ?').get(user, provider) as { micro: number; calls: number; unpriced: number }
const squared = () =>
  ([['anthropic', 1, 'one'], ['anthropic', 2, 'two'], ['openai', 1, 'one']] as const).every(([p, user, key]) => {
    const [got, want] = [ledger(user, p), sum(billed[p], key)]
    return got.micro === want.micro && got.calls === want.calls && got.unpriced === want.unpriced
  })
const ledgerSays = () => JSON.stringify({ one: ledger(1, 'anthropic'), two: ledger(2, 'anthropic'), openai: ledger(1, 'openai'), billed: { anthropic: [...billed.anthropic], openai: [...billed.openai] } })
/** Titles and suggestions come after their turn: wait until the ledger and the fakes agree, and stay so. */
async function settles(what: string) {
  let same = 0, seen = ''
  for (let i = 0; i < 100 && same < 6; i++) {
    await sleep(100)
    const now = ledgerSays()
    same = squared() && now === seen ? same + 1 : 0
    seen = now
  }
  check(`${what}: the ledger holds each call once (${squared() ? 'matches' : ledgerSays()})`, squared())
}

try {
  // --- prices, in this process -----------------------------------------------------------------------
  const table = prices.trimPrices(PRICES)!
  check('only Anthropic’s and OpenAI’s prices are kept', Object.keys(table).join() === 'anthropic,openai' && !!table.anthropic['claude-test-1'])
  check('an exact id matches, a dated one its undated', prices.matchPrice(table, 'anthropic/claude-test-1')?.input === 10 && prices.matchPrice(table, 'anthropic/claude-old-1-20260101')?.input === 1 && prices.matchPrice(table, 'anthropic/claude-old-1-2026-01-01')?.input === 1)
  check('nothing that only looks alike matches', ['anthropic/claude-test', 'anthropic/claude-test-10', 'anthropic/claude-test-1-fast', 'openai/claude-test-1', 'chatgpt/gpt-5-mini', 'custom/a/gpt-5-mini', 'gpt-5-mini', 'openai/constructor', 'openai/__proto__'].every((m) => prices.matchPrice(table, m) === null))
  const p = prices.matchPrice(table, 'anthropic/claude-test-1')!
  check('cache reads and writes have their own price; reasoning is in output once', near(prices.costUsd(p, { input: 1000, cached: 700, cacheWrite: 200, output: 150 }), 0.0207))
  check('a tier applies to the whole input, only over its size', near(prices.costUsd(p, { input: 50_000, output: 10 }), (50_000 * 10 + 10 * 100) / 1e6) && near(prices.costUsd(p, { input: 50_001, output: 10 }), (50_001 * 20 + 10 * 200) / 1e6) && near(prices.costUsd(p, { input: 60_000, cached: 50_000, cacheWrite: 1000, output: 0 }), (9000 * 20 + 50_000 * 2 + 1000 * 40) / 1e6))
  check('without a cache price the tokens cost what input does; more cached than input is capped', near(prices.costUsd(prices.matchPrice(table, 'anthropic/claude-old-1'), { input: 100, cached: 80, cacheWrite: 50, output: 1 }), 102 / 1e6))
  check('unknown price or counts: unknown, not free', prices.costUsd(null, { input: 1, output: 1 }) === null && prices.costUsd(p, { input: 1 }) === null)
  const junk = { anthropic: { models: { a: { cost: { input: -1, output: 1 } }, b: { cost: { input: '3', output: 1 } }, c: { cost: { input: 1e9, output: 1 } }, d: { cost: { input: 0, output: 0 } }, e: {}, f: { cost: { input: 1, output: 1, tiers: [{ input: 'x', output: 1, tier: { type: 'context', size: 5 } }] } }, g: { cost: { input: 2, output: 2, context_over_200k: { input: 4, output: 4 } } } } } }
  const kept = prices.trimPrices(junk)!.anthropic
  check('bad entries are dropped, context_over_200k counts as a tier', Object.keys(kept).join() === 'g' && kept.g.tiers?.[0].tier.size === 200_000 && prices.trimPrices('nonsense') === null && prices.trimPrices({ anthropic: { models: [] } }) === null)

  const snapshotModel = 'anthropic/claude-sonnet-5-5'
  const shipped = prices.priceOf.bind(null)
  process.env.MODELS_DEV_URL = 'off'
  const base = shipped(snapshotModel)
  check('the committed snapshot has prices without any fetch', !!base && base.input > 0 && shipped('anthropic/claude-test-1') === null && priceRequests.length === 0)
  process.env.MODELS_DEV_URL = 'http://127.0.0.1:9/api.json'
  await prices.refreshPrices(now)
  check('a list that cannot be reached leaves the snapshot', JSON.stringify(shipped(snapshotModel)) === JSON.stringify(base))
  process.env.MODELS_DEV_URL = `${pricesUrl}/api.json`
  pricesAnswer = { status: 500, body: 'no' }
  await prices.refreshPrices(now + 2 * 86400_000)
  pricesAnswer = { status: 200, body: '<html>not a list</html>' }
  await prices.refreshPrices(now + 4 * 86400_000)
  pricesAnswer = { status: 200, body: { anthropic: { models: { 'claude-sonnet-5-5': { cost: { input: -5, output: 1 } } } } } }
  await prices.refreshPrices(now + 6 * 86400_000)
  check('an error, junk and impossible prices leave it too', priceRequests.length === 3 && JSON.stringify(shipped(snapshotModel)) === JSON.stringify(base) && shipped('anthropic/claude-test-1') === null)
  pricesAnswer = { status: 200, body: PRICES }
  await prices.refreshPrices(now + 8 * 86400_000)
  check('a good list is used, the snapshot still behind it', shipped('anthropic/claude-test-1')?.input === 10 && !!shipped(snapshotModel))
  const before = priceRequests.length
  await prices.refreshPrices(now + 8 * 86400_000 + 3600_000)
  check('and not fetched again within a day', priceRequests.length === before)
  const headers = priceRequests.at(-1)!
  check(`the request says nothing about anyone (${Object.keys(headers).join()})`, Object.keys(headers).every((h) => ['host', 'connection', 'accept', 'accept-language', 'accept-encoding', 'sec-fetch-mode', 'user-agent'].includes(h)) && (headers['user-agent'] ?? 'node') === 'node')
  process.env.MODELS_DEV_URL = 'off'
  await prices.refreshPrices(now + 20 * 86400_000)
  check('off asks nobody', priceRequests.length === before)
  // The server starts with no list of its own.
  database().prepare("DELETE FROM app_settings WHERE key = 'model_prices'").run()

  // --- a Claude plan's monthly credit, on made-up days -------------------------------------------------
  {
    const { periodStart, nextRenewal } = await import('../server/includedCredit.ts')
    const { spendView, setCredit, setIncluded, endIncluded, hasIncluded } = await import('../server/agentSpend.ts')
    const from = (day: string, n: number, k = 6) => {
      const out = [periodStart(day, n)]
      while (out.length < k) out.push(nextRenewal(out.at(-1)!, n))
      return out.join(' ')
    }
    check('day 31 is the last day of shorter months, and the 31st again after', from('2026-12-31', 31) === '2026-12-31 2027-01-31 2027-02-28 2027-03-31 2027-04-30 2027-05-31')
    check('a leap year has 29 February', from('2028-01-31', 30, 3) === '2028-01-30 2028-02-29 2028-03-30')
    check('the period before the renewal day goes back a month, over the year too', periodStart('2027-01-14', 15) === '2026-12-15' && periodStart('2027-01-15', 15) === '2027-01-15' && periodStart('2027-02-27', 31) === '2027-01-31' && periodStart('2027-02-28', 31) === '2027-02-28' && periodStart('2027-03-30', 31) === '2027-02-28' && nextRenewal('2026-12-15', 15) === '2027-01-15')

    let id = 100
    /** An account of its own, with what it spends and does on given days. */
    const someone = () => {
      const user = { id: ++id }
      database().prepare('INSERT INTO users (id, github_id, login, github_token, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(user.id, user.id, `credit-${user.id}`, encrypt('none'), now, now)
      const at = (day: string) => Date.parse(`${day}T13:00:00Z`)
      const view = (day: string) => spendView(user, at(day)).anthropic
      return {
        user,
        spends: (day: string, usd: number) => void database().prepare("INSERT INTO agent_spend (user_id, provider, model, day, micro, calls) VALUES (?, 'anthropic', 'made-up', ?, ?, 1) ON CONFLICT DO UPDATE SET micro = micro + excluded.micro, calls = calls + 1").run(user.id, day, Math.round(usd * 1e6)),
        balance: (day: string, balance: number, low: number | null = null) => setCredit(user, 'anthropic', { balance, low }, at(day)),
        plan: (day: string, body: { amount?: number; renews?: number; used?: number }) => setIncluded(user, body, at(day)),
        off: (day: string) => endIncluded(user, at(day)),
        view,
        /** "used of amount, purchased left" */
        says: (day: string) => {
          const { included: i, credit: c } = view(day)
          const n = (x: number) => String(Math.round(x * 1e4) / 1e4)
          return `${i ? `${n(i.used)} of ${n(i.amount)}` : 'none'}, ${c ? n(c.left) : 'none'}`
        },
      }
    }
    const is = (what: string, got: string, want: string) => check(`${what} (${got})`, got === want)

    const a = someone()
    a.spends('2026-11-14', 7)
    a.spends('2026-11-20', 5)
    a.spends('2026-12-24', 3)
    check('nothing set: no monthly credit', a.view('2026-12-24').included === null && !hasIncluded(a.user))
    a.plan('2026-12-24', { amount: 100, renews: 15 })
    is('set mid-day, mid-period: what was spent since the last renewal counts', a.says('2026-12-24'), '3 of 100, none')
    check('it renews on the 15th, in the new year', a.view('2026-12-24').included!.renewsAt === Date.UTC(2027, 0, 15) && hasIncluded(a.user))
    a.spends('2026-12-24', 2)
    is('and what is spent later that day', a.says('2026-12-24'), '5 of 100, none')
    is('the last day of the period still has it', a.says('2027-01-14'), '5 of 100, none')
    is('and the renewal day starts at nothing', a.says('2027-01-15'), '0 of 100, none')

    const b = someone()
    b.spends('2026-12-20', 8)
    b.plan('2026-12-24', { amount: 100, renews: 15, used: 40 })
    is('an entered used amount counts instead of what was spent before', b.says('2026-12-24'), '40 of 100, none')
    b.spends('2026-12-24', 10)
    is('and from that moment on', b.says('2026-12-24'), '50 of 100, none')
    b.plan('2026-12-25', { amount: 200 })
    is('another amount keeps it', b.says('2026-12-25'), '50 of 200, none')
    b.plan('2026-12-25', { renews: 22 })
    is('another renewal day too', b.says('2026-12-25'), '50 of 200, none')
    b.spends('2027-01-22', 1)
    is('it is gone at the renewal', b.says('2027-01-22'), '1 of 200, none')
    b.plan('2027-01-23', { amount: 100 })
    is('and a change later does not bring it back', b.says('2027-01-23'), '1 of 100, none')
    b.plan('2027-01-23', { used: 0 })
    is('less than was counted can be entered as well', b.says('2027-01-23'), '0 of 100, none')

    const c = someone()
    c.spends('2026-12-01', 50)
    c.balance('2026-12-10', 20)
    c.spends('2026-12-11', 4)
    is('only a balance: all of it comes off, as ever', c.says('2026-12-12'), 'none, 16')
    c.spends('2026-12-16', 6)
    is('also in the next month', c.says('2026-12-17'), 'none, 10')
    c.plan('2026-12-17', { amount: 10, renews: 15 })
    is('the monthly credit set after the balance: this period is included, the days before stay paid', c.says('2026-12-17'), '6 of 10, 16')
    c.spends('2026-12-18', 7)
    is('beyond it the balance pays, for the rest only', c.says('2026-12-18'), '13 of 10, 13')
    c.spends('2027-01-15', 9)
    is('the next period is included again', c.says('2027-01-15'), '9 of 10, 13')
    c.spends('2027-02-14', 2)
    is('up to its last day', c.says('2027-02-14'), '11 of 10, 12')
    c.spends('2027-02-20', 1)
    c.spends('2027-05-20', 12.5)
    is('periods with little or nothing spent save nothing up', c.says('2027-05-20'), '12.5 of 10, 9.5')
    c.plan('2027-05-21', { amount: 12 })
    is('more credit counts for this period, not for those before', c.says('2027-05-21'), '12.5 of 12, 11.5')
    c.spends('2027-06-16', 3)
    c.off('2027-06-16')
    is('turned off mid-day: what was included stays so', c.says('2027-06-16'), 'none, 11.5')
    c.spends('2027-06-16', 1)
    is('and what comes after is the balance’s', c.says('2027-06-17'), 'none, 10.5')
    c.spends('2027-08-01', 1)
    is('also months later', c.says('2027-08-01'), 'none, 9.5')
    c.plan('2027-08-02', { amount: 12, renews: 15 })
    is('turned on again: from this period on', c.says('2027-08-02'), '1 of 12, 10.5')
    c.off('2027-08-02')
    c.plan('2027-08-02', { amount: 12, renews: 15 })
    is('off and on again counts nothing twice', c.says('2027-08-02'), '1 of 12, 10.5')
    c.balance('2027-08-02', 30)
    c.spends('2027-08-03', 12)
    is('a new balance starts from now; the period goes on', c.says('2027-08-03'), '13 of 12, 29')

    const d = someone()
    d.plan('2026-12-15', { amount: 10, renews: 15 })
    d.spends('2026-12-16', 14)
    d.balance('2026-12-16', 20)
    is('a balance entered after the monthly credit ran out is whole', d.says('2026-12-16'), '14 of 10, 20')
    d.spends('2026-12-17', 1)
    is('and pays from there', d.says('2026-12-17'), '15 of 10, 19')
    d.plan('2026-12-17', { used: 10 })
    is('"all used" keeps what was spent beyond it', d.says('2026-12-17'), '15 of 10, 19')

    const e = someone()
    e.balance('2026-12-15', 20)
    e.plan('2026-12-15', { amount: 10, renews: 15, used: 9 })
    e.spends('2026-12-16', 3)
    is('used elsewhere: what is left of the credit pays first', e.says('2026-12-16'), '12 of 10, 18')
    e.spends('2027-01-16', 10)
    is('all of it after the renewal', e.says('2027-01-16'), '10 of 10, 18')

    const bad = (body: Record<string, unknown>) => {
      try {
        setIncluded(a.user, body)
        return false
      } catch (err) {
        return (err as { status?: number }).status === 400
      }
    }
    check('amounts and days are checked', [{ amount: 0 }, { amount: -5 }, { amount: '100' }, { amount: 2e6 }, { renews: 0 }, { renews: 32 }, { renews: 1.5 }, { renews: '15' }, { used: 101 }, { used: -1 }].every(bad))
    database().prepare('DELETE FROM users WHERE id > 100').run()
    check('it goes with the account', !database().prepare('SELECT 1 FROM agent_included').get())
  }

  // --- calls ------------------------------------------------------------------------------------------
  await server.start()
  await api('PUT', '/api/integrations/claude', { key: KEYS.one })
  await apiAs(2, 'PUT', '/api/integrations/claude', { key: KEYS.two })
  await api('PUT', '/api/agents/openai/key', { key: OPENAI_KEY })
  const settings = (value: Record<string, unknown>) => api('PUT', '/api/state/agents', { value: { replySuggestions: false, titleRefresh: false, ...value } })
  await settings({})
  const MODEL = 'anthropic/claude-test-1'
  await api('GET', '/api/agents/models')
  const empty = await spend()
  check('nothing spent yet', empty.anthropic.total === 0 && empty.anthropic.since === null && empty.anthropic.credit === null && empty.openai.total === 0 && empty.chatgpt === null)

  const a = await newThread(MODEL)
  check(`a Claude turn answers`, (await say(a, 'SCENARIO text')) === null)
  let s = await lastStats(a)
  check(`its cost is saved with it, from the fetched list (${s.cost})`, near(s.cost, 0.0207) && !s.estimated && s.input === 1000 && s.cached === 700 && s.cacheWrite === 200 && s.reasoning === 50)
  await say(a, 'SCENARIO big')
  s = await lastStats(a)
  check(`a call over the tier size costs the higher rates (${s.cost})`, near(s.cost, claudeCost('claude-test-1', 60_000, 150)! / 1e6))
  const dated = await newThread('anthropic/claude-old-1-20260101')
  await say(dated, 'SCENARIO text')
  check('a dated model takes its undated price', near((await lastStats(dated)).cost, 1300 / 1e6))
  const mystery = await newThread('anthropic/claude-mystery-9')
  await say(mystery, 'SCENARIO text')
  s = await lastStats(mystery)
  let st = await stats(mystery)
  check('a model with no price: cost unknown, never $0', s.cost === null && threadSummary(st).cost.unknown === 1 && costText(threadSummary(st).cost) === '—' && callLine(st.turns[0].calls[0]).endsWith('cost —'))
  await settles('replies')
  let view = (await spend()).anthropic
  check(`today, this month and in all, and the unpriced call (${view.total})`, near(view.total, sum(billed.anthropic, 'one').micro / 1e6) && view.today === view.total && view.month === view.total && view.since === new Date().toISOString().slice(0, 10) && view.unpriced === 1)

  // --- helpers, compaction, a subagent, a task --------------------------------------------------------
  await settings({ titleModel: MODEL, checkModel: MODEL, replySuggestions: true })
  const helped = await newThread(MODEL)
  const requests = sum(billed.anthropic, 'one').calls
  await say(helped, 'SCENARIO text')
  await waitFor('a title', async () => (await api<{ thread: { title: string } }>('GET', `/api/agents/threads/${helped}`)).thread.title === 'Costs', 5000)
  await settles('titles and suggestions')
  check(`helper calls are billed too (${sum(billed.anthropic, 'one').calls - requests} calls for one turn)`, sum(billed.anthropic, 'one').calls - requests >= 2)
  check('and are not in the thread’s cost', near(threadSummary(await stats(helped)).cost.usd, 0.0207))
  await settings({})
  check('a /compact answers', (await say(helped, '/compact')) === null)
  st = await stats(helped)
  check('the compaction’s cost is in the thread', st.turns.at(-1)!.calls[0].kind === 'compact' && near(threadSummary(st).cost.usd, 0.0414))
  await settles('compaction')

  const parent = await newThread(MODEL, { mode: 'deep', tools: ['threads'] })
  await say(parent, 'SCENARIO spawn')
  await waitFor('the subagent ends and the parent goes on', async () => {
    const st = await stats(parent)
    return !!st.subagents?.calls.some((c) => c.stats) && st.turns.flatMap((t) => t.calls).length >= 3
  }, 10_000)
  await settles('a subagent')
  st = await stats(parent)
  const own = threadSummary(st)
  const lines = summaryLines(own, st.subagents)
  check(`its subagent’s cost is a line of its own (${lines.find(([k]) => k === 'Subagents')?.[1]})`, st.subagents!.count === 1 && near(costOf(st.subagents!.calls).usd, 0.0207) && near(own.cost.usd, 0.0207 * own.calls) && lines.some(([k, v]) => k === 'Subagents' && v === '$0.021 (1 subagent, not in Cost)') && lines.some(([k]) => k === 'Cost'))

  const made = sum(billed.anthropic, 'one').calls
  const task = await api<{ id: string }>('POST', '/api/agents/tasks', { spec: { title: 'Job', instruction: 'SCENARIO job', schedule: { kind: 'once', at: null }, timezone: 'UTC', model: MODEL } })
  await sleep(300)
  if (sum(billed.anthropic, 'one').calls === made) await callAs(1, 'POST', `/api/agents/tasks/${task.id}/run`, {})
  await waitFor('the task runs', () => sum(billed.anthropic, 'one').calls > made, 10_000)
  await settles('a background task')

  // --- calls that do not end well ---------------------------------------------------------------------
  const bad = await newThread(MODEL)
  for (const [name, says] of [['broken', /broke off/], ['overloaded', /overloaded/i], ['refused', /declined/], ['limited', /Slow down/]] as const) {
    const error = await say(bad, `SCENARIO ${name}`)
    check(`${name} fails (${error})`, says.test(error ?? ''))
    await settles(name)
  }
  const stop = await newThread(MODEL)
  const running = say(stop, 'SCENARIO slow')
  await waitFor('it streams', () => slowStarted, 5000)
  await sleep(150)
  await api('POST', `/api/agents/threads/${stop}/stop`, {})
  await running
  await settles('a stopped call')

  // --- OpenAI -----------------------------------------------------------------------------------------
  const o = await newThread('openai/gpt-5-mini')
  check('an OpenAI turn answers', (await say(o, 'SCENARIO text')) === null)
  s = await lastStats(o)
  check(`cached and cache-write tokens are priced apart (${s.cost})`, s.cacheWrite === 1000 && s.cached === 6000 && s.input === 10_000 && near(s.cost, 0.0096))
  await say(o, 'SCENARIO incomplete')
  check('a reply cut short keeps its counts', near((await lastStats(o)).cost, 0.0096))
  check('a failed reply fails', !!(await say(o, 'SCENARIO failed')))
  await settles('OpenAI')

  // --- the ChatGPT plan -------------------------------------------------------------------------------
  const reset = Math.floor(Date.now() / 1000) + 3600
  limits = { 'x-codex-primary-used-percent': '23.45', 'x-codex-primary-window-minutes': '300', 'x-codex-primary-reset-at': String(reset), 'x-codex-secondary-used-percent': '8', 'x-codex-secondary-window-minutes': '10080', 'x-codex-secondary-reset-after-seconds': '7200' }
  const g = await newThread('chatgpt/gpt-5.5')
  const asked = codexRequests.length
  await say(g, 'SCENARIO text')
  let plan = (await spend()).chatgpt
  check(`the plan’s windows come from the reply’s headers (${JSON.stringify(plan?.windows)})`, plan?.windows.length === 2 && plan.windows[0].used === 23.5 && plan.windows[0].minutes === 300 && plan.windows[0].resetAt === reset * 1000 && plan.windows[1].minutes === 10_080 && Math.abs(plan.windows[1].resetAt! - (plan.at + 7_200_000)) < 2000 && plan.at >= now)
  check('with no request of their own', codexRequests.slice(asked).filter((p) => p === '/responses').length === 1 && codexRequests.slice(asked).every((p) => p === '/responses' || p === '/models'))
  st = await stats(g)
  check('a plan has no price: "Included in your plan", nothing in the ledger', st.turns[0].calls[0].stats!.cost === undefined && costText(threadSummary(st).cost) === 'Included in your plan' && ledger(1, 'openai').calls === sum(billed.openai, 'one').calls && !(database().prepare("SELECT 1 FROM agent_spend WHERE provider = 'chatgpt'").get()))
  limits = {}
  await say(g, 'SCENARIO text')
  check('a reply without them leaves the last', JSON.stringify((await spend()).chatgpt) === JSON.stringify(plan))
  limits = { 'x-codex-primary-used-percent': 'lots', 'x-codex-secondary-used-percent': '-4' }
  await say(g, 'SCENARIO text')
  check('nonsense is ignored', JSON.stringify((await spend()).chatgpt) === JSON.stringify(plan))
  check('another account sees no plan', (await spend(2)).chatgpt === null)
  await api('DELETE', '/api/agents/openai/chatgpt')
  plan = (await spend()).chatgpt
  check('signing out forgets it', plan === null)

  // --- accounts ---------------------------------------------------------------------------------------
  const mine = (await spend()).anthropic.total
  check('the other account starts at nothing', (await spend(2)).anthropic.total === 0 && (await spend(2)).openai.total === 0)
  const theirs = await newThread(MODEL, {}, 2)
  await say(theirs, 'SCENARIO text', 2)
  await settles('a second account')
  check('each sees its own spend only', near((await spend(2)).anthropic.total, 0.0207) && (await spend()).anthropic.total === mine)
  check('not even the admin can read another’s thread', (await callAs(1, 'GET', `/api/agents/threads/${theirs}/stats`)).status === 404)
  check('signed out, nothing', (await fetch(`${server.origin}/api/agents/spend`)).status === 401)

  // --- credit -----------------------------------------------------------------------------------------
  const put = (body: unknown, provider = 'anthropic', user = 1) => callAs(user, 'PUT', `/api/agents/spend/credit/${provider}`, body)
  check('a warning amount needs a balance first; amounts are checked', (await put({ low: 1 })).status === 400 && (await put({ balance: -1 })).status === 400 && (await put({ balance: '5' })).status === 400 && (await put({ balance: 2e6 })).status === 400 && (await put({ balance: 1 }, 'ollama')).status !== 200)
  await put({ balance: 10, low: 2 })
  let credit = (await spend()).anthropic.credit!
  check('a new balance is all left, whatever was spent before', credit.balance === 10 && credit.left === 10 && credit.low === 2 && credit.unpriced === 0)
  await say(a, 'SCENARIO text')
  await say(mystery, 'SCENARIO text')
  await settles('after a balance')
  credit = (await spend()).anthropic.credit!
  check(`what is spent afterwards comes off (${credit.left}); unpriced calls are said`, near(credit.left, 10 - 0.0207) && credit.unpriced === 1)
  await put({ low: 9.99 })
  check('changing the warning keeps the count', near((await spend()).anthropic.credit!.left, 10 - 0.0207) && (await spend()).anthropic.credit!.low === 9.99)
  await put({ balance: 0.01 })
  await say(a, 'SCENARIO text')
  await settles('running out')
  credit = (await spend()).anthropic.credit!
  check(`a new balance starts over, and can run below zero (${money(credit.left)})`, near(credit.left, 0.01 - 0.0207) && credit.low === 9.99 && money(credit.left) === '−$0.011')
  check('one provider’s balance is not the other’s, nor one account’s the other’s', (await spend()).openai.credit === null && (await spend(2)).anthropic.credit === null)
  await apiAs(2, 'DELETE', '/api/agents/spend/credit/anthropic')
  check('clearing is one’s own only', !!(await spend()).anthropic.credit)
  await api('DELETE', '/api/agents/spend/credit/anthropic')
  check('cleared', (await spend()).anthropic.credit === null && (await spend()).anthropic.total > 0)

  // --- a Claude plan's monthly credit, over the API -----------------------------------------------------
  const plus = (body: unknown, user = 1) => callAs(user, 'PUT', '/api/agents/spend/included', body)
  check('it needs an amount and a day; both are checked', (await plus({})).status === 400 && (await plus({ amount: 100 })).status === 400 && (await plus({ amount: 100, renews: 40 })).status === 400 && (await plus({ amount: 100, renews: 1, used: 200 })).status === 400 && (await plus(null)).status === 400)
  const has = async (user = 1) => (await apiAs<{ integrations: { claudeCredit?: boolean } }>(user, 'GET', '/api/me')).integrations.claudeCredit
  await put({ balance: 10 })
  const set = (await (await plus({ amount: 100, renews: new Date().getUTCDate(), used: 99.99 })).json()) as Spend
  check('set, only for Anthropic and only one’s own', set.anthropic.included?.used === 99.99 && set.openai.included === null && (await spend(2)).anthropic.included === null && (await has()) === true && (await has(2)) === false)
  await say(a, 'SCENARIO text')
  await say(mystery, 'SCENARIO text')
  await settles('the monthly credit')
  view = (await spend()).anthropic
  check(`a call that goes over it is paid by both (${view.included!.used}, ${view.credit!.left})`, near(view.included!.used, 99.99 + 0.0207) && near(view.credit!.left, 10 - 0.0107) && view.included!.unpriced > 0)
  await apiAs(2, 'DELETE', '/api/agents/spend/included')
  check('removing is one’s own only', !!(await spend()).anthropic.included)
  await api('DELETE', '/api/agents/spend/included')
  view = (await spend()).anthropic
  check('removed; the balance stays as it was', view.included === null && near(view.credit!.left, 10 - 0.0107) && (await has()) === false)
  await api('DELETE', '/api/agents/spend/credit/anthropic')
  check('and nothing of it is kept once the balance goes too', !database().prepare('SELECT 1 FROM agent_included').get())
  check('signed out, nothing', (await fetch(`${server.origin}/api/agents/spend/included`, { method: 'DELETE', headers: { 'X-MvL-Account': 'visitor' } })).status === 401)

  // --- saved costs, old calls, deletion ----------------------------------------------------------------
  const total = (await spend()).anthropic.total
  const was = (await stats(a)).turns[0].calls[0].stats!.cost
  await server.stop()
  // A database from before the monthly credit: the table is made as the server starts, the rest stays.
  database().prepare("INSERT INTO agent_credit (user_id, provider, balance, spent, unpriced, low, at) VALUES (1, 'anthropic', 20000000, 0, 0, 5000000, 1)").run()
  database().exec('DROP TABLE agent_included')
  const doubled = { anthropic: { 'claude-test-1': { input: 20, output: 200, cache_read: 2, cache_write: 40 } }, openai: {} }
  database().prepare("UPDATE app_settings SET value = ? WHERE key = 'model_prices'").run(JSON.stringify({ at: Date.now(), prices: doubled }))
  // A call saved before costs were kept: stats, but no cost.
  database().prepare("INSERT INTO agent_messages (thread_id, role, content, stats, created_at) VALUES (?, 'user', 'old', NULL, ?)").run(dated, Date.now())
  database().prepare("INSERT INTO agent_messages (thread_id, role, content, stats, created_at) VALUES (?, 'assistant', 'old', ?, ?)").run(dated, JSON.stringify({ provider: 'anthropic', model: MODEL, input: 1000, cached: 700, output: 150, ms: 5 }), Date.now())
  const fetched = priceRequests.length
  await server.start()
  view = (await spend()).anthropic
  check('an older database keeps its balance and gets the new table', view.included === null && near(view.credit!.left, 20 - view.total) && view.credit!.low === 5 && (await plus({ amount: 100, renews: 1 })).ok)
  await api('DELETE', '/api/agents/spend/included')
  check('a saved cost does not change with the price', (await stats(a)).turns[0].calls[0].stats!.cost === was)
  s = await lastStats(dated)
  check(`an older call is estimated at today’s price, and marked (${s.cost})`, s.estimated === true && near(s.cost, (300 * 20 + 700 * 2 + 150 * 200) / 1e6) && /· ≈\$0\.037$/.test(callLine({ kind: 'reply', stats: s })) && costText(threadSummary(await stats(dated)).cost)!.startsWith('≈'))
  check('the estimate is not written to the ledger', (await spend()).anthropic.total === total)
  await say(a, 'SCENARIO text')
  check('a new call has the new price', near((await lastStats(a)).cost, 0.0414))
  check('a price list kept from today is not fetched again after a restart', priceRequests.length === fetched)
  const kept2 = (await spend()).anthropic.total
  for (const t of [a, dated, mystery, helped, parent, bad, stop]) await api('DELETE', `/api/agents/threads/${t}`)
  check('deleting threads keeps the spend', (await spend()).anthropic.total === kept2 && kept2 > total)
  const gone = await callAs(2, 'DELETE', '/api/me')
  check('deleting the account removes its ledger', gone.ok && ledger(2, 'anthropic').calls === 0 && ledger(1, 'anthropic').calls > 0)

  check('money reads at any size', money(0) === '$0.00' && money(0.00001) === '<$0.0001' && money(0.0042) === '$0.0042' && money(0.042) === '$0.042' && money(12.345) === '$12.35')
} catch (e) {
  check(`ran to the end (${(e as Error).stack})`, false)
  console.error(server.log)
} finally {
  await server.dispose()
  modelsDev.close()
  anthropic.closeAllConnections()
  anthropic.close()
  openai.close()
}
finish()
