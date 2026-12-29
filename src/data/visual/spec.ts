// Visual blocks: a fenced ```visual block in Markdown holding a small JSON spec that renders as a
// flow diagram, crafting grids, a tree, a timeline, a chart, cards, a list, a table, a decision
// matrix or a free drawing
// (Visual.tsx draws them, the terminal and shared pages show visualText's lines). This file reads
// and checks the spec and turns it into one normalised shape; it imports only lang.ts and svg.ts
// (the drawing's sanitizer), so the server (server/shares.ts) and the check script
// (scripts/visual-check.ts) use it as well.
//
// The spec is written by models, small local ones included, so reading it is forgiving: comments,
// trailing commas, single quotes, unquoted keys and missing commas are fine, most fields have
// aliases (edges or links, from or source), a missing `type` is guessed from the fields, and an
// edge to a node that was never listed makes that node. Only a spec that leaves nothing to draw is
// an error, and the error names the field.

/**
 * What a ```visual block holds: one spec, or a list of them (`[{...}, {...}]` or
 * `{"visuals": [...]}`). Every spec has a `type`; the other fields depend on it. Anything named
 * `Item` below is either a string or an object:
 *
 * - `"Oak planks"`: a label. `"icon:oak_planks"`: a picture from the icon library (the label is
 *   the slug, made readable), `"icon:oak_planks Oak planks"` both. `"app:files"`: an MvL OS app's
 *   icon. `"image:<id>"`: a real-world picture the agent found with find_image (served from
 *   /api/agents/images/<id>). An emoji, alone or before the label (`"🍞 Bread"`). `"4x Stick"` or
 *   `"Stick x4"`: a count.
 * - `{ "label": "Oak planks", "icon": "oak_planks", "emoji": "🪵", "count": 4, "note": "any wood" }`
 *   (`icon` may be a slug, `icon:<slug>`, `image:<id>`, `app:<id>` or an emoji; the emoji is the fallback when the
 *   picture is missing).
 *
 * `null`, `""`, `"."` or `"-"` is an empty slot in a grid or an empty table cell.
 */
export type VisualSpec =
  | {
      type: 'flow'
      title?: string
      /** down (default), right, up or left; also TB, LR, BT, RL */
      direction?: string
      /** Items with an `id` (or plain strings, which are their own id); may be left out when every node is in an edge */
      nodes?: (string | (ItemObject & { id?: string; shape?: 'box' | 'round' | 'diamond' | 'circle'; group?: string }))[]
      /** `{ "from": "a", "to": "b", "label": "yes", "dashed": true }`, `["a", "b", "yes"]` or `"a -> b: yes"` */
      edges?: (string | [string, string, string?] | { from: string; to: string; label?: string; dashed?: boolean })[]
      /** Boxes round nodes that name them in `group` */
      groups?: { id: string; label?: string }[]
    }
  | {
      type: 'grid'
      title?: string
      /** Several grids in a row of steps (a recipe chain); or the fields of one grid right here */
      grids?: GridSpec[]
    }
  | ({ type: 'grid'; title?: string } & GridSpec)
  | {
      type: 'tree'
      title?: string
      /** down (default) or right */
      direction?: string
      /** `{ "label": "Root", "children": [ ... ] }`; a list of them for several roots */
      root: TreeSpec | TreeSpec[]
    }
  | {
      type: 'timeline'
      title?: string
      /** In order; `when` is free text (a date, "Day 1", "10:30") */
      events: (string | (ItemObject & { when?: string }))[]
    }
  | {
      type: 'chart'
      title?: string
      /** bar (default), line or pie */
      chart?: 'bar' | 'line' | 'pie'
      /** One value per label in each series; or `data` instead */
      labels?: string[]
      series?: { name?: string; values: (number | null)[] }[]
      /** `[{ "label": "Mon", "value": 3 }]` or `{ "Mon": 3, "Tue": 5 }`: one series */
      data?: { label: string; value: number }[] | Record<string, number>
      /** Shown after the values ("kg", "%") */
      unit?: string
      /** Axis titles */
      x?: string
      y?: string
    }
  | {
      type: 'progress'
      title?: string
      /** Shown before ("€") or after ("GB", "%", "h") the numbers */
      unit?: string
      /** Each a row: a label/picture, its value and the max (limit or goal) it is measured against */
      items: (string | (ItemObject & { value?: number | string; max?: number | string; percent?: number | boolean }))[]
      /** A total row under the list (default when two or more rows have different limits) */
      total?: boolean
      /** "up": reaching the max is good (also implied by a row's `goal`/`target`); the default is a limit */
      good?: string
    }
  | {
      type: 'waterfall'
      title?: string
      unit?: string
      /** What there was before; left out it counts as 0 and gets no row */
      start?: number | { label?: string; value: number }
      /** In order, money in above zero and money out below; `subtotal` shows the running balance */
      items: (ItemObject & { value?: number | string; subtotal?: boolean })[]
      /** What is left; worked out when left out. A given end the items do not add up to gets an "Unaccounted" row */
      end?: number | { label?: string; value?: number }
    }
  | {
      type: 'breakdown'
      title?: string
      unit?: string
      /** The whole (default: the parts added up); what the parts do not fill shows as "Left" */
      total?: number
      /** The parts of it, in order */
      items: (ItemObject & { value?: number | string })[]
      /** Another name for "Left" */
      rest?: string
    }
  | {
      type: 'compare'
      title?: string
      unit?: string
      /** Two or more named periods or sides, with `values` on the rows; or `a` and `b` for two */
      columns?: string[]
      a?: string
      b?: string
      /** Which way a change is good, "up" or "down"; a row's own `good` wins */
      good?: string
      /** `total` makes a row a result: bold, with a rule above it */
      items: { label: string; values?: (number | null)[]; a?: number; b?: number; good?: string; total?: boolean }[]
    }
  | {
      type: 'heatmap'
      title?: string
      rows: string[]
      columns: string[]
      /** One number (or null) per row × column */
      values: (number | null)[][]
      unit?: string
      /** sequential (default) or diverging (centred on 0 or mid) */
      scale?: string
      mid?: number | string
    }
  | {
      type: 'cards'
      title?: string
      cards: (string | (ItemObject & { text?: string; value?: string | number; tags?: string[] }))[]
    }
  | {
      type: 'list'
      title?: string
      /** Numbers before the titles (default true) */
      numbered?: boolean
      /** Rows with a picture on the left: a shopping list, places to visit, mods to install */
      items: (string | ListItemSpec)[]
      /** Grouped rows: `{"title": "Clothes", "items": [...]}`; items may carry `group` instead */
      groups?: { title?: string; items: (string | ListItemSpec)[] }[]
      /** Start with done items hidden (the header's Hide/Show done button toggles it) */
      hideDone?: boolean
    }
  | {
      type: 'table'
      title?: string
      columns: string[]
      /** Each cell an Item (so a cell can have an icon) or a number */
      rows: (Item | number | null)[][]
    }
  | {
      type: 'scene'
      title?: string
      /** Under the drawing */
      caption?: string
      /**
       * The drawing as SVG (a list of strings is joined with newlines): an <svg viewBox="..."> or
       * just its shapes. Only drawing elements and attributes are kept (svg.ts). Colours may be the
       * theme's: "accent", "fg", "muted", "bg", "panel", "border" and the hues ("blue", "red"...),
       * bare or as var(--accent). <image href="icon:<slug>"> places an icon library picture.
       */
      svg: string | string[]
      /** The drawing's size when the svg has no viewBox */
      width?: number
      height?: number
      viewBox?: string | number[]
      /** Icon library pictures on top of the drawing */
      icons?: { icon: string; x: number; y: number; size?: number; width?: number; height?: number }[]
    }
  | {
      type: 'stats'
      title?: string
      /** Big-number tiles: `[{ "label": "Spent", "value": "€192.27", "change": "+12%", "good": "down", "trend": [120,150,192], "note": "vs November" }]`; a map `{ "Spent": "€192" }` works too */
      stats: (string | StatSpec)[] | Record<string, string | number | StatSpec>
    }
  | {
      type: 'status'
      title?: string
      /** Rows: `{ "label": "Backups", "state": "ok", "note": "Last run 03:00", "icon": "💾", "group": "Servers" }`; an object map `{"Backups": "ok"}` works too */
      items?: (string | (ItemObject & { state?: string; status?: string; health?: string; group?: string; section?: string }))[]
      /** Sections: `[{ "label": "Servers", "items": [...] }]` or `{"Servers": [...]}`; rows may name one with `group` */
      groups?: string[] | { label?: string; name?: string; id?: string; items?: unknown }[] | Record<string, unknown>
    }

  | {
      type: 'calendar'
      title?: string
      /** "2026-12" or "December 2026"; inferred from the dates when left out */
      month?: string
      /** "monday" (default) or "sunday" */
      weekStart?: string
      /** Shown after numeric values ("€", "h") */
      unit?: string
      /**
       * Marked days: an object keyed by date ("2026-12-03" or "3" for a day of `month`), a list of
       * {date, value, mark, label, color}, or a plain list of date strings (all marked ✓).
       */
      days?: Record<string, unknown> | unknown[]
      /** Several months, each "2026-12" or {month, days, title}; or an object keyed by month */
      months?: unknown
    }

  | {
      type: 'matrix'
      title?: string
      /** Options to compare (the columns) */
      options?: (string | (ItemObject & { pros?: string[]; cons?: string[] }))[]
      /** What they are compared on; `weight` defaults to 1 */
      criteria?: (string | { label?: string; name?: string; title?: string; weight?: number })[]
      /** [criterion][option] rows, or { "Option": { "Criterion": 4 } }; cells may be numbers, yes/no/✓/✗ or short text */
      scores?: (number | boolean | string | null)[][] | Record<string, Record<string, number | boolean | string | null> | (number | boolean | string | null)[]>
      /** Name (or 1-based number) of the pick; otherwise the highest weighted total */
      best?: string | number
      notes?: Record<string, string>
      /** Pros and cons per option, or (with no options) a plain pros/cons card */
      pros?: Record<string, string[]> | string[][] | string[]
      cons?: Record<string, string[]> | string[][] | string[]
    }

/** One tile of a stats row. `value` may be a number (with optional `prefix`/`unit`) or preformatted text. */
export type StatSpec = { label?: string; name?: string; title?: string; value?: string | number; change?: string | number; delta?: string | number; diff?: string | number; good?: string; trend?: (number | string)[]; note?: string; prefix?: string; unit?: string }

/** One grid: rows × cols of slots, an arrow (with `via` on it) and what comes out. */
export type GridSpec = {
  title?: string
  /** Rows of slots (`[["a", null], ["b", "c"]]`), or one flat list with `cols` */
  slots?: (Item | null)[] | (Item | null)[][]
  cols?: number
  /** Minecraft style: rows of letters, each letter an Item from `key` (space or . is empty) */
  pattern?: string[]
  key?: Record<string, Item>
  /** Written on the arrow: "Crafting table", "Furnace", "Bake 20 min" */
  via?: string
  result?: Item | Item[]
}

/** One row of a list: picture, bold title, a line of text, bold label rows, a note. */
export type ListItemSpec = {
  title?: string
  /** `image:<id>` (find_image), `icon:<slug>`, an emoji or `app:<id>` */
  image?: string
  emoji?: string
  /** One line under the title (`subtitle` or `description` also work) */
  text?: string
  /** Label → value rows, `{"Quantity": "Lots!"}`, or `[["Quantity", "Lots!"]]` */
  fields?: Record<string, string | number> | [string, string | number][] | { label: string; value: string | number }[]
  note?: string
  /** Shows a checkbox (ticking it changes only what is shown, not the answer) */
  checked?: boolean
  /** Section heading this row falls under ("Clothes") */
  group?: string
  /** A short badge after the title ("¥398") */
  value?: string | number
}

export type TreeSpec = string | (ItemObject & { children?: TreeSpec[] })
export type ItemObject = { label?: string; icon?: string; emoji?: string; count?: number; note?: string }
export type Item = string | ItemObject

// --- the normalised shapes the renderer draws -------------------------------------------------

export type VItem = {
  label: string
  /** An icon library slug, [a-z0-9_-] */
  icon?: string
  /** An MvL OS app id */
  app?: string
  /** A found picture's id (find_image), served from /api/agents/images/<id> */
  image?: string
  emoji?: string
  count?: number
  note?: string
  /** Sparkline numbers (table cells: `"spark:1,4,2,6 €380"` or `{"spark": [1,4,2,6]}`) */
  spark?: number[]
}
export type Shape = 'box' | 'round' | 'diamond' | 'circle'
export type Direction = 'down' | 'right' | 'up' | 'left'
export type FlowNode = VItem & { id: string; shape: Shape; group?: string }
export type FlowEdge = { from: string; to: string; label?: string; dashed?: boolean }
export type Grid = { title?: string; rows: number; cols: number; slots: (VItem | null)[]; via?: string; result: VItem[] }
export type TreeNode = VItem & { children: TreeNode[] }
export type Series = { name: string; values: (number | null)[] }
export type Rating = { value: number; max: number }
export type Card = VItem & { text?: string; value?: string; tags: string[]; rating?: Rating }
export type TimelineEvent = VItem & { when?: string; done?: boolean; current?: boolean }
export type ListRow = { title: string; picture?: VItem; text?: string; fields: [string, string][]; note?: string; checked?: boolean; value?: string; tags: string[]; group?: string; rating?: Rating }
/** `goal`: the max is something to reach, not a limit to stay under. */
export type ProgressRow = VItem & { value: number; max: number; goal?: boolean }
/**
 * A row of a waterfall, worked out: `value` is the signed amount (the balance itself for start,
 * subtotal and end), `balance` what there is after it. `gap` is what a given end does not explain.
 */
export type WaterfallRow = VItem & { kind: 'start' | 'change' | 'subtotal' | 'gap' | 'end'; value: number; balance: number }
export type BreakdownPart = VItem & { value: number }
export type Stat = { label: string; value: string; change?: string; dir?: 'up' | 'down'; good: 'up' | 'down' | 'none'; trend?: number[]; note?: string }

export type StatusState = 'ok' | 'warn' | 'down' | 'info' | 'off' | 'pending'
export type StatusRow = VItem & { state: StatusState; group?: string }
export type CalendarHue = 'accent' | 'red' | 'orange' | 'yellow' | 'green' | 'cyan' | 'blue' | 'magenta'
export type CalendarDay = { date: string; value?: number; label?: string; mark?: string; color?: CalendarHue }
export type CalendarMonth = { title?: string; year: number; month: number; days: CalendarDay[] }
export type Good = 'up' | 'down' | 'none'
/** `values` holds every column when there are three or more; `a` and `b` are then the last two of them. */
export type CompareRow = { label: string; a: number | null; b: number | null; values?: (number | null)[]; good?: Good; total?: boolean }
export type MatrixCell = { kind: 'num'; value: number } | { kind: 'bool'; value: boolean } | { kind: 'text'; text: string }
export type MatrixCriterion = { label: string; weight: number }
export type MatrixOption = VItem & { pros: string[]; cons: string[] }
export type Heatmap = { type: 'heatmap'; title?: string; rows: string[]; columns: string[]; values: (number | null)[][]; unit?: string; scale: 'sequential' | 'diverging'; mid?: number }

export type Visual =
  | { type: 'flow'; title?: string; direction: Direction; nodes: FlowNode[]; edges: FlowEdge[]; groups: { id: string; label: string }[] }
  | { type: 'grid'; title?: string; grids: Grid[] }
  | { type: 'tree'; title?: string; direction: Direction; roots: TreeNode[] }
  | { type: 'timeline'; title?: string; events: TimelineEvent[] }
  | { type: 'chart'; title?: string; chart: 'bar' | 'line' | 'pie'; labels: string[]; series: Series[]; unit?: string; x?: string; y?: string }
  | Heatmap
  | { type: 'progress'; title?: string; unit?: string; items: ProgressRow[]; total: boolean }
  | { type: 'waterfall'; title?: string; unit?: string; rows: WaterfallRow[] }
  /** `sum`: the parts added up; `rest`: what they leave of the total; `over`: what they are past it. */
  | { type: 'breakdown'; title?: string; unit?: string; total: number; sum: number; items: BreakdownPart[]; rest?: { label: string; value: number }; over?: number }
  | { type: 'cards'; title?: string; cards: Card[] }
  | { type: 'list'; title?: string; numbered: boolean; items: ListRow[]; hideDone?: boolean }
  | { type: 'table'; title?: string; columns: string[]; rows: (VItem | null)[][] }
  | { type: 'compare'; title?: string; a?: string; b?: string; unit?: string; good?: 'up' | 'down'; /** Three or more named periods */ columns?: string[]; items: CompareRow[] }
  | { type: 'matrix'; title?: string; options: MatrixOption[]; criteria: MatrixCriterion[]; scores: (MatrixCell | null)[][]; best?: number; totals?: number[]; pros?: string[]; cons?: string[]; note?: string }
  | { type: 'scene'; title?: string; caption?: string; scene: SceneSvg }
  | { type: 'stats'; title?: string; stats: Stat[] }
  | { type: 'status'; title?: string; items: StatusRow[]; groups: { id: string; label: string }[] }
  | { type: 'calendar'; title?: string; weekStart: 0 | 1; unit?: string; months: CalendarMonth[] }

export type VisualType = Visual['type']
export const VISUAL_TYPES: VisualType[] = ['flow', 'grid', 'tree', 'timeline', 'chart', 'cards', 'list', 'table', 'scene', 'stats', 'status', 'progress', 'waterfall', 'breakdown', 'calendar', 'compare', 'matrix', 'heatmap']

/**
 * A parse problem. `kind: 'info'` marks a size cap ("Only the first N are shown"): not a mistake in
 * the spec. `kind: 'hint'` marks a spec that drew fine but says it poorly, with the type that would
 * say it better; it only goes to the model (server/agentVisualFeedback.ts), never on screen.
 */
export type VisualProblem = { path: string; message: string; kind?: 'info' | 'hint'; suggest?: VisualType }
export type VisualResult = { ok: true; visuals: Visual[]; warnings: VisualProblem[] } | { ok: false; errors: VisualProblem[]; warnings: VisualProblem[] }

/** Limits that keep a spec cheap to lay out and draw; past them the rest is left out (a warning). */
export const LIMITS = { visuals: 12, nodes: 150, edges: 300, gridSide: 12, grids: 24, results: 6, series: 8, points: 400, cards: 100, items: 100, fields: 12, events: 200, treeNodes: 300, columns: 20, rows: 300, text: 200, stats: 12, trend: 24, calendarMonths: 12, calendarDays: 400, heatmapRows: 60, heatmapCols: 24, compareCols: 8, waterfall: 60, breakdown: 40 }

import { sanitizeSvg, type IconPlacement, type SceneSvg } from './svg.ts'

// --- loose JSON -------------------------------------------------------------------------------

/** Where in the text a JSON problem is, as line and column (1-based). */
function lineCol(text: string, at: number) {
  const before = text.slice(0, at).split('\n')
  return { line: before.length, col: before[before.length - 1].length + 1 }
}

class LooseError extends Error {
  at: number
  constructor(message: string, at: number) {
    super(message)
    this.at = at
  }
}

/**
 * JSON as models write it: also comments (// and /* *\/), trailing commas, single-quoted strings,
 * unquoted keys, bare words as strings and a missing comma between items.
 */
