// How the battle camera moves under the player's hand: pan keys and screen edges with a short
// run-up and run-out, a glide after a drag is let go, and a rubber band at the map's edges. All of
// it is in screen pixels and real seconds, with exact exponentials, so it feels the same at 60 and
// at 240 frames a second and whatever the game speed. None of it touches the simulation.
//
// Only the player's input moves the camera here. With no input and nothing gliding, `stepPan`
// leaves the camera exactly where it is, so a camera put somewhere directly stays put.

export type Cam = { x: number; y: number; zoom: number }
/** How far the camera's centre may go, in world units. A map smaller than the view has lo = hi. */
export type Limits = { x0: number; x1: number; y0: number; y1: number }

/** Pan keys and edges: how fast the view gets up to speed and stops, per second (90% of the way in
 * 2.3 / k seconds: about an eighth of a second up, a sixth down). */
export const PAN_ACCEL = 18
export const PAN_BRAKE = 14
/** A drag let go while moving glides on, losing this share of its speed per second (it travels
 * speed / k pixels in all): a finger's flick carries further than a mouse's. */
export const GLIDE_TOUCH = 6
export const GLIDE_MOUSE = 10
/** Slower than this (px/s) at release is a stop, not a flick; faster than the top is capped. */
export const GLIDE_MIN = 120
export const GLIDE_MAX = 3500
/** The rubber band: the view can be pulled this many pixels past the map's edge at the very most,
 * ever harder the further it goes, and springs back when let go (90% in 2.3 / k seconds). */
export const BAND = 64
export const BAND_SPRING = 14
/** Keys and glides push no further into the band than this much pull (in pixels of travel). */
const BAND_PUSH = BAND * 4

/** Pixels pulled past an edge → pixels the view actually gives (never as much as BAND). */
export const band = (pull: number) => (pull * BAND) / (Math.abs(pull) + BAND)
/** The other way round: what pull gives this much. */
export const unband = (give: number) => {
  const g = Math.max(-BAND * 0.98, Math.min(BAND * 0.98, give))
  return (g * BAND) / (BAND - Math.abs(g))
}

/** A position that may have been dragged past its limits, as the band shows it. */
export function soft(raw: number, lo: number, hi: number, zoom: number) {
  if (raw < lo) return lo + band((raw - lo) * zoom) / zoom
  if (raw > hi) return hi + band((raw - hi) * zoom) / zoom
  return raw
}
/** And back: where a drag would have to be for the band to show this position. */
export function unsoft(shown: number, lo: number, hi: number, zoom: number) {
  if (shown < lo) return lo + unband((shown - lo) * zoom) / zoom
  if (shown > hi) return hi + unband((shown - hi) * zoom) / zoom
  return shown
}

export type Motion = {
  /** Key and edge panning, px/s. */
  vx: number
  vy: number
  /** The glide after a drag, px/s, and how fast it dies. */
  gx: number
  gy: number
  gk: number
  /** The view is (or may be) past the map's edge, on the band: clamping leaves it room. */
  loose: boolean
}
export const newMotion = (): Motion => ({ vx: 0, vy: 0, gx: 0, gy: 0, gk: GLIDE_TOUCH, loose: false })
/** Stop everything at once (a jump somewhere, a camera set from outside). */
export function halt(m: Motion) {
  m.vx = m.vy = m.gx = m.gy = 0
  m.loose = false
}
export const moving = (m: Motion) => m.vx !== 0 || m.vy !== 0 || m.gx !== 0 || m.gy !== 0 || m.loose

/** The speed a drag was let go at, from where the pointer was over its last moments (times in ms).
 * A pointer that had stopped before it lifted gives none. */
export function flingOf(samples: { t: number; x: number; y: number }[], now: number): { x: number; y: number } {
  const last = samples[samples.length - 1]
  if (!last || now - last.t > 60) return { x: 0, y: 0 }
  const first = samples.find((s) => last.t - s.t <= 90)!
  const dt = (last.t - first.t) / 1000
  if (dt < 0.012) return { x: 0, y: 0 }
  let x = (last.x - first.x) / dt
  let y = (last.y - first.y) / dt
  const v = Math.hypot(x, y)
  if (v < GLIDE_MIN) return { x: 0, y: 0 }
  if (v > GLIDE_MAX) {
    x *= GLIDE_MAX / v
    y *= GLIDE_MAX / v
  }
  return { x, y }
}

