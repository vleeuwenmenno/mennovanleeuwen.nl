import { COMMON_WORDS } from './commonWords.ts'

// Dictation's personal vocabulary, the pure part: shared by the server (server/dictationTerms.ts,
// server/agentTranscribe.ts) and the page (src/data/dictation.ts), and tested in node
// (scripts/dictation-vocab.ts). No I/O here.
//
// - Ranking: a term's score is how often it was used, fading with time since it was last used.
// - Prompt: the top terms as a glossary for Whisper's `prompt`, within its token budget.
// - Correction: after transcription, spoken variants and close mishearings become the term.
// - Learning: what the user changed in dictated text, offered back as a new term.

export type TermSource = 'manual' | 'correction' | 'auto' | 'ai'
export const TERM_SOURCES: readonly TermSource[] = ['manual', 'correction', 'auto', 'ai']

export type Term = {
  id: number
  term: string
  /** How it was heard or spoken, lowercase (e.g. "savufo", "safe vuvo"). */
  variants: string[]
  source: TermSource
  origin: string | null
  createdAt: number
  lastUsedAt: number | null
  useCount: number
}

/** Limits the server enforces on every term (server/dictationTerms.ts). */
export const TERM_MAX = 64
export const VARIANTS_MAX = 10
export const TERMS_PER_USER = 2000
export const AUTO_PER_ORIGIN = 50

// ---------------------------------------------------------------------------------------------
// Languages Whisper knows: the per-user default (Settings → Agents → Dictation) must be one of them.

export const WHISPER_LANGUAGES: Record<string, string> = {
  af: 'Afrikaans', am: 'Amharic', ar: 'Arabic', as: 'Assamese', az: 'Azerbaijani', ba: 'Bashkir', be: 'Belarusian', bg: 'Bulgarian', bn: 'Bengali', bo: 'Tibetan', br: 'Breton', bs: 'Bosnian', ca: 'Catalan', cs: 'Czech', cy: 'Welsh', da: 'Danish', de: 'German', el: 'Greek', en: 'English', es: 'Spanish', et: 'Estonian', eu: 'Basque', fa: 'Persian', fi: 'Finnish', fo: 'Faroese', fr: 'French', gl: 'Galician', gu: 'Gujarati', ha: 'Hausa', haw: 'Hawaiian', he: 'Hebrew', hi: 'Hindi', hr: 'Croatian', ht: 'Haitian Creole', hu: 'Hungarian', hy: 'Armenian', id: 'Indonesian', is: 'Icelandic', it: 'Italian', ja: 'Japanese', jw: 'Javanese', ka: 'Georgian', kk: 'Kazakh', km: 'Khmer', kn: 'Kannada', ko: 'Korean', la: 'Latin', lb: 'Luxembourgish', ln: 'Lingala', lo: 'Lao', lt: 'Lithuanian', lv: 'Latvian', mg: 'Malagasy', mi: 'Maori', mk: 'Macedonian', ml: 'Malayalam', mn: 'Mongolian', mr: 'Marathi', ms: 'Malay', mt: 'Maltese', my: 'Myanmar', ne: 'Nepali', nl: 'Dutch', nn: 'Nynorsk', no: 'Norwegian', oc: 'Occitan', pa: 'Punjabi', pl: 'Polish', ps: 'Pashto', pt: 'Portuguese', ro: 'Romanian', ru: 'Russian', sa: 'Sanskrit', sd: 'Sindhi', si: 'Sinhala', sk: 'Slovak', sl: 'Slovenian', sn: 'Shona', so: 'Somali', sq: 'Albanian', sr: 'Serbian', su: 'Sundanese', sv: 'Swedish', sw: 'Swahili', ta: 'Tamil', te: 'Telugu', tg: 'Tajik', th: 'Thai', tk: 'Turkmen', tl: 'Tagalog', tr: 'Turkish', tt: 'Tatar', uk: 'Ukrainian', ur: 'Urdu', uz: 'Uzbek', vi: 'Vietnamese', yi: 'Yiddish', yo: 'Yoruba', yue: 'Cantonese', zh: 'Chinese',
}
/** A language code Whisper knows, or '' (detect it). */
export const whisperLanguage = (v: unknown): string => (typeof v === 'string' && Object.hasOwn(WHISPER_LANGUAGES, v) ? v : '')

