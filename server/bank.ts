import { randomBytes, randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { isIP } from 'node:net'
import { BANK_RETENTION, BANK_RETENTION_DEFAULT, CONSENT_SOON_DAYS, DEFAULT_BANK_MODELS, type BankModels } from '../src/data/bankRules.ts'
import { currentUser, sessionBinding, sessionKey, type User } from './auth.ts'
import { bankText, fromUnits, maskNumber, tidyAmount, units } from './bankMoney.ts'
import { database, decrypt, encrypt, onUserGone, privateDigest, sha256 } from './db.ts'
import { isPrivate } from './egress.ts'
import { coversPsu, createSession, deleteSession, EbError, getApplication, getBalances, getBanks, getTransactions, keyFingerprint, psuHeaders, readAppId, readPrivateKey, startAuthorization, type EbApp, type EbBank, type EbSession, type PsuHeaders } from './enableBanking.ts'
import { HttpError, json, publicOrigin, readJson, redirect } from './http.ts'
import { notify } from './notifier.ts'
import { sharedProviderJob, withProviderLifetime } from './privateRequest.ts'
import { checkRoom } from './quota.ts'

// Bank accounts, read only, through Enable Banking (server/enableBanking.ts): each account registers
// its own application there and links its own banks. Nothing is shared between accounts, there is no
// key of the server's to fall back on, and nothing here can pay.
//
// The settings card, the Bank app and the agents' bank tools (server/agentBank.ts) all read the
// same cache. Banks limit how often an account may be asked while its owner is not there (four
// times a day is common), so a fetch says honestly which it is: with the headers of the user's own
// open request, or as one in the background, which has a budget and a long minimum age. Nothing polls
// on its own.

const NAME = 'enablebanking'
const DAY = 864e5
const STATE_TTL = Number(process.env.BANK_STATE_TTL_MS) || 15 * 60_000
/** Fetches without the user there, per account and kind (balances, transactions), in any 24 hours. */
const BACKGROUND_A_DAY = 4
/** How old the cache must be before a bank is asked again: with the user there, when they press Refresh, and without them. */
const AGE = { present: 15 * 60_000, asked: 60_000, background: 6 * 3600_000 }
/** Enable Banking's advice after a bank's limit is to try again after six hours; an hour when the user was there, as those limits are for the background. */
const LIMITED_MS = 6 * 3600_000
/** After an error at the bank: longer each time. */
const BACKOFF = [60_000, 3600_000, 2 * 3600_000, 4 * 3600_000]
/** Read again this far back each time, so bookings that arrive late or change are caught. */
const OVERLAP_DAYS = 14
const MAX_CONNECTIONS = 20


// --- the link's generation --------------------------------------------------------------------------

// Moves on every new key, disconnect and account removal: work that began before ends, and nothing it
// still brings back is stored or shown.
const versions = new Map<number, number>()
const changes = new Set<(id: number) => void>()
const versionOf = (id: number) => versions.get(id) ?? 0
function bump(id: number) {
  versions.set(id, versionOf(id) + 1)
  for (const fn of changes) fn(id)
  for (const k of banks.keys()) if (k.startsWith(`${id}|`)) banks.delete(k)
}
onUserGone(bump)
const subscribe = (id: number) => (end: () => void) => {
  const listen = (changed: number) => { if (changed === id) end() }
  changes.add(listen)
  return () => { changes.delete(listen) }
}
const assertVersion = (id: number, version: number) => () => {
  if (versionOf(id) !== version || !database().prepare('SELECT 1 FROM users WHERE id = ? AND banned_at IS NULL').get(id)) throw new HttpError(409, 'The bank connection changed meanwhile: try again')
}
/** Work under the link as it is now: ended when the key is replaced, the bank disconnected or the account gone. */
const underLink = <T>(user: Pick<User, 'id'>, work: () => Promise<T>) => withProviderLifetime(assertVersion(user.id, versionOf(user.id)), subscribe(user.id), work)

// --- the application -------------------------------------------------------------------------------

type StoredApp = EbApp & { fingerprint: string; name: string; environment: 'PRODUCTION' | 'SANDBOX'; countries: string[] }
function appOf(user: Pick<User, 'id'>): StoredApp | null {
  const row = database().prepare('SELECT secret FROM integrations WHERE user_id = ? AND name = ?').get(user.id, NAME) as { secret: string } | undefined
  if (!row) return null
  try {
    return JSON.parse(decrypt(row.secret)) as StoredApp
  } catch {
    return null
  }
}
function mustApp(user: Pick<User, 'id'>): StoredApp {
  const app = appOf(user)
  if (!app) throw new HttpError(409, 'Add your Enable Banking application first')
  return app
}

/** Where the bank's page comes back to, as it must be registered at Enable Banking, letter for letter. */
const callbackOf = (origin: string) => `${origin}/api/bank/callback`
/** Why this server cannot be come back to, or null: Enable Banking only takes a public https address. */
export function addressProblem(raw = process.env.PUBLIC_URL): string | null {
  const tell = 'Connecting a bank will not work here: '
  if (!raw) return `${tell}this server's public address (PUBLIC_URL) is not set.`
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    return `${tell}this server's public address (PUBLIC_URL) is not a web address.`
  }
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (u.protocol !== 'https:') return `${tell}this server's address must start with https://.`
  if (isIP(host) ? isPrivate(host) : !host.includes('.') || /\.(localhost|local|internal|lan|home|test|invalid)$/.test(host)) return `${tell}${u.host} is not a public address.`
  return null
}

