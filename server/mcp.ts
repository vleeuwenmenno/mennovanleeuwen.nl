import { spawn, type ChildProcess } from 'node:child_process'
import type { User } from './auth.ts'
import { guardedFetch, reachOf, readCapped, type Reach } from './egress.ts'
import { withoutPrivateRequest } from './privateRequest.ts'

// A Model Context Protocol client (https://modelcontextprotocol.io), for the Agents app's plugins
// (server/agentPlugins.ts). Nothing here knows any particular server. Three transports:
//
// - Streamable HTTP (the current spec): every message is a POST that answers with JSON or an SSE
//   stream; a session id from initialize goes along on every later request (a 404 for it means the
//   session ended: initialize again); MCP-Protocol-Version after negotiation; a GET stream for what
//   the server says on its own (tools/list_changed), skipped when the server answers 405.
// - HTTP+SSE (2024-11-05), the backwards-compatible fallback: when the first POST is refused
//   (400/404/405) or answers something that isn't JSON-RPC, a GET opens an event stream whose
//   `endpoint` event names where to POST; replies come back on the stream.
// - stdio: a local process speaking newline-delimited JSON-RPC (admin-only, behind a flag; the
//   caller decides that).
//
// Requests to a server go through guardedFetch (the egress guard), never follow a redirect to
// another origin (the bearer token or static header would go with it), are timed, size-capped, and
// end when the caller's signal does.

export const LATEST_PROTOCOL = '2025-11-25'
const SUPPORTED_PROTOCOLS = new Set(['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'])
const MAX_JSON = 8 * 1024 * 1024
const MAX_EVENT = 8 * 1024 * 1024
const MAX_TOOLS = 500
const MAX_PAGES = 20
export const DEFAULT_TIMEOUT = 20_000
export const CALL_TIMEOUT = 120_000

type JsonRpc = { jsonrpc?: string; id?: string | number | null; method?: string; params?: unknown; result?: unknown; error?: { code?: number; message?: string; data?: unknown } }
export type McpTool = { name: string; title?: string; description?: string; inputSchema?: unknown; annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean; title?: string } }
export type InitResult = { protocolVersion: string; serverInfo?: { name?: string; version?: string }; capabilities?: Record<string, unknown> }

/** The server wants credentials (401), or more of them (403 insufficient_scope). */
export class McpAuthRequired extends Error {
  www: string | null
  status: number
  /** Where that server's answer (its challenge) may lead, for discover(). */
  reach: Reach
  constructor(www: string | null, status: number, reach: Reach) {
    super(status === 403 ? 'The server needs more permissions' : 'The server needs you to sign in')
    this.www = www
    this.status = status
    this.reach = reach
  }
}
/** An HTTP answer that isn't usable. */
export class McpHttpError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}
/** A JSON-RPC error from the server. */
export class McpRpcError extends Error {
  code: number
  constructor(code: number, message: string) {
    super(message)
    this.code = code
  }
}
/** Not a JSON-RPC answer at all: for the fallback to the older transport. */
class NotJsonRpc extends Error {}
/** The streamable session ended (404 for a known session): initialize again. */
class SessionGone extends Error {}

/** The credentials for a request, and what to do after a 401 (true: try once more). */
export type McpAuth = { headers(): Promise<Record<string, string>>; /** `sent`: the headers the refused request carried */ unauthorized(www: string | null, sent: Record<string, string>): Promise<boolean> }
export const NO_AUTH: McpAuth = { headers: async () => ({}), unauthorized: async () => false }

const timeoutSignal = (signal: AbortSignal | undefined, ms: number, life: AbortSignal) => AbortSignal.any([AbortSignal.timeout(ms), life, ...(signal ? [signal] : [])])
const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(done, ms)
    t.unref?.()
    function done() {
      clearTimeout(t)
      signal.removeEventListener('abort', done)
      resolve()
    }
    signal.addEventListener('abort', done, { once: true })
  })

// --- Server-sent events -------------------------------------------------------------------------

export type SseEvent = { event: string; data: string; id?: string }

