// A stand-in for Enable Banking's API, for scripts/bank-check.ts and for trying the Bank app without
// a real bank. It follows https://enablebanking.com/docs/api/reference/ and is strict where the
// real one is: the token's header, claims, age and signature, the fields of a request and nothing
// else, one-use codes, sessions that end, continuation keys that only go with the same request, and
// the "all of the bank's headers, or none" rule. A request for anything about payments is an error
// here and in the check. Every name, number and amount is made up.
//
//   node scripts/bank-mock.ts        prints an application (id and key file) to connect with, and
//                                    listens on BANK_MOCK_PORT (5298): start MvL OS with ENABLE_BANKING_URL

import { generateKeyPairSync, randomUUID, verify, type KeyObject } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

type J = Record<string, unknown>
export type MockTx = { ref?: string; amount: string; currency: string; dir: 'CRDT' | 'DBIT'; status?: string; booked?: string; made?: string; who?: string; text?: string[]; original?: { amount: string; currency: string }; other?: J }
export type MockAccount = { hash: string; iban: string; name: string; product: string; currency: string; balances: { amount: string; currency: string; type: string }[]; tx: MockTx[]; /** The bank gives it without an id: blocked or closed there */ closed?: boolean }
export type MockApp = { id: string; key: KeyObject; redirects: string[]; active: boolean; services: string[]; accounts: MockAccount[] }
export type MockRequest = { method: string; path: string; query: Record<string, string>; app: string; psu: Record<string, string>; body: J | null; status: number }
type Session = { app: string; accounts: Map<string, MockAccount>; until: number; status: string; bank: string }

export const REQUIRED = ['Psu-Ip-Address', 'Psu-User-Agent']
const PSU = ['psu-ip-address', 'psu-user-agent', 'psu-referer', 'psu-accept', 'psu-accept-charset', 'psu-accept-encoding', 'psu-accept-language', 'psu-geo-location']
export const day = (ago: number) => new Date(Date.now() - ago * 864e5).toISOString().slice(0, 10)

export class BankMock {
  apps = new Map<string, MockApp>()
  sessions = new Map<string, Session>()
  requests: MockRequest[] = []
  /** What was wrong with a request, by this mock's own strictness: must stay empty */
  broken: string[] = []
  /** Errors to give next, in order, to paths that match */
  fail: { path: RegExp; status: number; error: string }[] = []
  /** Answers held back until released, for what happens while a bank is slow */
  hold: { path: RegExp; until: Promise<void> } | null = null
  pageSize = 3
  /** Background fetches a day, per account and kind, like many banks */
  background = new Map<string, number>()
  banks = [
    { name: 'Testbank', country: 'NL', psu_types: ['personal', 'business'], maximum_consent_validity: 180 * 86400, beta: false, required_psu_headers: REQUIRED },
    { name: 'Yen Bank', country: 'NL', psu_types: ['personal'], maximum_consent_validity: 90 * 86400, beta: true, required_psu_headers: ['Psu-Ip-Address', 'Psu-Geo-Location'] },
    { name: 'Only Business', country: 'NL', psu_types: ['business'], maximum_consent_validity: 90 * 86400, beta: false },
  ]
  private auths = new Map<string, { app: string; body: J; code?: string }>()
  private codes = new Map<string, string>()
  private pages = new Map<string, { q: string; at: number }>()
  private server: Server | null = null
  url = ''

  async start(port = 0) {
    this.server = createServer((req, res) => void this.handle(req, res).catch((e) => (this.broken.push(String(e)), res.destroy())))
    await new Promise<void>((r) => this.server!.listen(port, '127.0.0.1', r))
    this.url = `http://127.0.0.1:${(this.server.address() as { port: number }).port}`
  }
  stop() {
    this.server?.closeAllConnections()
    this.server?.close()
  }

