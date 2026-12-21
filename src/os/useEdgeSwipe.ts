import { useEffect, useRef, type RefObject } from 'react'
import { getBackFocus } from './backButton'
import { closeTopLayer } from './backLayers'
import { inCloudApp, inNativeApp } from './nativeApp'

// Side drawers and the swipe in from the left edge.
//
// In a browser (and the PWA) the left edge belongs to the browser or the phone: Back. Drawers there
// (Files' places, Zed's project panel) open from a strip just inside it (`useEdgeSwipe` below).
//
// In the native apps (mobile/: MvL OS on-device and cloud, MvL Agents on Android and iOS) the edge
// is the page's: iOS's back swipe is switched off (WKWebView), and Android leaves a band of the
// left edge to the page (system gesture exclusion, mobile/android EdgeSwipe.java). A swipe in from
// the edge there opens the drawer of what is on screen (`useSideDrawer`: the focused window's, or
// the Agents page's), like a native app. Something with no drawer gets Back instead (the edge
// fallback: the Agents page goes back a step, the OS leaves the window or goes back in it), and a
// drawer already open keeps it as it is, and a menu or dialog on top closes first. A swipe that
// starts on a canvas (games, drawings) or in `[data-no-edge-swipe]` is left alone.

/** How far in from the edge a swipe may start: wide enough to clear Android's back gesture strip in a browser. */
export const EDGE = 40
const DISTANCE = 50

/** Whether the left edge is the page's: inside one of the native apps (hints only, see nativeApp.ts). */
export const nativeEdgeSwipe = () => inNativeApp() || inCloudApp()

type Drawer = { pid: number | null; enabled: boolean; open: boolean; onOpen: () => void }
const drawers = new Set<RefObject<Drawer>>()

/**
 * Registers a side drawer (or a side pane a phone shows on its own) for the native apps' edge
 * swipe: `pid` is its window (null on a page of its own, such as /agents), `enabled` whether there
 * is one now (a phone layout), `open` whether it shows, `onOpen` shows it.
 */
export function useSideDrawer(pid: number | null, d: { enabled: boolean; open: boolean; onOpen: () => void }) {
  const ref = useRef<Drawer>({ pid, ...d })
  ref.current = { pid, ...d }
  useEffect(() => {
    drawers.add(ref)
    return () => void drawers.delete(ref)
  }, [])
}

/** The drawer of what is on screen: the focused window's, else a page's own. */
function drawerOnScreen(): Drawer | null {
  const focus = getBackFocus()
  let page: Drawer | null = null
  for (const r of drawers) {
    const d = r.current
    if (!d.enabled) continue
    if (d.pid !== null && d.pid === focus) return d
    if (d.pid === null) page = d
  }
  return page
}

let fallback: (() => void) | null = null
/** What a swipe in from the edge does when there is no drawer to open (the native apps only). */
export const setEdgeFallback = (fn: (() => void) | null) => void (fallback = fn)

let started = false
/** The native apps' swipe in from the left edge; does nothing in a browser. */
export function initEdgeSwipe() {
  if (started || typeof window === 'undefined' || !nativeEdgeSwipe()) return
  started = true
  let start: { x: number; y: number } | null = null
  window.addEventListener(
    'touchstart',
    (e) => {
      start = null
      if (e.touches.length !== 1) return
      const t = e.touches[0]
      if (t.clientX >= EDGE) return
      const at = e.target instanceof Element ? e.target : null
      if (at?.closest('canvas, [data-no-edge-swipe]')) return
      start = { x: t.clientX, y: t.clientY }
    },
    { capture: true, passive: true },
  )
  window.addEventListener(
    'touchmove',
    (e) => {
      if (!start) return
      if (e.touches.length !== 1) return void (start = null)
      const t = e.touches[0]
      const dx = t.clientX - start.x
      const dy = t.clientY - start.y
      // Mostly up or down: a scroll, not a swipe.
      if (Math.abs(dy) > 30 && Math.abs(dy) > Math.abs(dx)) return void (start = null)
      if (dx <= DISTANCE) return
      start = null
      // A menu or dialog on top closes first, as with Back.
      if (closeTopLayer()) return
      const drawer = drawerOnScreen()
      if (drawer) {
        if (!drawer.open) drawer.onOpen()
      } else fallback?.()
    },
    { capture: true, passive: true },
  )
  const end = () => void (start = null)
  window.addEventListener('touchend', end, true)
  window.addEventListener('touchcancel', end, true)
}

/**
 * Drawers on phones (Files' places, Zed's project panel): a finger swiped right from the left edge
 * of `ref` opens one, and swiped left anywhere closes it again. Touch only; nothing while `enabled`
 * is false. With `pid` it is also the window's drawer for the native apps' edge swipe, which then
 * does the opening (see above).
 */
export function useEdgeSwipe(ref: RefObject<HTMLElement | null>, { pid, enabled, open, onOpen, onClose }: { pid?: number | null; enabled: boolean; open: boolean; onOpen: () => void; onClose: () => void }) {
  useSideDrawer(pid === undefined ? -1 : pid, { enabled: enabled && pid !== undefined, open, onOpen })
  // The latest callbacks, so the listeners are not added again on every render.
  const latest = useRef({ open, onOpen, onClose })
  latest.current = { open, onOpen, onClose }
  const native = pid !== undefined && nativeEdgeSwipe()
  useEffect(() => {
    const el = ref.current
    if (!el || !enabled) return
    let start: { x: number; y: number; edge: boolean } | null = null
    const down = (e: TouchEvent) => {
      if (e.touches.length !== 1) return void (start = null)
      const t = e.touches[0]
      start = { x: t.clientX, y: t.clientY, edge: !native && t.clientX - el.getBoundingClientRect().left < EDGE }
    }
    const move = (e: TouchEvent) => {
      if (!start) return
      const t = e.touches[0]
      const dx = t.clientX - start.x
      const dy = t.clientY - start.y
      // Mostly up or down: a scroll, not a swipe.
      if (Math.abs(dy) > 30 && Math.abs(dy) > Math.abs(dx)) return void (start = null)
      if (dx > DISTANCE && start.edge && !latest.current.open) {
        start = null
        latest.current.onOpen()
      } else if (dx < -DISTANCE && latest.current.open) {
        start = null
        latest.current.onClose()
      }
    }
    const end = () => (start = null)
    el.addEventListener('touchstart', down, { passive: true })
    el.addEventListener('touchmove', move, { passive: true })
    el.addEventListener('touchend', end)
    el.addEventListener('touchcancel', end)
    return () => {
      el.removeEventListener('touchstart', down)
      el.removeEventListener('touchmove', move)
      el.removeEventListener('touchend', end)
      el.removeEventListener('touchcancel', end)
    }
  }, [ref, enabled, native])
}