/** The events of an event-stream body, each at most `max` characters. Cancels the body when left. */
export async function* sseEvents(body: ReadableStream<Uint8Array> | null, max = MAX_EVENT): AsyncGenerator<SseEvent> {
  if (!body) return
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let data: string[] = []
  let size = 0
  let event = ''
  let id: string | undefined
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      if (buffer.length > max) throw new McpHttpError(413, 'An event from the server was too big')
      for (;;) {
        const at = buffer.search(/[\r\n]/)
        if (at < 0) break
        // A \r at the very end may be the first half of \r\n: wait for the next chunk.
        if (buffer[at] === '\r' && at === buffer.length - 1) break
        const line = buffer.slice(0, at)
        buffer = buffer.slice(at + (buffer[at] === '\r' && buffer[at + 1] === '\n' ? 2 : 1))
        if (line === '') {
          if (data.length) yield { event: event || 'message', data: data.join('\n'), ...(id !== undefined ? { id } : {}) }
          data = []
          size = 0
          event = ''
          continue
        }
        if (line.startsWith(':')) continue
        const colon = line.indexOf(':')
        const field = colon < 0 ? line : line.slice(0, colon)
        let value = colon < 0 ? '' : line.slice(colon + 1)
        if (value.startsWith(' ')) value = value.slice(1)
        if (field === 'data') {
          size += value.length
          if (size > max) throw new McpHttpError(413, 'An event from the server was too big')
          data.push(value)
        } else if (field === 'event') event = value
        else if (field === 'id') id = value
      }
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
}

// --- Fetching from a server ---------------------------------------------------------------------

/**
 * guardedFetch to the server's own origin: redirects are followed by hand, each hop guarded
 * again, and only within `origin` (a redirect elsewhere is an error, so credentials never leave).
 * A POST follows only 307 and 308, which keep the method and body. `trust`: the server's reach when
 * `url` came from its answers; without it, `url` is the configured address (see guardedFetch).
 */
export async function originFetch(user: User | null, url: URL, init: RequestInit, origin: string, trust: 'configured' | Reach = 'configured'): Promise<Response> {
  let target = url
  if (target.origin !== origin) throw new McpHttpError(400, `${target.host} is not the server's own site`)
  for (let hop = 0; ; hop++) {
    const res = await guardedFetch(user, target, { ...init, redirect: 'manual' }, trust)
    const location = res.headers.get('location')
    if (res.status < 300 || res.status >= 400 || !location) return res
    await res.body?.cancel().catch(() => {})
    const next = new URL(location, target)
    const method = (init.method ?? 'GET').toUpperCase()
    if (next.origin !== origin) throw new McpHttpError(502, `${target.host} redirected to another site (${next.host}); nothing is sent there`)
    if (hop >= 4) throw new McpHttpError(502, `${target.host} redirected too often`)
    if (method !== 'GET' && res.status !== 307 && res.status !== 308) throw new McpHttpError(502, `${target.host} redirected a request it should have answered`)
    target = next
    trust = reachOf(res)
  }
}

async function errorText(res: Response): Promise<string> {
  const text = (await readCapped(res, 16 * 1024).catch(() => Buffer.alloc(0))).toString('utf8').trim()
  try {
    const j = JSON.parse(text) as { error?: unknown; error_description?: unknown; message?: unknown }
    const msg = typeof j.error === 'object' && j.error ? (j.error as { message?: unknown }).message : (j.error_description ?? j.message ?? j.error)
    if (typeof msg === 'string' && msg) return msg.slice(0, 300)
  } catch {
    /* not JSON */
  }
  return text.slice(0, 300) || `HTTP ${res.status}`
}

/** Whether a 403's challenge asks for more scopes (a step-up, handled like a 401). */
const insufficientScope = (www: string | null) => !!www && /error\s*=\s*"?insufficient_scope/i.test(www)

// --- Connections --------------------------------------------------------------------------------

type Pending = { resolve: (m: JsonRpc) => void; reject: (e: Error) => void }

/** What every transport shares: the handshake, request ids, notifications and server requests. */
abstract class Connection {
  protected life = new AbortController()
  protected nextId = 1
  protected initialized: Promise<InitResult> | null = null
  info: InitResult | null = null
  protocolVersion: string | null = null
  closed = false
  /** Notifications the server sends (tools/list_changed and the like). */
  onNotification: (method: string, params: unknown) => void = () => {}

  abstract get transport(): 'streamable' | 'sse' | 'stdio'
  /** One request, answered (no handshake). */
  protected abstract exchange(message: JsonRpc, signal: AbortSignal): Promise<JsonRpc>
  /** One message that expects no answer. */
  protected abstract post(message: JsonRpc, signal: AbortSignal): Promise<void>
  /** Opens what the transport needs before the handshake (the legacy stream, the process). */
  protected async open(_signal: AbortSignal): Promise<void> {}
  /** After the handshake (the GET stream of Streamable HTTP). */
  protected afterInit(): void {}

  /** The handshake, once (again after the session or process ended). */
  connect(signal?: AbortSignal): Promise<InitResult> {
    if (this.closed) return Promise.reject(new Error('This connection is closed'))
    if (!this.initialized) {
      const run = this.handshake(signal).catch((e) => {
        if (this.initialized === run) this.initialized = null
        throw e
      })
      this.initialized = run
    }
    return this.initialized
  }

