import { Icon } from './agentsSidebar/bits'
import { settingsWhere } from './agentsTarget'
import { notify } from '../os/notify'
import { MAX_SECONDS, type useDictation } from '../data/dictation'
import { addTerm, listTerms } from '../data/dictationTerms'
import { plain, suggestTerms } from '../data/vocabulary'

// The Agents message box's dictation parts (src/data/dictation.ts does the recording): the
// microphone button with what shows while it records, and the offer to learn a word the user
// corrected in dictated text.

/** A piece of dictated text as it went into the box: the box's whole text then, and where it sits. */
export type Dictated = { text: string; whole: string; a: number; b: number }

const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)
export const DICTATION_SHORTCUT = mac ? '⌘⇧Space' : 'Ctrl+Shift+Space'
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`

export function DictationButton({ d, touch }: { d: ReturnType<typeof useDictation>; touch: boolean }) {
  const recording = d.state === 'recording' || d.state === 'starting'
  const server = d.kind === 'server'
  const how = touch ? 'hold to talk, or tap to start and tap again to finish' : `hold to talk, or tap to start and tap again to finish (${DICTATION_SHORTCUT})`
  const title =
    d.kind === 'blocked'
      ? `Dictation unavailable: ${d.why ?? 'this browser cannot record here'}`
      : d.state === 'transcribing'
        ? 'Writing it down…'
        : recording
          ? server
            ? d.latched
              ? 'Recording: tap to finish, Esc or ✕ to cancel'
              : 'Recording: let go to finish, drag away or Esc to cancel'
            : 'Listening… tap to stop'
          : server
            ? `Dictate: ${how}`
            : 'Dictate: speak instead of typing'
  return (
    <span className={`agt-dict ${recording ? 'is-recording' : ''}`}>
      {recording && server && (
        <>
          <button type="button" className="agt-icon agt-dict-cancel" onPointerDown={(e) => e.preventDefault()} onClick={d.cancel} aria-label="Cancel dictation" title="Cancel (Esc): nothing is sent">
            <Icon name="close" size={14} />
          </button>
          <span className="agt-dict-meter" aria-hidden>
            <span style={{ transform: `scaleX(${Math.max(0.04, d.level)})` }} />
          </span>
          <span className="agt-dict-time" aria-label={`Recording ${Math.floor(d.elapsed)} seconds of at most ${MAX_SECONDS}`}>
            {clock(d.elapsed)}
            <span className="muted"> / {clock(MAX_SECONDS)}</span>
          </span>
        </>
      )}
      <button
        type="button"
        className={`agt-icon agt-mic is-${d.state === 'recording' || d.state === 'starting' ? 'listening' : d.state} ${d.kind === 'blocked' ? 'is-blocked' : ''}`}
        {...d.buttonProps}
        disabled={d.state === 'transcribing'}
        aria-pressed={recording}
        aria-label={recording ? (server ? 'Finish dictation' : 'Stop dictation') : d.state === 'transcribing' ? 'Writing it down' : 'Dictate'}
        title={title}
        data-dictation={d.kind ?? 'asking'}
      >
        {d.state === 'transcribing' ? <span className="agt-dict-spin" aria-hidden /> : <Icon name="mic" size={16} />}
      </button>
    </span>
  )
}

/** Pairs offered in this page's life: not again (Not now included). */
const offered = new Set<string>()

/** The part of `sent` that holds a dictated piece: what is left after the text around it that didn't change. */
function regionOf(p: Dictated, sent: string): string {
  let pre = 0
  while (pre < p.a && pre < sent.length && p.whole[pre] === sent[pre]) pre++
  let suf = 0
  const room = p.whole.length - p.b
  while (suf < room && suf < sent.length - pre && p.whole[p.whole.length - 1 - suf] === sent[sent.length - 1 - suf]) suf++
  return sent.slice(pre, sent.length - suf)
}

/** After sending: for each word the user corrected in dictated text, a one-tap "Add to your vocabulary?". Never saved without the tap. */
export async function offerVocabulary(pieces: Dictated[], sent: string) {
  let terms
  try {
    terms = await listTerms()
  } catch {
    return // signed out, or the server is away: nothing to learn into
  }
  for (const p of pieces) {
    const region = regionOf(p, sent)
    for (const s of suggestTerms(p.text, region, terms)) {
      const key = `${plain(s.term)}\u0000${s.variant ?? ''}`
      if (offered.has(key)) continue
      const have = terms.find((t) => plain(t.term) === plain(s.term))
      if (have && (!s.variant || have.variants.includes(s.variant))) continue
      offered.add(key)
      notify({
        title: `Add “${s.term}” to your vocabulary?`,
        body: s.variant ? `Dictation heard “${s.variant}”. Next time it writes ${s.term}.` : `Dictation will spell it ${s.term} from now on.`,
        sticky: true,
        buttons: [
          { label: 'Not now', onClick: () => {} },
          {
            label: 'Add',
            primary: true,
            onClick: () =>
              void addTerm(s.term, s.variant ? [s.variant] : [], 'correction').then(
                () => notify({ title: `Added “${s.term}”`, body: `${settingsWhere('Dictation')} lists your words.`, transient: true }),
                (e: Error) => notify({ title: 'Could not add it', body: e.message, transient: true }),
              ),
          },
        ],
      })
    }
  }
}
