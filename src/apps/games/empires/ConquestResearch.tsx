import { useContext, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { GC_QUEUE, WORLD_MAX, WORLD_SPEED, FIELD_WHY, cancelResearch, cantResearchGc, fieldSpeed, fieldWorlds, fieldsOf, gcLock, gcRuledOut, gcTech, queueResearch, researchEta, researchOf, treeOf, worldNames, type FieldId, type GcField, type GcTech } from './conquestResearch'
import { TECH } from './data'
import { DAY, incomeOf, type Galaxy } from './galaxy'
import { Icon, fmt, type TechStatus } from './Hud'
import { Modal } from './Menus'
import { FORK, LANE_GAP, NARROW, NODE_H, NODE_W, NodeTile, TreeCtx, WIDE, laneY, layout, nodeX } from './TechTree'
import { CANCEL_TIP, useCancelPress, useCoarse } from './Touch'
import { useMediaQuery } from '../../../os/useMediaQuery'
import './conquest-research.css'

// Galactic conquest's research, on the galaxy map: one button in the top bar, and the full-screen
// panel it opens (the rules and the tree itself are conquestResearch.ts). The campaign carries on
// behind the panel, as a battle does behind its tech tree.
//
// The button says where research stands without being opened: a bar filling while something is
// researched, a mark when nothing is and something could be, and a toast when a piece is done. The
// panel is the skirmish tech tree's own tiles and wires (TechTree.tsx), one line per field, with
// what each field draws on from the map: the kinds of world that speed it, and which of them we hold.

const DAYS = (secs: number) => Math.max(1, Math.ceil(secs / DAY))
const days = (n: number) => `${n} day${n === 1 ? '' : 's'}`
/** A campaign research's picture: the skirmish research it borrows one from (or the station's level). */
const artOf = (t: GcTech) => `/games/empires/tech/${t.icon === 'level' ? 'level' : (TECH[t.icon]?.icon ?? t.icon)}.webp`

type Toast = (text: string, tone?: 'info' | 'good' | 'bad') => void

/**
 * The Research button for the galaxy map's top bar, and the panel it opens. `me`: the player's
 * side. Mounted once; the panel is drawn over the whole game (in its root), wherever the button sits.
 */
export function ConquestResearch({ g, me, toast }: { g: Galaxy; me: number; toast: Toast }) {
  const [open, setOpen] = useState(false)
  const btn = useRef<HTMLButtonElement>(null)
  const side = g.sides[me]
  const r = researchOf(side)
  const now = r.queue[0]
  const tech = now ? gcTech(side.faction, now.id) : undefined
  // Something it could start right now, while nothing is being researched: the mark on the button.
  const idle = !now && treeOf(side.faction).some((t) => !cantResearchGc(g, me, t.id))
  // A piece of research done since the last look: say so once.
  const seen = useRef(r.done.length)
  useEffect(() => {
    if (r.done.length > seen.current) {
      const t = gcTech(side.faction, r.done[r.done.length - 1])
      if (t) toast(`Research done: ${t.name}${r.queue.length ? '' : '. Nothing more is queued'}`, 'good')
    }
    seen.current = r.done.length
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [r.done.length])
  // Esc closes the panel, and only the panel (the map's own Esc would open the menu behind it).
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      setOpen(false)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open])
  const root = btn.current?.closest('.ew-root') ?? null
  return (
    <>
      <button ref={btn} className={`ew-top-cell ew-resbtn ${now ? 'is-busy' : ''} ${idle ? 'is-idle' : ''} ${open ? 'is-on' : ''}`} onClick={() => setOpen(!open)} aria-label="Research"
        data-tip={now && tech ? `Research: ${tech.name}, ${days(DAYS(researchEta(g, me, 0)))} left${r.queue.length > 1 ? `, ${r.queue.length - 1} more queued` : ''}.\nClick for the research screen.` : idle ? 'Nothing is being researched, and there are the credits to start something.\nClick for the research screen.' : 'Research idle.\nClick for the research screen.'}>
        <Icon name="tree" size={18} />
        <span className="ew-resbtn-label">Research</span>
        {idle && <em aria-label="Nothing is being researched">!</em>}
        {now && <i style={{ transform: `scaleX(${1 - now.left / now.total})` }} />}
      </button>
      {open && root && createPortal(<ResearchScreen g={g} me={me} toast={toast} onClose={() => setOpen(false)} />, root)}
    </>
  )
}