export function parseLoose(text: string): { ok: true; value: unknown } | { ok: false; message: string; line: number; col: number } {
  let i = 0
  const s = text
  const fail = (message: string, at = i): never => {
    throw new LooseError(message, at)
  }
  const space = () => {
    for (;;) {
      while (i < s.length && /\s/.test(s[i])) i++
      if (s.startsWith('//', i) || s[i] === '#') {
        while (i < s.length && s[i] !== '\n') i++
      } else if (s.startsWith('/*', i)) {
        const end = s.indexOf('*/', i + 2)
        i = end < 0 ? s.length : end + 2
      } else return
    }
  }
  const str = (): string => {
    const q = s[i++]
    let out = ''
    while (i < s.length && s[i] !== q) {
      const c = s[i++]
      if (c === '\\') {
        const e = s[i++]
        if (e === 'n') out += '\n'
        else if (e === 't') out += '\t'
        else if (e === 'r') out += ''
        else if (e === 'u') {
          const hex = s.slice(i, i + 4)
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail('A \\u escape needs four hex digits', i)
          out += String.fromCharCode(parseInt(hex, 16))
          i += 4
        } else if (e === undefined) fail('The text ends inside a string')
        else out += e
      } else if (c === '\n' && q !== '`') fail('A string runs past the end of its line (a closing quote is missing)', i - 1)
      else out += c
    }
    if (i >= s.length) fail('The text ends inside a string (a closing quote is missing)')
    i++
    return out
  }
  const BARE = /[A-Za-z_$\u00c0-\uffff][^\s,[\]{}"'`]*/y
  const bare = (key: boolean): string => {
    // A key ends at its colon; a bare value may hold one (icon:stick).
    const re = key ? /[A-Za-z_$\u00c0-\uffff][\w$\-\u00c0-\uffff]*/y : BARE
    re.lastIndex = i
    const m = re.exec(s)
    if (!m) fail(`Unexpected ${s[i] === undefined ? 'end of the text' : `"${s[i]}"`}`)
    i += m![0].length
    return m![0]
  }
  const value = (depth: number): unknown => {
    if (depth > 40) fail('Nested too deeply')
    space()
    const c = s[i]
    if (c === undefined) fail('The text ends where a value should be')
    if (c === '{') {
      i++
      const out: Record<string, unknown> = {}
      for (;;) {
        space()
        if (s[i] === '}') {
          i++
          return out
        }
        if (s[i] === ',') {
          i++
          continue
        }
        if (i >= s.length) fail('The text ends inside an object (a } is missing)')
        const keyAt = i
        const key = s[i] === '"' || s[i] === "'" || s[i] === '`' ? str() : bare(true)
        space()
        if (s[i] !== ':' && s[i] !== '=') fail(`A ":" should follow the key "${key}"`, i < s.length ? i : keyAt)
        i++
        if (key !== '__proto__') out[key] = value(depth + 1)
        else value(depth + 1)
        space()
        if (s[i] === ',') i++
      }
    }
    if (c === '[') {
      i++
      const out: unknown[] = []
      for (;;) {
        space()
        if (s[i] === ']') {
          i++
          return out
        }
        if (s[i] === ',') {
          i++
          continue
        }
        if (i >= s.length) fail('The text ends inside a list (a ] is missing)')
        out.push(value(depth + 1))
        space()
        if (s[i] === ',') i++
      }
    }
    if (c === '"' || c === "'" || c === '`') return str()
    const num = /[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?/y
    num.lastIndex = i
    const n = num.exec(s)
    if (n && !/[A-Za-z_]/.test(s[i + n[0].length] ?? '')) {
      i += n[0].length
      return Number(n[0])
    }
    if (c === '}' || c === ']' || c === ':' || c === ',') fail(`Unexpected "${c}"`)
    const word = bare(false)
    if (word === 'true') return true
    if (word === 'false') return false
    if (word === 'null' || word === 'undefined') return null
    return word
  }
  try {
    const v = value(0)
    space()
    if (i < s.length) fail('More text follows the spec (only one JSON value fits in a block; wrap several in [ ])')
    return { ok: true, value: v }
  } catch (e) {
    const at = e instanceof LooseError ? e.at : i
    return { ok: false, message: (e as Error).message, ...lineCol(text, Math.min(at, text.length)) }
  }
}

// --- reading the spec -------------------------------------------------------------------------

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const clip = (s: string, n = LIMITS.text) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)
/** The first of `keys` that `o` has (aliases), or undefined. */
const pick = (o: Obj, ...keys: string[]) => {
  for (const k of keys) if (o[k] !== undefined && o[k] !== null) return o[k]
  return undefined
}
const text = (v: unknown): string | undefined => (typeof v === 'string' ? (v.trim() ? clip(v.trim()) : undefined) : typeof v === 'number' && Number.isFinite(v) ? String(v) : undefined)

const EMOJI = /^(\p{Extended_Pictographic}|\p{Regional_Indicator})(\p{Emoji_Modifier}|\uFE0F|\u200D(\p{Extended_Pictographic}|\p{Emoji_Modifier})|\uFE0F|\u20E3|\p{Regional_Indicator})*/u
/** A slug as the icon library writes them: lower case, [a-z0-9_-]. */
export function iconSlug(raw: string): string | undefined {
  const s = raw
    .trim()
    .toLowerCase()
    .replace(/^icon:/, '')
    .replace(/\.png$/, '')
    .replace(/[\s.]+/g, '_')
  return /^[a-z0-9_-]{1,64}$/.test(s) ? s : undefined
}
/** "oak_planks" as "Oak planks". */
export const humanize = (slug: string) => {
  const t = slug.replace(/[_-]+/g, ' ').trim()
  return t ? t[0].toUpperCase() + t.slice(1) : slug
}
/** A found picture's id as image:<id> carries it (find_image's ids; generated pictures' too). */
export const IMAGE_ID = /^[A-Za-z0-9_-]{6,64}$/
/** "image:<id>" as its id, or undefined. */
export function imageRef(raw: string): string | undefined {
  const m = /^image:([A-Za-z0-9_-]{6,64})$/i.exec(raw.trim())
  // Ids are lower case (find_image's hex, generated pictures' UUIDs): IMAGE:W… is the same picture.
  return m ? m[1].toLowerCase() : undefined
}
const EMPTY = new Set(['', '.', '-', '_', 'empty', 'none', 'null'])

/** Puts an icon field's value (slug, icon:slug, app:id or emoji) on `it`. */
function iconInto(it: VItem, raw: string) {
  const r = raw.trim()
  const e = EMOJI.exec(r)
  if (e && e[0].length === r.length) return void (it.emoji ??= r)
  const img = imageRef(r)
  if (img) return void (it.image = img)
  if (/^image:/i.test(r)) return
  if (/^app:/i.test(r)) {
    const id = r.slice(4).trim().toLowerCase()
    if (/^[a-z][a-z0-9-]{0,30}$/.test(id)) it.app = id
    return
  }
  const slug = iconSlug(r)
  if (slug) it.icon = slug
}

/** An Item: a string with its shorthands, or an object. Null for an empty slot. */
export function readItem(v: unknown): VItem | null {
  if (v === null || v === undefined) return null
  if (typeof v === 'number' || typeof v === 'boolean') return { label: String(v) }
  if (typeof v === 'string') {
    let s = v.trim()
    if (EMPTY.has(s.toLowerCase())) return null
    const it: VItem = { label: '' }
    // A count: "4x Stick", "4 × Stick", "Stick x4".
    const pre = /^(\d{1,5})\s*[x×]\s+(.+)$/i.exec(s) ?? /^(\d{1,5})[x×](\S.*)$/i.exec(s)
    const post = /^(.+?)\s+[x×]\s?(\d{1,5})$/i.exec(s)
    if (pre) {
      it.count = Number(pre[1])
      s = pre[2].trim()
    } else if (post) {
      it.count = Number(post[2])
      s = post[1].trim()
    }
    const ref = /^(icon|app|image):([A-Za-z0-9_-]+)\s*(.*)$/i.exec(s)
    if (ref) {
      const kind = ref[1].toLowerCase()
      if (kind === 'app') it.app = ref[2].toLowerCase()
      else if (kind === 'image') {
        if (IMAGE_ID.test(ref[2])) it.image = ref[2].toLowerCase()
      } else it.icon = iconSlug(ref[2])
      s = ref[3].trim()
      if (!s && kind !== 'image') s = humanize(ref[2].toLowerCase())
    }
    const e = EMOJI.exec(s)
    if (e) {
      it.emoji = e[0]
      s = s.slice(e[0].length).trim()
    }
    it.label = clip(s)
    return it
  }
  if (isObj(v)) {
    const it: VItem = { label: text(pick(v, 'label', 'name', 'title', 'item', 'text')) ?? '' }
    const icon = pick(v, 'icon', 'image', 'img', 'picture', 'photo')
    if (typeof icon === 'string') iconInto(it, icon)
    // An image next to an icon: the icon is the fallback picture.
    const photo = pick(v, 'image', 'photo', 'picture')
    if (typeof photo === 'string' && photo !== icon) iconInto(it, photo)
    const emoji = text(v.emoji)
    if (emoji) it.emoji = emoji
    const app = text(v.app)
    if (app && /^[a-z][a-z0-9-]{0,30}$/i.test(app.replace(/^app:/i, ''))) it.app = app.replace(/^app:/i, '').toLowerCase()
    const count = Number(pick(v, 'count', 'qty', 'quantity', 'amount', 'n'))
    if (Number.isFinite(count) && count > 0 && pick(v, 'count', 'qty', 'quantity', 'amount', 'n') !== undefined) it.count = Math.round(count * 100) / 100
    const note = text(pick(v, 'note', 'description', 'desc', 'subtitle', 'detail'))
    if (note) it.note = note
    if (!it.label && it.icon) it.label = humanize(it.icon)
    return it
  }
  return null
}

const DIRS: Record<string, Direction> = { down: 'down', tb: 'down', td: 'down', 'top-down': 'down', vertical: 'down', right: 'right', lr: 'right', horizontal: 'right', 'left-right': 'right', up: 'up', bt: 'up', left: 'left', rl: 'left' }
const direction = (v: unknown, fallback: Direction): Direction => (typeof v === 'string' ? (DIRS[v.trim().toLowerCase()] ?? fallback) : fallback)
const SHAPES: Record<string, Shape> = { box: 'box', rect: 'box', square: 'box', round: 'round', rounded: 'round', pill: 'round', stadium: 'round', diamond: 'diamond', decision: 'diamond', rhombus: 'diamond', circle: 'circle', oval: 'circle', ellipse: 'circle', start: 'round', end: 'round' }

/** What the fields say a spec without a `type` is. */
/** Status words that mark a row as a status board row (not task words like done, todo or open). */
const STATUS_GUESS_WORDS = new Set(['ok', 'up', 'down', 'healthy', 'unhealthy', 'degraded', 'warn', 'warning', 'error', 'fail', 'failed', 'failing', 'critical', 'offline', 'online', 'outage', 'operational', 'green', 'yellow', 'amber', 'red'])
const ISO_DATE = /^\d{4}-\d{2}-\d{2}/

/** True when `days` is keyed by (or lists) dates: ISO dates, or day numbers 1–31 next to a `month`. */
function looksLikeDays(days: unknown, hasMonth: boolean): boolean {
  const keyOf = (d: unknown): string | undefined =>
    typeof d === 'string' || typeof d === 'number' ? String(d).trim() : isObj(d) ? (text(pick(d, 'date', 'day')) ?? '') : undefined
  const keys = isObj(days) ? Object.keys(days) : Array.isArray(days) ? days.map(keyOf) : []
  return keys.length > 0 && keys.every((k) => k !== undefined && (ISO_DATE.test(k) || (hasMonth && /^\d{1,2}$/.test(k) && +k >= 1 && +k <= 31)))
}

function guessType(o: Obj): VisualType | undefined {
  if (o.svg || o.drawing) return 'scene'
  if (o.edges || o.links || o.connections || o.nodes) return 'flow'
  if (o.grids || o.recipes || o.slots || o.pattern || o.ingredients || o.grid) return 'grid'
  if (o.root || o.children || o.tree) return 'tree'
  if (o.events || o.timeline || o.milestones) return 'timeline'
  // Rows with a number before and after: {"label": "Food", "a": 312, "b": 380}.
  const rows = pick(o, 'items', 'rows', 'data')
  if (Array.isArray(rows) && rows.some((r) => isObj(r) && num(pick(r, 'a', 'before', 'from', 'old', 'previous', 'last')) !== null && num(pick(r, 'b', 'after', 'to', 'new', 'current', 'this')) !== null)) return 'compare'
  // Rows of numbers under named periods: {"columns": ["Oct", "Nov"], "items": [{"label": "Food", "values": [1, 2]}]}.
  if (list(pick(o, 'columns', 'periods')) && Array.isArray(o.items) && o.items.some((r) => isObj(r) && Array.isArray(r.values))) return 'compare'
  const valued = Array.isArray(o.items) && o.items.length > 0 && o.items.every((r) => isObj(r) && typeof pick(r, 'value', 'amount') === 'number')
  // Amounts between a start and an end balance.
  const balance = (v: unknown) => typeof v === 'number' || (isObj(v) && typeof pick(v, 'value', 'amount') === 'number')
  if (valued && (balance(o.start) || balance(o.end))) return 'waterfall'
  // Plain amounts and the whole they are part of (a list's rows have more to say, a progress row its own max).
  const plain = (r: unknown) => isObj(r) && pick(r, 'max', 'limit', 'budget', 'goal', 'target', 'image', 'text', 'checked') === undefined
  if (list(o.parts) || (valued && typeof o.total === 'number' && (o.items as unknown[]).every(plain))) return 'breakdown'
  if (o.stats || o.kpis || o.metrics || o.tiles) return 'stats'
  // A grid of numbers (rows of values, or a map of maps) is a heatmap, not a chart.
  if (!o.series && o.values && ((Array.isArray(o.values) && o.values.some(Array.isArray)) || (isObj(o.values) && Object.values(o.values).some(isObj)))) return 'heatmap'
  if (o.series || o.data || o.values) return 'chart'
  if (o.months || looksLikeDays(o.days ?? o.dates, o.month !== undefined)) return 'calendar'
  if (o.cards) return 'cards'
  if (o.health || o.statuses || o.services || o.monitor || o.uptime || o.checks) return 'status'
  const isStatusRow = (x: unknown) => {
    if (!isObj(x)) return false
    if (pick(x, 'state', 'health') !== undefined) return true
    const st = x.status
    return typeof st === 'string' && STATUS_GUESS_WORDS.has(st.trim().toLowerCase())
  }
  if (Array.isArray(o.items) && o.items.some(isStatusRow)) return 'status'
  if (Array.isArray(o.items) && o.items.some((x) => isObj(x) && num(pick(x, 'max', 'limit', 'budget', 'goal', 'target')) !== null)) return 'progress'
  if (o.items || o.products || o.groups || o.sections) return 'list'
  if (o.scores || o.criteria || o.pros || o.cons) return 'matrix'
  if (o.columns || o.rows || o.headers) return 'table'
  return undefined
}

const TYPE_ALIASES: Record<string, VisualType> = { status: 'status', statuses: 'status', health: 'status', monitor: 'status', uptime: 'status', services: 'status', checks: 'status', statusboard: 'status', status_board: 'status', flowchart: 'flow', diagram: 'flow', graph: 'flow', process: 'flow', recipe: 'grid', recipes: 'grid', crafting: 'grid', bar: 'chart', line: 'chart', pie: 'chart', card: 'cards', list: 'list', checklist: 'list', todo: 'list', todos: 'list', packing: 'list', tasks: 'list', shopping: 'list', shopping_list: 'list', shoppinglist: 'list', items: 'list', timeline: 'timeline', events: 'timeline', table: 'table', tree: 'tree', mindmap: 'tree', drawing: 'scene', svg: 'scene', picture: 'scene', illustration: 'scene', sketch: 'scene', kpi: 'stats', kpis: 'stats', metrics: 'stats', numbers: 'stats', stat: 'stats', summary: 'stats', tiles: 'stats', progress: 'progress', meter: 'progress', meters: 'progress', budget: 'progress', budgets: 'progress', gauge: 'progress', gauges: 'progress', goal: 'progress', goals: 'progress', quota: 'progress', quotas: 'progress', cashflow: 'waterfall', cash_flow: 'waterfall', bridge: 'waterfall', balance: 'waterfall', split: 'breakdown', share: 'breakdown', shares: 'breakdown', allocation: 'breakdown', composition: 'breakdown', month: 'calendar', months: 'calendar', habits: 'calendar', habit: 'calendar', streak: 'calendar', streaks: 'calendar', heatcalendar: 'calendar', dates: 'calendar', comparison: 'compare', versus: 'compare', vs: 'compare', delta: 'compare', diff: 'compare', change: 'compare', changes: 'compare', decision: 'matrix', decision_matrix: 'matrix', decisionmatrix: 'matrix', comparison_table: 'matrix', proscons: 'matrix', pros_cons: 'matrix', pros_and_cons: 'matrix', scorecard: 'matrix', score_card: 'matrix', versus_table: 'matrix', heat: 'heatmap', heat_map: 'heatmap', heat_map_chart: 'heatmap', matrixmap: 'heatmap', grid_values: 'heatmap', intensity: 'heatmap' }
/** Aliases that make every row a checkbox (items without `checked` start unchecked). */
const CHECKLIST_ALIASES = new Set(['checklist', 'todo', 'todos', 'packing', 'tasks'])
/** Aliases whose rows are measured against something to reach. */
const GOAL_ALIASES = new Set(['goal', 'goals'])

type Ctx = { errors: VisualProblem[]; warnings: VisualProblem[] }
const warn = (c: Ctx, path: string, message: string) => void c.warnings.push({ path, message })
/** A warning that a size cap (LIMITS) left some of a valid spec out. */
const cap = (c: Ctx, path: string, message: string) => void c.warnings.push({ path, message, kind: 'info' })
const err = (c: Ctx, path: string, message: string) => void c.errors.push({ path, message })
const list = (v: unknown): unknown[] | undefined => (Array.isArray(v) ? v : undefined)
/** `arr` cut to `max`, with a warning when that left some out. */
function capped<T>(c: Ctx, path: string, arr: T[], max: number): T[] {
  if (arr.length <= max) return arr
  cap(c, path, `Only the first ${max} of ${arr.length} are shown`)
  return arr.slice(0, max)
}

function readFlow(o: Obj, c: Ctx, p: string): Visual | null {
  const nodes: FlowNode[] = []
  const byId = new Map<string, FlowNode>()
  const byLabel = new Map<string, FlowNode>()
  const add = (n: FlowNode) => {
    if (byId.has(n.id)) return byId.get(n.id)!
    if (nodes.length >= LIMITS.nodes) return null
    nodes.push(n)
    byId.set(n.id, n)
    if (n.label) byLabel.set(n.label.toLowerCase(), n)
    return n
  }
  const rawNodes = pick(o, 'nodes', 'steps', 'items', 'boxes')
  if (rawNodes !== undefined && !list(rawNodes) && !isObj(rawNodes)) err(c, `${p}nodes`, 'Should be a list of nodes')
  // `nodes` as an object: { "a": "Label", "b": { "label": ... } }.
  const entries: [string | null, unknown][] = list(rawNodes) ? (rawNodes as unknown[]).map((n) => [null, n]) : isObj(rawNodes) ? Object.entries(rawNodes) : []
  if (entries.length > LIMITS.nodes) cap(c, `${p}nodes`, `Only the first ${LIMITS.nodes} of ${entries.length} are shown`)
  entries.slice(0, LIMITS.nodes).forEach(([k, raw], i) => {
    const it = readItem(raw)
    if (!it) return warn(c, `${p}nodes[${k ?? i}]`, 'Empty node left out')
    const r = isObj(raw) ? raw : {}
    const id = text(pick(r, 'id', 'key')) ?? k ?? (typeof raw === 'string' ? raw.trim() : it.label || `n${i}`)
    if (!it.label) it.label = isObj(raw) && !it.icon && !it.emoji && !it.app ? id : it.label
    const shape = SHAPES[String(pick(r, 'shape', 'kind') ?? '').toLowerCase()] ?? 'box'
    const group = text(pick(r, 'group', 'parent', 'lane'))
    if (byId.has(id)) warn(c, `${p}nodes[${k ?? i}].id`, `"${id}" is used twice; the first one is kept`)
    add({ ...it, id, shape, ...(group ? { group } : {}) })
  })
  /** A node an edge names: by id, else by label, else a new node with that text. */
  const ref = (v: unknown, path: string): string | null => {
    if (isObj(v)) {
      const id = text(pick(v, 'id', 'key', 'label', 'name'))
      if (!id) return (err(c, path, 'An edge end needs a node id'), null)
      if (!byId.has(id)) add({ ...(readItem(v) ?? { label: id }), id, shape: 'box' })
      return id
    }
    const t = text(v)
    if (!t) return (err(c, path, 'Missing: which node this edge connects'), null)
    if (byId.has(t)) return t
    const found = byLabel.get(t.toLowerCase())
    if (found) return found.id
    const it = readItem(t) ?? { label: t }
    const made = add({ ...it, label: it.label || t, id: t, shape: 'box' })
    return made ? made.id : null
  }
  const rawEdges = pick(o, 'edges', 'links', 'connections', 'arrows')
  if (rawEdges !== undefined && !list(rawEdges)) err(c, `${p}edges`, 'Should be a list of edges')
  const edges: FlowEdge[] = []
  capped(c, `${p}edges`, list(rawEdges) ?? [], LIMITS.edges).forEach((raw, i) => {
    const path = `${p}edges[${i}]`
    let from: unknown, to: unknown, label: unknown, dashed = false
    if (typeof raw === 'string') {
      // "a -> b", "a --> b: label", "a -> b -> c" (a chain)
      const [chain, ...lab] = raw.split(/:(?![^\s])|\s:\s|\s\|\s/)
      const parts = chain.split(/\s*(?:-+>|=+>|→|⟶|\.+>)\s*/).filter((s) => s.trim())
      if (parts.length < 2) return err(c, path, `"${clip(raw, 40)}" is not an edge: write "a -> b"`)
      dashed = /\.+>|-{3,}>/.test(chain)
      for (let j = 0; j < parts.length - 1; j++) {
        const a = ref(parts[j].trim(), path)
        const b = ref(parts[j + 1].trim(), path)
        if (a && b) edges.push({ from: a, to: b, ...(j === parts.length - 2 && lab.length && lab.join(':').trim() ? { label: clip(lab.join(':').trim(), 60) } : {}), ...(dashed ? { dashed } : {}) })
      }
      return
    }
    if (Array.isArray(raw)) [from, to, label] = raw
    else if (isObj(raw)) {
      from = pick(raw, 'from', 'source', 'src', 'start', 'a')
      to = pick(raw, 'to', 'target', 'dst', 'end', 'b')
      label = pick(raw, 'label', 'text', 'name', 'when')
      dashed = raw.dashed === true || raw.style === 'dashed' || raw.style === 'dotted'
      if (from === undefined) return err(c, `${path}.from`, 'Missing: the node this edge starts at')
      if (to === undefined) return err(c, `${path}.to`, 'Missing: the node this edge goes to')
    } else return err(c, path, 'An edge is {"from": "a", "to": "b"}, ["a", "b"] or "a -> b"')
    // `to` may be a list: one edge to each.
    const targets = Array.isArray(to) ? to : [to]
    const a = ref(from, `${path}.from`)
    for (const t of targets) {
      const b = ref(t, `${path}.to`)
      const l = text(label)
      if (a && b) edges.push({ from: a, to: b, ...(l ? { label: clip(l, 60) } : {}), ...(dashed ? { dashed } : {}) })
    }
  })
  if (!nodes.length) {
    if (!c.errors.length) err(c, `${p}nodes`, 'A flow needs nodes or edges ("edges": ["a -> b"])')
    return null
  }
  // Groups: listed, or made from what nodes name.
  const groups: { id: string; label: string }[] = []
  const seen = new Set<string>()
  for (const [i, g] of (list(o.groups) ?? []).entries()) {
    const id = isObj(g) ? text(pick(g, 'id', 'key', 'label', 'name')) : text(g)
    if (!id) {
      warn(c, `${p}groups[${i}]`, 'A group needs an id')
      continue
    }
    if (seen.has(id)) continue
    seen.add(id)
    groups.push({ id, label: (isObj(g) ? text(pick(g, 'label', 'name', 'title')) : undefined) ?? id })
    // Groups that list their members: { "id": "g", "nodes": ["a", "b"] }
    if (isObj(g)) for (const m of list(pick(g, 'nodes', 'members', 'children')) ?? []) {
      const n = byId.get(String(m)) ?? byLabel.get(String(m).toLowerCase())
      if (n) n.group = id
    }
  }
  for (const n of nodes)
    if (n.group && !seen.has(n.group)) {
      seen.add(n.group)
      groups.push({ id: n.group, label: n.group })
    }
  return { type: 'flow', title: text(o.title), direction: direction(pick(o, 'direction', 'dir', 'layout', 'orientation'), 'down'), nodes, edges, groups }
}

function readGrid(o: Obj, c: Ctx, p: string): Grid | null {
  let rows: (VItem | null)[][] = []
  const pattern = list(o.pattern)
  const slots = pick(o, 'slots', 'grid', 'input', 'inputs', 'ingredients', 'cells')
  if (pattern) {
    const key = isObj(o.key) ? o.key : isObj(o.keys) ? o.keys : isObj(o.legend) ? o.legend : {}
    const items = new Map<string, VItem | null>()
    for (const [k, v] of Object.entries(key)) items.set(k, readItem(v))
    pattern.forEach((line, r) => {
      if (typeof line !== 'string') return err(c, `${p}pattern[${r}]`, 'Each pattern row is a string of letters')
      rows.push(
        [...line].map((ch, col) => {
          if (ch === ' ' || ch === '.' || ch === '_') return null
          if (!items.has(ch)) {
            warn(c, `${p}key`, `"${ch}" (pattern row ${r + 1}, column ${col + 1}) is not in the key`)
            return { label: ch }
          }
          return items.get(ch) ?? null
        }),
      )
    })
  } else if (list(slots)) {
    const arr = slots as unknown[]
    if (arr.some(Array.isArray)) rows = arr.map((r) => (Array.isArray(r) ? r.map(readItem) : [readItem(r)]))
    else {
      const items = arr.map(readItem)
      const cols = Math.max(1, Math.min(LIMITS.gridSide, Math.round(Number(o.cols ?? o.columns ?? o.width)) || (items.length <= 3 ? items.length : 3)))
      for (let i = 0; i < items.length; i += cols) rows.push(items.slice(i, i + cols))
    }
  } else if (slots !== undefined) {
    err(c, `${p}slots`, 'Should be a list of slots, or of rows of slots')
    return null
  }
  if (rows.length > LIMITS.gridSide) {
    cap(c, `${p}slots`, `Only the first ${LIMITS.gridSide} rows are shown`)
    rows = rows.slice(0, LIMITS.gridSide)
  }
  const cols = Math.min(LIMITS.gridSide, Math.max(0, ...rows.map((r) => r.length)))
  const resRaw = pick(o, 'result', 'results', 'output', 'outputs', 'makes', 'yields', 'produces')
  const result = (Array.isArray(resRaw) ? resRaw : resRaw === undefined ? [] : [resRaw]).slice(0, LIMITS.results).map(readItem).filter((x): x is VItem => !!x)
  if (!rows.length && !result.length) {
    err(c, `${p}slots`, 'A grid needs slots (or a pattern) or a result')
    return null
  }
  const flat: (VItem | null)[] = []
  for (const r of rows) for (let i = 0; i < cols; i++) flat.push(r[i] ?? null)
  const via = text(pick(o, 'via', 'station', 'using', 'with', 'action', 'method'))
  return { title: text(pick(o, 'title', 'name', 'label')), rows: rows.length, cols, slots: flat, ...(via ? { via: clip(via, 60) } : {}), result }
}

function readTree(v: unknown, c: Ctx, path: string, count: { n: number }, depth = 0): TreeNode | null {
  if (count.n >= LIMITS.treeNodes) return null
  if (depth > 30) return (cap(c, path, 'Nested too deeply; the rest is left out'), null)
  const it = readItem(v)
  if (!it) return null
  count.n++
  if (!it.label && isObj(v) && !it.icon && !it.emoji) it.label = '…'
  const kids = isObj(v) ? list(pick(v, 'children', 'items', 'nodes', 'kids')) ?? [] : []
  // { "label": "x", "children": { "a": [...], "b": "..." } } is left alone; only lists are read.
  return { ...it, children: kids.map((k, i) => readTree(k, c, `${path}.children[${i}]`, count, depth + 1)).filter((x): x is TreeNode => !!x) }
}

/** A number from a value that may be a string ("12", "3.5 kg", "1,200"). */
function num(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (typeof v === 'string') {
    const m = /^[^\d-+.]*([-+]?[\d,]*\.?\d+)/.exec(v.trim())
    const n = m ? Number(m[1].replace(/,/g, '')) : NaN
    return Number.isFinite(n) ? n : null
  }
  return null
}

/** num(), and also a sign before a currency symbol: "-€1,600", "€-12", "−5", "(40)". */
function amount(v: unknown): number | null {
  if (typeof v !== 'string') return num(v)
  const s = v.trim().replace(/[−–]/g, '-')
  const n = num(s.replace(/^[^\d.]*/, ''))
  return n !== null && (/^(?:[A-Z]{3}\s*)?[^\p{L}\d.]*-/u.test(s) || /^\([^()]*\)$/.test(s)) ? -n : n
}

/** A sum without the binary dust (0.1 + 0.2), so money adds up to the cent it says. */
export const undust = (n: number) => Math.round(n * 1e6) / 1e6 + 0
/** How far two sums may be apart before they differ: a cent of rounding. */
const CENT = 0.0101

type AmountRow = { it: VItem; raw: Obj; value: number | null; path: string }
/** The labelled amounts of a waterfall or a breakdown: objects, [label, value], "Label: value" or a map. */
function readAmounts(v: unknown, c: Ctx, path: string): AmountRow[] | null {
  const raw = isObj(v) ? Object.entries(v).map(([k, x]): Obj => (isObj(x) ? { label: k, ...x } : { label: k, value: x })) : list(v)
  if (!raw) return null
  const out: AmountRow[] = []
  raw.forEach((x, i) => {
    const at = `${path}[${i}]`
    const colon = typeof x === 'string' ? x.lastIndexOf(':') : -1
    const r: Obj | null = isObj(x) ? x : Array.isArray(x) ? { label: x[0], value: x[1] } : colon > 0 ? { label: (x as string).slice(0, colon), value: (x as string).slice(colon + 1) } : null
    // `amount` is the money here, not how many of the item there are.
    const it = r && readItem({ ...r, amount: undefined })
    if (!r || !it) return warn(c, at, 'A row is {"label": "...", "value": 900}; left out')
    if (!it.label) {
      it.label = `Item ${i + 1}`
      warn(c, `${at}.label`, `Missing label; called "${it.label}"`)
    }
    out.push({ it, raw: r, value: amount(pick(r, 'value', 'amount', 'delta', 'change')), path: at })
  })
  return out
}

const readUnit = (o: Obj) => {
  const u = text(pick(o, 'unit', 'units', 'suffix', 'currency', 'prefix'))
  return u ? clip(u, 12) : undefined
}

/** A loose true/false: booleans, 1/0 and words like yes/no or done/todo. */
function flagOf(v: unknown): boolean | undefined {
  if (typeof v === 'boolean') return v
  if (typeof v === 'number') return v === 1 ? true : v === 0 ? false : undefined
  if (typeof v === 'string') {
    const s = v.trim().toLowerCase()
    if (['true', 'yes', 'y', 'done', 'bought', 'got', 'x', '1'].includes(s)) return true
    if (['false', 'no', 'n', 'todo', 'open', 'pending', '0'].includes(s)) return false
  }
  return undefined
}

function readChart(o: Obj, c: Ctx, p: string): Visual | null {
  const kind = String(pick(o, 'chart', 'kind', 'style', 'mark') ?? (o.type === 'bar' || o.type === 'line' || o.type === 'pie' ? o.type : 'bar')).toLowerCase()
  const chart = kind.startsWith('line') || kind === 'area' ? 'line' : kind.startsWith('pie') || kind === 'donut' || kind === 'doughnut' ? 'pie' : 'bar'
  let labels: string[] = (list(pick(o, 'labels', 'categories', 'x_labels', 'xLabels')) ?? []).map((l) => text(l) ?? '')
  let series: Series[] = []
  const data = pick(o, 'data', 'values', 'points')
  const rawSeries = list(o.series)
  if (rawSeries) {
    rawSeries.forEach((s, i) => {
      if (isObj(s)) {
        const vals = pick(s, 'values', 'data', 'points', 'y')
        if (isObj(vals)) {
          if (!labels.length) labels = Object.keys(vals)
          series.push({ name: text(pick(s, 'name', 'label', 'title')) ?? `Series ${i + 1}`, values: labels.map((l) => num((vals as Obj)[l])) })
        } else if (list(vals)) {
          const arr = vals as unknown[]
          // [{label, value}] inside a series.
          if (arr.every(isObj)) {
            if (!labels.length) labels = arr.map((d) => text(pick(d as Obj, 'label', 'x', 'name', 'key')) ?? '')
            series.push({ name: text(pick(s, 'name', 'label')) ?? `Series ${i + 1}`, values: arr.map((d) => num(pick(d as Obj, 'value', 'y', 'v', 'count'))) })
          } else series.push({ name: text(pick(s, 'name', 'label', 'title')) ?? `Series ${i + 1}`, values: arr.map(num) })
        } else err(c, `${p}series[${i}].values`, 'Missing: the numbers of this series')
      } else if (list(s)) series.push({ name: `Series ${i + 1}`, values: (s as unknown[]).map(num) })
      else err(c, `${p}series[${i}]`, 'A series is {"name": "...", "values": [1, 2, 3]}')
    })
  } else if (list(data)) {
    const arr = data as unknown[]
    if (arr.every((d) => isObj(d))) {
      const objs = arr as Obj[]
      labels = objs.map((d) => text(pick(d, 'label', 'name', 'x', 'key', 'category')) ?? '')
      // Several value fields in each row ({label, apples, pears}) make one series each.
      const valueKeys = Object.keys(objs[0] ?? {}).filter((k) => !['label', 'name', 'x', 'key', 'category'].includes(k) && objs.some((d) => num(d[k]) !== null))
      const keys = valueKeys.includes('value') ? ['value'] : valueKeys.length ? valueKeys : ['value']
      series = keys.map((k) => ({ name: k === 'value' || k === 'y' ? (text(o.name) ?? '') : k, values: objs.map((d) => num(d[k])) }))
    } else if (arr.every((d) => Array.isArray(d))) {
      labels = arr.map((d) => text((d as unknown[])[0]) ?? '')
      series = [{ name: text(o.name) ?? '', values: arr.map((d) => num((d as unknown[])[1])) }]
    } else series = [{ name: text(o.name) ?? '', values: arr.map(num) }]
  } else if (isObj(data)) {
    labels = Object.keys(data)
    series = [{ name: text(o.name) ?? '', values: labels.map((l) => num(data[l])) }]
  } else {
    if (!c.errors.length) err(c, `${p}series`, 'A chart needs numbers: "data": [{"label": "A", "value": 3}] or "labels" with "series"')
    return null
  }
  series = capped(c, `${p}series`, series, LIMITS.series)
  const n = Math.min(LIMITS.points, Math.max(labels.length, ...series.map((s) => s.values.length)))
  if (labels.length > n || series.some((s) => s.values.length > LIMITS.points)) cap(c, `${p}data`, `Only the first ${n} values are shown`)
  labels = Array.from({ length: n }, (_, i) => clip(labels[i] || String(i + 1), 40))
  series = series.map((s) => ({ name: clip(s.name, 40), values: Array.from({ length: n }, (_, i) => s.values[i] ?? null) }))
  series.forEach((s, i) => s.values.some((v) => v === null) && warn(c, `${p}series[${i}]`, 'Some values are not numbers and are left out'))
  if (!n || series.every((s) => s.values.every((v) => v === null))) {
    err(c, `${p}data`, 'The chart has no numbers to draw')
    return null
  }
  if (chart === 'pie' && series.length > 1) warn(c, `${p}series`, 'A pie shows one series; only the first is drawn')
  if (chart === 'pie' && series[0].values.some((v) => v !== null && v < 0)) warn(c, `${p}data`, 'A pie cannot show negative values; they are left out')
  const unit = text(pick(o, 'unit', 'units', 'suffix'))
  const x = text(pick(o, 'x', 'xLabel', 'x_label', 'xAxis'))
  const y = text(pick(o, 'y', 'yLabel', 'y_label', 'yAxis'))
  return { type: 'chart', title: text(o.title), chart, labels, series, ...(unit ? { unit: clip(unit, 12) } : {}), ...(x ? { x } : {}), ...(y ? { y } : {}) }
}

const STAT_GOOD: Record<string, Stat['good']> = {
  up: 'up', higher: 'up', rise: 'up', rising: 'up', increase: 'up', increasing: 'up', more: 'up', positive: 'up', gain: 'up', '↑': 'up', '▲': 'up', '+': 'up',
  down: 'down', lower: 'down', fall: 'down', falling: 'down', decrease: 'down', decreasing: 'down', less: 'down', drop: 'down', negative: 'down', loss: 'down', inverted: 'down', invert: 'down', reverse: 'down', reversed: 'down', '↓': 'down', '▼': 'down', '-': 'down',
  none: 'none', neutral: 'none', flat: 'none', unknown: 'none', off: 'none',
}

/** A tile's number with its optional prefix and unit: 1128, "€", "" -> "€1,128"; 14, "", "days" -> "14 days". */
function formatStatNumber(n: number, prefix?: string, unit?: string): string {
  // A currency prefix or unit formats as money everywhere else does (withUnit): "€1,128.50".
  if (prefix && !unit && /^\p{Sc}+$/u.test(prefix)) return withUnit(n, prefix)
  if (unit && !prefix && /^\p{Sc}+$/u.test(unit)) return withUnit(n, unit)
  const s = Math.abs(n) >= 1000 ? n.toLocaleString('en-US', { maximumFractionDigits: 2 }) : String(Math.round(n * 100) / 100)
  const pre = prefix ? (/^\p{L}+$/u.test(prefix) ? `${prefix} ` : prefix) : ''
  const u = unit ? (/^[%‰°]/.test(unit) || /^[\p{L}]/u.test(unit) ? `${/^[%‰°]/.test(unit) ? '' : ' '}${unit}` : unit) : ''
  return `${pre}${s}${u}`
}

/** A change as text + direction: 12 -> "12%" up, "+12%" -> "12%" up, "down 3%" -> "3%" down. */
function readChange(v: unknown): { text: string; dir?: 'up' | 'down' } | null {
  if (v === undefined || v === null) return null
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return null
    const abs = Math.abs(v).toLocaleString('en-US', { maximumFractionDigits: 2 })
    return { text: `${abs}%`, ...(v > 0 ? { dir: 'up' as const } : v < 0 ? { dir: 'down' as const } : {}) }
  }
  if (typeof v !== 'string') return null
  let rest = v.trim()
  if (!rest) return null
  let dir: 'up' | 'down' | undefined
  // Leading signs, arrows and words: "+12%", "▲ 12%", "down 3%".
  for (let k = 0; k < 4; k++) {
    const m = /^([+▲↑△]|[-−▼↓▽])\s*/.exec(rest)
    if (!m) break
    dir ??= /[+▲↑△]/.test(m[1]) ? 'up' : 'down'
    rest = rest.slice(m[0].length)
  }
  for (let k = 0; k < 2; k++) {
    const m = /^(up|higher|rise|rising|increase|increasing|gain|down|lower|fall|falling|decrease|decreasing|drop|loss)\b[\s:]*/i.exec(rest)
    if (!m) break
    dir ??= /^(up|higher|rise|rising|increase|increasing|gain)$/i.test(m[1]) ? 'up' : 'down'
    rest = rest.slice(m[0].length)
  }
  // Trailing arrows or words: "12% up", "12% ▲".
  for (let k = 0; k < 2; k++) {
    const m = /\s*([▲↑△]|[▼↓▽]|\b(?:up|higher|rise|rising|increase|gain|down|lower|fall|falling|decrease|drop|loss))\s*$/i.exec(rest)
    if (!m) break
    dir ??= /[▲↑△]|^(up|higher|rise|rising|increase|gain)$/i.test(m[1]) ? 'up' : 'down'
    rest = rest.slice(0, m.index).trim()
  }
  rest = rest.trim()
  if (!rest) return null
  if (/^[\d.,]+$/.test(rest)) rest = `${rest}%`
  return { text: clip(rest, 24), ...(dir ? { dir } : {}) }
}

