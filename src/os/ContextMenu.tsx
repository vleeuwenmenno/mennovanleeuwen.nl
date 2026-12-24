import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { useBackLayer } from './backLayers'
import { openLink, openMailto } from '../data/links'
import { notify } from './notify'
import { toUi, uiScale } from './uiScale'

export type MenuItem =
  | { separator: true }
  | { label: string; onSelect?: () => void; disabled?: boolean; /** Looks disabled but still takes a click (a checked item that can only be turned off) */ muted?: boolean; shortcut?: string; danger?: boolean; submenu?: MenuItem[]; swatch?: string; checked?: boolean; /** One of a few to choose between (`checked` says which): read out as such */ radio?: boolean; /** A second, smaller line under the label */ hint?: string; /** Drawn instead of the label, and read out as the item's name */ content?: ReactNode }

/** `up`: the menu's bottom sits at y (a dropdown above its button); `altY`: where to flip up to when it doesn't fit below; `from`: the button it was opened from with the keyboard; `end`: its right edge sits at x; `keepFocus`: using it leaves the focus (and a phone's keyboard) where it is; `anchor`: the button it hangs from, marked `data-menu-open` meanwhile. */
type OpenMenu = { x: number; y: number; items: MenuItem[]; up?: boolean; altY?: number; from?: HTMLElement; end?: boolean; keepFocus?: boolean; anchor?: Element } | null

// One menu open at a time, app-wide, so any component can open it from a contextmenu event.
let current: OpenMenu = null
const listeners = new Set<() => void>()
const set = (m: OpenMenu) => {
  current?.anchor?.removeAttribute('data-menu-open')
  current = m
  m?.anchor?.setAttribute('data-menu-open', '')
  listeners.forEach((l) => l())
}

type MenuEvent = { clientX: number; clientY: number; shiftKey?: boolean; target?: EventTarget | null; preventDefault: () => void; stopPropagation: () => void }

/** Shift+right-click always gets the browser's own menu, as an escape hatch. */
export function openContextMenu(e: MenuEvent, items: MenuItem[]) {
  if (e.shiftKey) return e.stopPropagation()
  e.preventDefault()
  e.stopPropagation()
  set({ x: e.clientX, y: e.clientY, items })
}

/** Where the browser's menu is the useful one: text fields (paste, spelling), selected text
 * (copy), and anything holding Shift. */
export function wantsNativeMenu(e: { shiftKey?: boolean; target?: EventTarget | null }): boolean {
  if (e.shiftKey) return true
  const el = e.target instanceof Element ? e.target : null
  if (el?.closest('input:not([type=checkbox]):not([type=radio]):not([type=range]), textarea, [contenteditable="true"]')) return true
  const sel = window.getSelection()
  return !!sel && !sel.isCollapsed && !!sel.toString().trim() && !!el && sel.containsNode(el, true)
}

/** The link under the pointer, if any (only real web links). */
export function linkAt(target: EventTarget | null): string | null {
  const a = target instanceof Element ? target.closest<HTMLAnchorElement>('a[href]') : null
  return a && /^https?:|^mailto:/.test(a.href) ? a.href : null
}

export const linkMenu = (href: string): MenuItem[] => [
  { label: href.startsWith('mailto:') ? 'Write an email' : 'Open link ↗', onSelect: () => (href.startsWith('mailto:') ? openMailto(href) : openLink(href)) },
  { label: href.startsWith('mailto:') ? 'Copy address' : 'Copy link', onSelect: () => navigator.clipboard?.writeText(href.startsWith('mailto:') ? decodeURIComponent(href.slice(7).split('?')[0]) : href).catch(() => {}) },
]

/**
 * Undo, cut, copy, paste and select all for a text field, as the desktop's own menu. Edits go
 * through the browser's editing commands, so a controlled field (React) sees them and Ctrl+Z still
 * undoes them.
 */