/** Checks the id and key with Enable Banking, then stores them encrypted. Another application's banks and cached data go. */
async function setApp(req: IncomingMessage, user: User, body: { appId?: unknown; key?: unknown }) {
  const appId = readAppId(body?.appId)
  const key = readPrivateKey(body?.key)
  const about = await underLink(user, () => getApplication({ appId, key })).catch((e) => {
    if (e instanceof EbError && e.problem === 'key') throw new HttpError(400, 'Enable Banking did not accept that id and key together. Check that both are from the same application')
    throw e
  })
  if (about.services.length && !about.services.includes('AIS')) throw new HttpError(400, 'That application may not read account information. Add a new one at Enable Banking for account information')
  if (!about.active) throw new HttpError(400, 'That application is not active yet. At Enable Banking, open it and use "Activate by linking accounts" first')
  const callback = callbackOf(publicOrigin(req))
  if (about.redirects.length && !about.redirects.includes(callback)) throw new HttpError(400, `That application does not have this server's redirect URL. Edit it at Enable Banking and add exactly ${callback}`)
  await endEverything(user, psuHeaders(req))
  const app: StoredApp = { appId, key, fingerprint: keyFingerprint(key), name: about.name, environment: about.environment, countries: about.countries }
  database()
    .prepare('INSERT INTO integrations (user_id, name, secret, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (user_id, name) DO UPDATE SET secret = excluded.secret')
    .run(user.id, NAME, encrypt(JSON.stringify(app)), Date.now())
  bump(user.id)
}

/**
 * Forgets everything: the key, every connection, its accounts and all that was cached. What was here is
 * gone first; then Enable Banking is asked to end each session. Answers how many it did not confirm.
 */
async function endEverything(user: Pick<User, 'id'>, psu: PsuHeaders | null): Promise<{ unconfirmed: number }> {
  const db = database()
  const app = appOf(user)
  const sessions = (db.prepare('SELECT session FROM bank_connections WHERE user_id = ?').all(user.id) as { session: string }[]).flatMap((r) => open(r.session) ?? [])
  db.prepare('DELETE FROM bank_auths WHERE user_id = ?').run(user.id)
  db.prepare('DELETE FROM bank_connections WHERE user_id = ?').run(user.id)
  db.prepare('DELETE FROM integrations WHERE user_id = ? AND name = ?').run(user.id, NAME)
  bump(user.id)
  if (!app) return { unconfirmed: sessions.length }
  const done = await Promise.all(sessions.map((s) => endSession(app, s, psu)))
  return { unconfirmed: done.filter((ok) => !ok).length }
}
/** Disconnects the account's banks (Settings, and server/users.ts when the account is deleted). */
export const disconnectBank = (user: Pick<User, 'id'>, psu: PsuHeaders | null = null) => endEverything(user, psu)

/** Ends a session at Enable Banking; one that is over already counts as ended. */
const endSession = (app: EbApp, session: string, psu: PsuHeaders | null) =>
  deleteSession(app, session, psu).then(
    () => true,
    (e) => e instanceof EbError && (e.problem === 'expired' || e.problem === 'revoked'),
  )

const open = <T = string>(sealed: string | null): T | null => {
  if (!sealed) return null
  try {
    return JSON.parse(decrypt(sealed)) as T
  } catch {
    return null
  }
}
const seal = (v: unknown) => encrypt(JSON.stringify(v))

// --- settings --------------------------------------------------------------------------------------

export function bankModels(userId: number): BankModels {
  const row = database().prepare('SELECT models FROM bank_settings WHERE user_id = ?').get(userId) as { models: string | null } | undefined
  if (!row?.models) return DEFAULT_BANK_MODELS
  try {
    return modelsOf(JSON.parse(row.models))
  } catch {
    return { own: false, models: [] }
  }
}
function modelsOf(v: unknown): BankModels {
  const o = (v && typeof v === 'object' ? v : {}) as { own?: unknown; models?: unknown }
  const models = Array.isArray(o.models) ? [...new Set(o.models.filter((x): x is string => typeof x === 'string' && /^[\w.:/@+-]{1,160}$/.test(x)))].slice(0, 100) : []
  return { own: o.own === true, models }
}
function retentionOf(userId: number): number {
  const row = database().prepare('SELECT retention FROM bank_settings WHERE user_id = ?').get(userId) as { retention: number | null } | undefined
  return BANK_RETENTION.includes(Number(row?.retention)) ? Number(row!.retention) : BANK_RETENTION_DEFAULT
}
function saveSettings(user: User, body: { models?: unknown; retention?: unknown }) {
  const db = database()
  if (body?.retention !== undefined && !BANK_RETENTION.includes(Number(body.retention))) throw new HttpError(400, `Keep transactions for ${BANK_RETENTION.join(', ')} days`)
  if (body?.models !== undefined && (!body.models || typeof body.models !== 'object')) throw new HttpError(400, 'Say which models may see bank data')
  db.prepare('INSERT OR IGNORE INTO bank_settings (user_id) VALUES (?)').run(user.id)
  if (body?.models !== undefined) db.prepare('UPDATE bank_settings SET models = ? WHERE user_id = ?').run(JSON.stringify(modelsOf(body.models)), user.id)
  if (body?.retention !== undefined) {
    db.prepare('UPDATE bank_settings SET retention = ? WHERE user_id = ?').run(Number(body.retention), user.id)
    prune(user.id)
  }
}
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10)
const prune = (userId: number) => void database().prepare('DELETE FROM bank_transactions WHERE user_id = ? AND day < ?').run(userId, dayOf(Date.now() - retentionOf(userId) * DAY))

// --- connecting a bank -----------------------------------------------------------------------------

const banks = new Map<string, { at: number; list: EbBank[] }>()
async function banksIn(user: User, raw: unknown, fresh = false): Promise<EbBank[]> {
  const country = String(raw ?? '').toUpperCase()
  if (!/^[A-Z]{2}$/.test(country)) throw new HttpError(400, 'Pick a country')
  const key = `${user.id}|${country}`
  const hit = banks.get(key)
  if (!fresh && hit && Date.now() - hit.at < 3600_000) return hit.list
  const list = (await underLink(user, () => getBanks(mustApp(user), country))).sort((a, b) => a.name.localeCompare(b.name))
  banks.set(key, { at: Date.now(), list })
  return list
}

type PendingAuth = { bank: string; country: string; validUntil: number; psuHeaders: string[]; back: 'desktop' | 'agents'; renew: string | null }