  addApp(redirects: string[], accounts: MockAccount[], more: Partial<MockApp> = {}) {
    const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
    const id = randomUUID()
    this.apps.set(id, { id, key: publicKey, redirects, active: true, services: ['AIS'], accounts, ...more })
    return { id, pem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() }
  }
  /** The user says yes at the bank: what their browser is sent back with. */
  approve(authUrl: string) {
    const id = new URL(authUrl).searchParams.get('sessionid')!
    const a = this.auths.get(id)!
    const code = randomUUID()
    this.codes.set(code, id)
    return { code, state: String(a.body.state), redirect: String(a.body.redirect_url) }
  }
  authBody = (authUrl: string) => this.auths.get(new URL(authUrl).searchParams.get('sessionid')!)!.body
  count = (path: RegExp, present?: boolean) => this.requests.filter((r) => path.test(r.path) && (present === undefined || Object.keys(r.psu).length > 0 === present)).length

  private token(req: IncomingMessage): string | { error: string } {
    const m = /^Bearer ([\w-]+)\.([\w-]+)\.([\w-]+)$/.exec(String(req.headers.authorization ?? ''))
    if (!m) return { error: 'AUTHORIZATION_NOT_PROVIDED' }
    const [head, body] = [m[1], m[2]].map((p) => JSON.parse(Buffer.from(p, 'base64url').toString('utf8')) as J)
    const now = Date.now() / 1000
    const bad = (why: string) => (this.broken.push(`token: ${why}`), { error: 'UNAUTHORIZED_ACCESS' })
    if (Object.keys(head).sort().join() !== 'alg,kid,typ' || head.typ !== 'JWT' || head.alg !== 'RS256') return bad('header')
    if (Object.keys(body).sort().join() !== 'aud,exp,iat,iss' || body.iss !== 'enablebanking.com' || body.aud !== 'api.enablebanking.com') return bad('claims')
    const { iat, exp } = body as { iat: number; exp: number }
    if (!Number.isInteger(iat) || !Number.isInteger(exp) || iat > now || exp <= now || exp - iat > 86400) return bad('times')
    const app = this.apps.get(String(head.kid))
    if (!app || !verify('RSA-SHA256', Buffer.from(`${m[1]}.${m[2]}`), app.key, Buffer.from(m[3], 'base64url'))) return { error: 'UNAUTHORIZED_ACCESS' }
    return app.id
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', 'http://x')
    const path = url.pathname
    const query = Object.fromEntries(url.searchParams)
    let raw = ''
    for await (const d of req) raw += d
    // The bank's own page, for a browser.
    if (path === '/ais/start') {
      const back = this.approve(`${this.url}${req.url}`)
      const no = `${back.redirect}?${new URLSearchParams({ state: back.state, error: 'access_denied', error_description: 'Cancelled by user' })}`
      return void res.writeHead(200, { 'Content-Type': 'text/html' }).end(`<title>Testbank</title><meta name="viewport" content="width=device-width"><body style="font:18px sans-serif;padding:2rem"><h1>Testbank</h1><p>Share balances and transactions?</p><p><a id="yes" href="${back.redirect}?${new URLSearchParams({ state: back.state, code: back.code })}">Approve</a> <a id="no" href="${no}">Cancel</a>`)
    }
    const psu = Object.fromEntries(Object.entries(req.headers).filter(([k]) => k.startsWith('psu-')).map(([k, v]) => [k, String(v)]))
    const log: MockRequest = { method: req.method ?? '', path, query, app: '', psu, body: raw ? (JSON.parse(raw) as J) : null, status: 0 }
    this.requests.push(log)
    const send = (status: number, body: unknown) => (log.status = status, void res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body)))
    const error = (status: number, code: string) => send(status, { message: `Mock: ${code}`, code: status, error: code, detail: null })
    const strict = (why: string) => (this.broken.push(`${req.method} ${path}: ${why}`), error(422, 'WRONG_REQUEST_PARAMETERS'))
    const only = (o: J, allowed: string[]) => Object.keys(o).find((k) => !allowed.includes(k))
    if (/payment/i.test(path)) return strict('payments')
    const who = this.token(req)
    if (typeof who !== 'string') return error(401, who.error)
    log.app = who
    const app = this.apps.get(who)!
    for (const k of Object.keys(psu)) if (!PSU.includes(k)) return strict(`header ${k}`)
    if (this.hold?.path.test(path)) await this.hold.until
    const at = this.fail.findIndex((f) => f.path.test(path))
    if (at >= 0) {
      const [f] = this.fail.splice(at, 1)
      return error(f.status, f.error)
    }
    if (req.method === 'GET' && path === '/application') return send(200, { name: 'My MvL OS', description: '', kid: app.id, environment: 'PRODUCTION', redirect_urls: app.redirects, active: app.active, countries: ['NL', 'FI', 'DE', 'LT'], services: app.services })
    if (!app.active) return error(403, 'ACCESS_DENIED')
    if (req.method === 'GET' && path === '/aspsps') {
      if (only(query, ['country', 'psu_type', 'service'])) return strict('query')
      if (query.service !== 'AIS' || query.psu_type !== 'personal') return strict('service')
      return send(200, { aspsps: this.banks.filter((b) => b.country === query.country).map((b) => ({ ...b, logo: 'https://example.com/x/', auth_methods: [], bic: 'TESTNL2A' })) })
    }
    if (req.method === 'POST' && path === '/auth') {
      const b = log.body ?? {}
      const access = (b.access ?? {}) as J
      const bank = this.banks.find((x) => x.name === (b.aspsp as J)?.name && x.country === (b.aspsp as J)?.country)
      if (only(b, ['access', 'aspsp', 'state', 'redirect_url', 'psu_type', 'language']) || only(access, ['balances', 'transactions', 'transactions_extended_history', 'valid_until']) || only((b.aspsp ?? {}) as J, ['name', 'country'])) return strict('unknown fields')
      if (!b.state || b.psu_type !== 'personal' || access.balances !== true || access.transactions !== true) return strict('body')
      if (!bank) return error(422, 'WRONG_ASPSP_PROVIDED')
      if (!app.redirects.includes(String(b.redirect_url))) return error(422, 'REDIRECT_URI_NOT_ALLOWED')
      const until = Date.parse(String(access.valid_until))
      if (!/(Z|[+-]\d\d:\d\d)$/.test(String(access.valid_until)) || !(until > Date.now()) || until > Date.now() + bank.maximum_consent_validity * 1000) return strict('valid_until')
      const id = randomUUID()
      this.auths.set(id, { app: app.id, body: b })
      return send(200, { url: `${this.url}/ais/start?sessionid=${id}`, authorization_id: id, psu_id_hash: 'x' })
    }
    if (req.method === 'POST' && path === '/sessions') {
      if (only(log.body ?? {}, ['code'])) return strict('unknown fields')
      const id = this.codes.get(String(log.body?.code))
      const auth = id ? this.auths.get(id) : undefined
      if (!auth || auth.app !== app.id) return error(422, 'WRONG_AUTHORIZATION_CODE')
      this.codes.delete(String(log.body?.code))
      this.auths.delete(id!)
      const session = randomUUID()
      const uids = new Map(app.accounts.map((a) => [randomUUID() as string, a]))
      const until = Date.parse(String((auth.body.access as J).valid_until))
      this.sessions.set(session, { app: app.id, accounts: uids, until, status: 'AUTHORIZED', bank: String((auth.body.aspsp as J).name) })
      return send(200, {
        session_id: session,
        accounts: [...uids].map(([uid, a]) => ({ account_id: { iban: a.iban }, all_account_ids: [{ identification: a.iban, scheme_name: 'IBAN' }], name: a.name, details: null, usage: 'PRIV', cash_account_type: 'CACC', product: a.product, currency: a.currency, ...(a.closed ? {} : { uid }), identification_hash: a.hash, identification_hashes: [a.hash] })),
        aspsp: auth.body.aspsp,
        psu_type: 'personal',
        access: auth.body.access,
      })
    }
    const one = /^\/sessions\/([0-9a-f-]{36})$/.exec(path)
    if (one && req.method === 'DELETE') {
      const s = this.sessions.get(one[1])
      if (!s || s.app !== app.id) return error(404, 'SESSION_DOES_NOT_EXIST')
      s.status = 'CLOSED'
      return send(200, { message: 'OK' })
    }
    const data = /^\/accounts\/([0-9a-f-]{36})\/(balances|transactions)$/.exec(path)
    if (data && req.method === 'GET') {
      const s = [...this.sessions.values()].find((x) => x.accounts.has(data[1]))
      if (!s || s.app !== app.id) return error(404, 'ACCOUNT_DOES_NOT_EXIST')
      if (s.until < Date.now()) s.status = 'EXPIRED'
      if (s.status !== 'AUTHORIZED') return error(401, `${s.status}_SESSION`)
      const needs = this.banks.find((b) => b.name === s.bank)?.required_psu_headers ?? []
      if (Object.keys(psu).length && !needs.every((h) => psu[h.toLowerCase()])) return error(422, 'PSU_HEADER_NOT_PROVIDED')
      const a = s.accounts.get(data[1])!
      const key = `${data[1]}:${data[2]}`
      if (!Object.keys(psu).length && !query.continuation_key) {
        this.background.set(key, (this.background.get(key) ?? 0) + 1)
        if (this.background.get(key)! > 4) return error(429, 'ASPSP_RATE_LIMIT_EXCEEDED')
      }
      if (data[2] === 'balances') {
        if (Object.keys(query).length) return strict('query')
        return send(200, { balances: a.balances.map((b) => ({ name: 'Balance', balance_amount: { currency: b.currency, amount: b.amount }, balance_type: b.type, last_change_date_time: new Date().toISOString(), reference_date: day(0), last_committed_transaction: null })) })
      }
      if (only(query, ['date_from', 'date_to', 'continuation_key', 'transaction_status', 'strategy'])) return strict('query')
      if (query.date_to && !query.date_from) return error(422, 'DATE_TO_WITHOUT_DATE_FROM')
      if (query.strategy !== 'longest' && query.date_from < day(91)) return error(422, 'WRONG_TRANSACTIONS_PERIOD')
      const { continuation_key: k, ...rest } = query
      const q = `${data[1]}?${JSON.stringify(rest)}`
      const page = k ? this.pages.get(k) : { q, at: 0 }
      if (!page || page.q !== q) return this.broken.push('continuation key with another request'), error(422, 'WRONG_CONTINUATION_KEY')
      const all = a.tx.filter((t) => (t.booked ?? t.made ?? day(0)) >= query.date_from)
      // The second page is empty and goes on, as their FAQ says can happen.
      const empty = page.at === this.pageSize && !k?.startsWith('again')
      const list = empty ? [] : all.slice(page.at, page.at + this.pageSize)
      const next = empty ? page.at : page.at + this.pageSize
      const more = empty || next < all.length
      const nextKey = more ? `${empty ? 'again' : 'page'}-${randomUUID()}` : null
      if (nextKey) this.pages.set(nextKey, { q, at: next })
      return send(200, { transactions: list.map(txOf), continuation_key: nextKey })
    }
    return strict('unknown path')
  }
}