export function fieldMenu(el: HTMLInputElement | HTMLTextAreaElement): MenuItem[] {
  const ro = el.readOnly || el.disabled
  const secret = el instanceof HTMLInputElement && el.type === 'password'
  const sel = el.value.slice(el.selectionStart ?? 0, el.selectionEnd ?? 0)
  const run = (cmd: string, value?: string) => {
    el.focus()
    document.execCommand(cmd, false, value)
  }
  return [
    { label: 'Undo', shortcut: 'Ctrl Z', disabled: ro, onSelect: () => run('undo') },
    { label: 'Redo', shortcut: 'Ctrl Shift Z', disabled: ro, onSelect: () => run('redo') },
    { separator: true },
    { label: 'Cut', shortcut: 'Ctrl X', disabled: ro || secret || !sel, onSelect: () => void navigator.clipboard?.writeText(sel).then(() => run('delete'), () => {}) },
    { label: 'Copy', shortcut: 'Ctrl C', disabled: secret || !sel, onSelect: () => void navigator.clipboard?.writeText(sel).catch(() => {}) },
    {
      label: 'Paste',
      shortcut: 'Ctrl V',
      disabled: ro,
      onSelect: () =>
        void navigator.clipboard?.readText().then(
          (text) => text && run('insertText', text),
          () => notify({ title: 'Could not paste', body: 'The browser did not allow reading the clipboard. Ctrl+V still works.' }),
        ),
    },
    { label: 'Select all', shortcut: 'Ctrl A', onSelect: () => (el.focus(), el.select()) },
  ]
}

/** The text selected inside `root`, if the selection is there at all. */
export function selectionIn(root: Element): string {
  const sel = window.getSelection()
  if (!sel || sel.isCollapsed || !sel.rangeCount) return ''
  const range = sel.getRangeAt(0)
  return root.contains(range.commonAncestorContainer) ? sel.toString().trim() : ''
}

/** Drops separators at the ends and doubled ones, for menus built from optional parts. */
export function tidyMenu(items: MenuItem[]): MenuItem[] {
  const out: MenuItem[] = []
  for (const item of items) {
    if ('separator' in item && (!out.length || 'separator' in out[out.length - 1])) continue
    out.push(item)
  }
  while (out.length && 'separator' in out[out.length - 1]) out.pop()
  return out
}

/**
 * The last word on right-clicks nobody handled: links get a small menu, text fields and selections
 * keep the browser's, everything else gets nothing (instead of "View Page Source" on a desktop).
 */
export function installContextMenuFallback() {
  window.addEventListener('contextmenu', (e) => {
    if (e.defaultPrevented || wantsNativeMenu(e)) return
    const href = linkAt(e.target)
    if (href) openContextMenu(e, linkMenu(href))
    // A long press's own event has no browser menu to hold back, and leaving it alone tells the
    // long press (below) that nobody wanted it, so the finger's lift stays an ordinary tap.
    else if (e !== synthetic) {
      e.preventDefault()
      unhandled = e
    }
  })
}

// ---------------------------------------------------------------------------------------------
// Long press = right-click, on touch screens. iOS never fires contextmenu for a held finger, and
// Android only sometimes (often selecting text or showing its callout instead), so every
// onContextMenu in the OS would be out of reach. One listener on the window watches touch
// pointers: a finger held still for LONG_PRESS_MS sends a contextmenu event to whatever it is on,
// and the existing handlers open their menus as they do for a mouse.

const LONG_PRESS_MS = 500
/** How far a finger may wander and still be holding still, in px. */
const SLOP = 10
/**
 * Where a long press is someone else's: elements with a long press of their own (Empires At War,
 * Minesweeper's flags, held game buttons), canvases (games aim and drag on them), native pickers,
 * the menu itself (a slow tap on an item must still choose it), and anything marked
 * data-no-touch-menu. Text fields are left to the browser through wantsNativeMenu.
 */
const NO_TOUCH_MENU = '[data-longpress], [data-no-touch-menu], .ew-root, canvas, select, .ctx-menu'

/**
 * Whether a long press here will open a menu: some element on the way up has a contextmenu
 * handler (read from React's props on the element, since React listens at the root), or it is a
 * link (the fallback's link menu). Only then is the browser kept from selecting text under the
 * finger; a hold on plain text with no menu still selects it as usual.
 */