/** A sparkline's numbers: a list (or map) of at least two numbers. */
function readTrend(v: unknown, c: Ctx, path: string): number[] | undefined {
  if (v === undefined || v === null) return undefined
  const arr = list(v) ?? (isObj(v) ? Object.values(v) : undefined)
  if (!arr) return (warn(c, path, 'Trend should be a list of numbers; left out'), undefined)
  const vals = arr.map((x) => (isObj(x) ? num(pick(x, 'value', 'y', 'v', 'count')) : num(x)))
  const nums = vals.filter((x): x is number => x !== null)
  if (nums.length !== vals.length) warn(c, path, 'Some trend values are not numbers and are left out')
  if (nums.length < 2) return (warn(c, path, 'A sparkline needs at least two numbers; left out'), undefined)
  if (nums.length > LIMITS.trend) {
    cap(c, path, `Only the first ${LIMITS.trend} points of the sparkline are shown`)
    return nums.slice(0, LIMITS.trend)
  }
  return nums
}

function readStats(o: Obj, c: Ctx, p: string): Visual | null {
  const raw = pick(o, 'stats', 'items', 'tiles', 'metrics', 'data', 'kpis', 'numbers', 'figures')
  if (raw === undefined) return (err(c, `${p}stats`, 'Stats need a list of tiles: "stats": [{"label": "Spent", "value": "€192.27"}]'), null)
  if (!isObj(raw) && !list(raw)) return (err(c, `${p}stats`, 'Stats should be a list of tiles (or a map of label to value)'), null)
  const entries: [string | undefined, unknown][] = isObj(raw) ? Object.entries(raw) : (raw as unknown[]).map((x) => [undefined, x])
  if (entries.length > LIMITS.stats) cap(c, `${p}stats`, `Only the first ${LIMITS.stats} of ${entries.length} tiles are shown`)
  const allPrefix = text(pick(o, 'prefix', 'pre', 'symbol'))
  const allUnit = text(pick(o, 'unit', 'units', 'suffix'))
  const stats: Stat[] = []
  entries.slice(0, LIMITS.stats).forEach(([key, rawTile], i) => {
    const path = `${p}stats[${i}]`
    let r: Obj = {}
    let labelRaw: unknown = key
    let valueRaw: unknown
    if (isObj(rawTile)) {
      r = rawTile
      labelRaw = pick(r, 'label', 'name', 'title', 'metric', 'stat', 'key') ?? key
      valueRaw = pick(r, 'value', 'val', 'amount', 'number', 'figure', 'total')
    } else {
      valueRaw = rawTile
      if (key === undefined && typeof rawTile === 'string') {
        const colon = rawTile.indexOf(':')
        if (colon > 0 && colon < rawTile.length - 1) {
          labelRaw = rawTile.slice(0, colon)
          valueRaw = rawTile.slice(colon + 1)
        } else labelRaw = undefined
      }
    }
    const label = clip(text(labelRaw) ?? '', 60)
    let value = ''
    if (typeof valueRaw === 'number' && Number.isFinite(valueRaw)) {
      const prefix = text(pick(r, 'prefix', 'pre', 'symbol')) ?? allPrefix
      const unit = text(pick(r, 'unit', 'units', 'suffix')) ?? allUnit
      value = formatStatNumber(valueRaw, prefix, unit)
    } else if (typeof valueRaw === 'boolean') value = valueRaw ? 'Yes' : 'No'
    else {
      const t = text(valueRaw)
      if (t !== undefined) value = clip(t, 60)
    }
    if (!value) {
      if (!label) warn(c, path, 'Empty tile left out')
      else warn(c, `${path}.value`, 'Missing: the value')
      return
    }
    const rawChange = pick(r, 'change', 'delta', 'diff', 'difference', 'pct', 'percent', 'percentage')
    let change: ReturnType<typeof readChange> = null
    if (rawChange !== undefined) {
      change = readChange(rawChange)
      if (!change) warn(c, `${path}.change`, 'Change should be a number or text like "+12%"; left out')
    }
    let good: Stat['good'] = 'up'
    const rawGood = pick(r, 'good', 'goodDirection', 'good_direction', 'better', 'desirable')
    const invert = pick(r, 'invert', 'inverted', 'reverse', 'reversed')
    if (rawGood !== undefined) {
      const k = typeof rawGood === 'string' ? rawGood.trim().toLowerCase() : typeof rawGood === 'boolean' ? (rawGood ? 'up' : 'down') : ''
      const mapped = STAT_GOOD[k]
      if (mapped) good = mapped
      else warn(c, `${path}.good`, 'good should be "up" or "down"; "up" is used')
    } else if (invert === true || invert === 'true' || invert === 'yes' || invert === 1) good = 'down'
    const trend = readTrend(pick(r, 'trend', 'spark', 'sparkline', 'history', 'series', 'values', 'points'), c, `${path}.trend`)
    const note = text(pick(r, 'note', 'notes', 'sub', 'subtitle', 'caption', 'detail', 'description', 'footer'))
    stats.push({
      label,
      value,
      ...(change ? { change: change.text, ...(change.dir ? { dir: change.dir } : {}) } : {}),
      good,
      ...(trend ? { trend } : {}),
      ...(note ? { note: clip(note, 120) } : {}),
    })
  })
  if (!stats.length) {
    if (!c.errors.length) err(c, `${p}stats`, 'Stats need at least one tile with a value')
    return null
  }
  return { type: 'stats', title: text(o.title), stats }
}

function readProgress(o: Obj, c: Ctx, p: string, goals = false): Visual | null {
  const raw = list(pick(o, 'items', 'data', 'entries', 'rows', 'goals', 'budgets'))
  if (!raw) return (err(c, `${p}items`, 'Progress needs "items": [{"label": "Entertainment", "value": 81.99, "max": 125}]'), null)
  let unit = text(pick(o, 'unit', 'units', 'suffix'))
  let percent = false
  const rawGood = pick(o, 'good', 'better', 'goodDirection')
  const good = typeof rawGood === 'string' ? GOOD_DIRS[rawGood.trim().toLowerCase()] : undefined
  if (rawGood !== undefined && !good) warn(c, `${p}good`, 'Use "good": "up" when the max is a goal to reach, "down" when it is a limit')
  const allGoals = good ? good === 'up' : goals || o.goals !== undefined
  const items: ProgressRow[] = []
  for (const [i, x] of capped(c, `${p}items`, raw, LIMITS.items).entries()) {
    const path = `${p}items[${i}]`
    if (!isObj(x)) {
      warn(c, path, 'A progress row is {"label": "...", "value": 81.99, "max": 125}; left out')
      continue
    }
    const it = readItem(x)
    if (!it) {
      warn(c, path, 'Empty progress row left out')
      continue
    }
    const pct = num(pick(x, 'percent', 'percentage'))
    const isPct = pct !== null || x.percent === true || x.isPercent === true
    let value = num(pick(x, 'value', 'spent', 'used', 'current', 'done', 'progress', 'filled'))
    if (value === null && pct !== null) value = pct
    if (value === null) {
      warn(c, path, 'Needs a number: "value" (or "percent"); left out')
      continue
    }
    const rawMax = pick(x, 'max', 'limit', 'budget', 'goal', 'target', 'total')
    let max = num(rawMax)
    if (max === null) {
      if (isPct || (rawMax === undefined && value >= 0 && value <= 100)) {
        max = 100
        percent = true
      } else {
        warn(c, path, 'Needs a "max" to measure against; left out')
        continue
      }
    }
    if (max <= 0) {
      warn(c, path, '"max" must be above zero; left out')
      continue
    }
    if (value < 0) warn(c, path, 'A negative value is shown as zero')
    const goal = allGoals || (good === undefined && pick(x, 'max', 'limit', 'budget') === undefined && pick(x, 'goal', 'target') !== undefined)
    items.push({ ...it, value: Math.max(0, value), max, ...(goal ? { goal } : {}) })
  }
  if (!items.length) {
    if (!c.errors.length) err(c, `${p}items`, 'The progress list has no rows with a value')
    return null
  }
  if (percent && !unit) unit = '%'
  const t = pick(o, 'total', 'showTotal', 'grandTotal')
  // Rows that all share one max are parts of it (or the same limit again): adding that max up says nothing.
  const total = t === true || t === 'true' ? true : t === false || t === 'false' ? false : items.length >= 2 && unit !== '%' && items.some((it) => it.max !== items[0].max)
  return { type: 'progress', title: text(o.title), ...(unit ? { unit: clip(unit, 12) } : {}), items, total }
}

const OUT_WORDS = /^(out|outgoing|expenses?|costs?|debit|spend|spent|minus)$/i