// ---------------------------------------------------------------------------------------------
// Ranking

/** A use counts half as much after this long. */
export const HALF_LIFE_MS = 30 * 24 * 3600_000

/** How much a term deserves a place in the prompt now: uses, fading with time since the last one. */
export function termScore(t: Pick<Term, 'useCount' | 'lastUsedAt' | 'createdAt'>, now: number): number {
  const since = Math.max(0, now - (t.lastUsedAt ?? t.createdAt))
  return (1 + t.useCount) * 0.5 ** (since / HALF_LIFE_MS)
}

/** The terms, best first (ties: the newer first, then by name, so the order is stable). */
export function rankTerms<T extends Pick<Term, 'term' | 'useCount' | 'lastUsedAt' | 'createdAt'>>(terms: readonly T[], now: number): T[] {
  return [...terms].sort((a, b) => termScore(b, now) - termScore(a, now) || b.createdAt - a.createdAt || a.term.localeCompare(b.term))
}

// ---------------------------------------------------------------------------------------------
// Prompt

const CJK = /[぀-ヿ㐀-䶿一-鿿가-힯豈-﫿ｦ-ﾟ]/u
const CJK_G = new RegExp(CJK.source, 'gu')

/**
 * A conservative guess at Whisper's tokens for some text: a CJK character is about one token, other
 * text about three characters a token (Whisper's own tokenizer is not shipped to the page or server).
 */
export function estimateTokens(s: string): number {
  const cjk = s.match(CJK_G)?.length ?? 0
  const other = [...s].length - cjk
  return cjk + Math.ceil(other / 3)
}

/** Whisper reads at most 224 prompt tokens; this leaves room for the estimate being off. */
export const PROMPT_TOKENS = 200

/**
 * The glossary for Whisper's `prompt` ("NetBird, MvL OS, Savuvo.") and the terms for `hotwords`,
 * from the best-ranked terms that fit in `budget` tokens. The best term goes LAST: Whisper (and
 * faster-whisper) keep the end of a prompt that is too long, so if the estimate is ever short, the
 * least useful terms are the ones cut. With hotwords on, they share the budget (faster-whisper puts
 * both in front of the audio, and they come out of the same 448-token window as the transcript):
 * the prompt gets 70% of it and the hotwords the rest.
 */
export function buildPrompt(terms: readonly Term[], now: number, opts: { budget?: number; hotwords?: boolean } = {}): { prompt: string; hotwords: string; used: string[] } {
  const budget = opts.budget ?? PROMPT_TOKENS
  const ranked = rankTerms(terms, now)
  const fit = (limit: number) => {
    const picked: string[] = []
    let tokens = 1 // the closing full stop
    for (const t of ranked) {
      const cost = estimateTokens(t.term) + (picked.length ? 1 : 0) // ", "
      if (tokens + cost > limit) continue
      picked.push(t.term)
      tokens += cost
    }
    return picked
  }
  const promptTerms = fit(opts.hotwords ? Math.floor(budget * 0.7) : budget)
  const hotTerms = opts.hotwords ? fit(budget - Math.floor(budget * 0.7)) : []
  const prompt = promptTerms.length ? `${[...promptTerms].reverse().join(', ')}.` : ''
  return { prompt, hotwords: [...hotTerms].reverse().join(', '), used: promptTerms }
}

// ---------------------------------------------------------------------------------------------
// Words: plain forms, the common-word list, phonetic keys and edit similarity

/** Lowercase without diacritics. */
export const plain = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

