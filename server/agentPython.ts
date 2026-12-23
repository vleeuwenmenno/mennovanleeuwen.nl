import type { User } from './auth.ts'
import { addVersion, createArtifact, getArtifact, listFiles, readFile } from './artifactStore.ts'
import { database } from './db.ts'
import { takeHourly } from './hourlyBudget.ts'
import { HttpError } from './http.ts'
import { limitFor } from './limits.ts'
import { checkRoom } from './quota.ts'
import { runnerRequest, type RunnerFile, type RunnerResult } from './pythonRunner.ts'
import { checkArtifactPath } from '../src/data/artifactPaths.ts'
import { ARTIFACT_LIMITS, type ArtifactFileInput } from '../src/data/artifacts.ts'

// The Python runner (README "Python runner"): the "python" tool group's one tool, python_run. The
// agent writes a script; the runner sidecar (runner/, a separate container with no network) runs
// it in nsjail and hands back its output and the files it left in ./out/, which are kept as an
// artifact (server/artifactStore.ts) the user opens and downloads in the Artifacts app.
//
// Who may: nobody by default. An admin switches it on per account in Settings → Users
// (users.python_runner); the server checks it, with RUNNER_SOCKET being set, when listing the tool
// (server/agents.ts toolsFor) and again on every call here. Plan mode refuses it (server/agents.ts).

type ToolDef = { type: 'function'; function: { name: string; description: string; parameters: { type: 'object'; properties: Record<string, unknown>; required?: string[] } } }

export const PYTHON_TOOLS = new Set(['python_run'])

const envInt = (name: string, fallback: number) => {
  const n = Number(process.env[name])
  return Number.isInteger(n) && n > 0 ? n : fallback
}
/** Limits on the site's side. The runner has its own (runner/server.py) and caps timeout_s again. */
export const PYTHON_LIMITS = {
  /** Default and most a run may take, in seconds */
  timeoutS: 60,
  maxTimeoutS: envInt('RUNNER_MAX_TIMEOUT_S', 120),
  /** Runs waiting for the runner, over every account */
  queue: 8,
  /** Bytes of input files per run */
  inputBytes: 20 * 1024 * 1024,
  /** Characters of the script */
  codeChars: 200_000,
  /** Characters of stdout and of stderr the model is shown */
  stdioChars: 12_000,
} as const

/** RUNNER_SOCKET: the runner's Unix socket. Unset, the tool doesn't exist anywhere. */
export const runnerSocket = () => (process.env.RUNNER_SOCKET ?? '').trim()

/** Whether an admin switched the runner on for this account (users.python_runner, default off). */
export function pythonEnabled(userId: number): boolean {
  const row = database().prepare('SELECT python_runner FROM users WHERE id = ?').get(userId) as { python_runner: number | null } | undefined
  return !!row?.python_runner
}

export function setPythonEnabled(userId: number, on: boolean): void {
  database().prepare('UPDATE users SET python_runner = ? WHERE id = ?').run(on ? 1 : 0, userId)
}

/** The one check for the tool: the runner is configured and this account may use it. */
export const pythonAllowed = (user: User) => !!runnerSocket() && pythonEnabled(user.id)

const str = (description: string) => ({ type: 'string', description })