function readWaterfall(o: Obj, c: Ctx, p: string): Visual | null {
  const unit = readUnit(o)
  const rawItems = pick(o, 'items', 'rows', 'steps', 'changes', 'flows', 'entries', 'data')
  const amounts = rawItems === undefined ? null : readAmounts(rawItems, c, `${p}items`)
  if (!amounts) return (err(c, `${p}items`, 'A waterfall needs "items": [{"label": "Salary", "value": 3000}, {"label": "Bills", "value": -1600}]'), null)
  /** The start or end balance: a number, {label, value}, or only words for its label. */
  const anchor = (raw: unknown, name: string, key: string): VItem & { value: number | null } => {
    if (raw === undefined) return { label: name, value: null }
    const value = isObj(raw) ? amount(pick(raw, 'value', 'amount', 'balance')) : amount(raw)
    const it = isObj(raw) ? readItem({ ...raw, amount: undefined }) : null
    const label = it?.label || (typeof raw === 'string' && value === null ? text(raw) : undefined) || name
    if (value === null && (key === 'start' || label === name)) warn(c, `${p}${key}`, `Should be a number or {"label": "${name}", "value": 400}; ${key === 'end' ? 'worked out from the items' : 'left out'}`)
    return { ...it, label, value: value === null ? null : undust(value) }
  }
  const start = anchor(pick(o, 'start', 'opening', 'from', 'begin'), 'Start', 'start')
  const end = anchor(pick(o, 'end', 'closing', 'to', 'final', 'result'), 'End', 'end')
  let balance = start.value ?? 0
  const rows: WaterfallRow[] = start.value === null ? [] : [{ ...start, kind: 'start', value: balance, balance }]
  let changes = 0
  let folded = 0
  let more = 0
  for (const { it, raw, value: given, path } of amounts) {
    if (flagOf(raw.subtotal) === true || flagOf(raw.total) === true) {
      if (given !== null && Math.abs(given - balance) > CENT) warn(c, path, `The subtotal says ${withUnit(given, unit)}, but the rows before it add up to ${withUnit(balance, unit)}; that is shown`)
      if (changes < LIMITS.waterfall) rows.push({ ...it, kind: 'subtotal', value: balance, balance })
      continue
    }
    const inn = amount(raw.in)
    const out = amount(raw.out)
    const word = text(pick(raw, 'type', 'kind', 'direction', 'flow'))
    let value = given ?? (inn !== null || out !== null ? Math.abs(inn ?? 0) - Math.abs(out ?? 0) : null)
    if (value === null) {
      warn(c, path, 'Needs a number: "value" (below zero for money out); left out')
      continue
    }
    if (word && OUT_WORDS.test(word)) value = -Math.abs(value)
    value = undust(value)
    balance = undust(balance + value)
    if (++changes > LIMITS.waterfall) {
      folded = undust(folded + value)
      more++
    } else rows.push({ ...it, kind: 'change', value, balance })
  }
  if (!changes) {
    if (!c.errors.length) err(c, `${p}items`, 'The waterfall has no items with a number')
    return null
  }
  if (more) {
    cap(c, `${p}items`, `Only the first ${LIMITS.waterfall} of ${changes} are shown; the others are added together`)
    rows.push({ label: `${more} more`, kind: 'change', value: folded, balance })
  }
  const last = end.value ?? balance
  const gap = undust(last - balance)
  if (Math.abs(gap) > CENT) {
    warn(c, `${p}end`, `The items add up to ${withUnit(balance, unit)}, but "end" says ${withUnit(last, unit)}; the difference is shown as "Unaccounted" (money out needs a minus)`)
    rows.push({ label: 'Unaccounted', kind: 'gap', value: gap, balance: last })
  }
  rows.push({ ...end, kind: 'end', value: last, balance: last })
  return { type: 'waterfall', title: text(o.title), ...(unit ? { unit } : {}), rows }
}

function readBreakdown(o: Obj, c: Ctx, p: string): Visual | null {
  let unit = readUnit(o)
  const rawItems = pick(o, 'items', 'parts', 'rows', 'segments', 'slices', 'categories', 'entries', 'data')
  const amounts = rawItems === undefined ? null : readAmounts(rawItems, c, `${p}items`)
  if (!amounts) return (err(c, `${p}items`, 'A breakdown needs "items": [{"label": "Rent", "value": 900}]'), null)
  const rawTotal = pick(o, 'total', 'whole', 'of', 'max')
  let total = typeof rawTotal === 'boolean' ? null : amount(isObj(rawTotal) ? pick(rawTotal, 'value', 'amount') : rawTotal)
  if (rawTotal !== undefined && typeof rawTotal !== 'boolean' && (total === null || total <= 0)) {
    warn(c, `${p}total`, 'Should be a number above zero; the parts added up are used')
    total = null
  }
  const items: BreakdownPart[] = []
  let sum = 0
  let folded = 0
  let more = 0
  for (const { it, raw, value: given, path } of amounts) {
    let value = given
    const pct = amount(pick(raw, 'percent', 'percentage', 'pct'))
    if (value === null && pct !== null) {
      if (total !== null && unit !== '%') value = (pct / 100) * total
      else {
        value = pct
        unit ??= '%'
      }
    }
    if (value === null || value < 0) {
      warn(c, path, value === null ? 'Needs a number: "value"; left out' : 'A part cannot be below zero; left out (a "waterfall" shows money in and out)')
      continue
    }
    value = undust(value)
    sum = undust(sum + value)
    if (items.length >= LIMITS.breakdown) {
      folded = undust(folded + value)
      more++
    } else items.push({ ...it, value })
  }
  if (!items.length || (sum <= 0 && total === null)) {
    if (!c.errors.length) err(c, `${p}items`, 'The breakdown has no parts above zero')
    return null
  }
  if (more) {
    cap(c, `${p}items`, `Only the first ${LIMITS.breakdown} of ${items.length + more} are shown; the others are added together`)
    items.push({ label: `${more} more`, value: folded })
  }
  total = undust(total ?? (unit === '%' ? Math.max(100, sum) : sum))
  const left = undust(total - sum)
  const rest = pick(o, 'rest', 'left', 'remainder', 'restLabel')
  const label = text(isObj(rest) ? pick(rest, 'label', 'name') : rest)
  return {
    type: 'breakdown',
    title: text(o.title),
    ...(unit ? { unit } : {}),
    total,
    sum,
    items,
    // A name for the rest, unless the model gave its amount there (which is worked out here).
    ...(left > CENT ? { rest: { label: label && amount(label) === null ? label : 'Left', value: left } } : left < -CENT ? { over: -left } : {}),
  }
}

function readHeatmap(o: Obj, c: Ctx, p: string): Visual | null {
  const labelOf = (v: unknown, fallback: string): string => {
    if (isObj(v)) return clip(text(pick(v, 'label', 'name', 'id', 'key', 'title')) ?? fallback, 40)
    return clip(text(v) ?? fallback, 40)
  }
  const labelsOf = (raw: unknown, what: string, fallback: string): string[] => {
    if (raw === undefined) return []
    if (Array.isArray(raw)) return raw.map((x, i) => labelOf(x, `${fallback} ${i + 1}`))
    if (isObj(raw)) return Object.keys(raw).map((k, i) => labelOf(k, `${fallback} ${i + 1}`))
    warn(c, `${p}${what}`, 'Should be a list of labels; left out')
    return []
  }
  let rows = labelsOf(pick(o, 'rows', 'y', 'yLabels', 'y_labels', 'ylabels', 'rowLabels', 'row_labels', 'rowlabels'), 'rows', 'Row')
  let columns = labelsOf(pick(o, 'columns', 'cols', 'x', 'xLabels', 'x_labels', 'xlabels', 'colLabels', 'col_labels', 'collabels'), 'columns', 'Column')
  const rawVals = pick(o, 'values', 'data', 'matrix', 'cells', 'numbers', 'scores', 'table')
  if (rawVals === undefined) {
    err(c, `${p}values`, 'A heatmap needs "values": [[12, 0], [0, 25]] with "rows" and "columns"')
    return null
  }
  let bad = 0
  const cellNum = (v: unknown): number | null => {
    if (v === null || v === undefined) return null
    let x: unknown = v
    if (isObj(v)) x = pick(v, 'value', 'v', 'val', 'amount', 'n', 'count', 'score')
    if (x === null || x === undefined) return null
    if (typeof x === 'string') {
      const s = x.trim().toLowerCase()
      if (s === '' || s === '-' || s === '–' || s === '.' || s === 'null' || s === 'n/a' || s === 'na') return null
    }
    const n = num(x)
    if (n === null) {
      bad++
      return null
    }
    return n
  }
  let grid: (number | null)[][] = []
  const ensureRow = (raw: unknown): number => {
    const label = labelOf(raw, '')
    if (!label) return -1
    const key = label.trim().toLowerCase()
    const found = rows.findIndex((r) => r.trim().toLowerCase() === key)
    if (found >= 0) return found
    if (rows.length >= LIMITS.heatmapRows) return -1
    rows.push(label)
    return rows.length - 1
  }
  const ensureCol = (raw: unknown): number => {
    const label = labelOf(raw, '')
    if (!label) return -1
    const key = label.trim().toLowerCase()
    const found = columns.findIndex((col) => col.trim().toLowerCase() === key)
    if (found >= 0) return found
    if (columns.length >= LIMITS.heatmapCols) return -1
    columns.push(label)
    return columns.length - 1
  }
  const tripleArrays =
    Array.isArray(rawVals) &&
    rawVals.length > 0 &&
    rawVals.every((r) => Array.isArray(r) && r.length === 3 && num(r[0]) === null && num(r[1]) === null) &&
    !(rows.length && columns.length && rawVals.length === rows.length && rawVals.every((r) => Array.isArray(r) && r.length === columns.length))
  const tripleObjects = Array.isArray(rawVals) && rawVals.length > 0 && rawVals.every(isObj)
  if (tripleObjects || tripleArrays) {
    const entries: { row: unknown; col: unknown; val: unknown }[] = tripleObjects
      ? (rawVals as Obj[]).map((t) => ({
          row: pick(t, 'row', 'r', 'y', 'rowLabel', 'row_label', 'rowlabel', 'name', 'label'),
          col: pick(t, 'column', 'col', 'c', 'x', 'columnLabel', 'column_label', 'columnlabel', 'column'),
          val: pick(t, 'value', 'v', 'val', 'amount', 'count', 'n', 'score'),
        }))
      : (rawVals as unknown[][]).map((t) => ({ row: t[0], col: t[1], val: t[2] }))
    const cells = new Map<number, Map<number, number | null>>()
    let badTriples = 0
    entries.forEach((e, i) => {
      const ri = ensureRow(e.row)
      const ci = ensureCol(e.col)
      if (ri < 0 || ci < 0) {
        if (badTriples++ < 3) warn(c, `${p}values[${i}]`, 'A cell needs a row, a column and a value')
        return
      }
      let line = cells.get(ri)
      if (!line) cells.set(ri, (line = new Map()))
      line.set(ci, cellNum(e.val))
    })
    grid = rows.map((_, ri) => columns.map((_, ci) => cells.get(ri)?.get(ci) ?? null))
  } else if (Array.isArray(rawVals) && !isObj(rawVals[0]) && rawVals.every((v) => !Array.isArray(v) && !isObj(v))) {
    // A flat list of numbers: reshape it into rows × columns.
    const nums = rawVals.map(cellNum)
    if (!columns.length && rows.length) {
      const nc = Math.max(1, Math.ceil(nums.length / rows.length))
      columns = Array.from({ length: nc }, (_, i) => `Column ${i + 1}`)
    } else if (!columns.length) columns = nums.length <= LIMITS.heatmapCols ? nums.map((_, i) => `Column ${i + 1}`) : []
    if (!columns.length) {
      err(c, `${p}values`, 'A heatmap of numbers needs "columns" (or rows of values)')
      return null
    }
    if (!rows.length) rows = Array.from({ length: Math.ceil(nums.length / columns.length) }, (_, i) => `Row ${i + 1}`)
    grid = rows.map((_, ri) => columns.map((_, ci) => nums[ri * columns.length + ci] ?? null))
  } else if (Array.isArray(rawVals)) {
    const matrix = rawVals.map((r) => (Array.isArray(r) ? r : [r]))
    if (!rows.length) rows = matrix.map((_, i) => `Row ${i + 1}`)
    if (!columns.length) columns = Array.from({ length: Math.max(0, ...matrix.map((r) => r.length)) }, (_, i) => `Column ${i + 1}`)
    if (matrix.length > rows.length) warn(c, `${p}rows`, `Only ${rows.length} row labels for ${matrix.length} rows of values; the rest are left out`)
    if (matrix.some((r) => r.length > columns.length)) warn(c, `${p}columns`, `Only ${columns.length} column labels for the widest row of values; the rest are left out`)
    grid = rows.map((_, ri) => columns.map((_, ci) => cellNum(matrix[ri]?.[ci])))
  } else if (isObj(rawVals) && Object.values(rawVals).some(isObj)) {
    // { "Groceries": { "Mon": 12, "Tue": 0 }, "Dining": { "Mon": 0, "Tue": 25 } }
    const entries = Object.entries(rawVals).filter(([, v]) => isObj(v)) as [string, Obj][]
    const lookup = new Map(entries.map(([k, v]) => [k.trim().toLowerCase(), v]))
    let rowKeys: string[] = []
    if (!rows.length) {
      rowKeys = entries.map(([k]) => k)
      rows = rowKeys.map((k) => clip(k, 40))
    } else rowKeys = rows.map((r) => entries.find(([k]) => k.trim().toLowerCase() === r.trim().toLowerCase())?.[0] ?? r)
    let colKeys: string[] = []
    if (!columns.length) {
      for (const [, inner] of entries) for (const k of Object.keys(inner)) if (!colKeys.some((x) => x.trim().toLowerCase() === k.trim().toLowerCase())) colKeys.push(k)
      columns = colKeys.map((k) => clip(k, 40))
    } else colKeys = columns.map((col) => {
      for (const [, inner] of entries) for (const k of Object.keys(inner)) if (k.trim().toLowerCase() === col.trim().toLowerCase()) return k
      return col
    })
    grid = rows.map((_, ri) => {
      const inner = lookup.get((rowKeys[ri] ?? '').trim().toLowerCase()) ?? (isObj(rawVals[rowKeys[ri]]) ? (rawVals[rowKeys[ri]] as Obj) : undefined)
      if (!inner) return columns.map(() => null)
      const keys = new Map(Object.keys(inner).map((k) => [k.trim().toLowerCase(), k]))
      return columns.map((_, ci) => {
        const k = keys.get((colKeys[ci] ?? '').trim().toLowerCase()) ?? colKeys[ci]
        return k === undefined ? null : cellNum(inner[k])
      })
    })
  } else if (isObj(rawVals) && Object.values(rawVals).some(Array.isArray)) {
    const entries = Object.entries(rawVals).filter(([, v]) => Array.isArray(v)) as [string, unknown[]][]
    if (!rows.length) rows = entries.map(([k]) => clip(k, 40))
    if (!columns.length) columns = Array.from({ length: Math.max(0, ...entries.map(([, v]) => v.length)) }, (_, i) => `Column ${i + 1}`)
    const lookup = new Map(entries.map(([k, v]) => [k.trim().toLowerCase(), v]))
    grid = rows.map((r, ri) => {
      const arr = lookup.get(r.trim().toLowerCase()) ?? entries[ri]?.[1] ?? []
      return columns.map((_, ci) => cellNum(arr[ci]))
    })
  } else {
    err(c, `${p}values`, 'A heatmap needs numbers: rows of values, an object of objects or a list of {row, column, value}')
    return null
  }
  if (bad) warn(c, `${p}values`, `${bad} value${bad === 1 ? '' : 's'} could not be read as numbers and are left out`)
  if (!rows.length || !columns.length || grid.length === 0) {
    if (!c.errors.length) err(c, `${p}values`, 'The heatmap has no numbers to draw')
    return null
  }
  if (rows.length > LIMITS.heatmapRows) {
    cap(c, `${p}rows`, `Only the first ${LIMITS.heatmapRows} rows are shown`)
    rows = rows.slice(0, LIMITS.heatmapRows)
    grid = grid.slice(0, LIMITS.heatmapRows)
  }
  if (columns.length > LIMITS.heatmapCols) {
    cap(c, `${p}columns`, `Only the first ${LIMITS.heatmapCols} columns are shown`)
    columns = columns.slice(0, LIMITS.heatmapCols)
    grid = grid.map((r) => r.slice(0, LIMITS.heatmapCols))
  }
  grid = grid.map((r) => Array.from({ length: columns.length }, (_, i) => r[i] ?? null))
  if (!grid.some((r) => r.some((v) => v !== null))) {
    err(c, `${p}values`, 'The heatmap has no numbers to draw')
    return null
  }
  const rawScale = pick(o, 'scale', 'colorScale', 'color_scale', 'colorscale', 'palette', 'mode')
  const scaleText = String(rawScale ?? 'sequential').trim().toLowerCase()
  const DIVERGING = new Set(['diverging', 'div', 'divergent', 'diverging_scale', 'signed', 'rdbu', 'redgreen', 'greenred', 'red_green', 'green_red', 'red-green', 'green-red', 'balance', 'balanced', 'bipolar', 'positive_negative'])
  const SEQUENTIAL = new Set(['sequential', 'seq', 'linear', 'mono', 'monochrome', 'blues', 'reds', 'greens', 'viridis', 'heat', 'single', 'accent', 'absolute', 'one', 'default'])
  let scale: Heatmap['scale'] = DIVERGING.has(scaleText) || scaleText.startsWith('div') ? 'diverging' : 'sequential'
  if (rawScale !== undefined && !scaleText.startsWith('div') && !DIVERGING.has(scaleText) && !SEQUENTIAL.has(scaleText)) {
    warn(c, `${p}scale`, `Unknown scale "${clip(scaleText, 20)}"; using sequential`)
    scale = 'sequential'
  }
  let mid: number | undefined
  if (scale === 'diverging') {
    const m = pick(o, 'mid', 'center', 'centre', 'midpoint', 'zero')
    const n = num(m)
    if (n !== null) mid = n
    else if (typeof m === 'string' && /^(mid|middle|mean|avg|average|median|auto)$/i.test(m.trim())) {
      const ns = grid.flat().filter((x): x is number => x !== null)
      if (ns.length) mid = (Math.min(...ns) + Math.max(...ns)) / 2
    }
  }
  const unit = text(pick(o, 'unit', 'units', 'suffix'))
  return { type: 'heatmap', title: text(pick(o, 'title', 'name', 'label')), rows, columns, values: grid, ...(unit ? { unit: clip(unit, 12) } : {}), scale, ...(mid !== undefined ? { mid } : {}) }
}

function readScene(o: Obj, c: Ctx, p: string): Visual | null {
  const raw = pick(o, 'svg', 'drawing', 'markup', 'content', 'code')
  const src = typeof raw === 'string' ? raw : Array.isArray(raw) && raw.every((l) => typeof l === 'string') ? raw.join('\n') : undefined
  if (src === undefined || !src.trim()) return (err(c, `${p}svg`, raw === undefined ? 'Missing: the drawing, as "svg": "<svg viewBox=\'0 0 400 200\'>...</svg>"' : 'Should be the drawing as one string of SVG'), null)
  const n = (v: unknown) => {
    const x = typeof v === 'number' ? v : typeof v === 'string' ? parseFloat(v) : NaN
    return Number.isFinite(x) && x > 0 ? x : undefined
  }
  const vbRaw = pick(o, 'viewBox', 'viewbox', 'view_box')
  const viewBox = Array.isArray(vbRaw) ? vbRaw.join(' ') : typeof vbRaw === 'string' ? vbRaw : undefined
  const icons: IconPlacement[] = []
  ;(list(o.icons) ?? []).forEach((ic, i) => {
    if (!isObj(ic)) return warn(c, `${p}icons[${i}]`, 'An icon is {"icon": "slug", "x": 10, "y": 10, "size": 32}')
    const named = pick(ic, 'icon', 'image', 'slug', 'name')
    // A found picture (image:<id>) goes by its whole reference, an icon by its slug.
    const found = typeof named === 'string' ? imageRef(named) : undefined
    const slug = found ? `image:${found}` : typeof named === 'string' ? iconSlug(named) : undefined
    const x = Number(ic.x)
    const y = Number(ic.y)
    if (!slug || !Number.isFinite(x) || !Number.isFinite(y)) return warn(c, `${p}icons[${i}]`, 'An icon needs a slug, "x" and "y"; left out')
    const size = n(ic.size) ?? 32
    icons.push({ slug, x, y, width: n(ic.width) ?? size, height: n(ic.height) ?? n(ic.width) ?? size })
  })
  const r = sanitizeSvg(src, { width: n(o.width), height: n(o.height), viewBox, icons })
  for (const m of r.warnings) warn(c, `${p}svg`, m)
  if (!r.ok) return (err(c, `${p}svg`, r.message), null)
  const caption = text(pick(o, 'caption', 'note', 'description', 'subtitle'))
  return { type: 'scene', title: text(o.title), ...(caption ? { caption: clip(caption, 400) } : {}), scene: r.scene }
}

// --- calendars -----------------------------------------------------------------------------------

type MonthRef = { year: number; month: number }
type DayFields = Omit<CalendarDay, 'date'>
const MONTH_LABELS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const CALENDAR_HUES = ['accent', 'red', 'orange', 'yellow', 'green', 'cyan', 'blue', 'magenta'] as const
const pad2 = (n: number) => String(n).padStart(2, '0')
const isoOf = (y: number, m: number, d: number) => `${y}-${pad2(m + 1)}-${pad2(d)}`
const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate()

/** A month name (full or a 3+ letter start, "sept" included) as 0-11, or null. */
function monthNumber(word: string): number | null {
  const w = word.trim().toLowerCase().replace(/\.$/, '')
  if (w.length < 3) return null
  const i = MONTH_LABELS.findIndex((n) => n.toLowerCase().startsWith(w))
  return i >= 0 ? i : null
}

/** "2026-12", "December 2026", "Dec 2026", "12/2026" or 12 (with a fallback year). */
function parseMonth(v: unknown, fallbackYear?: number): MonthRef | null {
  if (typeof v === 'number' && Number.isFinite(v)) {
    const m = Math.trunc(v)
    return m >= 1 && m <= 12 ? { year: fallbackYear ?? new Date().getFullYear(), month: m - 1 } : null
  }
  if (typeof v !== 'string') return null
  const s = v.trim()
  if (!s) return null
  let m = /^(\d{4})[-/.](\d{1,2})(?:[-/.]\d{1,2})?$/.exec(s)
  if (m) {
    const mo = Number(m[2]) - 1
    return mo >= 0 && mo <= 11 ? { year: Number(m[1]), month: mo } : null
  }
  m = /^(\d{1,2})[-/.](\d{4})$/.exec(s)
  if (m) {
    const mo = Number(m[1]) - 1
    return mo >= 0 && mo <= 11 ? { year: Number(m[2]), month: mo } : null
  }
  m = /^([A-Za-z]+)\.?,?\s+(\d{4})$/.exec(s)
  if (m) {
    const mo = monthNumber(m[1])
    if (mo !== null) return { year: Number(m[2]), month: mo }
  }
  m = /^(\d{4})\s+([A-Za-z]+)$/.exec(s)
  if (m) {
    const mo = monthNumber(m[2])
    if (mo !== null) return { year: Number(m[1]), month: mo }
  }
  const mo = monthNumber(s)
  if (mo !== null && fallbackYear) return { year: fallbackYear, month: mo }
  return null
}

