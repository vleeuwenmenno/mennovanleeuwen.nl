// Checks the skirmish tech tree in Empires At War: headless and deterministic.
//
//   node scripts/empires-tech.ts
//
// 1. The tree as written, for every faction: every prerequisite is the faction's own and listed
//    before what needs it; every fork (FactionData `choices`) has exactly two ways out, at one
//    station level; every doctrine reaches a class or changes the station; every piece of research
//    has a picture on disk (its own or the one it borrows) and a branch; research is short enough to
//    matter in a 15 to 20 minute battle.
// 2. A fork: both ways are open, taking one (even only into the queue) rules out the other and
//    everything behind it, cancelling it from the queue opens the fork again (with a full refund,
//    and what was queued behind it goes too), and once researched it is final. The order is cleaned
//    as any research order is (commands.ts), and the sim refuses the ruled-out one.
// 3. A doctrine reaches its whole class: ships already flying and ships built after, and nothing
//    outside the class; a negative effect (the Confederacy's overclocked reactors) shrinks hulls
//    keeping the share each ship had. Every doctrine of every faction changes at least one unit.
// 4. The AI: in an AI battle every admiral that reaches a fork's station level takes one of its two
//    ways (and never both), researched within six minutes of the level; over a handful of seeds both ways of
//    the first fork are taken by somebody; the same battle twice picks the same doctrines and ends
//    the same, and so does one frozen to a snapshot and thawed halfway (the admiral remembers what
//    it decided).
// 5. Battles from before doctrines: a player with research from the old tree has nothing ruled out,
//    and research queued under the old tree that now needs a prerequisite still finishes.

import { existsSync } from 'node:fs'
import { newBrain, think, type Brain } from '../src/apps/games/empires/ai.ts'
import { cleanCmd, runCmd } from '../src/apps/games/empires/commands.ts'
import { BRANCH_IDS, CHOICES, FACTION_IDS, MAX_LEVEL, TECH, TECHS, UNIT, UNITS, behind, branchOf, branchTechs, forkOf, inScope, rivalsOf, unitOf, type FactionId } from '../src/apps/games/empires/data.ts'
import { MAPS } from '../src/apps/games/empires/maps.ts'
import { STEP, cantResearch, cmdBuild, cmdCancelResearch, cmdResearch, newWorld, researchLock, ruledOut, spawn, stateHash, techBonus, tick, type World } from '../src/apps/games/empires/sim.ts'
import { restoreBrain, restoreWorld, snapBrain, snapshotWorld } from '../src/apps/games/empires/snapshot.ts'

let failed = 0
const check = (what: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail ? ` (${detail})` : ''}`)
  if (!ok) failed++
}
const near = (a: number, b: number, tol = 1e-9) => Math.abs(a - b) <= tol
const here = new URL('.', import.meta.url).pathname
const map = MAPS.find((m) => m.spawns.length === 2) ?? MAPS[0]
const world = (factions: [FactionId, FactionId], seed = 11) => newWorld(map, factions.map((faction, i) => ({ faction, team: i, spawn: i })), { seed })
const run = (w: World, secs: number, brains: Brain[] = [], each?: () => void) => {
  for (let i = Math.round(secs / STEP); i > 0 && w.winner === -1; i--) {
    for (const b of brains) think(w, b, STEP)
    tick(w)
    each?.()
    w.events.length = 0
  }
}

// --- 1. The tree as written ---------------------------------------------------------------------
for (const f of FACTION_IDS) {
  const mine = TECHS.filter((t) => t.faction === f)
  const order = new Map(mine.map((t, i) => [t.id, i]))
  const badReq = mine.filter((t) => (t.requires ?? []).some((r) => !order.has(r) || order.get(r)! >= order.get(t.id)!))
  check(`${f}: every prerequisite is its own and listed first`, !badReq.length, badReq.map((t) => t.id).join(', '))
  const forks = CHOICES[f]
  const ways = forks.map((c) => mine.filter((t) => t.choice === c.id))
  check(`${f}: ${forks.length} forks, each two ways out at one station level`, forks.length >= 2 && ways.every((o) => o.length === 2 && o[0].level === o[1].level), ways.map((o) => o.map((t) => t.id).join('|')).join('  '))
  check(`${f}: no doctrine belongs to a fork that isn't listed`, mine.every((t) => !t.choice || forks.some((c) => c.id === t.choice)))
  const docs = mine.filter((t) => forkOf(t.id))
  check(`${f}: every doctrine reaches a class or changes the station`, docs.every((t) => !!t.fleet || Object.keys(t.effect).length > 0), docs.filter((t) => !t.fleet && !Object.keys(t.effect).length).map((t) => t.id).join(', '))
  check(`${f}: each way out has research behind it`, ways.flat().every((t) => behind(t.id).length >= 2))
  const noArt = mine.filter((t) => !existsSync(`${here}../public/games/empires/tech/${t.icon ?? t.id}.webp`))
  check(`${f}: every piece of research has a picture`, !noArt.length, noArt.map((t) => t.id).join(', '))
  check(`${f}: every branch has research, and every piece is in one`, BRANCH_IDS.every((b) => branchTechs(f, b).length > 0) && mine.every((t) => BRANCH_IDS.includes(branchOf(t))))
  const slow = mine.filter((t) => t.time > 60 || t.cost > 1200 || t.level > MAX_LEVEL)
  check(`${f}: nothing takes over a minute or 1200 credits`, !slow.length, slow.map((t) => `${t.id} ${t.cost}/${t.time}s`).join(', '))
  // The longest way to anything: its own time and everything it needs, back to the root.
  const chain = (id: string): number => TECH[id].time + Math.max(0, ...(TECH[id].requires ?? []).map(chain))
  const longest = mine.reduce((a, t) => (chain(t.id) > chain(a.id) ? t : a))
  check(`${f}: the deepest research is under three minutes of research from nothing`, chain(longest.id) <= 180, `${longest.id}: ${chain(longest.id)} s`)
}

