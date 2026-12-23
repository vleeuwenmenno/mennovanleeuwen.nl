import { createHash, randomBytes } from 'node:crypto'
import type { User } from './auth.ts'
import { EgressError, guardedFetch, PUBLIC_REACH, readCapped, serverReach, type Reach } from './egress.ts'

// OAuth for MCP servers (the MCP authorization spec, OAuth 2.1): finding the authorization server
// from a 401 (RFC 9728 protected resource metadata, then RFC 8414 / OpenID discovery), a client
// identity (a Client ID Metadata Document this server hosts, or Dynamic Client Registration,
// RFC 7591), PKCE with S256 only, the resource indicator (RFC 8707) on authorize and token
// requests, and the token and refresh requests. Nothing here stores anything: server/agentPlugins.ts
// keeps the results, encrypted, per account and plugin. Every request goes through the egress guard,
// and since every address here comes from the MCP server's answers, an admin's requests reach
// private addresses only when the MCP server itself is on one (Reach in server/egress.ts).

const MAX_METADATA = 256 * 1024
const TIMEOUT = 15_000

/** The authorization server for one MCP server, as discovered. */
export type OAuthConfig = {
  issuer: string
  authorizationEndpoint: string
  tokenEndpoint: string
  registrationEndpoint?: string
  /** The authorization server accepts a Client ID Metadata Document as client_id. */
  cimd: boolean
  /** The resource indicator: the MCP server's canonical URL. */
  resource: string
  /** What is asked for: the challenge's scope, plus the resource's (or else the server's) supported scopes. */
  scopes: string[]
  /** Found through a public server: its endpoints must be public, whatever that server's name resolves to later. Missing in ones stored before this. */
  publicOnly?: true
}
/** The client this server is to the authorization server. */
export type OAuthClient = { id: string; secret?: string; method: 'none' | 'client_secret_post' | 'client_secret_basic'; issuer: string; redirectUri: string; kind: 'cimd' | 'dcr' }
export type Tokens = { access: string; refresh?: string; expiresAt?: number; scope?: string; type: string }

/** An OAuth error answer (invalid_grant and the like). */
export class OAuthError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

// --- WWW-Authenticate ------------------------------------------------------------------------------

/** The Bearer challenge's parameters (resource_metadata, scope, error), lower-cased names. */
export function parseChallenge(header: string | null): Record<string, string> {
  if (!header) return {}
  const at = header.search(/bearer\b/i)
  const text = at >= 0 ? header.slice(at + 6) : header
  const out: Record<string, string> = {}
  const re = /([a-zA-Z_][\w-]*)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^\s,]+))/g
  let m
  while ((m = re.exec(text))) {
    const key = m[1].toLowerCase()
    // The next scheme's parameters are not this one's.
    if (/^(basic|digest|negotiate|dpop)$/i.test(key)) break
    if (!(key in out)) out[key] = m[2] !== undefined ? m[2].replace(/\\(.)/g, '$1') : m[3]
  }
  return out
}

// --- Discovery -----------------------------------------------------------------------------------

async function getJson(user: User | null, url: string, reach: Reach): Promise<Record<string, unknown> | null> {
  try {
    const res = await guardedFetch(user, url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT) }, reach)
    if (!res.ok) {
      await res.body?.cancel().catch(() => {})
      return null
    }
    const body = JSON.parse((await readCapped(res, MAX_METADATA)).toString('utf8')) as unknown
    return body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : null
  } catch (e) {
    if (e instanceof EgressError) throw e
    return null
  }
}

/** The protected resource metadata addresses to try for an MCP server, in order (RFC 9728 §3.1). */
export function resourceMetadataUrls(serverUrl: string): string[] {
  const u = new URL(serverUrl)
  const path = u.pathname.replace(/\/+$/, '')
  return [...(path && path !== '/' ? [`${u.origin}/.well-known/oauth-protected-resource${path}`] : []), `${u.origin}/.well-known/oauth-protected-resource`]
}

/** The authorization server metadata addresses for an issuer, in order (RFC 8414 §3.1 path insertion, then OpenID Connect). */
export function authServerMetadataUrls(issuer: string): string[] {
  const u = new URL(issuer)
  const path = u.pathname.replace(/\/+$/, '')
  if (!path) return [`${u.origin}/.well-known/oauth-authorization-server`, `${u.origin}/.well-known/openid-configuration`]
  return [`${u.origin}/.well-known/oauth-authorization-server${path}`, `${u.origin}/.well-known/openid-configuration${path}`, `${u.origin}${path}/.well-known/openid-configuration`]
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x && x.length < 200 && !/\s/.test(x)) : [])
/** An address from a server's answer; `insecure` allows plain http (an admin's server on a private address). */
const webUrl = (v: unknown, insecure: boolean): string | null => {
  if (typeof v !== 'string') return null
  try {
    const u = new URL(v)
    if (u.username || u.password) return null
    if (u.protocol === 'https:' || (u.protocol === 'http:' && (insecure || /^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname)))) return u.href
  } catch {
    /* not an address */
  }
  return null
}

