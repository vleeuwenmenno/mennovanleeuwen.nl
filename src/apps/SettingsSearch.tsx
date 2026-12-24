import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { inName, searchSettings, type Range, type Setting, type SettingHit, type SettingNeed } from '../data/settingsSearch'
import { hasAgentProvider, hasRepoScope, useAccount, type Account } from '../os/account'
import { agentsPageMode } from '../os/agentsPageMode'
import { cvMode } from '../os/cvMode'
import { inCloudApp } from '../os/nativeApp'
import { useMailAccounts } from '../data/mail'
import { useTouchScreen } from '../os/windowPrefs'
import './SettingsSearch.css'

// The search in the Settings app and in the Agents settings: a box, and a list of single settings
// under it, each with where it is and the words that matched. One component and one matching
// function (src/data/settingsSearch.ts) for both; what there is to find (src/data/settingsIndex.ts)
// loads when the box is first used. Going to the setting is revealSetting.ts.

/** What this account has, of what a setting may need to be there. */
function useWhoHas(): (s: Setting) => boolean {
  const account = useAccount()
  const touch = useTouchScreen()
  const { accounts: mail } = useMailAccounts()
  return useMemo(() => {
    const signedIn = account.status === 'user'
    const has: Record<SettingNeed, boolean> = {
      user: signedIn,
      admin: signedIn && !!account.user?.admin,
      provider: signedIn && hasAgentProvider(account as Account),
      python: !!account.user?.python,
      bank: !!account.integrations.bank,
      seafile: !!account.seafile,
      noSeafile: signedIn && !account.seafile,
      office: !!account.seafile?.office,
      code: signedIn && hasRepoScope(account.user),
      mail: !!mail?.length,
      cloudApp: inCloudApp(),
      touch,
      page: agentsPageMode(),
      cv: cvMode(),
      desktop: !agentsPageMode(),
    }
    return (s) => (s.needs ?? []).every((n) => has[n])
  }, [account, touch, mail])
}

/** The pages (panes, sections) that match: by their name, for above the settings, and by what they are about, for below them. */
export function searchPages<T extends { id: string; label: string; keywords?: string; blurb: string }>(query: string, pages: T[]): { named: { page: T; ranges: Range[] }[]; about: { page: T; ranges: Range[] }[] } {
  const list = pages.map((p): Setting => ({ id: p.id, pane: p.id, name: p.label, words: p.keywords, text: p.blurb }))
  const of = (h: SettingHit) => ({ page: pages.find((p) => p.id === h.setting.id)!, ranges: h.name })
  const named = searchSettings(query, list).filter(inName)
  return { named: named.map(of), about: searchSettings(query, list, undefined, false).filter((h) => !named.some((n) => n.setting.id === h.setting.id)).map(of) }
}

let loaded: Setting[] | null = null
const loadIndex = () => import('../data/settingsIndex').then((m) => (loaded = m.SETTINGS))

export type Result = { key: string; title: string; ranges?: Range[]; path?: string; snippet?: { text: string; ranges: Range[] } | null; icon?: ReactNode; pick: () => void }
export type ResultGroup = { label: string; results: Result[] }

/** At most this many settings are drawn; more words find the rest. */
const MOST = 60

export type SettingsSearch = ReturnType<typeof useSettingsSearch>

/**
 * The state of one search box: what is typed, what that finds, and the keys. `mine` picks the
 * settings to look through, `path` says where one is, and `around` adds groups of its own (the panes
 * that match) before and after the settings. `slash`: whether / focuses this box now.
 */
