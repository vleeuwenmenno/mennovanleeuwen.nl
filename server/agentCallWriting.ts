// What the model is writing while it writes a tool call. The providers stream a call's arguments
// piece by piece (a whole script or file, often the longest wait of a turn); the window is told
// which tool it is for and how much there is so far, for its waiting line. The arguments themselves
// are never sent: only a file's path (for the tools that write one) or the few words that say what
// a script or command is for, once those are whole.

/** A tool call being written: which tool, how much of its arguments there is, and what it is about. */
export type CallWriting = { tool: string; chars: number; /** Lines in the texts it writes (0: a single line) */ lines: number; path?: string; description?: string }

/** A piece of a reply as it streams; `writing`: null when no call is being written any more. */
export type ReplyDelta = { content?: string; thinking?: string; writing?: CallWriting | null }

/** Tools whose `path` arguments name what is written. */
const PATHS = new Set(['write_file', 'edit_file', 'multi_edit', 'seafile_write', 'artifact_create', 'artifact_update'])
/** Tools with a `description` for the user. */
const DESCRIBED = new Set(['python_run', 'terminal'])
/** Raw characters of a string that are looked at; a longer path or description is left out. */
const MOST = 600

/** Reads a call's JSON arguments as they come, each character once. */
class ArgumentsSoFar {
  chars = 0
  lines = 0
  path = ''
  description = ''
  private depth = 0
  private inString = false
  private escaped = false
  /** The string being read, raw, while it is short enough to matter */
  private raw: string | null = null
  /** The last string read, which a colon makes a key */
  private last = ''
  private key = ''

  add(piece: string) {
    this.chars += piece.length
    for (const c of piece) {
      if (!this.inString) {
        if (c === '"') {
          this.inString = true
          this.raw = ''
        } else if (c === ':') this.key = this.last
        else if (c === ',') this.key = ''
        else if (c === '{' || c === '[') {
          this.depth++
          this.key = ''
        } else if (c === '}' || c === ']') {
          this.depth--
          this.key = ''
        }
        continue
      }
      if (this.escaped) {
        this.escaped = false
        if (c === 'n') this.lines = Math.max(1, this.lines) + 1
      } else if (c === '\\') this.escaped = true
      else if (c === '"') {
        this.end()
        continue
      }
      if (this.raw !== null) this.raw = this.raw.length < MOST ? this.raw + c : null
    }
  }

  private end() {
    this.inString = false
    let text = ''
    try {
      text = this.raw === null ? '' : String(JSON.parse(`"${this.raw}"`))
    } catch {
      /* not a JSON string: nothing to say about it */
    }
    if (!this.key) this.last = text
    else if (this.key === 'path') this.path = text
    else if (this.key === 'description' && this.depth === 1) this.description = text
  }
}

const oneLine = (s: string, n: number) => [...s.replace(/[\s\p{Cc}]+/gu, ' ').trim()].slice(0, n).join('')

/**
 * Follows the calls of one reply: called with each piece of a call's arguments (`at`: which call),
 * it tells `onDelta` how far it is, at once for the first piece and then at most every `every` ms.
 */
export function callWriting(onDelta: (d: ReplyDelta) => void, every = 250) {
  const calls = new Map<number, ArgumentsSoFar>()
  let told: number | null = null
  return (at: number, tool: string, piece = '') => {
    const args = calls.get(at) ?? new ArgumentsSoFar()
    calls.set(at, args)
    args.add(piece)
    const now = performance.now()
    if (!tool || (told !== null && now - told < every)) return
    told = now
    const path = PATHS.has(tool) ? oneLine(args.path, 300) : ''
    const description = DESCRIBED.has(tool) ? oneLine(args.description, 160) : ''
    onDelta({ writing: { tool: oneLine(tool, 120), chars: args.chars, lines: args.lines, ...(path ? { path } : {}), ...(description ? { description } : {}) } })
  }
}