/**
 * The authorization server behind an MCP server that answered 401 (its WWW-Authenticate header
 * in `www`), or null when it has none. The challenge's resource_metadata first, else the
 * well-known addresses; then the authorization server's own metadata. `answered` is the reach of
 * the server that sent `www` (McpAuthRequired has it); without it the server is looked up now.
 */
export async function discover(user: User | null, serverUrl: string, www: string | null, answered?: Reach): Promise<OAuthConfig | null> {
  const challenge = parseChallenge(www)
  const reach = answered ?? (await serverReach(user, serverUrl, AbortSignal.timeout(TIMEOUT)))
  const insecure = reach.inside
  const server = new URL(serverUrl)
  server.hash = ''
  let prm: Record<string, unknown> | null = null
  const hinted = webUrl(challenge.resource_metadata, insecure)
  if (hinted) prm = await getJson(user, hinted, reach)
  if (!prm) for (const url of resourceMetadataUrls(server.href)) if ((prm = await getJson(user, url, reach))) break
  // The resource as the metadata names it, when it is this server's own (RFC 9728 §3.3); else the server's address.
  let resource = server.href
  if (prm && typeof prm.resource === 'string') {
    try {
      const r = new URL(prm.resource)
      if (r.origin === server.origin) resource = r.href
    } catch {
      /* keep the server's address */
    }
  }
  // Without resource metadata, servers from before it (MCP 2025-03-26) are their own authorization server.
  const issuers = prm ? strings(prm.authorization_servers).map((s) => webUrl(s, insecure)).filter((s): s is string => !!s) : [server.origin]
  for (const issuer of issuers.slice(0, 3)) {
    let as: Record<string, unknown> | null = null
    for (const url of authServerMetadataUrls(issuer)) if ((as = await getJson(user, url, reach))) break
    if (!as) continue
    const authorizationEndpoint = webUrl(as.authorization_endpoint, insecure)
    const tokenEndpoint = webUrl(as.token_endpoint, insecure)
    if (!authorizationEndpoint || !tokenEndpoint) continue
    // PKCE with S256 is required; a server that lists its methods without it can't be used.
    const methods = strings(as.code_challenge_methods_supported)
    if (methods.length && !methods.includes('S256')) continue
    const supported = prm && Array.isArray(prm.scopes_supported) ? strings(prm.scopes_supported) : strings(as.scopes_supported)
    const scopes = [...new Set([...(challenge.scope ?? '').split(/\s+/).filter(Boolean), ...supported])].slice(0, 50)
    return {
      issuer: typeof as.issuer === 'string' ? as.issuer : issuer,
      authorizationEndpoint,
      tokenEndpoint,
      ...(webUrl(as.registration_endpoint, insecure) ? { registrationEndpoint: webUrl(as.registration_endpoint, insecure)! } : {}),
      cimd: as.client_id_metadata_document_supported === true,
      resource,
      scopes,
      ...(reach.inside ? {} : { publicOnly: true as const }),
    }
  }
  return null
}

/** Where a config's endpoints may be: the MCP server's reach (its `resource` is on that server), judged again for each use. */
const configReach = async (user: User | null, config: OAuthConfig, signal: AbortSignal) => (config.publicOnly ? PUBLIC_REACH : serverReach(user, config.resource, signal))

// --- The client ----------------------------------------------------------------------------------

/** Where the Client ID Metadata Document is served (server/agentPlugins.ts), for an origin. */
export const clientMetadataUrl = (origin: string) => `${origin}/oauth/mcp-client.json`
export const callbackUrl = (origin: string) => `${origin}/api/agents/plugins/oauth/callback`

/** The Client ID Metadata Document: its client_id is its own address. */
export function clientMetadata(origin: string) {
  return {
    client_id: clientMetadataUrl(origin),
    client_name: 'MvL OS',
    client_uri: origin,
    redirect_uris: [callbackUrl(origin)],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  }
}

/**
 * Whether a metadata document can serve as the client identity: the authorization server says it
 * takes one, and this site is reachable at a public https address for it to fetch (never on
 * localhost or plain http, where Dynamic Client Registration is used instead).
 */
export function canUseCimd(config: OAuthConfig, origin: string): boolean {
  if (!config.cimd) return false
  try {
    const u = new URL(origin)
    return u.protocol === 'https:' && !/^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/i.test(u.hostname) && !u.hostname.endsWith('.localhost')
  } catch {
    return false
  }
}

/**
 * The client to use: the metadata document when possible, else one registered earlier with this
 * authorization server for this redirect address, else a new registration. Throws when neither works.
 */
