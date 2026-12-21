import { request } from 'node:http'
import { HttpError } from './http.ts'

// Talking to the Python runner (runner/server.py; README "Python runner"): HTTP over its Unix
// socket, JSON both ways. No database here, so scripts/python-runner-check.ts can use it alone.

// --- the runner --------------------------------------------------------------------------------

export type RunnerFile = { path: string; size: number; data: string }
export type RunnerResult = {
  exit_code: number | null
  signal: number | null
  timed_out: boolean
  sandbox_error?: boolean
  duration_ms: number
  stdout: string
  stderr: string
  stdout_truncated?: boolean
  stderr_truncated?: boolean
  files: RunnerFile[]
  skipped: string[]
}

/** The most the runner's answer may be: 25 MB of output as base64, plus stdout and stderr. */
const MAX_RESPONSE = 48 * 1024 * 1024

/** One HTTP request to the runner over its Unix socket; JSON both ways. */
export function runnerRequest<T>(socketPath: string, method: 'GET' | 'POST', path: string, body: unknown, timeoutMs: number, signal?: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body))
    const req = request({ socketPath, path, method, headers: { 'Content-Type': 'application/json', ...(payload ? { 'Content-Length': String(payload.length) } : {}) }, timeout: timeoutMs, signal }, (res) => {
      const chunks: Buffer[] = []
      let size = 0
      res.on('data', (c: Buffer) => {
        size += c.length
        if (size > MAX_RESPONSE) {
          req.destroy(new Error('The runner sent back too much'))
          return
        }
        chunks.push(c)
      })
      res.on('end', () => {
        let data: unknown
        try {
          data = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        } catch {
          return reject(new Error('The runner sent back something unreadable'))
        }
        if ((res.statusCode ?? 500) >= 400) return reject(new HttpError(res.statusCode === 413 || res.statusCode === 400 ? res.statusCode : 502, `Python runner: ${(data as { error?: string })?.error ?? `error ${res.statusCode}`}`))
        resolve(data as T)
      })
      res.on('error', reject)
    })
    req.on('timeout', () => req.destroy(new Error('The Python runner did not answer in time')))
    req.on('error', (e: NodeJS.ErrnoException) => {
      if (e.name === 'AbortError') return reject(new Error('Stopped'))
      if (e.code === 'ENOENT' || e.code === 'ECONNREFUSED') return reject(new HttpError(503, 'The Python runner is not running (its socket is missing). Ask the admin to start it.'))
      reject(e)
    })
    req.end(payload)
  })
}
