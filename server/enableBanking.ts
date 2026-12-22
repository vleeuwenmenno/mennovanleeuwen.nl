import { createHash, createPrivateKey, createPublicKey, sign, type KeyObject } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import { clientAddress, guardedFetch, isPrivate, readCapped, rethrowEgress } from './egress.ts'
import { HttpError, publicOrigin } from './http.ts'
import { privateFetch } from './privateRequest.ts'

// Enable Banking's API (https://enablebanking.com/docs/api/reference/), the part that reads account
// information: the bank list, the consent flow, a session, balances and transactions. Nothing here
// can pay: their payment endpoints are not in this file, and must not be added.
//
// Every request carries a JWT signed with the account's own application key (RS256, node:crypto).
// ENABLE_BANKING_URL points it at a stand-in for the checks (scripts/bank-check.ts); there is no
// server-wide application or key.

export const API_DEFAULT = 'https://api.enablebanking.com'
const base = () => (process.env.ENABLE_BANKING_URL || API_DEFAULT).replace(/\/+$/, '')
const MAX_JSON = 16 * 1024 * 1024
const TIMEOUT = 60_000

export type EbApp = { appId: string; key: string }

// --- the key ---------------------------------------------------------------------------------------

const MAX_PEM = 16 * 1024
/** The private key as pasted or read from its file: an RSA private key in PEM, returned the same way every time, or an error that says what is wrong. Never repeats any of it. */
export function readPrivateKey(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) throw new HttpError(400, 'Choose the private key file, or paste what is in it')
  if (raw.length > MAX_PEM) throw new HttpError(400, 'That is too long for a private key file')
  const text = raw.replace(/\r\n?/g, '\n').trim()
  if (/-----BEGIN ENCRYPTED PRIVATE KEY-----|^Proc-Type:.*ENCRYPTED/m.test(text)) throw new HttpError(400, 'That key is locked with a password. Use the file as Enable Banking gave it')
  if (/-----BEGIN (?:RSA )?PUBLIC KEY-----|-----BEGIN CERTIFICATE-----/.test(text) && !/PRIVATE KEY-----/.test(text)) throw new HttpError(400, 'That is the public key or certificate. The private key is the .pem file your browser downloaded when you added the application')
  const pem = /^-----BEGIN ((?:RSA )?PRIVATE KEY)-----\n[A-Za-z0-9+/=\s]+\n-----END \1-----$/.exec(text)
  if (!pem) throw new HttpError(400, 'That is not a private key file. It starts with -----BEGIN PRIVATE KEY-----')
  let key: KeyObject
  try {
    key = createPrivateKey({ key: text, format: 'pem' })
  } catch {
    throw new HttpError(400, 'That private key could not be read: copy the whole file, first and last line included')
  }
  if (key.asymmetricKeyType !== 'rsa') throw new HttpError(400, 'That is not an RSA key. Use the key Enable Banking made with your application')
  const bits = key.asymmetricKeyDetails?.modulusLength ?? 0
  if (bits < 2048 || bits > 8192) throw new HttpError(400, `That RSA key is ${bits} bits; it must be 2048 to 8192`)
  return key.export({ type: 'pkcs8', format: 'pem' }).toString()
}

/** A short name for a key, made from its public half: enough to tell two apart, no use to anyone else. */
export function keyFingerprint(pem: string): string {
  const der = createPublicKey(createPrivateKey(pem)).export({ type: 'spki', format: 'der' })
  return createHash('sha256').update(der).digest('hex').slice(0, 16).match(/.{4}/g)!.join(' ')
}

/** The application id, a UUID. A file name (<id>.pem) is what people have at hand, so that counts too. */
export function readAppId(raw: unknown): string {
  const id = (typeof raw === 'string' ? raw.trim() : '').replace(/\.pem$/i, '').toLowerCase()
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) throw new HttpError(400, 'The application id looks like aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee. It is also the name of the key file')
  return id
}

const b64 = (v: string | Buffer) => Buffer.from(v).toString('base64url')
/** A token for one request: five minutes, dated a little back so a clock a few seconds ahead is no trouble. */
export function appToken(app: EbApp, now = Date.now()): string {
  const iat = Math.floor(now / 1000) - 30
  const head = b64(JSON.stringify({ typ: 'JWT', alg: 'RS256', kid: app.appId }))
  const body = b64(JSON.stringify({ iss: 'enablebanking.com', aud: 'api.enablebanking.com', iat, exp: iat + 330 }))
  return `${head}.${body}.${sign('RSA-SHA256', Buffer.from(`${head}.${body}`), app.key).toString('base64url')}`
}

