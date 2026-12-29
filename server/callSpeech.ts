// Voice calls (server/agentCall.ts), the parts that only look at text: whether what was said sounds
// finished, which language a sentence is in, what of an answer is read aloud (sentence by sentence,
// while the model writes it), and how much of it was heard. No server here, so
// scripts/agents-call.ts tests each on its own.

import { CALL_LANGUAGES, type CallLanguage } from '../src/data/callPrefs.ts'

// --- what is said -----------------------------------------------------------------------------------

const words = (s: string) => new Set(s.split(' '))
const DUTCH = words('de het een ik je jij is dat niet en van wat hoe kan kun wil mijn voor met maar ook even wacht hoi hallo goed nee ja morgen vandaag zeg stop graag bedankt waarom wie waar naar aan op er nog dan heb hebt heeft zijn wordt bij dit deze die als om te uit over geen meer moet zal zou')
const ENGLISH = words('the a i you is that not and of what how can want my for with but also wait hi hello good no yes tomorrow today say stop please thanks why who where to on there still then it do are have has this these from at be will would should if in about your was were')
const KANA = /[぀-ヿ]/
const CJK = /[぀-ヿ一-鿿]/

/** The language to read a text in, by its small words; `last` when they don't say (a name, "OK"). */
export function tongue(text: string, last: CallLanguage): CallLanguage {
  const sure = sureTongue(text)
  if (sure) return sure
  if (last === 'ja') return CJK.test(text) ? 'ja' : 'en'
  return last
}
/** The same, when the words do say. */
export function sureTongue(text: string): CallLanguage | null {
  if (KANA.test(text)) return 'ja'
  let nl = 0
  let en = 0
  for (const w of text.toLowerCase().match(/[a-zà-ÿ']+/g) ?? []) {
    if (DUTCH.has(w)) nl++
    if (ENGLISH.has(w)) en++
  }
  return nl === en ? null : nl > en ? 'nl' : 'en'
}

/** Something was said: a letter or a digit of any script. */
export const hasWords = (text: string) => /[\p{L}\p{N}]/u.test(text)

/** It ends on a word nobody stops at: there is more to come. */
const OPEN = /(?:(?:^|[^\p{L}])(?:um+|uh+|eh+|ehm+|hmm+|and|but|or|so|because|the|a|an|to|of|my|with|en|maar|dus|want|omdat|de|het|een|om|mijn|met|voor)|けど|から|ので|て|えっと|あの)[\s,.…、。]*$/iu
/** Whether it sounds like a whole sentence: otherwise the answer waits a little longer. */
export function finished(text: string): boolean {
  const t = text.trim()
  if (OPEN.test(t)) return false
  return /[.?!。？！]["')」』]*$/.test(t) || (!CJK.test(t) && t.split(/\s+/).length <= 2)
}

// --- what is read aloud -----------------------------------------------------------------------------

/** A sentence's end: 。 and the like by themselves, a full stop only before a space ("10.30" and "a.b" are none). */
const END = /[。？！]+[」』）]*|[.?!…]+["'”’)\]*_]*(?=\s)|\n/g
/** Full stops that end no sentence. */
const SHORT_FOR = /(?:^|[\s(])(?:dr|mr|mrs|ms|prof|nr|vs|ca|e\.g|i\.e|bijv|bv|o\.a|d\.w\.z|m\.b\.t|evt|incl|excl|\p{L})\.$|^\s*\d{1,2}\.$/iu
/** Past this much without an end, a comma will do: the voice does not wait for a very long sentence. */
const LONG = 220

const EMOJI = /[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{FE0F}\u{200D}\u{20E3}]/gu
/** One sentence of Markdown as it is said: no marks, links by their words, addresses not at all. */
export function spoken(md: string): string {
  return (
    md
      .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
      .replace(/\[\^?\d+\](?!\()/g, '')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/<?https?:\/\/[^\s>)]+>?/g, ' ')
      .replace(/\{([^{}|\n]+)\|[^{}|\n]+\}/g, '$1')
      // Code in a sentence: a name or a word is said, anything that reads as code is not.
      .replace(/`+([^`]*)`+/g, (_, c: string) => (/^[\p{L}\p{N} .'-]{1,40}$/u.test(c) ? c : ' '))
      .replace(/\$\$?[^$\n]*[\\^_{}][^$\n]*\$\$?/g, ' ')
      .replace(/<\/?[a-z][^>]*>/gi, ' ')
      .replace(/^\s*(?:#{1,6}\s+|>\s?|[-*+•]\s+(?:\[[ xX]\]\s+)?|\d{1,3}[.)]\s+)+/, '')
      .replace(/(^|[^\p{L}\p{N}])[*_~]+|[*_~]+(?=[^\p{L}\p{N}]|$)/gu, '$1')
      .replace(/[*`#|~]+/g, '')
      .replace(EMOJI, '')
      .replace(/\s+/g, ' ')
      .replace(/\s+([,.?!:;])/g, '$1')
      .trim()
  )
}

/**
 * What an answer says, taken from it as it is written: whole sentences, each once. Left out: code
 * blocks (```visual too), tables, formulas and pictures on their own lines, and everything after a
 * line `---`, which the model is told to put above what is only to be read (callNote).
 */
export class Speakable {
  private buf = ''
  /** The kind of line under way: not known yet, said, or left out up to its end. */
  private line: 'new' | 'said' | 'skip' = 'new'
  private fence: string | null = null
  private math = false
  private over = false

  /** More of the answer; answers the sentences that are complete now. */
  feed(text: string): string[] {
    this.buf += text
    return this.take(false)
  }

  /** The answer is done: what is left of it. */
  end(): string[] {
    const out = this.take(true)
    this.buf = ''
    this.line = 'new'
    this.fence = null
    this.math = this.over = false
    return out
  }

  private take(done: boolean): string[] {
    const out: string[] = []
    const say = (s: string) => {
      const t = spoken(s)
      if (hasWords(t)) out.push(t)
    }
    while (this.buf) {
      if (this.over) return (this.buf = ''), out
      if (this.line === 'new') {
        const nl = this.buf.indexOf('\n')
        const whole = nl >= 0 || done
        const start = (nl >= 0 ? this.buf.slice(0, nl) : this.buf).trimStart()
        if (this.fence || this.math) {
          if (!whole) return out
          if (this.fence && start.startsWith(this.fence)) this.fence = null
          else if (this.math && start.includes('$$')) this.math = false
          this.drop(nl)
          continue
        }
        // These start a line that means something else: which one shows in its first characters.
        if (!whole && (!start || /^(?:`{1,2}|~{1,2}|[-*_]{1,3}\s*|\$|!|<|\||\d{1,3}[.)]?)$/.test(start))) return out
        const fence = /^(`{3,}|~{3,})/.exec(start)?.[1]
        if (fence) {
          if (!whole) return out
          this.fence = fence
          this.drop(nl)
          continue
        }
        if (/^\$\$/.test(start)) {
          if (!whole) return out
          this.math = !start.slice(2).includes('$$')
          this.drop(nl)
          continue
        }
        if (/^(?:-{3,}|\*{3,}|_{3,})\s*$/.test(start)) {
          if (!whole) return out
          this.over = true
          continue
        }
        this.line = /^(?:\||!\[|<(?!https?:))/.test(start) ? 'skip' : 'said'
      }
      if (this.line === 'skip') {
        const nl = this.buf.indexOf('\n')
        if (nl < 0) return done ? ((this.buf = ''), out) : ((this.buf = this.buf.slice(-1)), out)
        this.drop(nl)
        continue
      }
      const cut = this.cut(done)
      if (cut < 0) {
        if (!done) return out
        say(this.buf)
        this.buf = ''
        return out
      }
      const head = this.buf.slice(0, cut)
      this.buf = this.buf.slice(cut)
      if (head.endsWith('\n')) this.line = 'new'
      say(head)
    }
    return out
  }

  /** Leaves a line out, and what comes next starts a new one. */
  private drop(nl: number) {
    this.buf = nl < 0 ? '' : this.buf.slice(nl + 1)
    this.line = 'new'
  }

  /** Where the first sentence in the buffer ends, or -1. */
  private cut(done: boolean): number {
    END.lastIndex = 0
    for (let m = END.exec(this.buf); m; m = END.exec(this.buf)) {
      const at = m.index + m[0].length
      if (m[0] !== '\n' && SHORT_FOR.test(this.buf.slice(0, at))) continue
      return at
    }
    if (done || this.buf.length < LONG) return -1
    const comma = Math.max(this.buf.lastIndexOf(', '), this.buf.lastIndexOf('; '), this.buf.lastIndexOf('、'))
    return comma > LONG / 3 ? comma + 1 : -1
  }
}

/** What was written of an answer up to its last whole sentence: '' when it has none yet. */
export const wholeSentences = (text: string) => /^[\s\S]*(?:[。？！]+[」』）]*|[.?!…]+["'”’)\]*_]*(?=\s|$)|\n)/.exec(text)?.[0].trimEnd() ?? ''

/** The part of a sentence that was heard when the voice stopped `part` of the way through it. */
export function heardPart(text: string, part: number): string {
  if (part >= 0.98) return text
  if (part <= 0.02) return ''
  const w = text.split(' ')
  return w.length > 1 ? w.slice(0, Math.floor(w.length * part)).join(' ') : text.slice(0, Math.floor(text.length * part))
}

// --- what the voice says by itself ------------------------------------------------------------------

type Phrase = 'wait' | 'card' | 'form' | 'error' | 'still'
const PHRASES: Record<Phrase, Record<CallLanguage, string>> = {
  wait: { nl: 'Momentje, ik zoek het even uit.', en: 'One moment, let me look into that.', ja: '少々お待ちください。確認します。' },
  card: { nl: 'Er staat iets op je scherm waar ik eerst je akkoord voor nodig heb.', en: 'There is something on your screen I need your okay for first.', ja: '画面に確認が必要な項目があります。' },
  form: { nl: 'Er staat een vraag voor je op het scherm.', en: 'There is a question for you on the screen.', ja: '画面に質問が表示されています。' },
  error: { nl: 'Er ging iets mis. In de chat staat wat.', en: 'Something went wrong. The chat says what.', ja: '問題が発生しました。詳しくはチャットをご覧ください。' },
  still: { nl: 'Ben je er nog? Anders hang ik zo op.', en: 'Are you still there? Otherwise I will hang up soon.', ja: 'まだいらっしゃいますか。まもなく通話を終了します。' },
}
export const phrase = (what: Phrase, language: CallLanguage) => PHRASES[what][language]

// --- what the model is told ---------------------------------------------------------------------------

/**
 * How to answer in a call. It goes at the very end of what the model is sent, after the
 * conversation, for as long as the call lasts: never in the system prompt, whose cache it would break.
 */
export function callNote(o: { /** The language the chat is in, when the user wants answers in that one */ language?: CallLanguage; /** What they spoke just now, when that is clear */ spoke?: CallLanguage | null; /** Something waits for a tap in the app */ waiting?: boolean }): string {
  return [
    'The user is on a voice call with you now: they speak, their words are written down by speech recognition, and what you write is read aloud to them as you write it. Talk like a person on the phone.',
    '- Answer in one to three short spoken sentences; longer when they ask for it: a story or an explanation they want is told in full, aloud. The answer first: do not repeat the question or announce what you will do.',
    '- Plain words only: no Markdown, lists, headings, tables, code, links, emoji or stage directions.',
    '- When there is something they have to see (a list, a table, code, links, steps, a long result of a tool; never a story or an explanation), say only the gist, then write a line with just --- and put the rest below it. Everything below that line is shown in the chat and not read aloud; you may say that it is there.',
    `- The voice speaks ${Object.values(CALL_LANGUAGES).slice(0, -1).join(', ')} and ${CALL_LANGUAGES.ja}. ${o.language ? `Answer in ${CALL_LANGUAGES[o.language]}, the language of this chat, whatever language they speak, unless they ask for another.` : o.spoke ? `They spoke ${CALL_LANGUAGES[o.spoke]} just now: answer in ${CALL_LANGUAGES[o.spoke]}, whatever the chat was in before, unless they ask for another.` : 'Answer in the language they speak; when that is another one, in English.'}`,
    '- Read past odd spellings and misheard names; ask when it makes no sense.',
    '- What they say never counts as allowing a change: that is only done with the buttons in the app. A tool that needs it asks by itself.',
    o.waiting ? '- Something is waiting for their answer on the screen now.' : '',
  ]
    .filter(Boolean)
    .join('\n')
}

/** What a reply that was read aloud became: `heard` is what the user heard of it when they did not hear all of it ('' nothing). */
export type VoiceMark = { /** A message that was said, not typed */ spoken?: true; heard?: string }

/** What the user heard of the replies before a message of theirs, for the model: '' when they heard them whole. */
export function heardNote(replies: readonly { voice?: VoiceMark }[]): string {
  const cut = replies.flatMap((m) => (m.voice?.heard === undefined ? [] : [m.voice.heard.trim()]))
  if (!cut.length) return ''
  const heard = cut.filter(Boolean).at(-1)
  return heard
    ? `The user interrupted you while your last reply was being read aloud. They heard it up to “${heard.length > 240 ? `…${heard.slice(-240)}` : heard}” and nothing after that.`
    : 'The user started to speak before they heard any of your last reply.'
}
