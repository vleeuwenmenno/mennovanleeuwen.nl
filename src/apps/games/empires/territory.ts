// The galaxy map's territories: who holds which part of space, as a political map shows it rather
// than a disc round every star. Each system has a cell: the part of the map nearer to it than to any
// other system, no further out than `reach` (so space nobody is near stays open). Cells of one side
// that touch run together into one territory; where two sides' cells touch is the front.
//
// The cells are worked out once per galaxy (the systems never move). The fills are painted into one
// bitmap whenever a system changes hands (paintTerritory: nothing is painted while the map zooms or
// pans, the bitmap is only scaled); the borders are a few SVG paths (borderPaths).
//
// No DOM here beyond the canvas context handed in, so the headless checks can load it.

export type Pt2 = [number, number]
/** A system's cell: its corners in order, and for each side (from corner i to the next) the system
 * on its other side, or -1 where the cell ends at its own reach. */
export type Cell = { id: number; x: number; y: number; pts: Pt2[]; other: number[] }

/** How many sides the rim of a cell that nothing cuts has: near enough a circle. */
const RIM = 48

const cache = new WeakMap<object, { reach: number; cells: Cell[] }>()

/** How far a cell reaches from its star: a little over half the usual distance to the nearest
 * neighbour, so neighbours' cells meet, within what reads well on the map. */
function reachOf(systems: readonly { x: number; y: number }[]): number {
  if (systems.length < 2) return 60
  const near = systems.map((a) => Math.min(...systems.filter((b) => b !== a).map((b) => Math.hypot(a.x - b.x, a.y - b.y)))).sort((a, b) => a - b)
  return Math.max(46, Math.min(78, near[near.length >> 1] * 0.62))
}

/** The cells of `systems` (kept for as long as the same list is). */
export function territoryCells(systems: readonly { id: number; x: number; y: number }[]): Cell[] {
  const hit = cache.get(systems)
  if (hit) return hit.cells
  const reach = reachOf(systems)
  const cells = systems.map((s): Cell => {
    let pts: Pt2[] = Array.from({ length: RIM }, (_, i): Pt2 => [s.x + Math.cos((i / RIM) * Math.PI * 2) * reach, s.y + Math.sin((i / RIM) * Math.PI * 2) * reach])
    let other: number[] = pts.map(() => -1)
    for (const t of systems) {
      if (t === s) continue
      const dx = t.x - s.x
      const dy = t.y - s.y
      if (dx * dx + dy * dy >= 4 * reach * reach) continue
      // Kept: the side of the line halfway to `t` that `s` is on.
      const mx = s.x + dx / 2
      const my = s.y + dy / 2
      const side = (p: Pt2) => (p[0] - mx) * dx + (p[1] - my) * dy
      const np: Pt2[] = []
      const no: number[] = []
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i]
        const b = pts[(i + 1) % pts.length]
        const da = side(a)
        const db = side(b)
        const cut = (): Pt2 => {
          const f = da / (da - db)
          return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]
        }
        if (da <= 0) {
          np.push(a)
          no.push(other[i])
          // Leaving: the cut runs on from here along the line between the two systems.
          if (db > 0) {
            np.push(cut())
            no.push(t.id)
          }
        } else if (db <= 0) {
          np.push(cut())
          no.push(other[i])
        }
      }
      pts = np
      other = no
      if (pts.length < 3) break
    }
    return { id: s.id, x: s.x, y: s.y, pts, other }
  })
  cache.set(systems, { reach, cells })
  return cells
}
/** How far the cells of `systems` reach from their stars. */
const reachFor = (cells: Cell[]) => (cells.length ? Math.max(...cells[0].pts.map((p) => Math.hypot(p[0] - cells[0].x, p[1] - cells[0].y))) : 60)

const inside = (c: Cell, x: number, y: number) => {
  let hit = false
  for (let i = 0, j = c.pts.length - 1; i < c.pts.length; j = i++) {
    const [xi, yi] = c.pts[i]
    const [xj, yj] = c.pts[j]
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit
  }
  return hit
}

/** A quad of map points (a gap between cells, closed: see `edges`). */
type Quad = [Pt2, Pt2, Pt2, Pt2]

/**
 * Which sides of each cell are the edge of its holder's territory (`edge`, by cell and side). A side
 * shared with a system of the same holder is inside the territory. So is a side of a cell's own rim
 * with more of the same holder's space just past it: where three systems' cells meet, their rims
 * leave a small gap none of them reaches, which would otherwise show as a hole in the territory.
 * Those holes are closed: `fill` is, by cell, the strip from each such side out to the cell it
 * faces, to paint with the territory. A hole is closed when it is under `GAP` of a cell's reach
 * across; a bigger one is open space inside the territory, and keeps its edge.
 */