  private async handshake(signal?: AbortSignal): Promise<InitResult> {
    const s = timeoutSignal(signal, DEFAULT_TIMEOUT, this.life.signal)
    this.protocolVersion = null
    await this.open(s)
    const reply = await this.exchange({ jsonrpc: '2.0', id: this.nextId++, method: 'initialize', params: { protocolVersion: LATEST_PROTOCOL, capabilities: {}, clientInfo: { name: 'MvL OS', version: process.env.APP_VERSION || 'dev' } } }, s)
    const result = resultOf(reply) as InitResult
    if (!result || typeof result.protocolVersion !== 'string') throw new McpRpcError(-32603, 'The server answered initialize without a protocol version')
    if (!SUPPORTED_PROTOCOLS.has(result.protocolVersion)) throw new McpRpcError(-32603, `The server speaks MCP ${result.protocolVersion}, which this client does not`)
    this.protocolVersion = result.protocolVersion
    this.info = result
    await this.post({ jsonrpc: '2.0', method: 'notifications/initialized' }, s)
    this.afterInit()
    return result
  }

  /** A request after the handshake; a lost session is initialized again, once. */
  async request(method: string, params: unknown, signal?: AbortSignal, timeout = DEFAULT_TIMEOUT): Promise<unknown> {
    for (let attempt = 0; ; attempt++) {
      await this.connect(signal)
      try {
        return resultOf(await this.exchange({ jsonrpc: '2.0', id: this.nextId++, method, params }, timeoutSignal(signal, timeout, this.life.signal)))
      } catch (e) {
        if (!(e instanceof SessionGone) || attempt > 0) throw e instanceof SessionGone ? new McpHttpError(404, 'The server ended the session') : e
        this.initialized = null
      }
    }
  }

  /** A message from the server that isn't the answer being waited for. */
  protected incoming(m: JsonRpc) {
    if (!m || typeof m !== 'object' || typeof m.method !== 'string') return
    if (m.id === undefined || m.id === null) {
      try {
        this.onNotification(m.method, m.params)
      } catch {
        /* a listener's problem */
      }
      return
    }
    // A request from the server: ping is answered; nothing else is offered (no sampling, roots or elicitation).
    const answer: JsonRpc = m.method === 'ping' ? { jsonrpc: '2.0', id: m.id, result: {} } : { jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Not supported by this client' } }
    void this.post(answer, timeoutSignal(undefined, DEFAULT_TIMEOUT, this.life.signal)).catch(() => {})
  }

  async close(): Promise<void> {
    this.closed = true
    this.life.abort(new Error('closed'))
  }
}

function resultOf(m: JsonRpc): unknown {
  if (m.error) throw new McpRpcError(typeof m.error.code === 'number' ? m.error.code : -32603, typeof m.error.message === 'string' ? m.error.message.slice(0, 500) : 'The server returned an error')
  return m.result
}

const isResponse = (m: JsonRpc, id: unknown) => !!m && typeof m === 'object' && m.id === id && (m.result !== undefined || m.error !== undefined)

/** Streamable HTTP, falling back to HTTP+SSE. */
export class HttpConnection extends Connection {
  private mode: 'streamable' | 'sse'
  private decided = false
  private connecting: Promise<InitResult> | null = null
  sessionId: string | null = null
  private legacy: { endpoint: URL; reach: Reach; pending: Map<unknown, Pending>; stream: AbortController } | null = null
  private listening = false
  private readonly url: URL
  private readonly origin: string
  private readonly user: User | null
  private readonly auth: McpAuth
  /** Whether the GET stream for server messages may be opened (only while the plugin is on). */
  listen = false

  constructor(user: User | null, url: string, auth: McpAuth, preferred: 'streamable' | 'sse' | null = null, sessionId: string | null = null) {
    super()
    this.user = user
    this.url = new URL(url)
    this.origin = this.url.origin
    this.auth = auth
    this.mode = preferred ?? 'streamable'
    this.sessionId = sessionId
  }

  get transport() {
    return this.mode
  }

  /** Called when the session id changes (to remember it). */
  onSession: (id: string | null) => void = () => {}

  private async send(url: URL, init: RequestInit, signal: AbortSignal, trust?: Reach): Promise<Response> {
    for (let retried = false; ; retried = true) {
      const auth = await this.auth.headers()
      const headers = { ...(init.headers as Record<string, string>), ...auth }
      const res = await originFetch(this.user, url, { ...init, headers, signal }, this.origin, trust)
      const www = res.headers.get('www-authenticate')
      if (res.status === 401 || (res.status === 403 && insufficientScope(www))) {
        await res.body?.cancel().catch(() => {})
        if (!retried && res.status === 401 && (await this.auth.unauthorized(www, auth))) continue
        throw new McpAuthRequired(www, res.status, reachOf(res))
      }
      return res
    }
  }

