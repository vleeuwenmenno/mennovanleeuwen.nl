import type { User } from './auth.ts'
import { HttpError } from './http.ts'
import { addVersion, createArtifact, getArtifact, listArtifacts, listFiles, readFile, updateArtifact, usage } from './artifactStore.ts'
import { checkArtifactPath } from '../src/data/artifactPaths.ts'
import type { ArtifactFileInput, ArtifactKind } from '../src/data/artifacts.ts'

// The agent's artifact tools (the "artifacts" tool group in server/agents.ts): list, read,
// create and change the user's artifacts through server/artifactStore.ts. Writes make a new
// version (author 'agent'), so nothing an agent does overwrites what was there. Plan mode refuses
// the writes (server/agents.ts decides that, not this module).

type ToolDef = { type: 'function'; function: { name: string; description: string; parameters: { type: 'object'; properties: Record<string, unknown>; required?: string[] } } }
const tool = (name: string, description: string, properties: Record<string, unknown>, required: string[] = []): ToolDef => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } })
const str = (description: string) => ({ type: 'string', description })
const int = (description: string) => ({ type: 'integer', description })

const FILES = {
  type: 'array',
  description: 'Files to write: each path is relative and /-separated. content is UTF-8 text unless encoding is base64. A root index.html is required in every version.',
  items: {
    type: 'object',
    properties: {
      path: str('File path, like index.html or js/app.js'),
      content: str('The file content: text, or base64 bytes when encoding is base64'),
      encoding: { type: 'string', enum: ['text', 'base64'], description: "How content is encoded (default 'text')" },
    },
    required: ['path', 'content'],
  },
}

const kind = { type: 'string', enum: ['normal', 'game'], description: "'game' when it is something the user plays: installed as an app it is listed with the games. Give a game a short title and a fitting icon." }
const icon = str("The icon: an emoji, icon:<slug> from the icon library (list_icons), or the path of a picture file in the artifact that you wrote, like icon.svg or icon.png (square, at most 512 KB). null or '' for the default.")

/** Tools that change something: refused in Plan mode. */
export const ARTIFACT_WRITES = new Set(['artifact_create', 'artifact_update'])
export const ARTIFACT_TOOLS = new Set(['artifact_list', 'artifact_read', ...ARTIFACT_WRITES])

/** The tool definitions, in the same shape as server/agentCalendar.ts calendarTools(). */
export function artifactTools(): ToolDef[] {
  const id = str('The artifact id, the 16-hex id from artifact_list or artifact_create')
  const note = str('A short note about this version (optional)')
  return [
    tool(
      'artifact_list',
      "The user's artifacts (small self-contained web projects shown in the Artifacts app): each one's id, title, current version, number of versions, bytes and when it last changed, plus what artifacts store (bytes), the account's whole storage used and its limit (accountBytes, accountLimit; null is unlimited), and how many artifacts it may have (maxArtifacts).",
      {},
    ),
    tool(
      'artifact_read',
      "Read one of the user's artifacts by id (default: the current version). Without `path`: its title, version and file list. With `path`: the file's text, or binary: true when it is not UTF-8 text. A file over 200,000 bytes comes in parts of up to 50,000 bytes, as does a read with `offset` or `limit`: firstLine to lastLine of totalLines, the exact text, and `next`, the arguments for the following part (absent at the end). Read before artifact_update and send only the files that change. Artifacts run in a sandboxed frame with no access to the user's account, cookies or this site's API; they may load libraries only from cdn.jsdelivr.net, cdnjs.cloudflare.com, unpkg.com or esm.sh (for example three.js through an import map) and Google Fonts, other network access is off unless the user turns it on, and alert/confirm/prompt do not work there.",
      { id, version: int('Version number (default: the current version)'), path: str('One file path to read (omit to list the files)'), offset: int('First line to read, from 1'), limit: int('How many lines (default: what fits in one part)'), skip: int('Characters of the first line to skip: only from `next`, inside a very long line') },
      ['id'],
    ),
    tool(
      'artifact_create',
      "Create a new artifact: a self-contained web page with a root index.html plus any CSS, JS and asset files, shown in a sandboxed frame in the Artifacts app. The frame has no access to the user's account, cookies or this site's API. It may load libraries from cdn.jsdelivr.net, cdnjs.cloudflare.com, unpkg.com or esm.sh (for example three.js through an import map) and Google Fonts; any other network access is off unless the user turns it on for that artifact. alert/confirm/prompt do not work in the sandbox, so put messages in the page. " + STRUCTURE_NOTE + " Returns the id and version. " + SAVES_NOTE,
      { title: str('A short title'), files: FILES, note, kind, icon },
      ['title', 'files'],
    ),
    tool(
      'artifact_update',
      "Change an artifact by id. Only its title, kind or icon (no files): changes those, with no new version. Otherwise: makes a new version with `files` written over `base` (default: the current version) and `remove` taken out; earlier versions stay. Use artifact_read first and send only the files that changed. Every version needs a root index.html; the frame is sandboxed with no access to the user's account, cookies or this site's API, libraries may load only from cdn.jsdelivr.net, cdnjs.cloudflare.com, unpkg.com or esm.sh and Google Fonts (other network access is off unless the user turns it on), and alert/confirm/prompt do not work there. localStorage does not work there either: keep data with the storage messages artifact_create describes. " + RESTRUCTURE_NOTE,
      {
        id,
        title: str('A new title (optional)'),
        kind,
        icon,
        files: FILES,
        remove: { type: 'array', items: { type: 'string' }, description: 'Paths to remove from the base version' },
        note,
        base: int('The version to start from (default: the current version)'),
      },
      ['id'],
    ),
  ]
}

