// Finding one setting by what someone types: the matching behind the search in Settings and in the
// Agents settings. What there is to find is in settingsIndex.ts, which loads only once somebody
// searches; the box and its results are in src/apps/SettingsSearch.tsx. Plain functions, no imports,
// so scripts/settings-search.ts runs them in Node as well.
//
//  - every word has to match something, in any order; case and accents don't matter
//  - a word may be the start of a word, or a part of one from three letters on
//  - when nothing matches, small words ("how do I change the …") are left out, and then small typos
//    are allowed
//  - best first: the name, then other words for it, then its choices, then its description, then
//    where it is

/** What an account has to have before a setting is there at all (whoHas in SettingsSearch.tsx). */
export type SettingNeed = 'user' | 'admin' | 'provider' | 'python' | 'bank' | 'seafile' | 'noSeafile' | 'office' | 'code' | 'mail' | 'cloudApp' | 'touch' | 'desktop' | 'page' | 'cv'

export type Setting = {
  id: string
  /** The pane in the Settings app */
  pane: string
  /** A part of that pane: one service in Integrations */
  sub?: string
  /** The section, in the Agents settings */
  section?: string
  /** The heading it is under */
  group?: string
  name: string
  /** It is a heading, with settings under it */
  heading?: true
  text?: string
  /** What can be picked */
  options?: string[]
  /** Other words people would type for it */
  words?: string
  needs?: SettingNeed[]
  /** Its title on screen, where that isn't `name` (several: whichever is there) */
  find?: string | RegExp | (string | RegExp)[]
  /** What to unfold first when it isn't on screen: a row's fold, a `summary`, or a button that opens a form */
  via?: string[]
  /** Where to land when it isn't on screen: it is on the page of something in a list, or depends on another setting */
  on?: string
  /** It stands for the user's own things: any rows under it (or in its group) are its rows */
  many?: true
}

/** [from, to) in the text as shown */
export type Range = [number, number]
export type SettingHit = { setting: Setting; score: number; name: Range[]; snippet: { text: string; ranges: Range[] } | null }

type Folded = { text: string; at: number[] }
type Token = { text: string; from: number; to: number }

/** Lower case, without accents, and where each letter was. */
function fold(s: string): Folded {
  let text = ''
  const at: number[] = []
  let i = 0
  for (const c of s) {
    const f = c.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    for (let k = 0; k < f.length; k++) at.push(i)
    text += f
    i += c.length
  }
  at.push(s.length)
  return { text, at }
}
export const foldText = (s: string) => fold(s).text.replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim()

function tokens(s: string): Token[] {
  const f = fold(s)
  return [...f.text.matchAll(/[\p{L}\p{N}]+/gu)].map((m) => ({ text: m[0], from: f.at[m.index], to: f.at[m.index + m[0].length] }))
}

/** Edits between two words (a swap of two letters is one), or more than `max`. */
function edits(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1
  let before: number[] = []
  let last = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const row = [i]
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(last[j] + 1, row[j - 1] + 1, last[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) row[j] = Math.min(row[j], before[j - 2] + 1)
    }
    before = last
    last = row
  }
  return last[b.length]
}
/** A word without its plural. */
const one = (word: string) => word.replace(/ies$/, 'y').replace(/([^s])s$/, '$1')
const typosIn = (word: string) => (word.length < 4 ? 0 : word.length < 8 ? 1 : 2)

/** How well a typed word matches in a text (0: not), and where. */
function match(q: string, words: Token[], typos: boolean): { score: number; range: Range } | null {
  let best: { score: number; range: Range } | null = null
  const take = (score: number, from: number, to: number) => {
    if (!best || score > best.score) best = { score, range: [from, to] }
  }
  words.forEach((w, i) => {
    if (w.text === q) return take(100, w.from, w.to)
    if (w.text.startsWith(q)) return take(85, w.from, w.from + q.length)
    // "checkin" finds "check-in", "comfy ui" is two words either way.
    const next = words[i + 1]
    const over = q.length - w.text.length
    if (next && over > 1 && (w.text + next.text).startsWith(q)) return take(80, w.from, next.from + over)
    // "replies" finds "reply", and the other way round.
    if (q.length > 3 && one(q) === one(w.text)) return take(75, w.from, w.to)
    const inside = q.length >= 3 ? w.text.indexOf(q) : -1
    if (inside > 0) return take(45, w.from + inside, w.from + inside + q.length)
    const max = typos ? typosIn(q) : 0
    if (!max) return
    if (edits(q, w.text, max) <= max) take(30, w.from, w.to)
    else if (w.text.length > q.length && edits(q, w.text.slice(0, q.length), 1) <= 1) take(20, w.from, w.to)
  })
  return best
}

type Prepared = { s: Setting; name: Token[]; fullName: string; words: Token[]; options: { text: string; tokens: Token[] }[]; text: Token[]; where: Token[] }
const prepared = new WeakMap<Setting, Prepared>()
function prepare(s: Setting, where: string): Prepared {
  let p = prepared.get(s)
  if (!p) prepared.set(s, (p = { s, name: tokens(s.name), fullName: foldText(s.name), words: tokens(s.words ?? ''), options: (s.options ?? []).map((text) => ({ text, tokens: tokens(text) })), text: tokens(s.text ?? ''), where: tokens(where) }))
  return p
}