function ResearchScreen({ g, me, toast, onClose }: { g: Galaxy; me: number; toast: Toast; onClose: () => void }) {
  const side = g.sides[me]
  const coarse = useCoarse()
  const m = useMediaQuery('(max-width: 600px)') ? NARROW : WIDE
  const [sel, setSel] = useState<string | null>(null)
  const [slot, setSlot] = useState<HTMLElement | null>(null)
  const order = (id: string) => {
    const why = queueResearch(g, me, id)
    if (why) toast(why, 'bad')
  }
  const cancel = (i: number) => void cancelResearch(g, me, i)
  return (
    <Modal title="Research" onClose={onClose} className="is-tree is-research">
      <Queue g={g} me={me} onCancel={cancel} />
      <div className="ew-tt-hint">
        <p className="ew-muted ew-small">
          {coarse ? 'Tap a tile to read what it does and queue it.' : 'Hover a tile for what it does. Click to queue it, right-click to cancel and get the credits back.'} Research runs one at a time, in order, on the campaign's clock, and what it gives lasts the whole campaign: in every battle, and on the map.
        </p>
        <ul className="ew-tt-legend" aria-label="What a tile's rim means">
          <li className="is-ready">Available</li>
          <li className="is-busy">In progress</li>
          <li className="is-done">Researched</li>
          <li className="is-locked">Locked</li>
          <li className="is-barred">Given up</li>
        </ul>
      </div>
      <TreeCtx.Provider value={{ coarse, sel, setSel, slot, m }}>
        <div className="ew-tt-scroll">
          {fieldsOf(side.faction).map((f) => <FieldLine key={f.id} g={g} me={me} field={f} onResearch={order} onCancel={cancel} />)}
        </div>
      </TreeCtx.Provider>
      <div className="ew-tt-infoslot" ref={setSlot} />
    </Modal>
  )
}

/** What is being researched, what waits behind it, and the empty slots; then the credits and what
 * comes in a day. */
function Queue({ g, me, onCancel }: { g: Galaxy; me: number; onCancel: (i: number) => void }) {
  const press = useCancelPress()
  const side = g.sides[me]
  const r = researchOf(side)
  return (
    <div className="ew-tt-queue">
      <span className="ew-tt-qlabel">
        Research queue
        <b>{r.queue.length}/{GC_QUEUE}</b>
      </span>
      {Array.from({ length: GC_QUEUE }, (_, i) => {
        const q = r.queue[i]
        const t = q ? gcTech(side.faction, q.id) : undefined
        if (!q || !t) return <div key={i} className="ew-tt-slot is-empty">Empty slot</div>
        const eta = DAYS(researchEta(g, me, i))
        return (
          <div key={i} className={`ew-tt-slot ${i === 0 ? 'is-busy' : ''}`}
            onContextMenu={(e) => {
              e.preventDefault()
              if (!press.touched()) onCancel(i)
            }}
            {...press.handlers(() => onCancel(i))}>
            <span className={`ew-techicon ${i === 0 ? 'is-busy' : 'is-queued'}`} style={{ width: 34, height: 34, ['--p' as string]: `${i === 0 ? (1 - q.left / q.total) * 360 : 0}deg` }}><img src={artOf(t)} alt="" /></span>
            <span>
              <strong>{t.name}</strong>
              <small>{i === 0 ? `${days(eta)} left` : `Done in ${days(eta)}`}</small>
            </span>
            <button className="ew-close" onClick={() => onCancel(i)} data-tip={CANCEL_TIP} aria-label={`Cancel ${t.name}`}>✕</button>
            {i === 0 && <i style={{ transform: `scaleX(${1 - q.left / q.total})` }} />}
          </div>
        )
      })}
      <span className="ew-tt-credits" data-tip={`Credits, and what our planets pay at the end of every day: ${fmt(incomeOf(g, me))}`}>
        <Icon name="credits" size={16} />
        {fmt(side.credits)}
        <small className="ew-rs-income">+{fmt(incomeOf(g, me))} / day</small>
      </span>
    </div>
  )
}

/**
 * One field: a heading with what it draws on from the map (the kinds of world that speed it, how
 * many we hold and which, and what that makes its pace), then its research as a tree off its head.
 */