export async function clientFor(user: User | null, config: OAuthConfig, origin: string, known: OAuthClient | null): Promise<OAuthClient> {
  const redirectUri = callbackUrl(origin)
  if (canUseCimd(config, origin)) return { id: clientMetadataUrl(origin), method: 'none', issuer: config.issuer, redirectUri, kind: 'cimd' }
  if (known && known.kind === 'dcr' && known.issuer === config.issuer && known.redirectUri === redirectUri) return known
  if (!config.registrationEndpoint) throw new OAuthError('no_client', 'This server’s sign-in neither accepts a client metadata document from this site nor lets clients register, so it can’t be connected from here')
  const signal = AbortSignal.timeout(TIMEOUT)
  const res = await guardedFetch(user, config.registrationEndpoint, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ client_name: 'MvL OS', client_uri: origin, redirect_uris: [redirectUri], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none', ...(config.scopes.length ? { scope: config.scopes.join(' ') } : {}) }),
    signal,
  }, await configReach(user, config, signal))
  const body = await readCapped(res, MAX_METADATA).then((b) => JSON.parse(b.toString('utf8')) as Record<string, unknown>).catch(() => ({}) as Record<string, unknown>)
  if (!res.ok || typeof body.client_id !== 'string' || !body.client_id) throw new OAuthError('registration_failed', `The server refused to register this client${typeof body.error_description === 'string' ? `: ${body.error_description.slice(0, 200)}` : typeof body.error === 'string' ? ` (${body.error.slice(0, 80)})` : ` (HTTP ${res.status})`}`)
  const method = body.token_endpoint_auth_method === 'client_secret_basic' ? 'client_secret_basic' : typeof body.client_secret === 'string' && body.client_secret ? 'client_secret_post' : 'none'
  return { id: body.client_id.slice(0, 500), ...(typeof body.client_secret === 'string' && body.client_secret ? { secret: body.client_secret } : {}), method, issuer: config.issuer, redirectUri, kind: 'dcr' }
}

// --- Authorization code with PKCE ----------------------------------------------------------------

export function pkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url')
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }
}

export function authorizeUrl(config: OAuthConfig, client: OAuthClient, state: string, challenge: string): string {
  const u = new URL(config.authorizationEndpoint)
  u.searchParams.set('response_type', 'code')
  u.searchParams.set('client_id', client.id)
  u.searchParams.set('redirect_uri', client.redirectUri)
  u.searchParams.set('state', state)
  u.searchParams.set('code_challenge', challenge)
  u.searchParams.set('code_challenge_method', 'S256')
  u.searchParams.set('resource', config.resource)
  if (config.scopes.length) u.searchParams.set('scope', config.scopes.join(' '))
  return u.href
}

async function tokenRequest(user: User | null, config: OAuthConfig, client: OAuthClient, params: Record<string, string>): Promise<Tokens> {
  const form = new URLSearchParams({ ...params, resource: config.resource })
  const headers: Record<string, string> = { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }
  if (client.method === 'client_secret_basic' && client.secret) headers.Authorization = `Basic ${Buffer.from(`${encodeURIComponent(client.id)}:${encodeURIComponent(client.secret)}`).toString('base64')}`
  else {
    form.set('client_id', client.id)
    if (client.method === 'client_secret_post' && client.secret) form.set('client_secret', client.secret)
  }
  let res: Response
  try {
    const signal = AbortSignal.timeout(TIMEOUT)
    // No redirects: a token endpoint that redirects is not followed with the code or refresh token.
    res = await guardedFetch(user, config.tokenEndpoint, { method: 'POST', redirect: 'manual', headers, body: form, signal }, await configReach(user, config, signal))
  } catch (e) {
    if (e instanceof EgressError) throw e
    throw new OAuthError('unreachable', 'The sign-in server did not answer')
  }
  const body = await readCapped(res, MAX_METADATA).then((b) => JSON.parse(b.toString('utf8')) as Record<string, unknown>).catch(() => ({}) as Record<string, unknown>)
  if (!res.ok || typeof body.access_token !== 'string' || !body.access_token) {
    const code = typeof body.error === 'string' ? body.error.slice(0, 60) : res.ok ? 'invalid_response' : `http_${res.status}`
    throw new OAuthError(code, `The sign-in server refused (${code}${typeof body.error_description === 'string' ? `: ${body.error_description.slice(0, 200)}` : ''})`)
  }
  const expires = Number(body.expires_in)
  return {
    access: body.access_token,
    ...(typeof body.refresh_token === 'string' && body.refresh_token ? { refresh: body.refresh_token } : {}),
    ...(Number.isFinite(expires) && expires > 0 ? { expiresAt: Date.now() + expires * 1000 } : {}),
    ...(typeof body.scope === 'string' ? { scope: body.scope.slice(0, 2000) } : {}),
    type: typeof body.token_type === 'string' ? body.token_type : 'Bearer',
  }
}

export const exchangeCode = (user: User | null, config: OAuthConfig, client: OAuthClient, code: string, verifier: string) =>
  tokenRequest(user, config, client, { grant_type: 'authorization_code', code, redirect_uri: client.redirectUri, code_verifier: verifier })

export const refreshTokens = async (user: User | null, config: OAuthConfig, client: OAuthClient, refresh: string): Promise<Tokens> => {
  const t = await tokenRequest(user, config, client, { grant_type: 'refresh_token', refresh_token: refresh })
  // A server that doesn't rotate refresh tokens keeps the old one valid.
  return t.refresh ? t : { ...t, refresh }
}