/** Starts a consent and answers the page to go to. The state it comes back with is kept here only as a hash. */
async function startConnect(req: IncomingMessage, user: User, body: { country?: unknown; bank?: unknown; back?: unknown; renew?: unknown }): Promise<{ url: string }> {
  const problem = addressProblem()
  if (problem) throw new HttpError(409, problem)
  const session = sessionKey(req)
  if (!session) throw new HttpError(401, 'Not signed in')
  const renew = typeof body?.renew === 'string' ? connectionOf(user, body.renew) : null
  if (!renew && (database().prepare('SELECT COUNT(*) AS n FROM bank_connections WHERE user_id = ?').get(user.id) as { n: number }).n >= MAX_CONNECTIONS) throw new HttpError(409, `At most ${MAX_CONNECTIONS} bank connections`)
  const country = renew?.country ?? body?.country
  const name = renew?.bank ?? body?.bank
  // Asked again each time: a bank that changed its name must be picked by the new one.
  const bank = (await banksIn(user, country, true)).find((b) => b.name === name)
  if (!bank) throw new HttpError(renew ? 409 : 400, renew ? `Enable Banking has no bank called ${renew.bank} now: it may have a new name. Connect it again from the list; your accounts are recognised` : 'Pick a bank from the list')
  const now = Date.now()
  // As long as the bank allows, a minute less for clocks that differ.
  const validUntil = now + bank.maxValidity * 1000 - 60_000
  if (validUntil <= now) throw new HttpError(409, 'That bank does not give a consent long enough to use')
  const state = randomBytes(32).toString('base64url')
  const pending: PendingAuth = { bank: bank.name, country: bank.country, validUntil, psuHeaders: bank.psuHeaders, back: body?.back === 'agents' ? 'agents' : 'desktop', renew: renew?.id ?? null }
  const url = await underLink(user, () => startAuthorization(mustApp(user), { bank, validUntil: new Date(validUntil), state, redirect: callbackOf(publicOrigin(req)) }))
  const db = database()
  db.prepare('DELETE FROM bank_auths WHERE expires_at < ?').run(Date.now())
  db.prepare('DELETE FROM bank_auths WHERE user_id = ? AND state NOT IN (SELECT state FROM bank_auths WHERE user_id = ? ORDER BY expires_at DESC LIMIT 4)').run(user.id, user.id)
  db.prepare('INSERT INTO bank_auths (state, user_id, session, data, expires_at) VALUES (?, ?, ?, ?, ?)').run(sha256(state), user.id, session, JSON.stringify(pending), Date.now() + STATE_TTL)
  return { url }
}

type Result = 'ok' | 'denied' | 'empty' | 'signin' | 'expired' | 'error'
const backTo = (where: PendingAuth['back'], result: Result) => (where === 'agents' ? `/agents/settings/bank?bank=${result}` : `/?open=settings&section=integrations&sub=bank&bank=${result}`)

/**
 * GET /api/bank/callback: back from the bank. A cross-site navigation, so the session cookie comes along
 * (SameSite=Lax). The state is taken out first whatever happens next, so it works once, and it only
 * counts for the account and the very session that started it.
 */
export async function finishConnect(req: IncomingMessage, res: ServerResponse, url: URL) {
  const db = database()
  const state = url.searchParams.get('state') ?? ''
  const row = db.prepare('DELETE FROM bank_auths WHERE state = ? RETURNING user_id, session, data, expires_at').get(sha256(state)) as { user_id: number; session: string; data: string; expires_at: number } | undefined
  const pending = row ? (JSON.parse(row.data) as PendingAuth) : null
  const user = currentUser(req)
  const done = (result: Result) => redirect(res, backTo(pending?.back ?? 'desktop', result))
  if (!user) return done('signin')
  if (!row || !pending || row.user_id !== user.id || row.session !== sessionKey(req)) return done('error')
  if (row.expires_at < Date.now()) return done('expired')
  if (url.searchParams.has('error')) return done(url.searchParams.get('error') === 'access_denied' ? 'denied' : 'error')
  const code = url.searchParams.get('code')
  const app = appOf(user)
  if (!code || code.length > 4000 || !app) return done('error')
  const version = versionOf(user.id)
  let made: EbSession
  try {
    made = await underLink(user, () => createSession(app, code))
  } catch (e) {
    console.warn('[bank] a consent could not be finished:', e instanceof EbError ? e.code || e.problem : 'the link changed')
    return done('error')
  }
  // The exchange took a moment: only the session that started this may still have it.
  if (sessionBinding(req)?.userId !== user.id || versionOf(user.id) !== version) {
    await endSession(app, made.session, null)
    return done('signin')
  }
  if (!made.accounts.length) {
    // Restricted applications get only the accounts linked to them; a consent for none is no use.
    await endSession(app, made.session, null)
    return done('empty')
  }
  const over = saveSession(user, pending, made)
  const psu = psuHeaders(req)
  await Promise.all(over.map((s) => endSession(app, s, psu)))
  done('ok')
}

