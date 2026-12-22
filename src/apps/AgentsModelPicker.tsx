import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { favouriteNames, toggleFavourite, useFavouriteNames } from '../data/agentFavourites'
import { tokenCount, type ModelInfo } from '../data/agents'
import { MAKERS, makerOf, modelMatch, modelName, modelRawId, PROVIDER_NAMES, type MakerId, type ModelName } from '../data/agentModelNames'
import { useIsMobile } from '../os/useIsMobile'
import { useMediaQuery } from '../os/useMediaQuery'
import { BottomSheet } from './AgentsSheet'
import './AgentsModelPicker.css'
import { toUi, uiRect, viewH, viewW } from '../os/uiScale'

// The Agents composer's model picker: a rail of makers on the left (favourites first), a search
// box, and the models as rows with their pretty name (src/data/agentModelNames.ts), the provider
// under it (Ollama Cloud, ChatGPT, OpenAI API, Claude API), what they can do and a star. Starred models are
// synced with the account (src/data/agentFavourites.ts); Ctrl+1…9 picks the first nine
// while the picker or the composer has focus (Alt+1…9 stays the workspaces'). On a phone or a touch
// screen it is a bottom sheet (AgentsSheet.tsx) instead: the rail a narrow column of icons on the
// left, big rows with ✓ on the current model and ☆ to star, the model's options (the thinking
// effort) in a panel under the list, and the search at the bottom, within reach of a thumb.

type Row = { info: ModelInfo; n: ModelName }

/** The models as named rows, in rail order: by maker, then by name. */
export function namedModels(models: ModelInfo[]): Row[] {
  const order = new Map(MAKERS.map((m, i) => [m.id, i]))
  return models
    .map((info) => ({ info, n: modelName(info.name, info.label) }))
    .sort((a, b) => (order.get(a.n.maker)! - order.get(b.n.maker)!) || a.n.name.localeCompare(b.n.name, undefined, { numeric: true }) || a.n.raw.localeCompare(b.n.raw))
}

/** The favourites that are offered now, in the order they were starred: Ctrl+1…9 picks these. */
export function favouriteModels(models: ModelInfo[], favs = favouriteNames()): ModelInfo[] {
  return favs.flatMap((f) => models.filter((m) => m.name === f))
}

