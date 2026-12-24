import { foldText, type Setting } from '../data/settingsSearch'

// Going to one setting after its pane or section was opened from the search (SettingsSearch.tsx):
// finding it on screen by its title, unfolding what it is in, scrolling to it, marking it for a
// moment and giving it the keyboard's focus. Panes don't know about this: a setting is found by the
// words on it, the same ones the index has (src/data/settingsIndex.ts). `titlesIn` is also how
// scripts/settings-search.ts sees which settings a pane has.

/** Something with a title on a settings page. `el` is what gets marked. */
export type Title = { kind: 'heading' | 'row' | 'field' | 'fold' | 'button'; title: string; group: string; el: HTMLElement }

const visible = (e: Element) => e.getClientRects().length > 0
/** An element's own words: without badges, what is muted beside them, and buttons in it. */
function words(e: Element): string {
  const c = e.cloneNode(true) as Element
  c.querySelectorAll('.set-badge, .agt-prov-badge, .muted, button, svg, input, select').forEach((x) => x.remove())
  return foldText(c.textContent ?? '')
}
const matches = (e: Element, what: string): boolean => e.matches(what)
const own = (e: Element | null) => (e ? words(e) : '')
const label = (e: Element) => foldText(e.getAttribute('aria-label') ?? '')

const HEADING = 'h4, .set-subhead, .storage-title, .set-section.set-game > .set-detail-head strong, .video-family > strong, form > strong'
const ROW = '.set-row, .agt-prov, .bk-conn-head'
const FIELD = '.set-check, .set-form label, .ws-field, .image-config-label, .agt-models-head, .bk-key, .bk-add-model, [role="radiogroup"][aria-label], [role="group"][aria-label], ol[aria-label], input[aria-label], .ui-select[aria-label], .amp-select[aria-label], textarea[aria-label]'
const LINES = `${HEADING}, ${ROW}, ${FIELD}, summary, button.btn, a.btn`

/** Every titled thing on a settings page, in order, each with the heading it is under. */
export function titlesIn(scope: Element): Title[] {
  const out: Title[] = []
  /** The whole section, when it is small enough to mark. */
  const section = (el: HTMLElement) => {
    const s = el.closest<HTMLElement>('.set-section, .video-family')
    return s && scope.contains(s) && s.offsetHeight < 420 ? s : null
  }
  let group = ''
  /** The row that a folded-out row (.set-row-sub) belongs to. */
  let parent = ''
  for (const el of scope.querySelectorAll<HTMLElement>(LINES)) {
    if (!visible(el)) continue
    const row = el.parentElement?.closest<HTMLElement>(ROW)
    const inside = !!row && scope.contains(row)
    if (matches(el, HEADING)) {
      group = words(el)
      out.push({ kind: 'heading', title: group, group, el: section(el) ?? el })
    } else if (matches(el, ROW)) {
      const title = own(el.querySelector('strong')) || own(el.querySelector('.set-check')) || label(el.querySelector('input[aria-label], textarea[aria-label]') ?? el)
      const sub = matches(el, '.set-row-sub')
      if (!sub) parent = title
      out.push({ kind: 'row', title, group: sub ? parent : group, el })
    } else if (matches(el, 'summary')) out.push({ kind: 'fold', title: words(el), group, el })
    else if (matches(el, 'button.btn, a.btn')) out.push({ kind: 'button', title: foldText(el.textContent ?? ''), group, el })
    else if (!inside || matches(row, '.agt-prov')) {
      // A row's own control isn't a setting beside it; a field in a card's form is one.
      const named = matches(el, '[aria-label]')
      if (el.parentElement?.closest('[role="radiogroup"]')) continue
      if (named && el.parentElement?.closest('.set-form label, .set-check, .set-stepper, .ws-field, .image-config-label')) continue
      const title = named ? label(el) : own(el.querySelector('strong')) || own(el.querySelector('span')) || words(el)
      // A choice that says what its heading says: marked with that heading.
      out.push({ kind: 'field', title, group, el: (title === group && section(el)) || el })
    }
  }
  return out
}