/** python_run's definition. The libraries listed are the runner image's (runner/Dockerfile). */
export function pythonTools(): ToolDef[] {
  return [
    {
      type: 'function',
      function: {
        name: 'python_run',
        description:
          `Run a Python 3.12 script in a locked-down sandbox to make files or crunch data: PDFs (reportlab, fpdf2, pypdf), Word (python-docx), PowerPoint (python-pptx), Excel (openpyxl, pandas), charts (matplotlib, Agg backend), data work (pandas, numpy) and pictures (pillow). There is no network (no pip install, no downloads, no API calls), nothing from an earlier run is kept, and each run starts in an empty folder. Always say what the run does in \`description\`: the user sees it as this step's name while they wait. Write every file the user should get into ./out/ (for example out/report.pdf): those are saved as an artifact the user can open and download; anything else is thrown away. Input files from \`files\` appear in the working folder under their path. Limits: ${PYTHON_LIMITS.timeoutS} s by default (timeout_s up to ${PYTHON_LIMITS.maxTimeoutS}), about 512 MB of memory, 32 processes, 50 MB per file, 25 MB and 50 files of output; stdout and stderr are cut to ${PYTHON_LIMITS.stdioChars} characters. Fonts: DejaVu Sans, Serif and Mono. Print a short summary rather than whole files.`,
        parameters: {
          type: 'object',
          properties: {
            // First, so it is written before the script and the user can read it meanwhile.
            description: str('What this run does, for the user: a few plain words in their language, starting with a verb, like "Find where belts are placed". Not how, and no code; when you run it again, say what is different this time'),
            code: str('The whole Python script'),
            files: {
              type: 'array',
              description: "Optional input files, put in the working folder: inline content, a file of one of the user's artifacts, or a file the user attached in this thread (by its name)",
              items: {
                type: 'object',
                properties: {
                  path: str('Where it goes in the working folder, relative (like data/sales.csv); defaults to the source file name'),
                  content: str('Inline content: UTF-8 text, or base64 when encoding is base64'),
                  encoding: { type: 'string', enum: ['text', 'base64'], description: "How content is encoded (default 'text')" },
                  artifact_id: str("An artifact's id (from artifact_list or an earlier python_run) to copy a file from"),
                  artifact_path: str('The file in that artifact'),
                  version: { type: 'integer', description: "The artifact's version (default: its current one)" },
                  attachment: str('The name of a file the user attached in this thread'),
                },
              },
            },
            timeout_s: { type: 'integer', minimum: 1, maximum: PYTHON_LIMITS.maxTimeoutS, description: `Seconds before the run is killed (default ${PYTHON_LIMITS.timeoutS})` },
            title: str("The output artifact's title (default: Python output); make it say what the files are"),
            artifact_id: str('Optional: an artifact to save this run\'s files to as its new version, instead of making a new artifact. Files not written to ./out/ are not in that version'),
          },
          required: ['code'],
        },
      },
    },
  ]
}

/** A paragraph for the system prompt while python_run is offered. */
export function pythonPrompt(): string {
  return 'When the user asks for a file (a PDF, Word or Excel document, a slide deck, a chart picture, a converted or cleaned-up data file), write a Python script and run it with python_run, saving the result into ./out/. The sandbox has no network, so put every bit of data the script needs into the script or its input files. Check stdout and stderr: fix the script and run it again when it fails. Then tell the user what you made; the files are shown under the step, ready to open and download. To split or change a large artifact file without resending it, pass its files as `files`, set `artifact_id` and write every file the artifact needs into ./out/ (copy unchanged ones).'
}

// --- limits on the site's side -------------------------------------------------------------------

/** Accounts with a run under way: one at a time each. */
const busy = new Set<number>()
/** The runs waiting for the runner, in order: the runner takes one at a time, and so does this. */
let chain: Promise<unknown> = Promise.resolve()
let queued = 0

// --- inputs ------------------------------------------------------------------------------------

/** A relative path in the working folder, outside out/; what the runner accepts too. */
function inputPath(raw: string, at: string): string {
  const path = raw.trim()
  const parts = path.split('/')
  if (!path || path.length > 200 || path.startsWith('/') || path.includes('\\') || path.includes('\0') || parts.some((p) => p === '' || p === '.' || p === '..')) throw new HttpError(400, `${at}.path must be a relative path like data/input.csv`)
  if (parts[0] === 'out') throw new HttpError(400, `${at}.path: out/ is for the run's own output`)
  return path
}

type Attachment = { name: string; kind: 'text' | 'image'; text?: string; data?: string }

/** The newest file of that name the user attached in this thread. */
function attachmentBytes(thread: string, name: string): Buffer | null {
  const rows = database().prepare("SELECT attachments FROM agent_messages WHERE thread_id = ? AND role = 'user' AND attachments IS NOT NULL ORDER BY id DESC").all(thread) as { attachments: string }[]
  for (const r of rows) {
    const file = (JSON.parse(r.attachments) as Attachment[]).find((a) => a.name === name)
    if (!file) continue
    if (file.kind === 'text' && typeof file.text === 'string') return Buffer.from(file.text, 'utf8')
    if (file.kind === 'image' && typeof file.data === 'string') return Buffer.from(file.data, 'base64')
  }
  return null
}

