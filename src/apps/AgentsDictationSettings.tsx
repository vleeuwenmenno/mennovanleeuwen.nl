import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import { setAgentSettings, useAgentSettings } from '../data/agents'
import { recordProblem, serverBackend, speechRecognition, type ServerBackend } from '../data/dictation'
import { addTerm, deleteAutoTerms, deleteTerm, editTerm, listTerms, TERMS_EVENT } from '../data/dictationTerms'
import { WHISPER_LANGUAGES, type Term, type TermSource } from '../data/vocabulary'
import { useAccount } from '../os/account'
import { ask } from '../os/Dialogs'
import { Select } from '../os/Select'
import { DICTATION_SHORTCUT } from './AgentsDictation'

// Settings → Agents → Dictation: the language dictation listens for, which way it is written down
// here, and the account's vocabulary (server/dictationTerms.ts) to look through and edit.

const FIRST = ['nl', 'en', 'ja']
const LANGUAGES = [
  { value: '', label: 'Detect it' },
  ...FIRST.map((c) => ({ value: c, label: WHISPER_LANGUAGES[c] })),
  ...Object.entries(WHISPER_LANGUAGES)
    .filter(([c]) => !FIRST.includes(c))
    .sort((a, b) => a[1].localeCompare(b[1]))
    .map(([value, label]) => ({ value, label })),
]
const SOURCE: Record<TermSource, string> = { manual: 'Added', correction: 'Learned', auto: 'Auto', ai: 'Agent' }
const splitVariants = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean)

/** Which way dictation is written down in this browser, in words. Never the server's address. */
function useBackendLine(language: string): { short: string; help: string } {
  const [line, set] = useState({ short: 'Checking…', help: '' })
  const setLine = (short: string, help = '') => set({ short, help })
  useEffect(() => {
    let alive = true
    void serverBackend(language).then((b: ServerBackend | null) => {
      if (!alive) return
      const problem = recordProblem()
      if (b === 'speech' && !problem) setLine('Self-hosted, fast', `Recordings are written down on this site’s own server by the speech service of voice calls, and corrected with your vocabulary; the audio stays there.${language ? '' : ' It detects European languages, Japanese, Chinese and Korean: pick another one to have it written down the slower way, which knows more.'}`)
      else if (b === 'self-hosted' && !problem) setLine('Self-hosted', 'Recordings are written down on this site’s own server, with your vocabulary; the audio stays there.')
      else if (speechRecognition()) setLine('This browser', 'The browser’s own speech recognition writes it down, in the browser’s language; your vocabulary does not apply there.')
      else if (b === 'openai' && !problem) setLine('OpenAI', 'OpenAI writes it down with your API key; your vocabulary goes along as a hint.')
      else if (b && problem) setLine('Unavailable', problem)
      else setLine('Unavailable', 'Add an OpenAI API key (Images), or use Chrome, Edge or Safari.')
    })
    return () => {
      alive = false
    }
  }, [language])
  return line
}