function hasMenu(el: Element | null): boolean {
  for (let n: Element | null = el; n && n !== document.body; n = n.parentElement) {
    if (n instanceof HTMLAnchorElement && /^https?:|^mailto:/.test(n.href)) return true
    for (const k in n) if (k.startsWith('__reactProps$') && (n as unknown as Record<string, { onContextMenu?: unknown }>)[k]?.onContextMenu) return true
  }
  return false
}

/** While a menu-bound press lasts (and a moment after), the page can't be selected (styles.css). */
let unholdTimer: ReturnType<typeof setTimeout> | null = null
function hold(on: boolean) {
  if (unholdTimer) clearTimeout(unholdTimer)
  unholdTimer = null
  if (on) document.documentElement.classList.add('is-touch-holding')
  // iOS can still pick a word just after the lift: keep it off a little longer.
  else unholdTimer = setTimeout(() => document.documentElement.classList.remove('is-touch-holding'), 400)
}

type Press = { id: number; target: Element; x: number; y: number; timer: ReturnType<typeof setTimeout> | null; fired: boolean; /** A hold gesture (lift, second hold) owns this finger: the long press stands down */ owned?: boolean; /** Text was already selected when the finger went down (the visitor's, not the press's) */ selected: boolean }
let press: Press | null = null
/** The contextmenu event a long press is sending right now. */
let synthetic: Event | null = null
/** The last contextmenu the fallback swallowed because nothing in the OS wanted it. */
let unhandled: Event | null = null
/** When the last long press opened something, to drop Android's own event for the same press. */
let firedAt = 0
let swallowClickUntil = 0
/** The second hold opened a menu and the finger is still down: its lift's click is the hold's. */
let heldClick = false
const fingers = new Set<number>()

function buzz() {
  try {
    navigator.vibrate?.(10)
  } catch {
    /* no vibration motor, or not allowed */
  }
}

/**
 * Called by drags that start before the finger has gone SLOP px (a window, a note, an icon): once
 * something is moving under the finger, holding still again must not open a menu on top of it.
 */
export function cancelTouchMenu() {
  if (press && !press.fired) {
    if (press.timer) clearTimeout(press.timer)
    press = null
    hold(false)
  }
}

/**
 * A drag took the finger over (src/os/dnd.ts lifts an item after a hold, and moving it then
 * drags): forget the press, even when its menu already opened, so the lift goes to the drag.
 */
export function releaseTouchPress() {
  if (!press) return
  if (press.timer) clearTimeout(press.timer)
  press = null
  hold(false)
}

// ---------------------------------------------------------------------------------------------
// Held items (desktop icons, phone widgets, Files rows): two holds. The first lifts the item (a
// buzz) so it can be dragged; let go without dragging and the second hold, on the same item within
// SECOND_HOLD_MS, opens its menu (a second buzz). So a lift never opens a menu on top of itself:
// the item's own gesture owns the finger (ownTouchPress), and the browser's contextmenu for that
// finger is dropped.

/** How long a held finger must stay still before an item lifts, and before the second hold opens its menu. */
export const TOUCH_HOLD_MS = 380
/** Time after letting go of a lift (without dragging) in which holding the same item again opens its menu. */
export const SECOND_HOLD_MS = 3000

let primed: { el: Element; at: number } | null = null
/** The finger that a hold gesture owns, and until when its contextmenu events are still dropped. */
let owner: { id: number; until: number; /** A second finger touched down while this one was held */ spoiled?: boolean } | null = null

/** A lift ended without a drag: the next hold on `el` is the menu's. */
export function primeSecondHold(el: Element | null) {
  primed = el ? { el, at: Date.now() } : null
}
/** Whether the hold that just began on `el` is the second one (the menu's). */
export function isSecondHold(el: Element | null): boolean {
  return !!el && !!primed && primed.el === el && el.isConnected && Date.now() - primed.at <= SECOND_HOLD_MS
}
export function forgetSecondHold() {
  primed = null
}
/** Whether a second finger joined the gesture (a pinch, a two-finger scroll), even if it is gone again: a hold must stand down. */
export const touchSpoiled = () => fingers.size > 1 || !!owner?.spoiled