const is = (title: string, want: string | RegExp) => (typeof want === 'string' ? title === foldText(want) : want.test(title))
const wanted = (s: Setting) => (s.find === undefined ? [s.name] : Array.isArray(s.find) ? s.find : [s.find])
/** Whether a title on a page is this setting's. */
export const isTitleOf = (t: Pick<Title, 'title'>, s: Setting) => wanted(s).some((w) => is(t.title, w))

/** The setting on screen: under its own heading if there are more by that name. */
export function findSetting(scope: Element, s: Setting): Title | null {
  const all = titlesIn(scope)
  for (const w of wanted(s)) {
    const found = all.filter((t) => is(t.title, w))
    if (!found.length) continue
    // Under its own heading before elsewhere, and a heading only when that is what it is.
    const group = foldText(s.group ?? '')
    const rank = (t: Title) => ((t.kind === 'heading') === !!s.heading ? 0 : 2) + (s.heading || !s.group || t.group === group ? 0 : 1)
    return found.reduce((best, t) => (rank(t) < rank(best) ? t : best))
  }
  return null
}

const byTitle = (scope: Element, title: string) => {
  const found = titlesIn(scope).filter((t) => t.title === foldText(title))
  return found.find((t) => t.kind !== 'heading') ?? found[0] ?? null
}

/** Opens what a setting is folded in: a button that opens a form, or a row's or card's own fold. True when it did something. */
function unfold(scope: Element, title: string, done: Set<string>): boolean {
  if (done.has(title)) return false
  const t = byTitle(scope, title)
  if (!t) return false
  const button = t.kind === 'button' ? (t.el as HTMLButtonElement) : t.el.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')
  if (!button || button.disabled) return false
  done.add(title)
  button.click()
  return true
}

/** Where the focus goes: the setting's own switch, field or choice. A plain button is not focused
 *  itself (Enter would press it): the row is, one Tab before it. No text field on a touch screen,
 *  where that brings up the keyboard. */
function focusIn(el: HTMLElement) {
  const touch = matchMedia('(pointer: coarse)').matches
  const control = [el, ...el.querySelectorAll<HTMLElement>('[role="switch"], [role="radio"], .ui-select, select, input, textarea')].find((c) => {
    if (!c.matches('[role="switch"], [role="radio"][aria-checked="true"], .ui-select, select, input, textarea') || (c as HTMLInputElement).disabled || !visible(c)) return false
    if (c.matches('input[type="radio"]')) return (c as HTMLInputElement).checked
    return !(touch && c.matches('textarea, input:not([type="checkbox"], [type="range"])'))
  })
  const to = control ?? el
  if (!control && !el.hasAttribute('tabindex') && !el.matches('button, a, summary')) el.tabIndex = -1
  else if (!control && el.matches('button, a, summary')) {
    // The button alone: its parent takes the focus.
    const box = el.parentElement!
    if (!box.hasAttribute('tabindex')) box.tabIndex = -1
    return box.focus({ preventScroll: true })
  }
  to.focus({ preventScroll: true })
}

/** The Enter that picked a result may still be down: its repeats must not press what gets the focus. */
function swallowHeldKey() {
  const held = (e: KeyboardEvent) => {
    if (!e.repeat) return
    e.preventDefault()
    e.stopPropagation()
  }
  const up = () => {
    window.removeEventListener('keydown', held, true)
    window.removeEventListener('keyup', up, true)
  }
  window.addEventListener('keydown', held, true)
  window.addEventListener('keyup', up, true)
}

const scrollerOf = (el: HTMLElement): HTMLElement | null => {
  for (let e = el.parentElement; e; e = e.parentElement) if (/auto|scroll/.test(getComputedStyle(e).overflowY) && e.scrollHeight > e.clientHeight + 1) return e
  return null
}

let stop: (() => void) | null = null

/**
 * Goes to a setting as soon as its page is there. `scope` gives the page once it is the right one.
 * What loads late is waited for; a setting that isn't there after all (nothing to set up yet) lands
 * on what it belongs to, else at the top of its page. Touching or scrolling the page ends it.
 */