export function DictationSettings() {
  const account = useAccount()
  const settings = useAgentSettings()
  const backend = useBackendLine(settings.dictationLanguage)
  const [terms, setTerms] = useState<Term[] | null>(null)
  const [query, setQuery] = useState('')
  const [term, setTerm] = useState('')
  const [variants, setVariants] = useState('')
  const [editing, setEditing] = useState<{ id: number; term: string; variants: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const signedIn = account.status === 'user'

  const load = useCallback(() => {
    if (!signedIn) return
    listTerms(true).then(setTerms, (e: Error) => setError(e.message))
  }, [signedIn])
  useEffect(() => {
    load()
    window.addEventListener(TERMS_EVENT, load)
    return () => window.removeEventListener(TERMS_EVENT, load)
  }, [load])

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    return (terms ?? []).filter((t) => !q || t.term.toLowerCase().includes(q) || t.variants.some((v) => v.includes(q)))
  }, [terms, query])
  const autos = (terms ?? []).filter((t) => t.source === 'auto').length

  const run = (p: Promise<unknown>) => p.then(() => setError(null), (e: Error) => setError(e.message))
  const add = (e: FormEvent) => {
    e.preventDefault()
    if (!term.trim()) return
    void run(addTerm(term, splitVariants(variants)).then(() => (setTerm(''), setVariants(''))))
  }
  const save = (e: FormEvent) => {
    e.preventDefault()
    if (!editing) return
    void run(editTerm(editing.id, { term: editing.term, variants: splitVariants(editing.variants) }).then(() => setEditing(null)))
  }
  const removeAuto = async () => {
    if (!(await ask({ title: `Remove ${autos} auto-added term${autos === 1 ? '' : 's'}?`, body: 'They are not added again by themselves. Terms you added, learned or let the agent add stay.', confirm: 'Remove', danger: true }))) return
    void run(deleteAutoTerms())
  }

  return (
    <>
      <ul className="set-list">
        <li className="set-row">
          <span className="set-row-text">
            <strong>Language</strong>
            <span className="muted">Detected, unless you pick one</span>
          </span>
          <Select className="set-select" value={settings.dictationLanguage} onChange={(dictationLanguage) => setAgentSettings({ dictationLanguage })} aria-label="Dictation language" options={LANGUAGES} />
        </li>
        <li className="set-row">
          <span className="set-row-text">
            <strong>Written down by</strong>
            <span className="muted">{backend.short}</span>
          </span>
        </li>
      </ul>
      <p className="muted set-help">
        {backend.help} Detecting the language works for Dutch, English, Japanese and most others; pick one if short recordings come out in the wrong language.
      </p>
      <p className="muted set-help">
        Hold the microphone in the message box to talk and let go to write it down, or tap it to start and tap again to finish ({DICTATION_SHORTCUT} works the same in the Agents window). Esc, the ✕ or letting go away from the button cancels. The text goes in the box for you to check: it is never sent by itself.
      </p>

      <h4 className="set-subhead">Vocabulary</h4>
      <p className="muted set-help">
        Names and words dictation should get right, with how they tend to be misheard. What dictation writes is corrected with them, and speech recognition that takes a hint gets them as one. When you correct a dictated word before sending, you are asked whether to add it.
      </p>
      {!signedIn ? (
        <p className="muted">Sign in to keep a vocabulary.</p>
      ) : (
        <>
          <form className="set-form agt-vocab-add" onSubmit={add}>
            <input value={term} onChange={(e) => setTerm(e.target.value)} placeholder="Word, e.g. NetBird" aria-label="New word" maxLength={64} />
            <input value={variants} onChange={(e) => setVariants(e.target.value)} placeholder="Heard as (optional, comma separated)" aria-label="How it is misheard" />
            <button className="btn btn-small btn-primary" disabled={!term.trim()}>
              Add
            </button>
          </form>
          {error && <p className="t-red copyable">{error}</p>}
          {terms && terms.length > 0 && <input className="set-search" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={`Search ${terms.length} word${terms.length === 1 ? '' : 's'}`} aria-label="Search the vocabulary" />}
          {terms === null ? (
            <p className="muted">Loading…</p>
          ) : !shown.length ? (
            <p className="muted">{query ? 'Nothing matches.' : 'No words yet.'}</p>
          ) : (
            <ul className="set-list agt-vocab">
              {shown.map((t) =>
                editing?.id === t.id ? (
                  <li key={t.id} className="set-row">
                    <form className="set-form agt-vocab-edit" onSubmit={save}>
                      <input value={editing.term} onChange={(e) => setEditing({ ...editing, term: e.target.value })} aria-label="Word" maxLength={64} />
                      <input value={editing.variants} onChange={(e) => setEditing({ ...editing, variants: e.target.value })} placeholder="Heard as, comma separated" aria-label="How it is misheard" />
                      <span className="agt-vocab-buttons">
                        <button type="button" className="btn btn-small" onClick={() => setEditing(null)}>
                          Cancel
                        </button>
                        <button className="btn btn-small btn-primary">Save</button>
                      </span>
                    </form>
                  </li>
                ) : (
                  <li key={t.id} className="set-row">
                    <span className="set-row-text">
                      <strong>
                        {t.term}
                        <span className="set-badge" title={t.origin ?? undefined}>{SOURCE[t.source]}</span>
                      </strong>
                      <span className="muted">
                        {t.variants.length ? `Heard as ${t.variants.join(', ')}` : 'No variants'} · used {t.useCount}×
                      </span>
                    </span>
                    <span className="agt-vocab-buttons">
                      <button className="btn btn-small" onClick={() => setEditing({ id: t.id, term: t.term, variants: t.variants.join(', ') })} aria-label={`Edit ${t.term}`}>
                        Edit
                      </button>
                      <button className="btn btn-small" onClick={() => void run(deleteTerm(t.id))} aria-label={`Delete ${t.term}`}>
                        Delete
                      </button>
                    </span>
                  </li>
                ),
              )}
            </ul>
          )}
          {autos > 0 && (
            <button className="btn btn-small" onClick={() => void removeAuto()}>
              Remove all auto terms ({autos})
            </button>
          )}
        </>
      )}
    </>
  )
}
