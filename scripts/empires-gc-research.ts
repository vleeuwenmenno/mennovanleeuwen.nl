// Checks Galactic conquest's research (conquestResearch.ts and its hooks in galaxy.ts): headless and
// deterministic.
//
//   node scripts/empires-gc-research.ts
//
// 1. The trees as written, for every faction: unique ids, prerequisites listed first, two forks of
//    two ways each (the faction's own skirmish doctrines), every field with research and a last step
//    that needs a world, a picture on disk for each, every kind of world in exactly one field, and
//    every battle research id one the sim knows.
// 2. Research on the campaign's clock: queued and paid at once, done after its days at the plain
//    pace (and said so, as an event), faster with a world of its field's kind held and with research
//    institutes; one at a time, in order; a cancelled one refunded in full with what was queued on
//    it; a fork's other way ruled out; a field's last step refused without a world of its kind.
// 3. What it does on the map: income, ship build time, a yard's price, and the locks research lifts
//    (the flagship hulls, a defense station's third level, Rush launch).
// 4. It is in the save: a campaign saved and loaded keeps what is done and what is under way; a save
//    from before research (version 5) loads with the research behind what it already allowed and
//    nothing else, for every side; a damaged one is made sound.
// 5. The AI researches: over twenty weeks of AI against the player's idle side it finishes several
//    pieces, never both ways of a fork, and two campaigns from one seed research alike, also when
//    one of them is saved and loaded halfway.
// 6. A campaign battle starts with what was researched: the refits and doctrines are on the fleet
//    side (sim.ts FleetSide `techs`), ships and the station in the battle carry them (a frigate's
//    shields, the station's fire-control array), the conquest-only research can't be ordered in a
//    battle, and an auto-resolved battle goes better with it than without.

import { existsSync } from 'node:fs'
import { cleanCmd } from '../src/apps/games/empires/commands.ts'
import { FIELD_IDS, FIELD_WORLDS, GC_QUEUE, LEGACY, WORLD_SPEED, battleMods, battleTechs, cancelResearch, cantResearchGc, effectsOf, fieldSpeed, fieldWorlds, gcLock, gcRuledOut, gcTech, queueResearch, researchEta, treeOf, type FieldId } from '../src/apps/games/empires/conquestResearch.ts'
import { CHOICES, FACTION_IDS, GC_BATTLE, TECH, TECHS, UNIT, gcBattleId, unitOf, type FactionId } from '../src/apps/games/empires/data.ts'
import * as G from '../src/apps/games/empires/galaxy.ts'
import type { Galaxy } from '../src/apps/games/empires/galaxy.ts'
import { cantResearch, newFleetBattle, researchLock } from '../src/apps/games/empires/sim.ts'

// Saves go to localStorage, which Node only has with a file behind it: a plain map does here.
const store = new Map<string, string>()
;(globalThis as unknown as { localStorage: Storage }).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, String(v)),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
  key: (i: number) => [...store.keys()][i] ?? null,
  get length() {
    return store.size
  },
} as Storage
// The same campaigns every time, even where the game itself rolls dice.
let seed = 4242
Math.random = () => {
  seed = (seed * 1103515245 + 12345) % 2147483648
  return seed / 2147483648
}