async function inputFiles(user: User, thread: string, raw: unknown): Promise<{ path: string; data: string }[]> {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw) || raw.length > 50) throw new HttpError(400, 'files must be a list of at most 50 files')
  let total = 0
  const out: { path: string; data: string }[] = []
  const seen = new Set<string>()
  for (const [i, item] of raw.entries()) {
    const at = `files[${i}]`
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new HttpError(400, `${at} must be an object`)
    const f = item as Record<string, unknown>
    let bytes: Buffer
    let name: string
    if (typeof f.artifact_id === 'string') {
      if (typeof f.artifact_path !== 'string') throw new HttpError(400, `${at}.artifact_path is needed with artifact_id`)
      const art = getArtifact(user.id, f.artifact_id)
      if (!art) throw new HttpError(404, `${at}: no artifact ${f.artifact_id}`)
      const version = f.version === undefined ? art.currentVersion : Number(f.version)
      const checked = checkArtifactPath(f.artifact_path)
      if (!checked.ok) throw new HttpError(400, `${at}.artifact_path: ${checked.reason}`)
      const read = await readFile(user.id, art.id, version, checked.path)
      if (!read) throw new HttpError(404, `${at}: no file ${checked.path} in version ${version} of that artifact`)
      bytes = read
      name = checked.path
    } else if (typeof f.attachment === 'string') {
      const read = attachmentBytes(thread, f.attachment)
      if (!read) throw new HttpError(404, `${at}: no attachment called ${f.attachment} in this thread`)
      bytes = read
      name = f.attachment.replace(/[\\/]/g, '_')
    } else if (typeof f.content === 'string') {
      const encoding = f.encoding ?? 'text'
      if (encoding === 'base64') {
        if (!/^[A-Za-z0-9+/=\s]*$/.test(f.content)) throw new HttpError(400, `${at}.content is not base64`)
        bytes = Buffer.from(f.content, 'base64')
      } else if (encoding === 'text') bytes = Buffer.from(f.content, 'utf8')
      else throw new HttpError(400, `${at}.encoding must be 'text' or 'base64'`)
      name = ''
    } else throw new HttpError(400, `${at} needs content, artifact_id with artifact_path, or attachment`)
    const path = inputPath(typeof f.path === 'string' && f.path.trim() ? f.path : name, at)
    if (seen.has(path)) throw new HttpError(400, `${at}: two input files at ${path}`)
    seen.add(path)
    if ((total += bytes.length) > PYTHON_LIMITS.inputBytes) throw new HttpError(413, `The input files are over ${PYTHON_LIMITS.inputBytes / 1024 / 1024} MB together`)
    out.push({ path, data: bytes.toString('base64') })
  }
  return out
}

// --- outputs -----------------------------------------------------------------------------------

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
const IMAGE = /\.(png|jpe?g|gif|webp|svg)$/i
const TEXT = /\.(txt|csv|tsv|md|json|log|xml|html?|py)$/i

/**
 * The artifact's page when the script didn't write its own out/index.html: every file with its
 * size and a link, pictures shown, short text files inline. System colours only, so it follows
 * the viewer's light or dark theme.
 */
export function outputIndex(title: string, files: { path: string; bytes: Buffer }[]): string {
  const size = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`)
  const items = files
    .map((f) => {
      const href = f.path.split('/').map(encodeURIComponent).join('/')
      const preview = IMAGE.test(f.path)
        ? `<img src="${esc(href)}" alt="${esc(f.path)}">`
        : TEXT.test(f.path) && f.bytes.length <= 20_000
          ? `<pre>${esc(f.bytes.toString('utf8'))}</pre>`
          : ''
      return `<li><a href="${esc(href)}" download>${esc(f.path)}</a> <span>${size(f.bytes.length)}</span>${preview}</li>`
    })
    .join('\n')
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>
:root{color-scheme:light dark;font:15px/1.5 system-ui,sans-serif}body{margin:0 auto;padding:16px;max-width:900px;background:Canvas;color:CanvasText}
ul{list-style:none;padding:0}li{margin:0 0 20px}span{color:GrayText;font-size:13px;margin-left:6px}
img{display:block;max-width:100%;margin-top:8px;border:1px solid GrayText}pre{overflow:auto;max-height:320px;padding:8px;border:1px solid GrayText;font-size:12px}
</style></head><body><h1>${esc(title)}</h1><p><span>Made by a Python script in Agents. Each file can be downloaded from the Artifacts app.</span></p><ul>
${items}
</ul></body></html>`
}

/**
 * Whether an index.html is a page outputIndex made, also one from an earlier release: its whole
 * structure must match, so a page someone built on it counts as their own. Everything a script or
 * the model named is escaped in it, so no text there holds a `<`. When outputIndex changes, this
 * must still know the pages made before.
 */