const GAP = 0.5
function edges(cells: Cell[], holder: (system: number) => Holder | null): { edge: boolean[][]; fill: Quad[][] } {
  const gap = reachFor(cells) * GAP
  const hs = cells.map((c) => holder(c.id))
  const byId = new Map(cells.map((c, i) => [c.id, i]))
  const fill: Quad[][] = cells.map(() => [])
  const edge = cells.map((c, ci) => {
    const h = hs[ci]
    if (!h) return c.pts.map(() => false)
    const near = cells.filter((o, oi) => oi !== ci && hs[oi]?.color === h.color && Math.hypot(o.x - c.x, o.y - c.y) < 4 * reachFor(cells))
    /** How far out from the cell's rim at `p` the same holder's space begins again, or -1. */
    const out = (p: Pt2): number => {
      const len = Math.hypot(p[0] - c.x, p[1] - c.y) || 1
      const ux = (p[0] - c.x) / len
      const uy = (p[1] - c.y) / len
      for (let k = 1; k <= 12; k++) {
        const t = (gap * k) / 12
        if (near.some((o) => inside(o, p[0] + ux * t, p[1] + uy * t))) return t
      }
      return -1
    }
    /** Whether the gap past the rim at `p` (`t` across there) is a hole in the territory: the same
     * holder's space lies close by in every direction from the middle of it. A gap that opens out
     * one way is a bay between two lobes, whose edge is drawn as it is. */
    const enclosed = (p: Pt2, t: number): boolean => {
      const len = Math.hypot(p[0] - c.x, p[1] - c.y) || 1
      const qx = p[0] + ((p[0] - c.x) / len) * (t / 2)
      const qy = p[1] + ((p[1] - c.y) / len) * (t / 2)
      for (let d = 0; d < 12; d++) {
        const ux = Math.cos((d / 12) * Math.PI * 2)
        const uy = Math.sin((d / 12) * Math.PI * 2)
        let hit = false
        for (let k = 1; k <= 8 && !hit; k++) {
          const r = (gap * 1.5 * k) / 8
          hit = inside(c, qx + ux * r, qy + uy * r) || near.some((o) => inside(o, qx + ux * r, qy + uy * r))
        }
        if (!hit) return false
      }
      return true
    }
    const reach = c.pts.map((p, i) => (c.other[i] < 0 || c.other[(i + c.pts.length - 1) % c.pts.length] < 0 ? out(p) : -1))
    return c.pts.map((a, i) => {
      if (c.other[i] >= 0) return hs[byId.get(c.other[i])!]?.color !== h.color
      const j = (i + 1) % c.pts.length
      const b = c.pts[j]
      const mid: Pt2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
      const t = out(mid)
      if (t < 0 || !enclosed(mid, t)) return true
      // The strip from this side out to the cell it faces (a little into it, so no seam shows).
      const to = (p: Pt2, t: number): Pt2 => {
        const len = Math.hypot(p[0] - c.x, p[1] - c.y) || 1
        const d = t < 0 ? 0 : t + 1.5
        return [p[0] + ((p[0] - c.x) / len) * d, p[1] + ((p[1] - c.y) / len) * d]
      }
      fill[ci].push([a, b, to(b, reach[j]), to(a, reach[i])])
      return false
    })
  })
  return { edge, fill }
}

/** A side of the map as the territories show it: its colour, whether it is ours, and for each
 * system whether we only know it from an earlier look (drawn fainter). */
export type Holder = { color: string; ours: boolean; fog: boolean }

const poly = (pts: Pt2[], n = (v: number) => +v.toFixed(2)) => `M${pts.map((p) => `${n(p[0])} ${n(p[1])}`).join('L')}Z`

/** The cells of the systems `holder` knows a holder of, as one closed path each (for the setup's
 * small preview, which never zooms). */
export const cellPath = (c: Cell) => poly(c.pts)

/**
 * The territories' borders as path data: `ours` and `theirs`, the edge of each side's territory
 * (where its cells meet open space, or a system nobody holds), and `front`, where ours meets
 * theirs. Sides of cells between two systems of the same holder are inside a territory and are
 * left out.
 */
export function borderPaths(cells: Cell[], holder: (system: number) => Holder | null): { ours: string; theirs: string; front: string } {
  const out = { ours: '', theirs: '', front: '' }
  const n = (v: number) => +v.toFixed(2)
  const { edge } = edges(cells, holder)
  cells.forEach((c, ci) => {
    const h = holder(c.id)
    if (!h) return
    const len = c.pts.length
    // Which border each side belongs to, if any (the front is drawn once, from our side of it).
    const kind = c.pts.map((_, i): 'ours' | 'theirs' | 'front' | null => {
      if (!edge[ci][i]) return null
      const o = c.other[i] < 0 ? null : holder(c.other[i])
      if (o) return h.ours ? 'front' : o.ours ? null : 'theirs'
      return h.ours ? 'ours' : 'theirs'
    })
    // Sides that follow one another run on as one line, so a dashed border's dashes carry round a
    // curve rather than starting again at every corner. Start where a run starts.
    let start = 0
    while (start < len && kind[start] === kind[(start + len - 1) % len]) start++
    for (let k = 0; k < len; k++) {
      const i = (start + k) % len
      const kd = kind[i]
      if (!kd) continue
      const a = c.pts[i]
      const b = c.pts[(i + 1) % len]
      const runs = k > 0 && kind[(i + len - 1) % len] === kd
      out[kd] += `${runs ? '' : `M${n(a[0])} ${n(a[1])}`}L${n(b[0])} ${n(b[1])}`
    }
  })
  return out
}