/** A day key as a date and day: "2026-12-03", "3" (in ctx), "Dec 3", "3 Dec 2026", "12-03". */
function parseDayKey(raw: unknown, ctx: MonthRef | null, fallbackYear?: number): { ref: MonthRef; day: number } | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const day = Math.trunc(raw)
    return ctx && day >= 1 && day <= daysInMonth(ctx.year, ctx.month) ? { ref: ctx, day } : null
  }
  if (typeof raw !== 'string') return null
  const s = raw.trim()
  if (!s) return null
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s].*)?$/.exec(s)
  if (m) {
    const year = Number(m[1])
    const month = Number(m[2]) - 1
    const day = Number(m[3])
    return month >= 0 && month <= 11 && day >= 1 && day <= daysInMonth(year, month) ? { ref: { year, month }, day } : null
  }
  m = /^(\d{1,2})[-/.](\d{1,2})$/.exec(s)
  if (m) {
    const month = Number(m[1]) - 1
    const day = Number(m[2])
    const year = ctx?.year ?? fallbackYear ?? new Date().getFullYear()
    return month >= 0 && month <= 11 && day >= 1 && day <= daysInMonth(year, month) ? { ref: { year, month }, day } : null
  }
  m = /^(\d{1,2})$/.exec(s)
  if (m) {
    const day = Number(m[1])
    return ctx && day >= 1 && day <= daysInMonth(ctx.year, ctx.month) ? { ref: ctx, day } : null
  }
  m = /^([A-Za-z]+)\.?\s+(\d{1,2})(?:,?\s+(\d{4}))?$/.exec(s)
  if (m) {
    const month = monthNumber(m[1])
    if (month === null) return null
    const day = Number(m[2])
    const year = m[3] ? Number(m[3]) : ctx?.year ?? fallbackYear ?? new Date().getFullYear()
    return day >= 1 && day <= daysInMonth(year, month) ? { ref: { year, month }, day } : null
  }
  m = /^(\d{1,2})\s+([A-Za-z]+)\.?(?:,?\s+(\d{4}))?$/.exec(s)
  if (m) {
    const month = monthNumber(m[2])
    if (month === null) return null
    const day = Number(m[1])
    const year = m[3] ? Number(m[3]) : ctx?.year ?? fallbackYear ?? new Date().getFullYear()
    return day >= 1 && day <= daysInMonth(year, month) ? { ref: { year, month }, day } : null
  }
  return null
}

/** A theme colour name (red, orange, yellow, green, cyan, blue, magenta, accent), or null. */
function hueName(v: unknown): CalendarHue | null {
  if (typeof v !== 'string') return null
  const s = v.trim().toLowerCase().replace(/^var\(--([a-z-]+)\)$/, '$1').replace(/^--/, '')
  const aliases: Record<string, CalendarHue> = { grey: 'accent', gray: 'accent', neutral: 'accent', amber: 'orange', teal: 'cyan', indigo: 'blue', purple: 'magenta', violet: 'magenta', pink: 'magenta' }
  return (CALENDAR_HUES as readonly string[]).includes(s) ? (s as CalendarHue) : aliases[s] ?? null
}

/** A day's value from a bare value: number, "42.5", "€42.5", true/false, "✓" or a label. */
function readDayScalar(v: unknown): DayFields | null {
  if (typeof v === 'number') return Number.isFinite(v) ? { value: v } : null
  if (typeof v === 'boolean') return v ? { mark: '✓' } : null
  if (typeof v !== 'string') return null
  const s = v.trim()
  if (!s) return null
  if (/^[-+]?\s*(?:[$€£¥]\s*)?[\d.,]+(?:\s*(?:[$€£¥%]|[A-Za-z]{1,6}))?$/.test(s)) {
    const n = num(s)
    if (n !== null) return { value: n }
  }
  if (s.length <= 3 || /^\p{Extended_Pictographic}/u.test(s) || /^(done|yes|x|✓|✔|•|·|●|○|×|✗)$/i.test(s)) return { mark: clip(s, 16) }
  return { label: clip(s) }
}

/** A day object's fields (value, mark, label, colour). */
function readCalendarDayFields(raw: Obj, c: Ctx, path: string): DayFields | null {
  const out: DayFields = {}
  const valRaw = pick(raw, 'value', 'amount', 'spend', 'spent', 'cost', 'total', 'count', 'number', 'n', 'v', 'minutes', 'hours', 'steps', 'score')
  if (valRaw !== undefined) {
    const n = num(valRaw)
    if (n !== null) out.value = n
    else warn(c, `${path}.value`, 'Not a number; left out')
  }
  const markRaw = pick(raw, 'mark', 'symbol', 'tick', 'emoji', 'icon', 'status')
  if (markRaw !== undefined) {
    if (typeof markRaw === 'boolean') {
      if (markRaw) out.mark = '✓'
    } else if (typeof markRaw === 'number') {
      if (out.value === undefined && num(markRaw) !== null) out.value = num(markRaw)!
    } else {
      const m = text(markRaw)
      if (m) out.mark = clip(m, 16)
    }
  }
  const done = pick(raw, 'done', 'checked', 'completed', 'complete')
  if (out.mark === undefined && (done === true || done === 'true' || done === 'yes')) out.mark = '✓'
  const labelRaw = pick(raw, 'label', 'note', 'text', 'name', 'title', 'desc', 'description', 'event', 'reason')
  if (labelRaw !== undefined) {
    const l = text(labelRaw)
    if (l) out.label = l
  }
  const colRaw = pick(raw, 'color', 'colour', 'hue', 'tone')
  if (colRaw !== undefined) {
    const col = hueName(colRaw)
    if (col) out.color = col
    else if (typeof colRaw === 'string' && colRaw.trim()) warn(c, `${path}.color`, `Unknown colour "${clip(colRaw, 20)}"; using the accent colour`)
  }
  return Object.keys(out).length ? out : null
}

type RawDayEntry = { dateKey: unknown; fields: DayFields }

/** The days of one month (or the top-level days): an object keyed by date, or a list. */
function readCalendarDaysRaw(raw: unknown, c: Ctx, path: string): RawDayEntry[] {
  const out: RawDayEntry[] = []
  if (isObj(raw)) {
    for (const [k, v] of Object.entries(raw)) {
      const at = `${path}.${k}`
      if (isObj(v)) {
        const date = pick(v, 'date', 'day', 'when', 'on', 'd')
        const fields = readCalendarDayFields(v, c, at)
        if (fields) out.push({ dateKey: date !== undefined ? date : k, fields })
      } else {
        const fields = readDayScalar(v)
        if (fields) out.push({ dateKey: k, fields })
      }
    }
  } else if (Array.isArray(raw)) {
    raw.forEach((v, i) => {
      const at = `${path}[${i}]`
      if (typeof v === 'string' || typeof v === 'number') {
        out.push({ dateKey: v, fields: { mark: '✓' } })
      } else if (isObj(v)) {
        const date = pick(v, 'date', 'day', 'when', 'on', 'd')
        if (date === undefined) return warn(c, at, 'A day needs a "date"; left out')
        const fields = readCalendarDayFields(v, c, at)
        if (fields) out.push({ dateKey: date, fields })
      } else warn(c, at, 'A day is a date string or {"date": "...", "value": 3}; left out')
    })
  } else if (raw !== undefined) warn(c, path, 'Days should be an object keyed by date, or a list')
  return out
}

/** The first full date in a days collection, to infer the month from. */
function firstDayRef(raw: unknown): MonthRef | null {
  const check = (k: unknown, v: unknown): MonthRef | null => {
    for (const x of [k, isObj(v) ? pick(v, 'date', 'day', 'when', 'on', 'd') : undefined]) {
      if (typeof x !== 'string') continue
      const m = /^(\d{4})[-/.](\d{1,2})[-/.]\d{1,2}/.exec(x.trim())
      if (m) {
        const mo = Number(m[2]) - 1
        if (mo >= 0 && mo <= 11) return { year: Number(m[1]), month: mo }
      }
    }
    return null
  }
  if (isObj(raw)) {
    for (const [k, v] of Object.entries(raw)) {
      const r = check(k, v)
      if (r) return r
    }
  } else if (Array.isArray(raw)) {
    for (const v of raw) {
      const r = check(v, v)
      if (r) return r
    }
  }
  return null
}

function readCalendar(o: Obj, c: Ctx, p: string): Visual | null {
  const curYear = new Date().getFullYear()
  const yearField = num(pick(o, 'year'))
  const baseMonth = parseMonth(pick(o, 'month', 'for', 'period'), yearField ?? curYear)
  const topDays = pick(o, 'days', 'dates', 'data', 'entries', 'log', 'logs')
  type MonthEntry = { ref: MonthRef; title?: string; daysRaw?: unknown; path: string }
  const entries: MonthEntry[] = []
  const monthsRaw = pick(o, 'months')
  if (Array.isArray(monthsRaw)) {
    monthsRaw.forEach((m, i) => {
      const at = `${p}months[${i}]`
      if (typeof m === 'string' || typeof m === 'number') {
        const ref = parseMonth(m, yearField ?? curYear)
        if (!ref) return warn(c, at, `"${clip(String(m), 20)}" is not a month like "2026-12"; left out`)
        entries.push({ ref, path: `${at}.days` })
      } else if (isObj(m)) {
        const rawMonth = pick(m, 'month', 'm', 'when', 'date', 'for', 'period')
        let ref = rawMonth !== undefined ? parseMonth(rawMonth, yearField ?? curYear) : null
        const rawTitle = text(pick(m, 'title', 'name', 'label'))
        if (!ref && rawTitle) ref = parseMonth(rawTitle, yearField ?? curYear)
        if (!ref) ref = baseMonth
        if (!ref) return warn(c, at, 'A month needs "month": "2026-12"; left out')
        const daysRaw = pick(m, 'days', 'dates', 'data', 'entries', 'log', 'logs')
        entries.push({ ref, title: rawTitle && rawTitle !== rawMonth ? rawTitle : undefined, daysRaw, path: `${at}.days` })
      } else warn(c, at, 'A month is "2026-12" or {"month": "2026-12", "days": {...}}; left out')
    })
  } else if (isObj(monthsRaw)) {
    for (const [k, v] of Object.entries(monthsRaw)) {
      const ref = parseMonth(k, yearField ?? curYear)
      if (!ref) {
        warn(c, `${p}months`, `"${clip(k, 20)}" is not a month like "2026-12"; left out`)
        continue
      }
      const daysRaw = isObj(v) ? pick(v, 'days', 'dates', 'data', 'entries', 'log', 'logs') ?? v : v
      entries.push({ ref, title: isObj(v) ? text(v.title) : undefined, daysRaw, path: `${p}months.${k}` })
    }
  } else if (monthsRaw !== undefined) warn(c, `${p}months`, 'Should be a list of months')
  else if (baseMonth) entries.push({ ref: baseMonth, path: `${p}days` })
  if (entries.length > LIMITS.calendarMonths) cap(c, `${p}months`, `Only the first ${LIMITS.calendarMonths} months are shown`)
  const rawEntries = entries.slice(0, LIMITS.calendarMonths)

  const months: CalendarMonth[] = []
  const byKey = new Map<string, CalendarMonth>()
  const daysByKey = new Map<string, Map<string, CalendarDay>>()
  let warnedMonths = false
  let warnedDays = false
  const keyOf = (r: MonthRef) => `${r.year}-${pad2(r.month + 1)}`
  const ensure = (r: MonthRef, title?: string): CalendarMonth | null => {
    const key = keyOf(r)
    let m = byKey.get(key)
    if (m) {
      if (title && !m.title) m.title = title
      return m
    }
    if (months.length >= LIMITS.calendarMonths) {
      if (!warnedMonths) cap(c, `${p}months`, `Only the first ${LIMITS.calendarMonths} months are shown`)
      warnedMonths = true
      return null
    }
    m = { year: r.year, month: r.month, days: [], ...(title ? { title } : {}) }
    byKey.set(key, m)
    months.push(m)
    return m
  }
  const addDay = (r: MonthRef, day: number, fields: DayFields, path: string) => {
    if (!ensure(r)) return
    const key = keyOf(r)
    let byDate = daysByKey.get(key)
    if (!byDate) daysByKey.set(key, (byDate = new Map()))
    const iso = isoOf(r.year, r.month, day)
    if (!byDate.has(iso) && [...daysByKey.values()].reduce((n, m) => n + m.size, 0) >= LIMITS.calendarDays) {
      if (!warnedDays) cap(c, path, `Only the first ${LIMITS.calendarDays} days are shown`)
      warnedDays = true
      return
    }
    const prev = byDate.get(iso)
    byDate.set(iso, prev ? { ...prev, ...fields, date: iso } : { date: iso, ...fields })
  }
  const place = (r: RawDayEntry, ctx: MonthRef | null, path: string) => {
    const parsed = parseDayKey(r.dateKey, ctx, yearField ?? undefined)
    if (!parsed) return warn(c, path, `"${clip(String(r.dateKey), 24)}" is not a date in this month; left out`)
    addDay(parsed.ref, parsed.day, r.fields, path)
  }

  for (const e of rawEntries) {
    ensure(e.ref, e.title)
    for (const d of readCalendarDaysRaw(e.daysRaw, c, e.path)) place(d, e.ref, e.path)
  }
  const inferred = baseMonth ?? rawEntries[0]?.ref ?? firstDayRef(topDays) ?? null
  const topCtx = inferred ?? { year: curYear, month: new Date().getMonth() }
  if (topDays !== undefined) {
    const list = readCalendarDaysRaw(topDays, c, `${p}days`)
    if (!inferred && list.length) warn(c, `${p}month`, `No month given; using ${MONTH_LABELS[topCtx.month]} ${topCtx.year}`)
    for (const d of list) place(d, topCtx, `${p}days`)
  }

  const shown = months
    .map((m) => ({ ...m, days: [...(daysByKey.get(keyOf(m))?.values() ?? [])].sort((a, b) => a.date.localeCompare(b.date)) }))
    .filter((m) => m.days.length > 0)
  if (!shown.length) {
    if (!c.errors.length) err(c, `${p}days`, 'A calendar needs marked days, e.g. "days": {"2026-12-03": {"value": 42.5, "label": "Groceries"}}')
    return null
  }
  if (!rawEntries.length) shown.sort((a, b) => a.year - b.year || a.month - b.month)

  const wsRaw = pick(o, 'weekStart', 'week_start', 'weekstart', 'firstDay', 'first_day', 'startDay')
  let weekStart: 0 | 1 = 1
  if (typeof wsRaw === 'number') weekStart = wsRaw === 0 ? 0 : 1
  else if (typeof wsRaw === 'string') {
    const s = wsRaw.trim().toLowerCase()
    if (s === '0' || s.startsWith('sun')) weekStart = 0
    else if (s === '1' || s.startsWith('mon')) weekStart = 1
    else warn(c, `${p}weekStart`, `"${clip(s, 12)}" is not Sunday or Monday; using Monday`)
  }
  const unit = text(pick(o, 'unit', 'units', 'suffix'))
  return { type: 'calendar', title: text(o.title), weekStart, ...(unit ? { unit: clip(unit, 12) } : {}), months: shown }
}

/** A list row's picture: image:<id>, icon:<slug>, app:<id> or an emoji. */
function pictureOf(r: Obj): VItem | undefined {
  const it: VItem = { label: '' }
  for (const k of ['icon', 'image', 'img', 'picture', 'photo', 'thumbnail']) {
    const v = r[k]
    if (typeof v === 'string' && v.trim()) iconInto(it, v)
  }
  const emoji = text(r.emoji)
  if (emoji) it.emoji = emoji
  return it.image || it.icon || it.app || it.emoji ? it : undefined
}

/** Label → value rows from an object, a list of pairs, a list of {label, value} or "Label: value" strings. */
function readFields(v: unknown): [string, string][] {
  const out: [string, string][] = []
  const add = (k: unknown, val: unknown) => {
    const label = text(k)
    const value = typeof val === 'boolean' ? (val ? 'Yes' : 'No') : text(val)
    if (label && value && out.length < LIMITS.fields) out.push([clip(label, 40), value])
  }
  if (isObj(v)) for (const [k, val] of Object.entries(v)) add(k, val)
  else if (Array.isArray(v))
    for (const f of v) {
      if (Array.isArray(f)) add(f[0], f[1])
      else if (isObj(f)) add(pick(f, 'label', 'name', 'key'), pick(f, 'value', 'text', 'val'))
      else if (typeof f === 'string' && /^[^:]{1,40}:\s*\S/.test(f)) add(f.slice(0, f.indexOf(':')), f.slice(f.indexOf(':') + 1))
    }
  return out
}

/** A rating number without a trailing ".0": "4.5", "8". */
export const fmtRating = (n: number) => String(Math.round(n * 100) / 100)
/** A rating as text: "★★★★½ 4.5/5" for out of 5, "8/10" otherwise. */
export function ratingText(r: Rating): string {
  if (r.max === 5) {
    const rounded = Math.round(r.value * 2) / 2
    const full = Math.min(5, Math.floor(rounded))
    const half = rounded - full === 0.5 && full < 5
    return `${'★'.repeat(full)}${half ? '½' : ''} ${fmtRating(r.value)}/${fmtRating(r.max)}`
  }
  return `${fmtRating(r.value)}/${fmtRating(r.max)}`
}

/** A rating string ("4/5", "8/10", "4.5 out of 5", "4.5") as value and max, or null. */
function parseRatingString(raw: string): { value: number; max: number } | null {
  const s = raw.trim()
  if (!s) return null
  const m = /^([+-]?\d*\.?\d+)\s*(?:\/|out of|of)\s*([+-]?\d*\.?\d+)$/i.exec(s)
  if (m) {
    const value = Number(m[1])
    const max = Number(m[2])
    return Number.isFinite(value) && Number.isFinite(max) ? { value, max: max } : null
  }
  const n = num(s)
  return n === null ? null : { value: n, max: 5 }
}

/** Reads an item's rating (number, "8/10", or {value, max}); clamps out-of-range with a warning. */
function readRating(raw: unknown, c: Ctx, path: string): Rating | undefined {
  if (raw === undefined || raw === null) return undefined
  let value: number | null = null
  let max: number | null = 5
  if (typeof raw === 'number') value = Number.isFinite(raw) ? raw : null
  else if (typeof raw === 'string') {
    const parsed = parseRatingString(raw)
    if (parsed) {
      value = parsed.value
      max = parsed.max
    }
  } else if (isObj(raw)) {
    const rawValue = pick(raw, 'value', 'score', 'rating', 'stars', 'points', 'v')
    const rawMax = pick(raw, 'max', 'outOf', 'out_of', 'total', 'of', 'scale')
    if (typeof rawValue === 'string' && /[\/]|out of/i.test(rawValue)) {
      const parsed = parseRatingString(rawValue)
      if (parsed) {
        value = parsed.value
        max = parsed.max
      }
    } else if (rawValue !== undefined) value = num(rawValue)
    if (rawMax !== undefined) max = num(rawMax)
  }
  if (value === null || !Number.isFinite(value)) {
    warn(c, `${path}.rating`, 'A rating should be a number out of 5, "4/5", "8/10" or {"value": 8, "max": 10}; left out')
    return undefined
  }
  if (max === null || !Number.isFinite(max) || max <= 0) {
    warn(c, `${path}.rating`, "A rating's max should be a positive number; left out")
    return undefined
  }
  const clamped = Math.max(0, Math.min(max, value))
  if (clamped !== value) warn(c, `${path}.rating`, `Rating ${fmtRating(value)} is outside 0–${fmtRating(max)}; clamped to ${fmtRating(clamped)}`)
  return { value: clamped, max }
}

function readList(o: Obj, c: Ctx, p: string, checklist = false): Visual | null {
  const raw = pick(o, 'items', 'products', 'entries', 'cards', 'rows', 'list')
  const rawGroups = pick(o, 'groups', 'sections')
  if (raw === undefined && rawGroups === undefined) return (err(c, `${p}items`, 'A list needs "items": [{"title": "...", "image": "image:<id>", "text": "..."}]'), null)
  const entries: { raw: unknown; path: string; group?: string }[] = []
  if (raw !== undefined) {
    if (!list(raw)) return (err(c, `${p}items`, 'Should be a list of items'), null)
    ;(raw as unknown[]).forEach((x, i) => entries.push({ raw: x, path: `${p}items[${i}]` }))
  }
  const addGroup = (title: string | undefined, arr: unknown[], path: string) => {
    arr.forEach((x, i) => entries.push({ raw: x, path: `${path}[${i}]`, ...(title ? { group: title } : {}) }))
  }
  if (rawGroups !== undefined) {
    if (Array.isArray(rawGroups))
      rawGroups.forEach((g, gi) => {
        if (!isObj(g)) return warn(c, `${p}groups[${gi}]`, 'A group is {"title": "...", "items": [...]}')
        const title = text(pick(g, 'title', 'name', 'label', 'group'))
        const arr = list(pick(g, 'items', 'entries', 'products', 'rows', 'list'))
        if (!arr) return warn(c, `${p}groups[${gi}]`, 'A group needs "items": [...]')
        addGroup(title, arr, `${p}groups[${gi}].items`)
      })
    else if (isObj(rawGroups))
      for (const [title, arr] of Object.entries(rawGroups)) {
        const groupItems = list(arr) ?? (isObj(arr) ? list(pick(arr, 'items', 'entries', 'products', 'list')) : undefined)
        if (groupItems) addGroup(clip(title), groupItems, `${p}groups.${title}`)
        else warn(c, `${p}groups`, `The group "${clip(title, 30)}" needs a list of items`)
      }
    else warn(c, `${p}groups`, 'Should be a list of groups')
  }
  if (!entries.length) return (err(c, `${p}items`, 'The list has no items'), null)
  const items = capped(c, `${p}items`, entries, LIMITS.items)
    .map(({ raw: x, path, group: containerGroup }): ListRow | null => {
      if (typeof x === 'string' || typeof x === 'number') {
        const it = readItem(x)
        if (!it) return null
        const { label, count, ...pic } = it
        const has = pic.image || pic.icon || pic.app || pic.emoji
        return { title: count !== undefined && count !== 1 ? `${count}× ${label}` : label, ...(has ? { picture: { ...pic, label } } : {}), fields: [], tags: [], ...(checklist ? { checked: false } : {}), ...(containerGroup ? { group: containerGroup } : {}) }
      }
      if (!isObj(x)) return (warn(c, path, 'An item is {"title": "...", "text": "..."}; left out'), null)
      const title = text(pick(x, 'title', 'label', 'name', 'item', 'product')) ?? ''
      const picture = pictureOf(x)
      const body = text(pick(x, 'text', 'subtitle', 'description', 'desc', 'summary', 'body'))
      const fields = readFields(pick(x, 'fields', 'details', 'attributes', 'props', 'properties', 'info'))
      // Common fields written on the item itself.
      for (const [k, name] of [['quantity', 'Quantity'], ['qty', 'Quantity'], ['price', 'Price'], ['where', 'Where'], ['store', 'Store'], ['shop', 'Shop']] as const)
        if (x[k] !== undefined && !fields.some(([l]) => l.toLowerCase() === name.toLowerCase())) fields.push(...readFields({ [name]: x[k] }))
      const note = text(pick(x, 'note', 'notes', 'tip', 'comment'))
      const checkedRaw = pick(x, 'checked', 'done', 'bought', 'got')
      let checked = flagOf(checkedRaw)
      if (checkedRaw !== undefined && checked === undefined) {
        warn(c, `${path}.checked`, 'Should be true or false; read as not done')
        checked = false
      }
      if (checked === undefined && checklist) checked = false
      const group = text(pick(x, 'group', 'section', 'category')) ?? containerGroup
      const value = text(pick(x, 'value', 'badge'))
      const tags = (list(x.tags) ?? []).map((t) => text(t)).filter((t): t is string => !!t).slice(0, 8)
      const rating = readRating(pick(x, 'rating', 'stars', 'score'), c, path)
      if (!title && !body && !picture && !fields.length && !rating) return (warn(c, path, 'Empty item left out'), null)
      return { title, ...(picture ? { picture: { ...picture, label: title } } : {}), ...(body ? { text: body } : {}), fields, ...(note ? { note } : {}), ...(checked !== undefined ? { checked } : {}), ...(value ? { value: clip(value, 30) } : {}), ...(group ? { group: clip(group, 60) } : {}), ...(rating ? { rating } : {}), tags }
    })
    .filter((x): x is ListRow => !!x)
  if (!items.length) return (err(c, `${p}items`, 'The list has no items'), null)
  // Keep each group's items together, in the order the groups first appear.
  const order: string[] = []
  const buckets = new Map<string, ListRow[]>()
  for (const r of items) {
    const key = r.group ?? ''
    if (!buckets.has(key)) {
      buckets.set(key, [])
      order.push(key)
    }
    buckets.get(key)!.push(r)
  }
  const grouped = order.flatMap((k) => buckets.get(k)!)
  const numbered = pick(o, 'numbered', 'numbers', 'ordered')
  const hideDone = flagOf(pick(o, 'hideDone', 'hide_done', 'hideCompleted', 'collapseDone')) === true
  return { type: 'list', title: text(o.title), numbered: numbered === undefined ? true : numbered !== false && numbered !== 'false', items: grouped, ...(hideDone ? { hideDone: true } : {}) }
}