// --- 2. A fork ------------------------------------------------------------------------------------
for (const f of FACTION_IDS) {
  const w = world([f, f === 'droid' ? 'republic' : 'droid'])
  const p = w.players[0]
  p.level = MAX_LEVEL
  p.credits = 50_000
  // (The economy doctrines build on the refinery.)
  for (const t of TECHS) if (t.faction === f && !forkOf(t.id) && UNIT[t.for]?.tier === 'station') p.techs.push(t.id)
  const [a, b] = TECHS.filter((t) => t.choice === CHOICES[f][0].id)
  const after = (id: string) => behind(id).filter((t) => t.id !== id)
  check(`${f}: both ways of its first fork are open`, !researchLock(p, a.id) && !researchLock(p, b.id) && !ruledOut(p, a.id) && !ruledOut(p, b.id))
  const before = p.credits
  check(`${f}: ${a.name} is queued`, cmdResearch(w, 0, a.id) === null && p.research[0]?.id === a.id && p.credits === before - a.cost)
  check(`${f}: ...which rules out ${b.name}`, ruledOut(p, b.id)?.id === a.id && /Given up/.test(researchLock(p, b.id) ?? '') && typeof cmdResearch(w, 0, b.id) === 'string' && p.research.length === 1)
  check(`${f}: ...and everything behind it`, after(b.id).length > 0 && after(b.id).every((t) => ruledOut(p, t.id)?.id === a.id && typeof cmdResearch(w, 0, t.id) === 'string'))
  check(`${f}: what is behind ${a.name} can be queued behind it`, cmdResearch(w, 0, after(a.id)[0].id) === null && p.research.length === 2)
  const order = cleanCmd({ f: 'research', a: [b.id] }, w)
  check(`${f}: the ruled-out order is a well-formed one that the sim refuses`, !!order && typeof runCmd(w, 0, order) === 'string' && !p.research.some((r) => r.id === b.id))
  check(`${f}: cancelling it from the queue refunds it and what was queued behind it`, cmdCancelResearch(w, 0, 0) === null && p.research.length === 0 && p.credits === before)
  check(`${f}: ...and opens the fork again`, !ruledOut(p, b.id) && cmdResearch(w, 0, b.id) === null && ruledOut(p, a.id)?.id === b.id)
  run(w, b.time + 1)
  check(`${f}: once researched it is final`, p.techs.includes(b.id) && !p.research.length && ruledOut(p, a.id)?.id === b.id && typeof cmdResearch(w, 0, a.id) === 'string' && cantResearch(w, 0, after(a.id)[0].id) !== null)
  check(`${f}: the second fork is still open, both ways`, TECHS.filter((t) => t.choice === CHOICES[f][1].id).every((t) => !ruledOut(p, t.id) && !researchLock(p, t.id)))
  check(`${f}: rivalsOf names the other way only`, rivalsOf(a.id).length === 1 && rivalsOf(a.id)[0].id === b.id && rivalsOf(after(a.id)[0].id).length === 0)
}