/** Stores a new session. Accounts known already (by the bank's own hash) move to it with their name, switch and history; answers sessions nothing uses any more. */
function saveSession(user: User, pending: PendingAuth, made: EbSession): string[] {
  const db = database()
  const id = randomUUID()
  const now = Date.now()
  const over: string[] = []
  db.exec('BEGIN IMMEDIATE')
  try {
    db.prepare("INSERT INTO bank_connections (id, user_id, session, bank, country, psu_headers, valid_until, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?)").run(id, user.id, seal(made.session), pending.bank, pending.country, JSON.stringify(pending.psuHeaders), made.validUntil ?? pending.validUntil, now)
    const touched = new Set<string>(pending.renew ? [pending.renew] : [])
    for (const a of made.accounts) {
      const hash = privateDigest(`bank:${user.id}:${a.hash}`)
      const known = db.prepare('SELECT * FROM bank_accounts WHERE user_id = ? AND hash = ?').get(user.id, hash) as AccountRow | undefined
      const before = known ? open<AccountData>(known.data) : null
      const data: AccountData = {
        uid: a.uid,
        // Only the end of the number is ever stored.
        end: maskNumber(a.number),
        name: bankText(a.product || a.details || a.name, 80) || 'Account',
        currency: a.currency,
        kind: bankText(a.kind, 10),
        label: before?.label ?? '',
      }
      if (known) {
        touched.add(known.connection_id)
        db.prepare('UPDATE bank_accounts SET connection_id = ?, data = ?, problem = NULL, failures = 0, blocked_until = NULL WHERE id = ?').run(id, seal(data), known.id)
      } else db.prepare('INSERT INTO bank_accounts (id, user_id, connection_id, hash, data, agents, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)').run(randomUUID().slice(0, 13), user.id, id, hash, seal(data), now)
    }
    for (const old of touched) {
      const left = (db.prepare('SELECT COUNT(*) AS n FROM bank_accounts WHERE connection_id = ?').get(old) as { n: number }).n
      // A renewal replaces the old consent, accounts the user no longer shares included.
      if (left && old !== pending.renew) continue
      const gone = db.prepare('DELETE FROM bank_connections WHERE id = ? AND user_id = ? RETURNING session').get(old, user.id) as { session: string } | undefined
      const session = gone ? open(gone.session) : null
      if (session) over.push(session)
    }
    db.exec('COMMIT')
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
  return over
}

// --- connections and accounts ----------------------------------------------------------------------

type ConnectionRow = { id: string; user_id: number; session: string; bank: string; country: string; psu_headers: string; valid_until: number; status: 'active' | 'expired' | 'revoked'; created_at: number }
type AccountData = { uid: string | null; end: string; name: string; currency: string; kind: string; label: string }
type AccountRow = { id: string; user_id: number; connection_id: string; hash: string; data: string; agents: number; balances: string | null; balances_at: number | null; transactions_at: number | null; covers_from: string | null; problem: string | null; failures: number; blocked_until: number | null; created_at: number }
type Balance = { amount: string; currency: string; type: string; as_of: string | null }

function connectionOf(user: Pick<User, 'id'>, id: unknown): ConnectionRow {
  const row = database().prepare('SELECT * FROM bank_connections WHERE id = ? AND user_id = ?').get(String(id ?? ''), user.id) as ConnectionRow | undefined
  if (!row) throw new HttpError(404, 'No such bank connection')
  return row
}
function accountOf(user: Pick<User, 'id'>, id: unknown): AccountRow {
  const row = database().prepare('SELECT * FROM bank_accounts WHERE id = ? AND user_id = ?').get(String(id ?? ''), user.id) as AccountRow | undefined
  if (!row) throw new HttpError(404, 'No such bank account')
  return row
}
const connectionsOf = (userId: number) => database().prepare('SELECT * FROM bank_connections WHERE user_id = ? ORDER BY created_at').all(userId) as ConnectionRow[]
const statusOf = (c: ConnectionRow): ConnectionRow['status'] => (c.status === 'active' && c.valid_until <= Date.now() ? 'expired' : c.status)

/** Whether the account has a bank linked at all (the Bank app and the agents' tools show only then). */
export const bankLinked = (user: Pick<User, 'id'>) => !!database().prepare('SELECT 1 FROM bank_accounts WHERE user_id = ? LIMIT 1').get(user.id)
/** Whether agents may see any of them. */
export const bankForAgents = (user: Pick<User, 'id'>) => !!database().prepare('SELECT 1 FROM bank_accounts WHERE user_id = ? AND agents = 1 LIMIT 1').get(user.id)

/** Disconnects one bank: its accounts and everything cached go, and its session is ended. */
async function removeConnection(user: User, id: string, psu: PsuHeaders | null): Promise<{ unconfirmed: number }> {
  const c = connectionOf(user, id)
  const app = appOf(user)
  const session = open(c.session)
  database().prepare('DELETE FROM bank_connections WHERE id = ? AND user_id = ?').run(c.id, user.id)
  bump(user.id)
  return { unconfirmed: app && session && (await endSession(app, session, psu)) ? 0 : 1 }
}

function changeAccount(user: User, id: string, body: { agents?: unknown; label?: unknown }) {
  const row = accountOf(user, id)
  if (body?.agents !== undefined) database().prepare('UPDATE bank_accounts SET agents = ? WHERE id = ?').run(body.agents === true ? 1 : 0, row.id)
  if (body?.label !== undefined) {
    const data = open<AccountData>(row.data)
    if (!data) throw new HttpError(409, 'This account cannot be read any more: connect the bank again')
    database().prepare('UPDATE bank_accounts SET data = ? WHERE id = ?').run(seal({ ...data, label: bankText(body.label, 60) }), row.id)
  }
}

// --- asking the bank -------------------------------------------------------------------------------

export type Kind = 'balances' | 'transactions'
/** Who is asking: the user's own open request (its headers), and whether they pressed Refresh. */
export type Asking = { psu: PsuHeaders | null; force?: boolean }

const fetchedAt = (r: AccountRow, kind: Kind) => (kind === 'balances' ? r.balances_at : r.transactions_at)
const backgroundTimes = (account: string, kind: Kind, now: number) => (database().prepare('SELECT at FROM bank_fetches WHERE account_id = ? AND kind = ? AND present = 0 AND at > ? ORDER BY at').all(account, kind, now - DAY) as { at: number }[]).map((r) => r.at)

/** Whether the bank may be asked now, and when it may be next: `at` in the future says wait, and `why`. */
function mayAsk(r: AccountRow, kind: Kind, present: boolean, force: boolean, now: number): { at: number; why: 'fresh' | 'blocked' | 'budget' | null } {
  if (r.blocked_until && r.blocked_until > now) return { at: r.blocked_until, why: 'blocked' }
  const last = fetchedAt(r, kind)
  const fresh = last === null ? 0 : last + (force ? AGE.asked : present ? AGE.present : AGE.background)
  if (fresh > now) return { at: fresh, why: 'fresh' }
  if (!present) {
    const times = backgroundTimes(r.id, kind, now)
    if (times.length >= BACKGROUND_A_DAY) return { at: times[times.length - BACKGROUND_A_DAY] + DAY, why: 'budget' }
  }
  return { at: now, why: null }
}

/** The user's headers, when they are there and have all that the bank requires. */
const usablePsu = (c: ConnectionRow, asking: Asking) => (asking.psu && coversPsu(asking.psu, JSON.parse(c.psu_headers) as string[]) ? asking.psu : null)

/** When a Refresh of one kind could reach the bank at the earliest, all limits together; in the past means now. */
export function askableAt(user: Pick<User, 'id'>, account: string, kind: Kind, asking: Asking): number {
  const row = accountOf(user, account)
  const now = Date.now()
  const times = usablePsu(connectionOf(user, row.connection_id), asking) ? [] : backgroundTimes(row.id, kind, now)
  return Math.max(row.blocked_until ?? 0, (fetchedAt(row, kind) ?? -AGE.asked) + AGE.asked, times.length >= BACKGROUND_A_DAY ? times[times.length - BACKGROUND_A_DAY] + DAY : 0)
}

const flights = new Map<string, ReturnType<typeof sharedProviderJob<void>>>()

/**
 * Brings one kind of an account's data up to date when it is old enough and the bank may be asked;
 * otherwise leaves the cache as it is and answers why. Throws when the bank was asked and that failed.
 */
export async function refresh(user: Pick<User, 'id'>, account: string, kind: Kind, asking: Asking): Promise<'fresh' | 'blocked' | 'budget' | null> {
  const row = accountOf(user, account)
  const c = connectionOf(user, row.connection_id)
  const now = Date.now()
  const status = statusOf(c)
  if (status !== 'active') {
    if (status !== c.status) database().prepare('UPDATE bank_connections SET status = ? WHERE id = ?').run(status, c.id)
    throw new EbError(409, status === 'expired' ? 'expired' : 'revoked', '', `The consent for ${c.bank} is over: renew it in Settings → Integrations → Bank accounts`)
  }
  const psu = usablePsu(c, asking)
  const { why } = mayAsk(row, kind, !!psu, !!asking.force, now)
  if (why) return why
  const key = `${row.id}:${kind}`
  const going = flights.get(key)
  if (going && !going.signal.aborted) return going.join().then(() => null)
  const job = sharedProviderJob(assertVersion(user.id, versionOf(user.id)), subscribe(user.id), () => fetchKind(user, row, c, kind, psu))
  flights.set(key, job)
  void job.value.catch(() => {}).finally(() => { if (flights.get(key) === job) flights.delete(key) })
  return job.join().then(() => null)
}

async function fetchKind(user: Pick<User, 'id'>, row: AccountRow, c: ConnectionRow, kind: Kind, psu: PsuHeaders | null) {
  const db = database()
  const app = mustApp(user)
  const data = open<AccountData>(row.data)
  if (!data?.uid) throw new EbError(409, 'account', '', 'The bank does not let this account be read')
  const uid = data.uid
  const ask = async (headers: PsuHeaders | null) => {
    db.prepare('INSERT INTO bank_fetches (account_id, kind, present, at) VALUES (?, ?, ?, ?)').run(row.id, kind, headers ? 1 : 0, Date.now())
    if (kind === 'balances') storeBalances(row, await getBalances(app, uid, headers))
    else await fetchTransactions(user, app, row, uid, headers)
  }
  db.prepare('DELETE FROM bank_fetches WHERE account_id = ? AND at < ?').run(row.id, Date.now() - 2 * DAY)
  try {
    try {
      await ask(psu)
    } catch (e) {
      // The bank wants other headers than there are: then it is asked as in the background, within that budget.
      if (!(psu && e instanceof EbError && e.problem === 'psu') || backgroundTimes(row.id, kind, Date.now()).length >= BACKGROUND_A_DAY) throw e
      await ask(null)
    }
    // A wait in the future came from the account's other kind while this one was under way: that one stays.
    db.prepare('UPDATE bank_accounts SET problem = NULL, failures = 0, blocked_until = NULL WHERE id = ? AND (blocked_until IS NULL OR blocked_until <= ?)').run(row.id, Date.now())
  } catch (e) {
    if (!(e instanceof EbError)) throw e
    if (e.problem === 'expired' || e.problem === 'revoked') db.prepare('UPDATE bank_connections SET status = ? WHERE id = ?').run(e.problem, c.id)
    const wait = e.problem === 'limited' ? (psu ? LIMITED_MS / 6 : LIMITED_MS) : e.problem === 'bank' ? (psu ? BACKOFF[0] : BACKOFF[Math.min(row.failures, BACKOFF.length - 1)]) : 0
    db.prepare('UPDATE bank_accounts SET problem = ?, failures = failures + 1, blocked_until = ? WHERE id = ?').run(e.message, wait ? Date.now() + wait : null, row.id)
    throw e
  }
}

const BALANCE_TYPES: Record<string, string> = {
  CLAV: 'closing available', CLBD: 'closing booked', FWAV: 'forward available', INFO: 'information', ITAV: 'available now', ITBD: 'booked now', OPAV: 'opening available', OPBD: 'opening booked', OTHR: 'other', PRCD: 'previous closing', VALU: 'value date', XPCD: 'expected',
}
/** Best first: what people call their balance. */
const BALANCE_ORDER = ['ITAV', 'CLAV', 'XPCD', 'ITBD', 'CLBD', 'FWAV', 'VALU', 'OPAV', 'OPBD', 'PRCD', 'INFO', 'OTHR']
const isoDate = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(v)) ? v : null)
const currencyOf = (v: unknown) => (typeof v === 'string' && /^[A-Z]{3}$/.test(v) ? v : null)

