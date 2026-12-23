// Checks OAuth for the Agents plugins (MCP servers; server/mcpAuth.ts and server/agentPlugins.ts)
// against a stand-in resource and authorization server (scripts/mcp-mock.ts): discovery from the
// WWW-Authenticate challenge and the well-known fallbacks, RFC 8414 path insertion, PKCE (the
// stand-in checks the verifier against the challenge), a Client ID Metadata Document on a public
// https origin versus Dynamic Client Registration on localhost, the scopes asked for (write scopes
// too), tokens encrypted at rest, refresh ahead of expiry and after a 401, a failed refresh needing
// re-auth, and one refresh for many calls at once. An admin's server on a public address can't lead
// requests into the LAN through its metadata, endpoints or redirects (names from fake-dns.ts); one
// on the LAN still can. The site's API runs in this process (the same
// handler Vite uses) on a scratch DATA_DIR.
//
//   node scripts/agents-mcp-auth.ts
//
// Exits 1 on any failure.

import { createServer } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { check, finish } from './empires-harness.ts'
import { startAuthMock } from './mcp-mock.ts'
import { names, PUBLIC_HOST, PUBLIC_IP } from './fake-dns.ts'

const data = mkdtempSync(join(tmpdir(), 'mcp-auth-check-'))
process.env.DATA_DIR = data
process.env.ADMIN_GITHUB_IDS = '1'
process.env.GITHUB_CLIENT_ID = 'x'
process.env.GITHUB_CLIENT_SECRET = 'x'
const { database, encrypt, sha256 } = await import('../server/db.ts')
const { handleApi } = await import('../server/api.ts')
const mcpAuth = await import('../server/mcpAuth.ts')
const plugins = await import('../server/agentPlugins.ts')
const { asPage } = await import('./as-page.ts')

const sid = randomBytes(24).toString('hex')
const now = Date.now()
database().prepare('INSERT INTO users (id, github_id, login, github_token, created_at, updated_at) VALUES (1, 1, ?, ?, ?, ?)').run('mcp-auth-check', encrypt('none'), now, now)
database().prepare('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, 1, ?, ?)').run(sha256(sid), now, now + 86400_000)
const user = { id: 1, githubId: 1, login: 'mcp-auth-check', name: null, avatar: null, githubToken: '', githubScopes: [], admin: true }

const site = createServer((req, res) => {
  handleApi(req, res).then((done) => done || res.writeHead(404).end(), (e) => res.writeHead(500).end(String(e)))
})
await new Promise<void>((r) => site.listen(0, '127.0.0.1', r))
const origin = `http://localhost:${(site.address() as { port: number }).port}`
const page = await asPage(sid)

