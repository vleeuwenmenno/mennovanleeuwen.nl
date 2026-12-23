// Checks the Ollama Cloud plan's usage (server/agentOllamaUsage.ts, GET /api/agents/spend/ollama)
// against a stand-in ollama.com (scripts/ollama-fake-net.ts): the real server on a free port with a
// scratch DATA_DIR.
//
//   - both kinds of plan, purchased credit, and answers with parts missing, null, zero or nonsense
//   - 401, 403, 429 with Retry-After, 5xx, a redirect, not JSON, too big, no answer: a quiet line,
//     never the key or what Ollama said
//   - one request a minute per key, failures too; requests at the same time share one
//   - the server's key: admins only; an own key: that account only; a changed or removed key never
//     shows the old one's numbers, also not when it changed while Ollama was answering
//   - a slow Ollama does not hold up the other providers' spend
//   - a self-hosted Ollama is not asked
//
//   node scripts/agents-ollama-usage.ts
//
// Exits 1 on any failure. The real ollama.com is never called.

import { randomBytes } from 'node:crypto'
import { rmSync } from 'node:fs'
import { createServer, type ServerResponse } from 'node:http'
import { Server, check, finish, sleep, waitFor } from './empires-harness.ts'
import { asPage } from './as-page.ts'
import type { OllamaPlan } from '../src/data/agentStats.ts'

const NEW = { included: { balance_usd: 72.5, allowance_usd: 100, period: { from: '2026-09-15T09:30:00Z', until: '2026-10-15T09:30:00Z' } }, purchased: { balance_usd: 25 } }
const OLD = { included: { session: { remaining_percent: 75, resets_at: '2026-10-01T07:00:00Z' }, weekly: { remaining_percent: 40, resets_at: '2026-10-05T00:00:00Z' } }, purchased: { balance_usd: 0 } }
const SECRET = 'upstream-detail-do-not-show'

type Answer = (res: ServerResponse) => void
const says = (status: number, body: unknown, headers: Record<string, string> = {}): Answer => (res) => void res.writeHead(status, { 'Content-Type': 'application/json', ...headers }).end(typeof body === 'string' ? body : JSON.stringify(body))
/** What each key's /api/balance answers; a key not in here is refused everywhere. */
const answers = new Map<string, Answer>()
const asked: { key: string; path: string; method: string }[] = []
const ollama = createServer((req, res) => {
  const key = (req.headers.authorization ?? '').replace('Bearer ', '')
  const path = req.url ?? ''
  asked.push({ key, path, method: req.method ?? '' })
  req.resume()
  if (path === '/api/me') return says(answers.has(key) ? 200 : 401, {})(res)
  if (path === '/api/balance') return (answers.get(key) ?? says(401, { error: SECRET }))(res)
  says(404, {})(res)
})
const elsewhere = createServer((req, res) => (asked.push({ key: req.headers.authorization ?? '', path: '/elsewhere', method: 'GET' }), says(200, NEW)(res)))
const listen = async (s: ReturnType<typeof createServer>) => (await new Promise<void>((r) => s.listen(0, '127.0.0.1', r)), `http://127.0.0.1:${(s.address() as { port: number }).port}`)
const [fake, other] = await Promise.all([listen(ollama), listen(elsewhere)])
const balanceAsked = (key?: string) => asked.filter((a) => a.path === '/api/balance' && (!key || a.key === key)).length

