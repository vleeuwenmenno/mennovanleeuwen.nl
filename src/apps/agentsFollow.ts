// Where following a conversation scrolls to (Agents.tsx). Normally its end. With messages queued
// under an answer being written, it is the answer that is followed: its end stays in view, with as
// many of the queued ones under it as fit in the lower part.

const QUEUED = ':scope > .agt-queued'
/** How much of the window's height queued messages may take while the answer is followed. */
const SHARE = 0.4

const topOf = (el: HTMLElement, child: HTMLElement) => (child.offsetParent === el ? child.offsetTop : child.offsetTop - el.offsetTop)

export function latestTop(el: HTMLElement): number {
  const end = el.scrollHeight - el.clientHeight
  const queued = el.querySelector<HTMLElement>(`${QUEUED}[data-answering]`)
  if (!queued) return end
  return Math.max(0, Math.min(end, topOf(el, queued) + Math.min(queued.offsetHeight, el.clientHeight * SHARE) - el.clientHeight))
}

/** Whether queued messages are out of view below. */
export function queuedBelow(el: HTMLElement): boolean {
  const queued = el.querySelector<HTMLElement>(QUEUED)
  return !!queued && topOf(el, queued) + queued.offsetHeight > el.scrollTop + el.clientHeight + 24
}
