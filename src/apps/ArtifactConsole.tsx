// The JavaScript console of an artifact (README "Artifacts", Console), docked under or beside its
// frame in the Artifacts viewer, Xed's Run window and the panel beside an Agents chat. The entries
// come from src/data/artifactConsole.ts and are only ever drawn as text. The dock is a flex box with
// the frame first and the console after it, so opening, moving or resizing it never moves the frame
// in the page, which would load the artifact again.

import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { addViewer, bare, createConsoleLog, entryText, errorsText, valueText, type Branch, type ConsoleLog, type Entry, type Value } from '../data/artifactConsole'
import type { MenuItem } from '../os/ContextMenu'
import { jsonPref } from '../os/localPref'
import { useIsMobile } from '../os/useIsMobile'
import { toUi } from '../os/uiScale'
import './ArtifactConsole.css'

/** Where it is docked and how big, in this browser; 0: the usual size. */
const dockPref = jsonPref('mvlos.artifactConsole', { side: false, height: 0, width: 0 }, (v) => ({ side: v.side === true, height: Math.max(0, Math.round(Number(v.height) || 0)), width: Math.max(0, Math.round(Number(v.width) || 0)) }))

const MIN = { height: 140, width: 260 }
/** What stays of the artifact. */
const LEFT = { height: 80, width: 280 }
/** The narrowest dock that can have it at the side. */
const SIDE_FROM = 600

const clamp = (n: number, min: number, max: number) => Math.min(Math.max(n, min), Math.max(min, max))

export type ArtifactConsole = { log: ConsoleLog; open: boolean; setOpen: (open: boolean) => void; toggle: () => void; /** Errors that came in while it was closed */ unseen: number }

/** The console of the artifact on show; another artifact starts another one, closed or open as it was. `chat`: the thread it is shown beside. */
export function useArtifactConsole(id: string | null, chat: string | null = null): ArtifactConsole {
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const log = useMemo(createConsoleLog, [id])
  const [open, setOpen] = useState(false)
  useEffect(() => log.look(open), [log, open])
  useEffect(() => (id === null ? undefined : addViewer({ artifact: id, chat, log })), [id, chat, log])
  const unseen = useSyncExternalStore(log.subscribe, () => log.get().unseen)
  return { log, open, setOpen, toggle: () => setOpen((o) => !o), unseen }
}

const errorsNote = (n: number) => (n === 1 ? '1 error' : `${n > 99 ? '99+' : n} errors`)

const Icon = ({ d }: { d: string }) => (
  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d={d} />
  </svg>
)

/** The count of errors nobody has seen yet. */
export const ConsoleBadge = ({ n }: { n: number }) => (n > 0 ? <span className="art-con-badge">{n > 99 ? '99+' : n}</span> : null)

export function ConsoleButton({ c, className = '' }: { c: ArtifactConsole; className?: string }) {
  const label = `${c.open ? 'Hide' : 'Show'} the console${c.unseen ? `, ${errorsNote(c.unseen)}` : ''}`
  return (
    <button type="button" className={`art-btn art-con-toggle ${className}`} onClick={c.toggle} aria-pressed={c.open} aria-label={label} title={label}>
      <Icon d="M4 5h16v14H4zM8 9l3 3-3 3M13 15h3" />
      <ConsoleBadge n={c.unseen} />
    </button>
  )
}

export const consoleMenuItem = (c: ArtifactConsole): MenuItem => ({ label: c.open ? 'Hide console' : 'Console', hint: c.unseen ? errorsNote(c.unseen) : 'What the page logs, and its errors', onSelect: c.toggle })

type DockProps = {
  c: ArtifactConsole
  about: { id: string; title: string; version: number } | null
  /** Puts text in the chat's message box; says why when it can't. Without a chat, errors are copied. */
  onAdd?: (text: string) => string | null
  /** The frame, first and always in the same place */
  children: ReactNode
}

