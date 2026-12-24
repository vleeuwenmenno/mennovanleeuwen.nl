// Keeping your place in a conversation (Agents.tsx) while messages are put in above it, and where
// you were in it, by message. Browsers with scroll anchoring (overflow-anchor) hold the place by
// themselves when something above grows; Safari has none, so there it is done here.
//
// Positions are measured on screen and scrollTop is in the page's own pixels (src/os/uiScale.ts).

import { toUi } from '../os/uiScale'

const MESSAGE = '[data-msg], [data-tool]'
/** Whether the browser holds the place itself as pictures and cards above it grow. */
export const anchorsItself = typeof CSS !== 'undefined' && !!CSS.supports?.('overflow-anchor', 'auto')

export type Place = { node: Element; top: number }
const topIn = (el: Element, node: Element) => toUi(node.getBoundingClientRect().top - el.getBoundingClientRect().top)

/** The message at the top of what is on screen, and where its top is. */
export function placeIn(el: Element): Place | null {
  const edge = el.getBoundingClientRect().top
  const kids = el.children
  let from = 0
  let to = kids.length
  while (from < to) {
    const mid = (from + to) >> 1
    if (kids[mid].getBoundingClientRect().bottom > edge) to = mid
    else from = mid + 1
  }
  // Not the lines between messages: a day's line moves when older messages of that day come in.
  for (; from < kids.length; from++) if (kids[from].matches(MESSAGE)) return { node: kids[from], top: topIn(el, kids[from]) }
  return null
}

/** Puts that message back where it was. */
export function holdPlace(el: Element, place: Place | null) {
  if (!place || !el.contains(place.node)) return
  const moved = topIn(el, place.node) - place.top
  if (Math.abs(moved) > 0.5) el.scrollTop += moved
}

const partOf = (el: Element, message: number) => el.querySelector(`[data-msg="${message}"], [data-tool^="${message}:"]`)
/** Where the chat is by message, to find it again when it has loaded anew. */
export function messageAt(el: Element): { msg: number; off: number } | null {
  const node = placeIn(el)?.node as HTMLElement | undefined
  const msg = Number(node?.dataset.msg ?? node?.dataset.tool?.split(':')[0])
  const first = msg ? partOf(el, msg) : null
  return first ? { msg, off: Math.round(topIn(el, first)) } : null
}
/** Scrolls that message to where it was. False: it is not here. */
export function toMessage(el: Element, at: { msg: number; off: number }): boolean {
  const node = partOf(el, at.msg)
  if (!node) return false
  el.scrollTop += topIn(el, node) - at.off
  return true
}

/**
 * Whether a finger is on the conversation or it still glides from one. Putting messages in above
 * then would make iOS jump (it glides on from where it thinks it is), so they wait for it to rest.
 */
export function watchHand(el: Element) {
  let touching = false
  let moved = 0
  const down = () => void (touching = true)
  const up = (e: Event) => {
    touching = (e as TouchEvent).touches.length > 0
    moved = performance.now()
  }
  const scrolled = () => void (moved = performance.now())
  let byTouch = false
  const seen = () => void (byTouch = true)
  const passive = { passive: true }
  el.addEventListener('touchstart', down, passive)
  el.addEventListener('touchstart', seen, passive)
  el.addEventListener('touchend', up, passive)
  el.addEventListener('touchcancel', up, passive)
  el.addEventListener('scroll', scrolled, passive)
  return {
    /** Resolves when it rests, or when there is hardly anything left above to glide over. */
    async rest() {
      while (byTouch && el.isConnected && (touching || performance.now() - moved < 120) && el.scrollTop > el.clientHeight / 2) await new Promise((r) => setTimeout(r, 50))
    },
    stop() {
      el.removeEventListener('touchstart', down)
      el.removeEventListener('touchstart', seen)
      el.removeEventListener('touchend', up)
      el.removeEventListener('touchcancel', up)
      el.removeEventListener('scroll', scrolled)
    },
  }
}
