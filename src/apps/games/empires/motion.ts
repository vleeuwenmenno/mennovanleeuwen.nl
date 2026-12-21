import { useCallback, useEffect, useRef } from 'react'

// The interface's motion that CSS can't start on its own: a number that ticks when it changes, a
// card that flashes when its order goes through, a dialog that leaves before it is gone. All of it
// is a class or an attribute written straight onto the element, never React state, so none of it
// costs the HUD a render. What it looks like, and how long it takes, is in empires.css ("Motion"),
// where the reduced-motion preference turns the durations to nothing.

/** How long a dialog takes to leave: `--ew-t-out` in empires.css. */
const LEAVE_MS = 90

const reduced = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null

/**
 * Plays one of the short animations empires.css keeps for `attr` on `el` (say `data-kick="ok"`),
 * from the start even while the last one is still running. The value alternates between two names
 * for the same keyframes ("ok1", "ok2"): a changed animation name restarts it without the forced
 * layout that removing and re-adding a class takes.
 */
export function kick(el: HTMLElement | null, kind: string, attr = 'kick'): void {
  if (!el) return
  el.dataset[attr] = el.dataset[attr] === `${kind}1` ? `${kind}2` : `${kind}1`
}

/**
 * A ref for a figure that ticks when it changes by `step` or more: up when it grew, down when it
 * shrank. Smaller changes pass unmarked, so income trickling in doesn't keep the number moving.
 */
export function useTick<T extends HTMLElement>(value: number, step = 1) {
  const ref = useRef<T>(null)
  const last = useRef(value)
  useEffect(() => {
    const d = value - last.current
    last.current = value
    if (Math.abs(d) >= step) kick(ref.current, d > 0 ? 'up' : 'down', 'tick')
  }, [value, step])
  return ref
}

/**
 * For a dialog that closes itself: `leave` marks its element `is-leaving` (it fades out and stops
 * taking clicks) and calls `done` once it is gone, or straight away under reduced motion. A dialog
 * its parent removes in the meantime is simply gone; `done` is not called again.
 */
export function useLeave<T extends HTMLElement>(done: () => void) {
  const ref = useRef<T>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const latest = useRef(done)
  latest.current = done
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current) }, [])
  const leave = useCallback(() => {
    if (timer.current) return
    const el = ref.current
    if (!el || reduced?.matches) return latest.current()
    el.classList.add('is-leaving')
    timer.current = setTimeout(() => {
      timer.current = null
      latest.current()
      // A dialog that stayed after all (its parent refused to close it) shows again.
      el.classList.remove('is-leaving')
    }, LEAVE_MS)
  }, [])
  return { ref, leave }
}

/** How long the result screen's figures take to count up, and how long they wait for the banner. */
const COUNT_MS = 900
const COUNT_WAIT_MS = 350

/**
 * A ref for a block whose figures count up once, when it first shows: every element inside it
 * marked `data-count="1234"` runs from 0 to that number, eased, by writing its text (React wrote
 * the final figure there already, and gets it back at the end). Under reduced motion they simply
 * stand. One animation frame loop for all of them, no state.
 */
export function useCountUp<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  useEffect(() => {
    const els = ref.current ? [...ref.current.querySelectorAll<HTMLElement>('[data-count]')] : []
    if (!els.length || reduced?.matches) return
    const say = (k: number) => {
      for (const el of els) el.textContent = Math.round(Number(el.dataset.count) * k).toLocaleString('en-US')
    }
    const t0 = performance.now()
    let raf = 0
    const tick = (now: number) => {
      const k = Math.max(0, Math.min(1, (now - t0 - COUNT_WAIT_MS) / COUNT_MS))
      say(1 - (1 - k) ** 3)
      if (k < 1) raf = requestAnimationFrame(tick)
    }
    say(0)
    raf = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(raf)
      say(1)
    }
  }, [])
  return ref
}