const txOf = (t: MockTx) => ({
  entry_reference: t.ref ?? null,
  transaction_amount: { currency: t.currency, amount: t.amount },
  creditor: t.dir === 'DBIT' && t.who ? { name: t.who } : null,
  debtor: t.dir === 'CRDT' && t.who ? { name: t.who } : null,
  creditor_account: { iban: 'NL02ABNA0123456789' },
  credit_debit_indicator: t.dir,
  status: t.status ?? 'BOOK',
  booking_date: t.booked ?? null,
  value_date: t.booked ?? null,
  transaction_date: t.made ?? null,
  remittance_information: t.text ?? [],
  exchange_rate: t.original ? { unit_currency: t.original.currency, instructed_amount: t.original } : null,
  transaction_id: randomUUID(),
  ...t.other,
})

/** Made-up accounts to look at: a daily one, a yen one. */
export function sampleAccounts(): MockAccount[] {
  const shops: [string, string, string][] = [['Bakkerij Zomer', '4.85', 'Pin payment'], ['Greengrocer Lane', '23.17', 'Card payment'], ['City Transit', '3.20', 'Travel'], ['Corner Books', '18.50', 'Card payment'], ['Noodle House', '16.90', 'Card payment']]
  const tx: MockTx[] = [
    { ref: 'P1', amount: '12.40', currency: 'EUR', dir: 'DBIT', status: 'PDNG', made: day(0), who: 'Noodle House', text: ['Card payment, not booked yet'] },
    { ref: 'S1', amount: '11.99', currency: 'EUR', dir: 'DBIT', booked: day(2), who: 'Spotify AB', text: ['Spotify P2A3B4C5 Stockholm'] },
    { ref: 'H1', amount: '14.21', currency: 'EUR', dir: 'DBIT', booked: day(5), who: 'Hosting Example Inc', text: ['VPS plan'], original: { amount: '15.00', currency: 'USD' } },
    { ref: 'W1', amount: '2450.00', currency: 'EUR', dir: 'CRDT', booked: day(8), who: 'Example Works BV', text: ['Salary'] },
    { ref: 'R1', amount: '895.00', currency: 'EUR', dir: 'DBIT', booked: day(9), who: 'Example Housing', text: ['Rent'] },
    { ref: 'S0', amount: '11.99', currency: 'EUR', dir: 'DBIT', booked: day(32), who: 'Spotify AB', text: ['Spotify P1Z9Y8X7 Stockholm'] },
    ...Array.from({ length: 40 }, (_, i): MockTx => ({ ref: `C${i}`, amount: shops[i % 5][1], currency: 'EUR', dir: 'DBIT', booked: day(1 + i * 2), who: shops[i % 5][0], text: [shops[i % 5][2]] })),
  ]
  return [
    { hash: 'hash-daily', iban: 'NL91ABNA0417164300', name: 'T. Ester', product: 'Daily account', currency: 'EUR', balances: [{ amount: '1843.27', currency: 'EUR', type: 'CLBD' }, { amount: '1830.87', currency: 'EUR', type: 'ITAV' }], tx },
    { hash: 'hash-yen', iban: 'NL20INGB0001234567', name: 'T. Ester', product: 'Travel account', currency: 'JPY', balances: [{ amount: '48200', currency: 'JPY', type: 'ITAV' }], tx: [{ ref: 'Y1', amount: '1280', currency: 'JPY', dir: 'DBIT', booked: day(3), who: 'Ramen Example', text: ['Tokyo'] }, { ref: 'Y2', amount: '50000', currency: 'JPY', dir: 'CRDT', booked: day(12), who: 'T. Ester', text: ['Top-up'] }] },
  ]
}

if (process.argv[1] === import.meta.filename) {
  const mock = new BankMock()
  await mock.start(Number(process.env.BANK_MOCK_PORT) || 5298)
  const origin = (process.env.PUBLIC_URL ?? 'https://desk.example.com').replace(/\/+$/, '')
  const app = mock.addApp([`${origin}/api/bank/callback`], sampleAccounts())
  const file = join(tmpdir(), `${app.id}.pem`)
  writeFileSync(file, app.pem, { mode: 0o600 })
  console.log(JSON.stringify({ url: mock.url, id: app.id, key: file }))
}
