// An artifact beside the chat that made it (Agents.tsx): a panel on the right of the app, resized
// by its left edge, full screen on request, and covering the chat where the app is too narrow for
// both. All three are one element with different CSS: moving a frame in the DOM loads its page
// again, and the point is to watch a running page change size.

import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type { ArtifactDetail } from '../data/artifacts'
import { getArtifact } from '../data/artifactsClient'
import { loadArtifactList, onArtifactChange } from '../data/artifactfs'
import { useLaunchers } from '../data/launchers'
import { VIEW_SIZES } from '../data/viewSizes'
import { useAccount } from '../os/account'
import { useBackLayer } from '../os/backLayers'
import { localPref } from '../os/localPref'
import { toUi } from '../os/uiScale'
import { useWM } from '../os/wm'
import { ConsoleBadge, ConsoleButton, ConsoleDock, consoleMenuItem, useArtifactConsole } from './ArtifactConsole'
import { artifactMenuItems, MenuIcon, openMenuButton } from './artifactMenu'
import { useArtifactRender, VersionPicker, ViewerFrame } from './ArtifactViewer'
import './AgentsArtifactPanel.css'

export const PANEL_MIN = 300
export const CHAT_MIN = 320

/** The width the user dragged it to, in this browser; 0: half of the room. */
const widthPref = localPref<number>('mvlos.agents.artifactWidth', (raw) => Math.max(0, Math.round(Number(raw) || 0)), String)

const PRESETS = [
  { id: 'fit', name: 'Fit' },
  { id: 'phone', name: 'Phone' },
  { id: 'tablet', name: 'Tablet' },
  { id: 'desktop', name: 'Desktop' },
  { id: 'square', name: 'Square' },
] as const
type PresetId = (typeof PRESETS)[number]['id']

const clamp = (n: number, min: number, max: number) => Math.min(Math.max(n, min), Math.max(min, max))
const SIDEBAR = ':scope > .agt-side, :scope > .agt-rail, :scope > .agp-side'

const Icon = ({ d, size = 16 }: { d: string; size?: number }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d={d} />
  </svg>
)

/** A page of this shape, to scale. */
const PageShape = ({ w, h }: { w: number; h: number }) => {
  const k = 18 / Math.max(w, h)
  return (
    <svg className="agt-artpanel-shape" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
      <rect x={12 - (w * k) / 2} y={12 - (h * k) / 2} width={w * k} height={h * k} rx="1.5" />
    </svg>
  )
}

type Props = {
  id: string
  /** The Agents app's root: the panel is its child, and takes its room there */
  root: RefObject<HTMLDivElement | null>
  phone: boolean
  onClose: () => void
  onOpenInArtifacts: (id: string) => void
  /** The thread it is beside (null: not started yet) */
  chat: string | null
  /** Whether it covers the chat (too narrow for both) */
  onCover: (cover: boolean) => void
  /** Puts text (the page's errors) in the chat's message box as a file; says why when it can't */
  onAddToMessage: (text: string) => string | null
}