/** Called from a hold gesture's pointerdown: this finger is its own, not a long press that sends a contextmenu. */
export function ownTouchPress(pointerId: number) {
  owner = { id: pointerId, until: 0 }
  if (press?.id === pointerId && !press.fired) {
    if (press.timer) clearTimeout(press.timer)
    press.timer = null
    press.owned = true
  }
}

/**
 * The second hold: sends the contextmenu a long press sends, with a buzz, and drops the click that
 * follows the lift. Returns whether something opened (an item without a menu leaves the hold a lift).
 */
export function openHeldMenu(target: Element | null, x: number, y: number): boolean {
  if (!target?.isConnected) return false
  const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, composed: true, view: window, button: 2, buttons: 0, clientX: x, clientY: y, screenX: x, screenY: y })
  synthetic = ev
  try {
    target.dispatchEvent(ev)
  } finally {
    synthetic = null
  }
  if (!ev.defaultPrevented) return false
  forgetSecondHold()
  firedAt = Date.now()
  // The click that follows the lift is dropped (set at the lift, or taken back if the gesture is cancelled).
  swallowClickUntil = Date.now() + 10_000
  heldClick = true
  buzz()
  return true
}

/** The press opened a menu (or an app took it): the lift must not also tap what is underneath. */
function claim(p: Press) {
  p.fired = true
  firedAt = Date.now()
  buzz()
  // A word the browser selected under the held finger is the press's doing, not the visitor's
  // (a selection made before it, which a menu item may copy, stays).
  if (!p.selected) window.getSelection()?.removeAllRanges()
}

function fire() {
  const p = press
  if (!p) return
  p.timer = null
  // The element can be re-rendered away while the finger rests on it.
  const target = p.target.isConnected ? p.target : document.elementFromPoint(p.x, p.y)
  if (!target || wantsNativeMenu({ target })) return void ((press = null), hold(false))
  const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, composed: true, view: window, button: 2, buttons: 0, clientX: p.x, clientY: p.y, screenX: p.x, screenY: p.y })
  synthetic = ev
  try {
    target.dispatchEvent(ev)
  } finally {
    synthetic = null
  }
  // Nobody wanted it (no menu here): the hold was just a slow tap, and its click goes through.
  if (!ev.defaultPrevented) return void ((press = null), hold(false))
  claim(p)
}