/** Whether every word of `s` is an everyday Dutch or English word (src/data/commonWords.ts). */
export function isCommon(s: string): boolean {
  const words = plain(s).split(/[\s-]+/).filter(Boolean)
  return words.length > 0 && words.every((w) => COMMON_WORDS.has(w) || COMMON_WORDS.has(w.replace(/['’]s$/, '')))
}

/**
 * A sound-alike key tuned for Dutch and English: words that sound the same when spoken get the same
 * key (savufo / savuvo, netbirt / netbird, hetsner / hetzner). It is deliberately coarse; a match
 * also needs a close spelling (similarity), so the key alone never changes a word.
 */
export function phoneticKey(s: string): string {
  let k = plain(s).replace(/[^a-z]/g, '')
  k = k
    .replace(/([^aeiou])\1+/g, '$1')
    .replace(/dt$/, 't')
    .replace(/d$/, 't')
    .replace(/sch/g, 'sg')
    .replace(/ch/g, 'g')
    .replace(/gh/g, 'g')
    .replace(/ph/g, 'f')
    .replace(/th/g, 't')
    .replace(/ck/g, 'k')
    .replace(/qu/g, 'kw')
    .replace(/q/g, 'k')
    .replace(/c(?=[eiy])/g, 's')
    .replace(/c/g, 'k')
    .replace(/x/g, 'ks')
    .replace(/z/g, 's')
    .replace(/ij|ei|ey|y/g, 'Y')
    .replace(/w/g, 'v')
    .replace(/v/g, 'f')
    .replace(/oe|oo|ou|uu/g, 'u')
    .replace(/ie|ee/g, 'i')
    .replace(/aa|au/g, 'a')
    .replace(/[ei]/g, 'i')
    .replace(/[ou]/g, 'u')
    .replace(/(.)\1+/g, '$1')
    // a vowel run keeps its first vowel
    .replace(/([aiuY])[aiuY]+/g, '$1')
    // h after a vowel is not heard
    .replace(/([aiuY])h/g, '$1')
  return k
}

/** Damerau-Levenshtein distance (optimal string alignment). */
export function editDistance(a: string, b: string): number {
  const A = [...a], B = [...b]
  const d: number[][] = Array.from({ length: A.length + 1 }, (_, i) => [i, ...Array<number>(B.length).fill(0)])
  for (let j = 1; j <= B.length; j++) d[0][j] = j
  for (let i = 1; i <= A.length; i++)
    for (let j = 1; j <= B.length; j++) {
      const cost = A[i - 1] === B[j - 1] ? 0 : 1
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost)
      if (i > 1 && j > 1 && A[i - 1] === B[j - 2] && A[i - 2] === B[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1)
    }
  return d[A.length][B.length]
}

/** 1 for the same text, 0 for nothing alike: the edit distance over the longer length. */
export function similarity(a: string, b: string): number {
  const n = Math.max([...a].length, [...b].length)
  return n ? 1 - editDistance(a, b) / n : 1
}

/** A fuzzy correction needs this close a spelling, as well as the same phonetic key. */
export const FUZZY_SIMILARITY = 0.85
/** The shortest term fuzzy matching may produce. */
export const FUZZY_MIN_LENGTH = 4

// ---------------------------------------------------------------------------------------------
// Correction

/** A piece of transcript: a word (with the punctuation around it apart), or the space between. */
type Piece = { raw: string; lead: string; core: string; trail: string; space: boolean; frozen: boolean }

const URLISH = /^(?:[a-z][a-z0-9+.-]*:\/\/|www\.)|@|\/|\\|^[`'"]?[\w.-]+\.(?:[a-z]{2,6})[`'"]?$/i
const CODEISH = /[_=<>{}()[\]#$%^&*|~`]|[a-z][A-Z]{2,}|\.\w/

function pieces(text: string): Piece[] {
  return (text.match(/\s+|\S+/g) ?? []).map((raw) => {
    if (/^\s+$/.test(raw)) return { raw, lead: '', core: '', trail: '', space: true, frozen: false }
    const m = raw.match(/^([^\p{L}\p{N}]*)(.*?)([^\p{L}\p{N}]*)$/u)!
    const core = m[2]
    // Addresses, numbers and code are never touched; nor is anything but letters (and ' or - inside).
    const frozen = !core || URLISH.test(raw) || CODEISH.test(core) || /[\p{L}\p{N}][([{]|[_=<>{}#$%^&*|~`]/u.test(raw) || /\p{N}/u.test(core) || !/^[\p{L}][\p{L}'’-]*$/u.test(core) || CJK.test(core)
    return { raw, lead: m[1], core, trail: m[3], space: false, frozen }
  })
}

export type Correction = { from: string; to: string; termId: number; kind: 'variant' | 'fuzzy' }


/**
 * Puts the user's terms into a transcript: spoken variants always (whole words, case ignored; in
 * Chinese or Japanese text, anywhere), and close mishearings of Latin-script words (one to three
 * words in a row, compared without the spaces) when they sound alike AND are spelled alike. Never
 * an everyday word, an address, a number or code. The term keeps its own capitals; punctuation
 * around the words stays.
 */
export function correctTranscript(text: string, terms: readonly Term[]): { text: string; corrections: Correction[] } {
  const corrections: Correction[] = []
  if (!terms.length || !text) return { text, corrections }
  // Variants in Chinese or Japanese: exact substrings (no spaces between words there).
  let out = text
  for (const t of terms)
    for (const v of t.variants)
      if (CJK.test(v) && out.includes(v) && v !== t.term) {
        out = out.split(v).join(t.term)
        corrections.push({ from: v, to: t.term, termId: t.id, kind: 'variant' })
      }

  const ps = pieces(out)
  const words = ps.map((p, i) => ({ p, i })).filter((x) => !x.p.space)
  // Spans of words that run on with only spaces between: a phrase may not cross punctuation.
  const runOn = (a: number, b: number) => {
    for (let k = a; k < b; k++) if (words[k].p.frozen || words[k].p.trail || words[k + 1].p.lead) return false
    return !words[b].p.frozen
  }
  type Span = { at: number; n: number; term: Term; from: string; kind: Correction['kind'] }
  const latinVariants = terms.flatMap((t) => [
    ...t.variants.filter((v) => !CJK.test(v)).map((v) => ({ t, words: plain(v).split(/\s+/).filter(Boolean) })),
    // The term itself in other capitals ("netbird"), unless it is an everyday word too.
    ...(!isCommon(t.term) && !CJK.test(t.term) ? [{ t, words: plain(t.term).split(/\s+/).filter(Boolean) }] : []),
  ]).filter((v) => v.words.length > 0 && v.words.length <= 6)
  const termKeys = terms.filter((t) => !CJK.test(t.term) && [...t.term].length >= FUZZY_MIN_LENGTH && !isCommon(t.term)).map((t) => ({ t, joined: plain(t.term).replace(/[^a-z0-9]/g, ''), key: phoneticKey(t.term) }))
  const spans: Span[] = []
  for (let w = 0; w < words.length; ) {
    let found: Span | null = null
    // 1. Spoken variants (and the term in other capitals), the longest first.
    for (const v of [...latinVariants].sort((a, b) => b.words.length - a.words.length)) {
      const n = v.words.length
      if (w + n > words.length || !runOn(w, w + n - 1)) continue
      if (v.words.every((x, k) => plain(words[w + k].p.core) === x)) {
        const from = words.slice(w, w + n).map((x) => x.p.core).join(' ')
        if (from === v.t.term) break
        found = { at: w, n, term: v.t, from, kind: 'variant' }
        break
      }
    }
    // 2. Close mishearings, three words down to one.
    if (!found && termKeys.length)
      for (let n = Math.min(3, words.length - w); n >= 1 && !found; n--) {
        if (!runOn(w, w + n - 1)) continue
        const group = words.slice(w, w + n).map((x) => x.p.core)
        const common = group.filter((x) => isCommon(x)).length
        const joined = plain(group.join('')).replace(/[^a-z]/g, '')
        if (joined.length < FUZZY_MIN_LENGTH) continue
        // One word: never an everyday one. Several: most of them must be unusual, unless together
        // they spell the term exactly ("net bird" → NetBird).
        const unusual = n === 1 ? common === 0 : n - common >= Math.ceil(n / 2)
        if (!unusual && !(n > 1 && termKeys.some((t) => t.joined === joined))) continue
        const key = phoneticKey(joined)
        for (const t of termKeys) {
          if (joined === t.joined && group.join(' ') === t.t.term) continue
          if (!unusual && joined !== t.joined) continue
          if (key !== t.key || similarity(joined, t.joined) < FUZZY_SIMILARITY) continue
          // Already another term, as it is: leave it.
          if (terms.some((o) => o !== t.t && plain(o.term) === plain(group.join(' ')))) continue
          found = { at: w, n, term: t.t, from: group.join(' '), kind: 'fuzzy' }
          break
        }
      }
    if (found) {
      spans.push(found)
      w += found.n
    } else w++
  }
  if (!spans.length) return { text: out, corrections }
  const replaced = new Map<number, string>()
  const dropped = new Set<number>()
  for (const s of spans) {
    const first = words[s.at].p, last = words[s.at + s.n - 1].p
    replaced.set(words[s.at].i, `${first.lead}${s.term.term}${last.trail}`)
    for (let k = words[s.at].i + 1; k <= words[s.at + s.n - 1].i; k++) dropped.add(k)
    corrections.push({ from: s.from, to: s.term.term, termId: s.term.id, kind: s.kind })
  }
  return { text: ps.map((p, i) => (dropped.has(i) ? '' : replaced.get(i) ?? p.raw)).join(''), corrections }
}

// ---------------------------------------------------------------------------------------------
// Learning from what the user changed

/** Words with their punctuation apart, for the diff. */
const wordsOf = (s: string) => pieces(s).filter((p) => !p.space && (p.core || p.raw))

type Edit = { op: 'same' | 'del' | 'ins'; a?: number; b?: number }

/** A word-level longest-common-subsequence diff of `a` against `b`. */
export function diffWords(a: readonly string[], b: readonly string[]): Edit[] {
  const n = a.length, m = b.length
  const L: number[][] = Array.from({ length: n + 1 }, () => Array<number>(m + 1).fill(0))
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1])
  const out: Edit[] = []
  let i = 0, j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) out.push({ op: 'same', a: i++, b: j++ })
    else if (L[i + 1][j] >= L[i][j + 1]) out.push({ op: 'del', a: i++ })
    else out.push({ op: 'ins', b: j++ })
  }
  while (i < n) out.push({ op: 'del', a: i++ })
  while (j < m) out.push({ op: 'ins', b: j++ })
  return out
}

export type Suggestion = { term: string; variant: string | null }

/** A mishearing is at least this alike (spelling or sound) to what the user wrote instead. */
export const SUGGEST_SIMILARITY = 0.5

/**
 * What to offer as new terms after the user edited dictated text: each replaced span (one to three
 * words) where the new words look like a name or term (capitalised mid-sentence, CamelCase, with
 * digits, already a term, or not an everyday word) and the old ones plausibly a mishearing of them.
 * The variant is the misheard text, unless it is only everyday words (then it would replace those
 * everywhere) or only differs in capitals.
 */
export function suggestTerms(dictated: string, sent: string, terms: readonly Pick<Term, 'term' | 'variants'>[] = []): Suggestion[] {
  const A = wordsOf(dictated), B = wordsOf(sent)
  const edits = diffWords(A.map((p) => p.core || p.raw), B.map((p) => p.core || p.raw))
  const out: Suggestion[] = []
  const known = new Set(terms.map((t) => plain(t.term)))
  for (let k = 0; k < edits.length; ) {
    if (edits[k].op === 'same') { k++; continue }
    const dels: number[] = [], ins: number[] = []
    while (k < edits.length && edits[k].op !== 'same') {
      if (edits[k].op === 'del') dels.push(edits[k].a!)
      else ins.push(edits[k].b!)
      k++
    }
    if (!dels.length || !ins.length || dels.length > 3 || ins.length > 3) continue
    const newWords = ins.map((j) => B[j]), oldWords = dels.map((i) => A[i])
    if (newWords.some((p) => p.frozen && !/\p{N}/u.test(p.core)) || newWords.some((p) => !p.core)) continue
    const term = newWords.map((p) => p.core).join(' ')
    const misheard = oldWords.map((p) => p.core).join(' ')
    if (!term || [...term].length > TERM_MAX || term === misheard) continue
    const prev = ins[0] > 0 ? B[ins[0] - 1] : null
    const sentenceStart = !prev || /[.!?]$/.test(prev.raw)
    const looksLikeTerm =
      known.has(plain(term)) ||
      newWords.some((p) => /\p{N}/u.test(p.core) || /\p{Ll}\p{Lu}/u.test(p.core) || /^\p{Lu}{2,}/u.test(p.core)) ||
      newWords.some((p, i) => /^\p{Lu}/u.test(p.core) && !(i === 0 && sentenceStart)) ||
      !isCommon(term)
    if (!looksLikeTerm) continue
    // Only capitals changed at the start of a sentence: not a term.
    if (plain(term) === plain(misheard) && sentenceStart && newWords.length === 1 && isCommon(term)) continue
    const a = plain(misheard).replace(/[^\p{L}\p{N}]/gu, ''), b = plain(term).replace(/[^\p{L}\p{N}]/gu, '')
    const alike = Math.max(similarity(a, b), similarity(phoneticKey(a), phoneticKey(b)))
    if (alike < SUGGEST_SIMILARITY) continue
    const variant = plain(misheard) === plain(term) || isCommon(misheard) ? null : plain(misheard)
    if (!out.some((s) => s.term === term && s.variant === variant)) out.push({ term, variant })
  }
  return out
}

/** A spoken variant the server refuses: only everyday words would be replaced everywhere. */
export const variantProblem = (v: string): string | null => (CJK.test(v) ? null : isCommon(v) ? `“${v}” is an everyday word: it would be replaced everywhere` : null)

// ---------------------------------------------------------------------------------------------
// Names from MCP plugins (server/agentPlugins.ts seeds them as auto terms)

/**
 * Whether a string from a plugin looks like a name worth knowing: one to four words, with capitals
 * (a proper noun, CamelCase) or in CJK, not an address, path or code, and mostly not everyday words.
 * Slugs ("my-repo") and sentences ("Fix the login bug") are not.
 */
export function looksLikeName(raw: string): boolean {
  const s = raw.normalize('NFC').replace(/\s+/g, ' ').trim()
  const n = [...s].length
  if (n < 3 || n > 40 || /[\p{Cc}]/u.test(s)) return false
  if (/^[a-z][a-z0-9+.-]*:\/\/|^www\.|@|\/|\\|[_=<>{}()[\]#$%^&*|~`"]/i.test(s)) return false
  if (!/\p{L}/u.test(s)) return false
  const words = s.split(' ')
  if (words.length > 4) return false
  if (CJK.test(s)) return true
  if (!words.some((w) => /^\p{Lu}/u.test(w) || /\p{Ll}\p{Lu}/u.test(w))) return false
  const unusual = words.filter((w) => !isCommon(w)).length
  return unusual >= Math.ceil(words.length / 2)
}

/** A plugin's or server's own name as a term: "github-mcp-server" → nothing, "Linear" → "Linear". */
export function nameOfServer(raw: string): string | null {
  const s = raw.replace(/(?:^|[\s_-])(?:mcp|server)(?=$|[\s_-])/gi, ' ').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim()
  return s && looksLikeName(s) ? s : null
}

/** The string values of name / title / displayName fields anywhere in a tool's result, in order. */
export function namesIn(value: unknown, limit = 200): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  let nodes = 0
  const walk = (v: unknown, depth: number) => {
    if (out.length >= limit || depth > 8 || ++nodes > 20_000 || !v || typeof v !== 'object') return
    if (Array.isArray(v)) return v.forEach((x) => walk(x, depth + 1))
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (typeof x === 'string' && /^(name|title|display_?name)$/i.test(k)) {
        const s = x.replace(/\s+/g, ' ').trim()
        if (looksLikeName(s) && !seen.has(s.toLowerCase())) {
          seen.add(s.toLowerCase())
          out.push(s)
          if (out.length >= limit) return
        }
      } else walk(x, depth + 1)
    }
  }
  walk(value, 0)
  return out
}