  private headers(): Record<string, string> {
    return {
      ...(this.sessionId ? { 'Mcp-Session-Id': this.sessionId } : {}),
      ...(this.protocolVersion && this.mode === 'streamable' ? { 'MCP-Protocol-Version': this.protocolVersion } : {}),
    }
  }

  protected override async open(signal: AbortSignal) {
    if (this.mode === 'sse') await this.openLegacy(signal)
  }

  override connect(signal?: AbortSignal): Promise<InitResult> {
    // Until a handshake works, each one decides the transport: Streamable HTTP, else the older
    // HTTP+SSE (or the other way round, starting with the one that worked before).
    if (this.decided || this.closed) return super.connect(signal)
    if (this.connecting) return this.connecting
    const first = this.mode
    const attempt = super.connect(signal).then(
      (r) => r,
      async (e) => {
        if (!fallsBack(e)) throw e
        this.mode = first === 'streamable' ? 'sse' : 'streamable'
        this.initialized = null
        try {
          return await super.connect(signal)
        } catch (e2) {
          this.mode = first
          this.initialized = null
          throw first === 'streamable' ? e : e2
        }
      },
    ).then(
      (r) => {
        this.decided = true
        return r
      },
    ).finally(() => {
      if (this.connecting === attempt) this.connecting = null
    })
    this.connecting = attempt
    return attempt
  }

