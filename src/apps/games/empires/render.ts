import { ORBITAL_TOP, orbitalType, CYARD_SOCKETS, FACTION_IDS, MODULE, STATION_SOCKETS, YARD_GANTRIES, YARD_SOCKETS, FACTIONS, REBUILD, SURVEY_RADIUS, UNIT, dims, isEngineer, isShip, type FactionId, type HardpointKind, type Tier, type UnitType, type WeaponKind } from './data'
import { HP_COLOR, HP_ICON, hpName } from './icons'
import { rng, type MapDef, type Nebula, type Patch, type Pt, type Rect } from './maps'
import { type Shot, RETREAT_TIME, atHome, auraOf, building, drainOf, escorts, foes, hpPos, hullCap, near, projecting, radius, regrowOf, calm, SALVAGE_RANGE, canSee, eyesOf, sensorOf, shieldAuraOf, shieldFull, shieldMax, shipPoint, type Owner, type SimEvent, type Unit, type World } from './sim'
import { BREAK_WEIGHTS, breakPieces, hullState, modelFor, unitForSprite, wreckState, type HullState, type Model } from './models/index.ts'
import { BEACON_SENSOR, YARD_BERTHS } from './data'
import { ModelFx } from './models/fx.ts'
import { hash, rng as seeded } from './models/kit.ts'
import { PALETTES } from './models/palettes.ts'
import { drawHull, drawMounts, drawPiece, liveEngines, outlineOf, type Shadow } from './models/paint.ts'
import { averageRings, moduleRing } from './ranges.ts'
import { AFTER, STREAK, WARP_STYLE, WarpFx, type Rift, type ShipFn } from './warpfx.ts'
import { getSettings } from './settings.ts'
import { BOLT_HEAD, MUZZLE_AT, boltSprite, muzzleSprite, ORGANIC, RUBBLE, SHAKE, SHARDS, flashGlow, reducedMotion, glowSprite, hotGlow, smokePuff, wreckageOf, type Wreckage } from './battlefx.ts'

// Drawing the battle on a 2D canvas: the painted backdrop and two star layers in parallax, nebulas
// and asteroid fields, ore, rocks and beacons, the ships and structures (procedural cel-shaded
// models, see models/; with engine glow, shield shimmer and hardpoint markers), laser bolts,
// explosions and smoke, then fog of war on top. The minimap is drawn here too. The only pictures it
// loads are the world's: the backdrop, the rocks, ore and beacons, and the planets.

const BASE = '/games/empires/'
/** The order icons on map tags, the same shapes as the order cursors (32 px boxes). Made on first
 * use: Path2D only exists in a browser. */
const TAG_PATHS = {
  patrol: 'M6 13a10 10 0 0 1 17-5M26 19a10 10 0 0 1-17 5M23 3.5v4.8h-4.8M9 28.5v-4.8h4.8',
  guard: 'M16 4l9 3.5v7c0 6-4 10-9 12.5-5-2.5-9-6.5-9-12.5v-7z',
  repair: 'M16 3.5a12.5 12.5 0 1 0 0.01 0zM16 9.5v13M9.5 16h13',
}
const tagIcons = new Map<string, Path2D>()
const tagIcon = (k: keyof typeof TAG_PATHS) => {
  let p = tagIcons.get(k)
  if (!p) tagIcons.set(k, (p = new Path2D(TAG_PATHS[k])))
  return p
}
const WORLD_SPRITES = ['asteroid-1', 'asteroid-2', 'asteroid-ore', 'beacon', 'backdrop']

export type Camera = { x: number; y: number; zoom: number }

// Colours relative to the viewer: us, our allies, everyone else.
export const OWN = '#7dffa0'
export const ALLY = '#5b9bff'
export const ENEMY = '#ff5a50'
/** A player's colour as the viewer sees it. */
export const relColor = (w: World, me: Owner, o: Owner) => (o === me ? OWN : w.players[o].team === w.players[me].team ? ALLY : ENEMY)
/** A team's colour as the viewer sees it (beacons and ore belong to teams). */
const teamColor = (w: World, me: Owner, team: number) => (team === w.players[me].team ? OWN : ENEMY)

export type View = {
  me: Owner
  /** Health bars: on damaged ships (the default), always, or only on selected and hovered ones. */
  bars: 'damaged' | 'always' | 'selected'
  /** A faint ring under every ship in its relative colour, to tell allies from enemies. */
  rings: boolean
  /** The fog grid overlay (F2): where our sight ends, cell by cell. */
  fogGrid?: boolean
  /** Dev cheat: no fog of war. */
  reveal?: boolean
  /** A structure's gun picked by clicking it, ringed. */
  turretPick?: { unit: number; hp: number } | null
  selected: Set<number>
  hover: number
  hoverHp: number
  /** Screen-space drag rectangle. */
  box: { x0: number; y0: number; x1: number; y1: number } | null
  /** The ore asteroid clicked on, or -1. */
  node: number
  hoverNode: number
  /** The wreck under the pointer, or 0. */
  hoverWreck: number
  /** A move line being drawn with the right button, and where each ship (or squadron) would go. */
  /** A right-drag being made: the drawn line (or, for one ship or squadron, where it goes and an
   * arrow the way it will face), and one spot per ship. */
  line?: {
    path: { x: number; y: number }[]
    spots: { x: number; y: number }[]
    attack: boolean
    ring: boolean
    face?: number | null
    /** A Shift-drag: the circle to attack in, and the enemies inside it now. */
    area?: { x: number; y: number; r: number; targets: { x: number; y: number; r: number }[] } | null
  } | null
  /** Before the battle starts: every player's start area, and where our station would go. */
  areas?: { r: Rect; color: string; label: string; mine: boolean }[]
  ghost?: { x: number; y: number; ok: boolean } | null
  /** A ship being dragged out of the reserve: where it would drop out, and whether it can. */
  warpGhost?: { sprite: string; x: number; y: number; a: number; size: number; ok: boolean; why: string | null; field: boolean } | null
  /** A player whose ships aren't drawn yet: ours, until we've picked where to start. */
  hideOwner?: number
  showRally: boolean
  /** Weapon range rings: round the ship or structure under the pointer, round the selected ones
   * (touch, which has no hover), or none (the setting is off). */
  ranges?: 'hover' | 'selected' | 'off'
  /** Hybrid bases: a yard being placed, its ghost where it would go (green where it can, red with
   * why where it can't) and the Command Station's build radius round it. */
  place?: { t: UnitType; x: number; y: number; a: number; ok: boolean; why: string | null; cost: number; rebuild: boolean; ring: { x: number; y: number; r: number } } | null
  /** The build radius, faintly, while the station or engineers are selected. */
  buildRing?: { x: number; y: number; r: number } | null
  /** Guard armed, and the ship under the pointer is one the selection would escort: tagged "Escort". */
  escortHint?: number
  /** No order armed, and the pointer is over a damaged ship or structure of ours or an ally's that
   * the selection's repair ships would repair on a right-click: tagged "Repair". */
  repairHint?: number
}

type Particle = {
  /** `debris`: a shard of plating (battlefx SHARDS); `glob`: a living ship's, a wet drop of it. */
  kind: 'spark' | 'fire' | 'smoke' | 'ring' | 'flash' | 'debris' | 'muzzle' | 'glob'
  x: number; y: number; vx: number; vy: number; life: number; max: number; size: number; grow: number; color: string; rot: number; vr: number
  /** Which of its kind's looks: a smoke puff's bitmap, a shard's outline, and for a ring 1 when it
   * is a living ship's (soft and warbling, where the others are a clean shock wave) or 2 for a thin
   * ripple. */
  var: number
  /** A glowing one's glow (see glowSprite) or a puff's bitmap, looked up the first time it's drawn. */
  glow?: HTMLCanvasElement
}
/** What a new particle may say; the rest takes defaults (see Renderer.add). */
type ParticleSpec = { kind?: Particle['kind']; x: number; y: number; vx?: number; vy?: number; life?: number; size?: number; grow?: number; color?: string; rot?: number; vr?: number; var?: number }

/**
 * Device pixels per CSS pixel on the battle canvas: the screen's, at most 2, as EmpiresAtWar sizes
 * the canvas. Bitmaps are painted for this density: a phone's 3x would paint every one 2.25 times
 * the pixels the canvas can show.
 */
const canvasDpr = () => Math.min(2, window.devicePixelRatio || 1)

/** An engine's glow, by its colour (looked up for every engine on every frame, so by colour alone). */
const engineGlows = new Map<string, HTMLCanvasElement>()
const engineGlow = (color: string) => {
  let c = engineGlows.get(color)
  if (!c) engineGlows.set(color, (c = hotGlow('#ffffff', 0.3, color)))
  return c
}
/** A particle's glow: fire has a warm heart, a flash or muzzle flash a white one (a living ship's
 * ichor, `var` 1, none: its own colour all through, so a burst of it stays that colour). */
const particleGlow = (q: Particle) => (q.glow ??= q.kind === 'flash' ? flashGlow(q.color) : hotGlow(q.var ? q.color : q.kind === 'muzzle' ? '#ffffff' : '#fff2c0', 0.35, q.color))
/** The nearest engine hardpoint to each engine glow of a unit type (-1 for none), worked out once
 * per type: a glow goes dark with its hardpoint. */
const nearEngines = new WeakMap<UnitType, number[]>()
function enginesNear(t: UnitType) {
  let out = nearEngines.get(t)
  if (!out) {
    const engines = t.hardpoints.flatMap((h, i) => (h.kind === 'engine' ? [i] : []))
    out = t.engines.map(([gx, gy]) => engines.reduce((a, b) => (Math.hypot(t.hardpoints[b].x - gx, t.hardpoints[b].y - gy) < Math.hypot(t.hardpoints[a].x - gx, t.hardpoints[a].y - gy) ? b : a), engines[0] ?? -1))
    nearEngines.set(t, out)
  }
  return out
}
/** A blast still to come in a ship's break-up (or a rock's): when, where, how big, in whose
 * colours, and whether it is the last and biggest. `dy`: the hull it is tearing apart. */
type Pending = { at: number; x: number; y: number; size: number; final: boolean; wk: Wreckage; dy?: Dying }
/**
 * A warship breaking up where we can see it. From the kill until its last blast (`end`, on the
 * renderer's clock) its hull stays in view as it died, shaking and burning, shedding the parts its
 * wreck will be missing (`shed`, places in the model's `detachable`) one blast at a time; then it
 * fades into the wreck the battle left (`wreck`, its id once known), which fades in under it.
 */
type Dying = { u: Unit; m: Model; st: HullState; x: number; y: number; rot: number; size: number; born: number; end: number; wreck: number; shed: number[]; jolt: number; fireT: number }
/** The most the renderer keeps queued at once, however much battle one frame brings (see
 * consume): staged blasts, hulls breaking up in view, and kills remembered for a second. */
const QUEUE = { blasts: 160, dying: 12, kills: 300 }
/** How far past the screen's edges the fog of war is painted (pixels, at least SHAKE.px rounded up
 * to the fog's own 4 px cells): the picture shifts under a shake, and the fog with it. */
const FOG_PAD = 16
/** Seconds a dying hull takes to fade into its wreck after its last blast (the flash covers it). */
const XFADE = 0.5
/** Burning ships stop trailing new smoke once this many puffs are about: fewer the nearer it gets,
 * so a big battle's smoke stays about this much to draw (explosions always get theirs). */
const TRAIL_SMOKE = 70
/** Explosions throw less smoke the nearer the count is to this, down to a quarter of theirs, so
 * smoke of every kind stays bounded. Puffs under `SMOKE_MIN_PX` on screen aren't drawn. */
const SMOKE_MAX = 150
const SMOKE_MIN_PX = 2.5
/** How strongly smoke shows at its thickest. */
const SMOKE_ALPHA = 0.62
/** The line round a shard of debris. */
const SHARD_EDGE = 'rgba(12,14,20,0.8)'
/** One small rock in an asteroid field, circling slowly round its spot as it tumbles. */
type FieldRock = { x: number; y: number; size: number; rot: number; spin: number; kind: number; orbit: number; phase: number; speed: number }
/** One layer of a nebula: a pre-painted cloud, turned slowly so the gas seems to churn. */
type CloudLayer = { img: HTMLCanvasElement; x: number; y: number; r: number; spin: number; add: boolean; phase: number }
type TerrainArt = { map: MapDef; clouds: CloudLayer[]; rocks: FieldRock[]; fields: Patch[] }

const TAU = Math.PI * 2
/** A bolt's length and width in world units, by kind: slim and long, so they read as thin streaks
 * of light next to the big hulls rather than fat dashes. */
const BOLTS = { turbo: [72, 3], flak: [15, 1.5], laser: [30, 1.7] } as const
/**
 * How research shows on the battlefield, without drawing anything more: a bolt from guns upgraded by
 * +20% is `bolt` times that longer (and a little fatter), an engine glow on a ship made 20% faster
 * `engine` times that bigger, neither past `max` times its plain size.
 */
const UPGRADED = { bolt: 1.4, engine: 1.5, max: 1.6 }
/**
 * How weapon fire is drawn. A bolt is a glow bitmap (battlefx boltSprite) once its glow is at least
 * `spritePx` thick on screen; smaller than that the softness can't be seen, so they are tapered
 * slivers, all of one colour in one path and one fill, never shorter than `minLen` or thinner than
 * `minWide` pixels, so a fleet fight seen from far off is still streaks of each side's colour.
 * A gun flashes at its muzzle for
 * `muzzle` seconds after a shot (`flash`: how big by kind, world units; left out under `minFlash`
 * pixels) and its turret is thrown back for `recoil` seconds. A hit on a hull leaves a hot spot for
 * `hot` seconds (`spot`: its radius, heavy and light; left out under `minSpot` pixels; at most
 * `maxHot` at once). `maxSprites` and `maxFlashes` cap what one frame draws as bitmaps: over
 * that, the threshold rises until the frame fits, so the thinnest bolts turn to slivers and the
 * smallest flashes go first, and it eases back when the fight thins out.
 */
const FIRE = {
  spritePx: 8, minLen: 10, minWide: 1.3,
  // What a frame may spend on fire (see Renderer.boltPx): bolts drawn as bitmaps, and muzzle flashes.
  maxSprites: 90, maxFlashes: 48,
  muzzle: 0.09, flash: { turbo: 26, laser: 13, flak: 11, missile: 15, ion: 24 } as Record<WeaponKind, number>, minFlash: 2.2,
  recoil: 0.16,
  hot: 0.55, spot: [16, 7], minSpot: 3, maxHot: 64,
}
/** The keys small shots are gathered under that aren't a side's colour (see Renderer.drawShots),
 * and what each is filled in. */
const CORE = 'core'
const MISSILE_TRAIL = 'missile-trail'
const MISSILE_HEAD = 'missile-head'
const ION_TAIL = 'ion-tail'
const SLIVER_FILL: Record<string, string> = { [MISSILE_TRAIL]: 'rgb(255,200,140)', [MISSILE_HEAD]: '#fff4d0', [ION_TAIL]: 'rgb(150,225,255)' }
/** Flak's tracer colour, whoever fires it. */
const FLAK = '#ffcf70'
/** A shield hit: how long the cells stay lit (seconds), and their alpha as they fade (thirds of that). */
const SHIELD = { time: 0.42, alpha: [0.8, 0.5, 0.22] }
/**
 * A shield boost: the ability itself is over at once, so what shows is the charge it put in. A
 * bubble snaps shut round the ship (`rise` seconds), stays while that charge lasts, thinner as it
 * is shot away, and goes in `fall` seconds: burst open when the charge is spent, or drawn back into
 * the ship once it has held for `hold`.
 */
const BOOST = { rise: 0.45, hold: 8, fall: 0.55, arcs: 6 }
type Boost = { u: Unit; at: number; gain: number; left: number; last: number; end: number; burst: boolean }
/**
 * What marks the selection (and the unit under the pointer). Corner brackets round each hull, not a
 * circle of its radius. Hardpoint markers on one selected ship, on the hovered one, and on every
 * selected ship once the camera is at least `hpZoom` close (and the hull is big enough to read
 * them, as before), or the ship itself is at least `hpFill` of the view's longer side long on
 * screen (a flagship filling a phone, where there is no pointer to hover with): a fleet selected
 * from afar isn't buried in icons. Below `squadZoom`, strike
 * craft that fly together (a squadron, or a station's defense wing) share one bracket and one bar,
 * while they are within `squadPx` pixels of each other on screen.
 */
const MARK = { hpZoom: 0.9, hpFill: 0.45, squadZoom: 0.9, squadPx: 110, pad: 5, arm: 0.32, minArm: 5, maxArm: 22 }
/** Strike craft flying together, as drawn this frame: the box round them (world units), their hull
 * and shields added up, and whether any of them is selected, hovered or showing its bars. */
type Squad = {
  x0: number; y0: number; x1: number; y1: number; hull: number; hullMax: number; shield: number; full: number; cap: number; sel: boolean; hov: boolean; bars: boolean; rel: string; seen: number
  /** Its craft, with what each would show by itself (1 selected, 2 hovered, 4 its bars): spread
   * too far apart to be one mark, each gets its own after all. */
  us: Unit[]
  own: number[]
}
/** A hot spot where a shot hit a hull: stuck to the hull (`u`; `dx` along its heading and `dy`
 * across it, so it turns with the hull) while it lives. */
type Hot = { u: Unit; dx: number; dy: number; life: number; max: number; size: number; glow: HTMLCanvasElement }
/** An undamaged hull. */
const FRESH: HullState = { detached: 0, scorch: 0, variant: 0 }

/** A welding beam's colours: its glow and core (fixed, faded with globalAlpha), and its flash's
 * glow sprite (`key`, `stops`, see glowSprite). */
type WeldLook = { glow: string; core: string; key: string; stops: readonly (readonly [number, string])[] }
/** A welding beam's size in world units: its glow's width and its core's, and its flash's radius. */
type WeldSize = { glow: number; core: number; flash: number }
/**
 * Welding beams: the engineers' (each faction's own colours, FactionInfo `weld`: blue-white for the
 * Republic, orange for the droids) and a yard's gantries' (small and green), sized in world units so
 * they shrink with the ships when zoomed out. The flash is left out below `minFlashPx` on screen, its
 * sparks below `minSparkPx`.
 */
const WELD = {
  /** Each faction's engineers' beam. */
  side: Object.fromEntries(FACTION_IDS.map((f) => {
    const c = FACTIONS[f].weld
    return [f, { glow: c.glow, core: c.core, key: `weld-${f}`, stops: [[0, '#ffffff'], [0.3, c.mid], [1, c.edge]] } as WeldLook]
  })) as Record<FactionId, WeldLook>,
  yard: { glow: 'rgb(80,255,140)', core: 'rgb(205,255,215)', key: 'weld-yard', stops: [[0, '#f4fff6'], [0.3, 'rgba(120,255,160,0.85)'], [1, 'rgba(60,255,120,0)']] } as WeldLook,
  engineer: { glow: 4.5, core: 1.3, flash: 5 } as WeldSize,
  gantry: { glow: 4, core: 1.2, flash: 4.5 } as WeldSize,
  minFlashPx: 2.5,
  minSparkPx: 4,
}
/** A launch's docking light: a small amber glow sprite. */
const LAUNCH_LIGHT = { key: 'launch-light', stops: [[0, '#ffffff'], [0.25, 'rgba(255,214,120,0.95)'], [1, 'rgba(255,170,60,0)']] as const }

/**
 * The faction mechanics' effects (sim.ts; see "Faction mechanics" in README.md), each in its side's
 * own colours: its bolts (FactionInfo `bolt`) and its engines (the palette's `engine`). A drain ship's
 * tendrils reach out to the enemies it bites, at most `tendrils` of them, and heal sparks rise off
 * the allies it mends; a fire-control ship rings its reach and, while selected or seen up close,
 * lines to what its ships are firing on (at most `lines`); a living hull growing back glows; a
 * spinal gun gathers charge at its muzzle (from `chargeFrom` of its reload, on ships at least `minPx`
 * on screen) and fires as a lance of light (`beamLife` seconds); a Swarm brood bursts from its sac.
 * All drawn only on screen, a few calls per ship that has one, so a big battle (where few ships
 * have them) pays next to nothing.
 */
const MECH = { tendrils: 6, lines: 8, links: 8, sparkEvery: 0.18, beamLife: 0.22, chargeFrom: 0.55, minPx: 18 }
/** A living hull's glow, by faction: its engine colour, rimmed in its bolt colour. */
const regrowGlow = (f: FactionId) => glowSprite(`regrow|${f}`, [[0, 'rgba(0,0,0,0)'], [0.45, PALETTES[f].engine], [0.75, FACTIONS[f].bolt], [1, 'rgba(0,0,0,0)']])
/** A spinal gun's charge, by faction: a white heart in its bolt colour. */
const chargeGlow = (f: FactionId) => hotGlow('#ffffff', 0.3, FACTIONS[f].bolt)
/** Which hardpoints of a type carry a spinal gun (Weapon spinal), worked out once per type. */
const spinalHps = new WeakMap<UnitType, number[]>()
function spinalsOf(t: UnitType) {
  let out = spinalHps.get(t)
  if (!out) spinalHps.set(t, (out = t.hardpoints.flatMap((h, i) => (h.weapon?.spinal ? [i] : []))))
  return out
}

/**
 * A nebula patch painted once into a small canvas (a quarter of world size; it's soft anyway):
 * dozens of overlapping coloured puffs, a few bright wisps, a few darker gaps, then faded out
 * towards the patch's edge, where its effect on ships ends.
 */
function cloudCanvas(n: Nebula, seed: number, bright: boolean) {
  const k = 0.25
  const R = n.r * 1.08
  const size = Math.max(8, Math.ceil(R * 2 * k))
  const c = document.createElement('canvas')
  c.width = c.height = size
  const g = c.getContext('2d')!
  const r = rng(seed)
  const mid = size / 2
  const puff = (d: number, rad: number, color: (hue: number) => [string, string]) => {
    const a = r() * TAU
    const dd = Math.sqrt(r()) * d
    const x = mid + Math.cos(a) * dd
    const y = mid + Math.sin(a) * dd
    const pr = rad * (0.6 + r() * 0.8)
    const [c0, c1] = color(n.hue + (r() - 0.5) * 44)
    const grd = g.createRadialGradient(x, y, 0, x, y, pr)
    grd.addColorStop(0, c0)
    grd.addColorStop(1, c1)
    g.fillStyle = grd
    g.fillRect(x - pr, y - pr, pr * 2, pr * 2)
  }
  const nr = n.r * k
  for (let i = 0; i < (bright ? 14 : 30); i++)
    puff(nr * 0.75, nr * (bright ? 0.22 : 0.4), (h) => [`hsla(${h},78%,${48 + r() * 18}%,${(bright ? 0.1 : 0.17) + r() * 0.12})`, `hsla(${h},78%,40%,0)`])
  g.globalCompositeOperation = 'lighter'
  for (let i = 0; i < (bright ? 8 : 4); i++) puff(nr * 0.6, nr * 0.15, (h) => [`hsla(${h},95%,75%,${0.06 + r() * 0.08})`, `hsla(${h},95%,70%,0)`])
  g.globalCompositeOperation = 'destination-out'
  for (let i = 0; i < 5; i++) puff(nr * 0.8, nr * 0.18, () => [`rgba(0,0,0,${0.2 + r() * 0.2})`, 'rgba(0,0,0,0)'])
  g.globalCompositeOperation = 'destination-in'
  const edge = g.createRadialGradient(mid, mid, nr * 0.5, mid, mid, R * k)
  edge.addColorStop(0, 'rgba(0,0,0,1)')
  edge.addColorStop(1, 'rgba(0,0,0,0)')
  g.fillStyle = edge
  g.fillRect(0, 0, size, size)
  return c
}

function terrainArt(map: MapDef): TerrainArt {
  const clouds: CloudLayer[] = []
  map.nebulas.forEach((n, i) => {
    const seed = map.seed * 31 + i * 977
    clouds.push({ img: cloudCanvas(n, seed, false), x: n.x, y: n.y, r: n.r * 1.08, spin: 0.006 + (i % 3) * 0.002, add: false, phase: i })
    clouds.push({ img: cloudCanvas(n, seed + 1, true), x: n.x, y: n.y, r: n.r * 1.08, spin: -0.011, add: true, phase: i + 2 })
  })
  const rocks: FieldRock[] = []
  map.fields.forEach((f, i) => {
    const r = rng(map.seed * 17 + i * 613)
    const count = Math.round(Math.min(180, Math.max(20, (f.r * f.r) / 1700)))
    for (let k = 0; k < count; k++) {
      const a = r() * TAU
      const d = Math.sqrt(r()) * (f.r - 12)
      rocks.push({
        x: f.x + Math.cos(a) * d, y: f.y + Math.sin(a) * d, size: 10 + r() ** 2 * 40, rot: r() * TAU, spin: (r() - 0.5) * 0.8, kind: r() < 0.5 ? 0 : 1,
        orbit: 6 + r() * 26, phase: r() * TAU, speed: (0.04 + r() * 0.1) * (r() < 0.5 ? -1 : 1),
      })
    }
  })
  return { map, clouds, rocks, fields: map.fields }
}

/** Nebulas and asteroid fields from above, for the minimap and the lobby's map previews: tinted
 * clouds, and dusty patches speckled with rocks. */
export function drawTerrainOverview(g: CanvasRenderingContext2D, map: MapDef, ox: number, oy: number, s: number) {
  for (const n of map.nebulas) {
    const x = ox + n.x * s
    const y = oy + n.y * s
    const r = n.r * s
    const grd = g.createRadialGradient(x, y, 0, x, y, r)
    grd.addColorStop(0, `hsla(${n.hue},70%,58%,0.34)`)
    grd.addColorStop(0.7, `hsla(${n.hue},70%,52%,0.22)`)
    grd.addColorStop(1, `hsla(${n.hue},70%,50%,0)`)
    g.fillStyle = grd
    g.beginPath()
    g.arc(x, y, r, 0, TAU)
    g.fill()
  }
  map.fields.forEach((f, i) => {
    const x = ox + f.x * s
    const y = oy + f.y * s
    const r = f.r * s
    g.fillStyle = 'rgba(175,150,115,0.2)'
    g.beginPath()
    g.arc(x, y, r, 0, TAU)
    g.fill()
    const rr = rng(i * 131 + 7)
    g.fillStyle = 'rgba(205,185,150,0.75)'
    const dots = Math.round(Math.min(26, Math.max(3, r * 0.9)))
    for (let k = 0; k < dots; k++) {
      const a = rr() * TAU
      const d = Math.sqrt(rr()) * r * 0.92
      const z = rr() < 0.25 ? 1.3 : 0.8
      g.fillRect(x + Math.cos(a) * d - z / 2, y + Math.sin(a) * d - z / 2, z, z)
    }
  })
}
type Ping = { x: number; y: number; t: number; color: string }
/** A modelled unit the renderer is following (see Renderer.trackModels). */
type Tracked = { u: Unit; m: Model; det: number; st: HullState; dead: boolean[]; vis: boolean; /** When it was first found dead with no kill known yet. */ lost?: number }
/** The battle's own fire and smoke, for a blast that is nobody's wreckage. */
const METAL = RUBBLE
/** A ship jumping in, on the renderer's clock: charging from `start`, dropping out at `at`. Its
 * side picks how it looks (WARP_STYLE, see warpfx.ts); `rift`: a Confederacy crack's shape. */
type Warp = { x: number; y: number; a: number; size: number; unit: string; faction: FactionId; glow: string; start: number; at: number; rift?: Rift }
/**
 * A Republic ship dropping out of hyperspace mirrors its jump out: it comes in from far back along
 * its heading, stretched long, and brakes into place. One curve runs through all of it (`arriveK`):
 * the first `ARRIVE` seconds are a streak of light before the battle has the ship (see drawWarps),
 * the last `SETTLE` are the ship itself, still a little stretched and short of its mark, easing
 * onto it (see drawUnit). The battle has it at its mark all along; only the drawing eases.
 */
const ARRIVE = 0.55
const SETTLE = 0.42
/** How far from rest an arriving ship is, 1 (far back, fully stretched) to 0 (in place), `t`
 * seconds after its streak began: cubic, so nearly all of the braking is at the end. */
const arriveK = (t: number) => (t >= ARRIVE + SETTLE ? 0 : (1 - Math.max(0, t) / (ARRIVE + SETTLE)) ** 3)
/** How far back along its heading an arriving ship is drawn (in its sizes) and how stretched (along
 * it, and thinned across it) at `k` from rest. */
const ARRIVE_BACK = 11
const arriveStretch = (k: number): [number, number] => [1 - 0.35 * Math.min(1, k * 4), 1 + 8 * k]
/** A ship that has jumped out, on the renderer's clock from `start`. Same shape the depart list keeps. */
type Depart = Omit<Warp, 'at'>

/**
 * A ship type drawn whole and undamaged, optionally stretched along its length: jumps into and out
 * of hyperspace, in battle and in the Codex. `model` left out: the type's own, as a battle draws it.
 */
export function drawJumpShip(ctx: CanvasRenderingContext2D, unit: string, x: number, y: number, rot: number, size: number, z: number, alpha: number, stretch?: [number, number], model?: Model | null) {
  const t = UNIT[unit]
  const m = model === undefined ? (t ? modelFor(t) : null) : model
  if (!m) return
  const zdpr = z * canvasDpr()
  if (!stretch) return drawHull(ctx, m, x, y, rot, size, zdpr, FRESH, { alpha })
  ctx.save()
  ctx.translate(x, y)
  ctx.rotate(rot)
  ctx.scale(stretch[0], stretch[1])
  drawHull(ctx, m, 0, 0, 0, size, zdpr, FRESH, { alpha, lightRot: rot })
  ctx.restore()
}

/**
 * A warship charging its drive to retreat: light gathering round it, rings tightening, and an arc
 * filling as the drive charges. A Swarm ship opens a wormhole ahead of it instead, a Confederacy
 * one tears a rift (warpFx); the arc is the same for all. Battle and the Codex both draw this.
 */