function FieldLine({ g, me, field, onResearch, onCancel }: { g: Galaxy; me: number; field: GcField; onResearch: (id: string) => void; onCancel: (i: number) => void }) {
  const { m } = useContext(TreeCtx)
  const side = g.sides[me]
  const r = researchOf(side)
  const techs = treeOf(side.faction).filter((t) => t.field === field.id)
  const nodes = techs.map((t) => ({ key: t.id, requires: t.requires ?? [] }))
  const { at, lanes, cols } = layout(nodes)
  const worlds = fieldWorlds(g, me, field.id)
  const speed = fieldSpeed(g, me, field.id)
  const width = nodeX(m, cols) - m.gap
  const height = lanes * (NODE_H + LANE_GAP) - LANE_GAP
  const state = (t: GcTech): { status: TechStatus; why: string | null; slot: number } => {
    const slot = r.queue.findIndex((q) => q.id === t.id)
    if (r.done.includes(t.id)) return { status: 'done', why: null, slot }
    if (slot >= 0) return { status: slot === 0 ? 'busy' : 'queued', why: null, slot }
    if (gcRuledOut(side, t.id)) return { status: 'barred', why: gcLock(g, me, t.id), slot }
    const lock = gcLock(g, me, t.id)
    if (lock) return { status: 'locked', why: lock, slot }
    const why = cantResearchGc(g, me, t.id)
    return { status: why ? 'poor' : 'ready', why, slot }
  }
  const states = new Map(techs.map((t) => [t.id, state(t)]))
  const tone = (s: TechStatus) => (s === 'done' ? 'is-done' : s === 'barred' ? 'is-barred' : s === 'locked' ? 'is-locked' : 'is-open')
  const done = techs.filter((t) => r.done.includes(t.id)).length
  return (
    <>
      <div className="ew-rs-field">
        <p className="ew-tt-title"><strong>{field.name}</strong> {field.blurb}</p>
        <p className={`ew-rs-worlds ${worlds.length ? 'is-held' : ''}`} data-tip={`${FIELD_WHY[field.id]}. Each such world we hold makes this field's research ${Math.round(WORLD_SPEED * 100)}% faster, up to ${WORLD_MAX} of them; the field's last step needs one held when it is started. Take more of them to research faster.`}>
          <Icon name="radar" size={13} />
          <span>{FIELD_WHY[field.id]}.</span>
          <b>{worlds.length ? `${worlds.length} held: ${worlds.slice(0, 4).map((p) => p.name).join(', ')}${worlds.length > 4 ? ` and ${worlds.length - 4} more` : ''}` : 'None held'}</b>
          <em>Pace ×{speed.toFixed(2)}</em>
        </p>
      </div>
      <section className="ew-tt-line" style={{ gridTemplateColumns: `${m.head}px repeat(${cols}, ${NODE_W}px)`, gridTemplateRows: `repeat(${lanes}, ${NODE_H}px)`, columnGap: m.gap, rowGap: LANE_GAP, width }}>
        <svg className="ew-tt-wires" width={width} height={height} aria-hidden="true">
          {techs.map((t) => {
            const p = at.get(t.id)!
            const x = nodeX(m, p.col)
            const y = laneY(p.lane)
            const c = `${tone(states.get(t.id)!.status)} ${t.choice ? 'is-choice' : ''}`
            if (!(t.requires ?? []).some((q) => at.has(q))) return <path key={t.id} className={c} d={`M${m.head} ${height / 2}H${x - m.gap / 2}V${y}H${x}`} />
            return (t.requires ?? []).map((q) => {
              const from = at.get(q)
              return from ? <path key={`${q}-${t.id}`} className={c} d={`M${nodeX(m, from.col) + NODE_W} ${laneY(from.lane)}H${x - m.gap / 2}V${y}H${x}`} /> : null
            })
          })}
        </svg>
        <div className="ew-tt-head is-field" style={{ gridRow: `1 / span ${lanes}` }} data-tip={`${field.name}\n${field.blurb}`}>
          <FieldIcon id={field.id} />
          <strong>{field.name}</strong>
          <small>{done} of {techs.length} researched</small>
        </div>
        {techs.map((t) => {
          const p = at.get(t.id)!
          const s = states.get(t.id)!
          const q = s.slot >= 0 ? r.queue[s.slot] : undefined
          const eta = q ? DAYS(researchEta(g, me, s.slot)) : 0
          const rival = t.choice ? treeOf(side.faction).find((x) => x.choice === t.choice && x.id !== t.id) : undefined
          const label = s.status === 'done' ? (t.choice ? 'Chosen' : 'Researched') : s.status === 'busy' ? `${days(eta)} left` : s.status === 'queued' ? `Queued #${s.slot + 1}` : s.status === 'barred' ? 'Given up'
            : s.status === 'poor' ? (s.why === 'Not enough credits' ? `Need ${fmt(t.cost - side.credits)} more` : 'Queue full') : t.choice ? 'Choose' : 'Research'
          return (
            <NodeTile key={t.id} k={`gc:${t.id}`} status={s.status} art={artOf(t)} over={t.choice ? 'Either' : t.world ? 'World' : undefined} name={t.name}
              blurb={`${t.blurb}${t.world ? `\nThe field's last step: it needs a ${worldNames(field.id)} of ours when it is started.` : ''}`}
              why={s.why} cost2={rival ? `Choosing it gives up ${rival.name} for the whole campaign.` : null}
              cost={t.cost} time={t.days} timeText={days(Math.max(1, Math.ceil(t.days / speed)))} label={label} progress={q && s.slot === 0 ? 1 - q.left / q.total : 0}
              act={s.slot < 0 && (s.status === 'ready' || s.status === 'poor') ? () => onResearch(t.id) : null} actLabel={t.choice ? 'Choose' : undefined}
              cancel={s.slot >= 0 ? () => onCancel(s.slot) : null}
              style={{ gridColumn: p.col + 2, gridRow: p.lane + 1 }} />
          )
        })}
      </section>
    </>
  )
}

/** A field's mark at the head of its line: ships, a yard, the hold-position mark, and a fork for the faction's own. */
function FieldIcon({ id }: { id: FieldId }) {
  if (id === 'creed') return <svg className="ew-tt-forkicon" viewBox="0 0 24 24" aria-hidden="true"><path d={FORK} /></svg>
  return <span className="ew-rs-fieldicon"><Icon name={id === 'fleet' ? 'fleet' : id === 'industry' ? 'yard' : 'hold'} size={30} /></span>
}