  protected async exchange(message: JsonRpc, signal: AbortSignal): Promise<JsonRpc> {
    if (this.mode === 'sse') return this.legacyExchange(message, signal)
    const initialize = message.method === 'initialize'
    if (initialize) this.sessionId = null
    const res = await this.send(this.url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...this.headers() }, body: JSON.stringify(message) }, signal)
    if (res.status === 404 && this.sessionId && !initialize) {
      await res.body?.cancel().catch(() => {})
      this.sessionId = null
      this.onSession(null)
      throw new SessionGone()
    }
    if (!res.ok) throw new McpHttpError(res.status, `${this.url.host}: ${await errorText(res)}`)
    if (initialize) {
      const sid = res.headers.get('mcp-session-id')
      this.sessionId = sid && /^[\x21-\x7e]{1,256}$/.test(sid) ? sid : null
      this.onSession(this.sessionId)
    }
    const type = (res.headers.get('content-type') ?? '').toLowerCase()
    if (type.includes('text/event-stream')) {
      for await (const ev of sseEvents(res.body)) {
        if (ev.event !== 'message') continue
        let m: JsonRpc
        try {
          m = JSON.parse(ev.data) as JsonRpc
        } catch {
          continue
        }
        for (const one of Array.isArray(m) ? (m as JsonRpc[]) : [m]) {
          if (isResponse(one, message.id)) return one
          this.incoming(one)
        }
      }
      throw new McpHttpError(502, `${this.url.host} ended its answer without a reply`)
    }
    if (!type.includes('application/json')) {
      await res.body?.cancel().catch(() => {})
      throw new NotJsonRpc(`${this.url.host} did not answer with JSON-RPC`)
    }
    let body: unknown
    try {
      body = JSON.parse((await readCapped(res, MAX_JSON)).toString('utf8'))
    } catch (e) {
      if (e instanceof Error && 'status' in e) throw e
      throw new NotJsonRpc(`${this.url.host} did not answer with JSON-RPC`)
    }
    const all = (Array.isArray(body) ? body : [body]) as JsonRpc[]
    let found: JsonRpc | null = null
    for (const one of all) {
      if (isResponse(one, message.id)) found = one
      else this.incoming(one)
    }
    if (!found) throw new NotJsonRpc(`${this.url.host} did not answer with JSON-RPC`)
    return found
  }

  protected async post(message: JsonRpc, signal: AbortSignal): Promise<void> {
    if (this.mode === 'sse') {
      const legacy = this.legacy
      if (!legacy) throw new McpHttpError(502, 'The event stream closed')
      const res = await this.send(legacy.endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(message) }, signal, legacy.reach)
      await res.body?.cancel().catch(() => {})
      if (!res.ok) throw new McpHttpError(res.status, `${this.url.host} refused a message (HTTP ${res.status})`)
      return
    }
    const res = await this.send(this.url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...this.headers() }, body: JSON.stringify(message) }, signal)
    await res.body?.cancel().catch(() => {})
    if (!res.ok && res.status !== 202) throw new McpHttpError(res.status, `${this.url.host} refused a message (HTTP ${res.status})`)
  }

  // --- the older HTTP+SSE transport ---

  private async openLegacy(signal: AbortSignal) {
    this.closeLegacy()
    const stream = new AbortController()
    const pending = new Map<unknown, Pending>()
    const stop = () => stream.abort()
    this.life.signal.addEventListener('abort', stop, { once: true })
    // The handshake's deadline covers opening the stream, not the stream's life after it.
    let opened = false
    const early = () => {
      if (!opened) stream.abort()
    }
    signal.addEventListener('abort', early, { once: true })
    // Detached from the request that opens it: the stream lives on after that request ends.
    const res = await withoutPrivateRequest(() => this.send(this.url, { method: 'GET', headers: { Accept: 'text/event-stream' } }, stream.signal))
    if (!res.ok) throw new McpHttpError(res.status, `${this.url.host}: ${await errorText(res)}`)
    if (!(res.headers.get('content-type') ?? '').toLowerCase().includes('text/event-stream')) {
      await res.body?.cancel().catch(() => {})
      throw new McpHttpError(415, `${this.url.host} is not an MCP server (no event stream)`)
    }
    // The stream outlives this call: it is read in the background, detached from the request that opened it.
    const endpoint = await new Promise<URL>((resolve, reject) => {
      const giveUp = () => reject(new McpHttpError(504, `${this.url.host} did not say where to send messages`))
      signal.addEventListener('abort', giveUp, { once: true })
      void withoutPrivateRequest(async () => {
        let found = false
        try {
          for await (const ev of sseEvents(res.body)) {
            if (ev.event === 'endpoint' && !found) {
              let at: URL
              try {
                at = new URL(ev.data.trim(), this.url)
              } catch {
                return reject(new McpHttpError(502, `${this.url.host} named a bad message address`))
              }
              if (at.origin !== this.origin) return reject(new McpHttpError(502, `${this.url.host} named a message address on another site (${at.host})`))
              found = true
              opened = true
              signal.removeEventListener('abort', giveUp)
              signal.removeEventListener('abort', early)
              resolve(at)
              continue
            }
            if (ev.event !== 'message') continue
            let m: JsonRpc
            try {
              m = JSON.parse(ev.data) as JsonRpc
            } catch {
              continue
            }
            for (const one of Array.isArray(m) ? (m as JsonRpc[]) : [m]) {
              const waiter = one && one.id !== undefined && one.id !== null && (one.result !== undefined || one.error !== undefined) ? pending.get(one.id) : undefined
              if (waiter) {
                pending.delete(one.id)
                waiter.resolve(one)
              } else this.incoming(one)
            }
          }
        } catch {
          /* the stream broke */
        } finally {
          if (!found) reject(new McpHttpError(502, `${this.url.host} closed the event stream`))
          for (const p of pending.values()) p.reject(new McpHttpError(502, `${this.url.host} closed the event stream`))
          pending.clear()
          this.life.signal.removeEventListener('abort', stop)
          if (this.legacy?.stream === stream) {
            this.legacy = null
            // The session went with the stream: the next request starts over.
            this.initialized = null
          }
        }
      })
    })
    this.legacy = { endpoint, reach: reachOf(res), pending, stream }
  }

  private closeLegacy() {
    this.legacy?.stream.abort()
    this.legacy = null
  }

  private async legacyExchange(message: JsonRpc, signal: AbortSignal): Promise<JsonRpc> {
    const legacy = this.legacy
    if (!legacy) {
      this.initialized = null
      throw new SessionGone()
    }
    const answer = new Promise<JsonRpc>((resolve, reject) => {
      legacy.pending.set(message.id, { resolve, reject })
      signal.addEventListener('abort', () => {
        legacy.pending.delete(message.id)
        reject(signal.reason instanceof Error ? signal.reason : new McpHttpError(504, 'The server took too long'))
      }, { once: true })
    })
    try {
      await this.post(message, signal)
    } catch (e) {
      legacy.pending.delete(message.id)
      throw e
    }
    return answer
  }

  // --- the GET stream for server messages (Streamable HTTP) ---

  protected override afterInit() {
    if (this.mode === 'streamable' && this.listen) this.startListening()
  }

  /** Opens the GET stream (while `listen`), reconnecting with backoff; stops for 405 or when closed. */
  startListening() {
    if (this.listening || this.mode !== 'streamable' || this.closed) return
    this.listening = true
    const life = this.life.signal
    void withoutPrivateRequest(async () => {
      let delay = 1000
      try {
        while (!life.aborted && this.listen) {
          try {
            const res = await this.send(this.url, { method: 'GET', headers: { Accept: 'text/event-stream', ...this.headers() } }, life)
            if (res.status === 405 || res.status === 404) {
              await res.body?.cancel().catch(() => {})
              return
            }
            if (!res.ok || !(res.headers.get('content-type') ?? '').toLowerCase().includes('text/event-stream')) await res.body?.cancel().catch(() => {})
            else {
              delay = 1000
              for await (const ev of sseEvents(res.body)) {
                if (ev.event !== 'message') continue
                try {
                  const m = JSON.parse(ev.data) as JsonRpc
                  for (const one of Array.isArray(m) ? (m as JsonRpc[]) : [m]) this.incoming(one)
                } catch {
                  /* not JSON */
                }
              }
            }
          } catch (e) {
            if (life.aborted || e instanceof McpAuthRequired) return
          }
          await sleep(delay, life)
          delay = Math.min(delay * 2, 60_000)
        }
      } finally {
        this.listening = false
      }
    })
  }

  override async close() {
    const session = this.mode === 'streamable' ? this.sessionId : null
    await super.close()
    this.closeLegacy()
    // Ends the session on the server too (it may refuse with 405: fine), whatever request closes it.
    if (session) await withoutPrivateRequest(async () => {
      try {
        const headers = { 'Mcp-Session-Id': session, ...(this.protocolVersion ? { 'MCP-Protocol-Version': this.protocolVersion } : {}), ...(await this.auth.headers()) }
        const res = await originFetch(this.user, this.url, { method: 'DELETE', headers, signal: AbortSignal.timeout(5000) }, this.origin)
        await res.body?.cancel().catch(() => {})
      } catch {
        /* best effort */
      }
    })
  }
}