/** How to lay out a new artifact's files, by default: said once, in artifact_create. */
const STRUCTURE_NOTE = "Files, unless the user wants it otherwise: something small is one index.html with inline CSS and JS. Anything bigger or likely to grow (a game, an app with several screens) starts as a small index.html with styles in css/ and code in js/, split by responsibility (for a game: loop, input, rendering, entities, levels, audio, saves), so later changes only read and send the files concerned. There is no build step: use plain browser ES modules, <script type=\"module\" src=\"js/main.js\"> and relative imports with the .js extension."

/** What to do with an artifact that grew into one large file: said once, in artifact_update. */
const RESTRUCTURE_NOTE = "Keep to the artifact's file layout. When it is one large file and the change is substantial, do not split it unasked: make the change and offer to split it into files as artifact_create describes. When the user wants the split, do only that, in small steps that are each a version that works: same behaviour, same keys for saved data, and no inline handlers like onclick=\"start()\" that call functions now inside a module. When the file is too large to send again in every step, add the new files first, a few per version, and replace index.html last. Check that it still runs if you have a tool for it."

/** How a page keeps data (src/data/artifactSaves.ts): localStorage is not there in the sandbox. */
const SAVES_NOTE = "To keep progress, settings or scores: localStorage, sessionStorage, IndexedDB and cookies do not work in the sandbox. Use parent.postMessage({mvl:'storage',op:'set',key,value},'*') (value is a string; no reply) and parent.postMessage({mvl:'storage',op:'get',key},'*'), answered with a message event {mvl:'storage',key,value}, value null when nothing is stored (accept it only from event.source === parent, with data.mvl === 'storage', the same key and a `value` field). On a public share page or in its own tab nothing answers: give up after about 600 ms and carry on with defaults, and do not overwrite a save before the get has answered. It is kept per user and artifact across versions: keys up to 128 characters, 256 KB per value, 100 keys, 2 MB per artifact; a save that does not fit is answered with {mvl:'storage-error',key,error}."

/** One paragraph for the system prompt while the group is on: when and how to make artifacts.
 * `viewer`: artifact_view is offered; `canSetUp`: it isn't, and the user is an admin who could set it up. */
export function artifactPrompt(viewer = false, canSetUp = false): string {
  const look = viewer ? ' After making or changing something visual, look at it once with artifact_view (errors first, then the screenshots; with a layout or a canvas at least on phone and desktop, sizes), fix what is broken and do not loop.' : ` You cannot run artifacts yourself here: never ask the user for a public share link to do so, but finish, say what you could not check and let the user try it.${canSetUp ? ' As an admin the user can set this up: Settings → Users → their account says how.' : ''}`
  return 'Artifacts are small self-contained web projects (HTML, CSS, JS and assets) that run in a sandboxed frame in the user\'s Artifacts app. Use them when the user asks for something interactive or visual to run: a small game, a chart, a simulation, a 3D scene or a tool. Make one with artifact_create (one file for small things, several for bigger ones; external libraries only from the allowed CDNs), and when changing it read it first and send only changed files. Tell the user the title of the artifact you made. To keep data (no localStorage there), use the storage messages artifact_create describes. If an artifact the user has open goes wrong, read artifact_console first.' + look
}

/** A text file up to this many bytes is read whole when no range is asked for. */
const WHOLE_BYTES = 200_000
/** The most bytes of text in one part: some 15,000 tokens of code, so that a part fits a small
 * context window without the thread being compacted before the model has used it. */
const PART_BYTES = 50_000

type Range = { offset?: number; limit?: number; skip?: number }

