// Feedback on the model's own ```visual blocks (src/data/visual/): when its last reply had a block
// that failed to parse or parsed only with warnings, or that drew fine but was a poor pick for its
// numbers (a `hint`), server/agents.ts tells it once, in the transient note at the end of the next
// request (after the cached prompt prefix, never saved or shown), so small models learn the right
// shape within the conversation. Clean blocks cost nothing.

import { parseMarkdown, type Block } from '../src/data/markdown/parse.ts'
import { isVisualLang, parseLoose, parseVisual, resolveVisualType, type VisualProblem } from '../src/data/visual/spec.ts'
import { VISUAL_PROMPT } from '../src/data/visual/prompt.ts'

/** At most this many problems are named, and the list is cut at about this many characters. */
const MAX_PROBLEMS = 3
const MAX_CHARS = 400
/** A shape example from the prompt is added only when it is this short. */
const MAX_EXAMPLE = 240

/** The text of every closed ```visual block in Markdown, in order (in lists and quotes too). */
export function visualBlocks(markdown: string): string[] {
  if (!/```|~~~/.test(markdown)) return []
  const out: string[] = []
  const walk = (blocks: Block[]) => {
    for (const b of blocks) {
      if (b.type === 'code' && !b.open && isVisualLang(b.lang)) out.push(b.text)
      else if (b.type === 'quote') walk(b.children)
      else if (b.type === 'list') b.items.forEach((it) => walk(it.children))
    }
  }
  walk(parseMarkdown(markdown))
  return out
}

/** The type(s) a block is drawn as (aliases and guessed types resolved), read loosely even when it does not validate. */
function typesOf(source: string): string[] {
  const json = parseLoose(source)
  if (!json.ok) return []
  const v = json.value as Record<string, unknown> | unknown[]
  const many = Array.isArray(v) ? v : v && typeof v === 'object' && Array.isArray(v.visuals) ? v.visuals : [v]
  return [...new Set(many.flatMap((x) => resolveVisualType(x) ?? []))]
}

/** The prompt's own example for a type ({"type":"<type>",...}), when it is short. */
function exampleFor(type: string): string | null {
  const at = VISUAL_PROMPT.indexOf(`{"type":${JSON.stringify(type)}`)
  if (at < 0) return null
  let depth = 0
  let quoted = false
  for (let i = at; i < VISUAL_PROMPT.length && i - at <= MAX_EXAMPLE; i++) {
    const ch = VISUAL_PROMPT[i]
    if (quoted) {
      if (ch === '\\') i++
      else if (ch === '"') quoted = false
    } else if (ch === '"') quoted = true
    else if (ch === '{') depth++
    else if (ch === '}' && --depth === 0) return VISUAL_PROMPT.slice(at, i + 1)
  }
  return null
}

/** `lines` joined up to the limits, after `used` others were named, with how many were left out. */
function named(lines: string[], used = 0): string {
  let out = ''
  let shown = 0
  for (const line of lines.slice(0, Math.max(1, MAX_PROBLEMS - used))) {
    if (shown && out.length + line.length + 2 > MAX_CHARS) break
    out += `${shown ? '; ' : ''}${line.length > MAX_CHARS ? `${line.slice(0, MAX_CHARS - 1)}…` : line}`
    shown++
  }
  return `${out}${lines.length > shown ? ` (and ${lines.length - shown} more)` : ''}`
}
const typeNote = (types: string[]) => (types.length ? ` (type ${types.map((t) => JSON.stringify(t)).join(', ')})` : '')

/**
 * One short note about the visual blocks in a reply that had problems or a better way to say the
 * same, or '' when every block parsed cleanly and fits its numbers (or there were none).
 */
export function visualFeedback(reply: string): string {
  const bad: { types: string[]; failed: boolean; problems: VisualProblem[] }[] = []
  const poor: { types: string[]; hints: VisualProblem[] }[] = []
  for (const source of visualBlocks(reply)) {
    const r = parseVisual(source)
    // Size caps ("Only the first N are shown") are not the model's mistake, so they alone add no note.
    const problems = (r.ok ? r.warnings : [...r.errors, ...r.warnings]).filter((p) => !p.kind)
    const hints = r.ok ? r.warnings.filter((p) => p.kind === 'hint') : []
    if (problems.length) bad.push({ types: typesOf(source), failed: !r.ok, problems })
    if (hints.length) poor.push({ types: typesOf(source), hints })
  }
  if (!bad.length && !poor.length) return ''
  const out: string[] = []
  // What went wrong comes first, then what drew but could have said it better.
  const types = [...new Set(bad.flatMap((b) => b.types))]
  const problems = bad.flatMap((b) => b.problems)
  if (bad.length) out.push(`Your last \`\`\`visual block${bad.length > 1 ? 's' : ''}${typeNote(types)} ${bad.some((b) => b.failed) ? 'could not be drawn' : 'had problems and was drawn without the faulty parts'}: ${named(problems.map((p) => `${p.path}: ${p.message}`))}.`)
  const hints = poor.flatMap((b) => b.hints)
  if (poor.length) {
    const messages = [...new Set(hints.map((h) => h.message))]
    out.push(`${bad.length ? 'Also, a' : 'Your last'} \`\`\`visual block${typeNote([...new Set(poor.flatMap((b) => b.types))])} drew, but ${named(messages, problems.length)}.`)
  }
  // One shape to copy: the type that went wrong, else the type a hint suggests (not the one it was).
  const wanted = bad.length ? types : [...new Set(hints.flatMap((h) => h.suggest ?? []))]
  const example = wanted.length === 1 ? exampleFor(wanted[0]) : null
  out.push(example ? `Next time use this shape: ${example}` : 'Next time follow the shapes in the Visuals section of your instructions.')
  out.push('Do not mention this note or redraw the old block unless the user asks.')
  return out.join(' ')
}