export function isOutputIndex(page: string): boolean {
  return /^<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>([^<]*)<\/title><style>[^<]*<\/style><\/head><body><h1>\1<\/h1><p><span>Made by a Python script in Agents\. Each file can be downloaded from the Artifacts app\.<\/span><\/p><ul>\n(?:<li><a href="[^"<]*" download>[^<]*<\/a> <span>[^<]*<\/span>(?:<img src="[^"<]*" alt="[^"<]*">|<pre>[^<]*<\/pre>)?<\/li>\n)+<\/ul><\/body><\/html>$/.test(page)
}

/** Why a run's files must not become the new version of an existing artifact, which would put a
 * broken one in place of what works; '' when they may. `paths`: the files that would be kept. */
async function unsafeVersion(user: User, id: string, version: number, result: RunnerResult, skipped: string[], paths: string[]): Promise<string> {
  if (result.timed_out) return 'the run was out of time before the script was done. Make the script faster or raise timeout_s, and run it again.'
  if (result.sandbox_error) return 'the sandbox failed. Run it again, or tell the user.'
  if (result.signal || result.exit_code !== 0) return 'the script failed. Fix it and run it again.'
  if (skipped.length) return `the version would miss files that could not be kept (${skipped.length}, see skipped). Write fewer or smaller files, with ordinary relative paths, and run it again.`
  if (paths.length && !paths.includes('index.html')) {
    const page = await readFile(user.id, id, version, 'index.html')
    if (page && !isOutputIndex(page.toString('utf8'))) return "the script wrote no ./out/index.html, and a list of files would replace the artifact's own page. Write every file the artifact needs into ./out/ (copy unchanged ones), and run it again."
  }
  return ''
}

type Saved = { artifact?: { id: string; version: number; title: string }; saved: { path: string; size: number }[]; skipped: string[]; error?: string }

/** Keeps the run's out/ files as an artifact: a new one, or a new version of `artifactId` when the
 * run went well and its files are complete. */
async function saveOutputs(user: User, result: RunnerResult, title: string, artifactId: string | undefined): Promise<Saved> {
  const files: RunnerFile[] = result.files ?? []
  const skipped = [...(result.skipped ?? [])]
  const kept: { path: string; bytes: Buffer }[] = []
  for (const f of files) {
    const checked = checkArtifactPath(f.path)
    if (!checked.ok) {
      skipped.push(`${f.path}: ${checked.reason}`)
      continue
    }
    const bytes = Buffer.from(f.data, 'base64')
    if (bytes.length > ARTIFACT_LIMITS.fileBytes) {
      skipped.push(`${f.path}: over ${ARTIFACT_LIMITS.fileBytes / 1024 / 1024} MB, the most one artifact file may be`)
      continue
    }
    kept.push({ path: checked.path, bytes })
  }
  if (artifactId) {
    const version = getArtifact(user.id, artifactId)?.currentVersion
    const why = version === undefined ? '' : await unsafeVersion(user, artifactId, version, result, skipped, kept.map((f) => f.path))
    if (why) return { saved: [], skipped, error: `No new version was saved, the artifact is still at version ${version}: ${why}` }
  }
  if (!kept.length) return { saved: [], skipped }
  const page = kept.some((f) => f.path === 'index.html') ? [] : [{ path: 'index.html', bytes: Buffer.from(outputIndex(title, kept)) }]
  const all = [...page, ...kept]
  const inputs: ArtifactFileInput[] = all.map((f) => ({ path: f.path, base64: f.bytes.toString('base64') }))
  const bytes = all.reduce((n, f) => n + f.bytes.length, 0)
  try {
    // The account's room (server/quota.ts) first, then the artifact store's own limits.
    checkRoom(user, bytes)
    const note = 'Files from a Python run'
    let id: string
    let version: number
    if (artifactId) {
      const art = getArtifact(user.id, artifactId)
      if (!art) throw new HttpError(404, `No artifact ${artifactId}`)
      const keep = new Set(all.map((f) => f.path))
      const remove = listFiles(user.id, art.id, art.currentVersion).map((f) => f.path).filter((p) => !keep.has(p))
      const detail = await addVersion(user.id, art.id, { files: inputs, remove, note, author: 'agent' })
      id = detail.id
      version = detail.currentVersion
    } else {
      const detail = await createArtifact(user.id, { title, files: inputs, note, author: 'agent' })
      id = detail.id
      version = detail.currentVersion
    }
    return { artifact: { id, version, title }, saved: kept.map((f) => ({ path: f.path, size: f.bytes.length })), skipped }
  } catch (e) {
    if (!(e instanceof HttpError)) throw e
    return { saved: [], skipped, error: `The files could not be saved: ${e.message}` }
  }
}