// --- errors ----------------------------------------------------------------------------------------

/** What went wrong, as the rest of the server acts on it. `code` is Enable Banking's own error name. */
export type EbProblem = 'expired' | 'revoked' | 'limited' | 'bank' | 'psu' | 'period' | 'key' | 'account' | 'other'
export class EbError extends HttpError {
  problem: EbProblem
  code: string
  constructor(status: number, problem: EbProblem, code: string, message: string) {
    super(status, message)
    this.problem = problem
    this.code = code
  }
}

// By the error's name, not the status: their docs say a 401 can mean several things.
const PROBLEMS: Record<string, [EbProblem, number, string]> = {
  EXPIRED_SESSION: ['expired', 409, 'The bank ended the consent: renew it'],
  REVOKED_SESSION: ['revoked', 409, 'The consent was withdrawn: connect the bank again'],
  CLOSED_SESSION: ['revoked', 409, 'The consent was ended: connect the bank again'],
  SESSION_DOES_NOT_EXIST: ['revoked', 409, 'Enable Banking no longer knows this consent: connect the bank again'],
  WRONG_SESSION_STATUS: ['revoked', 409, 'This consent is no longer good: connect the bank again'],
  ASPSP_RATE_LIMIT_EXCEEDED: ['limited', 429, 'The bank does not allow more requests for now'],
  ASPSP_ERROR: ['bank', 502, 'The bank could not answer: try again later'],
  ASPSP_TIMEOUT: ['bank', 502, 'The bank took too long to answer: try again later'],
  ASPSP_PSU_ACTION_REQUIRED: ['bank', 409, 'The bank wants you to do something first: open its own app or site, then try again'],
  PSU_HEADER_NOT_PROVIDED: ['psu', 502, 'The bank asked for details of your browser that this server did not have'],
  PSU_HEADER_INVALID: ['psu', 502, 'The bank did not accept the details of your browser'],
  WRONG_TRANSACTIONS_PERIOD: ['period', 400, 'The bank does not give transactions that far back'],
  ACCOUNT_DOES_NOT_EXIST: ['account', 404, 'The bank no longer gives this account'],
  ASPSP_ACCOUNT_NOT_ACCESSIBLE: ['account', 404, 'The bank no longer gives this account'],
  UNAUTHORIZED_ACCESS: ['key', 409, 'Enable Banking did not accept the application id and key'],
  AUTHORIZATION_NOT_PROVIDED: ['key', 409, 'Enable Banking did not accept the application id and key'],
  ACCESS_DENIED: ['key', 409, 'Enable Banking refused: the application is not active, or may not read account information'],
  NO_ACCOUNTS_ADDED: ['key', 409, 'No bank accounts are linked to your application yet: use "Activate by linking accounts" at Enable Banking first'],
  REDIRECT_URI_NOT_ALLOWED: ['key', 409, 'Your application does not have this server\'s redirect URL: add it at Enable Banking, exactly as shown here'],
  WRONG_ASPSP_PROVIDED: ['other', 409, 'Enable Banking does not know that bank by this name any more: pick it from the list again'],
  EXPIRED_AUTHORIZATION_CODE: ['other', 409, 'That took too long: connect the bank again'],
  WRONG_AUTHORIZATION_CODE: ['other', 409, 'That sign-in could not be used: connect the bank again'],
}

function failure(status: number, body: unknown): EbError {
  const code = body && typeof body === 'object' && typeof (body as { error?: unknown }).error === 'string' ? (body as { error: string }).error.slice(0, 60) : ''
  const known = Object.hasOwn(PROBLEMS, code) ? PROBLEMS[code] : undefined
  if (known) return new EbError(known[1], known[0], code, known[2])
  if (status === 429) return new EbError(429, 'limited', code, 'Too many requests for now')
  if (status === 401 || status === 403) return new EbError(409, 'key', code, 'Enable Banking did not accept the application id and key')
  if (status === 408 || status >= 500) return new EbError(502, 'bank', code, 'Enable Banking could not answer: try again later')
  // Its own message can quote what was sent, so only the error's name goes on.
  return new EbError(502, 'other', code, `Enable Banking answered ${status}${/^[A-Z_]+$/.test(code) ? ` (${code})` : ''}`)
}

// --- requests --------------------------------------------------------------------------------------