/** One part of a text file: whole lines (each with its own line ending) from line `offset`, up to
 * `limit` lines and PART_BYTES. A line that is longer than a part by itself (minified code, a
 * data: URI) is cut between characters, and `next.skip` says where in it to read on. Every part
 * but that of an empty file holds text and `next` is always further on, so reading on ends, and
 * the parts in order are the file exactly. */
function readPart(text: string, { offset = 1, limit = Infinity, skip = 0 }: Range): { text: string; lines: { firstLine: number; lastLine: number; totalLines: number }; next?: { offset: number; skip?: number } } {
  // Where each line starts, and the end of the text. A last line ending adds no empty line.
  const starts = [0]
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1)
  if (starts[starts.length - 1] !== text.length) starts.push(text.length)
  const total = starts.length - 1
  if (!total && offset === 1 && !skip) return { text: '', lines: { firstLine: 0, lastLine: 0, totalLines: 0 } }
  if (offset > total) throw new HttpError(400, `offset ${offset} is past the end: the file has ${total} ${total === 1 ? 'line' : 'lines'}`)
  const from = starts[offset - 1] + skip
  if (from >= starts[offset]) throw new HttpError(400, `skip ${skip} is past the end of line ${offset}, which has ${starts[offset] - starts[offset - 1]} characters`)
  if (skip && splitsPair(text, from)) throw new HttpError(400, `skip ${skip} is in the middle of a character: use the value from \`next\``)
  const lines = (last: number) => ({ firstLine: offset, lastLine: last, totalLines: total })
  let last = offset - 1
  let bytes = 0
  while (last < total && last < offset - 1 + limit) {
    bytes += Buffer.byteLength(text.slice(Math.max(from, starts[last]), starts[last + 1]))
    if (bytes > PART_BYTES) break
    last++
  }
  if (last >= offset) return { text: text.slice(from, starts[last]), lines: lines(last), ...(last < total ? { next: { offset: last + 1 } } : {}) }
  // Not even the rest of this line fits. A character is at most 3 bytes per UTF-16 unit.
  let to = from + Math.floor(PART_BYTES / 3)
  for (let step = to - from; step >= 1; step = Math.floor(step / 2)) while (to + step < starts[offset] && Buffer.byteLength(text.slice(from, to + step)) <= PART_BYTES) to += step
  if (splitsPair(text, to)) to--
  return { text: text.slice(from, to), lines: lines(offset), next: { offset, skip: to - starts[offset - 1] } }
}

/** Whether cutting at `at` would cut a surrogate pair in two. */
const splitsPair = (text: string, at: number) => /^[\uD800-\uDBFF][\uDC00-\uDFFF]$/.test(text.slice(at - 1, at + 1))

/** offset, limit and skip, checked; null when none is given. */
function rangeArgs(args: Record<string, unknown>): Range | null {
  const range: Range = {}
  for (const [field, min] of [['offset', 1], ['limit', 1], ['skip', 0]] as const) {
    if (args[field] === undefined) continue
    const n = intArg(args[field], field)
    if (n < min) throw new HttpError(400, `${field} must be ${min} or more`)
    range[field] = n
  }
  return Object.keys(range).length ? range : null
}

/** Runs one artifact tool for the user and returns its result as a JSON string for the model.
 * Errors from the store (HttpError) are returned as { error: message }, never thrown; an unknown
 * tool name throws. */
export async function runArtifactTool(user: User, name: string, args: Record<string, unknown>): Promise<string> {
  if (!ARTIFACT_TOOLS.has(name)) throw new Error(`There is no tool called ${name}`)
  try {
    return JSON.stringify(await run(user, name, args))
  } catch (err) {
    if (err instanceof HttpError) return JSON.stringify({ error: err.message })
    throw err
  }
}