process.env.OLLAMA_FAKE_CLOUD = fake
await import('./ollama-fake-net.ts')
const env = { OLLAMA_API_KEY: 'key-server', ANTHROPIC_API_KEY: '', OPENAI_API_KEY: '', GITHUB_CLIENT_ID: 'x', GITHUB_CLIENT_SECRET: 'x', ADMIN_GITHUB_IDS: '1', NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import ./scripts/ollama-fake-net.ts` }
const server = new Server({ ...env, OLLAMA_URL: '' })
const selfHosted = new Server({ ...env, OLLAMA_URL: fake })
process.env.DATA_DIR = server.data
const { database, encrypt, sha256 } = await import('../server/db.ts')
const { isOllamaCloud, ollamaUsage, readBalance } = await import('../server/agentOllamaUsage.ts')

const now = Date.now()
const sids = [1, 2, 3].map((id) => {
  const sid = randomBytes(24).toString('hex')
  database().prepare('INSERT INTO users (id, github_id, login, github_token, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, id, `usage-${id}`, encrypt('none'), now, now)
  database().prepare('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(sha256(sid), id, now, now + 86400_000)
  return sid
})
const call = async (user: number, method: string, path: string, body?: unknown) =>
  fetch(`${server.origin}${path}`, { method, headers: { Cookie: `mvlos_sid=${sids[user - 1]}`, ...(await asPage(sids[user - 1])), 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
const plan = async (user: number) => (await (await call(user, 'GET', '/api/agents/spend/ollama')).json()) as OllamaPlan
const setKey = async (user: number, key: string) => (await call(user, 'PUT', '/api/integrations/ollama', { key })).status
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

try {
  // --- reading an answer -----------------------------------------------------------------------------
  const at = 1_790_000_000_000
  const fresh = readBalance(NEW, at)
  check('a new plan: dollars used of the allowance, the reset, purchased credit', same(fresh, { at, windows: [{ name: 'Monthly credit', used: 27.5, minutes: null, resetAt: Date.parse('2026-10-15T09:30:00Z'), credit: { used: 27.5, of: 100 } }], purchased: 25 }))
  const old = readBalance(OLD, at)
  check('an older plan: what is used, not what remains; no line for $0 purchased', same(old, { at, windows: [{ name: 'Session limit', used: 25, minutes: null, resetAt: Date.parse('2026-10-01T07:00:00Z') }, { name: 'Weekly limit', used: 60, minutes: null, resetAt: Date.parse('2026-10-05T00:00:00Z') }] }))
  const credit = (balance_usd: unknown, allowance_usd: unknown, more = {}) => readBalance({ included: { balance_usd, allowance_usd, ...more } }, at)
  check('all of it left, none of it left, more than all of it used', credit(20, 20)?.windows[0].used === 0 && credit(0, 20)?.windows[0].used === 100 && credit(-5, 20)?.windows[0].used === 100 && credit(-5, 20)?.windows[0].credit?.used === 25 && credit(30, 20)?.windows[0].used === 0)
  check('no bar without a usable allowance or balance', [[0, 0], [5, 0], [5, -1], [null, 20], [5, null], ['5', '20'], [undefined, 20], [NaN, 20], [5, Infinity], [{}, []]].every(([b, a]) => credit(b, a) === null))
  check('a period that is missing, null or nonsense: a bar without a reset', [{}, { period: null }, { period: 'soon' }, { period: { until: 'soon' } }, { period: { until: 0 } }, { period: { until: null } }].every((m) => credit(5, 20, m)?.windows[0].resetAt === null))
  const session = (remaining_percent: unknown) => readBalance({ included: { session: { remaining_percent, resets_at: null }, weekly: { remaining_percent: 40 } } }, at)?.windows
  check('a limit that makes no sense is left out, the other stays', [null, undefined, '75', NaN, -1, 101, {}].every((v) => session(v)?.length === 1 && session(v)![0].name === 'Weekly limit') && session(0)?.[0].used === 100 && session(100)?.[0].used === 0 && session(33.33)?.[0].used === 66.7)
  check('null credit beside older limits shows the limits', readBalance({ included: { balance_usd: null, allowance_usd: null, ...OLD.included } }, at)?.windows.length === 2)
  check('only purchased credit shows only that', same(readBalance({ included: null, purchased: { balance_usd: 3 } }, at), { at, windows: [], purchased: 3 }))
  check('nothing to show is nothing', [{}, null, [], 'x', 5, { included: [] }, { included: {}, purchased: null }, { purchased: { balance_usd: 'lots' } }, { purchased: { balance_usd: -3 } }].every((b) => readBalance(b, at) === null))
  check('only ollama.com itself is Ollama Cloud', isOllamaCloud('https://ollama.com') && ['http://ollama.com', 'https://ollama.com:8443', 'https://ollama.com.evil.test', 'https://evil.test/ollama.com', 'https://ollama.com@evil.test', 'http://localhost:11434', 'https://my.ollama.com', '', 'nonsense'].every((u) => !isOllamaCloud(u)))

  // --- when it asks, with a clock of our own -----------------------------------------------------------
  const CLOUD = 'https://ollama.com'
  answers.set('k-cache', says(200, NEW))
  const several = await Promise.all(Array.from({ length: 5 }, () => ollamaUsage(CLOUD, 'a', 'k-cache', at)))
  check('requests at the same time share one', balanceAsked('k-cache') === 1 && several.every((p) => p.usage?.windows[0].used === 27.5))
  await ollamaUsage(CLOUD, 'a', 'k-cache', at + 59_000)
  check('within a minute nothing is asked again', balanceAsked('k-cache') === 1)
  await ollamaUsage(CLOUD, 'a', 'k-cache', at + 60_000)
  check('after it, it is', balanceAsked('k-cache') === 2)
  await ollamaUsage(CLOUD, 'b', 'k-cache', at + 60_000)
  check('another owner of the same key asks for itself', balanceAsked('k-cache') === 3)

  /** Asks at once, and finds the second it is asked again: what a failure is kept for. */
  const keptFor = async (key: string) => {
    const first = await ollamaUsage(CLOUD, 'a', key, at)
    const n = balanceAsked(key)
    for (const s of [0, 59, 60, 119, 120, 899, 900]) {
      await ollamaUsage(CLOUD, 'a', key, at + s * 1000)
      if (balanceAsked(key) > n) return { first, s }
    }
    return { first, s: Infinity }
  }
  const quiet = (p: OllamaPlan) => p.usage === null && !!p.error && !JSON.stringify(p).includes(SECRET) && !JSON.stringify(p).includes('k-')
  const failures: [string, Answer, number][] = [
    ['401', says(401, { error: SECRET }), 60],
    ['403', says(403, { error: SECRET }), 60],
    ['503', says(503, { error: SECRET }), 60],
    ['429 without Retry-After', says(429, { error: SECRET }), 60],
    ['429 for 2 seconds', says(429, { error: SECRET }, { 'Retry-After': '2' }), 60],
    ['429 for 2 minutes', says(429, { error: SECRET }, { 'Retry-After': '120' }), 120],
    ['429 until a date', says(429, { error: SECRET }, { 'Retry-After': new Date(at + 120_000).toUTCString() }), 120],
    ['429 for a year', says(429, { error: SECRET }, { 'Retry-After': '31536000' }), 900],
    ['429 with nonsense', says(429, { error: SECRET }, { 'Retry-After': 'later' }), 60],
    ['not JSON', says(200, `<html>${SECRET}`), 60],
    ['JSON that is no answer', says(200, '[1]'), 60],
    ['far too much', says(200, `{"x":"${'x'.repeat(100_000)}"}`), 60],
    ['cut off', (res) => (res.writeHead(200), res.write('{"incl'), setTimeout(() => res.destroy(), 20)), 60],
    ['a redirect', says(302, '', { Location: `${other}/api/balance` }), 60],
  ]
  for (const [name, answer, seconds] of failures) {
    const key = `k-${name}`.replaceAll(' ', '-')
    answers.set(key, answer)
    const { first, s } = await keptFor(key)
    check(`${name}: a quiet line, asked again after ${seconds} s (${s})`, quiet(first) && s === seconds)
  }
  check('a redirect is not followed, with or without the key', !asked.some((a) => a.path === '/elsewhere'))
  const before = asked.length
  check('a self-hosted Ollama is never asked', same(await ollamaUsage(fake, 'a', 'k-self', at), { usage: null }) && asked.length === before)

  // --- the server ------------------------------------------------------------------------------------
  answers.set('key-server', says(200, NEW))
  answers.set('key-two', says(200, OLD))
  answers.set('key-new', says(200, { included: { balance_usd: 1, allowance_usd: 10 } }))
  await server.start()
  check('signed out, nothing', (await fetch(`${server.origin}/api/agents/spend/ollama`)).status === 401)
  check('the server’s key: an admin sees its balance', (await plan(1)).usage?.purchased === 25)
  check('anyone else sees nothing, not even that there is one', same(await plan(2), { usage: null }) && same(await plan(3), { usage: null }))
  check('an own key is that account’s only', (await setKey(2, 'key-two')) === 200 && (await plan(2)).usage?.windows[1]?.used === 60 && same(await plan(3), { usage: null }))
  await Promise.all([plan(2), plan(2), plan(1)])
  check('asked once for each key', balanceAsked('key-two') === 1 && balanceAsked('key-server') === 1)
  check('another key shows its own numbers at once', (await setKey(2, 'key-new')) === 200 && (await plan(2)).usage?.windows[0]?.credit?.used === 9)
  await call(2, 'DELETE', '/api/integrations/ollama')
  check('a removed key shows nothing', same(await plan(2), { usage: null }))
  await setKey(1, 'key-new')
  check('an admin’s own key goes before the server’s', (await plan(1)).usage?.windows[0]?.credit?.of === 10)
  await call(1, 'DELETE', '/api/integrations/ollama')
  check('and without it the server’s is back', (await plan(1)).usage?.purchased === 25)

  let release = () => {}
  answers.set('key-slow', (res) => void (release = () => says(200, NEW)(res)))
  await setKey(3, 'key-slow')
  const waiting = plan(3)
  await waitFor('Ollama is asked', () => balanceAsked('key-slow') === 1)
  await setKey(3, 'key-two')
  release()
  check('a key changed meanwhile: the old one’s numbers are not shown', same(await waiting, { usage: null }) && (await plan(3)).usage?.windows.length === 2)

  answers.set('key-hangs', () => {})
  await setKey(3, 'key-hangs')
  const started = performance.now()
  const hanging = plan(3)
  await waitFor('Ollama hangs', () => balanceAsked('key-hangs') === 1)
  const gone = new AbortController()
  const left = fetch(`${server.origin}/api/agents/spend/ollama`, { headers: { Cookie: `mvlos_sid=${sids[2]}` }, signal: gone.signal }).catch(() => null)
  const spend = await call(3, 'GET', '/api/agents/spend')
  const spent = performance.now() - started
  check(`the other providers’ spend does not wait for it (${Math.round(spent)} ms)`, spend.ok && 'anthropic' in ((await spend.json()) as object) && spent < 2000)
  await sleep(50)
  gone.abort()
  await left
  const late = await hanging
  const took = performance.now() - started
  check(`it is given up on after 5 s (${Math.round(took)} ms)`, late.usage === null && !!late.error && took > 4000 && took < 7000)
  const again = performance.now()
  check('and not waited for again within the minute', !!(await plan(3)).error && performance.now() - again < 1000 && balanceAsked('key-hangs') === 1)
  check('no key or answer of Ollama’s in the log', !server.log.includes('key-') && !server.log.includes(SECRET))

  // --- an Ollama of one's own -------------------------------------------------------------------------
  await server.stop()
  const total = asked.length
  rmSync(selfHosted.data, { recursive: true, force: true })
  Object.assign(selfHosted, { data: server.data })
  await selfHosted.start()
  const res = await fetch(`${selfHosted.origin}/api/agents/spend/ollama`, { headers: { Cookie: `mvlos_sid=${sids[0]}` } })
  check('with OLLAMA_URL elsewhere nothing shows and nothing is asked', res.ok && same(await res.json(), { usage: null }) && !asked.slice(total).some((a) => a.path === '/api/balance'))
} finally {
  await selfHosted.dispose()
  await server.dispose()
  ollama.closeAllConnections()
  ollama.close()
  elsewhere.close()
}
finish()