/**
 * The "PSU headers": they tell the bank its customer is there, asking for this now, which lifts its
 * limit on fetches in the background. Only ever built from a request that customer's own browser has
 * open (server/agents.ts presence, the app's Refresh), never for a task or a queued message.
 */
export type PsuHeaders = Record<string, string>
export function psuHeaders(req: IncomingMessage): PsuHeaders | null {
  const ip = clientAddress(req)
  // An address on the server's own network says nothing to a bank.
  if (!ip || isPrivate(ip)) return null
  const h = (name: string) => {
    const v = req.headers[name]
    return typeof v === 'string' && v && v.length < 1000 && /^[\x20-\x7e]+$/.test(v) ? v : null
  }
  const agent = h('user-agent')
  if (!agent) return null
  const out: PsuHeaders = { 'Psu-Ip-Address': ip, 'Psu-User-Agent': agent, 'Psu-Referer': publicOrigin(req) }
  for (const [name, from] of [['Psu-Accept', 'accept'], ['Psu-Accept-Charset', 'accept-charset'], ['Psu-Accept-Encoding', 'accept-encoding'], ['Psu-Accept-language', 'accept-language']] as const) {
    const v = h(from)
    if (v) out[name] = v
  }
  return out
}
/** Whether these cover what the bank requires: its rule is all of them or none. */
export const coversPsu = (headers: PsuHeaders, required: readonly string[]) => {
  const have = new Set(Object.keys(headers).map((k) => k.toLowerCase()))
  return required.every((k) => have.has(k.toLowerCase()))
}