const fallsBack = (e: unknown) => e instanceof NotJsonRpc || (e instanceof McpHttpError && (e.status === 400 || e.status === 404 || e.status === 405 || e.status === 415))

// --- stdio ---------------------------------------------------------------------------------------

export type StdioConfig = { command: string; args: string[]; env: Record<string, string>; cwd?: string }

/** The environment a stdio server starts with: a minimal one (never the server's own secrets) plus its own values. */
function childEnv(extra: Record<string, string>): Record<string, string> {
  const keep = ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TZ', 'TMPDIR', 'NODE_OPTIONS_SAFE']
  const env: Record<string, string> = {}
  for (const k of keep) if (process.env[k]) env[k] = process.env[k]!
  return { ...env, ...extra }
}

const MAX_STDERR = 16 * 1024
const MAX_LINE = 8 * 1024 * 1024

/**
 * A local process: started on the first request, stopped after `idleMs` without one, and started
 * again after a crash, waiting longer after each crash in a row (up to 30 s).
 */
export class StdioConnection extends Connection {
  private child: ChildProcess | null = null
  private pending = new Map<unknown, Pending>()
  private buffer = ''
  private idle: ReturnType<typeof setTimeout> | null = null
  private crashes = 0
  private notBefore = 0
  stderr = ''
  private readonly config: StdioConfig
  private readonly idleMs: number

  constructor(config: StdioConfig, idleMs = 10 * 60_000) {
    super()
    this.config = config
    this.idleMs = idleMs
  }

  get transport() {
    return 'stdio' as const
  }

  get running() {
    return !!this.child
  }

  protected override async open(signal: AbortSignal) {
    if (this.child) return
    const wait = this.notBefore - Date.now()
    if (wait > 0) {
      if (wait > 10_000) throw new McpHttpError(503, `The server crashed; it starts again in ${Math.ceil(wait / 1000)} s`)
      await sleep(wait, signal)
    }
    this.stderr = ''
    this.buffer = ''
    const child = spawn(this.config.command, this.config.args, { cwd: this.config.cwd || undefined, env: childEnv(this.config.env), stdio: ['pipe', 'pipe', 'pipe'], shell: false, windowsHide: true })
    this.child = child
    await new Promise<void>((resolve, reject) => {
      child.once('spawn', resolve)
      child.once('error', (e) => reject(new McpHttpError(502, `Could not start ${this.config.command}: ${e.message}`)))
    })
    child.stdout!.setEncoding('utf8')
    child.stdout!.on('data', (chunk: string) => {
      this.buffer += chunk
      if (this.buffer.length > MAX_LINE) {
        this.buffer = ''
        child.kill('SIGKILL')
        return
      }
      let nl
      while ((nl = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, nl).trim()
        this.buffer = this.buffer.slice(nl + 1)
        if (!line) continue
        let m: JsonRpc
        try {
          m = JSON.parse(line) as JsonRpc
        } catch {
          continue
        }
        for (const one of Array.isArray(m) ? (m as JsonRpc[]) : [m]) {
          const waiter = one && one.id !== undefined && one.id !== null && (one.result !== undefined || one.error !== undefined) ? this.pending.get(one.id) : undefined
          if (waiter) {
            this.pending.delete(one.id)
            waiter.resolve(one)
          } else this.incoming(one)
        }
      }
    })
    child.stderr!.setEncoding('utf8')
    child.stderr!.on('data', (chunk: string) => {
      this.stderr = (this.stderr + chunk).slice(-MAX_STDERR)
    })
    child.stdin!.on('error', () => {})
    child.once('exit', (code, sig) => {
      if (this.child !== child) return
      this.child = null
      this.initialized = null
      if (this.idle) clearTimeout(this.idle)
      const expected = this.closed || (child as ChildProcess & { stopping?: boolean }).stopping
      if (!expected) {
        this.crashes++
        this.notBefore = Date.now() + Math.min(30_000, 1000 * 2 ** (this.crashes - 1))
      }
      const why = new McpHttpError(502, `The server process ended (${sig ?? `exit ${code}`})${this.stderr ? `: ${this.stderr.trim().split('\n').slice(-3).join(' ').slice(0, 300)}` : ''}`)
      for (const p of this.pending.values()) p.reject(why)
      this.pending.clear()
    })
    this.touch()
  }