/** Installed once at startup, next to the right-click fallback (main.tsx). */
export function installTouchContextMenu() {
  const opts = { capture: true, passive: true }

  window.addEventListener(
    'pointerdown',
    (e) => {
      if (e.pointerType !== 'touch') return
      // A new touch: the click still owed to the last press (if the browser never sent it) is not this one.
      swallowClickUntil = 0
      // The first finger down starts the count afresh, in case a lift went missing (an iframe took it).
      if (e.isPrimary) {
        fingers.clear()
        owner = null
      }
      // A touch anywhere but on the item that is waiting for its second hold ends the wait.
      if (primed && !(e.target instanceof Node && primed.el.contains(e.target))) primed = null
      fingers.add(e.pointerId)
      // A second finger is a pinch or a two-finger scroll, never a press.
      if (fingers.size > 1) {
        if (owner) owner.spoiled = true
        forgetSecondHold()
        return cancelTouchMenu()
      }
      const el = e.target instanceof Element ? e.target : null
      if (!el || el.closest(NO_TOUCH_MENU) || wantsNativeMenu(e)) return
      press = { id: e.pointerId, target: el, x: e.clientX, y: e.clientY, timer: setTimeout(fire, LONG_PRESS_MS), fired: false, selected: !window.getSelection()?.isCollapsed }
      if (hasMenu(el)) hold(true)
    },
    opts,
  )

  window.addEventListener(
    'pointermove',
    (e) => {
      if (press?.id === e.pointerId && !press.fired && Math.hypot(e.clientX - press.x, e.clientY - press.y) > SLOP) cancelTouchMenu()
    },
    opts,
  )

  // Letting go after a menu opened: the press is over for the element underneath too, but as a
  // cancelled gesture, not a finished one. Handlers that act on pointerup (a calendar tap that
  // opens an event, an icon that selects itself) get pointercancel instead and stand down; the
  // click the browser sends afterwards is dropped below.
  window.addEventListener(
    'pointerup',
    (e) => {
      if (e.pointerType !== 'touch') return
      fingers.delete(e.pointerId)
      if (owner?.id === e.pointerId) owner.until = Date.now() + 700
      if (heldClick) {
        heldClick = false
        swallowClickUntil = Date.now() + 600
      }
      const p = press
      if (p?.id !== e.pointerId) return
      press = null
      hold(false)
      if (p.timer) clearTimeout(p.timer)
      if (!p.fired) return
      e.stopImmediatePropagation()
      swallowClickUntil = Date.now() + 600
      e.target?.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId: e.pointerId, pointerType: 'touch', isPrimary: e.isPrimary, clientX: e.clientX, clientY: e.clientY }))
    },
    { capture: true },
  )

  window.addEventListener(
    'pointercancel',
    (e) => {
      if (e.pointerType !== 'touch') return
      fingers.delete(e.pointerId)
      if (owner?.id === e.pointerId) owner.until = Date.now() + 700
      // A cancelled gesture never ends in a hold's click, and its first hold is not a lift to come back to.
      forgetSecondHold()
      if (heldClick) {
        heldClick = false
        swallowClickUntil = 0
      }
      if (press?.id === e.pointerId) {
        if (press.timer) clearTimeout(press.timer)
        press = null
        hold(false)
      }
    },
    opts,
  )

  // The page (or a list in it) scrolling under the finger means it was a swipe. Something else that
  // scrolls meanwhile (a conversation following its answer, beside the pressed button) says nothing.
  window.addEventListener('scroll', (e) => (!(e.target instanceof Node) || !press || e.target.contains(press.target)) && cancelTouchMenu(), opts)

  window.addEventListener(
    'click',
    (e) => {
      if (Date.now() > swallowClickUntil) return
      swallowClickUntil = 0
      e.preventDefault()
      e.stopImmediatePropagation()
    },
    { capture: true },
  )

  // While a press holds a menu open, the browser starting a drag (draggable rows in Files and
  // Agents) or a text selection would fight it for the same finger.
  for (const type of ['dragstart', 'selectstart']) {
    window.addEventListener(
      type,
      (e) => {
        if (press?.fired) e.preventDefault()
      },
      { capture: true },
    )
  }

  // A word iOS selects during the hold or just after the menu opened is the press's doing.
  document.addEventListener('selectionchange', () => {
    if (!document.documentElement.classList.contains('is-touch-holding') || press?.selected) return
    const sel = window.getSelection()
    if (sel && !sel.isCollapsed && !wantsNativeMenu({ target: sel.anchorNode?.parentElement ?? null })) sel.removeAllRanges()
  })

  // Android's own contextmenu for a held finger, which can come just before or just after ours.
  window.addEventListener(
    'contextmenu',
    (e) => {
      if (e === synthetic || !e.isTrusted || (e as PointerEvent).pointerType === 'mouse') return
      // A hold gesture has this finger (a lift, or the second hold that opens the menu itself): the
      // browser's own menu event for it would open a second menu on a dragged item.
      if (owner && (fingers.size > 0 || Date.now() < owner.until)) {
        e.preventDefault()
        e.stopImmediatePropagation()
        return
      }
      const p = press
      // Ours already went out for this press (or only just did): one menu per press.
      if (p?.fired || Date.now() - firedAt < 1000) {
        e.preventDefault()
        e.stopImmediatePropagation()
        return
      }
      if (!p) return
      // Android got there first. Let it reach the handlers instead of sending a second one, and
      // treat the press as ours if one of them took it, so the lift does not tap as well.
      if (p.timer) clearTimeout(p.timer)
      p.timer = null
      setTimeout(() => {
        if (press === p && e.defaultPrevented && e !== unhandled) claim(p)
        else if (press === p) press = null
      })
    },
    { capture: true },
  )
}

export const closeContextMenu = () => set(null)