// --- status board --------------------------------------------------------------------------------

const STATE_ALIASES: Record<string, StatusState> = {
  ok: 'ok', up: 'ok', green: 'ok', healthy: 'ok', pass: 'ok', passed: 'ok', done: 'ok', yes: 'ok', true: 'ok', good: 'ok', online: 'ok', active: 'ok', success: 'ok', succeeded: 'ok', running: 'ok', available: 'ok', '✓': 'ok', '✔': 'ok', '✅': 'ok',
  warn: 'warn', warning: 'warn', yellow: 'warn', degraded: 'warn', slow: 'warn', partial: 'warn', attention: 'warn', amber: 'warn', minor: 'warn', issue: 'warn', '⚠': 'warn', '!': 'warn',
  down: 'down', fail: 'down', failed: 'down', error: 'down', red: 'down', critical: 'down', false: 'down', no: 'down', offline: 'down', outage: 'down', dead: 'down', fatal: 'down', stopped: 'down', unhealthy: 'down', broken: 'down', unavailable: 'down', '✗': 'down', '✕': 'down', '✖': 'down', '✘': 'down', '❌': 'down', x: 'down',
  info: 'info', information: 'info', blue: 'info', notice: 'info', note: 'info', i: 'info', 'ℹ': 'info',
  off: 'off', unknown: 'off', muted: 'off', grey: 'off', gray: 'off', disabled: 'off', inactive: 'off', idle: 'off', none: 'off', 'n/a': 'off', na: 'off', skipped: 'off', hidden: 'off', paused: 'off', '-': 'off', '–': 'off', '—': 'off', '?': 'off', '○': 'off', null: 'off',
  pending: 'pending', loading: 'pending', starting: 'pending', waiting: 'pending', queued: 'pending', in_progress: 'pending', 'in-progress': 'pending', 'in progress': 'pending', syncing: 'pending', updating: 'pending', restarting: 'pending', busy: 'pending', '~': 'pending', '…': 'pending', '...': 'pending', '⏳': 'pending',
}

/** A state's word as the models write it (ok, warning, up, degraded, false, ✓...), or undefined. */
function readState(v: unknown): StatusState | undefined {
  if (typeof v === 'boolean') return v ? 'ok' : 'down'
  if (typeof v !== 'string') return undefined
  const s = v.trim().toLowerCase().replace(/\uFE0F/g, '')
  return s ? STATE_ALIASES[s] : undefined
}

function readStatusRow(raw: unknown, group: string | undefined, c: Ctx, path: string): StatusRow | null {
  if (typeof raw === 'string') {
    let s = raw.trim()
    if (!s) return null
    let state: StatusState | undefined
    // "✓ Backups", "ok: Backups", "down - VPN"
    const lead = /^([^\s:]{1,12})(?:\s*[:—–-]\s*|\s+)(.+)$/.exec(s)
    if (lead) {
      const st = readState(lead[1])
      if (st) {
        state = st
        s = lead[2].trim()
      }
    }
    const it = readItem(s)
    if (!it) return null
    return { ...it, state: state ?? 'off', ...(group ? { group } : {}) }
  }
  if (!isObj(raw)) {
    warn(c, path, 'A status row is {"label": "Backups", "state": "ok", "note": "..."}; left out')
    return null
  }
  const explicitLabel = pick(raw, 'label', 'name', 'title', 'item', 'service', 'host')
  // "text" is a note on a status row, not the label readItem would take it for.
  const it = readItem(explicitLabel !== undefined ? raw : { ...raw, text: undefined }) ?? { label: '' }
  const note = text(pick(raw, 'note', 'detail', 'text', 'message', 'description', 'desc', 'subtitle')) ?? it.note
  const rawState = pick(raw, 'state', 'status', 'health', 'level', 'value', 'result')
  let state = readState(rawState)
  if (state === undefined) {
    if (typeof raw.ok === 'boolean') state = raw.ok ? 'ok' : 'down'
    else if (typeof raw.up === 'boolean') state = raw.up ? 'ok' : 'down'
    else if (typeof raw.down === 'boolean') state = raw.down ? 'down' : 'ok'
  }
  if (state === undefined && rawState !== undefined && text(rawState))
    warn(c, `${path}.state`, `State "${clip(String(rawState), 20)}" is not one of ok, warn, down, info, off or pending; shown as unknown`)
  const row: StatusRow = { ...it, state: state ?? 'off' }
  if (note) row.note = note
  else delete row.note
  const rowGroup = text(pick(raw, 'group', 'section', 'category')) ?? group
  if (rowGroup) row.group = rowGroup
  if (!row.label && !row.icon && !row.emoji && !row.image && !row.app) {
    if (row.note) {
      row.label = row.note
      delete row.note
    } else {
      warn(c, path, 'Empty status row left out')
      return null
    }
  }
  return row
}

const STATUS_LIST_KEYS = ['items', 'rows', 'entries', 'health', 'statuses', 'services', 'monitor', 'uptime', 'state', 'checks', 'list'] as const
const GROUP_ITEM_KEYS = ['items', 'rows', 'entries', 'health', 'statuses', 'services', 'monitor', 'uptime', 'state', 'checks', 'list', 'members', 'children'] as const

function readStatus(o: Obj, c: Ctx, p: string): Visual | null {
  const items: StatusRow[] = []
  const groups: { id: string; label: string }[] = []
  const seenGroups = new Set<string>()
  let capped = false
  const addGroup = (id: string, label?: string): string => {
    const key = clip(id.trim(), 60)
    if (!key) return ''
    if (!seenGroups.has(key)) {
      seenGroups.add(key)
      groups.push({ id: key, label: clip((label ?? key).trim() || key, 60) })
    }
    return key
  }
  const defaultGroup = text(pick(o, 'group', 'section', 'category'))
  const addItem = (raw: unknown, group: string | undefined, path: string) => {
    if (items.length >= LIMITS.items) {
      if (!capped) cap(c, `${p}items`, `Only the first ${LIMITS.items} are shown`)
      capped = true
      return
    }
    const row = readStatusRow(raw, group, c, path)
    if (!row) return
    if (row.group) {
      const key = addGroup(row.group)
      if (key) row.group = key
      else delete row.group
    }
    items.push(row)
  }
  const addEntries = (src: unknown, group: string | undefined, path: string) => {
    if (Array.isArray(src)) return src.forEach((x, i) => addItem(x, group, `${path}[${i}]`))
    if (isObj(src)) {
      // An object map: { "Backups": "ok" } or { "Backups": { "state": "ok", "note": "..." } }.
      for (const [k, v] of Object.entries(src)) {
        if (isObj(v)) {
          const label = text(pick(v, 'label', 'name', 'title'))
          addItem({ ...v, label: label ?? k }, group, `${path}.${k}`)
        } else if (typeof v === 'string' && readState(v) === undefined) addItem({ label: k, note: v }, group, `${path}.${k}`)
        else addItem({ label: k, state: v }, group, `${path}.${k}`)
      }
      return
    }
    if (src !== undefined && src !== null) warn(c, path, 'Should be a list of items or an object map of label to state')
  }
  // Sections under groups: [{ label, items }], { "Web": [...] } or a flow-style label map { "web": "Web" }.
  const rawGroups = pick(o, 'groups', 'sections')
  if (Array.isArray(rawGroups)) {
    rawGroups.forEach((g, i) => {
      const gp = `${p}groups[${i}]`
      if (typeof g === 'string') return void addGroup(g)
      if (!isObj(g)) return warn(c, gp, 'A group is {"label": "Servers", "items": [...]}; left out')
      const listed = pick(g, ...GROUP_ITEM_KEYS)
      const id = text(pick(g, 'id', 'key', 'name', 'label', 'title')) ?? `group${i + 1}`
      if (listed !== undefined) {
        const key = addGroup(id, text(pick(g, 'label', 'name', 'title')) ?? id)
        addEntries(listed, key, `${gp}.items`)
      } else {
        const idOnly = text(pick(g, 'id', 'key'))
        if (idOnly) addGroup(idOnly, text(pick(g, 'label', 'name', 'title')))
      }
    })
  } else if (isObj(rawGroups)) {
    for (const [k, v] of Object.entries(rawGroups)) {
      if (Array.isArray(v)) addEntries(v, addGroup(k), `${p}groups.${k}`)
      else if (isObj(v)) {
        const listed = pick(v, ...GROUP_ITEM_KEYS)
        if (listed !== undefined) addEntries(listed, addGroup(k, text(pick(v, 'label', 'name', 'title')) ?? k), `${p}groups.${k}`)
        else addEntries(v, addGroup(k), `${p}groups.${k}`)
      } else if (typeof v === 'string' && readState(v) === undefined) addGroup(k, v)
      else addEntries({ [k]: v }, defaultGroup, `${p}groups`)
    }
  }
  const rawItems = pick(o, ...STATUS_LIST_KEYS)
  if (rawItems !== undefined) addEntries(rawItems, defaultGroup, `${p}items`)
  else {
    // A bare object map: { "type": "status", "Backups": "ok", "Disk": "warn" }.
    const META = new Set<string>(['type', 'kind', 'title', 'name', 'subtitle', 'description', 'note', 'groups', 'group', 'sections', 'section', 'category', ...STATUS_LIST_KEYS])
    const extra: Obj = {}
    for (const [k, v] of Object.entries(o)) if (!META.has(k)) extra[k] = v
    if (Object.keys(extra).length) addEntries(extra, defaultGroup, `${p}items`)
  }
  if (!items.length) {
    err(c, `${p}items`, 'A status board needs "items": [{"label": "Backups", "state": "ok", "note": "Last run 03:00"}]')
    return null
  }
  return { type: 'status', title: text(o.title), items, groups }
}

const GOOD_DIRS: Record<string, 'up' | 'down'> = { down: 'down', lower: 'down', decrease: 'down', decreasing: 'down', less: 'down', fall: 'down', falling: 'down', save: 'down', savings: 'down', up: 'up', higher: 'up', increase: 'up', increasing: 'up', more: 'up', rise: 'up', rising: 'up', grow: 'up', growth: 'up' }

/** Heads a model puts over the label column, which is not a period. */
const LABEL_HEAD = /^(category|item|label|name|type|what|post|row|)$/i

function readCompare(o: Obj, c: Ctx, p: string): Visual | null {
  const name = (v: unknown) => {
    const t = text(isObj(v) ? pick(v, 'label', 'name', 'title') : v)
    return t ? clip(t, 40) : undefined
  }
  const goodOf = (v: unknown, path: string): Good | undefined => {
    if (v === undefined) return undefined
    const k = typeof v === 'string' ? v.trim().toLowerCase() : v === true ? 'up' : ''
    const g = GOOD_DIRS[k] ?? (k === 'none' || k === 'neutral' ? 'none' : undefined)
    if (!g) warn(c, path, 'Use "good": "up" or "down" (or leave it out for no colour)')
    return g
  }
  const rawColumns = list(pick(o, 'columns', 'headers'))
  let names = (rawColumns ?? list(pick(o, 'labels', 'names', 'periods', 'legend')) ?? []).map(name)
  const good = goodOf(pick(o, 'good', 'better', 'desired', 'direction', 'goodDirection', 'prefer'), `${p}good`)
  const rawUnit = pick(o, 'unit', 'units', 'suffix', 'currency')
  const unit = typeof rawUnit === 'string' && rawUnit.trim() ? clip(rawUnit.trim(), 12) : undefined
  const rawRows = pick(o, 'items', 'rows', 'data', 'categories', 'entries')
  let rowsIn: unknown[] | undefined
  if (Array.isArray(rawRows)) rowsIn = rawRows
  else if (isObj(rawRows)) {
    rowsIn = Object.entries(rawRows).map(([k, v]) => (Array.isArray(v) ? { label: k, values: v } : isObj(v) ? { label: k, ...v } : { label: k, a: v }))
  } else if (rawRows !== undefined) return (err(c, `${p}items`, 'Should be a list of rows with a label and values'), null)
  if (rawRows === undefined) return (err(c, `${p}items`, 'A compare needs "columns": ["Oct", "Nov"] and "items": [{"label": "Groceries", "values": [312, 380]}]'), null)
  if (names.length > 2 && LABEL_HEAD.test(names[0] ?? '')) names = names.slice(1)
  type Raw = { path: string; label?: string; values: unknown[]; /** Written as a list or by column name, so it should fill the columns */ listed: boolean; good?: Good; total: boolean }
  const read: Raw[] = []
  capped(c, `${p}items`, rowsIn ?? [], LIMITS.items).forEach((raw, i) => {
    const path = `${p}items[${i}]`
    if (Array.isArray(raw)) return void read.push({ path, label: text(raw[0]), values: raw.slice(1), listed: raw.length > 3, total: false })
    if (!isObj(raw)) return warn(c, path, 'A row is {"label": "...", "values": [312, 380]}; left out')
    const label = text(pick(raw, 'label', 'name', 'title', 'category', 'item', 'key'))
    const given = pick(raw, 'values', 'data', 'amounts', 'numbers')
    const byName = (r: Obj) => names.map((n) => (n === undefined ? undefined : r[n]))
    const a = pick(raw, 'a', 'before', 'from', 'old', 'previous', 'last', 'was')
    const b = pick(raw, 'b', 'after', 'to', 'new', 'current', 'this', 'now')
    let values: unknown[]
    let listed = true
    if (Array.isArray(given)) values = given
    else if (isObj(given)) values = names.length ? byName(given) : Object.values(given)
    else if (a === undefined && b === undefined && byName(raw).some((v) => v !== undefined)) values = byName(raw)
    else {
      values = a === undefined && b === undefined ? [] : [a, b]
      listed = false
    }
    read.push({ path, label, values, listed, good: goodOf(pick(raw, 'good', 'better', 'prefer'), `${path}.good`), total: flagOf(raw.total) === true })
  })
  // How many columns there are: what the rows hold, and the names when a row was written out as a list.
  const width = Math.max(2, ...read.map((r) => r.values.length), read.some((r) => r.listed) || rawColumns ? names.length : 0)
  if (width > 2 && names.filter(Boolean).length < width) warn(c, `${p}columns`, `Missing: a name for each of the ${width} columns`)
  // Past the limit the oldest columns go, since the change is between the last two.
  const from = Math.max(0, width - LIMITS.compareCols)
  if (from) cap(c, `${p}columns`, `Only the last ${LIMITS.compareCols} of ${width} columns are shown`)
  const rows: CompareRow[] = []
  read.forEach((r, i) => {
    const values = Array.from({ length: width }, (_, j) => amount(r.values[j]))
    if (values.every((v) => v === null)) {
      warn(c, r.path, r.values.every((v) => v === undefined) ? 'A row needs numbers in "values" (or "a" and "b"); left out' : 'The values are not numbers; row left out')
      return
    }
    let label = r.label
    if (!label) {
      label = `Item ${i + 1}`
      warn(c, `${r.path}.label`, `Missing label; called "${label}"`)
    }
    if (width > 2) {
      if (r.values.length !== width) warn(c, `${r.path}.values`, `Has ${r.values.length} values for ${width} columns; the missing ones are empty (use null)`)
      const word = r.values.findIndex((v, j) => v !== null && v !== undefined && v !== '' && values[j] === null)
      if (word >= 0) warn(c, `${r.path}.values[${word}]`, 'Is not a number; shown as empty')
    }
    rows.push({ label, a: values[width - 2], b: values[width - 1], ...(width > 2 ? { values: values.slice(from) } : {}), ...(r.good ? { good: r.good } : {}), ...(r.total ? { total: true } : {}) })
  })
  if (!rows.length) return (err(c, `${p}items`, 'The comparison has no rows with numbers'), null)
  const base = { type: 'compare' as const, title: text(o.title), ...(unit ? { unit } : {}), ...(good && good !== 'none' ? { good } : {}), items: rows }
  if (width > 2) return { ...base, columns: Array.from({ length: width }, (_, j) => names[j] ?? String(j + 1)).slice(from) }
  const sideName = (v: unknown) => (typeof v === 'string' ? name(v) : undefined)
  const labelA = sideName(pick(o, 'a', 'before', 'from', 'old', 'previous', 'last')) ?? names[0]
  const labelB = sideName(pick(o, 'b', 'after', 'to', 'new', 'current', 'this')) ?? names[1]
  return { ...base, ...(labelA ? { a: labelA } : {}), ...(labelB ? { b: labelB } : {}) }
}