function storeBalances(row: AccountRow, raw: Record<string, unknown>[]) {
  const rank = (t: unknown) => (BALANCE_ORDER.indexOf(String(t)) + 100) % 100
  const list = [...raw].sort((a, b) => rank(a.balance_type) - rank(b.balance_type)).flatMap((b): Balance[] => {
    const money = (b.balance_amount ?? {}) as { amount?: unknown; currency?: unknown }
    const currency = currencyOf(money.currency)
    const amount = currency && tidyAmount(money.amount, currency)
    if (!currency || !amount) return []
    const changed = typeof b.last_change_date_time === 'string' && Number.isFinite(Date.parse(b.last_change_date_time)) ? new Date(b.last_change_date_time).toISOString() : null
    return [{ amount: `${amount.sign < 0 ? '-' : ''}${amount.amount}`, currency, type: BALANCE_TYPES[String(b.balance_type)] ?? 'other', as_of: changed ?? isoDate(b.reference_date) }]
  })
  database().prepare('UPDATE bank_accounts SET balances = ?, balances_at = ? WHERE id = ?').run(seal(list.slice(0, 40)), Date.now(), row.id)
}

// --- transactions ----------------------------------------------------------------------------------

export type TxStatus = 'booked' | 'pending' | 'on hold' | 'scheduled' | 'cancelled' | 'rejected' | 'unknown'
const TX_STATUS: Record<string, TxStatus> = { BOOK: 'booked', PDNG: 'pending', HOLD: 'on hold', SCHD: 'scheduled', CNCL: 'cancelled', RJCT: 'rejected' }
/** A transaction as it is kept (encrypted): amounts are positive decimal strings, `dir` says which way. */
type Tx = { status: TxStatus; amount: string; currency: string; dir: 'in' | 'out'; who: string; text: string; booked: string | null; made: string | null; original?: string }