export function revealSetting(scope: () => HTMLElement | null, s: Setting) {
  stop?.()
  swallowHeldKey()
  const started = performance.now()
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches
  const done = new Set<string>()
  let changed = started
  let landed: { el: HTMLElement; at: number } | null = null
  let watched: HTMLElement | null = null
  const watcher = new MutationObserver(() => (changed = performance.now()))

  const land = (el: HTMLElement) => {
    document.querySelectorAll('[data-found]').forEach((x) => x.removeAttribute('data-found'))
    el.dataset.found = ''
    setTimeout(() => el.removeAttribute('data-found'), 2600)
    if (!landed) focusIn(el)
    landed = { el, at: landed?.at ?? performance.now() }
    place(el, !calm)
  }
  /** Scrolls it to a third down, below what sticks to the top. */
  const place = (el: HTMLElement, smooth: boolean) => {
    const box = scrollerOf(el)
    if (!box) return el.scrollIntoView({ block: 'nearest' })
    const r = el.getBoundingClientRect()
    const b = box.getBoundingClientRect()
    // The desktop may be scaled: sizes on screen against the scroller's own.
    const k = b.height / box.offsetHeight || 1
    const room = Math.max(60, Math.min(box.clientHeight / 3, box.clientHeight - r.height / k - 24))
    const top = Math.max(0, Math.min(box.scrollHeight - box.clientHeight, box.scrollTop + (r.top - b.top) / k - room))
    if (Math.abs(top - box.scrollTop) > 6) box.scrollTo({ top, behavior: smooth ? 'smooth' : 'auto' })
  }
  const find = (page: HTMLElement): HTMLElement | null => {
    const t = findSetting(page, s)
    if (t) return t.el
    if (s.many && !s.group) return page.querySelector<HTMLElement>('.set-list:has(.set-row)')
    return null
  }
  const tick = () => {
    const now = performance.now()
    const page = scope()
    if (page && page !== watched) {
      watched = page
      watcher.disconnect()
      watcher.observe(page, { childList: true, subtree: true, characterData: true })
      changed = now
    }
    if (landed) {
      // What loads above it moves it: kept in place for a moment, also when it was drawn anew.
      const el = landed.el.isConnected ? landed.el : page && find(page)
      if (el && el !== landed.el) land(el)
      else if (el && now - landed.at > 450) place(el, false)
      if (now - landed.at > 1800) stop?.()
      return
    }
    if (!page) return void (now - started > 6000 && stop?.())
    const el = find(page)
    if (el) return land(el)
    if (s.via?.some((v) => unfold(page, v, done))) return
    // Quiet for a while and still not there, or still loading after a long time.
    const loading = /(loading|checking|reading)…/i.test(page.textContent ?? '')
    if (now - started < 900 || (now - changed < 500 && now - started < 5000) || (loading && now - started < 5000)) return
    const near = (s.on && byTitle(page, s.on)) || (s.on && titlesIn(page).find((t) => t.title.startsWith(foldText(s.on!)))) || (s.group && byTitle(page, s.group))
    if (near) return land(near.el)
    if (!page.hasAttribute('tabindex')) page.tabIndex = -1
    page.focus({ preventScroll: true })
    stop?.()
  }
  const timer = setInterval(tick, 70)
  const mine = (e: Event) => {
    if (e.isTrusted && !(e instanceof KeyboardEvent && e.repeat)) stop?.()
  }
  // Not at once: the click or key that picked it is still on its way.
  const listen = setTimeout(() => ['wheel', 'touchmove', 'pointerdown', 'keydown'].forEach((n) => window.addEventListener(n, mine, { capture: true, passive: true })), 200)
  stop = () => {
    clearInterval(timer)
    clearTimeout(listen)
    watcher.disconnect()
    ;['wheel', 'touchmove', 'pointerdown', 'keydown'].forEach((n) => window.removeEventListener(n, mine, true))
    stop = null
  }
  // The first look comes after the page was drawn.
  requestAnimationFrame(() => requestAnimationFrame(tick))
}