function readMatrix(o: Obj, c: Ctx, p: string): Visual | null {
  const MAX_OPTIONS = LIMITS.columns
  const MAX_CRITERIA = LIMITS.columns
  const title = text(o.title)
  const norm = (s: string) => s.toLowerCase().trim().replace(/[\s_-]+/g, ' ')
  const lines = (v: unknown, max = 10): string[] => {
    if (typeof v === 'string') return v.trim() ? [clip(v.trim(), 120)] : []
    if (!Array.isArray(v)) return []
    return v
      .map((x) => (isObj(x) ? text(pick(x, 'label', 'name', 'text', 'value')) : text(x)))
      .filter((x): x is string => !!x)
      .slice(0, max)
      .map((x) => clip(x, 120))
  }
  const options: MatrixOption[] = []
  const criteria: MatrixCriterion[] = []
  const findOption = (key: string) => {
    const n = norm(key)
    return options.findIndex((op) => norm(op.label) === n)
  }
  const findCriterion = (key: string) => {
    const n = norm(key)
    return criteria.findIndex((cr) => norm(cr.label) === n)
  }
  const addOption = (raw: unknown, fallbackLabel?: string): number | null => {
    if (options.length >= MAX_OPTIONS) return null
    const r = isObj(raw) ? raw : {}
    let it: VItem | null = null
    let label = fallbackLabel ?? ''
    if (typeof raw === 'string') {
      // Option names keep their text as written ("ThinkPad X1" is not one ThinkPad).
      const s = raw.trim()
      const e = EMOJI.exec(s)
      if (e) {
        it = { label: '', emoji: e[0] }
        label = s.slice(e[0].length).trim() || s
      } else label = s
    } else if (isObj(raw)) {
      it = readItem(raw)
      label = text(pick(raw, 'label', 'name', 'title', 'choice', 'option', 'item')) ?? it?.label ?? ''
    } else if (typeof raw === 'number' || typeof raw === 'boolean') label = String(raw)
    label = label.trim()
    if (!it && !label) return null
    const op: MatrixOption = {
      ...(it ?? { label: '' }),
      label: clip(label || `Option ${options.length + 1}`, 60),
      pros: lines(pick(r, 'pros', 'advantages', 'plus', 'good')),
      cons: lines(pick(r, 'cons', 'disadvantages', 'minus', 'bad')),
    }
    options.push(op)
    return options.length - 1
  }
  const addCriterion = (raw: unknown, key?: string): number | null => {
    if (criteria.length >= MAX_CRITERIA) return null
    let label = key ?? ''
    let weight = 1
    if (isObj(raw)) {
      if (!label) label = text(pick(raw, 'label', 'name', 'title', 'criterion', 'factor', 'text')) ?? ''
      const wRaw = pick(raw, 'weight', 'w', 'importance', 'priority', 'multiplier')
      if (wRaw !== undefined) {
        const w = num(wRaw)
        if (w !== null && w > 0) weight = w
        else warn(c, `${p}criteria[${criteria.length}].weight`, 'Weight should be a positive number; 1 is used')
      }
    } else if (key === undefined) {
      const s = text(raw) ?? ''
      const m = /^(.*?)\s*(?:[x×*]\s*(\d+(?:\.\d+)?)|\(weight\s*(\d+(?:\.\d+)?)\))$/i.exec(s)
      if (m && m[1].trim()) {
        label = m[1].trim()
        weight = Number(m[2] ?? m[3]) || 1
      } else label = s
    } else {
      const w = Number.isFinite(Number(raw)) && raw !== '' && raw !== null ? num(raw) : null
      if (w !== null && w > 0) weight = w
    }
    if (!label) label = `Criterion ${criteria.length + 1}`
    criteria.push({ label: clip(label, 60), weight })
    return criteria.length - 1
  }
  const rawCriteria = pick(o, 'criteria', 'factors', 'rows', 'dimensions', 'aspects', 'attributes')
  if (list(rawCriteria)) {
    capped(c, `${p}criteria`, rawCriteria as unknown[], MAX_CRITERIA).forEach((x) => addCriterion(x))
  } else if (isObj(rawCriteria)) {
    const entries = Object.entries(rawCriteria)
    if (entries.length > MAX_CRITERIA) cap(c, `${p}criteria`, `Only the first ${MAX_CRITERIA} of ${entries.length} are shown`)
    entries.slice(0, MAX_CRITERIA).forEach(([k, v]) => addCriterion(v, k))
  } else if (rawCriteria !== undefined) err(c, `${p}criteria`, 'Should be a list of criteria, or { "Price": 2 }')
  const rawOptions = pick(o, 'options', 'choices', 'alternatives', 'candidates', 'columns')
  if (list(rawOptions)) {
    capped(c, `${p}options`, rawOptions as unknown[], MAX_OPTIONS).forEach((x) => addOption(x))
  } else if (isObj(rawOptions)) {
    const entries = Object.entries(rawOptions)
    if (entries.length > MAX_OPTIONS) cap(c, `${p}options`, `Only the first ${MAX_OPTIONS} of ${entries.length} are shown`)
    entries.slice(0, MAX_OPTIONS).forEach(([k, v]) => {
      if (isObj(v)) addOption({ ...v, label: text(pick(v, 'label', 'name', 'title')) ?? k })
      else if (typeof v === 'string' && v.trim()) addOption({ label: k, note: v })
      else addOption(k)
    })
  } else if (rawOptions !== undefined) err(c, `${p}options`, 'Should be a list of options')

  // Cells: criterion-major, built while reading scores in whichever shape they came.
  let cells: (MatrixCell | null)[][] = []
  const parseCell = (raw: unknown): MatrixCell | null => {
    if (raw === null || raw === undefined) return null
    if (typeof raw === 'number') return Number.isFinite(raw) ? { kind: 'num', value: raw } : null
    if (typeof raw === 'boolean') return { kind: 'bool', value: raw }
    if (isObj(raw)) return parseCell(pick(raw, 'value', 'score', 'rating', 'text', 'label', 'note'))
    if (typeof raw !== 'string') return null
    const s = raw.trim()
    if (!s || EMPTY.has(s.toLowerCase())) return null
    const l = s.toLowerCase().replace(/\uFE0F/g, '')
    if (['yes', 'y', 'true', '✓', '✔', '✅', 'ok', 'pass', 'done'].includes(l)) return { kind: 'bool', value: true }
    if (['no', 'n', 'false', '✗', '✘', '❌', '✖', '×', 'x', 'fail', 'bad', 'none'].includes(l)) return { kind: 'bool', value: false }
    const n = num(s)
    if (n !== null) return { kind: 'num', value: n }
    return { kind: 'text', text: clip(s, 80) }
  }
  const put = (ci: number, oi: number, raw: unknown) => {
    while (cells.length <= ci) cells.push([])
    cells[ci][oi] = parseCell(raw)
  }
  const rawScores = pick(o, 'scores', 'score', 'ratings', 'matrix', 'values', 'data', 'grid')
  if (isObj(rawScores)) {
    const entries = Object.entries(rawScores)
    const optHits = entries.filter(([k]) => findOption(k) >= 0).length
    const critHits = entries.filter(([k]) => findCriterion(k) >= 0).length
    let criterionMajor = critHits > optHits
    const innerKeys = entries.flatMap(([, v]) => (isObj(v) ? Object.keys(v) : []))
    if (innerKeys.length) {
      const innerCrit = innerKeys.filter((k) => findCriterion(k) >= 0).length
      const innerOpt = innerKeys.filter((k) => findOption(k) >= 0).length
      if (innerCrit > innerOpt) criterionMajor = false
      else if (innerOpt > innerCrit) criterionMajor = true
    }
    if (!criterionMajor) {
      for (const [k, row] of entries) {
        let oi = findOption(k)
        if (oi < 0) oi = addOption(k) ?? -1
        if (oi < 0) continue
        if (isObj(row)) {
          for (const [ck, val] of Object.entries(row)) {
            let ci = findCriterion(ck)
            if (ci < 0) ci = addCriterion(ck) ?? -1
            if (ci >= 0) put(ci, oi, val)
          }
        } else if (Array.isArray(row)) {
          row.forEach((val, ci) => {
            while (criteria.length <= ci) addCriterion(`Criterion ${ci + 1}`)
            put(ci, oi, val)
          })
        } else if (row !== null && row !== undefined) {
          if (!criteria.length) addCriterion('Score')
          put(0, oi, row)
        }
      }
    } else {
      for (const [k, row] of entries) {
        let ci = findCriterion(k)
        if (ci < 0) ci = addCriterion(k) ?? -1
        if (ci < 0) continue
        if (isObj(row)) {
          for (const [ok, val] of Object.entries(row)) {
            let oi = findOption(ok)
            if (oi < 0) oi = addOption(ok) ?? -1
            if (oi >= 0) put(ci, oi, val)
          }
        } else if (Array.isArray(row)) {
          row.forEach((val, oi) => {
            while (options.length <= oi) addOption(`Option ${oi + 1}`)
            put(ci, oi, val)
          })
        } else if (row !== null && row !== undefined) {
          if (!options.length) addOption('Option 1')
          put(ci, 0, row)
        }
      }
    }
  } else if (Array.isArray(rawScores)) {
    const rows = rawScores as unknown[]
    if (rows.length && rows.every(isObj)) {
      ;(rows as Obj[]).forEach((row, i) => {
        const name = text(pick(row, 'option', 'name', 'label', 'choice', 'item', 'title'))
        let oi = name ? findOption(name) : i
        if (oi < 0) oi = addOption(name ?? `Option ${i + 1}`) ?? -1
        if (oi < 0) return
        for (const [k, val] of Object.entries(row)) {
          if (['option', 'name', 'label', 'choice', 'item', 'title'].includes(k)) continue
          let ci = findCriterion(k)
          if (ci < 0) ci = addCriterion(k) ?? -1
          if (ci >= 0) put(ci, oi, val)
        }
      })
    } else {
      const gridRows = rows.map((r) => (Array.isArray(r) ? r : [r]))
      const nOpt = options.length
      const nCrit = criteria.length
      const nRows = gridRows.length
      const lens = gridRows.map((r) => r.length)
      const same = (xs: number[], v: number) => xs.every((x) => x === v)
      let criterionMajor: boolean
      if (nOpt && nCrit) {
        if (nRows === nCrit && same(lens, nOpt)) criterionMajor = true
        else if (nRows === nOpt && same(lens, nCrit)) criterionMajor = false
        else if (nRows === nCrit) criterionMajor = true
        else if (nRows === nOpt) criterionMajor = false
        else criterionMajor = true
        if (!(nRows === nCrit && same(lens, nOpt)) && !(nRows === nOpt && same(lens, nCrit))) {
          warn(c, `${p}scores`, `The scores (${nRows} × ${Math.max(0, ...lens)}) do not match ${nCrit} criteria and ${nOpt} options; they are matched in order`)
        }
      } else if (nOpt && !nCrit) criterionMajor = same(lens, nOpt) ? true : nRows === nOpt ? false : true
      else if (!nOpt && nCrit) criterionMajor = nRows === nCrit ? true : same(lens, nCrit) ? false : true
      else criterionMajor = true
      const maxCols = Math.max(0, ...lens)
      if (criterionMajor) {
        if (!criteria.length) for (let r = 0; r < nRows; r++) addCriterion(`Criterion ${r + 1}`)
        if (!options.length) for (let col = 0; col < maxCols; col++) addOption(`Option ${col + 1}`)
        for (let r = 0; r < nRows; r++) {
          if (r >= criteria.length) break
          for (let col = 0; col < gridRows[r].length; col++) {
            if (col >= options.length) break
            put(r, col, gridRows[r][col])
          }
        }
      } else {
        if (!options.length) for (let r = 0; r < nRows; r++) addOption(`Option ${r + 1}`)
        if (!criteria.length) for (let col = 0; col < maxCols; col++) addCriterion(`Criterion ${col + 1}`)
        for (let r = 0; r < nRows; r++) {
          if (r >= options.length) break
          for (let col = 0; col < gridRows[r].length; col++) {
            if (col >= criteria.length) break
            put(col, r, gridRows[r][col])
          }
        }
      }
    }
  } else if (rawScores !== undefined) {
    err(c, `${p}scores`, 'Should be rows of scores, or { "Option": { "Criterion": 4 } }')
  }

  const prosRaw = pick(o, 'pros', 'advantages', 'plus', 'pluses')
  const consRaw = pick(o, 'cons', 'disadvantages', 'minus', 'minuses')
  if (!options.length && (isObj(prosRaw) || isObj(consRaw))) {
    const names = new Set<string>([...(isObj(prosRaw) ? Object.keys(prosRaw) : []), ...(isObj(consRaw) ? Object.keys(consRaw) : [])])
    for (const n of names) if (options.length < MAX_OPTIONS) addOption(n)
  }
  const assign = (which: 'pros' | 'cons', raw: unknown) => {
    if (raw === undefined || raw === null) return
    if (isObj(raw)) {
      for (const [k, v] of Object.entries(raw)) {
        const oi = findOption(k)
        if (oi >= 0) options[oi][which] = lines(v)
        else warn(c, `${p}${which}`, `"${clip(k, 40)}" is not one of the options; left out`)
      }
      return
    }
    if (typeof raw === 'string') {
      if (raw.trim() && options.length === 1) options[0][which] = lines(raw)
      return
    }
    if (!Array.isArray(raw)) return
    if (options.length === 1 && !raw.some(Array.isArray)) options[0][which] = lines(raw)
    else if (raw.some(Array.isArray)) raw.forEach((v, i) => {
      if (i < options.length) options[i][which] = lines(v)
    })
  }
  assign('pros', prosRaw)
  assign('cons', consRaw)

  const rawNotes = pick(o, 'notes', 'note')
  let generalNote: string | undefined
  if (isObj(rawNotes)) {
    for (const [k, v] of Object.entries(rawNotes)) {
      const oi = findOption(k)
      const t = text(v)
      if (oi >= 0 && t) options[oi].note = t
      else if (oi < 0) warn(c, `${p}notes`, `"${clip(k, 40)}" is not one of the options; left out`)
    }
  } else if (typeof rawNotes === 'string') generalNote = text(rawNotes)

  if (!options.length) {
    const pros = lines(prosRaw)
    const cons = lines(consRaw)
    if (pros.length || cons.length) return { type: 'matrix', title, options: [], criteria: [], scores: [], ...(generalNote ? { note: generalNote } : {}), pros, cons }
    return (err(c, `${p}options`, 'A matrix needs options (or pros and cons)'), null)
  }
  // Keep the grid criterion-major and rectangular for the options and criteria that exist.
  if (criteria.length) {
    cells = Array.from({ length: criteria.length }, (_, ci) => Array.from({ length: options.length }, (_, oi) => cells[ci]?.[oi] ?? null))
  }
  const hasProsCons = options.some((op) => op.pros.length || op.cons.length)
  if (!criteria.length && !hasProsCons && !options.some((op) => op.note)) {
    return (err(c, `${p}criteria`, 'A matrix needs criteria (or scores, or pros and cons per option)'), null)
  }
  const allNumeric = criteria.length > 0 && criteria.every((_, ci) => options.every((_, oi) => cells[ci]?.[oi]?.kind === 'num'))
  let totals: number[] | undefined
  if (allNumeric) {
    totals = options.map((_, oi) => {
      let sum = 0
      criteria.forEach((cr, ci) => {
        const cell = cells[ci][oi]
        if (cell?.kind === 'num') sum += cr.weight * cell.value
      })
      return Math.round(sum * 100) / 100
    })
  }
  let best: number | undefined
  const bestRaw = pick(o, 'best', 'winner', 'pick', 'recommended', 'top_pick', 'top')
  if (bestRaw !== undefined && bestRaw !== null) {
    const label = text(bestRaw)
    const n = typeof bestRaw === 'number' ? bestRaw : label !== undefined && /^\d+$/.test(label) ? Number(label) : NaN
    if (label) {
      const exact = options.findIndex((op) => norm(op.label) === norm(label))
      if (exact >= 0) best = exact
      else {
        const a = norm(label)
        const loose = options.findIndex((op) => {
          const b = norm(op.label)
          return !!a && (b.includes(a) || a.includes(b))
        })
        if (loose >= 0) best = loose
      }
    }
    if (best === undefined && Number.isFinite(n) && n >= 0 && n <= options.length) {
      const idx = n === 0 ? 0 : n - 1
      if (idx >= 0 && idx < options.length) best = idx
    }
    if (best === undefined) warn(c, `${p}best`, `"${clip(String(label ?? bestRaw), 40)}" is not one of the options; the highest total is used instead`)
  }
  if (best === undefined && totals?.length) {
    let max = -Infinity
    totals.forEach((t, i) => {
      if (t > max) {
        max = t
        best = i
      }
    })
  }
  return {
    type: 'matrix',
    title,
    options,
    criteria,
    scores: cells,
    ...(best !== undefined ? { best } : {}),
    ...(totals ? { totals } : {}),
    ...(generalNote ? { note: generalNote } : {}),
  }
}

/** The type a spec object is drawn as (its type, an alias of one, or a guess from its fields), as readOne reads it. */
function typeOf(o: Obj): { rawType: string; type: VisualType | undefined } {
  const rawType = typeof pick(o, 'type', 'kind') === 'string' ? String(pick(o, 'type', 'kind')).trim().toLowerCase() : ''
  // The fields only decide when no type was given: a type that is not known is an error, not a guess.
  let type: VisualType | undefined = (VISUAL_TYPES as string[]).includes(rawType) ? (rawType as VisualType) : rawType ? (TYPE_ALIASES[rawType] ?? TYPE_ALIASES[rawType.replace(/[\s-]+/g, '_')]) : guessType(o)
  if (type === 'chart' && String(pick(o, 'chart', 'style', 'mark') ?? '').toLowerCase() === 'progress') type = 'progress'
  return { rawType, type }
}

/** The type a spec object (parsed JSON, valid or not) would be drawn as, or undefined when it is not known. */
export function resolveVisualType(raw: unknown): VisualType | undefined {
  return isObj(raw) ? typeOf(raw).type : undefined
}

/** A sparkline's numbers as unicode block bars, for the text version (`▁▅▂█`). */
export function sparkText(points: number[]): string {
  if (!points.length) return ''
  const bars = '▁▂▃▄▅▆▇█'
  const min = Math.min(...points)
  const max = Math.max(...points)
  const span = max - min
  return points.map((p) => bars[span === 0 ? 3 : Math.round(((p - min) / span) * (bars.length - 1))]).join('')
}

/** Reads `spark:1,4,2,6 €380`'s numbers and optional trailing label. */
function readSparkString(raw: string): { points: number[]; label: string } | null {
  const m = /^\s*spark(?:line)?\s*:\s*(.*)$/i.exec(raw)
  if (!m) return null
  const rest = m[1]
  const numbers = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/
  const points: number[] = []
  let i = 0
  while (i < rest.length) {
    while (i < rest.length && /\s/.test(rest[i])) i++
    if (i >= rest.length) break
    const num = numbers.exec(rest.slice(i))
    if (!num) break
    const n = Number(num[0])
    if (!Number.isFinite(n)) return null
    points.push(n)
    i += num[0].length
    while (i < rest.length && /\s/.test(rest[i])) i++
    if (rest[i] === ',' || rest[i] === ';') {
      i++
      while (i < rest.length && /\s/.test(rest[i])) i++
      if (i >= rest.length) break
      if (!/^[-+.\d]/.test(rest[i]) || !numbers.test(rest.slice(i))) return null
      continue
    }
    if (i < rest.length && /^[-+.\d]/.test(rest[i]) && numbers.test(rest.slice(i))) continue
    break
  }
  while (i < rest.length && /\s/.test(rest[i])) i++
  return { points, label: rest.slice(i).trim() }
}

/** Sparkline numbers from an array, a string ("1, 4, 2") or a single number (invalid). */
function readSparkValues(raw: unknown): number[] | null {
  if (typeof raw === 'string') {
    const parsed = readSparkString(`spark:${raw}`)
    return parsed ? parsed.points : null
  }
  const arr = list(raw)
  if (!arr) return null
  const points: number[] = []
  for (const x of arr) {
    const n = num(x)
    if (n === null) return null
    points.push(n)
  }
  return points
}

/** A table cell, also accepting a sparkline cell (`"spark:1,4,2,6 €380"` or `{"spark":[...]}`). */
function readTableCell(v: unknown, c: Ctx, path: string): VItem | null {
  if (typeof v === 'string' && /^\s*spark(?:line)?\s*:/i.test(v)) {
    const parsed = readSparkString(v)
    if (!parsed || parsed.points.length < 2) {
      warn(c, `${path}.spark`, 'A sparkline needs at least two numbers (e.g. "spark:1,4,2,6"); shown as text')
      return readItem(v)
    }
    let points = parsed.points
    if (points.length > LIMITS.trend) {
      cap(c, `${path}.spark`, `Only the first ${LIMITS.trend} points of the sparkline are shown`)
      points = points.slice(0, LIMITS.trend)
    }
    return { label: clip(parsed.label), spark: points }
  }
  if (isObj(v)) {
    const rawSpark = pick(v, 'spark', 'sparkline', 'trend')
    if (rawSpark !== undefined) {
      const base = readItem(v) ?? { label: '' }
      const points = readSparkValues(rawSpark)
      if (!points || points.length < 2) {
        warn(c, `${path}.spark`, 'A sparkline needs at least two numbers (e.g. "spark":[1,4,2,6]); shown as text')
        if (!base.label) base.label = clip(Array.isArray(rawSpark) ? rawSpark.map(String).join(', ') : String(rawSpark))
        return base
      }
      let shown = points
      if (shown.length > LIMITS.trend) {
        cap(c, `${path}.spark`, `Only the first ${LIMITS.trend} points of the sparkline are shown`)
        shown = shown.slice(0, LIMITS.trend)
      }
      return { ...base, spark: shown }
    }
  }
  return readItem(v)
}

function readOne(raw: unknown, c: Ctx, p: string): Visual | null {
  if (!isObj(raw)) {
    err(c, p || '(spec)', 'A visual is a JSON object with a "type", such as {"type": "flow", ...}')
    return null
  }
  const o = raw
  const { rawType, type } = typeOf(o)
  if (!type) {
    err(c, `${p}type`, rawType ? `Unknown type "${clip(rawType, 30)}"; use one of ${VISUAL_TYPES.join(', ')}` : `Missing: the type (${VISUAL_TYPES.join(', ')})`)
    return null
  }
  const title = text(o.title)
  switch (type) {
    case 'flow':
      return readFlow(o, c, p)
    case 'grid': {
      const many = list(pick(o, 'grids', 'recipes', 'steps'))
      const grids = many
        ? capped(c, `${p}grids`, many, LIMITS.grids)
            .map((g, i) => (isObj(g) ? readGrid(g, c, `${p}grids[${i}].`) : (err(c, `${p}grids[${i}]`, 'Each grid is an object with "slots" and "result"'), null)))
            .filter((g): g is Grid => !!g)
        : [readGrid(o, c, p)].filter((g): g is Grid => !!g)
      if (!grids.length) {
        if (!c.errors.length) err(c, `${p}grids`, 'No grids to draw')
        return null
      }
      // The block's title is not also the only grid's title.
      if (!many && grids[0].title === title) delete grids[0].title
      return { type: 'grid', title, grids }
    }
    case 'tree': {
      const r = pick(o, 'root', 'tree', 'roots')
      const count = { n: 0 }
      const roots = (r === undefined ? (o.children ? [{ label: o.label ?? o.name ?? title ?? '', icon: o.icon, emoji: o.emoji, children: o.children }] : []) : Array.isArray(r) ? r : [r])
        .map((x, i) => readTree(x, c, `${p}root${Array.isArray(r) ? `[${i}]` : ''}`, count))
        .filter((x): x is TreeNode => !!x)
      if (count.n >= LIMITS.treeNodes) cap(c, `${p}root`, `Only the first ${LIMITS.treeNodes} nodes are shown`)
      if (!roots.length) {
        err(c, `${p}root`, 'A tree needs a root: {"label": "...", "children": [...]}')
        return null
      }
      return { type: 'tree', title: r === undefined ? undefined : title, direction: direction(pick(o, 'direction', 'dir'), 'down'), roots }
    }
    case 'timeline': {
      const raw = list(pick(o, 'events', 'items', 'timeline', 'milestones', 'steps'))
      if (!raw) {
        err(c, `${p}events`, 'A timeline needs a list of "events"')
        return null
      }
      const events: TimelineEvent[] = []
      const currentFlags: number[] = []
      capped(c, `${p}events`, raw, LIMITS.events).forEach((e, i) => {
        const it = readItem(e)
        if (!it) return
        const when = isObj(e) ? text(pick(e, 'when', 'date', 'time', 'at', 'year', 'day')) : undefined
        const doneRaw = isObj(e) ? pick(e, 'done', 'completed', 'complete', 'finished') : undefined
        const done = flagOf(doneRaw)
        if (doneRaw !== undefined && done === undefined) warn(c, `${p}events[${i}].done`, 'Should be true or false; read as not done')
        const currentRaw = isObj(e) ? pick(e, 'current', 'now', 'isCurrent', 'is_current', 'active') : undefined
        const current = flagOf(currentRaw)
        if (currentRaw !== undefined && current === undefined) warn(c, `${p}events[${i}].current`, 'Should be true or false; read as not current')
        if (current === true) currentFlags.push(events.length)
        events.push({ ...it, ...(when ? { when: clip(when, 40) } : {}), ...(done === true ? { done: true } : {}) })
      })
      if (!events.length) return (err(c, `${p}events`, 'The timeline has no events'), null)
      if (currentFlags.length > 1) warn(c, `${p}events[${currentFlags[1]}].current`, 'Several events are marked current; the first one is used')
      let currentIdx: number | undefined
      const rawCurrent = pick(o, 'current', 'now')
      if (rawCurrent !== undefined) {
        let resolved: number | undefined
        if (typeof rawCurrent === 'number' && Number.isFinite(rawCurrent)) {
          if (Number.isInteger(rawCurrent) && rawCurrent >= 0 && rawCurrent < events.length) resolved = rawCurrent
        } else if (typeof rawCurrent === 'string') {
          const t = rawCurrent.trim()
          if (/^\d+$/.test(t)) {
            const n = Number(t)
            if (n >= 0 && n < events.length) resolved = n
          } else if (t) {
            const lower = t.toLowerCase()
            const idx = events.findIndex((ev) => ev.label.toLowerCase() === lower || (ev.when && ev.when.toLowerCase() === lower) || itemText(ev).toLowerCase() === lower)
            if (idx >= 0) resolved = idx
          }
        }
        if (resolved === undefined) warn(c, `${p}current`, `"${clip(String(rawCurrent), 40)}" is not an event index or label; ignored`)
        else currentIdx = resolved
      }
      if (currentIdx === undefined && currentFlags.length) currentIdx = currentFlags[0]
      const normalized = events.map((ev, i): TimelineEvent => {
        if (currentIdx !== undefined && i === currentIdx) {
          const { done: _done, ...rest } = ev
          return { ...rest, current: true }
        }
        if ((currentIdx !== undefined && i < currentIdx) || ev.done === true) return { ...ev, done: true }
        return ev
      })
      return { type: 'timeline', title, events: normalized }
    }
    case 'chart':
      return readChart(o, c, p)
    case 'progress':
      return readProgress(o, c, p, GOAL_ALIASES.has(rawType))
    case 'waterfall':
      return readWaterfall(o, c, p)
    case 'breakdown':
      return readBreakdown(o, c, p)
    case 'heatmap':
      return readHeatmap(o, c, p)
    case 'cards': {
      const raw = list(pick(o, 'cards', 'items', 'entries'))
      if (!raw) return (err(c, `${p}cards`, 'Cards need a list of "cards"'), null)
      const cards = capped(c, `${p}cards`, raw, LIMITS.cards)
        .map((x, i): Card | null => {
          const it = readItem(x)
          if (!it) return null
          const r = isObj(x) ? x : {}
          const body = text(pick(r, 'text', 'body', 'content'))
          const value = text(pick(r, 'value', 'price', 'stat', 'badge'))
          const rating = readRating(pick(r, 'rating', 'stars', 'score'), c, `${p}cards[${i}]`)
          return { ...it, ...(r.label === undefined && r.name === undefined && r.title === undefined && body && it.label === body ? { label: '' } : {}), ...(body ? { text: body } : {}), ...(value ? { value: clip(value, 30) } : {}), ...(rating ? { rating } : {}), tags: (list(r.tags) ?? []).map((t) => text(t)).filter((t): t is string => !!t).slice(0, 8) }
        })
        .filter((x): x is Card => !!x)
      if (!cards.length) return (err(c, `${p}cards`, 'There are no cards'), null)
      return { type: 'cards', title, cards }
    }
    case 'scene':
      return readScene(o, c, p)
    case 'stats':
      return readStats(o, c, p)
    case 'status':
      return readStatus(o, c, p)
    case 'calendar':
      return readCalendar(o, c, p)
    case 'list':
      return readList(o, c, p, CHECKLIST_ALIASES.has(rawType) || flagOf(pick(o, 'checklist', 'checkboxes', 'todo')) === true)
    case 'compare':
      return readCompare(o, c, p)
    case 'matrix':
      return readMatrix(o, c, p)
    case 'table': {
      let columns = (list(pick(o, 'columns', 'headers', 'head', 'header')) ?? []).map((h) => (isObj(h) ? text(pick(h, 'label', 'name', 'title')) : text(h)) ?? '')
      const raw = list(pick(o, 'rows', 'data', 'body'))
      if (!raw) return (err(c, `${p}rows`, 'A table needs "rows"'), null)
      // Rows as objects: their keys are the columns.
      if (raw.every(isObj) && raw.length) {
        if (!columns.length) columns = [...new Set((raw as Obj[]).flatMap((r) => Object.keys(r)))]
        const keys = columns
        return { type: 'table', title, columns: capped(c, `${p}columns`, columns, LIMITS.columns), rows: capped(c, `${p}rows`, raw as Obj[], LIMITS.rows).map((r, i) => keys.slice(0, LIMITS.columns).map((k) => readTableCell(r[k], c, `${p}rows[${i}].${k}`))) }
      }
      const rows = capped(c, `${p}rows`, raw, LIMITS.rows).map((r, i) => {
        if (!Array.isArray(r)) {
          warn(c, `${p}rows[${i}]`, 'A row is a list of cells')
          return [readTableCell(r, c, `${p}rows[${i}]`)]
        }
        return r.slice(0, LIMITS.columns).map((cell, j) => readTableCell(cell, c, `${p}rows[${i}][${j}]`))
      })
      const width = Math.max(columns.length, ...rows.map((r) => r.length))
      columns = capped(c, `${p}columns`, columns, LIMITS.columns)
      return { type: 'table', title, columns: Array.from({ length: Math.min(width, LIMITS.columns) }, (_, i) => columns[i] ?? ''), rows: rows.map((r) => Array.from({ length: Math.min(width, LIMITS.columns) }, (_, i) => r[i] ?? null)) }
    }
  }
}

