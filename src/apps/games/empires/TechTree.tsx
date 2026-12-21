import { ORBITALS, ORBITAL_TOP, defenseModTime, defenseTime, defenseType, moduleLook, orbitalSlots, LEVEL_UP, MAX_LEVEL, stageName, MAX_RESEARCH, MODULE, TECH, UPGRADES, WORKS_NAME, buildable, modulesFor, techsFor, unitOf, worksOf, yardOf, type FactionId, type ModuleId, type UnitType, type Works } from './data'
import { createContext, useContext, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { Icon, TechIcon, defenseModArt, fmt, levelBlurb, moduleState, researchName, techIconUrl, techState, unitArt, type Hud, type TechStatus } from './Hud'
import { Modal } from './Menus'
import { kick } from './motion'
import { defenseCap, defensesOf, type Owner, type World } from './sim'
import { CANCEL_TIP, useCancelPress, useCoarse } from './Touch'
import { useMediaQuery } from '../../../os/useMediaQuery'


// The tech tree: everything a faction can research, one line for the station (its levels and its
// own upgrades) and one per ship type, with prerequisites drawn as connectors. It opens over the
// battle without pausing it, as research screens do in most RTS games, so everything here is read
// live and the queue can be managed while the fight goes on.
//
// Every tile is the same thing (NodeTile): a picture in a round medallion, the whole name, and one
// line saying what it costs and where it stands. What it does is a hover away with a mouse (its
// tooltip) and a tap away on a touch screen, where a tap opens the detail bar under the tree, with
// the button that queues it. Every line is wired to its head, so the screen reads as a tree.

// Tile sizes in px. The connectors are drawn in an SVG over a grid with these exact tracks, so the
// CSS grid and the lines agree without measuring anything.
const NODE_W = 208
const NODE_H = 72
const LANE_GAP = 8
/** Lines without prerequisites (a building's expansions): the rail their tiles hang from. */
const BUS_H = 16
/** The widths that differ on a narrow (portrait phone) screen: a slimmer head and gap, so a whole
 * tile fits beside the head. There, a line without prerequisites stacks its tiles instead. */
type Metrics = { narrow: boolean; head: number; gap: number }
const WIDE: Metrics = { narrow: false, head: 132, gap: 34 }
const NARROW: Metrics = { narrow: true, head: 84, gap: 20 }

/** A tile in the tree: a tech, or a station level (all of which research as LEVEL_UP). */
type TreeNode = { key: string; id: string; requires: string[]; level?: number }
type Line = { t: UnitType; nodes: TreeNode[] }

/** `hybrid`: a battle with yards, where the Capital Yard's research (Rushed construction) gets a line. */
function linesFor(faction: FactionId, hybrid: boolean): Line[] {
  const st = unitOf(faction, 'station')
  const levels: TreeNode[] = []
  for (let l = 2; l <= MAX_LEVEL; l++) levels.push({ key: `level-${l}`, id: LEVEL_UP, requires: l > 2 ? [`level-${l - 1}`] : [], level: l })
  const techs = (unitId: string): TreeNode[] => techsFor(unitId).map((t) => ({ key: t.id, id: t.id, requires: t.requires ?? [] }))
  const cyard = yardOf(faction, 'cyard')
  return [{ t: st, nodes: [...levels, ...techs(st.id)] }, ...(hybrid ? [{ t: cyard, nodes: techs(cyard.id) }] : []), ...buildable(faction).map((t) => ({ t, nodes: techs(t.id) }))]
}

/**
 * Place a line's tiles: a tile sits one column right of its furthest prerequisite and stays in its
 * first prerequisite's lane when that spot is free, so chains read left to right on one row.
 */
function layout(nodes: TreeNode[]) {
  const at = new Map<string, { col: number; lane: number }>()
  const taken = new Set<string>()
  let lanes = 0
  for (const n of nodes) {
    const reqs = n.requires.map((r) => at.get(r)).filter((p): p is { col: number; lane: number } => !!p)
    const col = reqs.length ? Math.max(...reqs.map((p) => p.col)) + 1 : 0
    let lane = reqs.length ? reqs[0].lane : lanes
    if (taken.has(`${col}:${lane}`)) lane = lanes
    lanes = Math.max(lanes, lane + 1)
    taken.add(`${col}:${lane}`)
    at.set(n.key, { col, lane })
  }
  return { at, lanes: Math.max(1, lanes), cols: Math.max(1, ...[...at.values()].map((p) => p.col + 1)) }
}

const nodeX = (m: Metrics, col: number) => m.head + m.gap + col * (NODE_W + m.gap)
const laneY = (lane: number) => lane * (NODE_H + LANE_GAP) + NODE_H / 2

type Props = {
  w: World; me: Owner; hud: Hud; onResearch: (id: string) => void; onCancel: (index: number) => void; onClose: () => void
  /** Hybrid bases: order an expansion on building `uid`, or call off the one at `index` in its queue. */
  onExpand?: (uid: number, id: ModuleId) => void
  onCancelExpand?: (uid: number, index: number) => void
}

/** What every tile shares: whether fingers are in play, which tile's details are open, and where
 * the detail bar goes. */
const TreeCtx = createContext<{ coarse: boolean; sel: string | null; setSel: (k: string | null) => void; slot: HTMLElement | null; m: Metrics }>({ coarse: false, sel: null, setSel: () => {}, slot: null, m: WIDE })

export function TechTree({ w, me, hud, onResearch, onCancel, onClose, onExpand, onCancelExpand }: Props) {
  const faction = w.players[me].faction
  const lines = linesFor(faction, !!w.hybrid)
  const coarse = useCoarse()
  const m = useMediaQuery('(max-width: 600px)') ? NARROW : WIDE
  const [sel, setSel] = useState<string | null>(null)
  const [slot, setSlot] = useState<HTMLElement | null>(null)
  return (
    <Modal title="Tech tree" onClose={onClose} className="is-tree">
      <ResearchQueue hud={hud} onCancel={onCancel} />
      <div className="ew-tt-hint">
        <p className="ew-muted ew-small">
          {coarse ? 'Tap a tile to read what it does and queue it.' : 'Hover a tile for what it does. Click to queue it, right-click to cancel and get the credits back.'} Research runs one at a time, in order; the battle carries on meanwhile.
        </p>
        <ul className="ew-tt-legend" aria-label="What a tile's rim means">
          <li className="is-ready">Available</li>
          <li className="is-busy">In progress</li>
          <li className="is-done">Researched</li>
          <li className="is-locked">Locked</li>
        </ul>
      </div>
      <TreeCtx.Provider value={{ coarse, sel, setSel, slot, m }}>
        <div className="ew-tt-scroll">
          {w.hybrid && onExpand && onCancelExpand && (['station', 'yard', 'cyard'] as Works[]).map((k) => <BaseLine key={k} kind={k} w={w} me={me} hud={hud} faction={faction} onExpand={onExpand} onCancel={onCancelExpand} />)}
          {defenseCap(w) > 0 && <FortLine w={w} me={me} hud={hud} faction={faction} />}
          {lines.map((line) => (
            <TreeLine key={line.t.id} line={line} w={w} me={me} hud={hud} faction={faction} onResearch={onResearch} onCancel={onCancel} />
          ))}
        </div>
      </TreeCtx.Provider>
      {/* Touch: the open tile's details and its button (NodeTile puts them here). */}
      <div className="ew-tt-infoslot" ref={setSlot} />
    </Modal>
  )
}

/** The small marks on a tile's medallion: researched, and locked. */
const CHECK = 'M5 12.5l4.5 4.5L19 7.5'
const LOCK = 'M7 11V8a5 5 0 0 1 10 0v3 M5.5 11h13v9h-13z'

type TileProps = {
  /** Its own name among every tile of the tree: which tile's details are open on a touch screen. */
  k: string
  status: TechStatus
  /** Its picture, for the medallion. */
  art: string
  /** A small line over the name ("Level 2"). */
  over?: string
  name: string
  blurb: string
  /** Why it can't be had (or anything else worth knowing), for the tooltip and the detail bar. */
  why?: string | null
  cost?: number
  time?: number
  /** Where it stands, in a word or two: the right end of its bottom line. */
  label: string
  progress?: number
  level?: boolean
  /** Queue it (left out where a tile only tells). */
  act?: (() => void) | null
  actLabel?: string
  /** Call it off again, while it is queued or running. */
  cancel?: (() => void) | null
  style: CSSProperties
}

/**
 * One tile of the tree, whatever it stands for: a picture in a medallion, the whole name and a line
 * for price, time and where it stands. A mouse reads what it does in its tooltip and clicks to
 * queue it; a finger taps to open the detail bar, which has the description and the button.
 */
function NodeTile(p: TileProps) {
  const { coarse, sel, setSel, slot } = useContext(TreeCtx)
  const press = useCancelPress()
  const open = coarse && sel === p.k
  const done = p.status === 'done'
  const tip = `${p.name}\n${p.blurb}${p.cancel ? `\n\n${CANCEL_TIP}` : p.why && !done ? `\n\n${p.why}` : ''}`
  return (
    <div className={`ew-tnode is-${p.status} ${p.level ? 'is-level' : ''} ${open ? 'is-sel' : ''}`} style={p.style}>
      <button
        className="ew-tnode-main"
        aria-disabled={!p.act && !p.cancel}
        aria-expanded={coarse ? open : undefined}
        onClick={(e) => {
          if (coarse) return setSel(open ? null : p.k)
          if (!p.act) return
          kick(e.currentTarget, p.status === 'ready' ? 'ok' : 'no')
          p.act()
        }}
        onContextMenu={(e) => {
          e.preventDefault()
          if (p.cancel && !press.touched()) p.cancel()
        }}
        {...press.handlers(p.cancel ?? null)}
        {...(coarse ? {} : { 'data-tip': tip })}
      >
        <span className={`ew-techicon ew-tt-medal is-${p.status}`} style={{ ['--p' as string]: `${(p.progress ?? 0) * 360}deg` }}>
          {p.art && <img src={p.art} alt="" />}
          {(done || p.status === 'locked') && (
            <svg className="ew-tt-mark" viewBox="0 0 24 24" aria-hidden="true"><path d={done ? CHECK : LOCK} /></svg>
          )}
        </span>
        <span className="ew-tnode-text">
          {/* The level sits in the name's first line: on a line of its own, a two-line name
              pushed it out of the top of the tile. */}
          <strong>{p.over && <small className="ew-tnode-over">{p.over}</small>}{p.name}</strong>
          <span className="ew-tnode-foot">
            {p.status === 'locked' ? <em className="is-why">{p.why}</em> : (
              <>
                {!done && p.cost !== undefined && <span className="ew-cost"><Icon name="credits" size={12} /> {fmt(p.cost)}</span>}
                {!done && p.time !== undefined && p.status !== 'poor' && p.status !== 'busy' && <span className="ew-time"><Icon name="time" size={12} /> {p.time}s</span>}
                <em>{p.label}</em>
              </>
            )}
          </span>
        </span>
        {p.status === 'busy' && <i className="ew-tnode-bar" style={{ transform: `scaleX(${p.progress ?? 0})` }} />}
      </button>
      {p.cancel && (
        <button className="ew-tnode-x" onClick={p.cancel} data-tip={CANCEL_TIP} aria-label={`Cancel ${p.name}`}>
          ✕
        </button>
      )}
      {open && slot && createPortal(
        <div className={`ew-tt-info is-${p.status}`} role="region" aria-label={p.name}>
          <span className={`ew-techicon ew-tt-medal is-${p.status}`} style={{ ['--p' as string]: `${(p.progress ?? 0) * 360}deg` }}>{p.art && <img src={p.art} alt="" />}</span>
          <div className="ew-tt-info-text">
            <strong>{p.over ? `${p.over}: ${p.name}` : p.name}</strong>
            <p>{p.blurb}</p>
            {p.why && !done && !p.cancel && <p className="is-why">{p.why}</p>}
          </div>
          <div className="ew-tt-info-act">
            {!done && p.cost !== undefined && (
              <span className="ew-tt-info-price">
                <span className="ew-cost"><Icon name="credits" size={13} /> {fmt(p.cost)}</span>
                {p.time !== undefined && <span className="ew-time"><Icon name="time" size={13} /> {p.time}s</span>}
              </span>
            )}
            {p.cancel ? <button className="ew-tt-info-cancel" onClick={p.cancel}>Cancel: {p.label}</button>
              : p.act ? <button className="ew-go" disabled={p.status !== 'ready'} onClick={p.act}>{p.status === 'ready' ? (p.actLabel ?? 'Research') : p.label}</button>
                : p.status !== 'locked' && <em>{p.label}</em>}
            <button className="ew-close" onClick={() => setSel(null)} aria-label="Close details">✕</button>
          </div>
        </div>,
        slot,
      )}
    </div>
  )
}

/** The research queue: what's running, what waits behind it, and the empty slots. */
function ResearchQueue({ hud, onCancel }: { hud: Hud; onCancel: (index: number) => void }) {
  const press = useCancelPress()
  let wait = 0
  return (
    <div className="ew-tt-queue">
      <span className="ew-tt-qlabel">
        Research queue
        <b>
          {hud.research.length}/{MAX_RESEARCH}
        </b>
      </span>
      {Array.from({ length: MAX_RESEARCH }, (_, i) => {
        const r = hud.research[i]
        if (!r)
          return (
            <div key={i} className="ew-tt-slot is-empty">
              Empty slot
            </div>
          )
        // Only the first item runs; the rest start when everything ahead of them is done.
        const starts = wait
        wait += r.left
        return (
          <div
            key={i}
            className={`ew-tt-slot ${i === 0 ? 'is-busy' : ''}`}
            onContextMenu={(e) => {
              e.preventDefault()
              if (!press.touched()) onCancel(i)
            }}
            {...press.handlers(() => onCancel(i))}
          >
            <TechIcon id={r.id} size={34} progress={i === 0 ? 1 - r.left / r.total : 0} status={i === 0 ? 'busy' : 'queued'} />
            <span>
              <strong>{researchName(r.id, hud.level, hud.faction)}</strong>
              <small>{i === 0 ? `${Math.ceil(r.left)}s left` : `Starts in ${Math.ceil(starts)}s`}</small>
            </span>
            <button className="ew-close" onClick={() => onCancel(i)} data-tip={CANCEL_TIP} aria-label={`Cancel ${researchName(r.id, hud.level, hud.faction)}`}>
              ✕
            </button>
            {i === 0 && <i style={{ transform: `scaleX(${1 - r.left / r.total})` }} />}
          </div>
        )
      })}
      <span className="ew-tt-credits" data-tip="Credits">
        <Icon name="credits" size={16} />
        {fmt(hud.credits)}
      </span>
    </div>
  )
}

/**
 * Hybrid bases: one building's expansions as a line of the tree, the building at its head (with
 * where it stands: built, going up, or what it needs) and a tile per module, with what it does, its
 * price and time and where it stands. Click a tile to order it on the building, right-click one queued to cancel it (a full refund).
 */
function BaseLine({ kind, w, me, hud, faction, onExpand, onCancel }: { kind: Works; w: World; me: Owner; hud: Hud; faction: FactionId; onExpand: (uid: number, id: ModuleId) => void; onCancel: (uid: number, index: number) => void }) {
  const art = unitArt
  const mods = modulesFor(kind, faction)
  const t = kind === 'station' ? unitOf(faction, 'station') : yardOf(faction, kind)
  const u = kind === 'station' ? w.byId.get(w.players[me].station) : w.units.find((x) => !x.dead && x.owner === me && x.t.id === t.id)
  const head = kind === 'station' ? `Level ${hud.level} of ${MAX_LEVEL}` : !u ? (t.level > hud.level ? `Needs station level ${t.level}` : 'Not built yet: engineers build it') : u.site ? 'Going up' : 'Built'
  const { m: mx } = useContext(TreeCtx)
  const states = mods.map((m) => moduleState(w, me, u, m.id))
  const tone = (st: string) => (st === 'built' ? 'is-done' : st === 'locked' ? 'is-locked' : 'is-open')
  const flat = flatGrid(mx, mods.length)
  return (
    <section className="ew-tt-line is-base" style={flat.style}>
      <BusWires n={mods.length} tones={states.map((x) => tone(x.status))} live={!!u} />
      <div className={`ew-tt-head ${!u ? 'is-locked' : ''}`} style={flat.head}>
        <img src={art(t.sprite)} alt="" />
        <strong>{WORKS_NAME[kind]}</strong>
        <small>{head}</small>
      </div>
      {mods.map((m, i) => {
        const s = states[i]
        const status: TechStatus = s.status === 'built' ? 'done' : s.status === 'lost' ? 'poor' : s.status === 'busy' ? 'busy' : s.status === 'queued' ? 'queued' : s.status
        const queued = s.status === 'busy' || s.status === 'queued'
        const label = s.status === 'built' ? 'Built' : s.status === 'lost' ? 'Shot off' : s.status === 'busy' ? `${Math.ceil(s.left)}s left` : s.status === 'queued' ? `Queued #${s.slot + 1}` : s.status === 'poor' ? (s.why === 'Not enough credits' ? `Need ${fmt(MODULE[m.id].cost - hud.credits)} more` : s.why ?? '') : 'Build'
        return (
          <NodeTile key={m.id} k={`${kind}:${m.id}`} status={status} art={art(moduleLook(faction, m.id))} name={m.name} blurb={`${m.blurb} If it is shot off: ${m.lost}`}
            why={s.status === 'lost' ? 'Shot off: engineers weld it back.' : s.why} cost={m.cost} time={m.time} label={label} progress={s.progress}
            act={u && (s.status === 'ready' || s.status === 'poor') ? () => onExpand(u.id, m.id) : null} actLabel="Build"
            cancel={queued && u ? () => onCancel(u.id, s.slot) : null}
            style={flat.tile(i)} />
        )
      })}
    </section>
  )
}

/** The grid of a line whose tiles don't depend on each other: side by side under a rail, or, on a
 * narrow screen, one under the other beside the head. */
function flatGrid(m: Metrics, n: number): { style: CSSProperties; head: CSSProperties; tile: (i: number) => CSSProperties } {
  if (m.narrow) return { style: { gridTemplateColumns: `${m.head}px ${NODE_W}px`, gridTemplateRows: `repeat(${Math.max(1, n)}, ${NODE_H}px)`, columnGap: m.gap, rowGap: LANE_GAP, width: nodeX(m, 1) - m.gap }, head: { gridRow: `1 / span ${Math.max(1, n)}` }, tile: (i) => ({ gridColumn: 2, gridRow: i + 1 }) }
  return { style: { gridTemplateColumns: `${m.head}px repeat(${n}, ${NODE_W}px)`, gridTemplateRows: `${BUS_H}px ${NODE_H}px`, columnGap: m.gap, width: nodeX(m, n) - m.gap }, head: { gridRow: '1 / span 2' }, tile: (i) => ({ gridColumn: i + 2, gridRow: 2 }) }
}

/**
 * The wires of a line whose tiles don't depend on each other: out of the head, along a rail over
 * the tiles, and down into each one (stacked on a narrow screen: out of the head and across into
 * each). `chain`: how many of the first tiles follow one another (a defense station's levels),
 * wired tile to tile as well.
 */
function BusWires({ n, tones, live, chain = 0 }: { n: number; tones: string[]; live: boolean; chain?: number }) {
  const { m } = useContext(TreeCtx)
  if (!n) return null
  if (m.narrow) {
    const height = n * (NODE_H + LANE_GAP) - LANE_GAP
    const x = nodeX(m, 0)
    return (
      <svg className="ew-tt-wires" width={x + NODE_W} height={height} aria-hidden="true">
        {tones.map((c, i) => <path key={i} className={c} d={`M${m.head} ${height / 2}H${x - m.gap / 2}V${laneY(i)}H${x}`} />)}
      </svg>
    )
  }
  const cx = (i: number) => nodeX(m, i) + NODE_W / 2
  const rail = BUS_H / 2
  const mid = BUS_H + NODE_H / 2
  return (
    <svg className="ew-tt-wires" width={nodeX(m, n) - m.gap} height={BUS_H + NODE_H} aria-hidden="true">
      <path className={live ? 'is-open' : 'is-locked'} d={`M${m.head} ${mid}H${m.head + m.gap / 2}V${rail}H${cx(n - 1)}`} />
      {tones.map((c, i) => <path key={i} className={c} d={`M${cx(i)} ${rail}V${BUS_H}`} />)}
      {Array.from({ length: Math.max(0, chain - 1) }, (_, i) => <path key={`c${i}`} className={tones[i + 1]} d={`M${nodeX(m, i) + NODE_W} ${mid}H${nodeX(m, i + 1)}`} />)}
    </svg>
  )
}

/**
 * Defense stations, in a battle that has them: a line of the tree with the station at its head (how
 * many we have of the battle's limit) and a tile for each level and each module, with what it does,
 * its price and time and what it needs. They are ordered on each station's own panel (select one),
 * so the tiles only tell.
 */
function FortLine({ w, me, hud, faction }: { w: World; me: Owner; hud: Hud; faction: FactionId }) {
  const art = unitArt
  const plan = ORBITALS[faction]
  const have = defensesOf(w, me)
  const cap = defenseCap(w)
  const top = have.reduce((m, u) => Math.max(m, u.t.orbital?.level ?? 0), 0)
  const levels = plan.stages.slice(1)
  const tiles = [
    ...levels.map((st, i) => ({ key: `lv${i + 2}`, over: `Level ${i + 2}`, name: st.name, blurb: `${orbitalSlots(i + 2)} module slots and ${st.hull.toLocaleString('en-US')} hull.`, cost: st.cost, time: defenseTime(faction, i + 2), art: art(defenseType(faction, i + 2, []).sprite), need: st.station > hud.level ? `Needs station level ${st.station}` : null, done: top >= i + 2 })),
    ...plan.modules.map((m) => ({ key: m.id, over: undefined, name: m.name, blurb: m.blurb, cost: m.cost, time: defenseModTime(faction, m.id), art: defenseModArt(faction, m.id), need: null, done: have.some((u) => u.t.orbital?.slots.includes(m.id)) })),
  ]
  const { m: mx } = useContext(TreeCtx)
  const flat = flatGrid(mx, tiles.length)
  return (
    <section className="ew-tt-line is-base" style={flat.style}>
      <BusWires n={tiles.length} tones={tiles.map((x) => (x.done ? 'is-done' : x.need ? 'is-locked' : 'is-open'))} live={have.length > 0} chain={levels.length} />
      <div className={`ew-tt-head ${!have.length ? 'is-locked' : ''}`} style={flat.head} data-tip={`${plan.name}: engineers put one up round the Command Station, up to ${cap} at a time in this battle. Select one to upgrade it (up to level ${ORBITAL_TOP}) and fit its slots.`}>
        <img src={art(defenseType(faction, 1, []).sprite)} alt="" />
        <strong>Defense stations</strong>
        <small>{have.length}/{cap} standing or going up</small>
      </div>
      {tiles.map((x, i) => (
        <NodeTile key={x.key} k={`fort:${x.key}`} status={x.done ? 'done' : x.need ? 'locked' : 'ready'} art={x.art} over={x.over} name={x.name}
          blurb={`${x.blurb} Built by the defense station itself.`} why={x.need ?? "Ordered on a defense station's own panel: select one."}
          cost={x.cost} time={x.time} label={x.done ? 'On a station of ours' : 'On its panel'} level={!!x.over}
          style={flat.tile(i)} />
      ))}
    </section>
  )
}

type LineProps = { line: Line; w: World; me: Owner; hud: Hud; faction: FactionId; onResearch: (id: string) => void; onCancel: (index: number) => void }

function TreeLine({ line, w, me, hud, faction, onResearch, onCancel }: LineProps) {
  const { t, nodes } = line
  const art = unitArt
  const station = t.tier === 'station'
  const { at, lanes, cols } = layout(nodes)
  const states = new Map(nodes.map((n) => [n.key, nodeState(w, me, hud, n)]))
  const { m } = useContext(TreeCtx)
  const width = nodeX(m, cols) - m.gap
  const height = lanes * (NODE_H + LANE_GAP) - LANE_GAP
  const locked = !station && t.level > hud.level
  // Connector style follows the tile it leads to: green once researched, bright while it can be
  // had, dim and dashed while it's still locked.
  const tone = (s: TechStatus) => (s === 'done' ? 'is-done' : s === 'locked' ? 'is-locked' : 'is-open')
  return (
    <section
      className={`ew-tt-line ${station ? 'is-station' : ''}`}
      style={{
        gridTemplateColumns: `${m.head}px repeat(${cols}, ${NODE_W}px)`,
        gridTemplateRows: `repeat(${lanes}, ${NODE_H}px)`,
        columnGap: m.gap,
        rowGap: LANE_GAP,
        width,
      }}
    >
      <svg className="ew-tt-wires" width={width} height={height} aria-hidden="true">
        {nodes.map((n) => {
          const p = at.get(n.key)!
          const x = nodeX(m, p.col)
          const y = laneY(p.lane)
          const c = tone(states.get(n.key)!.status)
          // Roots hang off the line's header; everything else off its prerequisites.
          if (!n.requires.length) return <path key={n.key} className={c} d={`M${m.head} ${height / 2}H${x - m.gap / 2}V${y}H${x}`} />
          return n.requires.map((r) => {
            const q = at.get(r)
            if (!q) return null
            return <path key={`${r}-${n.key}`} className={c} d={`M${nodeX(m, q.col) + NODE_W} ${laneY(q.lane)}H${x - m.gap / 2}V${y}H${x}`} />
          })
        })}
      </svg>
      <div className={`ew-tt-head ${locked ? 'is-locked' : ''}`} style={{ gridRow: `1 / span ${lanes}` }}>
        <img src={art(t.sprite)} alt="" />
        <strong>{station ? 'Station' : t.tier === 'yard' ? WORKS_NAME[worksOf(t) ?? 'cyard'] : t.name}</strong>
        <small>{station ? `Level ${hud.level} of ${MAX_LEVEL}` : locked ? `Needs station level ${t.level}` : t.tier === 'yard' ? (w.units.some((u) => !u.dead && u.owner === me && u.t.id === t.id && !u.site) ? 'Standing' : 'Not built yet') : t.squad > 1 ? `Squadron of ${t.squad}` : `${t.tier[0].toUpperCase()}${t.tier.slice(1)}`}</small>
      </div>
      {nodes.map((n) => {
        const p = at.get(n.key)!
        return (
          <Tile key={n.key} n={n} s={states.get(n.key)!} hud={hud} faction={faction} col={p.col} lane={p.lane} onResearch={onResearch} onCancel={onCancel} />
        )
      })}
    </section>
  )
}

type NodeState = ReturnType<typeof techState>

/** Station levels past the next one aren't something the queue knows about yet: they're locked. */
function nodeState(w: World, me: Owner, hud: Hud, n: TreeNode): NodeState {
  if (n.level === undefined || n.level === hud.level + 1) return techState(w, me, hud, n.id)
  if (n.level <= hud.level) return { status: 'done', why: null, slot: -1, progress: 0, left: 0 }
  return { status: 'locked', why: `Needs station level ${n.level - 1}`, slot: -1, progress: 0, left: 0 }
}

function Tile({ n, s, hud, faction, col, lane, onResearch, onCancel }: {
  n: TreeNode; s: NodeState; hud: Hud; faction: FactionId; col: number; lane: number; onResearch: (id: string) => void; onCancel: (index: number) => void
}) {
  const t = n.level ? null : TECH[n.id]
  const price = t ? { cost: t.cost, time: t.time } : UPGRADES[n.level!]!
  const blurb = t ? t.blurb : levelBlurb(faction, n.level!)
  const queued = s.slot >= 0
  const label =
    s.status === 'done' ? 'Researched'
      : s.status === 'busy' ? `${Math.ceil(s.left)}s left`
        : s.status === 'queued' ? `Queued #${s.slot + 1}`
          : s.status === 'poor' ? (s.why === 'Not enough credits' ? `Need ${fmt(price.cost - hud.credits)} more` : 'Queue full')
            : 'Research'
  // Later station levels all research as LEVEL_UP, so only the next one may queue it.
  const mine = n.level === undefined || n.level === hud.level + 1
  return (
    <NodeTile k={n.key} status={s.status} art={techIconUrl(n.id)} over={n.level ? `Level ${n.level}` : undefined} name={t ? t.name : stageName(faction, n.level!)} blurb={blurb} why={s.why}
      cost={price.cost} time={price.time} label={label} progress={s.progress} level={!!n.level}
      act={!queued && mine && (s.status === 'ready' || s.status === 'poor') ? () => onResearch(n.id) : null}
      cancel={queued && mine ? () => onCancel(s.slot) : null}
      style={{ gridColumn: col + 2, gridRow: lane + 1 }} />
  )
}