  protected override afterInit() {
    this.crashes = 0
  }

  private touch() {
    if (this.idle) clearTimeout(this.idle)
    this.idle = setTimeout(() => this.stop(), this.idleMs)
    this.idle.unref?.()
  }

  /** Ends the process (idle, disabled); the next request starts it again. */
  stop() {
    const child = this.child
    if (!child) return
    ;(child as ChildProcess & { stopping?: boolean }).stopping = true
    child.kill('SIGTERM')
    const t = setTimeout(() => child.kill('SIGKILL'), 2000)
    t.unref?.()
  }

  private write(message: JsonRpc) {
    const child = this.child
    if (!child?.stdin?.writable) throw new McpHttpError(502, 'The server process is not running')
    child.stdin.write(`${JSON.stringify(message)}\n`)
    this.touch()
  }

  protected async exchange(message: JsonRpc, signal: AbortSignal): Promise<JsonRpc> {
    if (!this.child) {
      this.initialized = null
      throw new SessionGone()
    }
    const answer = new Promise<JsonRpc>((resolve, reject) => {
      this.pending.set(message.id, { resolve, reject })
      signal.addEventListener('abort', () => {
        this.pending.delete(message.id)
        reject(signal.reason instanceof Error ? signal.reason : new McpHttpError(504, 'The server took too long'))
      }, { once: true })
    })
    this.write(message)
    return answer
  }

  protected async post(message: JsonRpc): Promise<void> {
    this.write(message)
  }

  override async close() {
    await super.close()
    this.stop()
    if (this.idle) clearTimeout(this.idle)
  }
}

export type McpConnection = HttpConnection | StdioConnection

// --- Tools ---------------------------------------------------------------------------------------

/** Every tool the server lists (following its cursor), with names and schemas checked. */
export async function listTools(conn: McpConnection, signal?: AbortSignal): Promise<McpTool[]> {
  const tools: McpTool[] = []
  let cursor: string | undefined
  for (let page = 0; page < MAX_PAGES; page++) {
    const result = (await conn.request('tools/list', cursor ? { cursor } : {}, signal)) as { tools?: unknown; nextCursor?: unknown }
    for (const t of Array.isArray(result?.tools) ? result.tools : []) {
      if (!t || typeof t !== 'object' || typeof (t as McpTool).name !== 'string' || !(t as McpTool).name || (t as McpTool).name.length > 200) continue
      const x = t as McpTool
      tools.push({
        name: x.name,
        ...(typeof x.title === 'string' ? { title: x.title.slice(0, 200) } : {}),
        ...(typeof x.description === 'string' ? { description: x.description.slice(0, 8000) } : {}),
        ...(x.inputSchema && typeof x.inputSchema === 'object' && !Array.isArray(x.inputSchema) ? { inputSchema: x.inputSchema } : {}),
        ...(x.annotations && typeof x.annotations === 'object' ? { annotations: { ...(x.annotations.readOnlyHint === true ? { readOnlyHint: true } : {}), ...(typeof x.annotations.destructiveHint === 'boolean' ? { destructiveHint: x.annotations.destructiveHint } : {}), ...(typeof x.annotations.title === 'string' ? { title: x.annotations.title.slice(0, 200) } : {}) } } : {}),
      })
      if (tools.length >= MAX_TOOLS) return tools
    }
    cursor = typeof result?.nextCursor === 'string' && result.nextCursor ? result.nextCursor : undefined
    if (!cursor) break
  }
  return tools
}

export type CallResult = { content?: unknown[]; structuredContent?: unknown; isError?: boolean }