async function run(user: User, name: string, args: Record<string, unknown>): Promise<unknown> {
  switch (name) {
    case 'artifact_list': {
      const artifacts = listArtifacts(user.id).map((a) => ({
        id: a.id,
        title: a.title,
        version: a.currentVersion,
        versions: a.versions,
        bytes: a.bytes,
        updated: new Date(a.updatedAt).toISOString(),
        kind: a.kind,
        icon: a.icon,
      }))
      const use = usage(user.id)
      return { artifacts, usage: { bytes: use.bytes, accountBytes: use.used, accountLimit: use.limit, artifacts: use.artifacts, maxArtifacts: use.maxArtifacts } }
    }
    case 'artifact_read': {
      const id = idArg(args)
      const version = args.version === undefined ? undefined : intArg(args.version, 'version')
      const path = args.path === undefined ? undefined : stringArg(args.path, 'path')
      const range = rangeArgs(args)
      if (range && path === undefined) throw new HttpError(400, 'offset, limit and skip need a path: they read part of one file')
      const detail = getArtifact(user.id, id)
      if (!detail) throw new HttpError(404, 'Artifact not found')
      const v = version ?? detail.currentVersion
      if (path === undefined) {
        const files = listFiles(user.id, id, v)
        return { id: detail.id, title: detail.title, kind: detail.kind, icon: detail.icon, version: v, ...(detail.git ? { git: detail.git } : {}), files: files.map((f) => ({ path: f.path, size: f.size })) }
      }
      const checked = checkArtifactPath(path)
      if (!checked.ok) throw new HttpError(400, checked.reason)
      const bytes = await readFile(user.id, id, v, checked.path)
      if (!bytes) throw new HttpError(404, `No file '${checked.path}' in version ${v}`)
      try {
        if (range || bytes.length > WHOLE_BYTES) {
          // The BOM stays in the text here: the parts together are the file, byte for byte.
          const all = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
          const { next, ...part } = readPart(all, range ?? {})
          return { path: checked.path, size: bytes.length, version: v, ...part.lines, ...(next ? { next: { version: v, ...next } } : {}), text: part.text }
        }
        const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
        return { path: checked.path, size: bytes.length, text }
      } catch (err) {
        if (err instanceof HttpError) throw err
        return { path: checked.path, size: bytes.length, binary: true }
      }
    }
    case 'artifact_create': {
      const title = stringArg(args.title, 'title')
      const files = fileArgs(args.files, 'files')
      const note = args.note === undefined ? undefined : stringArg(args.note, 'note')
      const detail = await createArtifact(user.id, { title, files, ...metaArgs(args), ...(note !== undefined ? { note } : {}), author: 'agent' })
      return { id: detail.id, version: 1, open: 'Shown in the Artifacts app' }
    }
    case 'artifact_update': {
      const id = idArg(args)
      const files = args.files === undefined ? undefined : fileArgs(args.files, 'files')
      const remove = args.remove === undefined ? undefined : removeArg(args.remove)
      const note = args.note === undefined ? undefined : stringArg(args.note, 'note')
      const base = args.base === undefined ? undefined : intArg(args.base, 'base')
      const meta = { ...(args.title === undefined ? {} : { title: stringArg(args.title, 'title') }), ...metaArgs(args) }
      // Only what it is called or looks like: no new version.
      if (Object.keys(meta).length && files === undefined && remove === undefined && base === undefined && note === undefined) {
        const d = updateArtifact(user.id, id, meta)
        return { id: d.id, version: d.currentVersion, title: d.title, kind: d.kind, icon: d.icon }
      }
      const detail = await addVersion(user.id, id, {
        ...meta,
        ...(base !== undefined ? { base } : {}),
        ...(files !== undefined ? { files } : {}),
        ...(remove !== undefined ? { remove } : {}),
        ...(note !== undefined ? { note } : {}),
        author: 'agent',
      })
      const filesCount = listFiles(user.id, id, detail.currentVersion).length
      return { id: detail.id, version: detail.currentVersion, files: filesCount, ...(detail.git ? { git: `${detail.git}: not committed there (artifact_git_commit, when the user asks for it)` } : {}) }
    }
    default:
      throw new Error(`There is no tool called ${name}`)
  }
}

function stringArg(value: unknown, field: string): string {
  if (typeof value !== 'string') throw new HttpError(400, `${field} must be a string`)
  return value
}

function metaArgs(args: Record<string, unknown>): { kind?: ArtifactKind; icon?: string | null } {
  return {
    ...(args.kind === undefined ? {} : { kind: stringArg(args.kind, 'kind') as ArtifactKind }),
    ...(args.icon === undefined ? {} : { icon: args.icon === null || args.icon === '' ? null : stringArg(args.icon, 'icon') }),
  }
}

function intArg(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) throw new HttpError(400, `${field} must be an integer`)
  return value
}

function idArg(args: Record<string, unknown>): string {
  return stringArg(args.id, 'id')
}

function fileArgs(value: unknown, field: string): ArtifactFileInput[] {
  if (!Array.isArray(value)) throw new HttpError(400, `${field} must be an array`)
  return value.map((raw, i): ArtifactFileInput => {
    const at = `${field}[${i}]`
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new HttpError(400, `${at} must be an object`)
    const file = raw as Record<string, unknown>
    const path = stringArg(file.path, `${at}.path`)
    const content = stringArg(file.content, `${at}.content`)
    const encoding = file.encoding ?? 'text'
    if (encoding === 'text') return { path, text: content }
    if (encoding === 'base64') return { path, base64: content }
    throw new HttpError(400, `${at}.encoding must be 'text' or 'base64'`)
  })
}

function removeArg(value: unknown): string[] {
  if (!Array.isArray(value) || !value.every((v) => typeof v === 'string')) throw new HttpError(400, 'remove must be an array of strings')
  return value
}