export function ConsoleDock({ c, about, onAdd, children }: DockProps) {
  const root = useRef<HTMLDivElement>(null)
  const [room, setRoom] = useState({ w: 0, h: 0 })
  useLayoutEffect(() => {
    const el = root.current
    if (!el) return
    const measure = () => setRoom((r) => (r.w === el.clientWidth && r.h === el.clientHeight ? r : { w: el.clientWidth, h: el.clientHeight }))
    const sizes = new ResizeObserver(measure)
    sizes.observe(el)
    measure()
    return () => sizes.disconnect()
  }, [])
  const mobile = useIsMobile()
  const pref = dockPref.use()
  const canSide = !mobile && room.w >= SIDE_FROM
  const side = pref.side && canSide
  const key = side ? 'width' : 'height'
  const max = Math.max(MIN[key], (side ? room.w : room.h) - LEFT[key])
  const size = clamp(pref[key] || (side ? Math.round(room.w * 0.4) : Math.max(220, Math.round(room.h * 0.45))), MIN[key], max)
  const resize = (n: number) => dockPref.patch({ [key]: Math.round(clamp(n, MIN[key], max)) })

  const [dragging, setDragging] = useState(false)
  const startResize = (e: React.PointerEvent<HTMLElement>) => {
    const box = root.current?.getBoundingClientRect()
    if (e.button !== 0 || !box) return
    e.preventDefault()
    // Captured, and the frame takes no pointer meanwhile (CSS): a frame swallows the events over it.
    const handle = e.currentTarget
    handle.setPointerCapture(e.pointerId)
    const at = (ev: { clientX: number; clientY: number }) => toUi(side ? box.right - ev.clientX : box.bottom - ev.clientY)
    const grab = at(e) - size
    const from = [e.clientX, e.clientY]
    let moved = false
    const move = (ev: PointerEvent) => {
      moved ||= Math.hypot(ev.clientX - from[0], ev.clientY - from[1]) > 3
      if (moved) resize(at(ev) - grab)
    }
    const end = () => {
      handle.removeEventListener('pointermove', move)
      handle.removeEventListener('pointerup', end)
      handle.removeEventListener('pointercancel', end)
      setDragging(false)
    }
    setDragging(true)
    handle.addEventListener('pointermove', move)
    handle.addEventListener('pointerup', end)
    handle.addEventListener('pointercancel', end)
  }
  const resizeKey = (e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 48 : 16
    const keys: Record<string, () => void> = {
      [side ? 'ArrowLeft' : 'ArrowUp']: () => resize(size + step),
      [side ? 'ArrowRight' : 'ArrowDown']: () => resize(size - step),
      Home: () => resize(MIN[key]),
      End: () => resize(max),
      Enter: () => dockPref.patch({ [key]: 0 }),
    }
    if (!keys[e.key]) return
    e.preventDefault()
    keys[e.key]()
  }
  const close = () => {
    // The keyboard goes back to the button that opened it, or to the menu that did.
    const app = root.current?.closest('.artifacts, .agt-artpanel')
    c.setOpen(false)
    const back = [...(app?.querySelectorAll<HTMLElement>('.art-con-toggle, [aria-label="Menu"]') ?? [])].find((b) => b.checkVisibility?.() ?? true)
    back?.focus({ preventScroll: true })
  }

  return (
    <div ref={root} className={`art-dock${side ? ' is-side' : ''}${dragging ? ' is-dragging' : ''}`}>
      {children}
      {c.open && (
        <section className="art-con" aria-label="Console" style={{ [key]: size }}>
          <div
            className="art-con-resize"
            role="separator"
            aria-orientation={side ? 'vertical' : 'horizontal'}
            aria-label="Resize the console"
            aria-valuemin={MIN[key]}
            aria-valuemax={max}
            aria-valuenow={size}
            tabIndex={0}
            title="Drag to resize, double-click for the usual size"
            onPointerDown={startResize}
            onDoubleClick={() => dockPref.patch({ [key]: 0 })}
            onKeyDown={resizeKey}
          />
          <Panel log={c.log} about={about} onAdd={onAdd} onGrab={side ? undefined : startResize} onClose={close} side={side} onSide={canSide ? () => dockPref.patch({ side: !side }) : undefined} />
        </section>
      )}
    </div>
  )
}