let failed = 0
const check = (what: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail ? `: ${detail}` : ''}`)
  if (!ok) failed++
}
const near = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol
const here = new URL('.', import.meta.url).pathname

/** A campaign with the enemy's admiral asleep (unless `ai`). */
const campaign = (faction: FactionId = 'republic', credits = 30000, ai = false) => {
  const g = G.newGalaxy({ choice: { kind: 'rim' }, size: 'standard', faction, difficulty: 'hard', credits })
  if (!ai) g.aiT[1] = 1e9
  const cap = g.planets.find((p) => p.owner === 0 && p.station === 3)!
  return { g, cap }
}
/** Run the galaxy `secs` (or until `done`), battles auto-resolved. */
const run = (g: Galaxy, secs: number, done: () => boolean = () => false, each?: () => void) => {
  for (let t = 0; t < secs && !done() && g.winner === -1; t += 0.5) {
    if (g.pending >= 0) G.settlePending(g, 'auto')
    G.tickGalaxy(g, 0.5)
    each?.()
    g.events.length = 0
  }
}
/** Give side `o` a world of `field`'s kind, or take all of them away (`n` 0). */
const worlds = (g: Galaxy, o: number, field: FieldId, n: number) => {
  for (const p of g.planets) if (FIELD_WORLDS[field].includes(p.kind) && p.owner === o) p.kind = field === 'industry' ? 'jungle' : 'city'
  const spare = g.planets.filter((p) => p.owner === o && !p.station)
  for (let i = 0; i < n; i++) spare[i].kind = FIELD_WORLDS[field][0]
}
const done = (g: Galaxy, o = 0) => g.sides[o].research!.done

// --- 1. The trees as written --------------------------------------------------------------------
for (const f of FACTION_IDS) {
  const tree = treeOf(f)
  const order = new Map(tree.map((t, i) => [t.id, i]))
  check(`${f}: ${tree.length} pieces of research, every id once`, order.size === tree.length && tree.length >= 24)
  const bad = tree.filter((t) => (t.requires ?? []).some((r) => !order.has(r) || order.get(r)! >= order.get(t.id)!))
  check(`${f}: every prerequisite is in the tree and listed first`, !bad.length, bad.map((t) => t.id).join(', '))
  const forks = [...new Set(tree.flatMap((t) => (t.choice ? [t.choice] : [])))]
  check(`${f}: two forks, each two ways out`, forks.length === 2 && forks.every((c) => tree.filter((t) => t.choice === c).length === 2))
  const skirmish = CHOICES[f].flatMap((c) => TECHS.filter((t) => t.choice === c.id).map((t) => t.name))
  check(`${f}: its forks are its own skirmish doctrines`, tree.filter((t) => t.choice).every((t) => skirmish.includes(t.name)), tree.filter((t) => t.choice).map((t) => t.name).join(', '))
  check(`${f}: every field has research, and a last step that needs a world`, FIELD_IDS.every((id) => tree.filter((t) => t.field === id).length >= 5 && tree.some((t) => t.field === id && t.world)))
  const noArt = tree.filter((t) => !existsSync(`${here}../public/games/empires/tech/${t.icon === 'level' ? 'level' : (TECH[t.icon]?.icon ?? t.icon)}.webp`))
  check(`${f}: every piece has a picture`, !noArt.length, noArt.map((t) => `${t.id} (${t.icon})`).join(', '))
  const ids = tree.flatMap((t) => t.fx.battle?.(f) ?? [])
  check(`${f}: every battle research id is one the sim knows`, ids.length > 20 && ids.every((id) => !!TECH[id] && TECH[id].faction === f), ids.filter((id) => !TECH[id]).join(', '))
  check(`${f}: everything costs credits and days`, tree.every((t) => t.cost >= 500 && t.days >= 3 && t.days <= 14 && t.blurb.length > 20))
}
{
  const kinds = Object.keys(G.PLANET_KINDS) as G.PlanetKind[]
  check('every kind of world belongs to exactly one field', kinds.every((k) => FIELD_IDS.filter((f) => FIELD_WORLDS[f].includes(k)).length === 1), kinds.filter((k) => FIELD_IDS.filter((f) => FIELD_WORLDS[f].includes(k)).length !== 1).join(', '))
  check('the conquest-only battle research is in the table, and in no faction\'s tree', GC_BATTLE.length >= 9 && GC_BATTLE.every((t) => TECH[t.id] === t && t.gc && !TECHS.includes(t)))
}

// --- 2. Research on the campaign's clock --------------------------------------------------------
{
  const { g } = campaign()
  const s = g.sides[0]
  worlds(g, 0, 'industry', 0)
  check('a new campaign has nothing researched', done(g).length === 0 && s.research!.queue.length === 0)
  const t = gcTech('republic', 'in-trade')!
  const c0 = s.credits
  check('research is queued and paid at once', queueResearch(g, 0, 'in-trade') === null && s.credits === c0 - t.cost && s.research!.queue[0].id === 'in-trade' && s.spent.research === t.cost)
  check('...and booked', s.ledger[s.ledger.length - 1].amount === -t.cost && /Trade charters/.test(s.ledger[s.ledger.length - 1].what))
  check('not twice', cantResearchGc(g, 0, 'in-trade') === 'Already in the queue')
  check('what needs it can queue behind it', queueResearch(g, 0, 'in-tax') === null && queueResearch(g, 0, 'in-labs') === null && s.research!.queue.length === GC_QUEUE)
  check(`the queue holds ${GC_QUEUE}`, cantResearchGc(g, 0, 'fl-wing') === 'Research queue full')
  const income0 = G.incomeOf(g, 0)
  const t0 = g.time
  let said = 0
  run(g, t.days * G.DAY + 30, () => done(g).includes('in-trade'), () => (said += g.events.filter((e) => e.k === 'researched' && e.owner === 0 && e.id === 'in-trade').length))
  check('it is done after its days at the plain pace', done(g).includes('in-trade') && near(g.time - t0, t.days * G.DAY, 1), `${(g.time - t0).toFixed(1)} s for ${t.days} days`)
  check('...and the galaxy says so, once', said === 1)
  check('the next in the queue is under way, the others wait', s.research!.queue.length === 2 && s.research!.queue[0].id === 'in-tax' && s.research!.queue[1].left === s.research!.queue[1].total)
  check('trade charters: planets bring in 10% more', near(G.incomeOf(g, 0), income0 * 1.1, g.planets.length), `${income0} -> ${G.incomeOf(g, 0)}`)
  // Cancelling the one under way: refunded, and what was queued on it stays (it needs in-trade, which is done).
  const c1 = s.credits
  check('cancelling refunds in full', cancelResearch(g, 0, 0) === null && s.credits === c1 + gcTech('republic', 'in-tax')!.cost && s.research!.queue.length === 1)
  check('...and nothing was researched by it', !done(g).includes('in-tax'))
}
{
  // A cancelled prerequisite takes what was queued on it along.
  const { g } = campaign()
  const s = g.sides[0]
  const c0 = s.credits
  queueResearch(g, 0, 'in-yards')
  queueResearch(g, 0, 'in-lines')
  check('cancelling a prerequisite cancels and refunds what was queued on it', cancelResearch(g, 0, 0) === null && s.research!.queue.length === 0 && s.credits === c0)
  check('research needs credits', (s.credits = 100, cantResearchGc(g, 0, 'in-yards')) === 'Not enough credits')
}
{
  // Worlds and institutes set the pace.
  const { g } = campaign()
  worlds(g, 0, 'fleet', 0)
  check('with no world of the field\'s kind, the plain pace', fieldSpeed(g, 0, 'fleet') === 1 && fieldWorlds(g, 0, 'fleet').length === 0)
  worlds(g, 0, 'fleet', 2)
  check('each world of the field\'s kind held makes it faster', near(fieldSpeed(g, 0, 'fleet'), 1 + 2 * WORLD_SPEED, 1e-9) && fieldSpeed(g, 0, 'defence') < fieldSpeed(g, 0, 'fleet') + 1)
  const t = gcTech('republic', 'fl-wing')!
  queueResearch(g, 0, 'fl-wing')
  check('the time left is told at that pace', near(researchEta(g, 0, 0), (t.days * G.DAY) / (1 + 2 * WORLD_SPEED), 0.01))
  const t0 = g.time
  run(g, 200, () => done(g).includes('fl-wing'))
  check('and it is done that much sooner', near(g.time - t0, (t.days * G.DAY) / (1 + 2 * WORLD_SPEED), 1), `${(g.time - t0).toFixed(1)} s`)
  g.sides[0].research!.done = [...done(g), 'in-trade', 'in-labs']
  check('research institutes speed every field', near(fieldSpeed(g, 0, 'fleet'), 1 + 2 * WORLD_SPEED + 0.25, 1e-9) && near(fieldSpeed(g, 0, 'defence') - (fieldWorlds(g, 0, 'defence').length ? Math.min(4, fieldWorlds(g, 0, 'defence').length) * WORLD_SPEED : 0), 1.25, 1e-9))
  // A lost world slows it again.
  for (const p of fieldWorlds(g, 0, 'fleet')) p.owner = 1
  check('a world lost slows the field again', near(fieldSpeed(g, 0, 'fleet'), 1.25, 1e-9))
}
{
  // Forks, and the last step's world.
  const { g } = campaign()
  const s = g.sides[0]
  s.research!.done = ['fl-wing', 'fl-escort', 'fl-battleship']
  check('both ways of the fleet\'s fork are open', !gcLock(g, 0, 'doc1-a') && !gcLock(g, 0, 'doc1-b') && !gcRuledOut(s, 'doc1-a'))
  queueResearch(g, 0, 'doc1-a')
  check('taking one rules out the other', gcRuledOut(s, 'doc1-b')?.id === 'doc1-a' && /Given up/.test(gcLock(g, 0, 'doc1-b') ?? '') && typeof queueResearch(g, 0, 'doc1-b') === 'string')
  cancelResearch(g, 0, 0)
  check('cancelling it opens the fork again', !gcRuledOut(s, 'doc1-b') && queueResearch(g, 0, 'doc1-b') === null)
  run(g, 300, () => done(g).includes('doc1-b'))
  check('once researched it is final', done(g).includes('doc1-b') && typeof queueResearch(g, 0, 'doc1-a') === 'string')
  worlds(g, 0, 'fleet', 0)
  check('a field\'s last step needs a world of its kind', /Needs a world/.test(gcLock(g, 0, 'fl-dread') ?? ''), gcLock(g, 0, 'fl-dread') ?? '')
  worlds(g, 0, 'fleet', 1)
  check('...and can be started with one held', gcLock(g, 0, 'fl-dread') === null && queueResearch(g, 0, 'fl-dread') === null)
}

// --- 3. What it does on the map -----------------------------------------------------------------
{
  const { g, cap } = campaign()
  const s = g.sides[0]
  cap.station = 4
  cap.base = { yards: { yard: 'up', cyard: 'up' }, mods: ['capitalSlip'] }
  check('a flagship hull needs research', /Needs research: Battleship hulls/.test(G.cantBuildAt(g, 0, cap.id, 'r-battleship') ?? '') && /Needs research: Dreadnought hulls/.test(G.cantBuildAt(g, 0, cap.id, 'r-capital') ?? ''))
  check('a cruiser doesn\'t', G.cantBuildAt(g, 0, cap.id, 'r-cruiser') === null)
  s.research!.done = ['fl-escort', 'fl-battleship']
  check('with Battleship hulls the battleship can be built, the dreadnought still not', G.cantBuildAt(g, 0, cap.id, 'r-battleship') === null && G.cantBuildAt(g, 0, cap.id, 'r-capital') !== null)
  s.research!.done = [...s.research!.done, 'fl-dread']
  check('with Dreadnought hulls both', G.cantBuildAt(g, 0, cap.id, 'r-capital') === null)
  // Build time.
  G.buildAt(g, 0, cap.id, 'r-cruiser')
  const plain = cap.queue[cap.queue.length - 1].total
  s.research!.done = [...s.research!.done, 'in-yards', 'in-lines']
  G.buildAt(g, 0, cap.id, 'r-cruiser')
  check('assembly lines: ships are built 15% faster', near(cap.queue[cap.queue.length - 1].total, plain * 0.85, 0.01), `${plain} -> ${cap.queue[cap.queue.length - 1].total}`)
  cap.queue = []
  // A yard's price and time.
  const other = g.planets.find((p) => p.owner === 0 && p.id !== cap.id && p.station > 0)!
  other.station = 3
  other.base = { yards: {}, mods: [] }
  const yardCost = UNIT['r-yard'].cost
  check('prefabricated yards: a yard costs 20% less and goes up 25% faster', G.workCost(g, 0, other, 'yard') === Math.round(yardCost * 0.8) && near(G.workTime(g, 0, 'yard'), UNIT['r-yard'].build * G.WORKS_TIME * 0.75, 0.01))
  s.research!.done = s.research!.done.filter((id) => id !== 'in-yards')
  check('...and its plain price without', G.workCost(g, 0, other, 'yard') === yardCost)
  // A defense station's third level.
  cap.base.orb = [{ level: 2, mods: [null, null] }, null]
  check('a defense station\'s third level needs research', /Needs research: Fortress stations/.test(G.orbitalLock(g, 0, cap.id, { k: 'up', i: 0 }) ?? ''))
  s.research!.done = [...s.research!.done, 'de-stations', 'de-orbital', 'de-fort3']
  check('...and is there with it', G.orbitalLock(g, 0, cap.id, { k: 'up', i: 0 }) === null)
  // Rush launch.
  cap.queue = [{ unit: 'r-cruiser', left: 10, total: 50 }]
  check('Rush launch needs research', /Needs research: Rushed construction/.test(G.cantRushAt(g, 0, cap.id) ?? ''), G.cantRushAt(g, 0, cap.id) ?? '')
  s.research!.done = [...s.research!.done, 'in-rush']
  check('...and works with it', G.cantRushAt(g, 0, cap.id) === null && G.rushLaunch(g, 0, cap.id) === null)
  check('the sums: nothing a side hasn\'t researched', effectsOf({ faction: 'republic', research: { done: [], queue: [] } }).income === 0 && effectsOf({ faction: 'republic' }).unlock.length === 0)
}

// --- 4. In the save -----------------------------------------------------------------------------
{
  const { g } = campaign()
  const s = g.sides[0]
  s.research!.done = ['in-trade', 'fl-escort']
  queueResearch(g, 0, 'fl-wing')
  queueResearch(g, 0, 'in-tax')
  run(g, 12)
  const left = s.research!.queue[0].left
  check('a save is version 6', G.saveGalaxy(g) && g.v === 6)
  const back = G.loadSave(g.save.id)!
  const r = back.sides[0].research!
  check('a loaded campaign keeps what is researched', !!back && r.done.join() === 'in-trade,fl-escort')
  check('...and what is under way, as far along as it was', r.queue.length === 2 && r.queue[0].id === 'fl-wing' && near(r.queue[0].left, left, 1e-6) && r.queue[1].id === 'in-tax')
  run(back, 200, () => back.sides[0].research!.done.includes('fl-wing'))
  check('...and carries on with it', back.sides[0].research!.done.includes('fl-wing'))
  check('its income is still the researched one', G.incomeOf(back, 0) === G.incomeOf(g, 0))
  // A save from before research.
  const key = [...store.keys()].find((k) => k.endsWith(g.save.id))!
  const old = JSON.parse(store.get(key)!) as Galaxy
  ;(old as { v: number }).v = 5
  for (const side of old.sides) {
    delete side.research
    delete side.spent.research
  }
  store.set(key, JSON.stringify(old))
  const o = G.loadSave(g.save.id)!
  check('a save from before research loads as version 6', !!o && o.v === 6)
  check('...every side with the research behind what it already allowed, and nothing else', o.sides.every((x) => x.research!.done.join() === LEGACY.join() && x.research!.queue.length === 0))
  const cap = o.planets.find((p) => p.owner === 0 && p.station === 3)!
  cap.station = 4
  cap.base = { yards: { yard: 'up', cyard: 'up' }, mods: ['capitalSlip'], orb: [{ level: 2, mods: [null, null] }, null] }
  o.sides[0].credits = 50000
  check('...so it still builds its flagships, third-level defense stations and rushes', G.cantBuildAt(o, 0, cap.id, 'r-capital') === null && G.cantBuildAt(o, 0, cap.id, 'r-battleship') === null && G.orbitalLock(o, 0, cap.id, { k: 'up', i: 0 }) === null)
  check('...its income is the plain one, and the rest is there to research', effectsOf(o.sides[0]).income === 0 && queueResearch(o, 0, 'in-trade') === null)
  // A damaged one.
  const bad = JSON.parse(store.get(key)!) as Galaxy
  ;(bad as { v: number }).v = 6
  bad.sides[0].research = { done: ['in-trade', 'no-such', 'in-trade', 7 as unknown as string], queue: [{ id: 'nope', left: 5, total: 10, paid: 1 }, { id: 'fl-wing', left: 99, total: 60, paid: 900 }, { id: 'in-trade', left: 1, total: 2, paid: 1 }] }
  store.set(key, JSON.stringify(bad))
  const fixed = G.loadSave(g.save.id)!.sides[0].research!
  check('a damaged save\'s research is made sound', fixed.done.join() === 'in-trade' && fixed.queue.length === 1 && fixed.queue[0].id === 'fl-wing' && fixed.queue[0].left === 60)
}

// --- 5. The AI researches -----------------------------------------------------------------------
{
  const weeks = 20
  const play = (reload: boolean) => {
    seed = 99
    const { g } = campaign('republic', 3000, true)
    // The player's side sits still; battles resolve themselves.
    const half = (weeks * G.WEEK * G.DAY) / 2
    run(g, half)
    let h = g
    if (reload) {
      G.saveGalaxy(g)
      h = G.loadSave(g.save.id)!
    }
    run(h, half)
    return h
  }
  const a = play(false)
  const b = play(false)
  const c = play(true)
  const ai = a.sides[1]
  const list = (g: Galaxy) => `${g.sides[1].research!.done.join(',')}|${g.sides[1].research!.queue.map((q) => q.id).join(',')}`
  check(`in ${weeks} weeks the AI has researched several pieces`, ai.research!.done.length >= 4, `${ai.research!.done.length}: ${ai.research!.done.join(', ')}`)
  check('...and paid for them', (ai.spent.research ?? 0) >= ai.research!.done.reduce((sum, id) => sum + gcTech(ai.faction, id)!.cost, 0))
  const tree = treeOf(ai.faction)
  check('...never both ways of a fork', ['doc1', 'doc2'].every((ch) => tree.filter((t) => t.choice === ch && ai.research!.done.includes(t.id)).length <= 1))
  check('...and nothing before its prerequisite', ai.research!.done.every((id, i) => (gcTech(ai.faction, id)!.requires ?? []).every((r) => ai.research!.done.indexOf(r) >= 0 && ai.research!.done.indexOf(r) < i)))
  check('two campaigns from one seed research alike', list(a) === list(b), list(a))
  check('...also when one is saved and loaded halfway', list(a) === list(c), list(c))
}

// --- 6. A campaign battle starts with what was researched ---------------------------------------
{
  const { g, cap } = campaign()
  const s = g.sides[0]
  cap.base = { yards: { yard: 'up' }, mods: [] }
  const clash: G.Clash = { planet: cap.id, holder: 0, attacker: 1, station: cap.station, holderShips: ['r-frigate', 'r-frigate', 'r-fighter', 'r-cruiser'], holderHeld: [], attackerShips: ['d-frigate', 'd-frigate', 'd-cruiser', 'd-fighter', 'd-fighter'], attackerHeld: [], base: cap.base }
  const fight = () => {
    const { map, sides } = G.clashBattle(g, clash)
    return { sides, w: newFleetBattle(map, sides, { seed: 5 }) }
  }
  const plain = fight()
  const of = (w: ReturnType<typeof fight>['w'], id: string, owner = 0) => w.units.find((u) => u.t.id === id && u.owner === owner)!
  check('with nothing researched a battle starts with no research', plain.sides[0].techs!.length === 0 && plain.w.players[0].techs.length === 0 && of(plain.w, 'r-frigate').mods.shield === 1)
  const stationMods = of(plain.w, unitOf('republic', 'station').id).t.hardpoints.length
  s.research!.done = ['fl-escort', 'de-refit', 'de-plating', 'doc1-b', 'cr-2']
  const techs = battleTechs(s)
  const after = fight()
  check('refits put the branch\'s skirmish research on the fleet side', ['r-fr-shield', 'r-fr-pd', 'r-de-proj', 'r-co-crews'].every((id) => techs.includes(id)) && !techs.includes('r-fi-hull') && after.sides[0].techs!.join() === techs.join())
  check('...the doctrine and what is behind it', techs.includes('r-dc-line') && techs.includes('r-dc-salvo') && !techs.includes('r-dc-wing'))
  check('...and the conquest-only research', techs.includes(gcBattleId('republic', 'plating')) && techs.includes(gcBattleId('republic', 'own1')))
  const fr = of(after.w, 'r-frigate')
  // Deflector upgrade +30%, Line of Battle +15%, Deflector academies +15%.
  check('a frigate starts the battle with it: stronger shields, more damage', near(fr.mods.shield, 1.6, 1e-9) && near(fr.mods.damage, 1.1, 1e-9) && fr.shield > of(plain.w, 'r-frigate').shield * 1.5, `shield x${fr.mods.shield}, damage x${fr.mods.damage}`)
  check('a fighter, whose branch wasn\'t refitted, only what reaches every ship', near(of(after.w, 'r-fighter').mods.shield, 1.15, 1e-9) && of(after.w, 'r-fighter').mods.hull === 1)
  const st = of(after.w, unitOf('republic', 'station').id)
  check('the station has its fire-control array and docks, and hardened hull', st.t.hardpoints.length > stationMods && near(st.mods.hull, 1.2, 1e-9) && st.hullMax > of(plain.w, st.t.id).hullMax * 1.15, `${stationMods} -> ${st.t.hardpoints.length} modules`)
  check('the enemy, who researched nothing, has none of it', after.sides[1].techs!.length === 0 && after.w.players[1].techs.length === 0)
  check('conquest-only research can\'t be ordered in a battle', cleanCmd({ f: 'research', a: [gcBattleId('republic', 'plating')] }, after.w) === null && researchLock(after.w.players[0], gcBattleId('republic', 'guns')) === 'Unknown research' && cantResearch(after.w, 0, gcBattleId('republic', 'guns')) !== null)
  // An auto-resolved battle counts it too.
  const m = battleMods(techs, UNIT['r-frigate'])
  check('an auto-resolved battle counts it: a frigate\'s shields and guns on paper', near(m.shield, 1.6, 1e-9) && near(m.dps, 1.1 / 0.85, 1e-9) && battleMods([], UNIT['r-frigate']).dps === 1)
  const hard: G.Clash = { ...clash, attackerShips: ['d-cruiser', 'd-cruiser', 'd-frigate', 'd-frigate', 'd-frigate', 'd-ion', 'd-fighter', 'd-fighter', 'd-bomber'] }
  let without = 0
  let withIt = 0
  let leftWithout = 0
  let leftWith = 0
  for (let i = 0; i < 24; i++) {
    s.research!.done = []
    const a = G.autoResolve(g, hard, 50 + i * 3.7)
    s.research!.done = ['fl-wing', 'fl-escort', 'fl-line', 'de-refit', 'de-plating', 'doc1-b', 'cr-2']
    const b = G.autoResolve(g, hard, 50 + i * 3.7)
    if (a.winner === 0) without++
    if (b.winner === 0) withIt++
    leftWithout += a.survivors[0].length
    leftWith += b.survivors[0].length
  }
  check('...and the researched side holds more often, with more ships left', withIt > without && leftWith > leftWithout, `held ${without} then ${withIt} of 24, ${leftWithout} then ${leftWith} ships left`)
}

console.log(failed ? `\n${failed} check(s) failed` : '\nAll conquest research checks passed')
process.exit(failed ? 1 : 0)