/** One axis of `stepPan`: returns the new position. */
function axis(pos: number, lo: number, hi: number, zoom: number, m: Motion, key: 'x' | 'y', want: number, dt: number, held: boolean) {
  const vk = key === 'x' ? 'vx' : 'vy'
  const gk = key === 'x' ? 'gx' : 'gy'
  // Keys and edges: the speed closes in on what's asked, and the distance is that curve's exact area.
  const k = want !== 0 ? PAN_ACCEL : PAN_BRAKE
  const e = Math.exp(-k * dt)
  let d = want * dt + ((m[vk] - want) * (1 - e)) / k
  m[vk] = want + (m[vk] - want) * e
  if (want === 0 && Math.abs(m[vk]) < 3) m[vk] = 0
  // The glide.
  if (m[gk] !== 0) {
    const eg = Math.exp(-m.gk * dt)
    d += (m[gk] * (1 - eg)) / m.gk
    m[gk] *= eg
    if (Math.abs(m[gk]) < 8) m[gk] = 0
  }
  const lim = pos < lo ? lo : pos > hi ? hi : pos
  let over = (pos - lim) * zoom
  if (d !== 0) {
    // Travel past an edge goes through the band, as a drag does.
    const raw = (over !== 0 ? lim + unband(over) / zoom : pos) + d / zoom
    const out = raw < lo ? lo : raw > hi ? hi : raw
    const pull = Math.max(-BAND_PUSH, Math.min(BAND_PUSH, (raw - out) * zoom))
    pos = out + band(pull) / zoom
    over = (pos - out) * zoom
    // A glide runs out fast against the edge.
    if (over !== 0 && m[gk] * over > 0) m[gk] *= Math.exp(-30 * dt)
  }
  // Nothing pushing outward and no finger holding it: the band pulls the view back.
  if (over !== 0 && !held && want * over <= 0) {
    const back = pos < lo ? lo : hi
    over *= Math.exp(-BAND_SPRING * dt)
    pos = Math.abs(over) < 0.5 ? back : back + over / zoom
  }
  return pos
}

/**
 * Moves the camera for one frame of `dt` real seconds. `wantX` and `wantY` are the speed the keys
 * and edges ask for, in px/s (0 for none); `held` is true while a finger or the mouse is dragging
 * the view (the band doesn't spring back under it).
 */
export function stepPan(c: Cam, m: Motion, wantX: number, wantY: number, lim: Limits, dt: number, held: boolean) {
  if (wantX === 0 && wantY === 0 && !moving(m)) return
  if (dt > 0) {
    c.x = axis(c.x, lim.x0, lim.x1, c.zoom, m, 'x', wantX, dt, held)
    c.y = axis(c.y, lim.y0, lim.y1, c.zoom, m, 'y', wantY, dt, held)
  }
  const out = c.x < lim.x0 || c.x > lim.x1 || c.y < lim.y0 || c.y > lim.y1
  m.loose = out || (held && m.loose)
}

/** Where the camera will come to rest if left alone: the glide run out, the band let go. */
export function settled(c: Cam, m: Motion, lim: (c: Cam) => Limits): Cam {
  const to = { x: c.x + (m.gx + m.vx * (m.gk / PAN_BRAKE)) / (m.gk * c.zoom), y: c.y + (m.gy + m.vy * (m.gk / PAN_BRAKE)) / (m.gk * c.zoom), zoom: c.zoom }
  const l = lim(to)
  to.x = Math.max(l.x0, Math.min(l.x1, to.x))
  to.y = Math.max(l.y0, Math.min(l.y1, to.y))
  return to
}
/** The battle's opening move: from close on the station out to the playing view. */
export const INTRO_S = 1.5
const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2)
/** The camera `t` seconds into the opening (the zoom in log space, so it reads as one steady pull back). */
export function introAt(from: Cam, to: Cam, t: number): Cam {
  const p = easeInOut(Math.max(0, Math.min(1, t / INTRO_S)))
  return { x: from.x + (to.x - from.x) * p, y: from.y + (to.y - from.y) * p, zoom: from.zoom * Math.pow(to.zoom / from.zoom, p) }
}