function toTx(raw: Record<string, unknown>, today: string): { tx: Tx; day: string; ref: string } | null {
  const money = (raw.transaction_amount ?? {}) as { amount?: unknown; currency?: unknown }
  const currency = currencyOf(money.currency)
  const amount = currency && tidyAmount(money.amount, currency)
  const way = raw.credit_debit_indicator
  if (!currency || !amount || (way !== 'CRDT' && way !== 'DBIT')) return null
  const dir = way === 'CRDT' ? 'in' : 'out'
  const party = (v: unknown) => bankText((v as { name?: unknown } | null)?.name, 140)
  const info = Array.isArray(raw.remittance_information) ? raw.remittance_information.filter((x) => typeof x === 'string').join(' ') : ''
  const reference = typeof raw.reference_number === 'string' && !info.includes(raw.reference_number) ? raw.reference_number : ''
  const booked = isoDate(raw.booking_date)
  const made = isoDate(raw.transaction_date) ?? isoDate(raw.value_date)
  const from = ((raw.exchange_rate as { instructed_amount?: unknown } | null)?.instructed_amount ?? {}) as { amount?: unknown; currency?: unknown }
  const fromCurrency = currencyOf(from.currency)
  const fromAmount = fromCurrency && fromCurrency !== currency ? tidyAmount(from.amount, fromCurrency) : null
  const status = TX_STATUS[String(raw.status)] ?? 'unknown'
  const tx: Tx = {
    status,
    amount: amount.amount,
    currency,
    dir,
    who: dir === 'out' ? party(raw.creditor) || party(raw.debtor) : party(raw.debtor) || party(raw.creditor),
    text: bankText([info, reference, typeof raw.note === 'string' ? raw.note : ''].filter(Boolean).join(' '), 400) || bankText((raw.bank_transaction_code as { description?: unknown } | null)?.description, 140),
    booked: status === 'booked' ? (booked ?? made) : null,
    made,
    ...(fromAmount ? { original: `${fromAmount.amount} ${fromCurrency}` } : {}),
  }
  return { tx, day: booked ?? made ?? today, ref: typeof raw.entry_reference === 'string' ? raw.entry_reference.slice(0, 500) : '' }
}

/**
 * A key for each transaction that is the same each time it is fetched. The bank's own reference where
 * it has one: it is also what makes a pending one and its booking the same. Some banks repeat a
 * reference for different transactions, and some give none: then what it says tells them apart, and
 * two that say exactly the same are counted.
 */
function keyed(account: string, list: { tx: Tx; day: string; ref: string }[]): Map<string, { tx: Tx; day: string }> {
  const says = (t: { tx: Tx; day: string }) => JSON.stringify([t.day, t.tx.amount, t.tx.currency, t.tx.dir, t.tx.who, t.tx.text])
  const out = new Map<string, { tx: Tx; day: string }>()
  const put = (what: string, t: { tx: Tx; day: string }) => out.set(privateDigest(`${account}|${what}`).slice(0, 24), t)
  const byRef = new Map<string, typeof list>()
  const times = new Map<string, number>()
  for (const t of list) {
    if (t.ref) {
      byRef.set(t.ref, [...(byRef.get(t.ref) ?? []), t])
      continue
    }
    const n = (times.get(says(t)) ?? 0) + 1
    times.set(says(t), n)
    put(`w|${says(t)}|${n}`, t)
  }
  for (const [ref, group] of byRef) {
    // The same reference and the same words is one transaction that came twice; a pending one next to its booking is that booking.
    const booked = group.filter((t) => t.tx.status === 'booked')
    const waiting = group.filter((t) => t.tx.status !== 'booked' && !booked.some((b) => b.tx.amount === t.tx.amount && b.tx.currency === t.tx.currency && b.tx.dir === t.tx.dir))
    const each = new Map([...waiting, ...booked].map((t) => [says(t), t]))
    for (const [words, t] of each) put(each.size === 1 ? `r|${ref}` : `r|${ref}|${words}`, t)
  }
  return out
}