/**
 * A dropdown from a button: below it, flipping above when there is no room, or above it to
 * begin with (for buttons at the bottom of a window). `keys`: opened with the keyboard, so the first
 * item takes focus, and the button has it back when the menu closes. `end`: lined up with the
 * button's right edge; `keepFocus`: a click or tap in it leaves the focus in the field it was in.
 */
export function openMenuAt(anchor: Element, items: MenuItem[], place: 'below' | 'above' = 'below', keys = false, o: { end?: boolean; keepFocus?: boolean } = {}) {
  const r = anchor.getBoundingClientRect()
  const from = keys && anchor instanceof HTMLElement ? anchor : undefined
  const x = o.end ? r.right : r.left
  set(place === 'above' ? { x, y: r.top - 4, items, up: true, from, anchor, ...o } : { x, y: r.bottom + 4, items, altY: r.top - 4, from, anchor, ...o })
}

/** A menu opened with the keyboard: the arrows, Home and End step through it, Tab leaves it. */
function menuKeys(e: React.KeyboardEvent<HTMLDivElement>) {
  if (e.key === 'Tab') return (e.preventDefault(), closeContextMenu())
  const all = [...e.currentTarget.querySelectorAll<HTMLElement>('.ctx-item:not(:disabled)')]
  const at = all.indexOf(document.activeElement as HTMLElement)
  const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: -1 }[e.key]
  if (at < 0 || to === undefined) return
  e.preventDefault()
  e.stopPropagation()
  all.at(to % all.length)?.focus()
}

function MenuList({ items, x, y, altX, up, altY, keys, end, keepFocus, onClose }: { items: MenuItem[]; x: number; y: number; altX?: number; up?: boolean; altY?: number; keys?: boolean; end?: boolean; keepFocus?: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ x: number; y: number; maxH?: number }>(() => ({ x: toUi(x), y: toUi(y) }))
  const [openSub, setOpenSub] = useState<number | null>(null)
  const [subPos, setSubPos] = useState({ x: 0, y: 0, altX: 0 })

  // Keep the menu on screen: flip left/up when it would overflow, and scroll when it is taller
  // than the screen. Measured against the visual viewport, which on phones is the part actually
  // showing (window.innerHeight can include what the browser's own bars cover).
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const vv = window.visualViewport
    const top = vv?.offsetTop ?? 0
    const left = vv?.offsetLeft ?? 0
    const vw = vv?.width ?? window.innerWidth
    const vh = vv?.height ?? window.innerHeight
    const maxH = vh - 16
    // Worked out in screen pixels, like the pointer; the menu's own sizes and its place are page
    // pixels (the UI scale, uiScale.ts).
    const s = uiScale()
    // Layout sizes, not the bounding box: the entry animation starts the menu scaled down, which
    // would measure it short and let it run off the bottom.
    const width = el.offsetWidth * s
    const h = Math.min((el.scrollHeight + (el.offsetHeight - el.clientHeight)) * s, maxH)
    const nx = end ? Math.max(left + 8, Math.min(x, left + vw - 8) - width) : x + width > left + vw - 8 ? Math.max(left + 8, (altX ?? x) - width) : x
    let ny = up ? y - h : y
    if (ny < top + 8) ny = top + 8
    else if (ny + h > top + vh - 8) ny = altY !== undefined && altY - h >= top + 8 ? altY - h : Math.max(top + 8, top + vh - h - 8)
    setPos({ x: nx / s, y: ny / s, maxH: maxH / s })
  }, [x, y, altX, up, altY, end])

  // The submenu is a sibling, not a child: the menu's entry animation uses a transform, which
  // would make a nested position:fixed element position relative to the menu instead of the viewport.
  return (
    <>
      <div ref={ref} className="ctx-menu" role="menu" style={{ left: pos.x, top: pos.y, maxHeight: pos.maxH }} onContextMenu={(e) => e.preventDefault()} onMouseDown={keepFocus ? (e) => e.preventDefault() : undefined} onKeyDown={keys ? menuKeys : undefined}>
        {items.map((item, i) =>
          'separator' in item ? (
            <div key={i} className="ctx-sep" role="separator" />
          ) : (
            <button
              key={i}
              role={item.radio ? 'menuitemradio' : 'menuitem'}
              aria-checked={item.radio ? !!item.checked : undefined}
              className={`ctx-item ${item.danger ? 'is-danger' : ''} ${item.muted ? 'is-muted' : ''} ${openSub === i ? 'is-open' : ''}`}
              disabled={item.disabled}
              onPointerEnter={(e) => {
                // A finger has no hover: touch opens a submenu on click only, else the submenu can land under the finger and take the tap meant for this row.
                if (e.pointerType === 'touch') return
                // A disabled item's submenu stays shut (its hint says why).
                if (item.submenu && !item.disabled) {
                  const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
                  setSubPos({ x: r.right + 2, y: r.top - 5, altX: r.left - 2 })
                  setOpenSub(i)
                } else setOpenSub(null)
              }}
              onClick={(e) => {
                if (item.submenu) {
                  const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
                  setSubPos({ x: r.right + 2, y: r.top - 5, altX: r.left - 2 })
                  setOpenSub(i)
                  // From the keyboard, the submenu's first item takes focus.
                  if (e.detail === 0) requestAnimationFrame(() => [...document.querySelectorAll('.ctx-menu')].at(-1)?.querySelector<HTMLButtonElement>('.ctx-item:not(:disabled)')?.focus())
                  return
                }
                onClose()
                item.onSelect?.()
              }}
            >
              {item.checked !== undefined && <span className="ctx-check">{item.checked ? '✓' : ''}</span>}
              {item.swatch && <span className="ctx-swatch" style={{ background: item.swatch }} />}
              {item.content ? (
                item.content
              ) : item.hint ? (
                <span className="ctx-label ctx-two">
                  {item.label}
                  <small>{item.hint}</small>
                </span>
              ) : (
                <span className="ctx-label">{item.label}</span>
              )}
              {item.shortcut && <span className="ctx-shortcut">{item.shortcut}</span>}
              {item.submenu && <span className="ctx-arrow">›</span>}
            </button>
          ),
        )}
      </div>
      {openSub !== null && 'submenu' in items[openSub] && (
        <MenuList items={(items[openSub] as { submenu: MenuItem[] }).submenu} x={subPos.x} y={subPos.y} altX={subPos.altX} onClose={onClose} />
      )}
    </>
  )
}