type Shown = 'all' | 'warn' | 'error'
const SHOWN: { id: Shown; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'warn', label: 'Warnings' },
  { id: 'error', label: 'Errors' },
]

type PanelProps = Pick<DockProps, 'about' | 'onAdd'> & { log: ConsoleLog; onGrab?: (e: React.PointerEvent<HTMLElement>) => void; onClose: () => void; side: boolean; onSide?: () => void }

function Panel({ log, about, onAdd, onGrab, onClose, side, onSide }: PanelProps) {
  const { entries } = useSyncExternalStore(log.subscribe, log.get)
  const [level, setLevel] = useState<Shown>('all')
  const [find, setFind] = useState('')
  const wanted = find.trim().toLowerCase()
  const shown = useMemo(
    () => entries.filter((e) => e.kind === 'divider' || ((level === 'all' || e.level === level) && (!wanted || `${e.text}\n${e.loc}`.toLowerCase().includes(wanted)))),
    [entries, level, wanted],
  )
  const errors = useMemo(() => entries.filter((e) => e.level === 'error' && e.kind !== 'result'), [entries])

  const [note, setNote] = useState('')
  useEffect(() => {
    if (!note) return
    const t = setTimeout(() => setNote(''), 3500)
    return () => clearTimeout(t)
  }, [note])
  const copy = (text: string) => {
    const done = navigator.clipboard?.writeText(text)
    if (!done) return setNote('This browser doesn’t allow copying here')
    done.then(
      () => setNote('Copied'),
      () => setNote('Couldn’t copy'),
    )
  }
  const hand = (list: Entry[]) => {
    if (!about) return
    const text = errorsText(list, about)
    if (!onAdd) return copy(text)
    setNote(onAdd(text) ?? 'Added to your message')
  }
  const handRef = useRef(hand)
  handRef.current = hand
  const [handOne] = useState(() => (e: Entry) => handRef.current([e]))

  // At the bottom it stays there; scrolled up, what you are reading stays put.
  const list = useRef<HTMLUListElement>(null)
  const stick = useRef(true)
  /** Where it was last put, to tell a scroll whose event is still to come. */
  const put = useRef(0)
  const [behind, setBehind] = useState(false)
  const toEnd = () => {
    stick.current = true
    setBehind(false)
    const el = list.current
    if (!el) return
    el.scrollTop = el.scrollHeight
    put.current = el.scrollTop
  }
  useLayoutEffect(() => {
    const el = list.current
    if (!stick.current || !el) return
    // Scrolled up just before these entries came: that counts, or a page that logs a lot wins every time.
    if (el.scrollTop < put.current - 1 && el.scrollHeight - el.clientHeight - el.scrollTop > 8) {
      stick.current = false
      setBehind(true)
    } else toEnd()
  }, [shown])
  useEffect(() => {
    const el = list.current
    if (!el) return
    const sizes = new ResizeObserver(() => stick.current && toEnd())
    sizes.observe(el)
    return () => sizes.disconnect()
  }, [])
  const onScroll = () => {
    const el = list.current!
    stick.current = el.scrollHeight - el.clientHeight - el.scrollTop < 8
    setBehind(!stick.current)
  }

  const what = errors.length === 1 ? 'the error' : `${errors.length} errors`
  return (
    <>
      <header className="art-con-head">
        <span className={`art-con-title${onGrab ? ' is-grab' : ''}`} onPointerDown={onGrab}>
          <span>Console</span>
        </span>
        {errors.length > 0 && about && (
          <button type="button" className="art-btn art-con-hand" onClick={() => hand(errors)} aria-label={onAdd ? `Add ${what} to your message` : `Copy ${what}`} title={onAdd ? `Add ${what} to your message, as a file` : `Copy ${what} to give to an agent`}>
            {onAdd ? 'Add errors' : 'Copy errors'}
          </button>
        )}
        <button type="button" className="art-btn art-con-icon" onClick={log.clear} disabled={!entries.length} aria-label="Clear" title="Clear">
          <Icon d="M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M5.6 5.6l12.8 12.8" />
        </button>
        <button type="button" className="art-btn art-con-icon" onClick={() => copy(entries.map(entryText).join('\n'))} disabled={!entries.length} aria-label="Copy all" title="Copy all">
          <Icon d="M9 9h11v11H9zM5 15H4V4h11v1" />
        </button>
        {onSide && (
          <button type="button" className="art-btn art-con-icon" onClick={onSide} aria-label={side ? 'Dock at the bottom' : 'Dock at the side'} title={side ? 'Dock at the bottom' : 'Dock at the side'}>
            <Icon d={side ? 'M4 4h16v16H4zM4 14h16' : 'M4 4h16v16H4zM14 4v16'} />
          </button>
        )}
        <button type="button" className="art-btn art-con-icon" onClick={onClose} aria-label="Close the console" title="Close the console">
          <Icon d="M6 6l12 12M18 6L6 18" />
        </button>
      </header>
      <div className="art-con-filter">
        <span className="art-con-levels" role="radiogroup" aria-label="Show">
          {SHOWN.map((s) => (
            <button key={s.id} type="button" role="radio" aria-checked={level === s.id} onClick={() => setLevel(s.id)}>
              {s.label}
            </button>
          ))}
        </span>
        <input type="search" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Filter" aria-label="Filter the console" autoCapitalize="off" autoCorrect="off" autoComplete="off" spellCheck={false} enterKeyHint="search" />
      </div>
      <div className="art-con-body">
        <ul ref={list} className={`art-con-list${behind ? ' is-behind' : ''}`} onScroll={onScroll} role="log" aria-live="off" aria-label="Console entries" tabIndex={0}>
          {shown.map((e) => (
            <Row key={e.id} e={e} hand={about ? handOne : null} toChat={!!onAdd} />
          ))}
          {!shown.some((e) => e.kind !== 'divider') && <li className="art-con-empty muted">{entries.some((e) => e.kind !== 'divider') ? 'Nothing matches the filter.' : 'Nothing logged, no errors.'}</li>}
        </ul>
        {behind && (
          <button type="button" className="art-btn art-con-latest" onClick={toEnd}>
            Jump to latest
          </button>
        )}
        <span className="art-con-note" role="status">
          {note}
        </span>
      </div>
      <InputLine log={log} onRun={toEnd} />
    </>
  )
}