type Found = { score: number; name?: Range; text?: Range; option?: { i: number; range: Range } }
function find(q: string, p: Prepared, typos: boolean): Found | null {
  const name = match(q, p.name, typos)
  const text = match(q, p.text, typos)
  const words = match(q, p.words, typos)
  let option: Found['option']
  let optionScore = 0
  p.options.forEach((o, i) => {
    const m = match(q, o.tokens, typos)
    if (m && m.score > optionScore) (optionScore = m.score), (option = { i, range: m.range })
  })
  const where = match(q, p.where, false)
  const score = Math.max(name ? 400 + name.score : 0, words ? 300 + words.score : 0, option ? 200 + optionScore : 0, text ? 100 + text.score : 0, where ? where.score : 0)
  return score ? { score, name: name?.range, text: text?.range, option } : null
}

const LENGTH = 110
/** The part of a text around its first match, on whole words, with the matches in it. */
function cut(text: string, ranges: Range[]): { text: string; ranges: Range[] } {
  const first = ranges.length ? Math.min(...ranges.map((r) => r[0])) : 0
  let from = first > LENGTH * 0.6 ? text.lastIndexOf(' ', first - LENGTH / 3) + 1 : 0
  let to = Math.min(text.length, from + LENGTH)
  if (to < text.length) to = Math.max(text.lastIndexOf(' ', to), first + 1)
  if (to === text.length) from = Math.min(from, first)
  const lead = from ? '…' : ''
  return {
    text: `${lead}${text.slice(from, to)}${to < text.length ? '…' : ''}`,
    ranges: ranges.filter((r) => r[0] >= from && r[1] <= to).map((r) => [r[0] - from + lead.length, r[1] - from + lead.length]),
  }
}
const merge = (ranges: Range[]): Range[] =>
  ranges
    .slice()
    .sort((a, b) => a[0] - b[0])
    .reduce<Range[]>((out, r) => {
      const last = out[out.length - 1]
      if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1])
      else out.push([...r])
      return out
    }, [])

const SMALL = new Set('a an and are at be can change configure do does find for from how i in into is it its let make me my of on or set setting settings should so switch that the this to turn use want what when where which with'.split(' '))

function pass(query: string[], list: Prepared[], typos: (q: string) => boolean): SettingHit[] {
  const whole = query.join(' ')
  const hits: SettingHit[] = []
  for (const p of list) {
    const found = query.map((q) => find(q, p, typos(q)))
    if (found.some((f) => !f)) continue
    const all = found as Found[]
    let score = all.reduce((sum, f) => sum + f.score, 0) / all.length
    if (p.fullName === whole) score += 200
    else if (p.fullName.startsWith(whole)) score += 100
    // A heading comes after its own settings when both match as well.
    score -= Math.min(30, p.name.length * 2) + (p.s.heading ? 40 : 0)
    const text = merge(all.flatMap((f) => (f.text ? [f.text] : [])))
    const options = all.filter((f) => f.option && !f.text && !f.name)
    let snippet: SettingHit['snippet'] = p.s.text ? cut(p.s.text, text) : null
    if (options.length || (!snippet && p.s.options?.length)) {
      // The choice that matched, among the others.
      const names = p.s.options!
      let line = 'Choices: '
      const starts = names.map((n, i) => {
        const at = line.length
        line += `${n}${i < names.length - 1 ? ', ' : ''}`
        return at
      })
      snippet = cut(line, merge(all.flatMap((f) => (f.option ? [[starts[f.option.i] + f.option.range[0], starts[f.option.i] + f.option.range[1]] as Range] : []))))
    }
    hits.push({ setting: p.s, score, name: merge(all.flatMap((f) => (f.name ? [f.name] : []))), snippet })
  }
  return hits.sort((a, b) => b.score - a.score)
}

/** Whether every word was found in the name. */
export const inName = (h: SettingHit) => h.score >= 330 && h.name.length > 0

/** The settings that match, best first. `where`: a setting's place in words, which can be typed too. */
export function searchSettings(query: string, settings: Setting[], where: (s: Setting) => string = (s) => s.group ?? '', typos = true): SettingHit[] {
  const typed = [...new Set(tokens(query).map((t) => t.text))]
  if (!typed.length) return []
  const list = settings.map((s) => prepare(s, where(s)))
  const real = typed.filter((q) => !SMALL.has(q))
  const tries = real.length && real.length < typed.length ? [typed, real] : [typed]
  for (const q of tries) {
    const hits = pass(q, list, () => false)
    if (hits.length) return hits
  }
  if (!typos) return []
  // Typos: first only in the words found nowhere as typed, then in any of them.
  const known = (q: string) => list.some((p) => find(q, p, false))
  const q = tries[tries.length - 1]
  const missing = new Set(q.filter((x) => !known(x)))
  const hits = missing.size ? pass(q, list, (x) => missing.has(x)) : []
  return hits.length ? hits : pass(q, list, () => true)
}