const jar = new Map<string, string>([['mvlos_sid', sid]])
const cookieHeader = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ')
const take = (res: Response) => {
  for (const c of res.headers.getSetCookie()) {
    const [kv] = c.split(';')
    const [k, v] = kv.split('=')
    if (/Max-Age=0/.test(c)) jar.delete(k)
    else jar.set(k, v)
  }
}
const call = async (method: string, path: string, body?: unknown, base = origin) => {
  const res = await fetch(`${base}${path}`, { method, redirect: 'manual', headers: { Cookie: cookieHeader(), ...page, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) })
  take(res)
  return res
}
const api = async <T>(method: string, path: string, body?: unknown) => {
  const res = await call(method, path, body)
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`)
  return (await res.json()) as T
}
type View = { id: string; status: string; auth: string | null; scopes: string[]; tools: { name: string; exposed: string | null }[] }

/** Connect in the browser: start, the authorization server's page (it consents at once), the callback. Answers where it ends. */
async function signIn(id: string, rewrite?: string) {
  const start = await call('GET', `/api/agents/plugins/${id}/oauth/start`)
  const to = start.headers.get('location') ?? ''
  if (start.status !== 302 || !to.startsWith('http')) return { authorize: null, back: `start: ${start.status} ${to}` }
  const authorize = new URL(to)
  const consent = await fetch(authorize, { redirect: 'manual' })
  let cb = new URL(consent.headers.get('location') ?? '')
  // The callback address names the public origin: in the check, it comes back here.
  if (rewrite) cb = new URL(`${cb.pathname}${cb.search}`, origin)
  const done = await call('GET', `${cb.pathname}${cb.search}`)
  return { authorize, back: done.headers.get('location') ?? `status ${done.status}` }
}

const runCall = async (name: string, args: Record<string, unknown> = {}) => {
  const entry = plugins.pluginToolOf(1, name)
  if (!entry) return `no tool ${name}`
  return plugins.runPluginCall(user, entry, args, plugins.pluginDecision('default', entry), async () => ({ allow: true }), AbortSignal.timeout(20_000)).then((r) => r.output)
}
const statusOf = async (id: string) => (await api<View>('GET', `/api/agents/plugins/${id}`)).status

const mocks: { close(): Promise<void> }[] = []
try {
  // 1. The challenge, and the addresses tried.
  const ch = mcpAuth.parseChallenge('Bearer realm="x", resource_metadata="https://r.example/meta", scope="a b", error="invalid_token", Basic realm="y"')
  check('the challenge: resource_metadata, scope and error are read', ch.resource_metadata === 'https://r.example/meta' && ch.scope === 'a b' && ch.error === 'invalid_token' && !('realm' in ch && ch.realm === 'y'))
  check('protected resource metadata: the path-suffixed address, then the root', JSON.stringify(mcpAuth.resourceMetadataUrls('https://s.example/public/mcp')) === JSON.stringify(['https://s.example/.well-known/oauth-protected-resource/public/mcp', 'https://s.example/.well-known/oauth-protected-resource']))
  check('authorization server metadata: RFC 8414 path insertion, then OpenID (inserted, then appended)', JSON.stringify(mcpAuth.authServerMetadataUrls('https://as.example/tenant1')) === JSON.stringify(['https://as.example/.well-known/oauth-authorization-server/tenant1', 'https://as.example/.well-known/openid-configuration/tenant1', 'https://as.example/tenant1/.well-known/openid-configuration']))
  check('authorization server metadata without a path: the two root addresses', mcpAuth.authServerMetadataUrls('https://as.example').length === 2)

  // 2. Discovery: from the header, from the path-suffixed well-known address, from the root one.
  for (const prm of ['header', 'path', 'root'] as const) {
    const m = await startAuthMock({ prm })
    mocks.push(m)
    const probe = await fetch(`${m.origin}/mcp`, { method: 'POST', body: '{}' })
    const config = await mcpAuth.discover(user, `${m.origin}/mcp`, probe.headers.get('www-authenticate'))
    check(`discovery (${prm}): found the authorization server ${config?.issuer}`, config?.issuer === m.issuer && config.tokenEndpoint === `${m.issuer}/token`)
    check(`discovery (${prm}): the resource is the server's address`, config?.resource === `${m.origin}/mcp`)
    check(`discovery (${prm}): scopes are the challenge's plus the resource's, write scopes included (got ${config?.scopes.join(' ')})`, config?.scopes.join(' ') === 'notes.read notes.write')
    check(`discovery (${prm}): the AS metadata came from the path-inserted address`, m.seen.some((s) => s.path === '/.well-known/oauth-authorization-server/tenant'))
  }
  const none = await mcpAuth.discover(user, `${origin}/api/nothing-here`, null)
  check('discovery: a server without metadata has no OAuth', none === null)

  // 3. CIMD or DCR.
  const m = await startAuthMock({ prm: 'header', cimd: true })
  mocks.push(m)
  const config = (await mcpAuth.discover(user, `${m.origin}/mcp`, (await fetch(`${m.origin}/mcp`, { method: 'POST', body: '{}' })).headers.get('www-authenticate')))!
  check('CIMD: on a public https origin it is used', mcpAuth.canUseCimd(config, 'https://mvlos.example'))
  check('CIMD: never on localhost, 127.0.0.1 or plain http', !mcpAuth.canUseCimd(config, 'http://localhost:5173') && !mcpAuth.canUseCimd(config, 'https://localhost') && !mcpAuth.canUseCimd(config, 'https://127.0.0.1') && !mcpAuth.canUseCimd(config, 'http://mvlos.example'))
  check('CIMD: not when the server does not support it', !mcpAuth.canUseCimd({ ...config, cimd: false }, 'https://mvlos.example'))
  const cimd = await mcpAuth.clientFor(user, config, 'https://mvlos.example', null)
  check(`CIMD: client_id is the document's own address (got ${cimd.id})`, cimd.kind === 'cimd' && cimd.id === 'https://mvlos.example/oauth/mcp-client.json' && m.registrations === 0)
  const dcr = await mcpAuth.clientFor(user, config, 'http://localhost:5173', null)
  check(`DCR on localhost: registered (${dcr.id})`, dcr.kind === 'dcr' && dcr.id === 'dcr-1' && m.registrations === 1 && dcr.redirectUri === 'http://localhost:5173/api/agents/plugins/oauth/callback')
  const again = await mcpAuth.clientFor(user, config, 'http://localhost:5173', dcr)
  check('DCR: the registration is reused for the same server and redirect address', again.id === dcr.id && m.registrations === 1)
  await mcpAuth.clientFor(user, { ...config, registrationEndpoint: undefined, cimd: false }, 'http://localhost:5173', null).then(
    () => check('neither CIMD nor DCR: refused with a clear error', false),
    (e: Error) => check(`neither CIMD nor DCR: refused with a clear error (${e.message.slice(0, 60)}…)`, /can’t be connected/.test(e.message)),
  )
  // PKCE: a wrong verifier is refused by the token endpoint.
  const pk = mcpAuth.pkce()
  const auth = await fetch(mcpAuth.authorizeUrl(config, dcr, 'st', pk.challenge), { redirect: 'manual' })
  const code = new URL(auth.headers.get('location')!).searchParams.get('code')!
  await mcpAuth.exchangeCode(user, config, dcr, code, mcpAuth.pkce().verifier).then(
    () => check('PKCE: a wrong verifier is refused', false),
    (e: Error) => check('PKCE: a wrong verifier is refused (invalid_grant)', /invalid_grant/.test(e.message)),
  )

  // 4. The whole flow through the site, on localhost: DCR.
  const a = await startAuthMock({ prm: 'header', cimd: true, expiresIn: 30 })
  mocks.push(a)
  const added = await api<View>('POST', '/api/agents/plugins', { url: `${a.origin}/mcp`, name: 'auth' })
  check(`a server that answers 401 with OAuth metadata needs sign-in (got ${added.status})`, added.status === 'needs_auth')
  const flow = await signIn(added.id)
  const params = flow.authorize?.searchParams
  check(`authorize: PKCE S256, the resource and the write scope (${params?.get('scope')})`, params?.get('code_challenge_method') === 'S256' && (params?.get('code_challenge') ?? '').length === 43 && params?.get('resource') === `${a.origin}/mcp` && (params?.get('scope') ?? '').split(' ').includes('notes.write'))
  check(`authorize on localhost: a registered client, not the metadata document (${params?.get('client_id')})`, params?.get('client_id') === 'dcr-1' && a.registrations === 1)
  check(`the callback goes back to Settings → Agents → Plugins (${flow.back})`, flow.back === `/agents/settings/plugins?mcp=connected&plugin=${added.id}`)
  const token = a.tokenRequests.find((t) => t.get('grant_type') === 'authorization_code')
  check('the token request carried the verifier and the resource', !!token?.get('code_verifier') && token.get('resource') === `${a.origin}/mcp`)
  let view = await api<View>('GET', `/api/agents/plugins/${added.id}`)
  check(`connected after sign-in, with OAuth and the granted scopes (${view.status}, ${view.scopes.join(' ')})`, view.status === 'connected' && view.auth === 'oauth' && view.scopes.join(' ') === 'notes.read notes.write')
  check('the state cookie is cleared after the callback', !jar.has('mvlos_mcp'))
  const raw = (database().prepare('SELECT secrets FROM agent_plugins WHERE id = ?').get(added.id) as { secrets: string }).secrets
  check('tokens are encrypted at rest (no token text in the database)', !!raw && [...a.valid, ...a.refreshValid].every((t) => !raw.includes(t)) && !raw.includes('dcr-1') && raw.startsWith('v1.'))
  check('the browser never sees a token', ![...a.valid, ...a.refreshValid].some((t) => JSON.stringify(view).includes(t)))
  // A replayed callback does nothing.
  const replay = await call('GET', `/api/agents/plugins/oauth/callback?state=nope&code=x`)
  check(`a callback with an unknown state is refused (${replay.headers.get('location')})`, (replay.headers.get('location') ?? '').includes('mcp=error'))

  // 5. Refresh ahead of expiry (the token lasts 30 s, under the minute's margin).
  a.expiresIn = 3600
  let before = a.refreshes
  let out = await runCall('auth__whoami')
  check(`refresh ahead of expiry: refreshed once, then the call ran (${out.replace(/\s+/g, " ").slice(0, 60)})`, a.refreshes === before + 1 && out.includes('hello at-'))
  before = a.refreshes
  out = await runCall('auth__whoami')
  check('a fresh token is not refreshed again', a.refreshes === before && out.includes('hello'))

  // 6. Refresh after a 401.
  a.revokeAccess()
  before = a.refreshes
  out = await runCall('auth__whoami')
  check(`a 401 refreshes once and the call is tried again (${out.replace(/\s+/g, " ").slice(0, 40)})`, a.refreshes === before + 1 && out.includes('hello'))

  // 7. One refresh for many calls at once.
  a.expiresIn = 1
  a.revokeAccess()
  await runCall('auth__whoami') // refreshed: the new token lasts 1 s, so every call now wants a refresh
  a.tokenDelay = 400
  before = a.refreshes
  const all = await Promise.all([runCall('auth__whoami'), runCall('auth__whoami'), runCall('auth__whoami')])
  check(`three calls at once share one refresh (${a.refreshes - before} refreshes)`, a.refreshes === before + 1 && all.every((o) => o.includes('hello')))
  a.tokenDelay = 0

  // 8. A refused refresh: needs re-auth, and the model is told to have it reconnected.
  a.revokeRefresh()
  a.revokeAccess()
  out = await runCall('auth__whoami')
  check(`a refused refresh: the call answers an error, no throw (${out.slice(0, 80)})`, out.includes('"error"') && /needs reconnecting.*Settings → Agents → Plugins/.test(out))
  check(`a refused refresh: the plugin needs re-auth (${await statusOf(added.id)})`, (await statusOf(added.id)) === 'needs_reauth')
  const log = database().prepare('SELECT status FROM agent_plugin_calls WHERE plugin_id = ? ORDER BY id DESC LIMIT 1').get(added.id) as { status: string }
  check(`the call log says needs_reauth (${log?.status})`, log?.status === 'needs_reauth')
  check('a plugin that needs re-auth offers no tools', !plugins.pluginToolOf(1, 'auth__whoami'))

  // 9. Signing in again, on a public https origin: the Client ID Metadata Document.
  process.env.PUBLIC_URL = 'https://mvlos.example'
  const doc = await call('GET', '/oauth/mcp-client.json')
  const body = (await doc.json()) as { client_id?: string; redirect_uris?: string[]; grant_types?: string[]; token_endpoint_auth_method?: string; client_name?: string }
  check(`the metadata document: JSON, client_id is its own address (${body.client_id})`, (doc.headers.get('content-type') ?? '').startsWith('application/json') && body.client_id === 'https://mvlos.example/oauth/mcp-client.json')
  check('the metadata document: redirect, grants and no secret', body.redirect_uris?.[0] === 'https://mvlos.example/api/agents/plugins/oauth/callback' && body.grant_types?.join() === 'authorization_code,refresh_token' && body.token_endpoint_auth_method === 'none' && body.client_name === 'MvL OS')
  const regs = a.registrations
  const flow2 = await signIn(added.id, origin)
  check(`authorize on https: client_id is exactly the document's address (${flow2.authorize?.searchParams.get('client_id')})`, flow2.authorize?.searchParams.get('client_id') === body.client_id && a.registrations === regs)
  check(`re-auth worked (${flow2.back})`, flow2.back.includes('mcp=connected'))
  check('the token request used the same client_id', a.tokenRequests.filter((t) => t.get('grant_type') === 'authorization_code').at(-1)?.get('client_id') === body.client_id)
  delete process.env.PUBLIC_URL
  view = await api<View>('GET', `/api/agents/plugins/${added.id}`)
  check(`connected again (${view.status})`, view.status === 'connected')

  // 10. A public server that points an admin's requests at the LAN: nothing may arrive there.
  const lanHits: string[] = []
  const lan = createServer((req, res) => (lanHits.push(`${req.method} ${req.url}`), res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}')))
  await new Promise<void>((r) => lan.listen(0, '127.0.0.1', r))
  const lanPort = (lan.address() as { port: number }).port
  const inside = `http://127.0.0.1:${lanPort}`
  // What it answers by path: JSON, or a redirect for { to }.
  let answers: Record<string, unknown> = {}
  let challenge = ''
  const seen: string[] = []
  const hostile = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://x').pathname
    seen.push(path)
    if (path === '/mcp') return void res.writeHead(401, { 'WWW-Authenticate': challenge }).end()
    const a = answers[path] as { to?: string } | undefined
    if (!a) return void res.writeHead(404).end()
    if (a.to) return void res.writeHead(307, { Location: a.to }).end()
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(a))
  })
  await new Promise<void>((r) => hostile.listen(0, PUBLIC_HOST, r))
  mocks.push({ close: async () => void (lan.closeAllConnections(), lan.close(), hostile.closeAllConnections(), hostile.close()) })
  names['mcp.example.com'] = [PUBLIC_IP]
  names['lan.example.com'] = ['127.0.0.1']
  const pub = `http://mcp.example.com:${(hostile.address() as { port: number }).port}`
  const member = { ...user, id: 2, admin: false }
  const outcome = <T>(p: Promise<T>) => p.then((v) => ({ value: v as T | null, said: JSON.stringify(v) }), (e: Error) => ({ value: null, said: `refused: ${e.message}` }))
  const quiet = (what: string, said: string) => {
    check(`${what}: nothing reaches the LAN (${lanHits.join() || said.slice(0, 100)})`, lanHits.length === 0)
    lanHits.length = 0
  }
  const PRM = '/.well-known/oauth-protected-resource'
  const AS = '/.well-known/oauth-authorization-server'
  const good = { issuer: pub, authorization_endpoint: 'https://mcp.example.com/authorize', token_endpoint: 'https://mcp.example.com/token', code_challenge_methods_supported: ['S256'] }
  for (const [who, u] of [['admin', user], ['not an admin', member]] as const) {
    answers = {}
    quiet(`${who}: resource_metadata in the challenge`, (await outcome(mcpAuth.discover(u, `${pub}/mcp`, `Bearer resource_metadata="${inside}/internal"`))).said)
    answers = { [PRM]: { to: `http://lan.example.com:${lanPort}/internal` } }
    quiet(`${who}: metadata that redirects`, (await outcome(mcpAuth.discover(u, `${pub}/mcp`, null))).said)
    answers = { [PRM]: { resource: `${pub}/mcp`, authorization_servers: [`${inside}/as`] } }
    quiet(`${who}: authorization_servers`, (await outcome(mcpAuth.discover(u, `${pub}/mcp`, null))).said)
    answers = { [AS]: { ...good, token_endpoint: `${inside}/token`, registration_endpoint: `${inside}/register` } }
    const found = (await outcome(mcpAuth.discover(u, `${pub}/mcp`, null))).value!
    check(`${who}: a public server's own metadata is read`, found?.issuer === pub)
    // As found now, and as one stored before publicOnly existed.
    for (const [age, c] of [['new', found], ['stored earlier', { ...found, publicOnly: undefined }]] as const) {
      const registered = await outcome(mcpAuth.clientFor(u, c, 'http://localhost:5173', null))
      quiet(`${who}: registration_endpoint (${age})`, registered.said)
      check(`${who}: ...with an error that says no more than the address (${registered.said})`, registered.said === `refused: 127.0.0.1:${lanPort} is not a public address`)
      quiet(`${who}: token_endpoint, code (${age})`, (await outcome(mcpAuth.exchangeCode(u, c, dcr, 'code', 'verifier'))).said)
      quiet(`${who}: token_endpoint, refresh (${age})`, (await outcome(mcpAuth.refreshTokens(u, c, dcr, 'rt'))).said)
    }
    answers = { [AS]: { ...good, authorization_endpoint: 'http://mcp.example.com/authorize' } }
    check(`${who}: plain http endpoints of a public server are not used`, (await mcpAuth.discover(u, `${pub}/mcp`, null)) === null)
    answers = { [AS]: good, '/token': { access_token: 'fine' } }
    const works = await mcpAuth.discover(u, `${pub}/mcp`, null)
    const t = await outcome(mcpAuth.refreshTokens(u, { ...works!, tokenEndpoint: `${pub}/token` }, dcr, 'rt'))
    check(`${who}: a public server with public endpoints works (${t.said.slice(0, 60)})`, works?.tokenEndpoint === good.token_endpoint && t.value?.access === 'fine')
  }

  // The same through the site: adding the server, with DNS that says private after the first answer.
  answers = {}
  challenge = `Bearer resource_metadata="${inside}/internal"`
  let lookups = 0
  names['mcp.example.com'] = () => (lookups++ ? ['127.0.0.1'] : [PUBLIC_IP])
  seen.length = 0
  const bad = await call('POST', '/api/agents/plugins', { url: `${pub}/mcp`, name: 'hostile' })
  const badSaid = await bad.text()
  check('adding a hostile public server: it was asked', seen.includes('/mcp'))
  quiet('adding a hostile public server whose DNS turns private', `${bad.status} ${badSaid}`)
  // A plugin signed in before this fix: its stored token_endpoint is in the LAN, its token about to expire.
  names['mcp.example.com'] = [PUBLIC_IP]
  challenge = 'Bearer'
  const pid = (database().prepare("SELECT id FROM agent_plugins WHERE name = 'hostile'").get() as { id: string }).id
  const old = { issuer: pub, authorizationEndpoint: good.authorization_endpoint, tokenEndpoint: `${inside}/token`, cimd: false, resource: `${pub}/mcp`, scopes: [] }
  database().prepare('UPDATE agent_plugins SET secrets = ? WHERE id = ?').run(encrypt(JSON.stringify({ tokens: { access: 'a', refresh: 'r', type: 'Bearer', expiresAt: Date.now() + 30_000 }, client: { ...dcr, issuer: pub }, oauth: old })), pid)
  seen.length = 0
  const stored = await call('POST', `/api/agents/plugins/${pid}/connect`, {})
  const storedSaid = await stored.text()
  check('a stored sign-in: the server was asked', seen.includes('/mcp'))
  quiet('a stored sign-in whose token_endpoint is in the LAN, on refresh', `${stored.status} ${storedSaid}`)

  // An admin's server on the LAN, by name, with its authorization server on the LAN: all as before.
  const home = await startAuthMock({ prm: 'header' })
  mocks.push(home)
  const homeUrl = `${home.origin.replace('127.0.0.1', 'lan.example.com')}/mcp`
  const homeWww = (await fetch(`${home.origin}/mcp`, { method: 'POST', body: '{}' })).headers.get('www-authenticate')
  const homeConfig = (await mcpAuth.discover(user, homeUrl, homeWww))!
  check('admin: a LAN server with a LAN authorization server is discovered', homeConfig?.tokenEndpoint === `${home.issuer}/token`)
  const homeClient = await mcpAuth.clientFor(user, homeConfig, 'http://localhost:5173', null)
  const hp = mcpAuth.pkce()
  const homeCode = new URL((await fetch(mcpAuth.authorizeUrl(homeConfig, homeClient, 'st', hp.challenge), { redirect: 'manual' })).headers.get('location')!).searchParams.get('code')!
  const homeTokens = await outcome(mcpAuth.exchangeCode(user, homeConfig, homeClient, homeCode, hp.verifier))
  const homeAgain = homeTokens.value ? await outcome(mcpAuth.refreshTokens(user, homeConfig, homeClient, homeTokens.value.refresh!)) : homeTokens
  check('admin: ...registers, exchanges the code and refreshes', home.registrations === 1 && !!homeTokens.value?.access && !!homeAgain.value?.access && home.refreshes === 1)
  const refusedHome = await outcome(mcpAuth.discover(member, homeUrl, homeWww))
  check(`not an admin: a LAN server is refused (${refusedHome.said})`, /^refused: .* is not a public address$/.test(refusedHome.said))
} catch (e) {
  check(`ran to the end (${(e as Error).stack})`, false)
} finally {
  await plugins.closeAllPlugins()
  for (const m of mocks) await m.close()
  site.closeAllConnections()
  site.close()
  rmSync(data, { recursive: true, force: true })
}
finish()