const LEVEL_NAME = { log: '', info: 'Info', debug: 'Debug', warn: 'Warning', error: 'Error' }

const Row = memo(function Row({ e, hand, toChat }: { e: Entry; hand: ((e: Entry) => void) | null; toChat: boolean }) {
  const [stack, setStack] = useState(false)
  if (e.kind === 'divider')
    return (
      <li className="art-con-divider">
        <span>{e.text}</span>
      </li>
    )
  if (e.kind === 'more') return <li className="art-con-more muted">{e.text}</li>
  const failed = e.level === 'error'
  const canHand = failed && e.kind !== 'result' && hand
  return (
    <li className={`art-con-row is-${e.level} is-${e.kind}`} title={new Date(e.time).toLocaleTimeString()}>
      {LEVEL_NAME[e.level] && <span className="art-con-sr">{LEVEL_NAME[e.level]}: </span>}
      <div className="art-con-text">
        {e.count > 1 && (
          <span className="art-con-count" aria-label={`${e.count} times`}>
            {e.count > 9999 ? '9999+' : e.count}
          </span>
        )}
        {e.parts.length ? e.parts.map((p, i) => <Shown key={i} v={p} top={bare(e)} />) : e.text}
      </div>
      {e.loc && <span className="art-con-loc">{e.loc}</span>}
      {(e.stack || canHand) && (
        <div className="art-con-acts">
          {e.stack && (
            <button type="button" className="art-con-act" onClick={() => setStack((s) => !s)} aria-expanded={stack}>
              {stack ? '▾' : '▸'} Stack
            </button>
          )}
          {canHand && (
            <button type="button" className="art-con-act" onClick={() => hand(e)}>
              {toChat ? 'Add to message' : 'Copy for an agent'}
            </button>
          )}
        </div>
      )}
      {stack && <pre className="art-con-stack">{e.stack}</pre>}
    </li>
  )
})

