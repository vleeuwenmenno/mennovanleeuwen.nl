import type { FactionId } from './data.ts'
import { hash, rng } from './models/kit.ts'
import { PALETTES } from './models/palettes.ts'

// The battle's effect art that isn't a ship: the bitmaps explosions are made of, painted once and
// kept (a soft noise puff for smoke), and the shapes debris is cut from. Render only: nothing here
// knows the battle, and whatever is random is seeded from a number, so a look is the same each time.
// render.ts and models/fx.ts draw with these.

const TAU = Math.PI * 2

/** The system asks for less motion (the same media query the rest of MvL OS goes by): the battle
 * then neither shakes nor flashes the screen, whatever its own setting says. */
const reducedMQ = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null
export const reducedMotion = () => !!reducedMQ?.matches

/**
 * How the screen answers a big explosion: how far it may shake (pixels, at full trauma) and how fast
 * trauma drains (per second); the flash's strongest alpha and how long it lasts (seconds). Trauma
 * runs from 0 to 1 and the shake goes by its square, so small knocks barely show and big ones don't
 * add up to chaos.
 */
export const SHAKE = { px: 13, decay: 1.5, flash: 0.26, flashTime: 0.32 }

/** Factions whose ships are alive: they hatch rather than launch, and tear wetly rather than shear
 * (ichor and mist where the others throw sparks, plating and smoke). */
export const ORGANIC: Partial<Record<FactionId, true>> = { swarm: true }

const sprites = new Map<string, HTMLCanvasElement>()
function sprite(key: string, size: number, paint: (g: CanvasRenderingContext2D, r: number) => void) {
  let c = sprites.get(key)
  if (!c) {
    c = document.createElement('canvas')
    c.width = c.height = size
    const g = c.getContext('2d')!
    g.translate(size / 2, size / 2)
    paint(g, size / 2)
    sprites.set(key, c)
  }
  return c
}

/**
 * Soft glows (engines, fire, flashes, ion shots, beacons) as small bitmaps painted once per colour,
 * instead of a radial gradient made for every glow on every frame: the same gradient, painted into
 * a 128 px square once, then stretched to each glow's size (a soft gradient scales up cleanly).
 * `stops` are the gradient's, from the middle out to the edge; `key` names the look.
 */
export const glowSprite = (key: string, stops: readonly (readonly [number, string])[]) =>
  sprite(`glow|${key}`, 128, (g, r) => {
    const grd = g.createRadialGradient(0, 0, 0, 0, 0, r)
    for (const [at, col] of stops) grd.addColorStop(at, col)
    g.fillStyle = grd
    g.fillRect(-r, -r, r * 2, r * 2)
  })
/** A glow with a white (or warm) heart, `color` from `mid` of the way out, fading to nothing. */
export const hotGlow = (heart: string, mid: number, color: string) => glowSprite(`${heart}|${mid}|${color}`, [[0, heart], [mid, color], [1, 'rgba(0,0,0,0)']])

/** The red, green and blue of a colour written as `#rrggbb` or `rgb(a)(r,g,b…)`. */
function rgbOf(color: string): [number, number, number] {
  if (color[0] === '#') {
    const n = parseInt(color.slice(1), 16)
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
  }
  const m = /(\d+)\D+(\d+)\D+(\d+)/.exec(color)
  return m ? [+m[1], +m[2], +m[3]] : [60, 60, 68]
}
const tone = ([r, g, b]: [number, number, number], k: number, add: number, a: number) =>
  `rgba(${Math.min(255, Math.round(r * k + add))},${Math.min(255, Math.round(g * k + add))},${Math.min(255, Math.round(b * k + add))},${a})`

/** An explosion's flash: a small white heart in a wide, thin halo of `color` that falls away fast,
 * so a big one lights the space round it rather than sitting there as a ball. */
export const flashGlow = (color: string) => {
  const c = rgbOf(color)
  return glowSprite(`flash|${color}`, [[0, '#ffffff'], [0.1, tone(c, 1, 0, 0.95)], [0.28, tone(c, 1, 0, 0.42)], [0.6, tone(c, 1, 0, 0.1)], [1, tone(c, 1, 0, 0)]])
}

/** How many different puffs there are of each colour. */
export const SMOKE_VARIANTS = 3
/**
 * A puff of smoke: a soft, lumpy cloud in `color`, lit a little from the top left as the ships are
 * and darker underneath, fading to nothing at its edge. Painted once per colour and variant from
 * overlapping soft blobs; drawn turned and stretched, a few of them make a plume with no edge in it.
 */