async function call(app: EbApp, method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown, psu?: PsuHeaders | null): Promise<unknown> {
  const init: RequestInit = {
    method,
    headers: { Accept: 'application/json', Authorization: `Bearer ${appToken(app)}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(psu ?? {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    // The token must not follow a redirect to another host.
    redirect: 'manual',
    signal: AbortSignal.timeout(TIMEOUT),
  }
  // A stand-in the operator named may be on this machine; the real API goes the guarded way.
  const res = await (process.env.ENABLE_BANKING_URL ? privateFetch(`${base()}${path}`, init) : guardedFetch(null, `${base()}${path}`, init)).catch((e: unknown) => {
    rethrowEgress(e)
    if (e instanceof HttpError) throw e
    return null
  })
  if (!res) throw new EbError(502, 'bank', '', 'Enable Banking did not answer: try again later')
  const text = (await readCapped(res, MAX_JSON)).toString('utf8')
  let data: unknown = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    /* not JSON: an error page */
  }
  if (!res.ok) throw failure(res.status, data)
  if (!data || typeof data !== 'object') throw new EbError(502, 'other', '', 'Enable Banking sent an answer this server does not understand')
  return data
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})
const text = (v: unknown, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const id = (v: string) => encodeURIComponent(v)

export type EbApplication = { name: string; environment: 'PRODUCTION' | 'SANDBOX'; active: boolean; redirects: string[]; countries: string[]; services: string[] }
export async function getApplication(app: EbApp): Promise<EbApplication> {
  const d = obj(await call(app, 'GET', '/application'))
  return {
    name: text(d.name, 100),
    environment: d.environment === 'SANDBOX' ? 'SANDBOX' : 'PRODUCTION',
    active: d.active === true,
    redirects: list(d.redirect_urls).filter((x): x is string => typeof x === 'string'),
    countries: list(d.countries).filter((x): x is string => typeof x === 'string' && /^[A-Z]{2}$/.test(x)),
    services: list(d.services).filter((x): x is string => typeof x === 'string'),
  }
}

export type EbBank = { name: string; country: string; beta: boolean; maxValidity: number; psuHeaders: string[] }
/** The banks in a country that give account information to a private person. */
export async function getBanks(app: EbApp, country: string): Promise<EbBank[]> {
  const d = obj(await call(app, 'GET', `/aspsps?${new URLSearchParams({ country, psu_type: 'personal', service: 'AIS' })}`))
  return list(d.aspsps).flatMap((x) => {
    const b = obj(x)
    const name = text(b.name, 200), where = text(b.country, 2)
    const max = b.maximum_consent_validity
    if (!name || where !== country || typeof max !== 'number' || !(max > 0) || !list(b.psu_types).includes('personal')) return []
    return [{ name, country: where, beta: b.beta === true, maxValidity: max, psuHeaders: list(b.required_psu_headers).filter((h): h is string => typeof h === 'string').slice(0, 20) }]
  })
}

/** Starts a consent for balances and transactions, and nothing more; answers the page to send the user to. */
export async function startAuthorization(app: EbApp, o: { bank: { name: string; country: string }; validUntil: Date; state: string; redirect: string }): Promise<string> {
  const d = obj(
    await call(app, 'POST', '/auth', {
      // No extended history: that can cost the user a second approval, and more than is needed.
      access: { balances: true, transactions: true, transactions_extended_history: false, valid_until: o.validUntil.toISOString() },
      aspsp: { name: o.bank.name, country: o.bank.country },
      state: o.state,
      redirect_url: o.redirect,
      psu_type: 'personal',
    }),
  )
  let url: URL | null = null
  try {
    url = new URL(String(d.url))
  } catch {
    /* refused below */
  }
  // The browser is sent here, so only their own pages count (or the stand-in's).
  const theirs = !!url && url.protocol === 'https:' && (url.hostname === 'enablebanking.com' || url.hostname.endsWith('.enablebanking.com'))
  const standIn = !!url && !!process.env.ENABLE_BANKING_URL && url.origin === new URL(base()).origin
  if (!url || !(theirs || standIn)) throw new EbError(502, 'other', '', 'Enable Banking sent an address this server does not trust')
  return url.href
}

export type EbAccount = { uid: string | null; hash: string; number: string; name: string; details: string; product: string; currency: string; kind: string }
export type EbSession = { session: string; accounts: EbAccount[]; validUntil: number | null }
/** Swaps the code the bank's page came back with for a session and its accounts. */
export async function createSession(app: EbApp, code: string): Promise<EbSession> {
  const d = obj(await call(app, 'POST', '/sessions', { code }))
  const session = text(d.session_id, 100)
  if (!session) throw new EbError(502, 'other', '', 'Enable Banking sent no session')
  const until = Date.parse(String(obj(d.access).valid_until ?? ''))
  return {
    session,
    validUntil: Number.isFinite(until) ? until : null,
    accounts: list(d.accounts).flatMap((x) => {
      const a = obj(x)
      const hash = text(a.identification_hash, 1000)
      if (!hash) return []
      const ids = obj(a.account_id)
      return [{
        uid: text(a.uid, 100) || null,
        hash,
        number: text(ids.iban, 40) || text(obj(ids.other).identification, 40) || text(obj(list(a.all_account_ids)[0]).identification, 40),
        name: text(a.name, 140),
        details: text(a.details, 140),
        product: text(a.product, 140),
        currency: /^[A-Z]{3}$/.test(text(a.currency)) ? text(a.currency) : 'XXX',
        kind: text(a.cash_account_type, 10),
      }]
    }),
  }
}

/** Ends a session, and the bank's consent with it where the bank allows. */
export async function deleteSession(app: EbApp, session: string, psu?: PsuHeaders | null) {
  await call(app, 'DELETE', `/sessions/${id(session)}`, undefined, psu)
}

export async function getBalances(app: EbApp, uid: string, psu: PsuHeaders | null): Promise<Record<string, unknown>[]> {
  const d = obj(await call(app, 'GET', `/accounts/${id(uid)}/balances`, undefined, psu))
  if (!Array.isArray(d.balances)) throw new EbError(502, 'other', '', 'The bank sent no balances')
  return d.balances.map(obj)
}

const MAX_PAGES = 500
/**
 * Every transaction from a day on, all pages. The other parameters stay the same from page to page,
 * and an empty page with a continuation key is not the end (their FAQ on continuation keys). It is all or
 * nothing: a page that fails fails the whole read, so half a list never replaces a whole one.
 */
export async function getTransactions(app: EbApp, uid: string, from: string, strategy: 'default' | 'longest', psu: PsuHeaders | null): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = []
  const seen = new Set<string>()
  let next: string | null = null
  for (let page = 0; page < MAX_PAGES; page++) {
    const q = new URLSearchParams({ date_from: from, strategy, ...(next ? { continuation_key: next } : {}) })
    const d = obj(await call(app, 'GET', `/accounts/${id(uid)}/transactions?${q}`, undefined, psu))
    if (!Array.isArray(d.transactions)) throw new EbError(502, 'other', '', 'The bank sent no transactions')
    out.push(...d.transactions.map(obj))
    const key = typeof d.continuation_key === 'string' && d.continuation_key ? d.continuation_key : null
    if (!key) return out
    if (seen.has(key)) throw new EbError(502, 'bank', '', 'The bank kept sending the same page: try again later')
    seen.add(key)
    next = key
  }
  throw new EbError(502, 'bank', '', 'The bank sent more pages than this server reads')
}