export async function callTool(conn: McpConnection, name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<CallResult> {
  const result = (await conn.request('tools/call', { name, arguments: args }, signal, CALL_TIMEOUT)) as CallResult
  return result && typeof result === 'object' ? result : {}
}

/** A picture a tool answered with, checked: base64 bytes of a raster type the app can show. */
export type McpImage = { mime: string; data: string; size: number }
/** Pictures kept per result, per picture and per result in all (decoded bytes). */
export const MAX_RESULT_IMAGES = 4
export const MAX_IMAGE_BYTES = 4 * 1024 * 1024
export const MAX_RESULT_IMAGE_BYTES = 8 * 1024 * 1024

/**
 * The picture type from the first bytes (never from what the server said it was): only these
 * raster types are kept, and only with their real signature, so what is stored and later shown is
 * what it says it is. SVG and anything else is never kept (it could carry script).
 */
function pictureType(b: Buffer): string | null {
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (b.length >= 6 && (b.subarray(0, 6).toString('latin1') === 'GIF87a' || b.subarray(0, 6).toString('latin1') === 'GIF89a')) return 'image/gif'
  if (b.length >= 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp'
  return null
}

/**
 * A tool's result as the model reads it, and the pictures in it. The text: text parts, else
 * structured content, and placeholders for the rest (a kept picture is "[image 1: image/png, 12 KB]",
 * one left out says why); head and tail kept past `max`. The pictures: the image parts that are
 * a safe raster type and fit the limits, at most MAX_RESULT_IMAGES, in order. Audio stays a placeholder.
 */
export function resultParts(result: CallResult, max = 24_000): { text: string; images: McpImage[] } {
  const parts: string[] = []
  const images: McpImage[] = []
  let total = 0
  for (const c of Array.isArray(result.content) ? result.content : []) {
    if (!c || typeof c !== 'object') continue
    const x = c as { type?: unknown; text?: unknown; data?: unknown; mimeType?: unknown; uri?: unknown; name?: unknown; resource?: { uri?: unknown; mimeType?: unknown; text?: unknown } }
    const str = (v: unknown) => (typeof v === 'string' ? v.slice(0, 500) : '')
    if (x.type === 'text' && typeof x.text === 'string') parts.push(x.text)
    else if (x.type === 'image') {
      const declared = str(x.mimeType)
      const label = (why: string) => `[image${declared ? `: ${declared}` : ''}, not kept: ${why}]`
      const data = typeof x.data === 'string' ? x.data.replace(/\s+/g, '') : ''
      if (data.length > Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 8) parts.push(label('too big'))
      else if (!data || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) parts.push(label('not a picture'))
      else {
        const bytes = Buffer.from(data, 'base64')
        const mime = pictureType(bytes)
        if (!mime) parts.push(label('not a PNG, JPEG, WebP or GIF'))
        else if (bytes.length > MAX_IMAGE_BYTES || total + bytes.length > MAX_RESULT_IMAGE_BYTES) parts.push(label('too big'))
        else if (images.length >= MAX_RESULT_IMAGES) parts.push(label(`only the first ${MAX_RESULT_IMAGES} are kept`))
        else {
          images.push({ mime, data: bytes.toString('base64'), size: bytes.length })
          total += bytes.length
          parts.push(`[image ${images.length}: ${mime}, ${bytes.length < 1024 * 1024 ? `${Math.max(1, Math.round(bytes.length / 1024))} KB` : `${(bytes.length / 1024 / 1024).toFixed(1)} MB`}]`)
        }
      }
    } else if (x.type === 'audio') parts.push(`[audio${str(x.mimeType) ? `: ${str(x.mimeType)}` : ''}]`)
    else if (x.type === 'resource' && x.resource) parts.push(typeof x.resource.text === 'string' ? `[resource ${str(x.resource.uri)}]\n${x.resource.text}` : `[resource: ${str(x.resource.uri)}${str(x.resource.mimeType) ? ` (${str(x.resource.mimeType)})` : ''}]`)
    else if (x.type === 'resource_link') parts.push(`[resource link: ${str(x.uri)}${str(x.name) ? ` "${str(x.name)}"` : ''}${str(x.mimeType) ? ` (${str(x.mimeType)})` : ''}]`)
    else parts.push(`[${str(x.type) || 'content'}]`)
  }
  let text = parts.join('\n')
  if (!parts.some((p) => !p.startsWith('[')) && result.structuredContent !== undefined) text = [JSON.stringify(result.structuredContent), text].filter(Boolean).join('\n')
  if (!text) text = '(no content)'
  return { text: truncateMiddle(text, max), images }
}

/** A tool's result as text for the model (see resultParts). */
export const resultText = (result: CallResult, max = 24_000): string => resultParts(result, max).text

/** Text at most `max` characters: the head and the tail, with how much was cut between them. */
export function truncateMiddle(text: string, max: number): string {
  if (text.length <= max) return text
  const cut = text.length - max
  const head = Math.ceil(max * 0.6)
  return `${text.slice(0, head)}\n[… ${cut} characters truncated …]\n${text.slice(text.length - (max - head))}`
}