export function AgentsArtifactPanel({ id, root, phone, onClose, onOpenInArtifacts, onCover, chat, onAddToMessage }: Props) {
  const wm = useWM()
  const launchers = useLaunchers()
  const account = useAccount()
  const admin = account.status === 'user' && !!account.user?.admin

  const [detail, setDetail] = useState<{ d: ArtifactDetail | null; error: string }>({ d: null, error: '' })
  const [reread, setReread] = useState(0)
  useEffect(() => {
    let alive = true
    getArtifact(id).then(
      (d) => alive && setDetail({ d, error: '' }),
      (e: Error) => alive && setDetail((s) => (/not found|404/i.test(e.message) ? { d: null, error: 'This artifact was deleted.' } : { d: s.d, error: s.d ? '' : e.message })),
    )
    return () => {
      alive = false
    }
  }, [id, reread])
  // New versions, a rename or a delete, from anywhere in this tab. The list is what reports them.
  useEffect(() => {
    void loadArtifactList().catch(() => {})
    const off = onArtifactChange((c) => c.id === id && setReread((n) => n + 1))
    return () => void off()
  }, [id])

  const d = detail.d
  // null follows the current version; a number is an older one the user chose.
  const [picked, setPicked] = useState<number | null>(null)
  const version = d ? (picked !== null && d.versionList.some((v) => v.version === picked) ? picked : d.currentVersion) : null
  const [note, setNote] = useState('')
  const seen = useRef<number | null>(null)
  useEffect(() => {
    if (!d) return
    const was = seen.current
    seen.current = d.currentVersion
    if (was === null || d.currentVersion <= was || picked !== null) return
    setNote(`Updated to v${d.currentVersion}`)
  }, [d, picked])
  useEffect(() => {
    if (!note) return
    const t = setTimeout(() => setNote(''), 5000)
    return () => clearTimeout(t)
  }, [note])

  const { render, again } = useArtifactRender(d ? d.id : null, version)
  const cons = useArtifactConsole(id, chat)
  // The network switch needs a new address.
  const network = useRef<boolean | null>(null)
  useEffect(() => {
    if (!d) return
    if (network.current !== null && network.current !== d.network) again()
    network.current = d.network
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d?.network])
  const [tick, setTick] = useState(0)

  // --- how wide, and whether both fit -------------------------------------------------------------
  const [room, setRoom] = useState(() => {
    const el = root.current
    return el ? el.clientWidth - (el.querySelector<HTMLElement>(SIDEBAR)?.offsetWidth ?? 0) : 0
  })
  useLayoutEffect(() => {
    const el = root.current
    if (!el) return
    const measure = () => setRoom(el.clientWidth - (el.querySelector<HTMLElement>(SIDEBAR)?.offsetWidth ?? 0))
    const sizes = new ResizeObserver(measure)
    const watch = () => {
      sizes.disconnect()
      sizes.observe(el)
      const side = el.querySelector(SIDEBAR)
      if (side) sizes.observe(side)
      measure()
    }
    const children = new MutationObserver(watch)
    children.observe(el, { childList: true })
    watch()
    return () => (sizes.disconnect(), children.disconnect())
  }, [root])
  const cover = phone || room < CHAT_MIN + PANEL_MIN
  const maxWidth = room - CHAT_MIN
  const stored = widthPref.use()
  const width = clamp(stored || Math.round(room / 2), PANEL_MIN, maxWidth)
  const [full, setFull] = useState(false)
  const covering = cover || full

  // The app makes room for it, and while it covers, what is under it is out of reach.
  useLayoutEffect(() => {
    const el = root.current
    if (!el) return
    el.setAttribute('data-art', cover ? 'cover' : 'side')
    el.style.setProperty('--art-w', `${width}px`)
    return () => {
      el.removeAttribute('data-art')
      el.style.removeProperty('--art-w')
    }
  }, [root, cover, width])
  const panel = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const under = covering ? Array.from(root.current?.children ?? []).filter((c) => c !== panel.current) : []
    under.forEach((c) => c.setAttribute('inert', ''))
    return () => under.forEach((c) => c.removeAttribute('inert'))
  })
  useEffect(() => onCover(cover), [cover, onCover])

  // Covering the chat, it takes the keyboard; closing gives it back to where it was.
  const closeButton = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const from = document.activeElement as HTMLElement | null
    if (cover) closeButton.current?.focus({ preventScroll: true })
    const el = panel.current
    return () => {
      const at = document.activeElement
      // After the chat is reachable again (inert is taken off above).
      if (at === document.body || el?.contains(at)) setTimeout(() => from?.isConnected && from.focus({ preventScroll: true }))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Escape leaves full screen (not from inside the frame, which keeps its keys: the button does).
  useBackLayer(full, () => setFull(false))
  useEffect(() => {
    if (!full) return
    const key = (e: KeyboardEvent) => {
      // A menu or dialog on top closes first (it is a layer of its own above this one).
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('.ctx-menu, [role="dialog"]')) return
      setFull(false)
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [full])

  // --- the drag ------------------------------------------------------------------------------------
  const [dragging, setDragging] = useState(false)
  const resize = (w: number) => widthPref.set(Math.round(clamp(w, PANEL_MIN, maxWidth)))
  const startResize = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !root.current) return
    e.preventDefault()
    // Captured, and the frame takes no pointer meanwhile: a frame swallows the events over it.
    const handle = e.currentTarget
    handle.setPointerCapture(e.pointerId)
    const right = root.current.getBoundingClientRect().right
    const grab = right - e.clientX - handle.parentElement!.getBoundingClientRect().width
    const move = (ev: PointerEvent) => resize(toUi(right - ev.clientX - grab))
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
      ArrowLeft: () => resize(width + step),
      ArrowRight: () => resize(width - step),
      Home: () => resize(PANEL_MIN),
      End: () => resize(maxWidth),
      Enter: () => widthPref.set(0),
    }
    if (!keys[e.key]) return
    e.preventDefault()
    keys[e.key]()
  }

  // --- the page's viewport --------------------------------------------------------------------------
  const [preset, setPreset] = useState<PresetId>('fit')
  const [turned, setTurned] = useState(false)
  const [stage, setStage] = useState({ w: 0, h: 0 })
  const stageRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = stageRef.current
    if (!el) return
    const measure = () => setStage({ w: el.clientWidth, h: el.clientHeight })
    const sizes = new ResizeObserver(measure)
    sizes.observe(el)
    measure()
    return () => sizes.disconnect()
  }, [])
  const named = preset === 'fit' ? null : VIEW_SIZES[preset]
  const size = named ? (turned ? { w: named.height, h: named.width } : { w: named.width, h: named.height }) : stage
  const scale = named && size.w && stage.w ? Math.min(1, stage.w / size.w, stage.h / size.h) : 1
  const presetName = PRESETS.find((p) => p.id === preset)!.name
  const canTurn = !!named && named.width !== named.height
  const sizeText = `${size.w} × ${size.h}${scale < 1 ? ` · ${Math.floor(scale * 100)}%` : ''}`

  // Picked in the menu or left through the chip, what had focus is gone: the menu button takes it.
  const menuButton = useRef<HTMLButtonElement>(null)
  const sized = (change: () => void) => () => {
    change()
    menuButton.current?.focus({ preventScroll: true })
  }
  const menu = (e: React.MouseEvent<HTMLElement>, d: ArtifactDetail, v: number) =>
    openMenuButton(e, [
      {
        label: 'Page size',
        hint: `${presetName} · ${sizeText}`,
        submenu: [
          ...PRESETS.map((p) => ({ label: p.name, checked: p.id === preset, hint: p.id === 'fit' ? 'Fills the panel' : `${VIEW_SIZES[p.id].width} × ${VIEW_SIZES[p.id].height}`, onSelect: sized(() => setPreset(p.id)) })),
          { separator: true },
          { label: 'Rotate', checked: canTurn && turned, disabled: !canTurn, onSelect: sized(() => setTurned((t) => !t)) },
        ],
      },
      { separator: true },
      { label: 'Reload', onSelect: () => (render.url ? setTick((n) => n + 1) : again()) },
      consoleMenuItem(cons),
      { label: 'Open in Artifacts', hint: 'Its own view: edit, all versions', onSelect: () => onOpenInArtifacts(d.id) },
      { separator: true },
      ...artifactMenuItems({
        d,
        v,
        admin,
        wm,
        launchers,
        onDetail: (next) => setDetail({ d: next, error: '' }),
        onDeleted: onClose,
      }),
    ])

  return (
    <aside ref={panel} className={`agt-artpanel${cover ? ' is-cover' : ''}${full ? ' is-full' : ''}${dragging ? ' is-dragging' : ''}`} aria-label={d ? `Artifact: ${d.title}` : 'Artifact'}>
      {!covering && (
        <div
          className="agt-artpanel-resize"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize the artifact panel"
          aria-valuemin={PANEL_MIN}
          aria-valuemax={Math.max(PANEL_MIN, maxWidth)}
          aria-valuenow={width}
          tabIndex={0}
          title="Drag to resize, double-click for the usual width"
          onPointerDown={startResize}
          onDoubleClick={() => widthPref.set(0)}
          onKeyDown={resizeKey}
        />
      )}
      <div className="agt-artpanel-bar" role="toolbar" aria-label="Artifact">
        {cover && !full && (
          <button ref={closeButton} type="button" className="art-btn agt-artpanel-back" onClick={onClose} aria-label="Back to the chat">
            <Icon d="M15 18l-6-6 6-6" />
            <span>Chat</span>
          </button>
        )}
        <h2 className="agt-artpanel-title" title={d?.title}>
          {d?.title ?? 'Artifact'}
        </h2>
        {/* The page's size: here on a wide panel, in the menu (with a chip while it is not Fit) on a narrow one (CSS). */}
        <span className="agt-artpanel-dims agt-artpanel-wide" title="The page's size in CSS pixels">
          {sizeText}
        </span>
        <label className="art-version agt-artpanel-wide" title="Page size">
          <span aria-hidden>{presetName}</span>
          <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M6 9l6 6 6-6" />
          </svg>
          <select className="agt-artpanel-preset" aria-label="Page size" value={preset} onChange={(e) => setPreset(e.target.value as PresetId)}>
            {PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.id === 'fit' ? p.name : `${p.name} ${VIEW_SIZES[p.id].width}×${VIEW_SIZES[p.id].height}`}
              </option>
            ))}
          </select>
        </label>
        <button type="button" className="art-btn agt-artpanel-icon agt-artpanel-wide" onClick={() => setTurned((t) => !t)} disabled={!canTurn} aria-pressed={turned} aria-label="Rotate" title="Rotate">
          <Icon d="M4 11h11v9H4zM9 4h5a6 6 0 0 1 6 6M12 1L9 4l3 3" />
        </button>
        {named && (
          <button type="button" className="art-btn agt-artpanel-icon agt-artpanel-chip" onClick={sized(() => setPreset('fit'))} aria-label={`Page size: ${presetName}. Back to Fit`} title={`${presetName} ${sizeText}: back to Fit`}>
            <PageShape w={size.w} h={size.h} />
            <span>{presetName}</span>
            <Icon d="M7 7l10 10M17 7L7 17" size={12} />
          </button>
        )}
        {/* On a narrow panel it is in the menu, which then shows its count (CSS); it comes before the rest, which stays put. */}
        <ConsoleButton c={cons} className="agt-artpanel-icon agt-artpanel-console" />
        {d && version !== null && <VersionPicker d={d} version={version} onPick={(v) => (setNote(''), setPicked(v === d.currentVersion ? null : v))} />}
        <button type="button" className="art-btn agt-artpanel-icon" onClick={() => setFull((f) => !f)} aria-pressed={full} aria-label={full ? 'Leave full screen' : 'Full screen'} title={full ? 'Leave full screen (Esc)' : 'Full screen'}>
          <Icon d={full ? 'M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5' : 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5'} />
        </button>
        {d && version !== null && (
          <button ref={menuButton} type="button" className="art-btn agt-artpanel-icon art-con-host" aria-label="Menu" aria-haspopup="menu" title="Menu" onClick={(e) => menu(e, d, version)}>
            <MenuIcon />
            <ConsoleBadge n={cons.unseen} />
          </button>
        )}
        {!cover && (
          <button ref={closeButton} type="button" className="art-btn agt-artpanel-icon" onClick={onClose} aria-label="Close the artifact" title="Close">
            <Icon d="M6 6l12 12M18 6L6 18" />
          </button>
        )}
      </div>
      <ConsoleDock c={cons} about={d && version !== null ? { id: d.id, title: d.title, version } : null} onAdd={onAddToMessage}>
        <div className={`agt-artpanel-stage${named ? ' is-preset' : ''}`} ref={stageRef}>
          <span className="agt-artpanel-note" role="status">
            {note}
          </span>
          <div className="agt-artpanel-page art-frame" style={named ? { width: size.w, height: size.h, transform: `translate(-50%, -50%) scale(${scale})` } : undefined}>
            {d ? (
              <ViewerFrame d={d} render={render} tick={String(tick)} onRetry={again} log={cons.log} />
            ) : detail.error ? (
              <div className="art-frame-state">
                <p className="art-error" role="alert">
                  {detail.error}
                </p>
                <button type="button" className="art-btn" onClick={() => setReread((n) => n + 1)}>
                  Retry
                </button>
              </div>
            ) : (
              <div className="art-frame-state muted">Loading…</div>
            )}
          </div>
        </div>
      </ConsoleDock>
    </aside>
  )
}