export function smokePuff(color: string, variant: number) {
  const v = ((variant % SMOKE_VARIANTS) + SMOKE_VARIANTS) % SMOKE_VARIANTS
  return sprite(`smoke|${color}|${v}`, 96, (g, R) => {
    const r = rng(hash(v, 0x5310e))
    const base = rgbOf(color)
    const blob = (x: number, y: number, rad: number, col0: string, col1: string) => {
      const grd = g.createRadialGradient(x, y, 0, x, y, rad)
      grd.addColorStop(0, col0)
      grd.addColorStop(1, col1)
      g.fillStyle = grd
      g.fillRect(x - rad, y - rad, rad * 2, rad * 2)
    }
    // The body: lumps round the middle.
    for (let i = 0; i < 16; i++) {
      const a = r() * TAU
      const d = Math.sqrt(r()) * R * 0.46
      const rad = R * (0.26 + r() * 0.26)
      blob(Math.cos(a) * d, Math.sin(a) * d, rad, tone(base, 1.25, 16, 0.34), tone(base, 1.25, 16, 0))
    }
    // Lit lumps towards the light, darker ones away from it.
    g.globalCompositeOperation = 'source-atop'
    for (let i = 0; i < 7; i++) {
      const a = r() * TAU
      const d = r() * R * 0.3
      const rad = R * (0.16 + r() * 0.2)
      blob(Math.cos(a) * d - R * 0.2, Math.sin(a) * d - R * 0.2, rad, tone(base, 1.9, 46, 0.3), tone(base, 1.9, 46, 0))
      blob(Math.cos(a) * d + R * 0.22, Math.sin(a) * d + R * 0.22, rad * 1.2, tone(base, 0.5, 0, 0.34), tone(base, 0.5, 0, 0))
    }
    // Nothing reaches the edge of the bitmap.
    g.globalCompositeOperation = 'destination-in'
    const edge = g.createRadialGradient(0, 0, R * 0.35, 0, 0, R)
    edge.addColorStop(0, 'rgba(0,0,0,1)')
    edge.addColorStop(0.7, 'rgba(0,0,0,0.75)')
    edge.addColorStop(1, 'rgba(0,0,0,0)')
    g.fillStyle = edge
    g.fillRect(-R, -R, R * 2, R * 2)
  })
}

/** The smoke of the battle's own fires (a ship's side has its own, PALETTES[f].smoke). */
export const SMOKE = 'rgba(58,56,64,1)'

/**
 * Shards of plating: a few jagged outlines, each a ring of points round its middle at about one
 * unit out, as x, y pairs. A piece of debris is one of these, scaled, turned and filled in one of
 * its hull's colours.
 */
export const SHARDS: readonly Float32Array[] = Array.from({ length: 8 }, (_, i) => {
  const r = rng(hash(i, 0x5a4d))
  const n = 3 + (i % 3)
  const pts: number[] = []
  const a0 = r() * TAU
  // Longer one way than the other: torn plate, not gravel.
  const sx = 0.75 + r() * 0.55
  const sy = 0.35 + r() * 0.35
  for (let k = 0; k < n; k++) {
    const a = a0 + ((k + (r() - 0.5) * 0.7) / n) * TAU
    const d = 0.65 + r() * 0.5
    pts.push(Math.cos(a) * d * sx, Math.sin(a) * d * sy)
  }
  return Float32Array.from(pts)
})

/** What a side's wreckage is made of: the colours its debris is filled in (hull plating, mostly,
 * with some trim and bare metal), and the line round each piece. A living ship's are its flesh and
 * the ichor in it. */
export type Wreckage = { fills: readonly string[]; outline: string; fire: readonly [string, string]; flash: string; spark: string; ring: string; smoke: string; organic: boolean }
const wreckages = new Map<FactionId, Wreckage>()
export function wreckageOf(f: FactionId): Wreckage {
  let w = wreckages.get(f)
  if (!w) {
    const p = PALETTES[f]
    const organic = !!ORGANIC[f]
    w = organic
      ? { fills: [p.hull[1], p.hull[2], p.hull2[1], p.accent[1], p.accent[2], p.ember[1]], outline: p.outline, fire: [p.ember[2], p.accent[2]], flash: p.accent[1], spark: p.ember[0], ring: p.accent[0], smoke: tone(rgbOf(p.accent[2]), 0.62, 8, 1), organic }
      : { fills: [p.hull[0], p.hull[1], p.hull[2], p.hull2[1], p.accent[1], p.metal[1]], outline: p.outline, fire: ['#ffb347', '#ff6a2a'], flash: '#fff3d0', spark: '#ffe9b0', ring: '#ffd9a0', smoke: SMOKE, organic }
    wreckages.set(f, w)
  }
  return w
}
/** Wreckage that is nobody's (a rock shattered by a ship jumping in). */
export const RUBBLE: Wreckage = { fills: ['#8a7a68', '#6f6152', '#574b40'], outline: '#2a231d', fire: ['#ffb347', '#ff6a2a'], flash: '#fff3d0', spark: '#ffe9b0', ring: '#ffd9a0', smoke: SMOKE, organic: false }