export function drawRetreatCharge(ctx: CanvasRenderingContext2D, fx: WarpFx, id: number, faction: FactionId, x: number, y: number, a: number, size: number, k: number, now: number, z: number, glow: string) {
  const own = WARP_STYLE[faction] !== 'hyperspace'
  if (own) fx.charge(ctx, id, faction, x, y, a, size, k, now, z)
  ctx.save()
  ctx.globalCompositeOperation = 'lighter'
  if (!own) hyperspaceCharge(ctx, x, y, k, glow, size, z, now)
  // How far along the charge is.
  ctx.globalAlpha = 0.9
  ctx.strokeStyle = '#ffffff'
  ctx.lineWidth = Math.max(2 / z, size * 0.012)
  ctx.beginPath()
  ctx.arc(x, y, size * 0.9, -Math.PI / 2, -Math.PI / 2 + k * TAU)
  ctx.stroke()
  ctx.restore()
}

/** The Republic's retreat charge: light gathering round the ship and two rings tightening. */
function hyperspaceCharge(ctx: CanvasRenderingContext2D, x: number, y: number, k: number, glow: string, size: number, z: number, now: number) {
  const pulse = 0.85 + 0.15 * Math.sin(now * (6 + k * 20))
  const g = ctx.createRadialGradient(x, y, size * 0.2, x, y, size * 0.75)
  g.addColorStop(0, 'rgba(0,0,0,0)')
  g.addColorStop(0.6, glow)
  g.addColorStop(1, 'rgba(0,0,0,0)')
  ctx.globalAlpha = (0.1 + k * 0.35) * pulse
  ctx.fillStyle = g
  ctx.beginPath()
  ctx.arc(x, y, size * 0.75, 0, TAU)
  ctx.fill()
  ctx.strokeStyle = glow
  ctx.lineWidth = Math.max(1.2 / z, size * 0.01)
  for (const dir of [1, -1]) {
    const rr = size * (0.8 - k * 0.2) * (dir > 0 ? 1 : 0.88)
    ctx.globalAlpha = 0.3 + k * 0.5
    ctx.setLineDash([rr * 0.45, rr * 0.3])
    ctx.lineDashOffset = now * rr * (1 + k * 2) * dir
    ctx.beginPath()
    ctx.arc(x, y, rr, 0, TAU)
    ctx.stroke()
  }
  ctx.setLineDash([])
}

/**
 * One ship jumping out. The caller has set `lighter`, as the battle's depart pass does, so a
 * Republic hull adds; a Swarm ship or a Confederacy one goes to warpFx, which sets its own drawing.
 */
export function drawRetreatDepart(ctx: CanvasRenderingContext2D, fx: WarpFx, v: Depart, now: number, z: number, ship: ShipFn) {
  if (WARP_STYLE[v.faction] !== 'hyperspace') {
    fx.depart(ctx, v, now, z)
    return
  }
  const dx = Math.cos(v.a)
  const dy = Math.sin(v.a)
  const q = (now - v.start) / AFTER
  const p = Math.min(1, (now - v.start) / STREAK)
  const cx = v.x + dx * v.size * 10 * p * p
  const cy = v.y + dy * v.size * 10 * p * p
  if (p < 1) ship(ctx, v.unit, cx, cy, v.a + Math.PI / 2, v.size, z, 1 - p * 0.6, [1 - 0.35 * p, 1 + 7 * p])
  // The wake from where it was to where it went, fading.
  const fade = (1 - q) ** 2
  const wl = ctx.createLinearGradient(v.x, v.y, cx, cy)
  wl.addColorStop(0, 'rgba(0,0,0,0)')
  wl.addColorStop(0.7, v.glow)
  wl.addColorStop(1, `rgba(255,255,255,${0.9 * fade})`)
  ctx.strokeStyle = wl
  ctx.globalAlpha = fade
  ctx.lineWidth = Math.max(1.5 / z, v.size * 0.06 * (1 - q * 0.5))
  ctx.beginPath()
  ctx.moveTo(v.x, v.y)
  ctx.lineTo(cx, cy)
  ctx.stroke()
}

/** How each kind of gun's range ring looks: its colour (as r,g,b), dash pattern in screen pixels
 * (solid for lasers), and its name on the label. */
const RANGE_STYLE: Record<WeaponKind, { rgb: string; dash: number[]; name: string }> = {
  laser: { rgb: '255,128,112', dash: [], name: 'Lasers' },
  flak: { rgb: '255,196,92', dash: [9, 6], name: 'Flak' },
  turbo: { rgb: '122,190,255', dash: [22, 9], name: 'Turbolasers' },
  missile: { rgb: '255,140,222', dash: [3, 6], name: 'Missiles' },
  ion: { rgb: '176,146,255', dash: [14, 5, 3, 5], name: 'Ion cannon' },
}
const TIER_ORDER: Record<Tier, number> = { station: 0, yard: 0.5, mine: 1, defense: 1, capital: 2, cruiser: 3, frigate: 4, gunship: 5, fighter: 6 }
/** How high a unit is drawn: structures lowest, then ships from the biggest class up to fighters, so
 * a smaller ship is always drawn over a bigger one it flies over. Equals go by id (the order they
 * came), so the stacking never flickers. Clicks pick the same way: the topmost first. */
export const drawRank = (u: Unit) => TIER_ORDER[u.t.tier]
const byDrawRank = (a: Unit, b: Unit) => TIER_ORDER[a.t.tier] - TIER_ORDER[b.t.tier] || a.id - b.id
/** Whether fighters cast shadows on the hulls they fly over too (see shadowOver). */
const FIGHTER_SHADOWS = true
const ICON_PATH = new Map<HardpointKind, Path2D>()
const iconPath = (k: HardpointKind) => {
  let p = ICON_PATH.get(k)
  if (!p) ICON_PATH.set(k, (p = new Path2D(HP_ICON[k])))
  return p
}

function load(src: string) {
  const img = new Image()
  img.decoding = 'async'
  img.src = src
  return img
}

/** A soft white disc, for punching sight holes in the fog. */
function softDisc() {
  const c = document.createElement('canvas')
  c.width = c.height = 128
  const g = c.getContext('2d')!
  const grd = g.createRadialGradient(64, 64, 0, 64, 64, 64)
  grd.addColorStop(0, 'rgba(255,255,255,1)')
  grd.addColorStop(0.7, 'rgba(255,255,255,0.95)')
  grd.addColorStop(1, 'rgba(255,255,255,0)')
  g.fillStyle = grd
  g.fillRect(0, 0, 128, 128)
  return c
}

/** A tile of stars: `n` dots, a few of them bright and tinted. */
function starTile(size: number, n: number, seed: number, bright: number) {
  const c = document.createElement('canvas')
  c.width = c.height = size
  const g = c.getContext('2d')!
  let s = seed
  const r = () => ((s = (s * 16807) % 2147483647) / 2147483647)
  for (let i = 0; i < n; i++) {
    const x = r() * size
    const y = r() * size
    const big = r() < 0.08
    const a = 0.25 + r() * bright
    const hue = r() < 0.3 ? `rgba(170,200,255,${a})` : r() < 0.15 ? `rgba(255,220,190,${a})` : `rgba(255,255,255,${a})`
    g.fillStyle = hue
    g.beginPath()
    g.arc(x, y, big ? 1.3 : 0.7, 0, Math.PI * 2)
    g.fill()
  }
  return c
}

export class Renderer {
  /** The part of the world on screen in the last draw (for labels kept on it). */
  private seen = { l: 0, t: 0, r: 0, b: 0 }
  private imgs = new Map<string, HTMLImageElement>()
  private cache = new Map<string, HTMLCanvasElement>()
  private parts: Particle[] = []
  private pending: Pending[] = []
  private pings: Ping[] = []
  private fog = document.createElement('canvas')
  private disc = softDisc()
  private stars = [starTile(512, 160, 7, 0.5), starTile(700, 90, 99, 0.75)]
  private patterns: (CanvasPattern | null)[] = []
  private clock = 0
  private smokeT = 0
  /** The battle the effects running now belong to (see reset). */
  private world: World | null = null
  /** The view in the last draw: the camera's middle and how far out the screen's corners are from it
   * (world units), for how hard an explosion knocks the screen. */
  private eye = { x: 0, y: 0, reach: 1 }
  /** The camera's zoom in the last draw, and the battle's time. */
  private zoom = 1
  private simTime = 0
  /** How shaken the screen is, 0 to 1 (see SHAKE), and the flash over it: its alpha, colour and age. */
  private trauma = 0
  private flash = { a: 0, color: '#fff2dc', t: 0 }
  /** How many puffs of smoke there are now (see TRAIL_SMOKE). */
  private smokeN = 0
  /** Puffs added since that count. */
  private smokeNew = 0
  /** The thickness a bolt's glow must have on screen to be drawn as its bitmap, and the size a
   * muzzle flash must have to be drawn at all, this frame: FIRE's, raised while a frame would draw
   * more of them than FIRE allows (see drawShots, drawMuzzles). */
  private boltPx = FIRE.spritePx
  private flashPx = FIRE.minFlash
  /** This frame's brackets, by colour and whether selected ('1') or only hovered ('0'): each a box
   * as its middle and half its width and height (reused). */
  private brackets = new Map<string, number[]>()
  /** Strike craft flying together this frame, by squadron (or by the station whose wing they are,
   * negative), and a count of frames, to tell this frame's from stale ones (reused). */
  private squads = new Map<number, Squad>()
  private frame = 0
  /** Ships that just dropped out of hyperspace and are still braking into place: when each
   * arrived, on the renderer's clock, by unit id (see SETTLE). */
  private settling = new Map<number, number>()
  /** The squadrons whose weapon ranges are ringed already this frame (reused). */
  private ringed = new Set<number>()
  /** The longer side of the view in the last draw, in pixels. */
  private viewMax = 1
  /** Hot spots on hulls that were just hit (see Hot). */
  private hots: Hot[] = []
  /** Shots fired in the last moments, by the unit that fired them, for its turrets' recoil (reused). */
  private fresh = new Map<number, Shot[]>()
  /** The recoil of the gun `aim` was last asked about (see drawMounts' `kick`). */
  private kicked = 0
  /** Shielded units hit a moment ago, this frame, for their shields' cells (reused). */
  private shielded: Unit[] = []
  /** Shield boosts showing, by unit (see BOOST). */
  private boosts = new Map<number, Boost>()
  /** This frame's small bolts, by colour: each a tapered sliver as x, y, dx, dy, length, half-width (reused). */
  private slivers = new Map<string, number[]>()
  /** Warships breaking up in view (see Dying). */
  private dying: Dying[] = []
  /** Sparks on screen this frame, by colour and brightness: each a line as x0, y0, x1, y1 (reused). */
  private sparkLines = new Map<string, number[]>()
  /** Debris on screen this frame, by colour, so each colour is one path and one fill (reused). */
  private shardGroups = new Map<string, Particle[]>()
  private terrain: TerrainArt | null = null
  /** Where each turret points, eased towards its target: by unit id * 64 + hardpoint. */
  private aims = new Map<number, number>()
  /** The hulls drawn so far this frame, for shadows (reused, see shadowOver). */
  private hulls: Unit[] = []
  /** The minimap's ship dots, by colour, as x, y, radius triples (reused each frame). */
  private dots = new Map<string, number[]>()
  /** Yards (and stations) with a new ship still sitting in them on its way out, this frame. */
  private launchingFrom = new Set<number>()
  /** Selected escorts and the ships they escort, in pairs, for their tethers (reused). */
  private tethers: Unit[] = []
  /** The shadow being drawn (reused: one at a time). */
  private shadow: Shadow = { dx: 0, dy: 0, alpha: 0 }
  private warps: Warp[] = []
  /** Seconds until the next round of heal sparks off ships a drain is mending (see drawDrains). */
  private sparkT = 0
  /** Ships jumping out, on the renderer's clock from when they went. */
  private departs: Omit<Warp, 'at'>[] = []
  /** The Swarm's wormholes and the Confederacy's rifts (warpfx.ts); the Republic's hyperspace is drawn here. */
  private warpFx = new WarpFx((ctx, unit, x, y, rot, size, z, alpha, stretch) => this.drawShip(ctx, unit, x, y, rot, size, z, alpha, stretch))
  /** Procedural models' debris and broken hulls (all on screen only, see models/fx.ts). */
  private fx = new ModelFx()
  /** Every modelled unit seen last frame, with what had come off it then, so a part that comes
   * off (or a unit that dies) shows the moment it happens. */
  private tracked = new Map<number, Tracked>()
  /** Modelled warships that just died where we could see, until their wreck shows up: what had
   * already come off them carries over to the hulk. */
  private deaths: { x: number; y: number; det: number; at: number }[] = []
  /** Where the battle's kills happened lately (its 'boom' events): a followed unit that's gone
   * breaks up only if it was killed there. One that jumped out (or a cancelled site) just goes. */
  private kills: { x: number; y: number; at: number }[] = []
  constructor() {
    for (const s of WORLD_SPRITES) this.imgs.set(s, load(`${BASE}world/${s}.webp`))
  }

  /** Resolves once the world's pictures have loaded (or failed), for a loading screen. */
  ready() {
    return Promise.all([...this.imgs.values()].map((i) => (i.complete ? Promise.resolve() : new Promise<void>((r) => ((i.onload = () => r()), (i.onerror = () => r()))))))
  }

  /** A sprite pre-shrunk to roughly the size it's drawn at: big downscales each frame alias and cost. */
  private sprite(name: string, px: number) {
    const img = this.imgs.get(name)
    if (!img || !img.complete || !img.naturalWidth) return null
    const nat = Math.max(img.naturalWidth, img.naturalHeight)
    let bucket = 32
    while (bucket < px * 1.5 && bucket < nat) bucket *= 2
    if (bucket >= nat) return img
    const k = `${name}@${bucket}`
    let c = this.cache.get(k)
    if (!c) {
      // Halve in steps for a clean result.
      let src: HTMLImageElement | HTMLCanvasElement = img
      let w = img.naturalWidth
      let h = img.naturalHeight
      const scale = bucket / nat
      while (w * 0.5 > img.naturalWidth * scale) {
        const t = document.createElement('canvas')
        t.width = Math.max(1, Math.round(w * 0.5))
        t.height = Math.max(1, Math.round(h * 0.5))
        t.getContext('2d')!.drawImage(src, 0, 0, t.width, t.height)
        src = t
        w = t.width
        h = t.height
      }
      c = document.createElement('canvas')
      c.width = Math.max(1, Math.round(img.naturalWidth * scale))
      c.height = Math.max(1, Math.round(img.naturalHeight * scale))
      const g = c.getContext('2d')!
      g.imageSmoothingQuality = 'high'
      g.drawImage(src, 0, 0, c.width, c.height)
      this.cache.set(k, c)
    }
    return c
  }

  ping(x: number, y: number, color: string) {
    this.pings.push({ x, y, t: this.clock, color })
  }

  private add(p: ParticleSpec) {
    if (this.parts.length > 2500) return
    const life = p.life ?? 0.5
    // Every field set here, in one order, so every particle has the same shape.
    if (p.kind === 'smoke') this.smokeNew++
    this.parts.push({ kind: p.kind ?? 'spark', x: p.x, y: p.y, vx: p.vx ?? 0, vy: p.vy ?? 0, life, max: life, size: p.size ?? 3, grow: p.grow ?? 0, color: p.color ?? '#fff', rot: p.rot ?? Math.random() * 6.28, vr: p.vr ?? 0, var: p.var ?? 0, glow: undefined })
  }

  /**
   * One blast, `size` across, in a side's colours (`wk`; the battle's own fire when left out): a
   * flash, a burst of fire and sparks, and a few big soft puffs of smoke that bloom as the fire dies
   * and drift off. No shock wave: a ship's last blast throws that (see finale). A living ship's
   * bursts in its own ichor, with mist for smoke.
   */
  private blast(x: number, y: number, size: number, wk: Wreckage = METAL) {
    const n = Math.min(22, 5 + size / 8)
    const own = wk.organic ? 1 : 0
    this.add({ kind: 'flash', x, y, life: 0.25, size: size * (own ? 1 : 1.4), color: wk.flash, var: own })
    for (let i = 0; i < n; i++) {
      const a = Math.random() * 6.28
      const v = (0.4 + Math.random()) * (60 + size * 1.6)
      this.add({ kind: 'fire', x: x + Math.cos(a) * size * 0.1, y: y + Math.sin(a) * size * 0.1, vx: Math.cos(a) * v * 0.35, vy: Math.sin(a) * v * 0.35, life: 0.5 + Math.random() * 0.6, size: size * (0.18 + Math.random() * 0.22), grow: size * 0.5, color: wk.fire[i & 1], var: own })
      this.add({ kind: 'spark', x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 0.4 + Math.random() * 0.5, size: 1.5 + Math.random() * 1.5, color: wk.spark })
    }
    const puffs = Math.ceil(Math.min(5, 2 + Math.round(size / 50)) * this.smokeRoom())
    for (let i = 0; i < puffs; i++) {
      const a = Math.random() * 6.28
      const d = Math.random() * size * 0.3
      const v = (0.3 + Math.random()) * (8 + size * 0.22)
      this.add({ kind: 'smoke', x: x + Math.cos(a) * d, y: y + Math.sin(a) * d, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 1.5 + Math.random() * 1.5 + size * 0.004, size: size * (0.24 + Math.random() * 0.14), grow: size * (0.45 + Math.random() * 0.4), color: wk.smoke, var: i, vr: (Math.random() - 0.5) * 0.7 })
    }
  }

  /** How much of its smoke an explosion throws just now: all of it, less as SMOKE_MAX nears, never
   * under a quarter. (`smokeN` is a frame old, so what was added since is counted too.) */
  private smokeRoom() {
    return Math.max(0.25, 1 - (this.smokeN + this.smokeNew) / SMOKE_MAX)
  }