// --- 3. A doctrine reaches its class ------------------------------------------------------------
{
  const w = world(['republic', 'droid'])
  const p = w.players[0]
  p.level = MAX_LEVEL
  p.credits = 50_000
  const st = w.byId.get(p.station)!
  const fighter = spawn(w, 'r-fighter', 0, st.x + 300, st.y, 0)
  const frigate = spawn(w, 'r-frigate', 0, st.x + 500, st.y, 0)
  const speed0 = fighter.mods.speed
  cmdResearch(w, 0, 'r-dc-wing')
  run(w, TECH['r-dc-wing'].time + 1)
  check('Starfighter Command reaches a fighter already flying', near(fighter.mods.damage, 1.2) && near(fighter.mods.speed, speed0 + 0.1))
  check('...and not a frigate', frigate.mods.damage === 1 && frigate.mods.speed === 1)
  const later = spawn(w, 'r-bomber', 0, st.x + 300, st.y + 200, 0)
  check('...and a bomber built after', near(later.mods.damage, 1.2))
  // On top of the unit's own research, added.
  p.techs.push('r-fi-hull', 'r-fi-torp')
  const stacked = spawn(w, 'r-fighter', 0, st.x + 300, st.y - 200, 0)
  check('it adds to the ship\'s own research', near(stacked.mods.damage, 1 + 0.25 + 0.2) && near(stacked.mods.hull, 1.25))
  check('techBonus counts a doctrine for a type that isn\'t in the unit table by its type', near(techBonus(p, 'r-fighter').damage ?? 0, 0.45))
}
{
  // A negative effect: hulls shrink, each keeping the share it had.
  const w = world(['droid', 'republic'])
  const p = w.players[0]
  p.level = MAX_LEVEL
  p.credits = 50_000
  const st = w.byId.get(p.station)!
  const ship = spawn(w, 'd-frigate', 0, st.x + 500, st.y, 0)
  ship.hull = ship.hullMax * 0.5
  const max0 = ship.hullMax
  cmdResearch(w, 0, 'd-dc-over')
  run(w, TECH['d-dc-over'].time + 1)
  check('Overclocked reactors take 8% off a hull, keeping its share', near(ship.hullMax, max0 * 0.92, 1e-6) && near(ship.hull / ship.hullMax, 0.5, 1e-6) && near(ship.mods.cooldown, 0.9) && near(ship.mods.speed, 1.12))
  check('...and leave the station alone', w.byId.get(p.station)!.mods.hull === 1)
}
{
  // A doctrine for the structures stays with them: the Swarm's Hive bloom grows its hive and nodes
  // back faster, not its ships (whose regrowth the station's own research does reach).
  const w = world(['swarm', 'republic'])
  const p = w.players[0]
  const st = w.byId.get(p.station)!
  const before = spawn(w, 's-frigate', 0, st.x + 500, st.y, 0).mods.regrow
  p.techs.push('s-st-ore', 's-dc-feed', 's-dc-bloom')
  const ship = spawn(w, 's-frigate', 0, st.x + 700, st.y, 0)
  const node = spawn(w, 's-mine', 0, st.x - 700, st.y, 0)
  check('a doctrine for the structures leaves the ships\' regrowth alone', ship.mods.regrow === before && ship.mods.hull === 1 && near(node.mods.regrow ?? 0, 1.5) && near(node.mods.hull, 1.2))
  p.techs.push('s-st-dock', 's-hv-regrow')
  check('...while the station\'s own regrowth research still reaches every living hull', near(spawn(w, 's-frigate', 0, st.x + 900, st.y, 0).mods.regrow ?? 0, 1.5))
}
for (const f of FACTION_IDS) {
  // Every doctrine changes something for at least one unit of its faction (or the station's economy).
  const dead: string[] = []
  for (const t of TECHS.filter((x) => x.faction === f && forkOf(x.id))) {
    const w = world([f, f === 'droid' ? 'republic' : 'droid'])
    const p = w.players[0]
    const units = [...UNITS.filter((u) => u.faction === f), unitOf(f, 'station')]
    const base = units.map((u) => JSON.stringify(techBonus(p, u.id, u)))
    p.techs.push(...(t.requires ?? []), t.id)
    const now = units.map((u) => JSON.stringify(techBonus(p, u.id, u)))
    const reached = units.filter((_, i) => base[i] !== now[i])
    if (!reached.length) dead.push(t.id)
    if (t.fleet && reached.some((u) => u.tier !== 'station' && !inScope(t.fleet!.to, u))) dead.push(`${t.id} (reaches outside its class)`)
  }
  check(`${f}: every doctrine changes a unit of its class, and none outside it`, !dead.length, dead.join(', '))
}