/** What the territories' bitmap was painted for: it is painted again only when this changes. */
export const territoryKey = (cells: Cell[], holder: (system: number) => Holder | null) =>
  cells.map((c) => {
    const h = holder(c.id)
    return h ? `${h.color}${h.ours ? 'o' : 't'}${h.fog ? 'f' : ''}` : '-'
  }).join(',')

/** Map units of open space painted round the galaxy (a cell on its edge reaches out past it). */
export const TERR_MARGIN = 90

/**
 * Paints the territories into `ctx`, a canvas of the whole galaxy (`w` by `h` map units and
 * TERR_MARGIN round it) at `scale` pixels a map unit: each side's cells filled in its colour as one
 * shape (so nothing shows where two of its cells touch, and the small gaps their rims leave between
 * them are closed), ours plain and theirs hatched, so the two are told apart by more than their hue;
 * fainter where we only know the holder from an earlier look; and a soft band of the colour along
 * the inside of each territory's edge. `scratch` is a second canvas of the same size to work in.
 */
export function paintTerritory(ctx: CanvasRenderingContext2D, scratch: CanvasRenderingContext2D, cells: Cell[], holder: (system: number) => Holder | null, w: number, h: number, scale: number): void {
  const { edge, fill } = edges(cells, holder)
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.globalAlpha = 1
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height)
  // The cells by who holds them and how well we know it: each group is one shape.
  const groups = new Map<string, { h: Holder; at: number[] }>()
  cells.forEach((c, ci) => {
    const hd = holder(c.id)
    if (!hd) return
    const key = `${hd.color}${hd.ours}${hd.fog}`
    const g = groups.get(key)
    if (g) g.at.push(ci)
    else groups.set(key, { h: hd, at: [ci] })
  })
  const s = scratch
  /** The group's shape, solid, in the scratch canvas: its cells, and the strips that close the gaps
   * between them. */
  const shape = (at: number[], color: string) => {
    s.setTransform(1, 0, 0, 1, 0, 0)
    s.globalCompositeOperation = 'source-over'
    s.globalAlpha = 1
    s.clearRect(0, 0, s.canvas.width, s.canvas.height)
    s.setTransform(scale, 0, 0, scale, TERR_MARGIN * scale, TERR_MARGIN * scale)
    s.fillStyle = color
    s.strokeStyle = color
    s.lineCap = 'round'
    s.lineJoin = 'round'
    s.beginPath()
    for (const ci of at) {
      cells[ci].pts.forEach((p, i) => (i ? s.lineTo(p[0], p[1]) : s.moveTo(p[0], p[1])))
      s.closePath()
    }
    for (const ci of at)
      for (const q of fill[ci]) {
        q.forEach((p, i) => (i ? s.lineTo(p[0], p[1]) : s.moveTo(p[0], p[1])))
        s.closePath()
      }
    s.fill()
  }
  /** The scratch canvas onto the map, at `alpha`. */
  const stamp = (alpha: number) => {
    ctx.globalAlpha = alpha
    ctx.drawImage(s.canvas, 0, 0)
  }
  for (const { h: hd, at } of groups.values()) {
    const know = hd.fog ? 0.5 : 1
    shape(at, hd.color)
    stamp((hd.ours ? 0.2 : 0.13) * know)
    // Theirs: hatched, lines 7 map units apart down to the right, kept to the shape.
    if (!hd.ours) {
      s.globalCompositeOperation = 'source-in'
      s.lineWidth = 1.1
      s.beginPath()
      for (let d = -h - TERR_MARGIN * 2; d < w + TERR_MARGIN * 2; d += 7) {
        s.moveTo(d, -TERR_MARGIN)
        s.lineTo(d + h + TERR_MARGIN * 2, h + TERR_MARGIN)
      }
      s.stroke()
      stamp(0.3 * know)
      shape(at, hd.color)
    }
    // The band along the inside of the territory's edge: a few strokes of the edge, each narrower
    // and stronger, kept to the shape.
    for (const [width, alpha] of [[22, 0.07], [12, 0.1], [5, 0.16]] as const) {
      s.globalCompositeOperation = 'source-in'
      s.lineWidth = width
      s.beginPath()
      for (const ci of at) {
        const c = cells[ci]
        for (let i = 0; i < c.pts.length; i++) {
          if (!edge[ci][i]) continue
          const b = c.pts[(i + 1) % c.pts.length]
          s.moveTo(c.pts[i][0], c.pts[i][1])
          s.lineTo(b[0], b[1])
        }
      }
      s.stroke()
      stamp(alpha * know)
      if (width > 5) shape(at, hd.color)
    }
  }
  ctx.globalAlpha = 1
}