/**
 * A bolt of weapon fire as a bitmap, painted once per colour, four times as long as it is thick: a
 * soft glow in `color` swelling from a thin tail (the left edge) to a bright head, with a white-hot
 * core along it. Drawn turned to the way the bolt flies and stretched to its length and thickness,
 * with the head at `BOLT_HEAD` of its length.
 */
export function boltSprite(color: string) {
  const key = `bolt|${color}`
  let cv = sprites.get(key)
  if (cv) return cv
  cv = document.createElement('canvas')
  const W = (cv.width = 192)
  const H = (cv.height = 48)
  const g = cv.getContext('2d')!
  g.translate(0, H / 2)
  const c = rgbOf(color)
  const blob = (x: number, rad: number, col0: string, col1: string) => {
    const grd = g.createRadialGradient(x, 0, 0, x, 0, rad)
    grd.addColorStop(0, col0)
    grd.addColorStop(1, col1)
    g.fillStyle = grd
    g.fillRect(x - rad, -rad, rad * 2, rad * 2)
  }
  g.globalCompositeOperation = 'lighter'
  const R = H / 2
  const x0 = 6
  const x1 = W * BOLT_HEAD
  for (let i = 0; i <= 60; i++) {
    const t = i / 60
    blob(x0 + (x1 - x0) * t, R * (0.22 + 0.66 * t * t), tone(c, 1, 0, 0.05 + 0.16 * t * t), tone(c, 1, 0, 0))
  }
  for (let i = 0; i <= 60; i++) {
    const t = i / 60
    blob(x0 + (x1 - x0) * (0.2 + 0.8 * t), R * (0.1 + 0.26 * t), `rgba(255,255,255,${0.08 + 0.3 * t})`, 'rgba(255,255,255,0)')
  }
  // The head: a bright point with a little bloom.
  blob(x1, R * 0.98, tone(c, 1, 30, 0.55), tone(c, 1, 0, 0))
  blob(x1, R * 0.5, 'rgba(255,255,255,0.95)', 'rgba(255,255,255,0)')
  sprites.set(key, cv)
  return cv
}
/** Where along a bolt's bitmap its head sits (0 its tail's tip, 1 the other edge). */
export const BOLT_HEAD = 0.87

/**
 * A gun's muzzle flash as a bitmap, by colour: a white-hot burst at the muzzle (a quarter of the way
 * along, `MUZZLE_AT`) with a tongue of `color` thrown forward and two short ones out to the sides.
 * Drawn turned to the way the shot went.
 */
export function muzzleSprite(color: string) {
  return sprite(`muzzle|${color}`, 96, (g, R) => {
    const c = rgbOf(color)
    const mx = R * (MUZZLE_AT * 2 - 1)
    g.globalCompositeOperation = 'lighter'
    const tongue = (len: number, wide: number, rot: number, a: number) => {
      g.save()
      g.translate(mx, 0)
      g.rotate(rot)
      g.scale(len, wide)
      const grd = g.createRadialGradient(0.45, 0, 0, 0.45, 0, 0.55)
      grd.addColorStop(0, tone(c, 1, 40, a))
      grd.addColorStop(0.5, tone(c, 1, 0, a * 0.5))
      grd.addColorStop(1, tone(c, 1, 0, 0))
      g.fillStyle = grd
      g.fillRect(-0.2, -1, 1.3, 2)
      g.restore()
    }
    tongue(R * 1.45, R * 0.3, 0, 0.9)
    tongue(R * 0.5, R * 0.16, Math.PI / 2, 0.7)
    tongue(R * 0.5, R * 0.16, -Math.PI / 2, 0.7)
    const grd = g.createRadialGradient(mx, 0, 0, mx, 0, R * 0.42)
    grd.addColorStop(0, 'rgba(255,255,255,1)')
    grd.addColorStop(0.35, tone(c, 1, 60, 0.8))
    grd.addColorStop(1, tone(c, 1, 0, 0))
    g.fillStyle = grd
    g.fillRect(-R, -R, R * 2, R * 2)
  })
}
/** Where along a muzzle flash's bitmap the muzzle sits. */
export const MUZZLE_AT = 0.27