/** Ctrl+1…9 (no other modifier): the favourite's index, else null. */
export function favouriteKey(e: { ctrlKey: boolean; altKey: boolean; metaKey: boolean; shiftKey: boolean; code: string }): number | null {
  if (!e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return null
  const d = /^Digit([1-9])$/.exec(e.code)
  return d ? Number(d[1]) - 1 : null
}

/** A maker's letter mark, drawn in the text colour (no logos). */
export function MakerMark({ maker, size = 22 }: { maker: MakerId | 'favourites' | 'all'; size?: number }) {
  if (maker === 'favourites' || maker === 'all')
    return (
      <span className="amp-mark is-glyph" style={{ width: size, height: size }} aria-hidden>
        {maker === 'favourites' ? <Star on /> : <svg viewBox="0 0 16 16" width={size * 0.6} height={size * 0.6}><path d="M2 3h12M2 8h12M2 13h12" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>}
      </span>
    )
  const m = makerOf(maker)
  return (
    <span className={`amp-mark ${m.mark.length > 2 ? 'is-long' : ''}`} style={{ width: size, height: size }} aria-hidden>
      {m.mark}
    </span>
  )
}

function Tick() {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden>
      <path d="M3 8.5l3.2 3L13 4.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function Star({ on }: { on: boolean }) {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden>
      <path d="M8 1.6l1.9 4 4.4.5-3.3 3 .9 4.3L8 11.2l-3.9 2.2.9-4.3-3.3-3 4.4-.5z" fill={on ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
    </svg>
  )
}

/** "sees · 128k · thinks": what a model can do, as small badges. */
function Badges({ info }: { info: ModelInfo }) {
  return (
    <span className="amp-badges">
      {info.vision && <span className="amp-badge" title="Can see pictures">sees</span>}
      {!!info.efforts?.length && <span className="amp-badge" title="Thinks before it answers; the effort can be set">thinks</span>}
      {info.contextLength && <span className="amp-badge" title={`Context window: ${info.contextLength.toLocaleString()} tokens`}>{tokenCount(info.contextLength)}</span>}
    </span>
  )
}

type Props = {
  models: ModelInfo[]
  /** The thread's model ('' for a draft on the usual one) */
  value: string
  /** For a draft: the "usual one" row, with what it is now (`label`: its name, "The usual one" when not given; Settings says "Automatic") */
  usual?: { hint: string; label?: string } | null
  onPick: (name: string | null) => void
  onClose: () => void
  /** Whether the list is still loading, or failed */
  status?: string | null
  /** The pill it opens from: on a desktop it sits above it, right edges lined up */
  anchor: HTMLElement | null
  /** At most this tall on a desktop (480 when not given) */
  maxHeight?: number
  /** The model the usual one is now: it gets a "Default" badge in the sheet */
  defaultName?: string | null
  /** The sheet's Options panel, under the list (the thinking effort): changing one keeps the sheet open */
  options?: ReactNode
}

/** How many rows a group shows in the sheet before "Show more". */
const SHEET_ROWS = 8

export function ModelPicker({ models, value, usual, onPick, onClose, status, anchor, maxHeight = 480, defaultName, options }: Props) {
  const coarse = useMediaQuery('(pointer: coarse)')
  const mobile = useIsMobile() || coarse
  const [more, setMore] = useState(false)
  const favs = useFavouriteNames()
  const rows = useMemo(() => namedModels(models), [models])
  const favRows = useMemo(() => favs.flatMap((f) => rows.filter((r) => r.info.name === f)), [favs, rows])
  const makers = useMemo(() => MAKERS.filter((m) => rows.some((r) => r.n.maker === m.id)), [rows])
  const current = rows.find((r) => r.info.name === value)
  // Opens on ★ Favourites when there are any, else on all models.
  const [rail, setRail] = useState<MakerId | 'favourites' | 'all'>(() => (favs.some((f) => models.some((m) => m.name === f)) ? 'favourites' : 'all'))
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const box = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  // Where it sits (fixed, over everything like a menu): above the pill, or below when there is more room there.
  const [place, setPlace] = useState<React.CSSProperties>({ visibility: 'hidden' })
  useLayoutEffect(() => {
    if (mobile || !anchor) return setPlace({})
    const fit = () => {
      // Page pixels (the UI scale, uiScale.ts), as the list is placed.
      const r = uiRect(anchor)
      const vh = toUi(window.visualViewport?.height ?? window.innerHeight)
      const vw = viewW()
      const width = Math.min(540, vw - 16)
      const left = Math.max(8, Math.min(r.right - width, vw - width - 8))
      const above = r.top > vh - r.bottom
      const room = (above ? r.top : vh - r.bottom) - 14
      setPlace({ left, width, maxHeight: Math.max(220, Math.min(maxHeight, room)), ...(above ? { bottom: viewH() - r.top + 6 } : { top: r.bottom + 6 }) })
    }
    fit()
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [anchor, mobile, maxHeight])

  // What shows: a search looks through every maker, best first; else the rail's choice.
  const shown: Row[] = useMemo(() => {
    const q = query.trim()
    if (q)
      return rows
        .map((r) => ({ r, s: modelMatch(r.n, q, r.info.providerLabel) }))
        .filter((x) => x.s > 0)
        .sort((a, b) => b.s - a.s)
        .map((x) => x.r)
    if (rail === 'favourites') return favRows
    if (rail === 'all') return rows
    return rows.filter((r) => r.n.maker === rail)
  }, [query, rail, rows, favRows])
  // The usual one (Automatic) stays on top while searching too.
  const withUsual = !!usual && (!!query.trim() || rail === 'all' || rail === 'favourites')
  const count = shown.length + (withUsual ? 1 : 0)

  useEffect(() => (setActive(0), setMore(false)), [query, rail])
  // Opened on the current model: highlighted in the view it opened on (Favourites, or all models).
  useLayoutEffect(() => {
    const at = withUsual && !value ? 0 : shown.findIndex((r) => r.info.name === value) + (withUsual ? 1 : 0)
    if (at >= 0) setActive(at)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => {
    // A phone's keyboard would cover half the sheet: the search box waits for a tap there, and
    // the sheet takes the focus itself (BottomSheet).
    if (mobile) return
    const take = () => search.current?.focus()
    take()
    // The window puts focus back where it was after a click in it (the composer): take it again.
    const later = setTimeout(() => box.current && !box.current.contains(document.activeElement) && take(), 80)
    return () => clearTimeout(later)
  }, [mobile])
  useEffect(() => {
    list.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [active, shown])
  // A press outside closes it (the sheet has its backdrop for that).
  useEffect(() => {
    if (mobile) return
    const away = (e: PointerEvent) => {
      if (box.current && !box.current.contains(e.target as Node) && !(e.target as Element).closest?.('.agt-model-pill') && !anchor?.contains(e.target as Node)) onClose()
    }
    document.addEventListener('pointerdown', away, true)
    return () => document.removeEventListener('pointerdown', away, true)
  }, [onClose, anchor, mobile])

  const pickAt = (i: number) => {
    if (withUsual && i === 0) return onPick(null)
    const r = shown[i - (withUsual ? 1 : 0)]
    if (r) onPick(r.info.name)
  }
  const onKey = (e: React.KeyboardEvent) => {
    const fav = favouriteKey(e)
    if (fav !== null) {
      e.preventDefault()
      e.stopPropagation()
      const m = favRows[fav]
      if (m) onPick(m.info.name)
      return
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      return onClose()
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (count) setActive((a) => (a + (e.key === 'ArrowDown' ? 1 : -1) + count) % count)
      return
    }
    if (e.key === 'Enter') {
      e.preventDefault()
      return pickAt(active)
    }
  }

  const railItems: { id: MakerId | 'favourites' | 'all'; name: string; n: number }[] = [
    ...(favRows.length ? [{ id: 'favourites' as const, name: 'Favourites', n: favRows.length }] : []),
    { id: 'all', name: 'All models', n: rows.length },
    ...makers.map((m) => ({ id: m.id, name: m.name, n: rows.filter((r) => r.n.maker === m.id).length })),
  ]

  const rowFor = (r: Row, i: number, showMaker: boolean) => {
    const index = i + (withUsual ? 1 : 0)
    const favAt = favRows.findIndex((f) => f.info.name === r.info.name)
    const fav = favAt >= 0
    return (
      <div
        key={r.info.name}
        role="option"
        aria-selected={r.info.name === value}
        data-active={index === active}
        className={`amp-row ${index === active ? 'is-active' : ''} ${r.info.name === value ? 'is-current' : ''}`}
        onPointerMove={() => setActive(index)}
        onClick={() => onPick(r.info.name)}
        title={r.n.raw}
      >
        {showMaker && <MakerMark maker={r.n.maker} size={20} />}
        <span className="amp-row-text">
          <span className="amp-row-name">
            {r.n.name}
            {r.n.variant && <span className="amp-variant">{r.n.variant}</span>}
          </span>
          <span className="amp-row-sub">
            {r.info.providerLabel || PROVIDER_NAMES[r.n.provider]}
            <span className="amp-raw"> · {r.n.provider === 'custom' ? modelRawId(r.n.raw) : r.n.raw}</span>
          </span>
        </span>
        <Badges info={r.info} />
        {fav && favAt < 9 && <kbd className="amp-kbd" title={`Ctrl+${favAt + 1} picks it`}>Ctrl+{favAt + 1}</kbd>}
        <button
          type="button"
          className={`amp-star ${fav ? 'is-on' : ''}`}
          aria-label={fav ? `Remove ${r.n.name} from favourites` : `Add ${r.n.name} to favourites`}
          aria-pressed={fav}
          title={fav ? 'Favourite: Ctrl+number picks it' : 'Add to favourites'}
          onClick={(e) => {
            e.stopPropagation()
            toggleFavourite(r.info.name)
          }}
        >
          <Star on={fav} />
        </button>
      </div>
    )
  }

  // With every maker shown (no search), the list has a heading per maker.
  const grouped = !query.trim() && rail === 'all'
  let lastMaker: MakerId | null = null

  if (mobile) {
    const q = query.trim()
    const capped = !q && !more && shown.length > SHEET_ROWS + 2
    const rowsShown = capped ? shown.slice(0, SHEET_ROWS) : shown
    const here = railItems.find((m) => m.id === rail)
    const sheetRow = (r: Row, i: number) => {
      const index = i + (withUsual ? 1 : 0)
      const fav = favs.includes(r.info.name)
      const current = r.info.name === value
      const caps = [r.info.vision && 'sees', !!r.info.efforts?.length && 'thinks', r.info.contextLength && tokenCount(r.info.contextLength)].filter(Boolean).join(' · ')
      return (
        <div key={r.info.name} role="option" aria-selected={current} data-active={index === active} className={`amp-srow ${current ? 'is-current' : ''} ${index === active ? 'is-active' : ''}`} onClick={() => onPick(r.info.name)} title={r.n.raw}>
          {(q || rail === 'favourites' || rail === 'all') && <MakerMark maker={r.n.maker} size={22} />}
          <span className="amp-srow-text">
            <span className="amp-srow-name">
              <span className="amp-srow-label">{r.n.name}</span>
              {r.n.variant && <span className="amp-variant">{r.n.variant}</span>}
              {defaultName === r.info.name && <span className="amp-default">Default</span>}
            </span>
            <span className="amp-srow-sub">{[r.info.providerLabel || PROVIDER_NAMES[r.n.provider], caps].filter(Boolean).join(' · ')}</span>
          </span>
          {current && <span className="amp-tick" aria-label="Current model"><Tick /></span>}
          <button
            type="button"
            className={`amp-star ${fav ? 'is-on' : ''}`}
            aria-label={fav ? `Remove ${r.n.name} from favourites` : `Add ${r.n.name} to favourites`}
            aria-pressed={fav}
            onClick={(e) => {
              e.stopPropagation()
              toggleFavourite(r.info.name)
            }}
          >
            <Star on={fav} />
          </button>
        </div>
      )
    }
    return (
      <BottomSheet
        label="Choose a model"
        className="amp-sheet"
        onClose={onClose}
        onKeyDown={onKey}
        foot={
          <label className="amp-find">
            <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden>
              <circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
              <path d="M10.5 10.5L14 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
            <input ref={search} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find a model" aria-label="Find a model" aria-controls="amp-list" spellCheck={false} autoComplete="off" enterKeyHint="go" />
            {query && (
              <button type="button" className="amp-find-clear" onClick={() => (setQuery(''), search.current?.focus())} aria-label="Clear the search">
                ✕
              </button>
            )}
          </label>
        }
      >
        <div ref={box} className="amp-sheet-body">
          <div className="amp-srail" role="tablist" aria-label="Makers" aria-orientation="vertical">
            {railItems.map((m) => (
              <button
                key={m.id}
                type="button"
                role="tab"
                aria-selected={!q && rail === m.id}
                aria-label={`${m.name} (${m.n})`}
                className={`amp-srail-item ${!q && rail === m.id ? 'is-on' : ''}`}
                onClick={() => {
                  setQuery('')
                  setRail(m.id)
                }}
              >
                <MakerMark maker={m.id} size={24} />
              </button>
            ))}
          </div>
          <div ref={list} className="amp-slist" id="amp-list" role="listbox" aria-label="Models">
            <div className="amp-shead">
              {q ? (
                <span className="amp-shead-name">Results for “{q}”</span>
              ) : (
                <>
                  <MakerMark maker={rail} size={20} />
                  <span className="amp-shead-name">{here?.name ?? 'Models'}</span>
                </>
              )}
            </div>
            {withUsual && (
              <div role="option" aria-selected={!value} data-active={active === 0} className={`amp-srow ${!value ? 'is-current' : ''} ${active === 0 ? 'is-active' : ''}`} onClick={() => onPick(null)}>
                <span className="amp-mark is-glyph" style={{ width: 22, height: 22 }} aria-hidden>
                  <svg viewBox="0 0 16 16" width="15" height="15"><path d="M8 2v2M8 12v2M2 8h2M12 8h2M4 4l1.4 1.4M10.6 10.6L12 12M4 12l1.4-1.4M10.6 5.4L12 4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
                </span>
                <span className="amp-srow-text">
                  <span className="amp-srow-name"><span className="amp-srow-label">{usual!.label ?? 'The usual one'}</span></span>
                  <span className="amp-srow-sub">{usual!.hint}</span>
                </span>
                {!value && <span className="amp-tick" aria-label="Current choice"><Tick /></span>}
                <span className="amp-star-gap" aria-hidden />
              </div>
            )}
            {rowsShown.map(sheetRow)}
            {capped && (
              <button type="button" className="amp-more" onClick={() => setMore(true)}>
                Show {shown.length - SHEET_ROWS} more
              </button>
            )}
            {!shown.length && <p className="amp-empty muted">{status ?? (q ? `No model matches “${q}”.` : rail === 'favourites' ? 'Tap ☆ on a model to keep it here.' : 'No models.')}</p>}
            {options && (
              <section className="amp-options" aria-label="Options">
                <h4 className="amp-options-title">Options</h4>
                <div className="amp-options-panel">{options}</div>
              </section>
            )}
          </div>
        </div>
      </BottomSheet>
    )
  }

  return createPortal(
    <>
      <div ref={box} className="amp" style={place} role="dialog" aria-label="Choose a model" tabIndex={-1} onKeyDown={onKey}>
        <div className="amp-search">
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden>
            <circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
            <path d="M10.5 10.5L14 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
          <input
            ref={search}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search models…"
            aria-label="Search models"
            aria-controls="amp-list"
            spellCheck={false}
            autoComplete="off"
          />
        </div>
        <div className="amp-body">
          <div className="amp-rail" role="tablist" aria-label="Makers">
            {railItems.map((m) => (
              <button
                key={m.id}
                type="button"
                role="tab"
                aria-selected={!query.trim() && rail === m.id}
                className={`amp-rail-item ${!query.trim() && rail === m.id ? 'is-on' : ''}`}
                title={`${m.name} (${m.n})`}
                onClick={() => {
                  setQuery('')
                  setRail(m.id)
                }}
              >
                <MakerMark maker={m.id} size={24} />
              </button>
            ))}
          </div>
          <div ref={list} className="amp-list" id="amp-list" role="listbox" aria-label="Models">
            {withUsual && (
              <div role="option" aria-selected={!value} data-active={active === 0} className={`amp-row ${active === 0 ? 'is-active' : ''} ${!value ? 'is-current' : ''}`} onPointerMove={() => setActive(0)} onClick={() => onPick(null)}>
                <span className="amp-row-text">
                  <span className="amp-row-name">{usual!.label ?? 'The usual one'}</span>
                  <span className="amp-row-sub">{usual!.hint}</span>
                </span>
              </div>
            )}
            {!query.trim() && rail !== 'all' && rail !== 'favourites' && <div className="amp-heading">{makerOf(rail).name}</div>}
            {rail === 'favourites' && !query.trim() && <div className="amp-heading">Favourites</div>}
            {shown.map((r, i) => {
              const head = grouped && r.n.maker !== lastMaker
              lastMaker = r.n.maker
              return (
                <div key={r.info.name} className="amp-group">
                  {head && <div className="amp-heading">{makerOf(r.n.maker).name}</div>}
                  {rowFor(r, i, !!query.trim())}
                </div>
              )
            })}
            {!shown.length && <p className="amp-empty muted">{status ?? (query.trim() ? `No model matches “${query.trim()}”.` : rail === 'favourites' ? 'Star a model to keep it here.' : 'No models.')}</p>}
          </div>
        </div>
        <div className="amp-foot">
          <span className="amp-foot-model">{current ? <>{current.n.name}{current.n.variant && <span className="amp-variant">{current.n.variant}</span>}</> : value || (usual?.label ?? 'The usual one')}</span>
          <span className="amp-foot-hint muted">{favRows.length ? `Ctrl+1…${Math.min(9, favRows.length)} picks a favourite` : '☆ stars a favourite'}</span>
        </div>
      </div>
    </>,
    document.body,
  )
}

/**
 * A model choice in Settings (Agents → Models and Tasks): a button showing the choice, which opens
 * the composer's picker (search, makers, keyboard, a sheet on a phone) with "Automatic" pinned on
 * top. `models` are what it may offer (Ollama's only, for titles and the safety check).
 */
export function ModelSelect({ models, value, automatic, automaticLabel = 'Automatic', onChange, label, disabled }: { models: ModelInfo[]; value: string | null; /** What Automatic is now, by name */ automatic?: string; /** The name of the no-choice row ("Automatic") */ automaticLabel?: string; onChange: (v: string | null) => void; label: string; disabled?: boolean }) {
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const named = (raw: string) => {
    const n = modelName(raw, models.find((m) => m.name === raw)?.label)
    return `${n.name}${n.variant ? ` ${n.variant}` : ''}`
  }
  const text = value ? named(value) + (models.some((m) => m.name === value) ? '' : ' (not offered now)') : `${automaticLabel}${automatic ? ` (${named(automatic)})` : ''}`
  return (
    <>
      <button ref={button} type="button" className="ui-select set-select amp-select" aria-label={label} aria-haspopup="dialog" aria-expanded={open} disabled={disabled || !models.length} onClick={() => setOpen((o) => !o)} title={value ?? undefined}>
        <span className="amp-select-text">{text}</span>
        <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden>
          <path d="M2.5 4.5L6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && (
        <ModelPicker
          models={models}
          value={value ?? ''}
          usual={{ label: automaticLabel, hint: automatic ? `Now ${named(automatic)}` : automaticLabel === 'Automatic' ? 'The server picks' : 'As Settings has it' }}
          onPick={(v) => (onChange(v), setOpen(false), button.current?.focus())}
          onClose={() => (setOpen(false), button.current?.focus())}
          anchor={button.current}
          maxHeight={400}
          defaultName={automatic ?? null}
        />
      )}
    </>
  )
}