export function ContextMenuHost() {
  const menu = useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => current,
  )

  useBackLayer(!!menu, () => set(null))
  useEffect(() => {
    if (!menu) return
    const close = (e: Event) => {
      if (e.type === 'keydown' && (e as KeyboardEvent).key !== 'Escape') return
      if (e.type === 'pointerdown' && (e.target as HTMLElement).closest('.ctx-menu')) return
      // The tap that closes it leaves the focus where it is too, unless it is on another field.
      if (e.type === 'pointerdown' && menu.keepFocus && !(e.target as HTMLElement).closest('input, textarea, [contenteditable="true"]')) {
        const keep = (m: Event) => m.preventDefault()
        window.addEventListener('mousedown', keep, { capture: true, once: true })
        setTimeout(() => window.removeEventListener('mousedown', keep, true), 600)
      }
      set(null)
    }
    window.addEventListener('pointerdown', close, true)
    window.addEventListener('keydown', close)
    window.addEventListener('resize', close)
    window.addEventListener('blur', close)
    return () => {
      window.removeEventListener('pointerdown', close, true)
      window.removeEventListener('keydown', close)
      window.removeEventListener('resize', close)
      window.removeEventListener('blur', close)
    }
  }, [menu])

  useEffect(() => {
    const from = menu?.from
    if (!from) return
    document.querySelector<HTMLElement>('.ctx-menu .ctx-item:not(:disabled)')?.focus()
    return () => {
      // Focus went with the menu, unless what was chosen has put it somewhere already.
      if (from.isConnected && (!document.activeElement || document.activeElement === document.body)) from.focus()
    }
  }, [menu])

  if (!menu) return null
  return <MenuList key={`${menu.x},${menu.y}`} items={menu.items} x={menu.x} y={menu.y} up={menu.up} altY={menu.altY} keys={!!menu.from} end={menu.end} keepFocus={menu.keepFocus} onClose={() => set(null)} />
}