async function fetchTransactions(user: Pick<User, 'id'>, app: EbApp, row: AccountRow, uid: string, psu: PsuHeaders | null) {
  const db = database()
  const now = Date.now()
  const wanted = dayOf(now - retentionOf(user.id) * DAY)
  // Everything the first time (or once more is to be kept); then from a while before the last time, or the oldest one still pending.
  const whole = !row.transactions_at || !row.covers_from || row.covers_from > wanted
  let from = wanted
  if (!whole) {
    const open = (db.prepare('SELECT MIN(day) AS day FROM bank_transactions WHERE account_id = ? AND booked = 0').get(row.id) as { day: string | null }).day
    const recent = dayOf(row.transactions_at! - OVERLAP_DAYS * DAY)
    from = [recent, open ?? recent].sort()[0]
    if (from < wanted) from = wanted
  }
  const raw = await getTransactions(app, uid, from, whole ? 'longest' : 'default', psu).catch((e) => {
    if (whole || !(e instanceof EbError) || e.problem !== 'period') throw e
    return getTransactions(app, uid, from, 'longest', psu)
  })
  const list = keyed(row.id, raw.flatMap((r) => toTx(r, dayOf(now)) ?? []))
  const sealed = [...list].filter(([, t]) => t.day >= wanted).map(([key, t]) => ({ key, day: t.day, booked: t.tx.status === 'booked' ? 1 : 0, data: seal(t.tx) }))
  checkRoom(user.id, sealed.reduce((n, s) => n + s.data.length + 40, 0))
  // The whole window at once: what the bank no longer lists (a pending one that was booked or dropped) goes.
  db.exec('BEGIN IMMEDIATE')
  try {
    db.prepare('DELETE FROM bank_transactions WHERE account_id = ? AND (booked = 0 OR day >= ?)').run(row.id, from)
    const put = db.prepare('INSERT INTO bank_transactions (account_id, user_id, key, day, booked, data) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (account_id, key) DO UPDATE SET day = excluded.day, booked = excluded.booked, data = excluded.data')
    for (const s of sealed) put.run(row.id, user.id, s.key, s.day, s.booked, s.data)
    db.prepare('UPDATE bank_accounts SET transactions_at = ?, covers_from = ? WHERE id = ?').run(now, whole ? wanted : row.covers_from, row.id)
    db.exec('COMMIT')
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
  prune(user.id)
}

// --- reading the cache -----------------------------------------------------------------------------

export type AccountView = {
  id: string
  /** The user's name for it, else the bank's */
  name: string
  label: string
  bank: string
  /** "•• 1234": all of the number there is */
  number: string
  currency: string
  agents: boolean
  balances: Balance[]
  balancesAt: number | null
  transactionsAt: number | null
  /** Transactions are kept from this day on */
  coversFrom: string | null
  problem: string | null
  connection: string
  status: ConnectionRow['status']
  validUntil: number
  /** The bank gives no balances or transactions for it */
  readable: boolean
  /** When Refresh can ask the bank again (server time), and why not now */
  refreshAt: number
  refreshWhy: 'fresh' | 'blocked' | 'budget' | null
  /** How many times it can still be asked today while the user is away */
  backgroundLeft: number
}

export function bankAccounts(user: Pick<User, 'id'>, forAgents = false): AccountView[] {
  const now = Date.now()
  const connections = new Map(connectionsOf(user.id).map((c) => [c.id, c]))
  const rows = database().prepare(`SELECT * FROM bank_accounts WHERE user_id = ? ${forAgents ? 'AND agents = 1' : ''} ORDER BY created_at, rowid`).all(user.id) as AccountRow[]
  // A bank may give every currency of one account the owner's name: then the currency tells them apart,
  // also when agents see only one of them.
  const named = new Map<string, number>()
  for (const r of database().prepare('SELECT data FROM bank_accounts WHERE user_id = ?').all(user.id) as { data: string }[]) {
    const d = open<AccountData>(r.data)
    if (d && !d.label) named.set(d.name, (named.get(d.name) ?? 0) + 1)
  }
  return rows.flatMap((r) => {
    const data = open<AccountData>(r.data)
    const c = connections.get(r.connection_id)
    if (!data || !c) return []
    const next = [mayAsk(r, 'transactions', true, true, now), mayAsk(r, 'balances', true, true, now)].sort((a, b) => a.at - b.at)[0]
    return [{
      id: r.id, name: data.label || ((named.get(data.name) ?? 0) > 1 && data.currency !== 'XXX' ? `${data.name} (${data.currency})` : data.name), label: data.label, bank: c.bank, number: data.end, currency: data.currency, agents: !!r.agents,
      balances: open<Balance[]>(r.balances) ?? [], balancesAt: r.balances_at, transactionsAt: r.transactions_at, coversFrom: r.covers_from, problem: r.problem,
      connection: c.id, status: statusOf(c), validUntil: c.valid_until, readable: !!data.uid,
      refreshAt: next.at, refreshWhy: next.why,
      backgroundLeft: Math.max(0, BACKGROUND_A_DAY - Math.max(backgroundTimes(r.id, 'transactions', now).length, backgroundTimes(r.id, 'balances', now).length)),
    }]
  })
}

export type TxView = Tx & { id: string; account: string; day: string }
export type TxQuery = { accounts?: string[]; from?: string | null; to?: string | null; text?: string; min?: string | null; max?: string | null; dir?: 'in' | 'out' | null; status?: 'booked' | 'pending' | null }

const plain = (s: string) => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
/** Cached transactions, newest first. Every word of `text` must be in the name, the description or the amount. */
export function findTransactions(user: Pick<User, 'id'>, q: TxQuery): TxView[] {
  if (q.accounts && !q.accounts.length) return []
  const where = ['t.user_id = ?']
  const params: (string | number)[] = [user.id]
  if (q.accounts) where.push(`t.account_id IN (${q.accounts.map(() => '?').join(', ')})`), params.push(...q.accounts)
  if (q.from) where.push('t.day >= ?'), params.push(q.from)
  if (q.to) where.push('t.day <= ?'), params.push(q.to)
  if (q.status) where.push('t.booked = ?'), params.push(q.status === 'booked' ? 1 : 0)
  const rows = database().prepare(`SELECT t.account_id, t.key, t.day, t.data FROM bank_transactions t WHERE ${where.join(' AND ')} ORDER BY t.day DESC, t.key`).all(...params) as { account_id: string; key: string; day: string; data: string }[]
  const words = plain(q.text ?? '').split(/\s+/).filter(Boolean)
  const min = q.min ? units(q.min) : null
  const max = q.max ? units(q.max) : null
  return rows.flatMap((r) => {
    const tx = open<Tx>(r.data)
    if (!tx || (q.dir && tx.dir !== q.dir)) return []
    const n = units(tx.amount) ?? 0n
    if ((min !== null && n < min) || (max !== null && n > max)) return []
    if (words.length) {
      const hay = plain(`${tx.who} ${tx.text} ${tx.amount} ${tx.amount.replace('.', ',')} ${tx.currency} ${tx.original ?? ''}`)
      if (!words.every((w) => hay.includes(w))) return []
    }
    return [{ ...tx, id: `t${r.key.slice(0, 12)}`, account: r.account_id, day: r.day }]
  })
}

/** Booked money in and out in a month, per currency: currencies are never added together. */
export function monthOverview(user: Pick<User, 'id'>, month: string, accounts?: string[]) {
  const sums = new Map<string, { in: bigint; out: bigint; count: number }>()
  for (const t of findTransactions(user, { accounts, from: `${month}-01`, to: `${month}-31`, status: 'booked' })) {
    const s = sums.get(t.currency) ?? { in: 0n, out: 0n, count: 0 }
    s[t.dir] += units(t.amount) ?? 0n
    s.count++
    sums.set(t.currency, s)
  }
  return [...sums].sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0])).map(([currency, s]) => ({ currency, in: fromUnits(s.in, currency), out: fromUnits(s.out, currency), count: s.count }))
}