export function useSettingsSearch(o: {
  mine: (s: Setting) => boolean
  path: (s: Setting) => string
  pick: (s: Setting) => void
  around?: (query: string) => { before?: ResultGroup; after?: ResultGroup }
  slash?: () => boolean
}) {
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(loaded)
  const [failed, setFailed] = useState(false)
  const [active, setActive] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const id = useId()
  const whoHas = useWhoHas()
  const typed = query.trim()
  const latest = useRef(o)
  latest.current = o

  const load = useCallback(() => {
    if (loaded) return setIndex(loaded)
    loadIndex().then((list) => (setIndex(list), setFailed(false)), () => setFailed(true))
  }, [])

  const { mine, path } = o
  const found = useMemo(() => (typed && index ? searchSettings(typed, index.filter((s) => mine(s) && whoHas(s)), path) : []), [typed, index, whoHas, mine, path])
  const around = typed ? o.around?.(typed) : undefined
  const groups: ResultGroup[] = !typed
    ? []
    : [
        ...(around?.before ? [around.before] : []),
        {
          label: 'Settings',
          results: found.slice(0, MOST).map((h) => ({ key: h.setting.id, title: h.setting.name, ranges: h.name, path: path(h.setting), snippet: h.snippet, pick: () => latest.current.pick(h.setting) })),
        },
        ...(around?.after ? [around.after] : []),
      ].filter((g) => g.results.length)
  const results = groups.flatMap((g) => g.results)
  const at = Math.min(active, results.length - 1)

  useEffect(() => setActive(0), [typed])
  // / focuses the box, unless something is being typed somewhere.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      const el = input.current
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented || e.isComposing || !el?.getClientRects().length) return
      const t = e.target as HTMLElement
      if (t.isContentEditable || t.closest('input:not([type="checkbox"], [type="radio"], [type="range"]), textarea, select, [role="dialog"]:not(.window), .ctx-menu')) return
      const win = el.closest('.window')
      if (win && !win.classList.contains('is-focused')) return
      if (latest.current.slash && !latest.current.slash()) return
      e.preventDefault()
      el.focus()
      el.select()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const option = (i: number) => `${id}-${i}`
  const go = (i: number) => {
    if (!results.length) return
    const next = (i + results.length) % results.length
    setActive(next)
    document.getElementById(option(next))?.scrollIntoView({ block: 'nearest' })
  }
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Escape' && query) {
      e.preventDefault()
      e.stopPropagation()
      setQuery('')
    } else if (!typed) return
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      go(at + (e.key === 'ArrowDown' ? 1 : -1))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (!e.repeat) results[at]?.pick()
    }
  }
  return { query, setQuery, typed, groups, results, at, option, input, id, load, onKeyDown, hover: setActive, more: Math.max(0, found.length - MOST), waiting: !!typed && !index && !failed, failed: failed && !index }
}

/** The box: a combobox over the results. */
export function SettingsSearchBox({ search: s, label, placeholder }: { search: SettingsSearch; label: string; placeholder: string }) {
  return (
    <div className="sfind-box" role="search">
      <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
        <circle cx="11" cy="11" r="6" />
        <path d="M20 20l-4.5-4.5" />
      </svg>
      <input
        ref={s.input}
        type="text"
        inputMode="search"
        enterKeyHint="search"
        role="combobox"
        aria-expanded={!!s.typed}
        aria-controls={s.typed ? `${s.id}-list` : undefined}
        aria-autocomplete="list"
        aria-activedescendant={s.typed && s.results.length ? s.option(s.at) : undefined}
        aria-label={label}
        placeholder={placeholder}
        value={s.query}
        onFocus={s.load}
        onChange={(e) => (s.load(), s.setQuery(e.target.value))}
        onKeyDown={s.onKeyDown}
        spellCheck={false}
        autoComplete="off"
        autoCapitalize="off"
        autoCorrect="off"
      />
      {s.query && (
        <button type="button" className="sfind-clear" aria-label="Clear the search" onClick={() => (s.setQuery(''), s.input.current?.focus())}>
          ×
        </button>
      )}
    </div>
  )
}

/** Text with its matches marked. */
export function Marked({ text, ranges = [] }: { text: string; ranges?: Range[] }) {
  const out: ReactNode[] = []
  let at = 0
  for (const [from, to] of ranges) {
    out.push(text.slice(at, from), <mark key={from}>{text.slice(from, to)}</mark>)
    at = to
  }
  return (
    <>
      {out}
      {text.slice(at)}
    </>
  )
}

/** What was found, in groups; a tap or Enter goes there. */
export function SettingsSearchResults({ search: s, label }: { search: SettingsSearch; label: string }) {
  if (!s.typed) return null
  let i = -1
  return (
    <div className="sfind">
      <div id={`${s.id}-list`} role="listbox" aria-label={label}>
        {s.groups.map((g) => (
          <div key={g.label} role="group" aria-label={g.label}>
            {s.groups.length > 1 && (
              <div className="sfind-head" aria-hidden>
                {g.label}
              </div>
            )}
            {g.results.map((r) => {
              const n = ++i
              return (
                <div key={r.key} id={s.option(n)} role="option" aria-selected={n === s.at} className={`sfind-item ${n === s.at ? 'is-on' : ''}`} onMouseMove={() => n !== s.at && s.hover(n)} onMouseDown={(e) => e.preventDefault()} onClick={r.pick}>
                  {r.icon}
                  <span className="sfind-text">
                    <strong>
                      <Marked text={r.title} ranges={r.ranges} />
                    </strong>
                    {r.path && <span className="sfind-path">{r.path}</span>}
                    {r.snippet && (
                      <span className="sfind-snippet">
                        <Marked text={r.snippet.text} ranges={r.snippet.ranges} />
                      </span>
                    )}
                  </span>
                </div>
              )
            })}
          </div>
        ))}
      </div>
      <p className="muted sfind-note" role="status">
        {s.waiting ? 'Searching…' : s.failed ? 'The search could not load. Check your connection and try again.' : !s.results.length ? `Nothing matches “${s.typed}”.` : s.more ? `And ${s.more} more: add a word to narrow it down.` : ''}
      </p>
    </div>
  )
}