  /**
   * Wreckage thrown out from a blast: `n` shards of plating in the hull's own colours, tumbling off
   * and shrinking away (a living ship's: wet drops of it instead, flung further and soon gone).
   */
  private shards(x: number, y: number, size: number, n: number, wk: Wreckage, speed = 1) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * 6.28
      const v = (25 + Math.random() * (70 + size * 0.5)) * speed
      const d = Math.random() * size * 0.15
      const color = wk.fills[(Math.random() * wk.fills.length) | 0]
      if (wk.organic) this.add({ kind: 'glob', x: x + Math.cos(a) * d, y: y + Math.sin(a) * d, vx: Math.cos(a) * v * 1.4, vy: Math.sin(a) * v * 1.4, life: 0.7 + Math.random() * 0.9, size: 1.4 + Math.random() * (1.5 + size * 0.022), color })
      else this.add({ kind: 'debris', x: x + Math.cos(a) * d, y: y + Math.sin(a) * d, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 1.8 + Math.random() * 2.2, size: 1.6 + Math.random() * (1.5 + size * 0.03), color, vr: (Math.random() - 0.5) * 7, var: (Math.random() * SHARDS.length) | 0 })
    }
  }

  /**
   * A ship's last blast, on top of the blast itself: a wide flash, a shock wave (a ring thinning out and fading
   * as it spreads; a living ship's: a soft warbling one), its
   * wreckage, embers drifting off, and smoke that hangs over the spot for a few seconds. All of it
   * grows with the ship.
   */
  private finale(p: Pending) {
    const { x, y, size, wk } = p
    this.knock(x, y, Math.min(1, (size / 900) ** 1.3), size >= 600 ? wk.flash : null)
    this.add({ kind: 'flash', x, y, life: 0.4, size: size * 0.95, grow: size * 0.35, color: wk.flash, var: wk.organic ? 1 : 0 })
    this.add({ kind: 'ring', x, y, life: 0.85, size: size * 0.3, grow: size * 3.2, color: wk.ring, var: wk.organic ? 1 : 0 })
    this.shards(x, y, size, Math.min(46, 8 + size / 9), wk, 1.5)
    const embers = Math.min(40, 8 + size / 10)
    for (let i = 0; i < embers; i++) {
      const a = Math.random() * 6.28
      const v = 20 + Math.random() * (60 + size * 0.5)
      this.add({ kind: 'spark', x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 0.9 + Math.random() * 1.5, size: 1.2 + Math.random() * 1.2, color: wk.fire[i & 1] })
    }
    const puffs = Math.ceil(Math.min(7, 3 + Math.round(size / 90)) * this.smokeRoom())
    for (let i = 0; i < puffs; i++) {
      const a = Math.random() * 6.28
      const d = (0.15 + Math.random() * 0.3) * size
      const v = (0.4 + Math.random()) * (8 + size * 0.12)
      this.add({ kind: 'smoke', x: x + Math.cos(a) * d, y: y + Math.sin(a) * d, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 2.6 + Math.random() * 2.2, size: size * (0.16 + Math.random() * 0.1), grow: size * (0.22 + Math.random() * 0.2), color: wk.smoke, var: i, vr: (Math.random() - 0.5) * 0.4 })
    }
  }

  /**
   * A shot struck a hull at (x, y): the plating there glows hot for a moment and cools, stuck to the
   * hull as it flies on. The battle's event names the side that was hit, not the ship: it is that
   * side's unit whose hull the spot is in, or nearest to. Left out when it would be a speck.
   */
  private scorch(w: World, x: number, y: number, owner: Owner, heavy: boolean) {
    const size = FIRE.spot[heavy ? 0 : 1]
    if (size * this.zoom < FIRE.minSpot || this.hots.length >= FIRE.maxHot) return
    let hit: Unit | undefined
    let best = 60
    near(w, x, y, 420, (u) => {
      if (u.owner !== owner || u.dead) return
      const d = Math.hypot(u.x - x, u.y - y) - radius(u.t)
      if (d < best) {
        best = d
        hit = u
      }
    })
    if (!hit) return
    const life = FIRE.hot * (heavy ? 1 : 0.7)
    // (Kept in the hull's own frame, so it turns with the hull.)
    const c = Math.cos(hit.a)
    const s = Math.sin(hit.a)
    const ox = x - hit.x
    const oy = y - hit.y
    this.hots.push({ u: hit, dx: ox * c + oy * s, dy: oy * c - ox * s, life, max: life, size, glow: hotGlow('#ffffff', 0.25, ORGANIC[hit.t.faction] ? wreckageOf(hit.t.faction).fire[0] : '#ff8a3a') })
  }

  /**
   * An explosion knocks the screen: trauma (see SHAKE) by how big it was (`power`, 0 to 1: a frigate
   * a nudge, a flagship or a station the full jolt) and how near the middle of the view, nothing
   * from one well off screen; and for the biggest (`flash`, its colour) a brief flash of light over
   * the whole picture. Only ever a nudge to where the picture is drawn: the camera the game reads
   * and the battle itself are not touched. Nothing when the setting is off or the system asks for
   * less motion.
   */
  private knock(x: number, y: number, power: number, flash: string | null = null) {
    if (!getSettings().shake || reducedMotion()) return
    const e = this.eye
    const near = Math.max(0, 1 - Math.hypot(x - e.x, y - e.y) / (e.reach * 1.5))
    if (near <= 0) return
    this.trauma = Math.min(1, this.trauma + power * near)
    const a = SHAKE.flash * Math.min(1, power * 1.2) * near
    if (flash && a > this.flash.a * (1 - this.flash.t / SHAKE.flashTime)) this.flash = { a, color: flash, t: 0 }
  }

  /**
   * A ship bigger than a gunship (or a structure) coming apart: a chain of blasts walking along its
   * hull from one end, then the last and biggest in its middle. A warship we were following keeps
   * its hull in view while they go (see Dying). Where they fall and when comes from the spot it
   * died on, so every player sees the same break-up.
   */
  private breakUp(e: Extract<SimEvent, { k: 'boom' }>, tr: Tracked | undefined, wk: Wreckage, w: World) {
    const r = seeded(hash(Math.round(e.x), Math.round(e.y), 0xb007))
    // More blasts, bigger and further apart in time, the bigger the ship: a frigate is gone in a
    // second, a flagship takes three.
    const n = Math.min(12, Math.round(3 + e.size / 45))
    const each = Math.min(e.size * 0.32, 50 + e.size * 0.11)
    const slow = 1 + e.size / 1200
    const rot = tr ? tr.u.a + Math.PI / 2 : 0
    const [sw, sh] = tr ? dims(tr.u.t) : [e.size * 0.6, e.size * 0.6]
    const c = Math.cos(rot)
    const s = Math.sin(rot)
    const dir = r() < 0.5 ? 1 : -1
    const dy: Dying | undefined = tr && tr.vis && BREAK_WEIGHTS[e.tier] ? { u: tr.u, m: tr.m, st: tr.st, x: e.x, y: e.y, rot, size: e.size, born: this.clock, end: 0, wreck: -1, shed: [], jolt: 0, fireT: 0 } : undefined
    let at = this.clock
    for (let i = 0; i < n; i++) {
      const lx = (r() - 0.5) * 0.5 * sw
      const ly = ((i + r()) / n - 0.5) * 0.8 * sh * dir
      this.pending.push({ at, x: e.x + lx * c - ly * s, y: e.y + lx * s + ly * c, size: each * (0.6 + r() * 0.6), final: false, wk, dy })
      at += (0.09 + r() * 0.1) * slow
    }
    at += 0.1 * slow
    this.pending.push({ at, x: e.x, y: e.y, size: e.size, final: true, wk, dy })
    if (dy) {
      dy.end = at
      this.dying.push(dy)
      // (Its wreck is usually anchored on the next draw, see trackModels; one already there waits.)
      const h = w.wrecks.find((q) => Math.abs(q.x - e.x) < 1 && Math.abs(q.y - e.y) < 1)
      if (h && this.fx.has(h.id)) this.wreckOf(dy, h.id)
    }
  }

  /** Ties a hull breaking up to the wreck the battle left for it: the wreck holds together until the
   * last blast, and what it is missing comes off the hull on the way there. */
  private wreckOf(dy: Dying, id: number) {
    dy.wreck = id
    this.fx.hold(id, Math.max(0, dy.end - this.clock))
    const gone = this.fx.hulkState(id)?.detached ?? 0
    for (let i = 0; i < dy.m.detachable.length; i++) if (gone & (1 << i) && !(dy.st.detached & (1 << i))) dy.shed.push(i)
  }

  /** Turns the sim's events into effects. Only what the viewer can see makes sparks. */
  /**
   * Starts afresh for another battle: every effect running, and everything remembered about the
   * old battle's units and wrecks, is dropped. Called when the world handed in is not the one before
   * (a new battle on the same screen, or an online battle put right from the server's copy, whose
   * units are new objects that may reuse ids): nothing of the old one may go on playing over it.
   * Wrecks lying in the new battle are laid out again on the next draw, as when a battle is loaded.
   */
  private reset(w: World) {
    this.world = w
    this.parts.length = this.pending.length = this.dying.length = this.hots.length = this.shielded.length = 0
    this.warps = []
    this.departs = []
    this.deaths = []
    this.kills = []
    this.tracked.clear()
    this.settling.clear()
    this.boosts.clear()
    this.fresh.clear()
    this.squads.clear()
    this.aims.clear()
    this.launchingFrom.clear()
    this.fx.clear()
    this.trauma = 0
    this.flash.a = 0
    this.smokeN = 0
  }

  consume(events: SimEvent[], w: World, me: Owner) {
    if (w !== this.world) this.reset(w)
    const seen = (x: number, y: number) => canSee(w, w.players[me].team, x, y)
    for (const e of events) {
      // (Nothing for 'fire': a gun's muzzle flash is drawn off its shot while that is young, see
      // drawMuzzles.)
      if (e.k === 'hit') {
        if (e.x < this.seen.l - 200 || e.x > this.seen.r + 200 || e.y < this.seen.t - 200 || e.y > this.seen.b + 200) continue
        if (e.shield) {
          // A ripple out from where it struck (the shield's own cells: see drawShields).
          this.add({ kind: 'ring', x: e.x, y: e.y, life: 0.3, size: 3, grow: e.kind === 'turbo' || e.kind === 'ion' ? 46 : 26, color: FACTIONS[w.players[e.owner].faction].glow })
        } else {
          const heavy = e.kind === 'turbo' || e.kind === 'missile'
          for (let i = 0; i < (heavy ? 7 : 3); i++) {
            const a = Math.random() * 6.28
            const v = 40 + Math.random() * 140
            this.add({ kind: 'spark', x: e.x, y: e.y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 0.25 + Math.random() * 0.3, size: 1.2 + Math.random(), color: '#ffcf80' })
          }
          this.scorch(w, e.x, e.y, e.owner, heavy)
        }
      } else if (e.k === 'boom') {
        // (Never more than a battle can lose in a second: a tab that was hidden plays hundreds of
        // ticks into one frame when it comes back.)
        if (this.kills.length < QUEUE.kills) this.kills.push({ x: e.x, y: e.y, at: this.clock })
        if (!seen(e.x, e.y)) continue
        const wk = e.owner === undefined ? RUBBLE : wreckageOf(w.players[e.owner].faction)
        // The battle's event doesn't say which unit it was: it is the one we were following that
        // died on that spot (it breaks into its own fragments too, see trackModels).
        let tr: Tracked | undefined
        for (const q of this.tracked.values())
          if (q.u.dead && Math.abs(q.u.x - e.x) < 1 && Math.abs(q.u.y - e.y) < 1) {
            tr = q
            break
          }
        if (e.tier === 'fighter' || e.tier === 'gunship') {
          // Small craft go in one blast, a puff and a few shards.
          this.blast(e.x, e.y, e.size * 1.2, wk)
          this.shards(e.x, e.y, e.size, tr ? 3 : 6, wk)
        } else if (this.pending.length < QUEUE.blasts && this.dying.length < QUEUE.dying) this.breakUp(e, tr, wk, w)
        else {
          // Too many break-ups queued at once (a frame that caught up on a long stretch of battle):
          // this one goes in a single blast.
          this.blast(e.x, e.y, Math.min(e.size, 220), wk)
          this.shards(e.x, e.y, e.size, 8, wk)
        }
      } else if (e.k === 'warp') {
        if (e.owner !== me && !seen(e.x, e.y)) continue
        const t = UNIT[e.unit]
        this.warps.push({ x: e.x, y: e.y, a: e.a, size: t.size, unit: t.id, faction: t.faction, glow: FACTIONS[t.faction].glow, start: this.clock, at: this.clock + e.delay })
      } else if (e.k === 'retreated') {
        if (e.owner !== me && !seen(e.x, e.y)) continue
        const t = UNIT[e.unit]
        const glow = FACTIONS[t.faction].glow
        const style = WARP_STYLE[t.faction]
        // A rift goes on with the crack the ship was tearing open while it charged.
        const rift = style === 'rift' ? this.warpFx.takeRift(e.x, e.y, t.size) : undefined
        this.departs.push({ x: e.x, y: e.y, a: e.a, size: t.size, unit: t.id, faction: t.faction, glow, start: this.clock, rift })
        if (style === 'hyperspace') {
          this.add({ kind: 'flash', x: e.x, y: e.y, life: 0.3, size: t.size * 0.7, grow: t.size * 0.4, color: glow })
          this.add({ kind: 'ring', x: e.x, y: e.y, life: 0.6, size: t.size * 0.3, grow: t.size * 1.8, color: '#e8f6ff' })
        }
      } else if (e.k === 'arrived') {
        if (e.owner !== me && !seen(e.x, e.y)) continue
        this.arrival(e.x, e.y, e.a, UNIT[e.unit].size, UNIT[e.unit].faction, e.field)
        // The ship itself, to brake into place (the Republic's way in; the others have their own).
        // The battle's event names the type, not the units, and its grid doesn't hold them until
        // its next tick: they are the newest of that type and side round the spot, a squadron's
        // worth of them.
        const at = UNIT[e.unit]
        if (WARP_STYLE[at.faction] === 'hyperspace') {
          let left = Math.max(1, at.squad)
          const reach = (120 + 60 * left) ** 2
          for (let i = w.units.length - 1; i >= 0 && left > 0; i--) {
            const u = w.units[i]
            if (u.t.id !== e.unit || u.owner !== e.owner || u.dead || this.settling.has(u.id) || (u.x - e.x) ** 2 + (u.y - e.y) ** 2 > reach) continue
            this.settling.set(u.id, this.clock)
            left--
          }
        }
      } else if (e.k === 'rankUp') {
        this.add({ kind: 'ring', x: e.x, y: e.y, life: 0.8, size: 20, grow: 90, color: '#f2c14a' })
      } else if (e.k === 'hpdown') {
        this.blast(e.x, e.y, 34)
      } else if (e.k === 'launch' && ORGANIC[w.players[e.owner]?.faction]) {
        // A brood hatching from its sac: a wet burst in the side's engine colour, a ring in its bolts'.
        if (!seen(e.x, e.y)) continue
        const f = w.players[e.owner].faction
        this.add({ kind: 'flash', x: e.x, y: e.y, life: 0.3, size: 26, color: PALETTES[f].engine })
        this.add({ kind: 'ring', x: e.x, y: e.y, life: 0.55, size: 8, grow: 70, color: FACTIONS[f].bolt })
        for (let i = 0; i < 8; i++) {
          const a = Math.random() * TAU
          const v = 40 + Math.random() * 110
          this.add({ kind: 'fire', x: e.x, y: e.y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 0.35 + Math.random() * 0.3, size: 3 + Math.random() * 3, grow: 6, color: i % 2 ? PALETTES[f].engine : FACTIONS[f].bolt })
        }
      } else if (e.k === 'built' || e.k === 'launch') {
        this.add({ kind: 'ring', x: e.x, y: e.y, life: 0.5, size: 10, grow: 60, color: '#9fe8ff' })
      } else if (e.k === 'ability' && e.id === 'shieldBoost') {
        const u = w.byId.get(e.unit)
        const gain = e.shield ?? 0
        if (u) this.boosts.set(u.id, { u, at: w.time, gain, left: gain, last: u.shield, end: 0, burst: false })
      } else if (e.k === 'ability') {
        this.add({ kind: 'ring', x: e.x, y: e.y, life: 0.9, size: 40, grow: e.id === 'tractor' ? 1300 : 300, color: e.id === 'tractor' ? '#7ff0ff' : '#fff0a0' })
      }
    }
  }

  private step(dt: number, w: World) {
    this.clock += dt
    if (this.hots.length) {
      let n = 0
      for (const h of this.hots) if ((h.life -= dt) > 0 && !h.u.dead) this.hots[n++] = h
      this.hots.length = n
    }
    // (One that arrived off screen was never drawn braking: forgotten once it would be done.)
    if (this.settling.size) for (const [id, at] of this.settling) if (this.clock - at > SETTLE) this.settling.delete(id)
    for (const [id, b] of this.boosts) {
      // Whatever the shield loses comes off the boost first; what it recharges is its own.
      b.left -= Math.max(0, b.last - b.u.shield)
      b.last = b.u.shield
      const age = w.time - b.at
      if (!b.end && age >= BOOST.rise && (b.left <= 0 || b.u.shield <= 0 || age >= BOOST.hold)) {
        b.end = w.time
        b.burst = b.gain > 0 && age < BOOST.hold
      }
      if (b.u.dead || (b.end && w.time - b.end >= BOOST.fall)) this.boosts.delete(id)
    }
    if (this.trauma > 0) this.trauma = Math.max(0, this.trauma - SHAKE.decay * dt)
    if (this.flash.a > 0 && (this.flash.t += dt) >= SHAKE.flashTime) this.flash.a = 0
    this.fx.step(dt)
    let fired = false
    for (const p of this.pending) {
      if (p.at > this.clock) continue
      fired = true
      // (The last one's fire is spread by its wreckage and shock wave rather than one great ball.)
      this.blast(p.x, p.y, p.final ? p.size * 0.6 : p.size, p.wk)
      const dy = p.dy
      if (p.final) this.finale(p)
      else {
        this.shards(p.x, p.y, p.size, 2 + p.size / 26, p.wk)
        // (A big ship's lesser blasts rattle the screen a little on the way.)
        if (p.size > 90) this.knock(p.x, p.y, 0.1)
      }
      if (!dy) continue
      // The hull jolts, and sheds a part its wreck won't have (the last blast: all that are left).
      dy.jolt = this.clock
      while (dy.shed.length) {
        const i = dy.shed.pop()!
        this.fx.flyPart(dy.m, dy.m.detachable[i], dy.x, dy.y, dy.rot, dy.size, 0, 0, dy.u.id * 977 + i)
        dy.st = { ...dy.st, detached: dy.st.detached | (1 << i) }
        if (!p.final) break
      }
    }
    if (fired) this.pending = this.pending.filter((p) => p.at > this.clock)
    // A hull breaking up burns between its blasts: small fires breaking out along it.
    for (const dy of this.dying) {
      dy.fireT -= dt
      if (dy.fireT > 0 || this.clock >= dy.end) continue
      dy.fireT = 0.07
      const [sw, sh] = dims(dy.u.t)
      const lx = (Math.random() - 0.5) * 0.5 * sw
      const ly = (Math.random() - 0.5) * 0.8 * sh
      const c = Math.cos(dy.rot)
      const s = Math.sin(dy.rot)
      const wk = wreckageOf(dy.m.faction)
      this.add({ kind: 'fire', x: dy.x + lx * c - ly * s, y: dy.y + lx * s + ly * c, life: 0.3 + Math.random() * 0.3, size: dy.size * 0.03, grow: dy.size * 0.07, color: wk.fire[Math.random() < 0.5 ? 0 : 1], var: wk.organic ? 1 : 0 })
    }
    if (this.dying.length && this.dying.some((dy) => this.clock >= dy.end + XFADE)) this.dying = this.dying.filter((dy) => this.clock < dy.end + XFADE)
    // Burning ships and wrecked hardpoints trail smoke.
    this.smokeT -= dt
    if (this.smokeT <= 0) {
      this.smokeT = 0.12
      // Crews cutting into a hulk throw sparks.
      for (const h of w.wrecks) {
        if (h.team === -1 || Math.random() > 0.55) continue
        const a = Math.random() * Math.PI * 2
        const d = Math.random() * h.size * 0.3
        const x = h.x + Math.cos(a) * d
        const y = h.y + Math.sin(a) * d
        for (let i = 0; i < 3; i++) {
          const b = Math.random() * Math.PI * 2
          const v = 30 + Math.random() * 90
          this.add({ kind: 'spark', x, y, vx: Math.cos(b) * v, vy: Math.sin(b) * v, life: 0.3 + Math.random() * 0.3, size: 1.2, color: '#ffd27a' })
        }
      }
      // (Only on and near the screen: a trail is gone in a couple of seconds, so one that starts as
      // the camera gets there is soon whole. Fewer, softer, longer puffs than discs would need.)
      // And thinner the more smoke there already is: a puff is a bitmap drawn, and a fleet battle has
      // a hundred ships burning at once (see TRAIL_SMOKE).
      const v = this.seen
      const thin = Math.max(0, 1 - this.smokeN / TRAIL_SMOKE)
      for (const u of w.units) {
        if (u.x < v.l - 400 || u.x > v.r + 400 || u.y < v.t - 400 || u.y > v.b + 400) continue
        const smoke = wreckageOf(u.t.faction).smoke
        for (let i = 0; i < u.hps.length; i++) {
          // A rush-launched ship's parts not yet installed are scaffolding, not wreckage.
          if (u.hps[i].hp > 0 || Math.random() > 0.4 || u.rush?.parts.includes(i)) continue
          const p = hpPos(u, i)
          if (Math.random() < 0.45 * thin) this.add({ kind: 'smoke', x: p.x, y: p.y, vx: (Math.random() - 0.5) * 16, vy: (Math.random() - 0.5) * 16, life: 1.8 + Math.random() * 0.8, size: 5, grow: 30, color: smoke, var: i, vr: (Math.random() - 0.5) * 0.8 })
          if (Math.random() < 0.5) this.add({ kind: 'fire', x: p.x, y: p.y, life: 0.3, size: 4, grow: 6, color: '#ff8a3a' })
        }
        if (u.hull < hullCap(u) * 0.4 && u.t.tier !== 'fighter' && Math.random() < 0.22 * thin) {
          const p = shipPoint(u, 2 + Math.random() * 6, 2 + Math.random() * 6)
          this.add({ kind: 'smoke', x: p.x, y: p.y, vx: (Math.random() - 0.5) * 8, vy: (Math.random() - 0.5) * 8, life: 1.8 + Math.random() * 0.8, size: 4, grow: radius(u.t) * 0.34, color: smoke, var: u.id, vr: (Math.random() - 0.5) * 0.6 })
        }
      }
    }
    // Moved on, and the spent ones dropped in place (no new array every frame).
    // (Their drag is per sixtieth of a second, whatever the frame rate.)
    const f60 = dt * 60
    const dragSmoke = 0.97 ** f60
    const dragDebris = 0.995 ** f60
    const dragRest = 0.94 ** f60
    const ps = this.parts
    let n = 0
    let smoke = 0
    for (let i = 0; i < ps.length; i++) {
      const p = ps[i]
      p.life -= dt
      if (p.life <= 0) continue
      p.x += p.vx * dt
      p.y += p.vy * dt
      const drag = p.kind === 'smoke' || p.kind === 'glob' ? dragSmoke : p.kind === 'debris' ? dragDebris : dragRest
      p.vx *= drag
      p.vy *= drag
      p.rot += p.vr * dt
      if (p.kind === 'smoke') smoke++
      ps[n++] = p
    }
    ps.length = n
    this.smokeN = smoke
    this.smokeNew = 0
  }

  draw(ctx: CanvasRenderingContext2D, w: World, cam: Camera, vw: number, vh: number, view: View, dt: number) {
    if (w !== this.world) this.reset(w)
    this.seen = { l: cam.x - vw / 2 / cam.zoom, t: cam.y - vh / 2 / cam.zoom, r: cam.x + vw / 2 / cam.zoom, b: cam.y + vh / 2 / cam.zoom }
    this.eye.x = cam.x
    this.eye.y = cam.y
    this.eye.reach = Math.hypot(vw, vh) / 2 / cam.zoom
    this.zoom = cam.zoom
    this.viewMax = Math.max(vw, vh)
    this.simTime = w.time
    this.step(dt, w)
    const z = cam.zoom
    // Models are followed (see trackModels) on the screen and a margin round it.
    const nx = vw / 2 / z + 600
    const ny = vh / 2 / z + 600
    this.trackModels(w, view, (x, y, r) => Math.abs(x - cam.x) < nx + r && Math.abs(y - cam.y) < ny + r)
    const zdpr = z * canvasDpr()
    ctx.save()
    ctx.fillStyle = '#04060d'
    ctx.fillRect(0, 0, vw, vh)
    // Shaken by a big explosion (see knock): the whole picture drawn a few pixels off, two sines
    // per axis so it rattles rather than swings. The camera itself stays where it is.
    // (Switched off, in the game's settings or by the system asking for less motion, it stops at
    // once, the flash too: Settings pauses the battle, and a paused battle would otherwise hold them.)
    if ((this.trauma > 0 || this.flash.a > 0) && (!getSettings().shake || reducedMotion())) {
      this.trauma = 0
      this.flash.a = 0
    }
    const shake = this.trauma * this.trauma * SHAKE.px
    const shx = shake ? shake * (Math.sin(this.clock * 83) * 0.6 + Math.sin(this.clock * 47 + 1.3) * 0.4) : 0
    const shy = shake ? shake * (Math.sin(this.clock * 71 + 2.1) * 0.6 + Math.sin(this.clock * 53 + 0.4) * 0.4) : 0
    if (shake) ctx.translate(shx, shy)

    // Backdrop and stars, sliding slower than the battle for depth.
    const bg = this.imgs.get('backdrop')
    if (bg?.complete && bg.naturalWidth) {
      const s = Math.max(vw / bg.naturalWidth, vh / bg.naturalHeight) * 1.25
      const bw = bg.naturalWidth * s
      const bh = bg.naturalHeight * s
      const fx = (cam.x / w.w - 0.5) * (bw - vw)
      const fy = (cam.y / w.h - 0.5) * (bh - vh)
      ctx.globalAlpha = 0.9
      ctx.drawImage(bg, (vw - bw) / 2 - fx, (vh - bh) / 2 - fy, bw, bh)
      ctx.globalAlpha = 1
    }
    this.stars.forEach((tile, i) => {
      this.patterns[i] ??= ctx.createPattern(tile, 'repeat')
      const pat = this.patterns[i]
      if (!pat) return
      const par = i === 0 ? 0.12 : 0.3
      const sc = 0.6 + z * (i === 0 ? 0.25 : 0.5)
      ctx.save()
      ctx.translate(vw / 2, vh / 2)
      ctx.scale(sc, sc)
      ctx.translate(-cam.x * par, -cam.y * par)
      ctx.fillStyle = pat
      const ext = Math.max(vw, vh) / sc
      ctx.fillRect(cam.x * par - ext, cam.y * par - ext, ext * 2, ext * 2)
      ctx.restore()
    })

    // A fleet battle's planet: huge and far off, sliding slower than the battle.
    const pl = w.map.planet
    if (pl) {
      const key = `planet-${pl.kind}`
      if (!this.imgs.has(key)) this.imgs.set(key, load(`${BASE}planets/${pl.kind}.webp`))
      const img = this.imgs.get(key)!
      if (img.complete && img.naturalWidth) {
        const par = 0.3
        const sc = 0.5 + z * 0.3
        const x = vw / 2 + (pl.x - cam.x) * par * sc
        const y = vh / 2 + (pl.y - cam.y) * par * sc
        const rad = pl.r * sc
        // Dimmed, so the ships in front of it stay easy to read.
        ctx.globalAlpha = 0.62
        ctx.drawImage(img, x - rad, y - rad, rad * 2, rad * 2)
        // Its night side fades into space.
        const shade = ctx.createRadialGradient(x - rad * 0.35, y - rad * 0.35, rad * 0.2, x, y, rad * 1.05)
        shade.addColorStop(0, 'rgba(4,6,13,0.2)')
        shade.addColorStop(0.75, 'rgba(4,6,13,0.4)')
        shade.addColorStop(1, 'rgba(4,6,13,0.75)')
        ctx.fillStyle = shade
        ctx.beginPath()
        ctx.arc(x, y, rad, 0, Math.PI * 2)
        ctx.fill()
        ctx.globalAlpha = 1
      }
    }

    // The world.
    ctx.translate(vw / 2, vh / 2)
    ctx.scale(z, z)
    ctx.translate(-cam.x, -cam.y)
    const left = cam.x - vw / 2 / z - 300
    const right = cam.x + vw / 2 / z + 300
    const top = cam.y - vh / 2 / z - 300
    const bottom = cam.y + vh / 2 / z + 300
    const onScreen = (x: number, y: number, r = 0) => x + r > left && x - r < right && y + r > top && y - r < bottom

    // Past the map's edge (the camera may run out there): dim, so the edge reads at a glance.
    if (left < 0 || top < 0 || right > w.w || bottom > w.h) {
      ctx.fillStyle = 'rgba(2,4,10,0.5)'
      ctx.beginPath()
      ctx.rect(left, top, right - left, bottom - top)
      ctx.rect(0, 0, w.w, w.h)
      ctx.fill('evenodd')
    }
    ctx.strokeStyle = 'rgba(140,170,220,0.3)'
    ctx.lineWidth = 2 / z
    ctx.setLineDash([24 / z, 18 / z])
    ctx.strokeRect(0, 0, w.w, w.h)
    ctx.setLineDash([])

    this.drawTerrain(ctx, w, z, onScreen)

    // Picking start positions: each player's area, ours brighter, and the station's footprint
    // under the pointer (red where it can't go).
    if (view.areas) {
      for (const a of view.areas) {
        ctx.fillStyle = a.color
        ctx.globalAlpha = a.mine ? 0.1 : 0.05
        ctx.fillRect(a.r.x, a.r.y, a.r.w, a.r.h)
        ctx.globalAlpha = a.mine ? 0.9 : 0.5
        ctx.strokeStyle = a.color
        ctx.lineWidth = (a.mine ? 3 : 2) / z
        ctx.setLineDash(a.mine ? [] : [16 / z, 12 / z])
        ctx.strokeRect(a.r.x, a.r.y, a.r.w, a.r.h)
        ctx.setLineDash([])
        ctx.fillStyle = a.color
        ctx.font = `700 ${13 / z}px system-ui, sans-serif`
        ctx.textBaseline = 'top'
        ctx.fillText(a.label, a.r.x + 10 / z, a.r.y + 8 / z)
        ctx.textBaseline = 'alphabetic'
      }
      ctx.globalAlpha = 1
      const g = view.ghost
      if (g) {
        ctx.strokeStyle = g.ok ? '#7dffa0' : '#ff5a50'
        ctx.fillStyle = g.ok ? 'rgba(125,255,160,0.12)' : 'rgba(255,90,80,0.12)'
        ctx.lineWidth = 2 / z
        ctx.beginPath()
        ctx.arc(g.x, g.y, 260, 0, TAU)
        ctx.fill()
        ctx.stroke()
        ctx.beginPath()
        ctx.moveTo(g.x - 60, g.y)
        ctx.lineTo(g.x + 60, g.y)
        ctx.moveTo(g.x, g.y - 60)
        ctx.lineTo(g.x, g.y + 60)
        ctx.stroke()
      }
    }

    // Beacons, with their capture ring.
    for (const b of w.beacons) {
      if (!onScreen(b.x, b.y, 400)) continue
      const col = b.owner === -1 ? 'rgba(200,210,230,0.5)' : teamColor(w, view.me, b.owner)
      ctx.strokeStyle = col
      ctx.globalAlpha = 0.35
      ctx.lineWidth = 2 / z
      ctx.setLineDash([10 / z, 10 / z])
      ctx.beginPath()
      ctx.arc(b.x, b.y, 320, 0, Math.PI * 2)
      ctx.stroke()
      ctx.setLineDash([])
      ctx.globalAlpha = 1
      // A pulsing glow in the holder's colour, so beacons stand out when zoomed out.
      const heart = b.owner === -1 ? '#c8d4ee' : col
      ctx.globalCompositeOperation = 'lighter'
      ctx.globalAlpha = 0.28 + Math.sin(this.clock * 2 + b.id) * 0.08
      ctx.drawImage(glowSprite(`beacon|${heart}`, [[0, heart], [1, 'rgba(0,0,0,0)']]), b.x - 150, b.y - 150, 300, 300)
      ctx.globalAlpha = 1
      ctx.globalCompositeOperation = 'source-over'
      this.drawSprite(ctx, 'beacon', b.x, b.y, this.clock * 0.15 + b.id, 170, z)
      if (b.progress > 0 && b.claim >= 0) {
        ctx.strokeStyle = teamColor(w, view.me, b.claim)
        ctx.lineWidth = 7 / Math.max(z, 0.4)
        ctx.beginPath()
        ctx.arc(b.x, b.y, 95, -Math.PI / 2, -Math.PI / 2 + b.progress * Math.PI * 2)
        ctx.stroke()
      }
    }

    // Wrecks: dimmed hulks turning slowly, ringed by what's left to salvage.
    const myTeamW = w.players[view.me].team
    for (const h of w.wrecks) {
      if (!onScreen(h.x, h.y, h.size)) continue
      // A ship still breaking up here: its wreck (and what it's worth) shows once it has, fading in.
      const dy = this.dying.length ? this.dying.find((q) => q.wreck === h.id) : undefined
      const show = dy ? Math.min(1, (this.clock - dy.end) / XFADE) : 1
      if (show <= 0) continue
      const fade = Math.min(1, h.decay / 20) * show
      // The warship's hull lies here as it broke.
      this.fx.setAlpha(h.id, fade)
      this.fx.drawHulk(ctx, h.id, zdpr)
      const rr = h.size * 0.55 + 20
      ctx.globalAlpha = fade
      ctx.strokeStyle = h.team === myTeamW ? '#f2c14a' : 'rgba(242,193,74,0.4)'
      ctx.lineWidth = (h.team === -1 ? 1.5 : 3) / z
      ctx.setLineDash(h.team === -1 ? [6 / z, 8 / z] : [])
      ctx.beginPath()
      ctx.arc(h.x, h.y, rr, -Math.PI / 2, -Math.PI / 2 + (h.left / h.value) * Math.PI * 2)
      ctx.stroke()
      ctx.setLineDash([])
      // Hovered: show how close ships have to come to strip it.
      if (view.hoverWreck === h.id) {
        ctx.strokeStyle = 'rgba(242,193,74,0.3)'
        ctx.lineWidth = 1.5 / z
        ctx.setLineDash([10 / z, 10 / z])
        ctx.beginPath()
        ctx.arc(h.x, h.y, SALVAGE_RANGE + h.size * 0.25, 0, TAU)
        ctx.stroke()
        ctx.setLineDash([])
      }
      if (z > 0.3 && view.hoverWreck !== h.id) {
        ctx.fillStyle = '#f2c14a'
        ctx.font = `600 ${12 / z}px system-ui, sans-serif`
        ctx.textAlign = 'center'
        ctx.fillText(`${Math.ceil(h.left)} cr`, h.x, h.y - rr - 6 / z)
        ctx.textAlign = 'start'
      }
      ctx.globalAlpha = 1
    }
    // Hulks whose wreck was just salvaged or drifted off, fading out.
    this.fx.drawFading(ctx, zdpr)
    this.drawDying(ctx, zdpr, onScreen)
    this.drawRuins(ctx, w, view, z, zdpr, onScreen)

    // Ore, with its survey ring: dashed while unclaimed, in the holder's colour once surveyed, and
    // an arc for a survey under way.
    for (const n of w.nodes) {
      if (!onScreen(n.x, n.y, SURVEY_RADIUS + 40)) continue
      const mine = n.owner === w.players[view.me].team
      const mineCol = n.owner === -1 ? 'rgba(170,230,255,0.35)' : mine ? 'rgba(125,255,160,0.55)' : 'rgba(255,90,80,0.55)'
      if (!n.site) {
        ctx.strokeStyle = mineCol
        ctx.lineWidth = 1.5 / z
        ctx.setLineDash(n.owner === -1 ? [10 / z, 12 / z] : [])
        ctx.beginPath()
        ctx.arc(n.x, n.y, SURVEY_RADIUS, 0, Math.PI * 2)
        ctx.stroke()
        ctx.setLineDash([])
        if (n.progress > 0 && n.progress < 1 && n.claim >= 0) {
          ctx.strokeStyle = teamColor(w, view.me, n.claim)
          ctx.lineWidth = 6 / Math.max(z, 0.4)
          ctx.beginPath()
          ctx.arc(n.x, n.y, 112, -Math.PI / 2, -Math.PI / 2 + n.progress * Math.PI * 2)
          ctx.stroke()
        }
      }
      if (view.node === n.id || view.hoverNode === n.id) {
        ctx.strokeStyle = view.node === n.id ? '#7dffa0' : 'rgba(125,255,160,0.5)'
        ctx.lineWidth = (view.node === n.id ? 3 : 2) / z
        ctx.beginPath()
        ctx.arc(n.x, n.y, 128 + Math.sin(this.clock * 4) * 5, 0, Math.PI * 2)
        ctx.stroke()
      }
      this.drawSprite(ctx, 'asteroid-ore', n.x, n.y, n.rot, 170, z)
    }
    for (const r of w.rocks) {
      if (!onScreen(r.x, r.y, r.r * 1.6)) continue
      this.drawSprite(ctx, r.kind ? 'asteroid-2' : 'asteroid-1', r.x, r.y, r.rot, r.r * 2.3, z)
    }

    // A move line being drawn: the stroke, and a marker where each ship will end up.
    // Green to move, orange to attack-move; a closed loop shows closed, as the ring it'll make.
    if (view.line?.area) {
      // The circle being drawn, filled faintly, each enemy inside it marked.
      const a = view.line.area
      ctx.strokeStyle = '#ff5a50'
      ctx.fillStyle = 'rgba(255,90,80,0.07)'
      ctx.lineWidth = 2.5 / z
      ctx.setLineDash([14 / z, 9 / z])
      ctx.lineDashOffset = -this.clock * 40 / z
      ctx.beginPath()
      ctx.arc(a.x, a.y, a.r, 0, TAU)
      ctx.fill()
      ctx.stroke()
      ctx.setLineDash([])
      ctx.lineWidth = 1.5 / z
      ctx.beginPath()
      ctx.moveTo(a.x - 10 / z, a.y)
      ctx.lineTo(a.x + 10 / z, a.y)
      ctx.moveTo(a.x, a.y - 10 / z)
      ctx.lineTo(a.x, a.y + 10 / z)
      ctx.stroke()
      ctx.strokeStyle = 'rgba(255,120,100,0.9)'
      for (const t of a.targets) {
        ctx.beginPath()
        ctx.arc(t.x, t.y, Math.max(8 / z, t.r), 0, TAU)
        ctx.stroke()
      }
    } else if (view.line) {
      const col = view.line.attack ? '#ffaa5a' : '#7dffa0'
      ctx.strokeStyle = col
      ctx.globalAlpha = 0.75
      ctx.lineWidth = 2.5 / z
      ctx.lineJoin = 'round'
      ctx.lineCap = 'round'
      ctx.beginPath()
      const face = view.line.face
      if (face != null) {
        // The facing arrow: from where it goes, as long as the drag, with a head.
        const a = view.line.path[0]
        const b = view.line.path[view.line.path.length - 1]
        const len = Math.max(40 / z, Math.hypot(b.x - a.x, b.y - a.y))
        const tx = a.x + Math.cos(face) * len
        const ty = a.y + Math.sin(face) * len
        const head = Math.min(len * 0.4, 18 / z)
        ctx.moveTo(a.x, a.y)
        ctx.lineTo(tx, ty)
        ctx.moveTo(tx - Math.cos(face - 0.5) * head, ty - Math.sin(face - 0.5) * head)
        ctx.lineTo(tx, ty)
        ctx.lineTo(tx - Math.cos(face + 0.5) * head, ty - Math.sin(face + 0.5) * head)
      } else view.line.path.forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)))
      if (view.line.ring) ctx.closePath()
      ctx.stroke()
      ctx.globalAlpha = 1
      ctx.fillStyle = col
      // One dot per ship: a squadron shows each fighter's place.
      for (const q of view.line.spots) {
        ctx.beginPath()
        ctx.arc(q.x, q.y, 4.5 / z, 0, TAU)
        ctx.fill()
      }
    }

    // Rally point and order lines for the selection.
    const p = w.players[view.me]
    if (view.showRally) {
      ctx.strokeStyle = 'rgba(125,255,160,0.5)'
      ctx.lineWidth = 1.5 / z
      ctx.setLineDash([8 / z, 8 / z])
      const st = w.byId.get(p.station)
      if (st) {
        ctx.beginPath()
        ctx.moveTo(st.x, st.y)
        ctx.lineTo(p.rally.x, p.rally.y)
        ctx.stroke()
      }
      ctx.setLineDash([])
      ctx.fillStyle = '#7dffa0'
      ctx.beginPath()
      ctx.moveTo(p.rally.x, p.rally.y)
      ctx.lineTo(p.rally.x, p.rally.y - 46)
      ctx.lineTo(p.rally.x + 28, p.rally.y - 38)
      ctx.lineTo(p.rally.x, p.rally.y - 30)
      ctx.fill()
      ctx.fillRect(p.rally.x - 1.5, p.rally.y - 46, 3, 46)
    }
    // Selected yards' own rally points, in the yard colour.
    for (const id of view.selected) {
      const y = w.byId.get(id)
      if (!y || y.owner !== view.me || y.t.tier !== 'yard' || !y.yr) continue
      ctx.strokeStyle = 'rgba(255,200,110,0.55)'
      ctx.lineWidth = 1.5 / z
      ctx.setLineDash([8 / z, 8 / z])
      ctx.beginPath()
      ctx.moveTo(y.x, y.y)
      ctx.lineTo(y.yr.x, y.yr.y)
      ctx.stroke()
      ctx.setLineDash([])
      ctx.fillStyle = '#ffc86e'
      ctx.beginPath()
      ctx.moveTo(y.yr.x, y.yr.y)
      ctx.lineTo(y.yr.x, y.yr.y - 46)
      ctx.lineTo(y.yr.x + 28, y.yr.y - 38)
      ctx.lineTo(y.yr.x, y.yr.y - 30)
      ctx.fill()
      ctx.fillRect(y.yr.x - 1.5, y.yr.y - 46, 3, 46)
    }
    // The build radius round the Command Station: faint while the station or engineers are
    // selected, bright while a yard is being placed.
    const ring = view.place?.ring ?? view.buildRing
    if (ring) {
      const on = !!view.place
      ctx.save()
      ctx.fillStyle = on ? 'rgba(125,255,160,0.05)' : 'rgba(125,255,160,0.025)'
      ctx.strokeStyle = on ? 'rgba(125,255,160,0.65)' : 'rgba(125,255,160,0.28)'
      ctx.lineWidth = (on ? 2.5 : 1.5) / z
      ctx.setLineDash([18 / z, 12 / z])
      ctx.lineDashOffset = (-this.clock * 24) / z
      ctx.beginPath()
      ctx.arc(ring.x, ring.y, ring.r, 0, TAU)
      ctx.fill()
      ctx.stroke()
      ctx.restore()
    }
    ctx.lineWidth = 1.5 / z
    /** Selected ships' patrols: where they start and end, labelled once for the lot. */
    const patrolEnds: { s: Pt; e: Pt }[] = []
    /** Selected escorts and the ships they escort, in pairs. */
    const tethers = this.tethers
    tethers.length = 0
    for (const id of view.selected) {
      const u = w.byId.get(id)
      if (!u || u.owner !== view.me) continue
      // A structure's focus fire: a line from it to its focus, and from each gun with its own.
      if (!isShip(u.t)) {
        ctx.setLineDash([5 / z, 5 / z])
        ctx.strokeStyle = 'rgba(255,90,80,0.45)'
        const f = u.focus ? w.byId.get(u.focus) : undefined
        if (f && !f.dead) {
          ctx.beginPath()
          ctx.moveTo(u.x, u.y)
          ctx.lineTo(f.x, f.y)
          ctx.stroke()
        }
        for (const g of u.guns) {
          const e = g.focus ? w.byId.get(g.focus) : undefined
          if (!e || e.dead || g.hp < 0) continue
          const p = hpPos(u, g.hp)
          ctx.beginPath()
          ctx.moveTo(p.x, p.y)
          ctx.lineTo(e.x, e.y)
          ctx.stroke()
        }
        ctx.setLineDash([])
      }
      const o = u.order
      if (o.k === 'patrol') {
        const start = { x: o.sx ?? o.bx, y: o.sy ?? o.by }
        const end = { x: o.ex ?? o.x, y: o.ey ?? o.y }
        patrolEnds.push({ s: start, e: end })
        // The beat, dashes flowing the way the ship is heading now.
        ctx.strokeStyle = 'rgba(143,208,255,0.5)'
        ctx.lineWidth = 2 / z
        ctx.setLineDash([10 / z, 8 / z])
        ctx.lineDashOffset = (-this.clock * 30) / z
        ctx.beginPath()
        ctx.moveTo(o.bx, o.by)
        ctx.lineTo(o.x, o.y)
        ctx.stroke()
        ctx.setLineDash([])
        ctx.lineDashOffset = 0
        ctx.lineWidth = 1.5 / z
        // Start: a hollow ring; end: a filled ring. The end it's heading for now pulses.
        const pulse = 1 + 0.25 * Math.sin(this.clock * 5)
        for (const [p, isEnd] of [[start, false], [end, true]] as const) {
          const heading = Math.abs(p.x - o.x) < 1 && Math.abs(p.y - o.y) < 1
          ctx.strokeStyle = 'rgba(143,208,255,0.9)'
          ctx.fillStyle = isEnd ? 'rgba(143,208,255,0.85)' : 'rgba(6,10,22,0.7)'
          ctx.beginPath()
          ctx.arc(p.x, p.y, 6 / z, 0, TAU)
          ctx.fill()
          ctx.stroke()
          if (heading) {
            ctx.strokeStyle = 'rgba(143,208,255,0.55)'
            ctx.beginPath()
            ctx.arc(p.x, p.y, (12 * pulse) / z, 0, TAU)
            ctx.stroke()
          }
        }
        // An arrowhead halfway, pointing where it's going.
        const mx = (o.bx + o.x) / 2
        const my = (o.by + o.y) / 2
        const a = Math.atan2(o.y - o.by, o.x - o.bx)
        ctx.fillStyle = 'rgba(143,208,255,0.85)'
        ctx.beginPath()
        ctx.moveTo(mx + (Math.cos(a) * 9) / z, my + (Math.sin(a) * 9) / z)
        ctx.lineTo(mx + (Math.cos(a + 2.5) * 8) / z, my + (Math.sin(a + 2.5) * 8) / z)
        ctx.lineTo(mx + (Math.cos(a - 2.5) * 8) / z, my + (Math.sin(a - 2.5) * 8) / z)
        ctx.fill()
      } else if (o.k === 'move') {
        ctx.strokeStyle = o.attack ? 'rgba(255,170,90,0.35)' : 'rgba(125,255,160,0.3)'
        ctx.lineWidth = 1.5 / z
        ctx.beginPath()
        // Follow the way round the rocks (and fields and nebulas) when there is one, as a smooth
        // curve rather than corners: each waypoint pulls the line towards it, the line passing
        // halfway between them.
        const mine = u.route && u.route.x === o.x && u.route.y === o.y ? u.route : null
        const route = mine?.pts ?? []
        // Somewhere rocks wall in: the line ends where the ship will stop, as near as it gets.
        const end = mine?.short && route.length ? route[route.length - 1] : { x: o.x, y: o.y }
        const pts = [{ x: u.x, y: u.y }, ...route.filter((pt) => pt.x !== end.x || pt.y !== end.y), end]
        ctx.moveTo(pts[0].x, pts[0].y)
        for (let i = 1; i < pts.length - 1; i++) ctx.quadraticCurveTo(pts[i].x, pts[i].y, (pts[i].x + pts[i + 1].x) / 2, (pts[i].y + pts[i + 1].y) / 2)
        ctx.lineTo(end.x, end.y)
        ctx.stroke()
        // Its own spot, and a tick the way it will face there.
        ctx.fillStyle = ctx.strokeStyle
        ctx.beginPath()
        ctx.arc(o.x, o.y, 3.5 / z, 0, TAU)
        ctx.fill()
        if (o.face !== undefined) {
          ctx.beginPath()
          ctx.moveTo(o.x, o.y)
          ctx.lineTo(o.x + (Math.cos(o.face) * 16) / z, o.y + (Math.sin(o.face) * 16) / z)
          ctx.stroke()
        }
      } else if (o.k === 'mend') {
        // A repair order: a dotted green line to the patient.
        const g = w.byId.get(o.id)
        if (g && !g.dead) {
          ctx.strokeStyle = 'rgba(125,255,160,0.4)'
          ctx.setLineDash([2 / z, 5 / z])
          ctx.beginPath()
          ctx.moveTo(u.x, u.y)
          ctx.lineTo(g.x, g.y)
          ctx.stroke()
          ctx.setLineDash([])
        }
      } else if (o.k === 'guard') {
        const g = w.byId.get(o.id)
        // An escort's tether is drawn over the ships (below): it runs across the hull it rides over.
        if (g && !g.dead && escorts(u, g)) tethers.push(u, g)
        else if (g && !g.dead) {
          ctx.strokeStyle = 'rgba(125,255,160,0.35)'
          ctx.setLineDash([6 / z, 6 / z])
          ctx.beginPath()
          ctx.moveTo(u.x, u.y)
          ctx.lineTo(g.x, g.y)
          ctx.stroke()
          ctx.setLineDash([])
        }
      } else if (o.k === 'area') {
        ctx.strokeStyle = 'rgba(255,90,80,0.28)'
        ctx.setLineDash([12 / z, 9 / z])
        ctx.beginPath()
        ctx.arc(o.x, o.y, o.r, 0, TAU)
        ctx.stroke()
        ctx.setLineDash([])
        const t = u.target ? w.byId.get(u.target) : undefined
        if (t && !t.dead) {
          ctx.strokeStyle = 'rgba(255,90,80,0.4)'
          ctx.beginPath()
          ctx.moveTo(u.x, u.y)
          ctx.lineTo(t.x, t.y)
          ctx.stroke()
        }
      } else if (o.k === 'attack') {
        const t = w.byId.get(o.id)
        if (t) {
          const at = o.hp >= 0 ? hpPos(t, o.hp) : t
          ctx.strokeStyle = 'rgba(255,90,80,0.4)'
          ctx.beginPath()
          ctx.moveTo(u.x, u.y)
          ctx.lineTo(at.x, at.y)
          ctx.stroke()
        }
      }
      // Shift-queued orders: dashed legs on from the current one, a dot at each stop.
      if (u.queue.length) {
        const spot = (q: typeof o) => {
          if (q.k === 'move' || q.k === 'patrol' || q.k === 'area') return { x: q.x, y: q.y }
          if (q.k === 'attack') return w.byId.get(q.id) ?? null
          return null
        }
        let from = spot(o) ?? u
        ctx.setLineDash([8 / z, 8 / z])
        for (const q of u.queue) {
          const to = spot(q)
          if (!to) continue
          const col = q.k === 'attack' || q.k === 'area' ? '255,90,80' : q.k === 'patrol' ? '143,208,255' : q.k === 'move' && q.attack ? '255,170,90' : '125,255,160'
          ctx.strokeStyle = `rgba(${col},0.3)`
          ctx.beginPath()
          ctx.moveTo(from.x, from.y)
          ctx.lineTo(to.x, to.y)
          ctx.stroke()
          ctx.fillStyle = `rgba(${col},0.7)`
          ctx.beginPath()
          ctx.arc(to.x, to.y, 5 / z, 0, TAU)
          ctx.fill()
          from = to
        }
        ctx.setLineDash([])
      }
    }

    // Tags (drawn last, over the ships and structures, so a station can't hide one; under a hull's
    // furthest corner, however it's turned): "Patrol" at both ends of the selection's patrols (at the middle of its starts, and of
    // its ends), "Guarding" under a ship our selection guards, and "Guarded by" under a selected
    // ship others are guarding.
    const tags: Parameters<Renderer['tag']>[] = []
    if (patrolEnds.length) {
      const mid = (ps: Pt[]) => ({ x: ps.reduce((v, p) => v + p.x, 0) / ps.length, y: ps.reduce((v, p) => v + p.y, 0) / ps.length })
      tags.push([ctx, mid(patrolEnds.map((p) => p.s)), 12, 'Patrol', 'patrol', '143,208,255', z])
      tags.push([ctx, mid(patrolEnds.map((p) => p.e)), 12, 'Patrol', 'patrol', '143,208,255', z])
    }
    // (An escorted ship's say "Escorting" and "Escorted by": see escorts.)
    const guarded = new Map<number, boolean>()
    for (const id of view.selected) {
      const u = w.byId.get(id)
      const g = u && u.owner === view.me && u.order.k === 'guard' ? w.byId.get(u.order.id) : undefined
      if (g && !g.dead) guarded.set(g.id, (guarded.get(g.id) ?? false) || escorts(u!, g))
    }
    for (const [id, escort] of guarded) {
      const g = w.byId.get(id)!
      tags.push([ctx, g, Math.hypot(...dims(g.t)) * 0.5 * z + 10, escort ? 'Escorting' : 'Guarding', 'guard', '95,230,208', z])
    }
    for (const id of view.selected) {
      const u = w.byId.get(id)
      if (!u || u.owner !== view.me || guarded.has(id)) continue
      let by = 0
      let escorted = 0
      for (const m of w.units) {
        if (m.dead || m.owner !== view.me || m.order.k !== 'guard' || m.order.id !== id || m.parent) continue
        by++
        if (escorts(m, u)) escorted++
      }
      if (by) tags.push([ctx, u, Math.hypot(...dims(u.t)) * 0.5 * z + 10, escorted === by ? `Escorted by ${by}` : `Guarded by ${by}`, 'guard', '95,230,208', z])
    }
    // Guard armed over a ship the selection would escort: what the click will do.
    const hint = view.escortHint ? w.byId.get(view.escortHint) : undefined
    if (hint && !hint.dead && !guarded.has(hint.id)) tags.push([ctx, hint, Math.hypot(...dims(hint.t)) * 0.5 * z + 10, 'Escort', 'guard', '95,230,208', z])
    // Repair ships selected over a damaged ship of ours or an ally's: what a right-click will do.
    const fix = view.repairHint ? w.byId.get(view.repairHint) : undefined
    if (fix && !fix.dead && !guarded.has(fix.id)) tags.push([ctx, fix, Math.hypot(...dims(fix.t)) * 0.5 * z + 10, 'Repair', 'repair', '125,255,160', z])

    // Support ships' repair beams: a faint green tether to each ship being patched, pulsing.
    // (Engineers weld with beams of their own, see drawWelds.)
    const myTeamB = w.players[view.me].team
    // In world units, so they thin out with the ships when zoomed out (never under a pixel).
    ctx.lineWidth = Math.max(1 / z, 2)
    ctx.strokeStyle = 'rgb(125,255,160)'
    for (const u of w.units) {
      if (!u.mending.length || !u.seen[myTeamB] || isEngineer(u.t)) continue
      for (const id of u.mending) {
        const o = w.byId.get(id)
        if (!o || !onScreen((u.x + o.x) / 2, (u.y + o.y) / 2, 600)) continue
        ctx.globalAlpha = 0.25 + 0.15 * Math.sin(this.clock * 6 + id)
        ctx.setLineDash([Math.max(6, 3 / z), Math.max(10, 5 / z)])
        ctx.lineDashOffset = -this.clock * 40
        ctx.beginPath()
        ctx.moveTo(u.x, u.y)
        ctx.lineTo(o.x, o.y)
        ctx.stroke()
      }
    }
    ctx.setLineDash([])
    ctx.lineDashOffset = 0
    ctx.globalAlpha = 1

    // Weapon ranges, under the ships.
    // Pointing at a gun (or, by touch, having picked one) rings just that gun.
    if (view.ranges === 'hover' && view.hover && !view.box) this.drawRanges(ctx, w, view, z, view.hover, true, view.hoverHp)
    else if (view.ranges === 'selected') {
      // A big selection would bury the field in rings: the first few only.
      // (And strike craft that fly together share their rings: one of a squadron or wing stands for it.)
      let n = 0
      const ringed = this.ringed
      ringed.clear()
      for (const id of view.selected) {
        if (n >= 6) break
        const u = w.byId.get(id)
        const group = u && u.t.tier === 'fighter' ? u.squad || (u.t.kind === 'wing' && u.parent ? -u.parent : 0) : 0
        if (group) {
          if (ringed.has(group)) continue
          ringed.add(group)
        }
        n++
        this.drawRanges(ctx, w, view, z, id, view.selected.size === 1, view.turretPick?.unit === id ? view.turretPick.hp : -1)
      }
    }

    // Fire-control auras and shield projectors, under the ships.
    this.drawAuras(ctx, w, view, z, onScreen)
    this.drawProjectors(ctx, w, view, z, onScreen)

    // Ships and stations, big ones first so smaller ships fly over them (see drawRank), each with a
    // faint shadow on the hull it's over.
    const myTeam = w.players[view.me].team
    // The shots just fired, by who fired them: their turrets are still recoiling (see aim).
    // (A unit that fired nothing last frame is dropped from the list, so it holds who is firing now,
    // not everyone who ever did.)
    for (const [id, list] of this.fresh) {
      if (list.length) list.length = 0
      else this.fresh.delete(id)
    }
    for (const s of w.shots) {
      if (s.age >= FIRE.recoil) continue
      let list = this.fresh.get(s.from)
      if (!list) this.fresh.set(s.from, (list = []))
      list.push(s)
    }
    this.shielded.length = 0
    this.frame++
    this.launchingFrom.clear()
    for (const u of w.units) if (u.launch && u.launch.t <= u.launch.spool) this.launchingFrom.add(u.launch.from)
    const shown = w.units.filter((u) => u.seen[myTeam] && u.owner !== view.hideOwner && onScreen(u.x, u.y, u.t.size))
    shown.sort(byDrawRank)
    // The hulls drawn so far, which the next ships may be over.
    const hulls = this.hulls
    hulls.length = 0
    let fighterRings = false
    for (const u of shown) {
      // Strike craft come last (drawRank): their team rings go down in one stroke per colour first.
      if (!fighterRings && u.t.tier === 'fighter') {
        fighterRings = true
        if (view.rings) this.fighterRings(ctx, w, view, z, shown)
      }
      const sh = hulls.length && isShip(u.t) && (FIGHTER_SHADOWS || u.t.tier !== 'fighter') ? this.shadowOver(u, hulls, z) : null
      this.drawUnit(ctx, u, w, z, view, sh)
      if (u.t.tier !== 'fighter' && !u.site) hulls.push(u)
    }
    hulls.length = 0
    this.drawShields(ctx, z)
    if (this.boosts.size) this.drawBoosts(ctx, shown, z)
    this.drawMarks(ctx, z)
    // Selected escorts: a faint tether to the middle of the ship each rides over.
    if (tethers.length) {
      ctx.strokeStyle = 'rgba(95,230,208,0.5)'
      ctx.lineWidth = 1.5 / z
      ctx.beginPath()
      for (let i = 0; i < tethers.length; i += 2) {
        ctx.moveTo(tethers[i].x, tethers[i].y)
        ctx.lineTo(tethers[i + 1].x, tethers[i + 1].y)
      }
      ctx.stroke()
      tethers.length = 0
    }
    this.drawDrains(ctx, w, z, myTeam, onScreen, dt)
    this.drawWelds(ctx, w, z, myTeam, onScreen, view.hideOwner)
    this.drawYardWelds(ctx, w, z, myTeam, onScreen, view.hideOwner)
    this.drawLaunches(ctx, w, z, myTeam, onScreen, view.hideOwner)
    // Parts blown off and fragments of small craft, over the ships.
    this.fx.draw(ctx, zdpr, onScreen)
    this.drawWarps(ctx, z)
    this.drawDeparts(ctx, z)
    for (const t of tags) this.tag(...t)
    if (view.warpGhost) this.drawWarpGhost(ctx, view.warpGhost, z)
    if (view.place) this.drawPlace(ctx, view.place, z)
    // The gun picked on one of our structures: a pulsing ring round it.
    const tp = view.turretPick ? w.byId.get(view.turretPick.unit) : undefined
    if (tp && !tp.dead && view.turretPick) {
      const h = tp.t.hardpoints[view.turretPick.hp]
      const p = hpPos(tp, view.turretPick.hp)
      const r = Math.max(10 / z, (h.s ?? 0.05) * tp.t.size * 0.6) * (1 + 0.08 * Math.sin(this.clock * 6))
      ctx.strokeStyle = '#ff8a70'
      ctx.lineWidth = 2 / z
      ctx.beginPath()
      ctx.arc(p.x, p.y, r, 0, TAU)
      ctx.stroke()
    }

    // Smoke first, under the fire: soft puffs (battlefx smokePuff) turning slowly, each blooming as
    // its fire dies, swelling fast and then slowly, and thinning out.
    // (Each placed with one setTransform from the world's own, which is put back after the last.)
    const world = ctx.getTransform()
    let turned = false
    for (const q of this.parts) {
      if (q.kind !== 'smoke') continue
      const t = 1 - q.life / q.max
      const size = q.size + q.grow * (1 - (1 - t) * (1 - t))
      if (size * z < SMOKE_MIN_PX || !onScreen(q.x, q.y, size)) continue
      ctx.globalAlpha = SMOKE_ALPHA * Math.min(1, t / 0.14) * (1 - t) ** 1.4
      const img = (q.glow ??= smokePuff(q.color, q.var))
      const c = Math.cos(q.rot)
      const s = Math.sin(q.rot)
      const { a, b, c: wc, d, e, f } = world
      ctx.setTransform(a * c + wc * s, b * c + d * s, wc * c - a * s, d * c - b * s, a * q.x + wc * q.y + e, b * q.x + d * q.y + f)
      ctx.drawImage(img, -size, -size, size * 2, size * 2)
      turned = true
    }
    if (turned) ctx.setTransform(world)
    ctx.globalAlpha = 1
    this.drawShards(ctx, z, onScreen)

    ctx.globalCompositeOperation = 'lighter'
    this.drawShots(ctx, w, z, onScreen)
    this.drawMuzzles(ctx, w, z, onScreen)
    // Hot spots on hulls just hit, cooling.
    for (const h of this.hots) {
      const c = Math.cos(h.u.a)
      const s = Math.sin(h.u.a)
      const x = h.u.x + h.dx * c - h.dy * s
      const y = h.u.y + h.dx * s + h.dy * c
      if (!onScreen(x, y, h.size)) continue
      const k = h.life / h.max
      const r = h.size * (0.55 + 0.45 * k)
      ctx.globalAlpha = k * Math.sqrt(k)
      ctx.drawImage(h.glow, x - r, y - r, r * 2, r * 2)
    }
    ctx.globalAlpha = 1

    // Effects that are light: fire, flashes, sparks and shock waves, over the smoke.
    const sparks = this.sparkLines
    for (const q of this.parts) {
      if (q.kind === 'smoke' || q.kind === 'debris' || q.kind === 'glob') continue
      if (!onScreen(q.x, q.y, q.size + q.grow)) continue
      const t = 1 - q.life / q.max
      const size = q.size + q.grow * t
      const k = Math.max(0, q.life / q.max)
      if (q.kind === 'ring') {
        // A shock wave thins out and fades as it spreads, rather than a hoop growing.
        const fade = k * Math.sqrt(k)
        ctx.strokeStyle = q.color
        ctx.globalAlpha = fade * (q.var === 1 ? 0.7 : 1)
        ctx.lineWidth = Math.max(1 / z, (q.size * 0.12 + q.grow * 0.012) * fade * (q.var === 1 ? 1.7 : q.var === 2 ? 0.4 : 1))
        ctx.beginPath()
        if (q.var === 1) {
          const wob = 0.07 * Math.sin(this.clock * 9 + q.rot)
          ctx.ellipse(q.x, q.y, size * (1 + wob), size * (1 - wob), q.rot, 0, TAU)
        } else ctx.arc(q.x, q.y, size, 0, TAU)
        ctx.stroke()
        continue
      }
      if (q.kind === 'spark') {
        // Gathered by colour and brightness, stroked together below.
        const key = k > 0.5 ? q.color : q.color + '|'
        let at = sparks.get(key)
        if (!at) sparks.set(key, (at = []))
        at.push(q.x, q.y, q.x - q.vx * 0.04, q.y - q.vy * 0.04)
        continue
      }
      ctx.globalAlpha = k * (q.kind === 'fire' ? 0.62 : 1)
      if (size > 0) ctx.drawImage(particleGlow(q), q.x - size, q.y - size, size * 2, size * 2)
    }
    // Sparks: short streaks the way each flies, all of one colour in one path and one stroke, the
    // fresh ones bright and the dying ones dim.
    ctx.lineWidth = Math.max(1 / z, 1.7)
    for (const [key, at] of sparks) {
      if (!at.length) continue
      const dim = key.endsWith('|')
      ctx.strokeStyle = dim ? key.slice(0, -1) : key
      ctx.globalAlpha = dim ? 0.3 : 0.85
      ctx.beginPath()
      for (let i = 0; i < at.length; i += 4) {
        ctx.moveTo(at[i], at[i + 1])
        ctx.lineTo(at[i + 2], at[i + 3])
      }
      ctx.stroke()
      at.length = 0
    }
    ctx.globalCompositeOperation = 'source-over'
    ctx.globalAlpha = 1

    // Move markers.
    this.pings = this.pings.filter((g) => this.clock - g.t < 0.6)
    for (const g of this.pings) {
      const t = (this.clock - g.t) / 0.6
      ctx.strokeStyle = g.color
      ctx.globalAlpha = 1 - t
      ctx.lineWidth = 2 / z
      ctx.beginPath()
      ctx.arc(g.x, g.y, (10 + t * 30) / Math.min(1, z), 0, Math.PI * 2)
      ctx.stroke()
    }
    ctx.globalAlpha = 1
    ctx.restore()

    // Fog of war: dark everywhere except around our ships and structures and the beacons we hold.
    // (Painted a little past every edge, FOG_PAD, so the shaken picture is fogged right up to them.)
    const fs = 4
    const fw = Math.ceil((vw + FOG_PAD * 2) / fs)
    const fh = Math.ceil((vh + FOG_PAD * 2) / fs)
    if (!fw || !fh) return
    if (this.fog.width !== fw || this.fog.height !== fh) {
      this.fog.width = fw
      this.fog.height = fh
    }
    const f = this.fog.getContext('2d')!
    f.globalCompositeOperation = 'source-over'
    f.clearRect(0, 0, fw, fh)
    f.fillStyle = view.reveal ? 'rgba(2,4,12,0)' : 'rgba(2,4,12,0.55)'
    f.fillRect(0, 0, fw, fh)
    f.globalCompositeOperation = 'destination-out'
    for (const e of eyesOf(w, w.players[view.me].team)) {
      const r = (e.r * z) / fs
      const sx = ((e.x - cam.x) * z + vw / 2 + FOG_PAD) / fs
      const sy = ((e.y - cam.y) * z + vh / 2 + FOG_PAD) / fs
      if (sx + r < 0 || sy + r < 0 || sx - r > fw || sy - r > fh) continue
      f.drawImage(this.disc, sx - r, sy - r, r * 2, r * 2)
    }
    ctx.imageSmoothingEnabled = true
    ctx.drawImage(this.fog, shx - FOG_PAD, shy - FOG_PAD, fw * fs, fh * fs)
    // The flash of the biggest explosions, over everything in the battle and under its labels.
    if (this.flash.a > 0) {
      ctx.globalCompositeOperation = 'lighter'
      ctx.globalAlpha = this.flash.a * (1 - this.flash.t / SHAKE.flashTime) ** 2
      ctx.fillStyle = this.flash.color
      ctx.fillRect(0, 0, vw, vh)
      ctx.globalAlpha = 1
      ctx.globalCompositeOperation = 'source-over'
    }
    if (view.fogGrid) this.drawFogGrid(ctx, w, cam, vw, vh, view.me)

    // Drag box.
    if (view.box) {
      const { x0, y0, x1, y1 } = view.box
      ctx.strokeStyle = '#7dffa0'
      ctx.fillStyle = 'rgba(125,255,160,0.08)'
      ctx.lineWidth = 1
      ctx.fillRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0))
      ctx.strokeRect(Math.min(x0, x1) + 0.5, Math.min(y0, y1) + 0.5, Math.abs(x1 - x0), Math.abs(y1 - y0))
    }

    // Hover label: a hardpoint's name and health, or the ship's name.
    const hu = view.hover ? w.byId.get(view.hover) : undefined
    if (hu && hu.seen[w.players[view.me].team] && !view.box) {
      const hp = view.hoverHp >= 0 && hu.t.size * z > 90 ? view.hoverHp : -1
      const at = hp >= 0 ? hpPos(hu, hp) : { x: hu.x, y: hu.y - Math.max(...dims(hu.t)) * 0.5 }
      const sx = (at.x - cam.x) * z + vw / 2
      const sy = (at.y - cam.y) * z + vh / 2 - (hp >= 0 ? 18 : 22)
      const part = hp >= 0 ? hu.t.hardpoints[hp] : null
      const st = hp >= 0 ? hu.hps[hp] : null
      const rel = relColor(w, view.me, hu.owner)
      const title = part ? hpName(part, hu.t.faction) : `${rel === OWN ? '' : rel === ALLY ? 'Allied ' : 'Enemy '}${hu.t.name}`
      const sub = st ? (st.hp > 0 ? `${Math.ceil(st.hp)} / ${st.max}` : 'Destroyed') : `Hull ${Math.round((hu.hull / hu.hullMax) * 100)}%${hu.t.shield ? ` · Shield ${Math.round((hu.shield / shieldFull(hu)) * 100)}%` : ''}`
      ctx.font = '600 12px system-ui, sans-serif'
      const tw = Math.max(ctx.measureText(title).width, (ctx.font = '11px system-ui, sans-serif', ctx.measureText(sub).width)) + 20
      const th = st ? 40 : 34
      const bx = Math.min(vw - tw - 6, Math.max(6, sx - tw / 2))
      const by = Math.max(46, sy - th)
      ctx.fillStyle = 'rgba(6,10,22,0.9)'
      ctx.strokeStyle = part ? HP_COLOR[part.kind] : rel
      ctx.lineWidth = 1
      ctx.beginPath()
      ctx.roundRect(bx, by, tw, th, 6)
      ctx.fill()
      ctx.stroke()
      ctx.fillStyle = '#e8eef8'
      ctx.font = '600 12px system-ui, sans-serif'
      ctx.textBaseline = 'top'
      ctx.fillText(title, bx + 10, by + 6)
      ctx.fillStyle = '#9fb0c8'
      ctx.font = '11px system-ui, sans-serif'
      ctx.fillText(sub, bx + 10, by + 21)
      if (st && st.hp > 0) {
        ctx.fillStyle = 'rgba(255,255,255,0.12)'
        ctx.fillRect(bx + 10, by + th - 7, tw - 20, 3)
        ctx.fillStyle = HP_COLOR[part!.kind]
        ctx.fillRect(bx + 10, by + th - 7, (tw - 20) * (st.hp / st.max), 3)
      }
      ctx.textBaseline = 'alphabetic'
    }

    // Hover label for a wreck: what's left on it and who's stripping it.
    const hw = !hu && view.hoverWreck && !view.box ? w.wrecks.find((h) => h.id === view.hoverWreck) : undefined
    if (hw) {
      const myTeam = w.players[view.me].team
      const title = hw.decay === Infinity ? 'Derelict hulk' : 'Battle wreck'
      const who = hw.team === -1 ? 'Park warships beside it to salvage' : hw.team === myTeam ? 'Your crews are salvaging' : 'Enemy crews are salvaging'
      const sub = `${Math.ceil(hw.left)} of ${hw.value} cr · ${who}`
      const sx = (hw.x - cam.x) * z + vw / 2
      const sy = (hw.y - hw.size * 0.55 - 20 - cam.y) * z + vh / 2 - 22
      ctx.font = '600 12px system-ui, sans-serif'
      const tw = Math.max(ctx.measureText(title).width, (ctx.font = '11px system-ui, sans-serif', ctx.measureText(sub).width)) + 20
      const th = 34
      const bx = Math.min(vw - tw - 6, Math.max(6, sx - tw / 2))
      const by = Math.max(46, sy - th)
      ctx.fillStyle = 'rgba(6,10,22,0.9)'
      ctx.strokeStyle = '#f2c14a'
      ctx.lineWidth = 1
      ctx.beginPath()
      ctx.roundRect(bx, by, tw, th, 6)
      ctx.fill()
      ctx.stroke()
      ctx.textBaseline = 'top'
      ctx.fillStyle = '#e8eef8'
      ctx.font = '600 12px system-ui, sans-serif'
      ctx.fillText(title, bx + 10, by + 6)
      ctx.fillStyle = '#9fb0c8'
      ctx.font = '11px system-ui, sans-serif'
      ctx.fillText(sub, bx + 10, by + 21)
      ctx.textBaseline = 'alphabetic'
    }
  }

  /** Nebulas, then asteroid fields: under everything else, so ore, beacons and ships sit on top. */
  private drawTerrain(ctx: CanvasRenderingContext2D, w: World, z: number, onScreen: (x: number, y: number, r?: number) => boolean) {
    if (this.terrain?.map !== w.map) this.terrain = terrainArt(w.map)
    const art = this.terrain
    for (const c of art.clouds) {
      if (!onScreen(c.x, c.y, c.r)) continue
      ctx.save()
      ctx.translate(c.x, c.y)
      ctx.rotate(this.clock * c.spin + c.phase)
      ctx.globalCompositeOperation = c.add ? 'lighter' : 'source-over'
      ctx.globalAlpha = (c.add ? 0.55 : 0.9) + Math.sin(this.clock * 0.35 + c.phase) * 0.08
      ctx.drawImage(c.img, -c.r, -c.r, c.r * 2, c.r * 2)
      ctx.restore()
    }
    // Dust first, then the rocks drifting through it.
    for (const f of art.fields) {
      if (!onScreen(f.x, f.y, f.r)) continue
      const grd = ctx.createRadialGradient(f.x, f.y, 0, f.x, f.y, f.r)
      grd.addColorStop(0, 'rgba(170,148,116,0.26)')
      grd.addColorStop(0.75, 'rgba(160,138,108,0.18)')
      grd.addColorStop(1, 'rgba(150,128,100,0.04)')
      ctx.fillStyle = grd
      ctx.beginPath()
      ctx.arc(f.x, f.y, f.r, 0, TAU)
      ctx.fill()
      // A dashed hazard ring marks where the rocks start to scrape big hulls.
      ctx.strokeStyle = 'rgba(232,180,96,0.4)'
      ctx.lineWidth = 2 / z
      ctx.setLineDash([14 / z, 10 / z])
      ctx.stroke()
      ctx.setLineDash([])
    }
    if (!art.rocks.length) return
    const dpr = canvasDpr()
    const imgs = [this.sprite('asteroid-1', 40 * z * dpr), this.sprite('asteroid-2', 40 * z * dpr)]
    // Zoomed far out, the smallest rocks would be specks: skip them and let the dust carry it.
    const minSize = 3 / z
    for (const k of art.rocks) {
      if (k.size < minSize) continue
      const a = k.phase + this.clock * k.speed
      const x = k.x + Math.cos(a) * k.orbit
      const y = k.y + Math.sin(a) * k.orbit
      if (!onScreen(x, y, k.size)) continue
      const img = imgs[k.kind]
      if (!img) continue
      const nw = img instanceof HTMLImageElement ? img.naturalWidth : img.width
      const nh = img instanceof HTMLImageElement ? img.naturalHeight : img.height
      const s = k.size / Math.max(nw, nh)
      ctx.save()
      ctx.translate(x, y)
      ctx.rotate(k.rot + this.clock * k.spin)
      ctx.globalAlpha = 0.92
      ctx.drawImage(img, (-nw * s) / 2, (-nh * s) / 2, nw * s, nh * s)
      ctx.restore()
    }
    ctx.globalAlpha = 1
  }

  private drawSprite(ctx: CanvasRenderingContext2D, name: string, x: number, y: number, rot: number, size: number, z: number, alpha = 1) {
    const img = this.sprite(name, size * z * canvasDpr())
    if (!img) return
    const nw = img instanceof HTMLImageElement ? img.naturalWidth : img.width
    const nh = img instanceof HTMLImageElement ? img.naturalHeight : img.height
    const s = size / Math.max(nw, nh)
    ctx.save()
    ctx.translate(x, y)
    ctx.rotate(rot)
    ctx.globalAlpha = alpha
    ctx.drawImage(img, (-nw * s) / 2, (-nh * s) / 2, nw * s, nh * s)
    ctx.restore()
  }

  /** A ship type drawn whole and undamaged, optionally stretched along its length: for jumps into
   * and out of hyperspace. */
  private drawShip(ctx: CanvasRenderingContext2D, unit: string, x: number, y: number, rot: number, size: number, z: number, alpha: number, stretch?: [number, number]) {
    drawJumpShip(ctx, unit, x, y, rot, size, z, alpha, stretch)
  }

  /**
   * Keeps up with the modelled units: when a part comes off one we can see (a wing tip below its
   * hull share, a flak turret shot out), it flies off; when one dies, small craft and structures
   * burst into fragments, and a warship's hull is laid where the battle leaves its wreck, broken
   * the way the wreck's id says. Hulks whose wreck is gone (salvaged, drifted off) fade out.
   */
  private trackModels(w: World, view: View, near: (x: number, y: number, r: number) => boolean) {
    const team = w.players[view.me].team
    for (const u of w.units) {
      if (u.dead) continue
      // Only what we can see on or near the screen: nothing flies off or breaks up anywhere else,
      // so the rest needn't be followed (one we stop following starts afresh if it comes back).
      const vis = !!u.seen[team] && u.owner !== view.hideOwner && near(u.x, u.y, u.t.size)
      if (!vis) {
        this.tracked.delete(u.id)
        continue
      }
      const m = modelFor(u.t)
      if (!m) continue
      const st = hullState(m, u, u.t.tier)
      const tr = this.tracked.get(u.id)
      if (tr && tr.m === m && tr.u === u) {
        const rot = u.a + Math.PI / 2
        const vx = Math.cos(u.a) * u.v
        const vy = Math.sin(u.a) * u.v
        if (st.detached !== tr.det)
          for (let i = 0; i < m.detachable.length; i++) {
            if (st.detached & (1 << i) && !(tr.det & (1 << i))) this.fx.flyPart(m, m.detachable[i], u.x, u.y, rot, u.t.size, vx, vy, u.id * 977 + i)
          }
        for (let i = 0; i < m.mounts.length; i++) {
          const mt = m.mounts[i]
          // A mount follows its hardpoint (a turret for show follows the one it stands for).
          if (mt.detach && (u.hps[mt.hp]?.hp ?? 1) <= 0 && !tr.dead[mt.hp]) this.fx.flyMount(m, i, u.x, u.y, rot, this.aims.get(u.id * 64 + mt.hp) ?? rot, u.t.size, vx, vy, u.id * 613 + i)
        }
        // What's shot out now, in place.
        tr.dead.length = u.hps.length
        for (let i = 0; i < u.hps.length; i++) tr.dead[i] = u.hps[i].hp <= 0
        tr.det = st.detached
        tr.st = st
        tr.vis = true
      } else
        this.tracked.set(
          u.id,
          { u, m, det: st.detached, st, dead: u.hps.map((h) => h.hp <= 0), vis: true },
        )
    }
    for (const [id, tr] of this.tracked) {
      if (w.byId.get(id) === tr.u && !tr.u.dead) continue
      const u = tr.u
      const killed = u.dead && this.kills.some((q) => Math.abs(q.x - u.x) < 1 && Math.abs(q.y - u.y) < 1)
      // Dead, and the battle hasn't said how yet (its event comes with its next tick): kept a moment,
      // so the kill finds the unit it was (see consume).
      if (u.dead && !killed && (tr.lost ??= this.clock) > this.clock - 0.2) continue
      this.tracked.delete(id)
      if (!killed || !tr.vis) continue
      if (BREAK_WEIGHTS[u.t.tier]) this.deaths.push({ x: u.x, y: u.y, det: tr.det, at: this.clock })
      else this.fx.shatter(tr.m, u.t.tier, u.x, u.y, u.a + Math.PI / 2, u.t.size, Math.cos(u.a) * u.v, Math.sin(u.a) * u.v, u.id, hullState(tr.m, u, u.t.tier))
    }
    const listed = new Set<number>()
    for (const h of w.wrecks) {
      listed.add(h.id)
      if (this.fx.has(h.id)) continue
      const t = unitForSprite(h.sprite)
      if (!t) continue
      const d = this.deaths.find((q) => Math.abs(q.x - h.x) < 1 && Math.abs(q.y - h.y) < 1)
      // One breaking up in view: its wreck starts drifting apart at its last blast, and what the
      // wreck is missing comes off the hull on the way there.
      const dy = this.dying.find((q) => q.wreck < 0 && Math.abs(q.x - h.x) < 1 && Math.abs(q.y - h.y) < 1)
      this.fx.anchor(h.id, modelFor(t)!, t.tier, h.x, h.y, h.rot, h.size, w.map.seed, d?.det)
      if (dy) this.wreckOf(dy, h.id)
    }
    for (const id of this.fx.anchored()) if (!listed.has(id)) this.fx.release(id)
    if (this.deaths.length) this.deaths = this.deaths.filter((q) => this.clock - q.at < 1)
    if (this.kills.length) this.kills = this.kills.filter((q) => this.clock - q.at < 1)
  }

  /** A bracket to draw this frame (see drawMarks): round the box at (x, y), `ex` by `ey` half across. */
  private bracket(rel: string, sel: boolean, x: number, y: number, ex: number, ey: number) {
    const key = rel + (sel ? '1' : '0')
    let at = this.brackets.get(key)
    if (!at) this.brackets.set(key, (at = []))
    at.push(x, y, ex, ey)
  }

  /**
   * What marks the selection, over the ships (see MARK): the brackets gathered while they were drawn,
   * four corners each, all of one colour in one path and one stroke (selected ones bright, a hovered
   * one fainter and thinner); and for strike craft flying together, their one bracket and one bar,
   * the squadron's hull and shields added up.
   */
  private drawMarks(ctx: CanvasRenderingContext2D, z: number) {
    for (const [id, q] of this.squads) {
      // Not drawn this frame (gone, out of sight, or the camera came closer): forgotten.
      if (q.seen !== this.frame) {
        this.squads.delete(id)
        continue
      }
      // Scattered (a wing spread round its station, a squadron in a dogfight): each its own mark.
      if (q.us.length < 2 || Math.max(q.x1 - q.x0, q.y1 - q.y0) * z > MARK.squadPx) {
        for (let i = 0; i < q.us.length; i++) {
          const u = q.us[i]
          const r = Math.max(...dims(u.t)) * 0.46 * Math.max(1, 9 / z / u.t.size)
          if (q.own[i] & 3) this.bracket(q.rel, !!(q.own[i] & 1), u.x, u.y, r, r)
          if (q.own[i] & 4) this.unitBar(ctx, u, z)
        }
        continue
      }
      const cx = (q.x0 + q.x1) / 2
      if (q.sel || q.hov) this.bracket(q.rel, q.sel, cx, (q.y0 + q.y1) / 2, (q.x1 - q.x0) / 2, (q.y1 - q.y0) / 2)
      if (!q.bars) continue
      const bw = Math.max(30 / z, (q.x1 - q.x0) * 0.8)
      this.bar(ctx, cx - bw / 2, q.y0 - 12 / z, bw, z, q.hull / Math.max(1, q.hullMax), q.full ? q.shield / q.full : -1, q.full ? q.cap / q.full : 1)
    }
    const pad = MARK.pad / z
    ctx.lineCap = 'square'
    ctx.lineJoin = 'miter'
    for (const [key, at] of this.brackets) {
      if (!at.length) continue
      const sel = key.endsWith('1')
      ctx.strokeStyle = key.slice(0, -1)
      ctx.globalAlpha = sel ? 0.95 : 0.55
      ctx.lineWidth = (sel ? 1.8 : 1.3) / z
      ctx.beginPath()
      for (let i = 0; i < at.length; i += 4) {
        const x = at[i]
        const y = at[i + 1]
        const ex = Math.max(at[i + 2], 7 / z) + pad
        const ey = Math.max(at[i + 3], 7 / z) + pad
        const arm = Math.min(MARK.maxArm / z, Math.max(MARK.minArm / z, Math.min(ex, ey) * MARK.arm))
        for (const sx of [-1, 1])
          for (const sy of [-1, 1]) {
            ctx.moveTo(x + sx * (ex - arm), y + sy * ey)
            ctx.lineTo(x + sx * ex, y + sy * ey)
            ctx.lineTo(x + sx * ex, y + sy * (ey - arm))
          }
      }
      ctx.stroke()
      at.length = 0
    }
    ctx.globalAlpha = 1
    ctx.lineCap = 'butt'
  }

  /**
   * Weapon fire in flight (see FIRE). A bolt big enough on screen is its glow bitmap, turned the way
   * it flies with one setTransform (no save and restore per bolt); the small ones are tapered
   * slivers gathered by colour and filled together, a faint wide one in the side's colour under a
   * white core. Missiles are a warm sliver of exhaust and a bright head, all in two fills. An ion
   * shot stays a fat ball of charge with a short tail, and a spinal gun's shot keeps its lance.
   * The caller has set `lighter`.
   */
  private drawShots(ctx: CanvasRenderingContext2D, w: World, z: number, onScreen: (x: number, y: number, r?: number) => boolean) {
    const base = ctx.getTransform()
    const slivers = this.slivers
    let moved = false
    const sliver = (key: string, x: number, y: number, dx: number, dy: number, len: number, wide: number) => {
      let at = slivers.get(key)
      if (!at) slivers.set(key, (at = []))
      at.push(x, y, dx, dy, len, wide)
    }
    const minLen = FIRE.minLen / z
    const minWide = FIRE.minWide / z
    let sprites = 0
    for (const s of w.shots) {
      if (!onScreen(s.x, s.y, 80)) continue
      const col = FACTIONS[w.players[s.owner].faction].bolt
      const sp = Math.hypot(s.vx, s.vy) || 1
      const dx = s.vx / sp
      const dy = s.vy / sp
      if (s.kind === 'missile') {
        sliver(MISSILE_TRAIL, s.x, s.y, dx, dy, Math.max(40, minLen * 1.4), Math.max(minWide, 2.2))
        sliver(MISSILE_HEAD, s.x, s.y, dx, dy, Math.max(7, minLen * 0.3), Math.max(minWide, 1.8))
        continue
      }
      // A spinal gun's shot: a lance of light from its muzzle, fading fast, ahead of its bolt.
      const lancer = s.age < MECH.beamLife ? w.byId.get(s.from) : undefined
      if (lancer && spinalsOf(lancer.t).some((i) => lancer.t.hardpoints[i].weapon!.kind === s.kind)) {
        if (moved) ctx.setTransform(base)
        moved = false
        const k = 1 - s.age / MECH.beamLife
        ctx.lineCap = 'round'
        ctx.strokeStyle = col
        ctx.globalAlpha = 0.5 * k
        ctx.lineWidth = Math.max(3 / z, 10 * k)
        ctx.beginPath()
        ctx.moveTo(s.sx, s.sy)
        ctx.lineTo(s.x, s.y)
        ctx.stroke()
        ctx.globalAlpha = k
        ctx.strokeStyle = '#ffffff'
        ctx.lineWidth = Math.max(1.2 / z, 3 * k)
        ctx.stroke()
        ctx.globalAlpha = 1
        ctx.lineCap = 'butt'
      }
      // Ion: a fat, pale-blue ball of crackling charge with a short fading tail.
      if (s.kind === 'ion') {
        if (moved) ctx.setTransform(base)
        moved = false
        const r = Math.max(2 / z, 9)
        sliver(ION_TAIL, s.x, s.y, dx, dy, 34 + r, r * 0.7)
        const ion = glowSprite('ion', [[0, '#ffffff'], [0.35, 'rgba(170,235,255,0.95)'], [1, 'rgba(90,180,255,0)']])
        ctx.drawImage(ion, s.x - r * 1.6, s.y - r * 1.6, r * 3.2, r * 3.2)
        continue
      }
      const kind = s.kind === 'turbo' ? 'turbo' : s.kind === 'flak' ? 'flak' : 'laser'
      // Research shows: a ship whose guns have been upgraded fires a longer, fatter bolt (the same
      // one drawing, stretched: nothing more to paint).
      const heavy = s.up ? Math.min(UPGRADED.max, 1 + (s.up - 1) * UPGRADED.bolt) : 1
      const len = BOLTS[kind][0] * heavy
      const width = BOLTS[kind][1] * (1 + (heavy - 1) * 0.6)
      const tint = kind === 'flak' ? FLAK : col
      // Its glow's thickness on screen says which way it is drawn.
      const thick = width * 6
      if (thick * z >= this.boltPx && sprites < FIRE.maxSprites) {
        sprites++
        const L = Math.max(len * 1.3, thick * 2.2)
        const { a, b, c, d, e, f } = base
        ctx.setTransform(a * dx + c * dy, b * dx + d * dy, c * dx - a * dy, d * dx - b * dy, a * s.x + c * s.y + e, b * s.x + d * s.y + f)
        ctx.drawImage(boltSprite(tint), -L * BOLT_HEAD, -thick / 2, L, thick)
        moved = true
        continue
      }
      const l = Math.max(len, minLen)
      const wide = Math.max(minWide, width * 1.2)
      sliver(tint, s.x, s.y, dx, dy, l, wide)
      sliver(CORE, s.x, s.y, dx, dy, l * 0.75, wide * 0.4)
    }
    if (moved) ctx.setTransform(base)
    // Full: the next frame asks for a thicker glow before it spends a bitmap on a bolt, so the
    // thinnest go to slivers first; with room to spare it comes back down.
    this.boltPx = sprites >= FIRE.maxSprites ? Math.min(60, this.boltPx * 1.2) : Math.max(FIRE.spritePx, this.boltPx * 0.97)
    // The slivers: each a kite from a point at its tail to a blunt nose, a colour at a time, the
    // white cores last so they lie on top.
    for (const [key, at] of slivers) {
      if (!at.length || key === CORE) continue
      this.fillSlivers(ctx, key, at, key === MISSILE_TRAIL ? 0.4 : key === ION_TAIL ? 0.35 : key === MISSILE_HEAD ? 1 : 0.5)
    }
    const cores = slivers.get(CORE)
    if (cores?.length) this.fillSlivers(ctx, '#ffffff', cores, 1)
    ctx.globalAlpha = 1
  }

  /** One fill for a list of slivers (x, y, dx, dy, length, half-width each), emptied after. */
  private fillSlivers(ctx: CanvasRenderingContext2D, key: string, at: number[], alpha: number) {
    ctx.fillStyle = SLIVER_FILL[key] ?? key
    ctx.globalAlpha = alpha
    ctx.beginPath()
    for (let i = 0; i < at.length; i += 6) {
      const x = at[i]
      const y = at[i + 1]
      const dx = at[i + 2]
      const dy = at[i + 3]
      const len = at[i + 4]
      const hw = at[i + 5]
      ctx.moveTo(x - dx * len, y - dy * len)
      ctx.lineTo(x - dx * hw - dy * hw, y - dy * hw + dx * hw)
      ctx.lineTo(x + dx * hw, y + dy * hw)
      ctx.lineTo(x - dx * hw + dy * hw, y - dy * hw - dx * hw)
      ctx.closePath()
    }
    ctx.fill()
    at.length = 0
  }

  /**
   * Muzzle flashes, for every gun: while a shot is young (FIRE.muzzle seconds) its gun flashes where
   * it left the barrel, a burst thrown the way it went, in its side's colour (flak's and a
   * missile's in their own), sized by the weapon and never under a few pixels; none where it would
   * be a speck. One bitmap each, off the battle's own shots, so nothing is kept for them.
   */
  private drawMuzzles(ctx: CanvasRenderingContext2D, w: World, z: number, onScreen: (x: number, y: number, r?: number) => boolean) {
    const base = ctx.getTransform()
    let moved = false
    let flashes = 0
    for (const s of w.shots) {
      if (s.age >= FIRE.muzzle || !onScreen(s.sx, s.sy, 40)) continue
      const size = Math.max(FIRE.flash[s.kind], 5 / z)
      if (FIRE.flash[s.kind] * z < this.flashPx || flashes >= FIRE.maxFlashes) continue
      flashes++
      const k = 1 - s.age / FIRE.muzzle
      const sp = Math.hypot(s.vx, s.vy) || 1
      const dx = s.vx / sp
      const dy = s.vy / sp
      const col = s.kind === 'flak' ? FLAK : s.kind === 'missile' ? '#ffb060' : s.kind === 'ion' ? '#8fdcff' : FACTIONS[w.players[s.owner].faction].bolt
      const L = size * (0.7 + 0.5 * (1 - k))
      const { a, b, c, d, e, f } = base
      ctx.setTransform(a * dx + c * dy, b * dx + d * dy, c * dx - a * dy, d * dx - b * dy, a * s.sx + c * s.sy + e, b * s.sx + d * s.sy + f)
      ctx.globalAlpha = k
      ctx.drawImage(muzzleSprite(col), -L * 2 * MUZZLE_AT, -L, L * 2, L * 2)
      moved = true
    }
    if (moved) ctx.setTransform(base)
    ctx.globalAlpha = 1
    // (As for the bolts: full, the smallest guns' flashes go first.)
    this.flashPx = flashes >= FIRE.maxFlashes ? Math.min(30, this.flashPx * 1.2) : Math.max(FIRE.minFlash, this.flashPx * 0.97)
  }

  /**
   * Shields that were just hit (the units drawUnit listed in `shielded`): the cells of the shield
   * light up round where it was struck, a patch of hexagons just inside its edge, spreading a ring
   * further as it fades, with the stretch of the edge itself. All of one side's shields at one
   * stage of fading are one path and one stroke. Small on screen, only the edge.
   */
  private drawShields(ctx: CanvasRenderingContext2D, z: number) {
    const us = this.shielded
    if (!us.length) return
    ctx.globalCompositeOperation = 'lighter'
    ctx.lineJoin = 'round'
    const time = this.simTime
    for (let stage = 0; stage < SHIELD.alpha.length; stage++) {
      for (let i = 0; i < us.length; i++) {
        const glow = FACTIONS[us[i].t.faction].glow
        // Each colour once: the first unit of a colour draws all of that colour's at this stage.
        let seen = false
        for (let j = 0; j < i && !seen; j++) seen = FACTIONS[us[j].t.faction].glow === glow
        if (seen) continue
        let any = false
        for (let j = i; j < us.length; j++) {
          const u = us[j]
          if (FACTIONS[u.t.faction].glow !== glow) continue
          const t = (time - u.shieldHit) / SHIELD.time
          if (Math.min(SHIELD.alpha.length - 1, Math.floor(t * SHIELD.alpha.length)) !== stage) continue
          if (!any) {
            any = true
            ctx.beginPath()
          }
          this.shieldCells(ctx, u, t, z)
        }
        if (!any) continue
        ctx.strokeStyle = glow
        ctx.globalAlpha = SHIELD.alpha[stage]
        ctx.lineWidth = Math.max(1 / z, 1.4)
        ctx.stroke()
      }
    }
    ctx.globalAlpha = 1
    ctx.globalCompositeOperation = 'source-over'
  }

  /** The bubbles of the shield boosts in view (see BOOST). */
  private drawBoosts(ctx: CanvasRenderingContext2D, shown: Unit[], z: number) {
    const still = reducedMotion()
    ctx.globalCompositeOperation = 'lighter'
    for (const u of shown) {
      const b = this.boosts.get(u.id)
      if (!b) continue
      const [sw, sh] = dims(u.t)
      const age = this.simTime - b.at
      const rise = Math.min(1, age / BOOST.rise)
      const fall = b.end ? Math.min(1, (this.simTime - b.end) / BOOST.fall) : 0
      const charge = b.gain > 0 ? Math.max(0, b.left / b.gain) : 0
      const flare = 1 - rise
      // Snapping shut it comes in from outside; bursting it flies apart, running out it shrinks.
      const grow = still ? 1 : 1 + 0.35 * flare * flare + (b.burst ? 0.3 : -0.15) * fall
      // Fitted to the hull, so a line of long ships doesn't become one tangle of circles.
      const R = Math.max(sh * 0.58, 10 / z) * grow
      const side = Math.max(sw * 0.78, sh * 0.3, 8 / z) * grow
      const cos = Math.cos(u.a)
      const sin = Math.sin(u.a)
      const a = (0.45 + 0.4 * charge + 0.15 * flare) * Math.min(1, rise * 3) * (1 - fall)
      const glow = FACTIONS[u.t.faction].glow
      ctx.strokeStyle = ctx.fillStyle = glow
      ctx.beginPath()
      ctx.ellipse(u.x, u.y, R, side, u.a, 0, TAU)
      ctx.globalAlpha = a * (0.12 + 0.25 * flare)
      ctx.fill()
      // The shell, in arcs turning slowly: joined up while it holds, apart as it goes.
      const span = (TAU / BOOST.arcs) * (b.end ? 0.86 - 0.6 * fall : 0.86)
      const turn = still ? 0 : age * 0.5
      ctx.beginPath()
      for (let k = 0; k < BOOST.arcs; k++) {
        const from = turn + (k * TAU) / BOOST.arcs
        const px = Math.cos(from) * R
        const py = Math.sin(from) * side
        ctx.moveTo(u.x + px * cos - py * sin, u.y + px * sin + py * cos)
        ctx.ellipse(u.x, u.y, R, side, u.a, from, from + span)
      }
      ctx.globalAlpha = a * 0.3
      ctx.lineWidth = Math.max(5 / z, side * 0.09)
      ctx.stroke()
      ctx.globalAlpha = a
      ctx.lineWidth = Math.max(1.6 / z, side * 0.02)
      ctx.stroke()
    }
    ctx.globalAlpha = 1
    ctx.globalCompositeOperation = 'source-over'
  }

  /** One struck shield's lit edge and cells, added to the current path (see drawShields). `t`: how
   * far through its fade it is, 0 to 1. */
  private shieldCells(ctx: CanvasRenderingContext2D, u: Unit, t: number, z: number) {
    const [sw, sh] = dims(u.t)
    const minPx = u.t.tier === 'fighter' ? 9 : u.t.tier === 'gunship' ? 14 : 0
    const rx = Math.max(sw, sh) * 0.62 * Math.max(1, minPx / z / u.t.size)
    const ca = Math.cos(u.hitAngle)
    const sa = Math.sin(u.hitAngle)
    const spread = 0.45 + 0.5 * t
    ctx.moveTo(u.x + Math.cos(u.hitAngle - spread) * rx, u.y + Math.sin(u.hitAngle - spread) * rx)
    ctx.arc(u.x, u.y, rx, u.hitAngle - spread, u.hitAngle + spread)
    const h = Math.min(24, Math.max(rx * 0.13, 4 / z))
    if (h * z < 2.5 || rx * z < 12) return
    // Hexagons on a grid turned to face the hit, the middle one just inside the edge; those within
    // `rings` of it and inside the shield.
    const rings = t > 0.3 && rx * z > 45 ? 2 : 1
    const ox = u.x + ca * (rx - h * 1.05)
    const oy = u.y + sa * (rx - h * 1.05)
    const R2 = (rx - h * 0.35) ** 2
    for (let q = -rings; q <= rings; q++)
      for (let r = Math.max(-rings, -q - rings); r <= Math.min(rings, -q + rings); r++) {
        // (Grid x runs along the shield's edge, grid y inwards.)
        const gx = h * 1.732 * (q + r / 2)
        const gy = h * 1.5 * r
        const cx = ox - sa * gx - ca * gy
        const cy = oy + ca * gx - sa * gy
        if ((cx - u.x) ** 2 + (cy - u.y) ** 2 > R2) continue
        for (let k = 0; k < 6; k++) {
          const b = u.hitAngle + (k * Math.PI) / 3
          const px = cx + Math.cos(b) * h * 0.94
          const py = cy + Math.sin(b) * h * 0.94
          if (k) ctx.lineTo(px, py)
          else ctx.moveTo(px, py)
        }
        ctx.closePath()
      }
  }

  /**
   * Debris, over the smoke and under the fire: shards of plating (battlefx SHARDS) tumbling off, each
   * colour's in one path with one fill and, close up, one dark line round them; and a living ship's
   * wet drops, stretched the way they fly. Both shrink away at the end of their lives rather than
   * fade, so a colour needs no more than that one fill.
   */
  private drawShards(ctx: CanvasRenderingContext2D, z: number, onScreen: (x: number, y: number, r?: number) => boolean) {
    const groups = this.shardGroups
    let any = false
    for (const q of this.parts) {
      if ((q.kind !== 'debris' && q.kind !== 'glob') || !onScreen(q.x, q.y, q.size)) continue
      let g = groups.get(q.color)
      if (!g) groups.set(q.color, (g = []))
      g.push(q)
      any = true
    }
    if (!any) return
    const min = 1.1 / z
    const edged = z >= 0.45
    if (edged) {
      ctx.strokeStyle = SHARD_EDGE
      ctx.lineWidth = Math.max(0.7 / z, 0.6)
      ctx.lineJoin = 'round'
    }
    for (const [color, g] of groups) {
      if (!g.length) continue
      ctx.fillStyle = color
      ctx.beginPath()
      let plates = false
      for (const q of g) {
        const size = Math.max(min, q.size) * Math.min(1, q.life / 0.5)
        if (q.kind === 'glob') {
          const sp = Math.hypot(q.vx, q.vy)
          const a = Math.atan2(q.vy, q.vx)
          const rx = size * (1 + Math.min(1.6, sp / 80))
          ctx.moveTo(q.x + Math.cos(a) * rx, q.y + Math.sin(a) * rx)
          ctx.ellipse(q.x, q.y, rx, size, a, 0, TAU)
          continue
        }
        plates = true
        const pts = SHARDS[q.var % SHARDS.length]
        const c = Math.cos(q.rot) * size
        const s = Math.sin(q.rot) * size
        ctx.moveTo(q.x + pts[0] * c - pts[1] * s, q.y + pts[0] * s + pts[1] * c)
        for (let i = 2; i < pts.length; i += 2) ctx.lineTo(q.x + pts[i] * c - pts[i + 1] * s, q.y + pts[i] * s + pts[i + 1] * c)
        ctx.closePath()
      }
      ctx.fill()
      if (edged && plates) ctx.stroke()
      g.length = 0
    }
  }

  /**
   * Warships breaking up (see Dying): each hull where it died, as it was, jolting with every blast
   * and burnt black partway through, its guns where they last pointed; after the last blast it
   * fades out over the wreck fading in.
   */
  private drawDying(ctx: CanvasRenderingContext2D, zdpr: number, onScreen: (x: number, y: number, r?: number) => boolean) {
    for (const dy of this.dying) {
      if (!onScreen(dy.x, dy.y, dy.size)) continue
      const alpha = 1 - Math.max(0, (this.clock - dy.end) / XFADE)
      if (alpha <= 0) continue
      if (dy.st.scorch < 3 && this.clock - dy.born > (dy.end - dy.born) * 0.3) dy.st = { ...dy.st, scorch: 3 }
      const j = dy.size * 0.012 * Math.exp(-(this.clock - dy.jolt) * 10)
      const x = dy.x + Math.sin(this.clock * 71 + dy.u.id) * j
      const y = dy.y + Math.cos(this.clock * 59 + dy.u.id) * j
      drawHull(ctx, dy.m, x, y, dy.rot, dy.size, zdpr, dy.st, { alpha })
      if (dy.m.mounts.length) drawMounts(ctx, dy.m, x, y, dy.rot, dy.size, zdpr, dy.u.hps, (i) => this.aims.get(dy.u.id * 64 + i) ?? dy.rot, alpha)
    }
  }

  /** The flash of a ship dropping out of hyperspace: a white burst, a shockwave, a spray of sparks
   * thrown forward, and in an asteroid field shattered rock and fire. A Swarm ship out of its
   * wormhole throws a wet spray from its mouth instead, and a Confederacy one out of its rift a red
   * burst of sparks (their wormholes and rifts themselves: warpfx.ts). */
  private arrival(x: number, y: number, a: number, size: number, faction: FactionId, field: boolean) {
    const style = WARP_STYLE[faction]
    if (style === 'hyperspace') this.hyperspaceArrival(x, y, a, size, FACTIONS[faction].glow)
    else this.arrivalBurst(x, y, a, size, faction, style === 'rift')
    if (field) {
      for (let i = 0; i < 4; i++) this.pending.push({ at: this.clock + i * 0.08, x: x + (Math.random() - 0.5) * size * 0.6, y: y + (Math.random() - 0.5) * size * 0.6, size: size * 0.35, final: false, wk: RUBBLE })
      this.shards(x, y, size * 1.4, Math.min(18, size / 7), RUBBLE)
    }
  }

  /** Out of a wormhole (behind the ship: a ring and a spray of its engine colour thrown forward from
   * the mouth) or a rift (a red flash where it tore, and sparks flung out round it). */
  private arrivalBurst(x: number, y: number, a: number, size: number, f: FactionId, rift: boolean) {
    const dx = Math.cos(a)
    const dy = Math.sin(a)
    const back = rift ? 0.58 : 0.85
    const mx = x - dx * size * back
    const my = y - dy * size * back
    if (rift) {
      this.add({ kind: 'flash', x: mx, y: my, life: 0.3, size: size * 0.8, grow: size * 0.3, color: '#ff3418' })
      this.add({ kind: 'ring', x: mx, y: my, life: 0.5, size: size * 0.2, grow: size * 1.6, color: FACTIONS[f].bolt })
    } else this.add({ kind: 'ring', x: mx, y: my, life: 0.8, size: size * 0.3, grow: size * 1.8, color: FACTIONS[f].glow })
    const n = Math.round(12 + size / 14)
    for (let i = 0; i < n; i++) {
      const b = a + (Math.random() - 0.5) * (rift ? (Math.random() < 0.5 ? 1.2 : TAU) : 1.3)
      const v = (rift ? 160 : 70) + Math.random() * (rift ? 260 + size : 140 + size * 0.5)
      if (rift) this.add({ kind: 'spark', x: mx, y: my, vx: Math.cos(b) * v, vy: Math.sin(b) * v, life: 0.3 + Math.random() * 0.5, size: 1.4 + Math.random() * 1.6, color: Math.random() < 0.5 ? FACTIONS[f].bolt : '#ff3418' })
      else this.add({ kind: 'fire', x: mx, y: my, vx: Math.cos(b) * v, vy: Math.sin(b) * v, life: 0.35 + Math.random() * 0.4, size: 2 + Math.random() * 3 + size * 0.01, grow: 4, color: Math.random() < 0.6 ? PALETTES[f].engine : FACTIONS[f].glow })
    }
  }

  private hyperspaceArrival(x: number, y: number, a: number, size: number, glow: string) {
    // A flash where it drops out (the ship is still braking through it) and one thin ripple.
    this.add({ kind: 'flash', x: x - Math.cos(a) * size * 0.4, y: y - Math.sin(a) * size * 0.4, life: 0.32, size: size * 0.9, grow: size * 0.5, color: glow })
    this.add({ kind: 'ring', x, y, life: 0.6, size: size * 0.3, grow: size * 2, color: '#e8f6ff', var: 2 })
    const n = Math.round(14 + size / 12)
    for (let i = 0; i < n; i++) {
      // Most of the energy carries on the way the ship was going.
      const b = a + (Math.random() - 0.5) * (Math.random() < 0.7 ? 0.9 : Math.PI * 2)
      const v = 120 + Math.random() * (260 + size)
      this.add({ kind: 'spark', x, y, vx: Math.cos(b) * v, vy: Math.sin(b) * v, life: 0.3 + Math.random() * 0.5, size: 1.4 + Math.random() * 1.6, color: Math.random() < 0.5 ? '#ffffff' : glow })
    }
  }

  /**
   * The rings round one ship or structure (ours, or anyone's we can see). Pointing at one of its
   * guns (`hp`): that gun's ring alone, centred on the gun where it sits, at its range, since that
   * is where the battle fires it from (see ranges.ts). Otherwise one ring per kind of gun, centred on
   * the unit at the average reach of that kind's standing guns, in that gun's colour and dash,
   * labelled lightly with its name and reach at the ring's top, fanned out so close rings don't
   * print over each other; and its sensor range, fainter. `labels` off for a crowd of selected ships.
   */
  private drawRanges(ctx: CanvasRenderingContext2D, w: World, view: View, z: number, id: number, labels: boolean, hp = -1) {
    const u = w.byId.get(id)
    if (!u || u.dead || !u.seen[w.players[view.me].team] || u.owner === view.hideOwner) return
    ctx.lineWidth = 1.5 / z
    ctx.font = `${11 / z}px system-ui, sans-serif`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'bottom'
    const ring = (x: number, y: number, r: number, rgb: string, dash: number[], alpha: number, label: string, i: number) => {
      ctx.strokeStyle = `rgba(${rgb},${alpha})`
      ctx.setLineDash(dash.length ? dash.map((d) => d / z) : [])
      ctx.beginPath()
      ctx.arc(x, y, r, 0, TAU)
      ctx.stroke()
      if (!labels) return
      // Fanned along the top so rings close together keep their labels apart.
      const a = -Math.PI / 2 + (i % 2 ? 1 : -1) * Math.ceil(i / 2) * Math.min(0.5, 70 / z / r)
      ctx.fillStyle = `rgba(${rgb},${Math.min(1, alpha + 0.3)})`
      ctx.fillText(label, x + Math.cos(a) * r, y + Math.sin(a) * r - 3 / z)
    }
    const one = hp >= 0 ? moduleRing(u.t, hp, u.mods.range) : null
    if (one) {
      const at = hpPos(u, hp)
      const st = RANGE_STYLE[one.kind]
      // A gun that was shot out reaches nothing: its ring is drawn faint.
      ring(at.x, at.y, one.range, st.rgb, st.dash, u.hps[hp].hp > 0 ? 0.75 : 0.25, `${hpName(u.t.hardpoints[hp], u.t.faction)} #${hp + 1} · ${Math.round(one.range)}`, 0)
    } else {
      const rings = averageRings(u.t, (i) => u.hps[i].hp > 0, u.mods.range)
      ring(u.x, u.y, sensorOf(u), '200,215,240', [4, 8], 0.22, `Sensors ${Math.round(sensorOf(u))}`, rings.length)
      rings.forEach((g, i) => {
        const st = RANGE_STYLE[g.kind]
        ring(u.x, u.y, g.reach, st.rgb, st.dash, 0.55, `${st.name} ${g.n > 1 ? '· avg ' : ''}${Math.round(g.reach)}`, i)
      })
    }
    ctx.setLineDash([])
    ctx.textAlign = 'start'
    ctx.textBaseline = 'alphabetic'
  }

  /**
   * Ships on their way in from hyperspace. While the jump charges, light gathers where the ship will
   * be: a swirling glow, its outline flickering in, and streaks reaching out behind it along the way
   * it comes. Then it streaks in, stretched long, and snaps to a stop; a fading trail stays behind.
   * Sides with a look of their own (WARP_STYLE) are drawn by warpFx.
   */
  private drawWarps(ctx: CanvasRenderingContext2D, z: number) {
    const now = this.clock
    this.warps = this.warps.filter((v) => now < v.at + AFTER)
    if (!this.warps.length) return
    ctx.save()
    for (const v of this.warps) {
      if (WARP_STYLE[v.faction] !== 'hyperspace') {
        this.warpFx.warp(ctx, v, now, z)
        continue
      }
      const dx = Math.cos(v.a)
      const dy = Math.sin(v.a)
      const charge = Math.min(1, Math.max(0, (now - v.start) / Math.max(0.01, v.at - ARRIVE - v.start)))
      ctx.globalCompositeOperation = 'lighter'
      if (now < v.at) {
        // The gathering glow, pulsing faster as it builds.
        const pulse = 0.85 + 0.15 * Math.sin(now * (8 + charge * 22))
        const r = v.size * (0.25 + charge * 0.45) * pulse
        const g = ctx.createRadialGradient(v.x, v.y, 0, v.x, v.y, r)
        g.addColorStop(0, `rgba(255,255,255,${0.35 + charge * 0.5})`)
        g.addColorStop(0.3, v.glow)
        g.addColorStop(1, 'rgba(0,0,0,0)')
        ctx.globalAlpha = 0.35 + charge * 0.5
        ctx.fillStyle = g
        ctx.beginPath()
        ctx.arc(v.x, v.y, r, 0, TAU)
        ctx.fill()
        // Two broken rings turning against each other, closing in.
        ctx.strokeStyle = v.glow
        ctx.lineWidth = Math.max(1.2 / z, v.size * 0.012)
        for (const dir of [1, -1]) {
          const rr = v.size * (0.75 - charge * 0.25) * (dir > 0 ? 1 : 0.82)
          ctx.globalAlpha = charge * 0.7
          ctx.setLineDash([rr * 0.5, rr * 0.35])
          ctx.lineDashOffset = now * rr * 1.5 * dir
          ctx.beginPath()
          ctx.arc(v.x, v.y, rr, 0, TAU)
          ctx.stroke()
        }
        ctx.setLineDash([])
        // Its outline flickering into being.
        this.drawShip(ctx, v.unit, v.x, v.y, v.a + Math.PI / 2, v.size, z, (0.08 + charge * 0.22) * (0.6 + 0.4 * Math.random()))
        // Streaks of light reaching back along the way it comes.
        const len = v.size * (2 + charge * 7)
        for (let i = 0; i < 9; i++) {
          const side = ((i * 37) % 9) / 8 - 0.5
          const off = side * v.size * 0.8
          const ox = -dy * off
          const oy = dx * off
          const l = len * (0.4 + ((i * 53) % 7) / 10)
          const lg = ctx.createLinearGradient(v.x + ox, v.y + oy, v.x + ox - dx * l, v.y + oy - dy * l)
          lg.addColorStop(0, `rgba(230,245,255,${0.5 * charge})`)
          lg.addColorStop(1, 'rgba(0,0,0,0)')
          ctx.strokeStyle = lg
          ctx.globalAlpha = 1
          ctx.lineWidth = Math.max(1 / z, v.size * 0.01)
          ctx.beginPath()
          ctx.moveTo(v.x + ox, v.y + oy)
          ctx.lineTo(v.x + ox - dx * l, v.y + oy - dy * l)
          ctx.stroke()
        }
        // The streak in: the ship rushing in from far back, stretched long, braking hard. It is
        // still short of its mark and stretched when the battle has it (see arriveK): the ship
        // itself brakes the rest of the way.
        const t = now - (v.at - ARRIVE)
        if (t > 0) {
          const k = arriveK(t)
          const cx = v.x - dx * v.size * ARRIVE_BACK * k
          const cy = v.y - dy * v.size * ARRIVE_BACK * k
          this.drawShip(ctx, v.unit, cx, cy, v.a + Math.PI / 2, v.size, z, 0.9 * Math.min(1, (t / ARRIVE) * 4), arriveStretch(k))
          // The bright wake it pulls behind it.
          const wl = ctx.createLinearGradient(cx, cy, cx - dx * v.size * 12, cy - dy * v.size * 12)
          wl.addColorStop(0, 'rgba(255,255,255,0.95)')
          wl.addColorStop(0.15, v.glow)
          wl.addColorStop(1, 'rgba(0,0,0,0)')
          ctx.strokeStyle = wl
          ctx.lineWidth = Math.max(2 / z, v.size * 0.07)
          ctx.globalAlpha = 1
          ctx.beginPath()
          ctx.moveTo(cx, cy)
          ctx.lineTo(cx - dx * v.size * 12, cy - dy * v.size * 12)
          ctx.stroke()
        }
      } else {
        // After: the wake fading behind it, and a glare across the spot.
        const q = (now - v.at) / AFTER
        const fade = (1 - q) ** 2
        const wl = ctx.createLinearGradient(v.x, v.y, v.x - dx * v.size * 10, v.y - dy * v.size * 10)
        wl.addColorStop(0, `rgba(255,255,255,${0.6 * fade})`)
        wl.addColorStop(0.2, v.glow)
        wl.addColorStop(1, 'rgba(0,0,0,0)')
        ctx.strokeStyle = wl
        ctx.globalAlpha = fade
        ctx.lineWidth = Math.max(1.5 / z, v.size * 0.05 * (1 - q * 0.5))
        ctx.beginPath()
        ctx.moveTo(v.x - dx * v.size * 0.3, v.y - dy * v.size * 0.3)
        ctx.lineTo(v.x - dx * v.size * 10, v.y - dy * v.size * 10)
        ctx.stroke()
        const glare = v.size * (1.6 + q * 1.4)
        const gg = ctx.createLinearGradient(v.x + dy * glare, v.y - dx * glare, v.x - dy * glare, v.y + dx * glare)
        gg.addColorStop(0, 'rgba(0,0,0,0)')
        gg.addColorStop(0.5, `rgba(235,248,255,${0.8 * fade})`)
        gg.addColorStop(1, 'rgba(0,0,0,0)')
        ctx.strokeStyle = gg
        ctx.lineWidth = Math.max(1 / z, v.size * 0.02)
        ctx.beginPath()
        ctx.moveTo(v.x + dy * glare, v.y - dx * glare)
        ctx.lineTo(v.x - dy * glare, v.y + dx * glare)
        ctx.stroke()
      }
    }
    ctx.restore()
  }

  /** A living hull growing back (sim.ts regrow: out of the fight and short of its hull): a soft glow
   * pulsing over it in its side's colours. One glow sprite, drawn additively. */
  private drawRegrow(ctx: CanvasRenderingContext2D, u: Unit, w: World, size: number) {
    const g = regrowOf(u)
    if (!g || u.hull >= hullCap(u) || calm(w, u) < g.delay || building(u)) return
    const pulse = 0.5 + 0.5 * Math.sin(this.clock * 3 + u.id)
    const r = size * 0.62
    ctx.globalCompositeOperation = 'lighter'
    ctx.globalAlpha = 0.16 + 0.16 * pulse
    ctx.drawImage(regrowGlow(u.t.faction), u.x - r, u.y - r, r * 2, r * 2)
    ctx.globalAlpha = 1
    ctx.globalCompositeOperation = 'source-over'
  }

  /** A spinal gun gathering charge before it fires: light growing at its muzzle as its reload runs
   * out, while it has a target. (The shot itself is the lance drawn with the bolts.) */
  private drawSpinalCharge(ctx: CanvasRenderingContext2D, u: Unit, z: number) {
    for (const g of u.guns) {
      if (g.hp < 0 || !g.target || !g.w.spinal || u.hps[g.hp]?.hp <= 0) continue
      const full = g.w.cooldown * u.mods.cooldown
      const k = 1 - Math.max(0, g.cd) / Math.max(0.01, full)
      if (k < MECH.chargeFrom) continue
      const c = (k - MECH.chargeFrom) / (1 - MECH.chargeFrom)
      const h = u.t.hardpoints[g.hp]
      const p = hpPos(u, g.hp)
      // At the muzzle: ahead of the mount along the keel.
      const ahead = (h.s ?? 0.05) * u.t.size * 0.6
      const x = p.x + Math.cos(u.a) * ahead
      const y = p.y + Math.sin(u.a) * ahead
      const r = Math.max(3 / z, (h.s ?? 0.05) * u.t.size * (0.25 + 0.55 * c)) * (0.9 + 0.1 * Math.sin(this.clock * 30))
      ctx.globalCompositeOperation = 'lighter'
      ctx.globalAlpha = 0.35 + 0.6 * c
      ctx.drawImage(chargeGlow(u.t.faction), x - r, y - r, r * 2, r * 2)
      ctx.globalAlpha = 1
      ctx.globalCompositeOperation = 'source-over'
    }
  }

  /**
   * Fire-control auras (sim.ts fireControl): a slowly turning dashed ring at the aura's reach in its
   * side's bolt colour, faint; while the ship is selected or hovered, or seen close up, thin lines
   * from it to what the ships in its reach are firing on, each ringed.
   */
  private drawAuras(ctx: CanvasRenderingContext2D, w: World, view: View, z: number, onScreen: (x: number, y: number, r?: number) => boolean) {
    const team = w.players[view.me].team
    for (const u of w.units) {
      if (!u.t.fireControl || u.dead || u.site || building(u) || !u.seen[team] || u.owner === view.hideOwner) continue
      const a = auraOf(u)!
      if (!onScreen(u.x, u.y, a.radius)) continue
      ctx.save()
      ctx.strokeStyle = FACTIONS[u.t.faction].bolt
      ctx.globalAlpha = 0.22
      ctx.lineWidth = Math.max(1.5 / z, 2.5)
      ctx.setLineDash([a.radius * 0.08, a.radius * 0.05])
      ctx.lineDashOffset = -this.clock * a.radius * 0.03
      ctx.beginPath()
      ctx.arc(u.x, u.y, a.radius, 0, TAU)
      ctx.stroke()
      ctx.setLineDash([])
      if (view.selected.has(u.id) || view.hover === u.id || z >= 0.6) {
        // What its ships are firing on, each once.
        const on = new Set<number>()
        ctx.globalAlpha = 0.35
        ctx.lineWidth = Math.max(1 / z, 1.5)
        ctx.setLineDash([8 / z, 6 / z])
        ctx.beginPath()
        near(w, u.x, u.y, a.radius, (o) => {
          if (o.owner !== u.owner || on.size >= MECH.lines) return
          for (const g of o.guns) {
            if (!g.target || on.has(g.target) || on.size >= MECH.lines) continue
            const e = w.byId.get(g.target)
            if (!e || e.dead || !e.seen[team]) continue
            on.add(g.target)
            ctx.moveTo(u.x, u.y)
            ctx.lineTo(e.x, e.y)
          }
        })
        ctx.stroke()
        ctx.setLineDash([])
        for (const id of on) {
          const e = w.byId.get(id)!
          ctx.beginPath()
          ctx.arc(e.x, e.y, Math.max(8 / z, radius(e.t) * 0.7), 0, TAU)
          ctx.stroke()
        }
      }
      ctx.restore()
    }
  }

  /**
   * Shield projectors (sim.ts shieldAura): a faint ring at the aura's reach in its side's glow
   * colour, and a shimmering link from the projector to each ship of ours in reach whose shields it
   * is speeding (at most MECH.links). Nothing while its projectors are all shot off.
   */
  private drawProjectors(ctx: CanvasRenderingContext2D, w: World, view: View, z: number, onScreen: (x: number, y: number, r?: number) => boolean) {
    const team = w.players[view.me].team
    for (const u of w.units) {
      if (!u.t.shieldAura || !projecting(u) || !u.seen[team] || u.owner === view.hideOwner) continue
      const a = shieldAuraOf(u)!
      if (!onScreen(u.x, u.y, a.radius)) continue
      ctx.save()
      ctx.strokeStyle = FACTIONS[u.t.faction].glow
      ctx.globalAlpha = 0.12
      ctx.lineWidth = Math.max(1 / z, 2)
      ctx.beginPath()
      ctx.arc(u.x, u.y, a.radius, 0, TAU)
      ctx.stroke()
      // The links, to ships whose shields are down some (what it is working on), shimmering.
      ctx.globalCompositeOperation = 'lighter'
      ctx.lineCap = 'round'
      let n = 0
      near(w, u.x, u.y, a.radius, (o) => {
        if (o === u || n >= MECH.links || foes(w, o.owner, u.owner) || o.launch || !o.seen[team] || o.t.tier === 'fighter') return
        const max = shieldMax(o)
        if (max <= 0 || o.shield >= max) return
        n++
        const k = 0.5 + 0.5 * Math.sin(this.clock * 5 + o.id * 1.7)
        ctx.globalAlpha = 0.12 + 0.16 * k
        ctx.lineWidth = Math.max(1.5 / z, 3 + 2 * k)
        ctx.beginPath()
        ctx.moveTo(u.x, u.y)
        ctx.lineTo(o.x, o.y)
        ctx.stroke()
        // A faint shell round the ship it feeds.
        ctx.globalAlpha = 0.1 + 0.12 * k
        ctx.lineWidth = Math.max(1 / z, 1.6)
        ctx.beginPath()
        ctx.arc(o.x, o.y, radius(o.t) * 0.85, 0, TAU)
        ctx.stroke()
      })
      ctx.restore()
    }
  }

  /**
   * Drain auras (sim.ts drain): a tendril from the drain ship to each enemy it bit this tick (its
   * `drained`, at most MECH.tendrils), wavering, with a bead of light running back along it; and heal
   * sparks rising off our damaged ships in its reach, a few every MECH.sparkEvery seconds.
   */
  private drawDrains(ctx: CanvasRenderingContext2D, w: World, z: number, team: number, onScreen: (x: number, y: number, r?: number) => boolean, dt: number) {
    this.sparkT -= dt
    const sparks = this.sparkT <= 0
    if (sparks) this.sparkT = MECH.sparkEvery
    for (const u of w.units) {
      if (!u.t.drain || u.dead || u.site || building(u) || u.launch || !u.seen[team]) continue
      const d = drainOf(u)!
      if (!onScreen(u.x, u.y, d.radius)) continue
      const col = FACTIONS[u.t.faction].bolt
      const heal = PALETTES[u.t.faction].engine
      let n = 0
      ctx.save()
      ctx.globalCompositeOperation = 'lighter'
      ctx.lineCap = 'round'
      near(w, u.x, u.y, d.radius, (e) => {
        if (e === u) return
        if (foes(w, e.owner, u.owner)) {
          if (n >= MECH.tendrils || !u.drained?.includes(e.id) || !e.seen[team]) return
          n++
          // A wavering curve: its middle swung to one side and back.
          const dx = e.x - u.x
          const dy = e.y - u.y
          const sw = Math.sin(this.clock * 4 + e.id) * 0.18
          const cx = (u.x + e.x) / 2 - dy * sw
          const cy = (u.y + e.y) / 2 + dx * sw
          ctx.strokeStyle = col
          ctx.globalAlpha = 0.28
          ctx.lineWidth = Math.max(2 / z, 5)
          ctx.beginPath()
          ctx.moveTo(u.x, u.y)
          ctx.quadraticCurveTo(cx, cy, e.x, e.y)
          ctx.stroke()
          ctx.globalAlpha = 0.6
          ctx.lineWidth = Math.max(1 / z, 1.6)
          ctx.stroke()
          // A bead of what it drained, running back to the ship.
          const t = 1 - ((this.clock * 0.9 + e.id * 0.37) % 1)
          const bx = (1 - t) * (1 - t) * u.x + 2 * (1 - t) * t * cx + t * t * e.x
          const by = (1 - t) * (1 - t) * u.y + 2 * (1 - t) * t * cy + t * t * e.y
          const r = Math.max(2.5 / z, 6)
          ctx.globalAlpha = 0.9
          ctx.drawImage(hotGlow('#ffffff', 0.3, col), bx - r, by - r, r * 2, r * 2)
        } else if (sparks && isShip(e.t) && e.hull < hullCap(e) && e.seen[team]) {
          // Heal sparks rising off a damaged ally it mends.
          for (let i = 0; i < 2; i++) {
            const a = Math.random() * TAU
            const rr = radius(e.t) * 0.5 * Math.random()
            this.add({ kind: 'spark', x: e.x + Math.cos(a) * rr, y: e.y + Math.sin(a) * rr, vx: (Math.random() - 0.5) * 20, vy: -30 - Math.random() * 30, life: 0.5 + Math.random() * 0.3, size: 1.6, color: heal })
          }
        }
      })
      ctx.restore()
    }
  }

  /** A warship charging its drive to retreat (drawRetreatCharge: the same drawing the Codex uses). */
  private drawCharge(ctx: CanvasRenderingContext2D, u: Unit, z: number) {
    const total = RETREAT_TIME[u.t.tier] ?? 10
    const k = Math.min(1, Math.max(0, 1 - u.retreat / total))
    drawRetreatCharge(ctx, this.warpFx, u.id, u.t.faction, u.x, u.y, u.a, u.t.size, k, this.clock, z, FACTIONS[u.t.faction].glow)
  }

  /** Ships jumping out: stretched long and gone ahead in a streak, a wake fading behind them (or into
   * their side's wormhole or rift, warpFx). */
  private drawDeparts(ctx: CanvasRenderingContext2D, z: number) {
    const now = this.clock
    this.departs = this.departs.filter((v) => now < v.start + AFTER)
    if (!this.departs.length) return
    ctx.save()
    ctx.globalCompositeOperation = 'lighter'
    for (const v of this.departs) drawRetreatDepart(ctx, this.warpFx, v, now, z, drawJumpShip)
    ctx.restore()
  }

  /**
   * The fog grid (F2): the map cut into cells, each shaded by whether our team can see its middle,
   * the cells out of sight hatched, and a bright stepped line along the edge between the two, so
   * it's plain where sight ends. Cells grow as the camera pulls back.
   */
  private drawFogGrid(ctx: CanvasRenderingContext2D, w: World, cam: Camera, vw: number, vh: number, me: Owner) {
    const z = cam.zoom
    const cell = [100, 200, 400, 800].find((c) => c * z >= 26) ?? 800
    const x0 = Math.max(0, Math.floor((cam.x - vw / 2 / z) / cell))
    const y0 = Math.max(0, Math.floor((cam.y - vh / 2 / z) / cell))
    const x1 = Math.min(Math.ceil(w.w / cell), Math.ceil((cam.x + vw / 2 / z) / cell))
    const y1 = Math.min(Math.ceil(w.h / cell), Math.ceil((cam.y + vh / 2 / z) / cell))
    const cols = x1 - x0
    const rows = y1 - y0
    if (cols <= 0 || rows <= 0 || cols * rows > 20000) return
    const team = w.players[me].team
    const eyes = eyesOf(w, team).map((e) => ({ x: e.x, y: e.y, r2: e.r ** 2 }))
    const seen = new Uint8Array(cols * rows)
    for (let j = 0; j < rows; j++)
      for (let i = 0; i < cols; i++) {
        const cx = (x0 + i + 0.5) * cell
        const cy = (y0 + j + 0.5) * cell
        seen[j * cols + i] = eyes.some((e) => (e.x - cx) ** 2 + (e.y - cy) ** 2 < e.r2) ? 1 : 0
      }
    const sx = (x: number) => (x - cam.x) * z + vw / 2
    const sy = (y: number) => (y - cam.y) * z + vh / 2
    const px = cell * z
    ctx.save()
    // Out of sight: darker, with a faint hatch.
    ctx.fillStyle = 'rgba(255,80,60,0.07)'
    ctx.strokeStyle = 'rgba(255,110,90,0.12)'
    ctx.lineWidth = 1
    for (let j = 0; j < rows; j++)
      for (let i = 0; i < cols; i++) {
        if (seen[j * cols + i]) continue
        const x = sx((x0 + i) * cell)
        const y = sy((y0 + j) * cell)
        ctx.fillRect(x, y, px, px)
        ctx.beginPath()
        for (let d = 8; d < px * 2; d += 12) {
          ctx.moveTo(x + Math.max(0, d - px), y + Math.min(px, d))
          ctx.lineTo(x + Math.min(px, d), y + Math.max(0, d - px))
        }
        ctx.stroke()
      }
    // The grid itself, faint.
    ctx.strokeStyle = 'rgba(160,200,255,0.12)'
    ctx.beginPath()
    for (let i = 0; i <= cols; i++) {
      ctx.moveTo(Math.round(sx((x0 + i) * cell)) + 0.5, sy(y0 * cell))
      ctx.lineTo(Math.round(sx((x0 + i) * cell)) + 0.5, sy(y1 * cell))
    }
    for (let j = 0; j <= rows; j++) {
      ctx.moveTo(sx(x0 * cell), Math.round(sy((y0 + j) * cell)) + 0.5)
      ctx.lineTo(sx(x1 * cell), Math.round(sy((y0 + j) * cell)) + 0.5)
    }
    ctx.stroke()
    // Where sight ends: every cell edge between a seen cell and an unseen one.
    ctx.strokeStyle = 'rgba(125,240,255,0.85)'
    ctx.lineWidth = 2
    ctx.beginPath()
    for (let j = 0; j < rows; j++)
      for (let i = 0; i < cols; i++) {
        const v = seen[j * cols + i]
        if (i + 1 < cols && seen[j * cols + i + 1] !== v) {
          const x = sx((x0 + i + 1) * cell)
          ctx.moveTo(x, sy((y0 + j) * cell))
          ctx.lineTo(x, sy((y0 + j + 1) * cell))
        }
        if (j + 1 < rows && seen[(j + 1) * cols + i] !== v) {
          const y = sy((y0 + j + 1) * cell)
          ctx.moveTo(sx((x0 + i) * cell), y)
          ctx.lineTo(sx((x0 + i + 1) * cell), y)
        }
      }
    ctx.stroke()
    ctx.restore()
  }

  /** A ship being dragged from the reserve: its ghost where it would arrive, ringed green where it
   * can, red where it can't (with why), amber over an asteroid field. */
  private drawWarpGhost(ctx: CanvasRenderingContext2D, g: NonNullable<View['warpGhost']>, z: number) {
    const col = !g.ok ? '#ff5a50' : g.field ? '#ffaa5a' : '#7dffa0'
    const r = g.size * 0.6
    ctx.save()
    ctx.fillStyle = !g.ok ? 'rgba(255,90,80,0.08)' : g.field ? 'rgba(255,170,90,0.1)' : 'rgba(125,255,160,0.08)'
    ctx.strokeStyle = col
    ctx.lineWidth = 2 / z
    ctx.setLineDash([10 / z, 7 / z])
    ctx.lineDashOffset = -this.clock * 30 / z
    ctx.beginPath()
    ctx.arc(g.x, g.y, r, 0, TAU)
    ctx.fill()
    ctx.stroke()
    ctx.setLineDash([])
    // Which way it will face.
    ctx.beginPath()
    ctx.moveTo(g.x + Math.cos(g.a) * r, g.y + Math.sin(g.a) * r)
    ctx.lineTo(g.x + Math.cos(g.a) * (r + 22 / z), g.y + Math.sin(g.a) * (r + 22 / z))
    ctx.stroke()
    ctx.restore()
    // The ghost knows its ship by its look's name.
    const t = unitForSprite(g.sprite)
    if (t) this.drawShip(ctx, t.id, g.x, g.y, g.a + Math.PI / 2, g.size, z, g.ok ? 0.55 : 0.3)
    const label = !g.ok ? g.why : g.field ? `Asteroid field: arrives badly damaged` : null
    if (label) {
      ctx.save()
      ctx.font = `600 ${12 / z}px system-ui, sans-serif`
      ctx.textAlign = 'center'
      ctx.fillStyle = 'rgba(6,10,22,0.85)'
      const tw = ctx.measureText(label).width + 14 / z
      ctx.fillRect(g.x - tw / 2, g.y + r + 8 / z, tw, 20 / z)
      ctx.fillStyle = col
      ctx.textBaseline = 'middle'
      ctx.fillText(label, g.x, g.y + r + 18 / z)
      ctx.restore()
    }
  }

  /**
   * A yard going up. Until engineers start on it, a blueprint: the whole structure faint, its
   * outline dashed. Then its frame fills in from the stern: the part that's built drawn solid, and
   * over what's still to come the structure's own frame (every plate's outline) with scaffolding,
   * uprights, girders and braces, clipped to its shape, and a welding line along the front of the
   * work that throws sparks while engineers are at it.
   */
  private drawSite(ctx: CanvasRenderingContext2D, u: Unit, w: World, m: Model | null, size: number, z: number) {
    const t = u.t
    const zdpr = z * canvasDpr()
    const rot = u.a + Math.PI / 2
    const [sw, sh] = dims(t)
    const planned = !u.site!.started
    const progress = Math.max(0, Math.min(1, 1 - u.building / t.build))
    const rgb = FACTIONS[t.faction].work
    if (m) drawHull(ctx, m, u.x, u.y, rot, size, zdpr, FRESH, { alpha: planned ? 0.3 : 0.12 })
    ctx.save()
    ctx.translate(u.x, u.y)
    ctx.rotate(rot)
    ctx.strokeStyle = `rgba(${rgb},${planned ? 0.8 : 0.35})`
    ctx.lineWidth = 1.5 / z
    ctx.setLineDash([9 / z, 6 / z])
    ctx.lineDashOffset = (-this.clock * 20) / z
    ctx.strokeRect(-sw / 2, -sh / 2, sw, sh)
    ctx.setLineDash([])
    if (!planned) {
      const cut = sh / 2 - progress * sh
      ctx.save()
      ctx.beginPath()
      ctx.rect(-sw, cut, sw * 2, sh * 1.5)
      ctx.clip()
      if (m) drawHull(ctx, m, 0, 0, 0, size, zdpr, hullState(m, u, t.tier), { lightRot: rot })
      ctx.restore()
      // What's still to come: the structure's frame, and scaffolding over it, both clipped to its
      // shape (the model's own silhouette) and to the part not built yet.
      ctx.save()
      ctx.beginPath()
      ctx.rect(-sw, -sh, sw * 2, cut + sh)
      ctx.clip()
      if (m) {
        const k = size / m.long
        const o = outlineOf(m)
        ctx.scale(k, k)
        ctx.clip(o.solid)
        ctx.strokeStyle = `rgba(${rgb},0.55)`
        ctx.lineWidth = 1.1 / z / k
        ctx.stroke(o.frame)
        ctx.scale(1 / k, 1 / k)
      }
      const cols = 6
      const rows = 10
      ctx.beginPath()
      for (let i = 0; i <= cols; i++) {
        const x = -sw / 2 + (sw * i) / cols
        ctx.moveTo(x, -sh / 2)
        ctx.lineTo(x, cut)
      }
      for (let j = 0; j < rows; j++) {
        const y0 = -sh / 2 + (sh * j) / rows
        if (y0 >= cut) break
        const y1 = Math.min(cut, y0 + sh / rows)
        ctx.moveTo(-sw / 2, y0)
        ctx.lineTo(sw / 2, y0)
        for (let i = 0; i < cols; i++) {
          const x0 = -sw / 2 + (sw * i) / cols
          const x1 = x0 + sw / cols
          if ((i + j) % 2) {
            ctx.moveTo(x0, y0)
            ctx.lineTo(x1, y1)
          } else {
            ctx.moveTo(x1, y0)
            ctx.lineTo(x0, y1)
          }
        }
      }
      ctx.strokeStyle = `rgba(${rgb},${m ? 0.3 : 0.5})`
      ctx.lineWidth = 1 / z
      ctx.stroke()
      ctx.restore()
      // The welding front.
      const welding = w.units.some((e) => !e.dead && isEngineer(e.t) && e.mending.includes(u.id))
      const flick = welding ? 0.65 + 0.35 * Math.sin(this.clock * 23 + u.id) : 0.35
      ctx.strokeStyle = `rgba(255,224,150,${flick})`
      ctx.lineWidth = Math.max(1 / z, 3)
      ctx.beginPath()
      ctx.moveTo(-sw / 2, cut)
      ctx.lineTo(sw / 2, cut)
      ctx.stroke()
      ctx.restore()
      // Sparks off it, while they'd be more than a speck.
      if (welding && Math.random() < 0.5 && z >= 0.25) {
        const f = Math.random() - 0.5
        const c = Math.cos(rot)
        const s = Math.sin(rot)
        const px = u.x + c * f * sw - s * cut
        const py = u.y + s * f * sw + c * cut
        for (let i = 0; i < 3; i++) {
          const b = Math.random() * TAU
          const v = 40 + Math.random() * 110
          this.add({ kind: 'spark', x: px, y: py, vx: Math.cos(b) * v, vy: Math.sin(b) * v, life: 0.25 + Math.random() * 0.3, size: 1.4, color: '#ffd27a' })
        }
      }
    } else ctx.restore()
    if (planned && z > 0.12) {
      ctx.save()
      ctx.font = `600 ${12 / z}px system-ui, sans-serif`
      ctx.textAlign = 'center'
      ctx.fillStyle = `rgba(${rgb},0.9)`
      ctx.fillText('Awaiting engineers', u.x, u.y + Math.max(sw, sh) * 0.55 + 16 / z)
      ctx.restore()
    }
  }

  /**
   * The ship a yard is building, taking shape in its berth: its frame (every plate's outline) in the
   * yard's working light, filled in solid from the stern as the work goes on. Drawn over the yard's
   * hull and under its crane, nose to the yard's mouth, shrunk to fit if the berth is short for it.
   */
  private drawBerth(ctx: CanvasRenderingContext2D, u: Unit, ym: Model, z: number, alpha: number) {
    const q = u.yq?.[0]
    const b = YARD_BERTHS[u.t.id]
    // (Not while the ship before it still sits in the berth, about to fly out.)
    if (!q || !b || building(u) || this.launchingFrom.has(u.id)) return
    const st = UNIT[q.unit]
    const m = modelFor(st)
    if (!m) return
    const ky = u.t.size / ym.long
    const [w0, h0] = dims(st)
    const fit = Math.min(1, ((b.y1 - b.y0) * ky * 0.9) / h0, (b.hw * 2 * ky * 1.15) / w0)
    const size = st.size * fit
    const k = size / m.long
    const rot = u.a + Math.PI / 2
    const cy = ((b.y0 + b.y1) / 2) * ky
    const x = u.x - Math.sin(rot) * cy
    const y = u.y + Math.cos(rot) * cy
    const progress = Math.max(0, Math.min(1, 1 - q.left / Math.max(0.001, q.total)))
    const zdpr = z * canvasDpr()
    const rgb = FACTIONS[u.t.faction].work
    ctx.save()
    ctx.translate(x, y)
    ctx.rotate(rot)
    ctx.globalAlpha *= alpha
    const half = (m.h / 2) * k
    ctx.save()
    ctx.beginPath()
    ctx.rect(-size, half - progress * half * 2, size * 2, size * 2)
    ctx.clip()
    drawHull(ctx, m, 0, 0, 0, size, zdpr, FRESH, { alpha: 0.85, lightRot: rot })
    ctx.restore()
    ctx.scale(k, k)
    ctx.strokeStyle = `rgba(${rgb},0.5)`
    ctx.lineWidth = 1 / z / k
    ctx.stroke(outlineOf(m).frame)
    ctx.restore()
  }

  /**
   * Engineers at work: each craft at its job fires a welding beam from its nose at a spot on the
   * structure, a bright core in a soft glow (blue-white for the Republic, orange for the droids),
   * with a flickering flash where it hits. The spot wanders over the hull on the side facing the
   * craft (on a site going up, along the welding front), so it reads as welding. Sized in world
   * units, so it shrinks with the ships as the camera pulls back (the core never thinner than a
   * pixel; the glow, the flash and its star of sparks left out once they'd be a few pixels). Drawn
   * over the ships with fixed colours and a glow sprite: nothing made per frame but the paths.
   */
  private drawWelds(ctx: CanvasRenderingContext2D, w: World, z: number, team: number, onScreen: (x: number, y: number, r?: number) => boolean, hide?: number) {
    let on = false
    const px = 1 / z
    for (const u of w.units) {
      if (u.dead || !u.mending.length || !isEngineer(u.t) || !u.seen[team] || u.owner === hide || !onScreen(u.x, u.y, 400)) continue
      const o = w.byId.get(u.mending[0])
      if (!o || o.dead) continue
      if (!on) {
        on = true
        ctx.save()
        ctx.globalCompositeOperation = 'lighter'
        ctx.lineCap = 'round'
      }
      const look = WELD.side[u.t.faction]
      // Where it hits, in the structure's own frame (x across it, y along it, nose up): on a site the
      // welding front, else a spot that wanders over the side facing the craft.
      const [sw, sh] = dims(o.t)
      const rot = o.a + Math.PI / 2
      const c = Math.cos(rot)
      const s = Math.sin(rot)
      const t = this.clock
      // The craft in that frame, scaled to the hull's half-size.
      const dx = u.x - o.x
      const dy = u.y - o.y
      const cx = Math.max(-1, Math.min(1, (dx * c + dy * s) / (sw / 2)))
      const cy = Math.max(-1, Math.min(1, (-dx * s + dy * c) / (sh / 2)))
      let lx: number
      let ly: number
      if (o.site && o.building > 0) {
        lx = (cx * 0.3 + Math.sin(t * 0.9 + u.id * 1.7) * 0.14) * sw
        ly = sh / 2 - (1 - o.building / o.t.build) * sh
      } else {
        lx = (cx * 0.3 + Math.sin(t * 0.8 + u.id * 2.1) * 0.12) * sw
        ly = (cy * 0.3 + Math.sin(t * 0.63 + u.id * 1.3) * 0.12) * sh
      }
      const hx = o.x + lx * c - ly * s
      const hy = o.y + lx * s + ly * c
      const nose = u.t.size * 0.45
      const nx = u.x + Math.cos(u.a) * nose
      const ny = u.y + Math.sin(u.a) * nose
      const flick = 0.7 + 0.3 * Math.sin(t * 37 + u.id * 3.1)
      this.beam(ctx, nx, ny, hx, hy, look, WELD.engineer, flick, px, z, u.id)
    }
    if (on) ctx.restore()
  }

  /**
   * One welding beam from (x0, y0) to where it hits (x1, y1), in world units (`size`): a soft glow
   * round a bright core, never thinner than a pixel (`px`), and where it hits a flash (a glow sprite)
   * with a little turning star of sparks, both left out once they'd be under a few pixels on screen.
   * Fixed colours, faded with globalAlpha: nothing is made per frame but the paths.
   */
  private beam(ctx: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number, look: WeldLook, size: WeldSize, flick: number, px: number, z: number, seed: number) {
    const a0 = ctx.globalAlpha
    if (size.glow * z >= 1.5) {
      ctx.strokeStyle = look.glow
      ctx.globalAlpha = a0 * 0.28 * flick
      ctx.lineWidth = size.glow
      ctx.beginPath()
      ctx.moveTo(x0, y0)
      ctx.lineTo(x1, y1)
      ctx.stroke()
    }
    ctx.strokeStyle = look.core
    ctx.globalAlpha = a0 * 0.9 * flick
    ctx.lineWidth = Math.max(px, size.core)
    ctx.beginPath()
    ctx.moveTo(x0, y0)
    ctx.lineTo(x1, y1)
    ctx.stroke()
    const r = size.flash * (0.75 + 0.35 * flick)
    if (r * z >= WELD.minFlashPx) {
      ctx.globalAlpha = a0 * 0.9 * flick
      const g = glowSprite(look.key, look.stops)
      ctx.drawImage(g, x1 - r * 1.8, y1 - r * 1.8, r * 3.6, r * 3.6)
      if (r * z >= WELD.minSparkPx) {
        const t = this.clock
        const a = t * 9 + seed
        ctx.strokeStyle = look.core
        ctx.globalAlpha = a0 * 0.85 * flick
        ctx.lineWidth = Math.max(px, size.core * 0.7)
        ctx.beginPath()
        for (let k = 0; k < 4; k++) {
          const b = a + (k * Math.PI) / 2
          const l = r * (1.4 + 1.2 * Math.abs(Math.sin(t * 23 + k + seed)))
          ctx.moveTo(x1 + Math.cos(b) * r * 0.5, y1 + Math.sin(b) * r * 0.5)
          ctx.lineTo(x1 + Math.cos(b) * l, y1 + Math.sin(b) * l)
        }
        ctx.stroke()
      }
    }
    ctx.globalAlpha = a0
  }

  /**
   * A yard at work: its gantry cranes (the droids' ring frames) weld the ship in its berth with small
   * green beams, from the gantries either side of the welding front down onto it, a flash and a few
   * green sparks where they hit. The same cheap beams as the engineers' (see beam), in world units.
   */
  private drawYardWelds(ctx: CanvasRenderingContext2D, w: World, z: number, team: number, onScreen: (x: number, y: number, r?: number) => boolean, hide?: number) {
    let on = false
    const px = 1 / z
    for (const y of w.units) {
      if (y.dead || y.t.tier !== 'yard' || y.site || building(y) || !y.yq?.length || !y.seen[team] || y.owner === hide || !onScreen(y.x, y.y, y.t.size)) continue
      // Hidden while the ship before it still sits in the berth on its way out.
      if (this.launchingFrom.has(y.id)) continue
      const b = YARD_BERTHS[y.t.id]
      const gantries = YARD_GANTRIES[y.t.id]
      const q = y.yq[0]
      const st = UNIT[q.unit]
      const m = st && modelFor(st)
      if (!b || !gantries || !m) continue
      if (!on) {
        on = true
        ctx.save()
        ctx.globalCompositeOperation = 'lighter'
        ctx.lineCap = 'round'
      }
      const ky = y.t.size / 100
      const [w0, h0] = dims(st)
      const fit = Math.min(1, ((b.y1 - b.y0) * ky * 0.9) / h0, (b.hw * 2 * ky * 1.15) / w0)
      const rot = y.a + Math.PI / 2
      const c = Math.cos(rot)
      const s = Math.sin(rot)
      const progress = Math.max(0, Math.min(1, 1 - q.left / Math.max(0.001, q.total)))
      // The welding front, in the yard's units along the berth (stern to mouth as it goes).
      const half = (h0 * fit) / 2 / ky
      const mid = (b.y0 + b.y1) / 2
      const front = mid + half - progress * half * 2
      const t = this.clock
      // The two gantries nearest the front, one beam from each, from alternate sides.
      let g1 = gantries[0]
      let g2 = gantries[1] ?? gantries[0]
      for (const g of gantries) {
        if (Math.abs(g - front) < Math.abs(g1 - front)) {
          g2 = g1
          g1 = g
        } else if (g !== g1 && Math.abs(g - front) < Math.abs(g2 - front)) g2 = g
      }
      const shipHalfW = (w0 * fit) / 2 / ky
      for (let i = 0; i < 2; i++) {
        const gy = i ? g2 : g1
        const side = (i + Math.floor(t * 0.7 + y.id)) % 2 ? 1 : -1
        const gx = side * b.hw * 0.86
        const wob = Math.sin(t * (1.3 + i * 0.4) + y.id * 1.9 + i * 2.1)
        const hxL = side * shipHalfW * (0.15 + 0.3 * Math.abs(wob))
        const hyL = front + wob * 1.5
        const x0 = y.x + (gx * c - gy * s) * ky
        const y0 = y.y + (gx * s + gy * c) * ky
        const x1 = y.x + (hxL * c - hyL * s) * ky
        const y1 = y.y + (hxL * s + hyL * c) * ky
        const flick = 0.65 + 0.35 * Math.sin(t * 31 + y.id * 2.3 + i * 1.7)
        this.beam(ctx, x0, y0, x1, y1, WELD.yard, WELD.gantry, flick, px, z, y.id + i * 7)
        // A few sparks off the hit, while they'd show.
        if (WELD.gantry.flash * z >= WELD.minSparkPx && Math.random() < 0.18) {
          const a = Math.random() * TAU
          const v = 30 + Math.random() * 70
          this.add({ kind: 'spark', x: x1, y: y1, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 0.2 + Math.random() * 0.25, size: 1, color: '#9dffb8' })
        }
      }
    }
    if (on) ctx.restore()
  }

  /**
   * New ships on their way out (sim.ts Launch): the yard's docking lights at its mouth (the hangar
   * door's for the station) blink while one spools up and slides out. Glow sprites in world units,
   * at least a couple of pixels, faded with globalAlpha.
   */
  private drawLaunches(ctx: CanvasRenderingContext2D, w: World, z: number, team: number, onScreen: (x: number, y: number, r?: number) => boolean, hide?: number) {
    let on = false
    for (const u of w.units) {
      const L = u.launch
      if (!L || u.dead || !u.seen[team] || u.owner === hide) continue
      const from = w.byId.get(L.from)
      if (!from || from.dead || !onScreen(L.x0, L.y0, from.t.size)) continue
      if (!on) {
        on = true
        ctx.save()
        ctx.globalCompositeOperation = 'lighter'
      }
      const ca = Math.cos(L.a)
      const sa = Math.sin(L.a)
      // The two lights either side of the way out: at a yard's mouth, or past the hangar door.
      let mx: number, my: number, half: number
      if (from.t.tier === 'yard') {
        const b = YARD_BERTHS[from.t.id]
        const ky = from.t.size / 100
        mx = from.x + ca * -(b?.y0 ?? -45) * ky
        my = from.y + sa * -(b?.y0 ?? -45) * ky
        half = (b?.hw ?? 15) * ky
      } else {
        mx = L.x0
        my = L.y0
        half = Math.max(radius(u.t), 14)
      }
      const t = this.clock
      const blink = Math.sin(t * 10 + u.id) > 0 ? 1 : 0.25
      const r = Math.max(2.5 / z, half * 0.16)
      const g = glowSprite(LAUNCH_LIGHT.key, LAUNCH_LIGHT.stops)
      for (const side of [-1, 1]) {
        const lx = mx - sa * half * side
        const ly = my + ca * half * side
        // The near pair blinks with the far pair a beat behind, so the lights run outwards.
        for (let j = 0; j < 2; j++) {
          ctx.globalAlpha = (j ? 1.25 - blink : blink) * 0.9
          const ox = lx + ca * j * r * 3
          const oy = ly + sa * j * r * 3
          ctx.drawImage(g, ox - r, oy - r, r * 2, r * 2)
        }
      }
    }
    if (on) ctx.restore()
  }

  /**
   * A rush-launched ship's parts not yet installed: a square frame of girders on each one's socket,
   * cross-braced, in its side's working light, a work lamp blinking on a corner. The same style as a
   * yard going up (drawSite): unfinished, not wrecked, so no smoke and no fire.
   */
  private drawScaffolds(ctx: CanvasRenderingContext2D, u: Unit, m: Model, size: number, z: number) {
    const rgb = FACTIONS[u.t.faction].work
    const k = size / m.long
    const rot = u.a + Math.PI / 2
    for (const i of u.rush!.parts) {
      const mt = m.mounts[i]
      if (!mt) continue
      const p = hpPos(u, i)
      const r = Math.max(mt.r * k * 1.05, 3 / z)
      ctx.save()
      ctx.translate(p.x, p.y)
      ctx.rotate(rot)
      ctx.fillStyle = 'rgba(8,12,24,0.55)'
      ctx.fillRect(-r, -r, r * 2, r * 2)
      ctx.beginPath()
      // The frame, two uprights and two girders across inside it, and the braces.
      ctx.rect(-r, -r, r * 2, r * 2)
      for (const f of [-1 / 3, 1 / 3]) {
        ctx.moveTo(f * r * 2, -r)
        ctx.lineTo(f * r * 2, r)
        ctx.moveTo(-r, f * r * 2)
        ctx.lineTo(r, f * r * 2)
      }
      ctx.moveTo(-r, -r)
      ctx.lineTo(r, r)
      ctx.moveTo(r, -r)
      ctx.lineTo(-r, r)
      ctx.strokeStyle = `rgba(${rgb},0.85)`
      ctx.lineWidth = Math.max(0.8 / z, r * 0.07)
      ctx.stroke()
      if (Math.sin(this.clock * 5 + i * 1.7 + u.id) > 0.2) {
        ctx.fillStyle = '#ffd27a'
        const l = Math.max(1.4 / z, r * 0.14)
        ctx.fillRect(r - l, -r, l, l)
      }
      ctx.restore()
    }
  }

  /** A yard being placed: its ghost where it would go, the slipway's mouth marked, green where it can
   * go and red (with why) where it can't, and what it costs. */
  private drawPlace(ctx: CanvasRenderingContext2D, g: NonNullable<View['place']>, z: number) {
    const zdpr = z * canvasDpr()
    const col = g.ok ? '#7dffa0' : '#ff5a50'
    const rot = g.a + Math.PI / 2
    // A defense station shows the room it grows into (its last level's footprint), and has no mouth.
    const fort = !!g.t.orbital
    const [sw, sh] = dims(fort ? orbitalType(g.t.faction, ORBITAL_TOP, []) : g.t)
    const m = modelFor(g.t)
    if (m) drawHull(ctx, m, g.x, g.y, rot, g.t.size, zdpr, FRESH, { alpha: g.ok ? 0.6 : 0.3 })
    ctx.save()
    ctx.translate(g.x, g.y)
    ctx.rotate(rot)
    ctx.fillStyle = g.ok ? 'rgba(125,255,160,0.1)' : 'rgba(255,90,80,0.12)'
    ctx.strokeStyle = col
    ctx.lineWidth = 2 / z
    ctx.fillRect(-sw / 2, -sh / 2, sw, sh)
    ctx.strokeRect(-sw / 2, -sh / 2, sw, sh)
    // The slipway's mouth: where its ships come out.
    if (!fort) {
      ctx.beginPath()
      ctx.moveTo(-14 / z, -sh / 2 - 6 / z)
      ctx.lineTo(0, -sh / 2 - 22 / z)
      ctx.lineTo(14 / z, -sh / 2 - 6 / z)
      ctx.stroke()
    }
    ctx.restore()
    const label = g.ok ? `${g.rebuild ? 'Rebuild' : g.t.name}: ${g.cost} credits` : (g.why ?? '')
    ctx.save()
    ctx.font = `600 ${12 / z}px system-ui, sans-serif`
    ctx.textAlign = 'center'
    const tw = ctx.measureText(label).width + 14 / z
    // Under the ghost, or over it near the bottom of the screen; kept on the screen with 8 px to
    // spare (and below the top bar), as the HUD's floating things are (fit.ts).
    const v = this.seen
    const gap = 8 / z
    const ext = Math.max(sw, sh) * 0.55
    let ly = g.y + ext + 10 / z
    if (ly + 20 / z > v.b - gap) ly = g.y - ext - 30 / z
    ly = Math.max(v.t + 56 / z, Math.min(v.b - gap - 20 / z, ly))
    const lx = tw + 2 * gap > v.r - v.l ? g.x : Math.max(v.l + gap + tw / 2, Math.min(v.r - gap - tw / 2, g.x))
    ctx.fillStyle = 'rgba(6,10,22,0.85)'
    ctx.fillRect(lx - tw / 2, ly, tw, 20 / z)
    ctx.fillStyle = col
    ctx.textBaseline = 'middle'
    ctx.fillText(label, lx, ly + 10 / z)
    ctx.restore()
  }

  /** Ruined yards: the burnt-out hull where each one fell, broken across in three and sagged apart,
   * for its owner to rebuild (labelled with the price for them). Everyone else sees one once their
   * ships have it in sight. */
  private drawRuins(ctx: CanvasRenderingContext2D, w: World, view: View, z: number, zdpr: number, onScreen: (x: number, y: number, r?: number) => boolean) {
    const team = w.players[view.me].team
    for (const r of w.ruins ?? []) {
      const t = UNIT[r.unit]
      if (!t || !onScreen(r.x, r.y, t.size)) continue
      const ours = w.players[r.owner].team === team
      if (!ours && !canSee(w, team, r.x, r.y)) continue
      const m = modelFor(t)
      const rot = r.a + Math.PI / 2
      if (m) {
        const st = wreckState(m, r.id)
        const k = t.size / m.long
        const c = Math.cos(rot)
        const s = Math.sin(rot)
        breakPieces(m, 'pieces', hash(r.id, 0x5e1d) % 1000).forEach((p, i) => {
          // Each piece pushed a little out from the middle and turned a touch, as it settled.
          const rr = seeded(hash(r.id, i, 0x2a7))
          const l = Math.hypot(p.cx, p.cy) || 1
          const push = m.long * (0.04 + rr() * 0.03)
          const lx = (p.cx + (p.cx / l) * push) * k
          const ly = (p.cy + (p.cy / l) * push) * k
          drawPiece(ctx, m, p, `ruin${r.id}.${i}`, st, r.x + lx * c - ly * s, r.y + lx * s + ly * c, rot + (rr() - 0.5) * 0.16, t.size, zdpr, 0.92)
        })
      }
      if (r.owner === view.me && z > 0.15) {
        ctx.save()
        ctx.font = `600 ${12 / z}px system-ui, sans-serif`
        ctx.textAlign = 'center'
        ctx.fillStyle = 'rgba(255,200,110,0.85)'
        ctx.fillText(`Ruined yard: engineers rebuild it for ${Math.round(t.cost * REBUILD)}`, r.x, r.y + t.size * 0.6 + 14 / z)
        ctx.restore()
      }
    }
  }

  /**
   * Where a gun points: at what it shoots, eased round towards it; with nothing to shoot, the crew
   * scans, slowly sweeping to and fro, each gun on its own rhythm (a station's or platform's guns
   * look all round, a ship's keep roughly ahead). A wrecked gun stays where it last pointed. Called
   * once per gun per frame.
   */
  private kick = () => this.kicked
  private aim(u: Unit, i: number, w: World) {
    const t = u.t
    const ahead = u.a + Math.PI / 2
    const p = hpPos(u, i)
    const dead = u.hps[i].hp <= 0
    const key = u.id * 64 + i
    const g = dead ? undefined : u.guns.find((x) => x.hp === i)
    const e = g?.target ? w.byId.get(g.target) : undefined
    const fixed = !isShip(t)
    const seed = (u.id * 13 + i * 7) % 17
    const sweep = this.clock * (0.18 + (seed % 5) * 0.03) + seed
    const scan = fixed ? ahead + Math.sin(sweep) * Math.PI + Math.sin(sweep * 0.37) * 0.8 : ahead + Math.sin(sweep) * 0.9
    const want = e && !e.dead && Math.hypot(e.x - p.x, e.y - p.y) < g!.w.range * 1.3 ? Math.atan2(e.y - p.y, e.x - p.x) + Math.PI / 2 : scan
    const cur = this.aims.get(key) ?? want
    const d = ((want - cur + Math.PI * 3) % (Math.PI * 2)) - Math.PI
    const rot = dead ? cur : cur + d * 0.12
    this.aims.set(key, rot)
    // Thrown back by its own shot: the youngest shot of this unit's that left from where the gun is
    // (the battle doesn't say which gun fired; the ship has moved a little since).
    let kick = 0
    const fresh = dead ? undefined : this.fresh.get(u.id)
    if (fresh?.length) {
      const slack = (10 + u.v * FIRE.recoil) ** 2
      for (const s of fresh) {
        if ((s.sx - p.x) ** 2 + (s.sy - p.y) ** 2 > slack) continue
        const k = 1 - s.age / FIRE.recoil
        if (k > kick) kick = k
      }
    }
    this.kicked = kick * kick
    return rot
  }

  /**
   * A ship over a bigger hull drawn before it casts a faint shadow on it: its own silhouette, soft,
   * dark only, offset away from the light (which comes from the top left of the screen, as the models
   * are lit), fading in over the first part of the way in from the hull's edge so it doesn't pop. One
   * cached bitmap per model and one drawImage per ship that is over something, drawn with its hull
   * (see drawHull's `shadow`). `hulls` are the ones drawn so far, lowest first: only those drawn
   * lower than this ship count. Null when it's over none.
   */
  private shadowOver(u: Unit, hulls: Unit[], z: number): Shadow | null {
    const t = u.t
    if (u.retreat > 0) return null
    const rank = TIER_ORDER[t.tier]
    const minPx = t.tier === 'fighter' ? 9 : t.tier === 'gunship' ? 14 : 0
    const size = Math.max(t.size, minPx / z)
    const r = radius(t) * (size / t.size)
    // Offset down and to the right, more for a bigger ship (it flies higher over the hull).
    const off = 5 + size * 0.12
    const sx = u.x + off
    const sy = u.y + off
    let best = 0
    for (const h of hulls) {
      if (TIER_ORDER[h.t.tier] >= rank) break
      const [hw, hh] = dims(h.t)
      const dx = sx - h.x
      const dy = sy - h.y
      if (dx * dx + dy * dy > (hw + hh) * (hw + hh) * 0.25) continue
      const c = Math.cos(h.a)
      const sn = Math.sin(h.a)
      const fwd = dx * c + dy * sn
      const side = dy * c - dx * sn
      // How far in from the edge of the hull's box (its corners trimmed off a little).
      const depth = Math.min(hh * 0.45 - Math.abs(fwd), hw * 0.42 - Math.abs(side))
      if (depth > 0) best = Math.max(best, Math.min(1, depth / (r + 6)))
    }
    if (best <= 0.02) return null
    const sh = this.shadow
    sh.dx = off
    sh.dy = off
    sh.alpha = (t.tier === 'fighter' ? 0.45 : 0.6) * best
    return sh
  }

  /**
   * The strike craft's team rings (see drawUnit), all at once: one path and one stroke per colour
   * rather than one each, since a battle has a great many of them. The same ellipses, under the
   * craft and over the bigger hulls, as when each was drawn with its craft.
   */
  private fighterRings(ctx: CanvasRenderingContext2D, w: World, view: View, z: number, shown: Unit[]) {
    ctx.globalAlpha = 0.35
    ctx.lineWidth = Math.max(1 / z, 1.2)
    let from = shown.length
    while (from > 0 && shown[from - 1].t.tier === 'fighter') from--
    // Each colour once: the first craft of a colour draws all of that colour's.
    for (let i = from; i < shown.length; i++) {
      const rel = relColor(w, view.me, shown[i].owner)
      let seen = false
      for (let j = from; j < i && !seen; j++) seen = relColor(w, view.me, shown[j].owner) === rel
      if (seen) continue
      ctx.strokeStyle = rel
      ctx.beginPath()
      for (let j = i; j < shown.length; j++) {
        const u = shown[j]
        if (view.selected.has(u.id) || view.hover === u.id || relColor(w, view.me, u.owner) !== rel) continue
        const size = Math.max(u.t.size, 9 / z)
        const [sw, sh] = dims(u.t)
        const rr = Math.max(sw, sh) * 0.5 * (size / u.t.size) + 2 / z
        ctx.moveTo(u.x + rr, u.y)
        ctx.ellipse(u.x, u.y, rr, rr * 0.92, 0, 0, Math.PI * 2)
      }
      ctx.stroke()
    }
    ctx.globalAlpha = 1
  }

  private drawUnit(ctx: CanvasRenderingContext2D, u: Unit, w: World, z: number, view: View, shadow: Shadow | null = null) {
    const t = u.t
    const fac = FACTIONS[t.faction]
    // Small craft keep a minimum size on screen when zoomed far out, so fleets stay readable.
    const minPx = t.tier === 'fighter' ? 9 : t.tier === 'gunship' ? 14 : 0
    const size = Math.max(t.size, minPx / z)
    const k = size / t.size
    const [sw, sh] = dims(t)
    const sel = view.selected.has(u.id)
    const hov = view.hover === u.id
    const rel = relColor(w, view.me, u.owner)
    const m = modelFor(t)
    // Worked out this frame already while keeping up with the models (see trackModels).
    const tr = m ? this.tracked.get(u.id) : undefined
    const st: HullState | null = m ? (tr && tr.u === u && tr.m === m ? tr.st : hullState(m, u, t.tier)) : null
    const lit = m && st ? liveEngines(m, st) : null

    // Just out of hyperspace and still braking into place (see SETTLE): drawn short of its mark and
    // stretched along its heading, easing out of both.
    const arrived = this.settling.size ? this.settling.get(u.id) : undefined
    const braking = arrived === undefined ? 0 : arriveK(ARRIVE + this.clock - arrived)
    if (arrived !== undefined && !braking) this.settling.delete(u.id)

    // Engine glow, stronger at speed.
    if (t.engines.length && isShip(t) && !braking) {
      ctx.globalCompositeOperation = 'lighter'
      // A new ship spooling up in its berth: the engines light up as it gets ready to go.
      const spool = u.launch ? Math.min(1, Math.max(0, u.launch.t / Math.max(0.01, u.launch.spool))) : 0
      const thrust = Math.max(0.35 + 0.65 * Math.min(1, u.v / Math.max(1, t.speed)), u.launch ? 0.15 + 0.85 * spool : 0)
      const flick = u.launch && spool < 1 ? 0.6 + Math.random() * 0.4 : 0.85 + Math.random() * 0.15
      const near = enginesNear(t)
      // A model's engines burn in its own palette's colour (the droid navy's blue-white).
      const glow = engineGlow(m ? PALETTES[m.faction].engine : fac.glow)
      for (let ei = 0; ei < t.engines.length; ei++) {
        // An engine pod blown off the model takes its glow with it.
        if (lit && !lit[ei]) continue
        // A glow belongs to the nearest engine hardpoint and goes dark with it.
        if (near[ei] >= 0 && u.hps[near[ei]].hp <= 0) continue
        const [gx, gy] = t.engines[ei]
        const p = shipPoint(u, gx, gy)
        const ex = u.x + (p.x - u.x) * k
        const ey = u.y + (p.y - u.y) * k
        // Research shows: engines that drive it faster burn bigger.
        const r = Math.max(4 / z, size * (t.tier === 'fighter' ? 0.35 : 0.07)) * thrust * flick * Math.min(UPGRADED.max, 1 + (u.mods.speed - 1) * UPGRADED.engine)
        ctx.drawImage(glow, ex - r, ey - r, r * 2, r * 2)
      }
      ctx.globalCompositeOperation = 'source-over'
    }

    // Team ring: a faint ellipse in the relative colour, so allies and enemies of the same faction
    // can be told apart. (Strike craft have theirs drawn together, see fighterRings.)
    if (view.rings && !sel && !hov && t.tier !== 'fighter') {
      ctx.strokeStyle = rel
      ctx.globalAlpha = 0.28
      ctx.lineWidth = Math.max(1 / z, 1.2)
      ctx.beginPath()
      const rr = Math.max(sw, sh) * 0.5 * k + 2 / z
      ctx.ellipse(u.x, u.y, rr, rr * 0.92, 0, 0, Math.PI * 2)
      ctx.stroke()
      ctx.globalAlpha = 1
    }

    // Strike craft flying together, seen from afar: one bracket and one bar for the lot (drawMarks).
    const group = t.tier === 'fighter' && z < MARK.squadZoom ? u.squad || (t.kind === 'wing' && u.parent ? -u.parent : 0) : 0
    let squad: Squad | undefined
    if (group) {
      const r = Math.max(sw, sh) * 0.5 * k
      squad = this.squads.get(group)
      if (!squad) this.squads.set(group, (squad = { x0: 0, y0: 0, x1: 0, y1: 0, hull: 0, hullMax: 0, shield: 0, full: 0, cap: 0, sel: false, hov: false, bars: false, rel, seen: 0, us: [], own: [] }))
      if (squad.seen !== this.frame) {
        squad.seen = this.frame
        squad.x0 = squad.y0 = Infinity
        squad.x1 = squad.y1 = -Infinity
        squad.hull = squad.hullMax = squad.shield = squad.full = squad.cap = 0
        squad.sel = squad.hov = squad.bars = false
        squad.rel = rel
        squad.us.length = squad.own.length = 0
      }
      squad.us.push(u)
      squad.own.push((sel ? 1 : 0) | (hov ? 2 : 0))
      squad.x0 = Math.min(squad.x0, u.x - r)
      squad.y0 = Math.min(squad.y0, u.y - r)
      squad.x1 = Math.max(squad.x1, u.x + r)
      squad.y1 = Math.max(squad.y1, u.y + r)
      squad.hull += u.hull
      squad.hullMax += u.hullMax
      if (t.shield) {
        squad.shield += u.shield
        squad.full += shieldFull(u)
        squad.cap += shieldMax(u)
      }
      squad.sel ||= sel
      squad.hov ||= hov
    } else if (sel || hov) {
      // Its bracket: the box its hull fills as it is turned, a little inside its corners (hulls taper).
      const ca = Math.abs(Math.cos(u.a))
      const sa = Math.abs(Math.sin(u.a))
      this.bracket(rel, sel, u.x, u.y, (ca * sh + sa * sw) * 0.46 * k, (sa * sh + ca * sw) * 0.46 * k)
    }

    // A defense wing craft far from its station fights at a fraction of its strength: drawn faded.
    const alpha = building(u) ? 0.55 : t.kind === 'wing' && !atHome(w, u) ? 0.45 : 1
    if (u.site) this.drawSite(ctx, u, w, m, size, z)
    else if (m && st) {
      const zdpr = z * canvasDpr()
      if (braking) {
        const [across, along] = arriveStretch(braking)
        const back = size * ARRIVE_BACK * braking
        ctx.save()
        ctx.translate(u.x - Math.cos(u.a) * back, u.y - Math.sin(u.a) * back)
        ctx.rotate(u.a)
        ctx.scale(along, across)
        ctx.rotate(-u.a)
        ctx.translate(-u.x, -u.y)
      }
      drawHull(ctx, m, u.x, u.y, u.a + Math.PI / 2, size, zdpr, st, { alpha, shadow: braking ? null : shadow })
      if (t.tier === 'yard') this.drawBerth(ctx, u, m, z, alpha)
      if (m.mounts.length) drawMounts(ctx, m, u.x, u.y, u.a + Math.PI / 2, size, zdpr, u.hps, (i) => this.aim(u, i, w), alpha, u.rush?.parts, this.kick)
      if (braking) ctx.restore()
      if (u.rush) this.drawScaffolds(ctx, u, m, size, z)
    }
    if (t.regrow && !u.site) this.drawRegrow(ctx, u, w, size)
    if (u.guns.length && spinalsOf(t).length && size * z >= MECH.minPx) this.drawSpinalCharge(ctx, u, z)
    if (u.retreat > 0) this.drawCharge(ctx, u, z)
    // An expansion going up on its socket: a scaffold ring turning round it, filling as it's built.
    const job = u.xq?.[0]
    if (job && (u.owner === view.me || u.seen[w.players[view.me].team])) {
      const x = MODULE[job.id]
      const g = x.on === 'station' ? STATION_SOCKETS[x.socket] : (x.on === 'cyard' ? CYARD_SOCKETS : YARD_SOCKETS)[t.faction][x.socket]
      const p = shipPoint(u, g[0], g[1])
      const r = x.s * t.size * 0.62
      const done = 1 - job.left / job.total
      ctx.save()
      ctx.strokeStyle = 'rgba(255,200,110,0.7)'
      ctx.lineWidth = 1.5 / z
      ctx.setLineDash([6 / z, 5 / z])
      ctx.lineDashOffset = (-this.clock * 18) / z
      ctx.beginPath()
      ctx.arc(p.x, p.y, r, 0, TAU)
      ctx.stroke()
      ctx.setLineDash([])
      ctx.strokeStyle = '#ffc86e'
      ctx.lineWidth = 3 / z
      ctx.beginPath()
      ctx.arc(p.x, p.y, r + 4 / z, -Math.PI / 2, -Math.PI / 2 + done * TAU)
      ctx.stroke()
      ctx.restore()
    }

    // A shield just hit: its cells light up where it was struck (all drawn together, see drawShields).
    if (w.time - u.shieldHit < SHIELD.time && u.shield > 0) this.shielded.push(u)

    // Construction ring.
    if (building(u)) {
      ctx.strokeStyle = '#7dffa0'
      ctx.lineWidth = 4 / z
      ctx.beginPath()
      ctx.arc(u.x, u.y, t.size * 0.62, -Math.PI / 2, -Math.PI / 2 + (1 - u.building / t.build) * Math.PI * 2)
      ctx.stroke()
    }

    // Hardpoint markers on selected or hovered warships, once they're big enough to read: a dark
    // disc with the part's icon, ringed in its colour as far round as its health goes, centred on
    // the part.
    if ((hov || (sel && (view.selected.size === 1 || z >= MARK.hpZoom || t.size * z >= this.viewMax * MARK.hpFill))) && u.hps.length && t.size * z > 90) {
      t.hardpoints.forEach((h, i) => {
        const p = hpPos(u, i)
        const st = u.hps[i]
        const hi = hov && view.hoverHp === i
        const r = Math.max(9 / z, t.size * 0.032) * (hi ? 1.25 : 1)
        // A rush-launched ship's part not yet installed: amber and dashed, not wrecked.
        const unbuilt = !!u.rush?.parts.includes(i)
        ctx.fillStyle = unbuilt ? 'rgba(40,26,6,0.8)' : st.hp <= 0 ? 'rgba(60,8,8,0.8)' : 'rgba(6,10,22,0.78)'
        ctx.beginPath()
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2)
        ctx.fill()
        // The icon: drawn on its 24-unit grid, scaled to fit inside the disc.
        ctx.save()
        ctx.translate(p.x, p.y)
        const k2 = (r * 1.25) / 24
        ctx.scale(k2, k2)
        ctx.translate(-12, -12)
        ctx.strokeStyle = unbuilt ? 'rgba(255,200,120,0.75)' : st.hp <= 0 ? 'rgba(255,120,110,0.7)' : 'rgba(235,242,255,0.92)'
        ctx.lineWidth = 2.2
        ctx.lineCap = 'round'
        ctx.lineJoin = 'round'
        ctx.stroke(iconPath(h.kind))
        ctx.restore()
        ctx.lineWidth = (hi ? 2.6 : 1.8) / z
        if (unbuilt) {
          ctx.strokeStyle = 'rgba(255,200,120,0.85)'
          ctx.setLineDash([4 / z, 3 / z])
          ctx.beginPath()
          ctx.arc(p.x, p.y, r, 0, Math.PI * 2)
          ctx.stroke()
          ctx.setLineDash([])
          return
        }
        if (st.hp <= 0) {
          ctx.strokeStyle = 'rgba(255,80,70,0.9)'
          ctx.beginPath()
          ctx.moveTo(p.x - r * 0.75, p.y - r * 0.75)
          ctx.lineTo(p.x + r * 0.75, p.y + r * 0.75)
          ctx.stroke()
          return
        }
        ctx.strokeStyle = 'rgba(255,255,255,0.15)'
        ctx.beginPath()
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2)
        ctx.stroke()
        ctx.strokeStyle = HP_COLOR[h.kind]
        ctx.beginPath()
        ctx.arc(p.x, p.y, r, -Math.PI / 2, -Math.PI / 2 + (st.hp / st.max) * Math.PI * 2)
        ctx.stroke()
      })
    }

    // Health and shield bars: selected and hovered ships, plus recently hit ones (or every one).
    const barsOn = (sel || hov || (view.bars === 'always' ? isShip(t) || u.hull < u.hullMax : view.bars === 'damaged' && w.time - u.lastHit < 3)) && !(t.tier === 'fighter' && !sel && !hov && z < 0.6)
    if (squad) {
      squad.bars ||= barsOn
      if (barsOn) squad.own[squad.own.length - 1] |= 4
    } else if (barsOn) this.unitBar(ctx, u, z)
  }

  /** One unit's own bars, over it: hull, shields under it, and its rank's chevrons beside them. */
  private unitBar(ctx: CanvasRenderingContext2D, u: Unit, z: number) {
    const t = u.t
    const minPx = t.tier === 'fighter' ? 9 : t.tier === 'gunship' ? 14 : 0
    const k = Math.max(1, minPx / z / t.size)
    const [sw, sh] = dims(t)
    const bw = Math.max(26 / z, Math.min(sw, sh) * 0.8 * k)
    this.bar(ctx, u.x - bw / 2, u.y - Math.max(sw, sh) * 0.55 * k - 10 / z, bw, z, u.hull / u.hullMax, t.shield ? u.shield / Math.max(1, shieldFull(u)) : -1, t.shield ? shieldMax(u) / shieldFull(u) : 1, u.rank)
  }

  /**
   * Health bars with their left end at (bx, by), `bw` wide, a fixed height on screen: hull (green,
   * amber below 60%, red below 30%) and, with shields (`shield` 0 to 1, -1 for none), the shield
   * under it, the part it can't recharge to (`cap`) marked red. Veterancy: a gold chevron per rank,
   * just left of the bars.
   */
  private bar(ctx: CanvasRenderingContext2D, bx: number, by: number, bw: number, z: number, hull: number, shield: number, cap: number, rank = 0) {
    const bh = 3.2 / z
    const two = shield >= 0
    ctx.fillStyle = 'rgba(0,0,0,0.6)'
    ctx.fillRect(bx - 1 / z, by - 1 / z, bw + 2 / z, bh * (two ? 2 : 1) + 3 / z)
    if (rank > 0) {
      ctx.strokeStyle = '#f2c14a'
      ctx.lineWidth = 1.6 / z
      const cw = 5 / z
      for (let i = 0; i < rank; i++) {
        const cx = bx - 5 / z - cw / 2
        const cy = by + bh * (two ? 1 : 0.5) - (i - (rank - 1) / 2) * 3.4 / z
        ctx.beginPath()
        ctx.moveTo(cx - cw / 2, cy + cw * 0.35)
        ctx.lineTo(cx, cy - cw * 0.15)
        ctx.lineTo(cx + cw / 2, cy + cw * 0.35)
        ctx.stroke()
      }
    }
    ctx.fillStyle = hull > 0.6 ? '#6fe08a' : hull > 0.3 ? '#f2c14a' : '#ff5a50'
    ctx.fillRect(bx, by, bw * hull, bh)
    if (!two) return
    ctx.fillStyle = '#59c8ff'
    ctx.fillRect(bx, by + bh + 1 / z, bw * shield, bh)
    if (cap < 1) {
      ctx.fillStyle = 'rgba(255,80,70,0.5)'
      ctx.fillRect(bx + bw * cap, by + bh + 1 / z, bw * (1 - cap), bh)
    }
  }

  /** A small tag under a spot on the map: an order's icon and a word or two, at a fixed size on
   * screen, `below` pixels under it. */
  tag(ctx: CanvasRenderingContext2D, at: Pt, below: number, text: string, icon: keyof typeof TAG_PATHS, rgb: string, z: number) {
    ctx.save()
    ctx.translate(at.x, at.y)
    ctx.scale(1 / z, 1 / z)
    ctx.font = '600 11px system-ui, sans-serif'
    const tw = ctx.measureText(text).width + 30
    const y = below
    ctx.fillStyle = 'rgba(6,10,22,0.86)'
    ctx.strokeStyle = `rgba(${rgb},0.75)`
    ctx.lineWidth = 1
    ctx.beginPath()
    ctx.roundRect(-tw / 2, y, tw, 20, 5)
    ctx.fill()
    ctx.stroke()
    // The order's icon, as on its cursor, drawn into a 13 px square.
    ctx.save()
    ctx.translate(-tw / 2 + 5, y + 3.5)
    ctx.scale(13 / 32, 13 / 32)
    ctx.strokeStyle = `rgb(${rgb})`
    ctx.lineWidth = 3.4
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.stroke(tagIcon(icon))
    ctx.restore()
    ctx.fillStyle = '#dbeaff'
    ctx.textAlign = 'left'
    ctx.textBaseline = 'middle'
    ctx.fillText(text, -tw / 2 + 23, y + 10.5)
    ctx.restore()
  }

  /** The minimap: the backdrop behind, what our ships can see, nebulas and asteroid fields, ore, beacons, ships, stations, the
   * last alert, and the camera's view as a bracketed box. */
  minimap(
    ctx: CanvasRenderingContext2D, w: World, me: Owner, cam: Camera, vw: number, vh: number, mw: number, mh: number, alarm: { x: number; y: number; t: number } | null,
    filter: 'all' | 'ships' | 'stations' | 'enemies' = 'all',
    /** A player whose ships aren't shown yet (ours, before we've picked where to start). */
    hide = -1,
  ) {
    const s = Math.min(mw / w.w, mh / w.h)
    const ox = (mw - w.w * s) / 2
    const oy = (mh - w.h * s) / 2
    const X = (x: number) => ox + x * s
    const Y = (y: number) => oy + y * s
    ctx.clearRect(0, 0, mw, mh)
    ctx.fillStyle = '#03050c'
    ctx.fillRect(0, 0, mw, mh)
    const bg = this.imgs.get('backdrop')
    if (bg?.complete && bg.naturalWidth) {
      ctx.globalAlpha = 0.55
      ctx.drawImage(bg, ox, oy, w.w * s, w.h * s)
      ctx.globalAlpha = 1
    }
    // What we can see, lit up; the rest stays dim.
    ctx.fillStyle = 'rgba(2,4,12,0.45)'
    ctx.fillRect(ox, oy, w.w * s, w.h * s)
    ctx.globalCompositeOperation = 'lighter'
    ctx.fillStyle = 'rgba(70,110,170,0.09)'
    for (const u of w.units) {
      if (u.owner === hide) continue
      if (w.players[u.owner].team !== w.players[me].team) continue
      ctx.beginPath()
      ctx.arc(X(u.x), Y(u.y), sensorOf(u) * s, 0, Math.PI * 2)
      ctx.fill()
    }
    // The beacons we hold see round themselves too.
    for (const b of w.beacons) {
      if (b.owner !== w.players[me].team) continue
      ctx.beginPath()
      ctx.arc(X(b.x), Y(b.y), BEACON_SENSOR * s, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.globalCompositeOperation = 'source-over'
    // A faint grid.
    ctx.strokeStyle = 'rgba(140,180,240,0.07)'
    ctx.lineWidth = 1
    ctx.beginPath()
    for (let gx = 700; gx < w.w; gx += 700) {
      ctx.moveTo(X(gx), oy)
      ctx.lineTo(X(gx), oy + w.h * s)
    }
    for (let gy = 680; gy < w.h; gy += 680) {
      ctx.moveTo(ox, Y(gy))
      ctx.lineTo(ox + w.w * s, Y(gy))
    }
    ctx.stroke()
    drawTerrainOverview(ctx, w.map, ox, oy, s)
    // Every rock in one path: one fill rather than one each.
    ctx.fillStyle = 'rgba(150,150,165,0.4)'
    ctx.beginPath()
    for (const r of w.rocks) {
      const rr = Math.max(1, r.r * s * 0.8)
      ctx.moveTo(X(r.x) + rr, Y(r.y))
      ctx.arc(X(r.x), Y(r.y), rr, 0, Math.PI * 2)
    }
    ctx.fill()
    // Wrecks: small amber squares.
    ctx.fillStyle = '#f2c14a'
    for (const h of w.wrecks) ctx.fillRect(X(h.x) - 2, Y(h.y) - 2, 4, 4)
    // Ore: small crystals.
    for (const n of w.nodes) {
      const x = X(n.x)
      const y = Y(n.y)
      ctx.fillStyle = n.owner === -1 ? '#4fe3d8' : teamColor(w, me, n.owner)
      ctx.beginPath()
      ctx.moveTo(x, y - 4)
      ctx.lineTo(x + 3, y)
      ctx.lineTo(x, y + 4)
      ctx.lineTo(x - 3, y)
      ctx.closePath()
      ctx.fill()
    }
    // Beacons: a ring, filled when held, with capture progress.
    for (const b of w.beacons) {
      const x = X(b.x)
      const y = Y(b.y)
      const col = b.owner === -1 ? '#c8d0e0' : teamColor(w, me, b.owner)
      ctx.strokeStyle = col
      ctx.lineWidth = 1.5
      ctx.beginPath()
      ctx.arc(x, y, 5, 0, Math.PI * 2)
      ctx.stroke()
      if (b.owner !== -1) {
        ctx.fillStyle = col
        ctx.globalAlpha = 0.35
        ctx.fill()
        ctx.globalAlpha = 1
      }
      if (b.progress > 0 && b.progress < 1 && b.claim >= 0) {
        ctx.strokeStyle = teamColor(w, me, b.claim)
        ctx.lineWidth = 2
        ctx.beginPath()
        ctx.arc(x, y, 8, -Math.PI / 2, -Math.PI / 2 + b.progress * Math.PI * 2)
        ctx.stroke()
      }
    }
    // Ships as dots sized by class; mines and stations as framed squares.
    for (const u of w.units) {
      if (u.owner === hide) continue
      if (!u.seen[w.players[me].team]) continue
      // The filter tabs under the map.
      if (filter === 'ships' && !isShip(u.t)) continue
      if (filter === 'stations' && isShip(u.t)) continue
      if (filter === 'enemies' && !foes(w, u.owner, me)) continue
      const col = relColor(w, me, u.owner)
      const x = X(u.x)
      const y = Y(u.y)
      if (u.t.tier === 'station' || u.t.tier === 'mine' || u.t.tier === 'defense' || u.t.tier === 'yard') {
        const r = u.t.tier === 'station' ? 6 : u.t.tier === 'yard' ? 5 : u.t.tier === 'defense' ? 4 : 3.5
        ctx.fillStyle = 'rgba(0,0,0,0.6)'
        ctx.fillRect(x - r - 1, y - r - 1, r * 2 + 2, r * 2 + 2)
        ctx.strokeStyle = col
        ctx.lineWidth = 1.5
        ctx.strokeRect(x - r, y - r, r * 2, r * 2)
        if (u.t.tier === 'station') {
          ctx.fillStyle = FACTIONS[u.t.faction].color
          ctx.fillRect(x - 2.5, y - 2.5, 5, 5)
        }
        continue
      }
      const big = u.t.tier === 'capital' ? 3.5 : u.t.tier === 'cruiser' ? 2.8 : u.t.tier === 'frigate' ? 2.3 : u.t.tier === 'gunship' ? 1.8 : 1.1
      // Gathered by colour and drawn below, one fill per colour.
      let at = this.dots.get(col)
      if (!at) this.dots.set(col, (at = []))
      at.push(x, y, big)
    }
    for (const [col, at] of this.dots) {
      if (!at.length) continue
      ctx.fillStyle = col
      ctx.beginPath()
      for (let i = 0; i < at.length; i += 3) {
        ctx.moveTo(at[i] + at[i + 2], at[i + 1])
        ctx.arc(at[i], at[i + 1], at[i + 2], 0, Math.PI * 2)
      }
      ctx.fill()
      at.length = 0
    }
    // The last alert pulses for a few seconds.
    if (alarm && w.time - alarm.t < 6) {
      const k = ((w.time - alarm.t) % 1.2) / 1.2
      ctx.strokeStyle = `rgba(255,90,80,${1 - k})`
      ctx.lineWidth = 2
      ctx.beginPath()
      ctx.arc(X(alarm.x), Y(alarm.y), 4 + k * 14, 0, Math.PI * 2)
      ctx.stroke()
    }
    // The camera's view, with corner brackets.
    const ww = (vw / cam.zoom) * s
    const wh = (vh / cam.zoom) * s
    const x0 = X(cam.x) - ww / 2
    const y0 = Y(cam.y) - wh / 2
    ctx.strokeStyle = 'rgba(255,255,255,0.25)'
    ctx.lineWidth = 1
    ctx.strokeRect(x0, y0, ww, wh)
    ctx.strokeStyle = '#ffffff'
    ctx.lineWidth = 2
    const c = Math.min(8, ww / 3, wh / 3)
    for (const [cx, cy, dx, dy] of [
      [x0, y0, 1, 1],
      [x0 + ww, y0, -1, 1],
      [x0, y0 + wh, 1, -1],
      [x0 + ww, y0 + wh, -1, -1],
    ]) {
      ctx.beginPath()
      ctx.moveTo(cx + dx * c, cy)
      ctx.lineTo(cx, cy)
      ctx.lineTo(cx, cy + dy * c)
      ctx.stroke()
    }
    return { s, ox, oy }
  }
}