// --- 4. The AI ------------------------------------------------------------------------------------
{
  type Out = { hash: number; docs: string[][]; at: number[][]; level: number[] }
  const play = (factions: [FactionId, FactionId], seed: number, minutes: number, thawAt = -1): Out => {
    let w = world(factions, seed)
    let brains = [newBrain(0, 'hard', 'balanced'), newBrain(1, 'hard', 'offensive')]
    const docs: string[][] = [[], []]
    const at: number[][] = [[], []]
    const lvAt: number[][] = [[], []]
    const steps = Math.round((minutes * 60) / STEP)
    for (let i = 0; i < steps && w.winner === -1; i++) {
      if (i === thawAt) {
        w = restoreWorld(snapshotWorld(w))!
        brains = brains.map((b) => restoreBrain(JSON.parse(JSON.stringify(snapBrain(b)))))
      }
      for (const b of brains) think(w, b, STEP)
      tick(w)
      for (const e of w.events) {
        if (e.k === 'tech' && TECH[e.id]?.choice) {
          docs[e.owner].push(e.id)
          at[e.owner].push(w.time - (lvAt[e.owner][TECH[e.id].level] ?? 0))
        }
        if (e.k === 'level') lvAt[e.owner][e.level] = w.time
      }
      w.events.length = 0
    }
    return { hash: stateHash(w), docs, at, level: w.players.map((p) => p.level) }
  }
  const a = play(['republic', 'swarm'], 21, 14)
  const b = play(['republic', 'swarm'], 21, 14)
  const c = play(['republic', 'swarm'], 21, 14, Math.round((7 * 60) / STEP))
  check('the same AI battle twice ends the same, with the same doctrines', a.hash === b.hash && a.docs.join('/') === b.docs.join('/'), `${a.docs.join(' / ')}`)
  check('and frozen and thawed halfway too', a.hash === c.hash && a.docs.join('/') === c.docs.join('/'), `${c.docs.join(' / ')}`)
  const taken = new Set<string>()
  let late = 0
  let slowest = 0
  let missed = 0
  let both = 0
  let games = 0
  for (const [factions, seed] of [[['republic', 'droid'], 3], [['droid', 'swarm'], 5], [['swarm', 'republic'], 8], [['republic', 'swarm'], 13], [['droid', 'republic'], 17], [['swarm', 'droid'], 19]] as [[FactionId, FactionId], number][]) {
    const r = play(factions, seed, 12)
    games++
    r.docs.forEach((ds, o) => {
      for (const d of ds) taken.add(d)
      for (const t of r.at[o]) {
        slowest = Math.max(slowest, t)
        if (t > 360) late++
      }
      const first = CHOICES[factions[o]][0]
      // Reached the fork's level a good while before the end, and took neither way.
      if (r.level[o] >= 2 && !ds.some((d) => TECH[d].choice === first.id)) missed++
      for (const ch of CHOICES[factions[o]]) if (ds.filter((d) => TECH[d].choice === ch.id).length > 1) both++
    })
  }
  check('no admiral takes both ways of a fork', both === 0)
  check('admirals at station level 2 have taken a first doctrine by minute 12', missed <= 1, `${missed} of ${games * 2} had not`)
  check('they have it researched within six minutes of the level that opens it', late === 0, `the slowest took ${slowest.toFixed(0)} s`)
  const firstForks = FACTION_IDS.map((f) => TECHS.filter((t) => t.choice === CHOICES[f][0].id).map((t) => t.id))
  const spread = firstForks.filter((ways) => ways.every((id) => taken.has(id))).length
  check('across the battles, at least one faction\'s first fork was taken both ways', spread >= 1, [...taken].sort().join(', '))
}

// --- 5. Battles from before doctrines -----------------------------------------------------------
{
  const w = world(['republic', 'droid'])
  const p = w.players[0]
  p.level = 3
  p.credits = 20_000
  // As a battle saved under the old tree had it: research done, and one queued that has since
  // gained a prerequisite (the bombers' payload now builds on the interceptors' hulls).
  p.techs.push('r-st-guns', 'r-st-ore', 'r-gs-flak')
  p.research.push({ id: 'r-bo-payload', left: 5, total: 35 })
  const back = restoreWorld(snapshotWorld(w))!
  const q = back.players[0]
  check('an old battle has nothing ruled out', TECHS.filter((t) => t.faction === 'republic').every((t) => !ruledOut(q, t.id)))
  run(back, 6)
  check('research queued under the old tree still finishes', q.techs.includes('r-bo-payload') && !q.research.length)
  check('and its doctrines are there to take', cmdResearch(back, 0, 'r-dc-line') === null)
  check('ships are still ordered as before', cmdBuild(back, 0, 'r-fighter') === null)
}

console.log(failed ? `\n${failed} check(s) failed` : '\nAll tech tree checks passed')
process.exit(failed ? 1 : 0)
