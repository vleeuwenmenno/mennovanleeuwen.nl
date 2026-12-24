import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useBackLayer } from '../os/backLayers'
import { useWM, type WinState } from '../os/wm'
import './Artifacts.css'

// What an installed artifact's window (the `installed` mode of Artifacts.tsx) lays over its frame:
// a bar that hides itself, and full screen. Neither ever moves the frame in the page, so the
// artifact keeps running.

/** How long the bar stays after it comes up by itself or by a tap. */
const STAY = 3000
/** How long it stays once the pointer or the keyboard has left it. */
const LINGER = 1500

/** Browsers with `:open` can say whether a select's list is up; elsewhere a focused one counts as open. */
const KNOWS_OPEN = typeof CSS !== 'undefined' && !!CSS.supports?.('selector(select:open)')

type BarProps = {
  /** The bar shows for a moment each time this turns true (the artifact is there) */
  ready: boolean
  /** Filling the screen: the very top edge brings the bar back too */
  full: boolean
  /** The handle says there is something to know (an older version) */
  marked: boolean
  children: ReactNode
}

/**
 * One line over the top of the artifact, which it never resizes. It slides away and leaves a small
 * handle: hovering or tapping that, or the keyboard reaching one of its buttons (they stay in the
 * tab order), brings it back.
 */
export function AutoHideBar({ ready, full, marked, children }: BarProps) {
  const bar = useRef<HTMLDivElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const mouse = useRef(false)
  const [shown, setShown] = useState(true)

  const hideIn = useCallback((ms: number) => {
    const held = () => {
      const el = bar.current
      if (!el) return false
      const at = document.activeElement
      if (at && el.contains(at) && (at.matches(':focus-visible') || (at instanceof HTMLSelectElement && (!KNOWS_OPEN || at.matches(':open'))))) return true
      // A finger leaves :hover behind, a mouse doesn't.
      return mouse.current && el.matches(':hover')
    }
    clearTimeout(timer.current)
    timer.current = setTimeout(() => (held() ? hideIn(400) : setShown(false)), ms)
  }, [])
  const show = (ms: number) => {
    setShown(true)
    hideIn(ms)
  }
  useEffect(() => {
    setShown(true)
    hideIn(STAY)
    return () => clearTimeout(timer.current)
  }, [ready, hideIn])

  // After a tap the browser makes up a mouse where the finger was, once the page under it changes.
  const touched = useRef(-Infinity)
  const isMouse = (e: { pointerType: string; timeStamp: number }) => {
    if (e.pointerType !== 'mouse') touched.current = e.timeStamp
    return (mouse.current = e.pointerType === 'mouse' && e.timeStamp - touched.current > 1000)
  }
  const onHover = (e: { pointerType: string; timeStamp: number }) => isMouse(e) && show(LINGER)
  return (
    <div className={`art-auto${shown ? ' is-shown' : ''}`}>
      {full && <div className="art-auto-edge" onPointerEnter={onHover} aria-hidden />}
      <button type="button" className={`art-auto-grip${marked ? ' is-marked' : ''}`} tabIndex={-1} aria-label="Show the bar" onPointerEnter={onHover} onClick={() => show(STAY)} />
      <div
        ref={bar}
        className="art-auto-bar"
        role="toolbar"
        aria-label="Artifact"
        onPointerEnter={onHover}
        onPointerLeave={(e) => isMouse(e) && hideIn(LINGER)}
        onPointerDown={(e) => {
          isMouse(e)
          show(STAY)
        }}
        onFocus={() => show(LINGER)}
        onBlur={() => hideIn(LINGER)}
      >
        {children}
      </div>
    </div>
  )
}

/** Something on top of the page that Escape closes first. */
const OVERLAYS = '.ctx-menu, .dlg-modal, .spotlight-backdrop, .om-backdrop, [role="dialog"]:not(.window)'

/**
 * Full screen for a window's content: `full` makes it fill the page (CSS), and the browser's own
 * full screen is asked for on the whole page, not on the content. So notifications, dialogs, menus
 * and Spotlight still show over it, and where a browser has no such thing (Safari on an iPhone) or
 * refuses, it fills the page. The window's own place and size are never touched. It ends with the
 * browser's full screen, on Escape or Back, and as soon as the window isn't the front one (another
 * opened or focused, minimized, another workspace): anything else would open unseen behind it.
 */
export function useFullWindow(win: WinState) {
  const wm = useWM()
  const [full, setFull] = useState(false)
  const wanted = useRef(false)
  /** The browser's full screen is on because of this window. */
  const ours = useRef(false)

  const leave = useCallback(() => {
    wanted.current = false
    setFull(false)
    if (!ours.current) return
    ours.current = false
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {})
  }, [])
  const enter = () => {
    wanted.current = true
    setFull(true)
    wm.focus(win.pid)
    if (document.fullscreenElement) return
    void document.documentElement.requestFullscreen?.({ navigationUI: 'hide' })?.then(
      // Left again before the browser was done.
      () => void (!wanted.current && document.fullscreenElement && document.exitFullscreen().catch(() => {})),
      () => {},
    )
  }

  useEffect(() => {
    const onChange = () => {
      if (document.fullscreenElement) ours.current ||= wanted.current
      else if (ours.current) leave()
    }
    document.addEventListener('fullscreenchange', onChange)
    return () => {
      document.removeEventListener('fullscreenchange', onChange)
      leave()
    }
  }, [leave])

  const front = wm.focusedPid === win.pid && !win.minimized && wm.shown(win)
  useEffect(() => {
    if (full && !front) leave()
  }, [full, front, leave])

  useBackLayer(full, leave)
  useEffect(() => {
    if (!full) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector(OVERLAYS)) leave()
    }
    // Captured, so what is on top is looked at before Escape closes it.
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [full, leave])

  return { full, toggle: full ? leave : enter }
}

const svg = { viewBox: '0 0 24 24', width: 16, height: 16, fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true } as const

export const BackIcon = () => (
  <svg {...svg}>
    <path d="M15 18l-6-6 6-6" />
  </svg>
)
export const ReloadIcon = () => (
  <svg {...svg}>
    <path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7" />
  </svg>
)
export const OpenIcon = () => (
  <svg {...svg}>
    <path d="M14 4h6v6M20 4l-9 9M18 14v6H4V6h6" />
  </svg>
)
export const FullIcon = ({ on }: { on: boolean }) => (
  <svg {...svg}>
    <path d={on ? 'M9 3v6H3M15 3v6h6M9 21v-6H3M15 21v-6h6' : 'M3 9V3h6M21 9V3h-6M3 15v6h6M21 15v6h-6'} />
  </svg>
)