/** A value: text, or an object that opens one level at a time (what was sent of it when it was logged). */
function Shown({ v, top = false }: { v: Value; top?: boolean }) {
  if (v.k === 'o' || v.k === 'a') return <Tree v={v} />
  return <span className={`art-con-v is-${top && v.k === 's' ? 'text' : v.k}`}>{valueText(v, top)}</span>
}

function Tree({ v }: { v: Branch }) {
  const [open, setOpen] = useState(false)
  if (!v.items.length) return <span className="art-con-v">{valueText(v)}</span>
  return (
    <span className={`art-con-tree${open ? ' is-open' : ''}`}>
      <button type="button" className="art-con-branch" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        {open ? '▾' : '▸'} {open ? v.v : valueText(v, false, 120)}
      </button>
      {open && (
        <span className="art-con-items">
          {v.items.map(([key, item], i) => (
            <span key={i} className="art-con-item">
              <span className="art-con-key">{key}: </span>
              <Shown v={item} />
            </span>
          ))}
          {v.more && <span className="art-con-item muted">… more</span>}
        </span>
      )}
    </span>
  )
}

/** The input line: runs in the artifact's own sandbox, and can do what the artifact can. */
function InputLine({ log, onRun }: { log: ConsoleLog; onRun: () => void }) {
  const [code, setCode] = useState('')
  const field = useRef<HTMLTextAreaElement>(null)
  // Where in the earlier lines it is, and what was typed before going there.
  const at = useRef<{ i: number; typed: string } | null>(null)
  useLayoutEffect(() => {
    const el = field.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [code])
  const run = () => {
    if (!code.trim()) return
    log.run(code)
    at.current = null
    setCode('')
    onRun()
  }
  const recall = (step: number) => {
    const { history } = log.get()
    const i = (at.current?.i ?? history.length) + step
    if (i < 0 || i > history.length) return false
    at.current ??= { i, typed: code }
    at.current.i = i
    setCode(i === history.length ? at.current.typed : history[i])
    requestAnimationFrame(() => field.current?.setSelectionRange(field.current.value.length, field.current.value.length))
    return true
  }
  const onKey = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || e.altKey || e.ctrlKey || e.metaKey) return
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      run()
      return
    }
    const el = e.currentTarget
    if (e.shiftKey || el.selectionStart !== el.selectionEnd) return
    // Up on the first line and Down on the last: elsewhere they move the caret.
    if ((e.key === 'ArrowUp' && !code.slice(0, el.selectionStart).includes('\n') && recall(-1)) || (e.key === 'ArrowDown' && at.current && !code.slice(el.selectionEnd).includes('\n') && recall(1))) e.preventDefault()
  }
  return (
    <form
      className="art-con-input"
      onSubmit={(e) => {
        e.preventDefault()
        run()
      }}
    >
      <span aria-hidden>›</span>
      <textarea
        ref={field}
        value={code}
        rows={1}
        onChange={(e) => {
          at.current = null
          setCode(e.target.value)
        }}
        onKeyDown={onKey}
        placeholder="Run JavaScript"
        aria-label="Run JavaScript in the artifact"
        autoCapitalize="off"
        autoCorrect="off"
        autoComplete="off"
        spellCheck={false}
        enterKeyHint="go"
      />
      <button type="submit" className="art-btn art-con-run" disabled={!code.trim()} onPointerDown={(e) => e.preventDefault()}>
        Run
      </button>
    </form>
  )
}