/** Whether a unit is money: a currency symbol or a common code. */
const isMoney = (unit?: string) => !!unit && (/^\p{Sc}+$/u.test(unit) || /^(eur|usd|gbp|chf|jpy|sek|nok|dkk|pln|cad|aud|euros?|dollars?|pounds?)$/i.test(unit))
/** How many amounts of money a text names: "€12.50", "12 EUR". */
const moneyIn = (s: string) => s.match(/\p{Sc}\s?\d[\d.,]*|\d[\d.,]*\s?(?:\p{Sc}|EUR\b|USD\b|GBP\b)/gu)?.length ?? 0

/** What a visual that drew fine would have said better, for the model only: at most one hint each. */
function hintFor(v: Visual): VisualProblem | null {
  const hint = (path: string, suggest: VisualType, message: string): VisualProblem => ({ path, message, kind: 'hint', suggest })
  if (v.type === 'compare' && !v.columns && (!v.a || !v.b)) return hint('columns', 'compare', 'the two sides have no names: name them in "columns"')
  if (v.type === 'progress' && v.items.length >= 3 && isMoney(v.unit) && v.items.every((it) => !it.goal && it.max === v.items[0].max)) {
    // A row that fills the whole is the money that came in: that is a balance, not parts of a whole.
    const flow = v.items.some((it) => it.value === it.max)
    return hint('items', flow ? 'waterfall' : 'breakdown', 'every progress row has the same max: use "breakdown" for parts of one total, or "waterfall" for money in and out')
  }
  if (v.type === 'cards' && v.cards.filter((x) => moneyIn(`${x.text ?? ''} ${x.note ?? ''}`) >= 3).length >= 2) return hint('cards', 'compare', 'amounts in card text are hard to compare: use "compare" with "columns", or a "table"')
  return null
}

/** Checks a spec that is already a value (parsed JSON) and normalises it. */
export function validateVisual(value: unknown): VisualResult {
  const c: Ctx = { errors: [], warnings: [] }
  const many = Array.isArray(value) ? value : isObj(value) && Array.isArray(value.visuals) ? value.visuals : null
  const raw = many ? capped(c, 'visuals', many, LIMITS.visuals) : [value]
  const visuals = raw.map((v, i) => readOne(v, c, many ? `[${i}].` : '')).filter((v): v is Visual => !!v)
  // Paths at the top level read better without the trailing dot ("type", not ".type").
  const tidy = (ps: VisualProblem[]) => ps.map((e) => ({ ...e, path: e.path.replace(/\.$/, '') || '(spec)' }))
  if (!visuals.length || c.errors.length) return { ok: false, errors: tidy(c.errors.length ? c.errors : [{ path: '(spec)', message: 'Nothing to draw' }]), warnings: tidy(c.warnings) }
  return { ok: true, visuals, warnings: tidy([...c.warnings, ...visuals.map(hintFor).filter((h): h is VisualProblem => !!h)]) }
}

/** Reads a ```visual block's text: loose JSON, then validateVisual. */
export function parseVisual(source: string): VisualResult {
  if (!source.trim()) return { ok: false, errors: [{ path: '(spec)', message: 'The block is empty' }], warnings: [] }
  const json = parseLoose(source)
  if (!json.ok) return { ok: false, errors: [{ path: `line ${json.line}, column ${json.col}`, message: json.message }], warnings: [] }
  return validateVisual(json.value)
}

export { isVisualLang } from './lang.ts'

// --- as text: the terminal and shared pages ----------------------------------------------------

/** An item as words: "4× 🪵 Oak planks". */
export function itemText(it: VItem | null): string {
  if (!it) return ''
  const name = [it.emoji, it.label || (it.icon ? humanize(it.icon) : it.app ? humanize(it.app) : '')].filter(Boolean).join(' ')
  return `${it.count !== undefined && it.count !== 1 ? `${it.count}× ` : ''}${name}`
}
const fmt = (n: number) => (Math.abs(n) >= 1000 ? n.toLocaleString('en-US', { maximumFractionDigits: 1 }) : String(Math.round(n * 100) / 100))
/**
 * A number with its unit, as the progress, compare, heatmap and calendar visuals show it: a currency
 * symbol goes before with cents unless the value is whole ("€125.50", "€125"), "%" sticks on
 * ("12%"), other symbols go before and words after ("12 GB").
 */
export function withUnit(n: number, unit?: string): string {
  const u = unit?.trim()
  const money = !!u && /^\p{Sc}+$/u.test(u)
  const s = Math.abs(n).toLocaleString('en-US', money && !Number.isInteger(n) ? { minimumFractionDigits: 2, maximumFractionDigits: 2 } : { maximumFractionDigits: 2 })
  const sign = n < 0 ? '-' : ''
  if (!u) return sign + s
  if (/^[%‰°]/.test(u)) return `${sign}${s}${u}`
  return /^[^\p{L}\p{N}]+$/u.test(u) ? `${sign}${u}${s}` : `${sign}${s} ${u}`
}
/** A compare value with its unit: "€312", "12%", "5 kg". */
export const fmtCompare = withUnit
const signedNum = (n: number, unit?: string) => `${n > 0 ? '+' : n < 0 ? '-' : ''}${fmtCompare(Math.abs(n), unit)}`
const signedPct = (n: number) => `${n > 0 ? '+' : n < 0 ? '-' : ''}${fmt(Math.abs(n) >= 10 ? Math.round(Math.abs(n)) : Math.round(Math.abs(n) * 10) / 10)}%`
/** `text` is `values` and `change` together: "€312 → €380 (+€68, +22%)". */
export type CompareChange = { text: string; values: string; change: string; tone: 'good' | 'bad' | 'neutral' }
const changeTone = (diff: number, want?: Good): CompareChange['tone'] => (!diff || !want || want === 'none' ? 'neutral' : (diff > 0 ? 'up' : 'down') === want ? 'good' : 'bad')
/** A compare row's change written out, and whether it is good, bad or neutral for the given direction (a row's own wins). */
export function compareChange(row: CompareRow, unit?: string, good?: Good): CompareChange {
  const { a, b } = row
  const diff = undust((b ?? 0) - (a ?? 0))
  const make = (values: string, change: string): CompareChange => ({ text: change ? `${values} (${change})` : values, values, change, tone: changeTone(diff, row.good ?? good) })
  if (a && b) return make(`${fmtCompare(a, unit)} → ${fmtCompare(b, unit)}`, diff ? `${signedNum(diff, unit)}, ${signedPct((diff / Math.abs(a)) * 100)}` : 'no change')
  if (b) return make(fmtCompare(b, unit), 'new')
  if (a) return make(fmtCompare(a, unit), 'gone')
  return make(`${a === null ? '–' : fmtCompare(a, unit)} → ${b === null ? '–' : fmtCompare(b, unit)}`, a === 0 && b === 0 ? 'no change' : '')
}
/** The change column of a compare with several periods: the last against the one before it. */
export function compareStep(row: CompareRow, unit?: string, good?: Good): { diff: string; pct: string; tone: CompareChange['tone'] } {
  const { a, b } = row
  // A period without a number says nothing about the change, unlike a zero.
  if (a === null || b === null) return { diff: '–', pct: '', tone: 'neutral' }
  const diff = undust(b - a)
  if (!diff) return { diff: '=', pct: '', tone: 'neutral' }
  return { diff: signedNum(diff, unit), pct: a === 0 ? '' : signedPct((diff / Math.abs(a)) * 100), tone: changeTone(diff, row.good ?? good) }
}

/**
 * Where a progress row stands: a limit goes near and then over, a goal is on its way and then
 * reached. `detail` goes after the numbers, `cell` in the table's last column.
 */
export function progressState(value: number, max: number, unit?: string, goal = false): { tone: 'ok' | 'near' | 'over' | 'going' | 'reached'; detail: string; cell: string } {
  const left = undust(max - value)
  const by = withUnit(Math.abs(left), unit)
  if (goal) {
    const detail = left > 0 ? `${by} to go` : left < 0 ? `reached, ${by} extra` : 'reached'
    return { tone: left > 0 ? 'going' : 'reached', detail, cell: detail }
  }
  if (left < 0) return { tone: 'over', detail: `${by} over`, cell: `${by} over` }
  return { tone: value / max >= 0.75 ? 'near' : 'ok', detail: `${by} left`, cell: by }
}
/** The total row under a progress list, or null when it has none. */
export function progressTotal(v: Extract<Visual, { type: 'progress' }>): { value: number; max: number; goal: boolean } | null {
  if (!v.total || v.items.length < 2) return null
  const add = (key: 'value' | 'max') => undust(v.items.reduce((a, it) => a + it[key], 0))
  return { value: add('value'), max: add('max'), goal: v.items.every((it) => it.goal) }
}

/** A signed amount: "+€3,000", "-€1,600", "€0". */
export const signedAmount = signedNum
/** A part's share of the whole: "30%", "<1%". */
export function sharePct(value: number, total: number): string {
  const pct = (value / total) * 100
  return pct > 0 && pct < 1 ? '<1%' : `${Math.round(pct)}%`
}

/** Whether a table cell is only a number, with a sign, a currency and a short unit at most (or a dash for none). */
export const isNumberCell = (s: string) => /^[-+−±~]?\s*(?:\p{Sc}|[A-Z]{3}(?=\s?[-+−\d]))?\s*[-+−]?\s?[\d.,]*\d[\d.,]*\s*\S{0,4}$/u.test(s.trim()) || /^[–—]$/.test(s.trim())
/** Whether a table's last row is its result, by its first cell: "Total", "Net", "Grand total". */
export const isTotalLabel = (s: string) => /^(?:grand\s+)?(?:totals?|totaal|net|netto|sum|som|subtotal)(?:\s+(?:total|result|income|costs?|spent|spending|savings|balance|left|profit|loss|in|out|per\s+\w+))?\s*:?$/i.test(s.trim())

function treeLines(n: TreeNode, prefix: string, last: boolean, top: boolean, out: string[]) {
  out.push(top ? itemText(n) : `${prefix}${last ? '└─ ' : '├─ '}${itemText(n)}${n.note ? ` (${n.note})` : ''}`)
  const next = top ? '' : prefix + (last ? '   ' : '│  ')
  n.children.forEach((k, i) => treeLines(k, next, i === n.children.length - 1, false, out))
}

/** Ten characters of bar for a share of the whole. */
const textBar = (share: number) => '█'.repeat(Math.max(0, Math.min(10, Math.round(share * 10)))).padEnd(10)

/** A visual as plain lines of text (no colour), for the terminal and for shared pages. */
export function visualText(v: Visual): string[] {
  const out: string[] = []
  if (v.title) out.push(v.title)
  switch (v.type) {
    case 'flow': {
      const label = new Map(v.nodes.map((n) => [n.id, itemText(n) || n.id]))
      const linked = new Set<string>()
      for (const e of v.edges) {
        linked.add(e.from)
        linked.add(e.to)
        out.push(`${label.get(e.from)} ${e.dashed ? '⇢' : '→'} ${label.get(e.to)}${e.label ? `  (${e.label})` : ''}`)
      }
      for (const n of v.nodes) if (!linked.has(n.id)) out.push(label.get(n.id)!)
      break
    }
    case 'grid':
      v.grids.forEach((g, gi) => {
        if (gi) out.push('')
        if (g.title) out.push(g.title)
        const w = Math.max(1, ...g.slots.map((s) => itemText(s).length))
        const rows: string[] = []
        for (let r = 0; r < g.rows; r++) rows.push(g.slots.slice(r * g.cols, r * g.cols + g.cols).map((s) => `[${itemText(s).padEnd(w)}]`).join(' '))
        const result = g.result.map(itemText).join(', ')
        const arrow = `${g.via ? `─ ${g.via} ─▶` : '▶'} ${result}`
        if (!rows.length) out.push(arrow)
        const mid = Math.floor((rows.length - 1) / 2)
        rows.forEach((r, i) => out.push(i === mid && result ? `${r}  ${arrow}` : r))
      })
      break
    case 'tree':
      v.roots.forEach((r) => treeLines(r, '', true, true, out))
      break
    case 'timeline': {
      const hasCurrent = v.events.some((e) => e.current)
      for (const e of v.events) {
        const glyph = e.current ? '▶ ' : e.done ? '✓ ' : hasCurrent ? '○ ' : ''
        const prefix = glyph ? `${glyph}${e.when ? `${e.when} · ` : ''}` : e.when ? `${e.when} · ` : '• '
        out.push(`${prefix}${itemText(e)}${e.current ? ' (now)' : ''}${e.note ? ` — ${e.note}` : ''}`)
      }
      break
    }
    case 'chart': {
      const u = v.unit ? ` ${v.unit}` : ''
      if (v.chart === 'pie') {
        const vals = v.series[0].values.map((x) => (x !== null && x > 0 ? x : 0))
        const total = vals.reduce((a, b) => a + b, 0) || 1
        v.labels.forEach((l, i) => out.push(`${l}: ${fmt(vals[i])}${u} (${Math.round((vals[i] / total) * 100)}%)`))
      } else if (v.series.length === 1) {
        const vals = v.series[0].values
        const max = Math.max(...vals.map((x) => Math.abs(x ?? 0))) || 1
        const lw = Math.max(...v.labels.map((l) => l.length))
        v.labels.forEach((l, i) => out.push(`${l.padEnd(lw)} ${'█'.repeat(Math.round((Math.abs(vals[i] ?? 0) / max) * 20))} ${vals[i] === null ? '–' : fmt(vals[i]!) + u}`))
      } else {
        out.push(['', ...v.series.map((s) => s.name)].join(' | '))
        v.labels.forEach((l, i) => out.push([l, ...v.series.map((s) => (s.values[i] === null ? '–' : fmt(s.values[i]!) + u))].join(' | ')))
      }
      break
    }
    case 'progress': {
      const lw = Math.max(0, ...v.items.map((it) => it.label.length))
      const row = (label: string, value: number, max: number, goal?: boolean) =>
        `${label.padEnd(lw)} ${textBar(value / max)} ${withUnit(value, v.unit)} / ${withUnit(max, v.unit)} · ${progressState(value, max, v.unit, goal).detail}`
      for (const it of v.items) out.push(row(it.label, it.value, it.max, it.goal))
      const total = progressTotal(v)
      if (total) out.push(row('Total', total.value, total.max, total.goal))
      break
    }
    case 'waterfall':
      for (const r of v.rows) out.push(r.kind === 'change' || r.kind === 'gap' ? `${itemText(r)}: ${signedAmount(r.value, v.unit)} → ${withUnit(r.balance, v.unit)}` : `${itemText(r)}: ${withUnit(r.value, v.unit)}`)
      break
    case 'breakdown': {
      const rows = [...v.items.map((it) => ({ label: itemText(it), value: it.value })), ...(v.rest ? [v.rest] : [])]
      const lw = Math.max(5, ...rows.map((r) => r.label.length))
      for (const r of rows) out.push(`${r.label.padEnd(lw)} ${textBar(r.value / v.total)} ${withUnit(r.value, v.unit)} (${sharePct(r.value, v.total)})`)
      out.push(v.over ? `${withUnit(v.sum, v.unit)} of ${withUnit(v.total, v.unit)} · ${withUnit(v.over, v.unit)} over` : `Total: ${withUnit(v.total, v.unit)}`)
      break
    }
    case 'cards':
      for (const c of v.cards) out.push(`• ${[itemText(c), c.rating ? ratingText(c.rating) : '', c.value && `[${c.value}]`].filter(Boolean).join(' ')}${c.text || c.note ? ` — ${c.text ?? c.note}` : ''}${c.tags.length ? ` (${c.tags.join(', ')})` : ''}`)
      break
    case 'heatmap': {
      out.push(['', ...v.columns].join(' | '))
      v.rows.forEach((r, i) => out.push([r, ...v.columns.map((_, j) => (v.values[i]?.[j] === null || v.values[i]?.[j] === undefined ? '–' : withUnit(v.values[i]![j]!, v.unit)))].join(' | ')))
      break
    }
    case 'list': {
      const boxes = v.items.filter((it) => it.checked !== undefined)
      if (boxes.length) out.push(`${boxes.filter((it) => it.checked).length} of ${boxes.length} done`)
      let lastGroup: string | undefined
      v.items.forEach((it, i) => {
        if (it.group && it.group !== lastGroup) {
          const members = v.items.filter((m) => m.group === it.group)
          const boxed = members.filter((m) => m.checked !== undefined)
          out.push(`${it.group}${boxed.length ? ` (${boxed.filter((m) => m.checked).length}/${boxed.length})` : ''}`)
        }
        lastGroup = it.group
        const box = it.checked === undefined ? '' : it.checked ? '[x] ' : '[ ] '
        const head = [it.picture?.emoji, it.title].filter(Boolean).join(' ')
        out.push(`${v.numbered ? `${i + 1}. ` : '• '}${box}${head}${it.rating ? ` ${ratingText(it.rating)}` : ''}${it.value ? ` [${it.value}]` : ''}`)
        const pad = v.numbered ? ' '.repeat(String(i + 1).length + 2) : '  '
        if (it.text) out.push(`${pad}${it.text}`)
        for (const [l, val] of it.fields) out.push(`${pad}${l}: ${val}`)
        if (it.note) out.push(`${pad}Note: ${it.note}`)
        if (it.tags.length) out.push(`${pad}(${it.tags.join(', ')})`)
      })
      break
    }
    case 'table':
      if (v.columns.some(Boolean)) out.push(v.columns.join(' | '))
      for (const r of v.rows) out.push(r.map((it) => (it?.spark ? `${sparkText(it.spark)}${it.label ? ` ${it.label}` : ''}` : itemText(it))).join(' | '))
      break
    case 'compare':
      if (v.columns) {
        out.push(['', ...v.columns, 'Change'].join(' | '))
        for (const r of v.items) {
          const step = compareStep(r, v.unit, v.good)
          out.push([r.label, ...r.values!.map((n) => (n === null ? '–' : withUnit(n, v.unit))), [step.diff, step.pct].filter(Boolean).join(', ')].join(' | '))
        }
        break
      }
      if (v.a || v.b) out.push(`${v.a ?? 'A'} vs ${v.b ?? 'B'}`)
      for (const r of v.items) out.push(`${r.label}: ${compareChange(r, v.unit, v.good).text}`)
      break
    case 'matrix': {
      if (v.note) out.push(v.note)
      if (!v.options.length) {
        if (v.pros?.length) {
          out.push('Pros:')
          for (const x of v.pros) out.push(`• ${x}`)
        }
        if (v.cons?.length) {
          out.push('Cons:')
          for (const x of v.cons) out.push(`• ${x}`)
        }
        break
      }
      const cellText = (c: MatrixCell | null) => (!c ? '–' : c.kind === 'num' ? fmt(c.value) : c.kind === 'bool' ? (c.value ? '✓' : '✗') : c.text)
      if (v.criteria.length) {
        out.push(['', ...v.options.map((op) => op.label)].join(' | '))
        v.criteria.forEach((cr, ci) => {
          const label = cr.weight !== 1 ? `${cr.label} ×${fmt(cr.weight)}` : cr.label
          out.push([label, ...v.options.map((_, oi) => cellText(v.scores[ci]?.[oi] ?? null))].join(' | '))
        })
        if (v.totals) out.push(['Total', ...v.totals.map(fmt)].join(' | '))
      } else {
        for (const op of v.options) out.push(`• ${op.label}${op.note ? ` — ${op.note}` : ''}`)
      }
      if (v.best !== undefined) out.push(`Best pick: ${v.options[v.best]?.label ?? ''}`)
      for (const op of v.options) {
        if (v.criteria.length && op.note) out.push(`${op.label}: ${op.note}`)
        if (op.pros.length) out.push(`${op.label} pros: ${op.pros.join(', ')}`)
        if (op.cons.length) out.push(`${op.label} cons: ${op.cons.join(', ')}`)
      }
      break
    }
    case 'scene':
      if (v.caption) out.push(v.caption)
      out.push(v.scene.labels.length ? `(drawing: ${v.scene.labels.slice(0, 12).join(' · ')})` : '(drawing)')
      break
    case 'stats':
      for (const s of v.stats) {
        const arrow = s.dir === 'up' ? '▲ ' : s.dir === 'down' ? '▼ ' : ''
        out.push(`• ${[s.label, s.value].filter(Boolean).join(': ')}${s.change ? ` (${arrow}${s.change})` : ''}${s.note ? ` — ${s.note}` : ''}`)
      }
      break
    case 'status': {
      const glyph: Record<StatusState, string> = { ok: '✓', warn: '!', down: '✗', info: 'i', off: '·', pending: '…' }
      const labelOf = (id: string) => v.groups.find((g) => g.id === id)?.label ?? id
      let shown: string | undefined
      for (const it of v.items) {
        if (it.group && it.group !== shown) {
          out.push(labelOf(it.group))
          shown = it.group
        }
        out.push(`${glyph[it.state]} ${itemText(it)}${it.note ? ` — ${it.note}` : ''}`)
      }
      break
    }
    case 'calendar': {
      for (const m of v.months) {
        if (v.months.length > 1) out.push(m.title ?? `${MONTH_LABELS[m.month]} ${m.year}`)
        else if (m.title) out.push(m.title)
        for (const d of m.days) {
          const parts: string[] = []
          if (d.label) parts.push(d.label)
          if (d.value !== undefined) parts.push(withUnit(d.value, v.unit))
          if (d.mark) parts.push(d.mark)
          out.push(`${d.date}  ${parts.join(' · ')}`)
        }
      }
      break
    }
  }
  return out
}

/** Every visual in a block as text, or null when the block is not a valid spec. */
export function visualBlockText(source: string): string[] | null {
  const r = parseVisual(source)
  if (!r.ok) return null
  return r.visuals.flatMap((v, i) => (i ? ['', ...visualText(v)] : visualText(v)))
}