// --- reminders -------------------------------------------------------------------------------------

/** Says once, a week ahead, a day ahead and when it is over, that a bank's consent needs renewing (server/watchers.ts). */
export function bankReminders() {
  const now = Date.now()
  const db = database()
  for (const c of db.prepare('SELECT c.*, u.banned_at FROM bank_connections c JOIN users u ON u.id = c.user_id WHERE u.banned_at IS NULL').all() as ConnectionRow[]) {
    const status = statusOf(c)
    const left = c.valid_until - now
    const when = status !== 'active' ? 'over' : left <= DAY ? 'day' : left <= CONSENT_SOON_DAYS * DAY ? 'week' : null
    if (!when) continue
    const days = Math.max(1, Math.ceil(left / DAY))
    notify({ id: c.user_id }, {
      source: 'bank.consent',
      title: when === 'over' ? 'A bank connection needs renewing' : `A bank connection ends in ${days} ${days === 1 ? 'day' : 'days'}`,
      body: `${c.bank}: renew it in Settings → Integrations → Bank accounts.`,
      action: { app: 'settings', props: { section: 'integrations', sub: 'bank' } },
      tag: `bank-${c.id}`,
      once: `bank:${c.id}:${when}`,
    })
  }
}

// --- the HTTP API ----------------------------------------------------------------------------------

function view(req: IncomingMessage, user: User) {
  const app = appOf(user)
  return {
    // The id and the key stay here: what shows is that they are set, and the key's short fingerprint.
    app: app && { fingerprint: app.fingerprint, sandbox: app.environment === 'SANDBOX', countries: app.countries },
    callback: callbackOf(publicOrigin(req)),
    origin: publicOrigin(req),
    addressProblem: addressProblem(),
    now: Date.now(),
    connections: connectionsOf(user.id).map((c) => ({ id: c.id, bank: c.bank, country: c.country, status: statusOf(c), validUntil: c.valid_until, soon: statusOf(c) === 'active' && c.valid_until - Date.now() <= CONSENT_SOON_DAYS * DAY })),
    accounts: bankAccounts(user),
    models: bankModels(user.id),
    retention: retentionOf(user.id),
  }
}

const PAGE = 100
export async function handleBankApi(req: IncomingMessage, res: ServerResponse, url: URL, method: string, user: User): Promise<boolean> {
  const path = url.pathname
  const read = method === 'GET' || method === 'HEAD'
  const q = (k: string) => url.searchParams.get(k)
  const answer = (body: unknown) => (json(res, 200, body), true)
  if (path === '/api/bank' && read) return answer(view(req, user))
  if (path === '/api/bank' && method === 'DELETE') {
    const ended = await disconnectBank(user, psuHeaders(req))
    return answer({ ...view(req, user), ...ended })
  }
  if (path === '/api/bank/app' && method === 'PUT') {
    await setApp(req, user, await readJson(req, 32 * 1024))
    return answer(view(req, user))
  }
  if (path === '/api/bank/banks' && read) return answer({ banks: (await banksIn(user, q('country'))).map((b) => ({ name: b.name, beta: b.beta, days: Math.floor(b.maxValidity / 86400) })) })
  if (path === '/api/bank/connect' && method === 'POST') return answer(await startConnect(req, user, await readJson(req, 4096)))
  if (path === '/api/bank/settings' && method === 'PUT') {
    saveSettings(user, await readJson(req, 32 * 1024))
    return answer(view(req, user))
  }
  const connection = /^\/api\/bank\/connections\/([0-9a-f-]{36})$/.exec(path)?.[1]
  if (connection && method === 'DELETE') {
    const ended = await removeConnection(user, connection, psuHeaders(req))
    return answer({ ...view(req, user), ...ended })
  }
  const account = /^\/api\/bank\/accounts\/([0-9a-f-]{13})(\/refresh)?$/.exec(path)
  if (account && !account[2] && method === 'PATCH') {
    changeAccount(user, account[1], await readJson(req, 4096))
    return answer(view(req, user))
  }
  if (account?.[2] && method === 'POST') {
    accountOf(user, account[1])
    const asking = { psu: psuHeaders(req), force: true }
    const [a, b] = await Promise.allSettled([refresh(user, account[1], 'balances', asking), refresh(user, account[1], 'transactions', asking)])
    const failed = [a, b].find((r) => r.status === 'rejected') as PromiseRejectedResult | undefined
    // Half of it can have worked: the answer has what there is now, and what went wrong.
    if (failed && !(failed.reason instanceof HttpError)) throw failed.reason
    return answer({ ...view(req, user), ...(failed ? { error: (failed.reason as Error).message } : {}) })
  }
  if (path === '/api/bank/transactions' && read) {
    const accounts = q('account') ? [accountOf(user, q('account')).id] : undefined
    const offset = Math.max(0, Math.floor(Number(q('offset')) || 0))
    const all = findTransactions(user, { accounts, from: isoDate(q('from')), to: isoDate(q('to')), text: (q('q') ?? '').slice(0, 200) })
    return answer({ transactions: all.slice(offset, offset + PAGE), total: all.length })
  }
  if (path === '/api/bank/overview' && read) {
    const month = q('month') ?? ''
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new HttpError(400, 'Which month?')
    return answer({ month, currencies: monthOverview(user, month, q('account') ? [accountOf(user, q('account')).id] : undefined) })
  }
  return false
}