// --- the tool ----------------------------------------------------------------------------------

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}\n… (${s.length - n} more characters cut)` : s)

/**
 * Runs python_run for the user in `thread`, returning the result as JSON for the model. Errors
 * the user or model can act on come back as { error }.
 */
export async function runPythonTool(user: User, thread: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<string> {
  try {
    // Checked again here, not only when the tool was listed: the admin may have switched it off since.
    if (!pythonAllowed(user)) throw new HttpError(403, 'The Python runner is not available for this account')
    const code = args.code
    if (typeof code !== 'string' || !code.trim()) throw new HttpError(400, 'code must be the Python script')
    if (code.length > PYTHON_LIMITS.codeChars) throw new HttpError(413, `The script is over ${PYTHON_LIMITS.codeChars} characters`)
    const timeout = args.timeout_s === undefined ? PYTHON_LIMITS.timeoutS : Number(args.timeout_s)
    if (!Number.isInteger(timeout) || timeout < 1) throw new HttpError(400, 'timeout_s must be a whole number of seconds')
    const timeoutS = Math.min(timeout, PYTHON_LIMITS.maxTimeoutS)
    const title = typeof args.title === 'string' && args.title.trim() ? args.title.trim().slice(0, ARTIFACT_LIMITS.titleChars) : 'Python output'
    const artifactId = typeof args.artifact_id === 'string' && args.artifact_id ? args.artifact_id : undefined
    if (artifactId && !getArtifact(user.id, artifactId)) throw new HttpError(404, `No artifact ${artifactId}`)
    const files = await inputFiles(user, thread, args.files)
    if (busy.has(user.id)) throw new HttpError(429, 'A Python run of yours is already under way: wait for it to finish')
    if (queued >= PYTHON_LIMITS.queue) throw new HttpError(503, 'The Python runner is busy: try again in a minute')
    takeHourly('pythonRuns', user, limitFor(user, 'pythonRuns'), 1, 'do more in each script, or tell the user')
    busy.add(user.id)
    queued++
    let result: RunnerResult
    try {
      const mine = chain.then(() => {
        if (signal?.aborted) throw new Error('Stopped')
        return runnerRequest<RunnerResult>(runnerSocket(), 'POST', '/run', { code, files, timeout_s: timeoutS }, (timeoutS + 30) * 1000, signal)
      })
      chain = mine.catch(() => {})
      result = await mine
    } finally {
      busy.delete(user.id)
      queued--
    }
    const saved = await saveOutputs(user, result, title, artifactId)
    const skipped = saved.skipped
    return JSON.stringify({
      exit_code: result.exit_code,
      ...(result.signal !== null && result.signal !== undefined ? { signal: result.signal } : {}),
      timed_out: !!result.timed_out,
      ...(result.sandbox_error ? { sandbox_error: true } : {}),
      duration_ms: result.duration_ms,
      stdout: clip(result.stdout ?? '', PYTHON_LIMITS.stdioChars),
      stderr: clip(result.stderr ?? '', PYTHON_LIMITS.stdioChars),
      ...(result.stdout_truncated || result.stderr_truncated ? { output_cut: true } : {}),
      files: saved.saved,
      ...(saved.artifact ? { artifact: saved.artifact } : {}),
      ...(skipped.length ? { skipped } : {}),
      ...(saved.error ? { error: saved.error } : {}),
      ...(result.timed_out ? { note: `Killed after ${timeoutS} s. Make the script faster, or raise timeout_s (at most ${PYTHON_LIMITS.maxTimeoutS}).` } : result.signal === 9 ? { note: 'Killed, most likely for using too much memory.' } : !saved.saved.length && !saved.error && result.exit_code === 0 ? { note: 'No files were written to ./out/.' } : {}),
    })
  } catch (err) {
    if (err instanceof HttpError) return JSON.stringify({ error: err.message })
    if (err instanceof Error && err.message === 'Stopped') return JSON.stringify({ error: 'Stopped' })
    throw err
  }
}

/** For Settings → Users: whether the runner answers, and its limits. */
export async function runnerHealth(): Promise<{ configured: boolean; ok: boolean; message: string }> {
  const socket = runnerSocket()
  if (!socket) return { configured: false, ok: false, message: 'RUNNER_SOCKET is not set on the server' }
  try {
    const h = await runnerRequest<{ ok: boolean; python: string }>(socket, 'GET', '/health', undefined, 5000)
    return { configured: true, ok: !!h.ok, message: `Python ${h.python} is ready` }
  } catch (e) {
    return { configured: true, ok: false, message: (e as Error).message }
  }
}
