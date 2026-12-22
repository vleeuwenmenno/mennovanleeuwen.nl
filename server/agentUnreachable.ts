import { HttpError } from './http.ts'

// "The model can't be reached", told apart from every other way a call to a model fails, so that a
// backup model (server/agentBackup.ts) only ever takes over for this. What counts: the connection
// is refused, the name does not resolve, nothing streams in time, the server answers 5xx or says it
// is overloaded, or the model is not on the endpoint. Not: a refusal, a bad request, a prompt that
// is too long, a wrong key, or a user pressing Stop: those stay what they were. A usage limit
// ('rate') counts for work nobody is watching only.

export type UnreachableKind = 'refused' | 'dns' | 'timeout' | 'network' | 'server' | 'overloaded' | 'missing' | 'broke' | 'rate'

export class UnreachableError extends HttpError {
  kind: UnreachableKind
  /** A usage limit: how long the provider asked to wait, when it said */
  retryAfterMs?: number
  constructor(status: number, message: string, kind: UnreachableKind, retryAfterMs?: number) {
    super(status, message)
    this.kind = kind
    if (retryAfterMs !== undefined) this.retryAfterMs = retryAfterMs
  }
}

/** Whether another model may stand in for this failure. `unattended`: nobody is at the screen. */
export const isUnreachable = (e: unknown, unattended = false): e is UnreachableError => e instanceof UnreachableError && (unattended || e.kind !== 'rate')

const WHY: Record<UnreachableKind, string> = {
  refused: 'the connection was refused',
  dns: 'its address could not be found',
  timeout: 'it did not answer in time',
  network: 'the connection failed',
  server: 'the server had an error',
  overloaded: 'it is overloaded',
  missing: 'the model is not there',
  broke: 'the reply broke off',
  rate: 'its usage limit is reached',
}
export const whyUnreachable = (kind: UnreachableKind) => WHY[kind]

// A certificate that does not check out is not "unreachable": the user has to look at it.
const CERT = /^(CERT_|ERR_TLS_|UNABLE_TO_|SELF_SIGNED|DEPTH_ZERO|HOSTNAME_MISMATCH)|certificate/i

/** What kind of network failure an error from fetch or node:http is, or null for one that is not. */
export function networkKind(e: unknown): UnreachableKind | null {
  const err = e as { code?: string; name?: string; message?: string; cause?: { code?: string; message?: string; errors?: { code?: string }[] } } | null
  const code = err?.cause?.code ?? err?.cause?.errors?.[0]?.code ?? err?.code ?? ''
  if (CERT.test(code) || CERT.test(err?.cause?.message ?? '')) return null
  if (code === 'ECONNREFUSED') return 'refused'
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'dns'
  if (code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT' || code === 'UND_ERR_HEADERS_TIMEOUT' || err?.name === 'TimeoutError') return 'timeout'
  return 'network'
}

/** A fetch that failed before an answer came: `message` as the app words it, the reason added. */
export function networkError(message: string, e: unknown): HttpError {
  const kind = networkKind(e)
  return kind ? new UnreachableError(502, `${message} (${WHY[kind]})`, kind) : new HttpError(502, `${message}: its certificate could not be checked`)
}

/** Retry-After in milliseconds: seconds or a date. */
export function retryAfterMs(headers: { get(name: string): string | null }): number | undefined {
  const raw = headers.get('retry-after')?.trim()
  if (!raw) return undefined
  const s = Number(raw)
  const ms = Number.isFinite(s) ? s * 1000 : Date.parse(raw) - Date.now()
  return Number.isFinite(ms) && ms >= 0 ? Math.round(ms) : undefined
}

const MISSING = /model_not_found|no models? (are )?loaded|\bmodel\b[^.]{0,120}\b(not found|does not exist|not exist|not loaded|is not available|unknown|not supported by this server)/i
const OVERLOADED = /overloaded|server is busy|too busy|at capacity|temporarily unavailable|service unavailable|server_error|internal server error/i

/**
 * An error answer of a provider as "unreachable", or null when it is something else. `message` is
 * the sentence the app shows. Call it after ruling out a too-long prompt and a refused key.
 */
export function unreachableStatus(status: number, detail: string, message: string, retryAfter?: number): UnreachableError | null {
  if (status === 429) return new UnreachableError(429, message, 'rate', retryAfter)
  if ((status === 404 || status === 400) && MISSING.test(detail)) return new UnreachableError(502, message, 'missing')
  if (status === 529 || status === 503) return new UnreachableError(503, message, 'overloaded')
  if (status === 408 || status === 504) return new UnreachableError(502, message, 'timeout')
  if (status >= 500) return new UnreachableError(502, message, 'server')
  return null
}

/** An error inside an answer that was 200 (a streamed error object). */
export function unreachableText(detail: string, message: string): UnreachableError | null {
  if (MISSING.test(detail)) return new UnreachableError(502, message, 'missing')
  if (OVERLOADED.test(detail)) return new UnreachableError(503, message, 'overloaded')
  return null
}

/** A stream that stopped with an error of its own (not the app's, not Stop): the connection broke. */
export function brokeOff(who: string, e: unknown, signal: AbortSignal): unknown {
  if (e instanceof HttpError || signal.aborted) return e
  return new UnreachableError(502, `${who}'s reply broke off: try again`, 'broke')
}
