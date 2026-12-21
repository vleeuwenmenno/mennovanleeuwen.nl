// Empires At War: Galactic conquest's research. A strategic tree of its own, on the campaign's
// clock: paid from the campaign's credits, researched over galaxy days, kept in the campaign save
// (Side `research`), and decided once for the whole campaign rather than battle by battle.
//
// It sits on top of the skirmish tree (data/<faction>.ts): campaign battles have no credits and so
// no research of their own, and what a side has researched here is what its ships and stations
// start every battle with (`battleTechs`): whole branches of the skirmish tree (the refits), one way
// out of each of the faction's two doctrine forks, and research only a campaign gives (data.ts
// GC_BATTLE). The rest works on the galaxy map itself: income, build times and prices, the hulls and
// defense station levels a side may build, and Rush launch.
//
// Four fields: the fleet, industry, defence, and one that is each faction's own. Planets matter to
// them: every kind of world belongs to one field (FIELD_WORLDS), each such world a side holds makes
// that field's research faster (WORLD_SPEED, up to WORLD_MAX of them), and a field's last research
// needs one held at the moment it is started. So the map has more to fight over than income.
//
// No DOM here and nothing that runs from galaxy.ts but types, so the headless checks load it and
// galaxy.ts can call into it. Everything here is deterministic: no dice of its own (the AI's pick
// takes its dice from its mind, see galaxy.ts galaxyAi).

import { CHOICES, TECH, TECHS, UNIT, behind, branchTechs, gcBattleId, prefixOf, type FactionId, type Tech, type TechEffect, type UnitType, inScope } from './data.ts'
import type { Galaxy, PlanetKind, Side } from './galaxy.ts'

export type FieldId = 'fleet' | 'industry' | 'defence' | 'creed'
export const FIELD_IDS: FieldId[] = ['fleet', 'industry', 'defence', 'creed']

/** What only research allows on the galaxy map: the two flagship hulls, a defense station's top
 * level, and Rush launch. */
export type Unlock = 'battleship' | 'dreadnought' | 'fort3' | 'rush'

/**
 * What a piece of campaign research changes, as fractions added up over everything researched:
 * - income: planets pay this much more (0.1: +10%);
 * - shipTime: ships are built this much faster (-0.15: 15%); worksTime and worksCost: yards and
 *   expansions; orbitalTime and orbitalCost: defense stations, their levels and modules;
 *   stationTime: a Command Station and its levels;
 * - lab: all research goes this much faster;
 * - unlock: what it allows (see Unlock);
 * - battle: research its side has in every battle, by the faction that has it (see battleTechs).
 */
export type GcEffect = {
  income?: number; shipTime?: number; worksTime?: number; worksCost?: number; orbitalTime?: number; orbitalCost?: number; stationTime?: number; lab?: number
  unlock?: Unlock[]
  battle?: (f: FactionId) => string[]
}
/** The numbers of GcEffect, added up for a side (see effectsOf). */
export type GcSum = Required<Omit<GcEffect, 'unlock' | 'battle'>> & { unlock: Unlock[] }

/**
 * A piece of campaign research. `days`: galaxy days it takes at the plain pace. `tier`: how deep in
 * its field (1 to 3), for the AI and the screen. `requires`: research of the same tree that comes
 * first. `choice`: a fork, as in the skirmish tree: research with the same `choice` rules each other
 * out for the whole campaign. `world`: its field's last step, which needs a world of the field's
 * kind held when it is started. `icon`: the skirmish research whose picture it shows.
 */
export type GcTech = { id: string; field: FieldId; name: string; blurb: string; cost: number; days: number; tier: number; requires?: string[]; choice?: string; world?: true; icon: string; fx: GcEffect }

/** A field: what the faction calls it and what it is about. */
export type GcField = { id: FieldId; name: string; blurb: string }

/** Seconds in a galaxy day (galaxy.ts DAY, repeated here so this file needs nothing of it at run time). */
const DAY = 10
/** Research waiting or under way at a time, at most; the first is the one being researched. */
export const GC_QUEUE = 3
/** Each world of a field's kind a side holds makes that field's research this much faster, up to
 * WORLD_MAX of them. */
export const WORLD_SPEED = 0.12
export const WORLD_MAX = 4
/** The kinds of world each field draws on. Every kind belongs to exactly one field. */
export const FIELD_WORLDS: Record<FieldId, PlanetKind[]> = {
  fleet: ['gas', 'icegiant', 'stormgiant'],
  industry: ['city', 'lava', 'barren', 'desert'],
  defence: ['crystal', 'ice', 'tundra'],
  creed: ['jungle', 'ocean', 'swamp', 'toxic'],
}
/** Why those worlds, in a few words, for the screen. */
export const FIELD_WHY: Record<FieldId, string> = {
  fleet: 'Gas and ice giants fuel the fleet',
  industry: 'City, volcanic, barren and desert worlds trade and mine',
  defence: 'Crystal, ice and tundra worlds yield lenses and hardened outposts',
  creed: 'Jungle, ocean, swamp and toxic worlds are where a people is at home',
}
export const fieldOfWorld = (k: PlanetKind): FieldId => FIELD_IDS.find((f) => FIELD_WORLDS[f].includes(k)) ?? 'industry'

const FIELDS: Record<FactionId, Record<FieldId, { name: string; blurb: string }>> = {
  republic: {
    fleet: { name: 'Fleet', blurb: 'Refits, flagship hulls and the navy\'s doctrine.' },
    industry: { name: 'Industry', blurb: 'Income, yards and build times.' },
    defence: { name: 'Defence', blurb: 'Stations, defense stations and their guns.' },
    creed: { name: 'Republic Charter', blurb: 'The Senate, the academies and the Republic\'s grand strategy.' },
  },
  droid: {
    fleet: { name: 'Fleet', blurb: 'Refits, flagship hulls and the production directive.' },
    industry: { name: 'Industry', blurb: 'Income, yards and build times.' },
    defence: { name: 'Defence', blurb: 'Hubs, defense stations and their guns.' },
    creed: { name: 'Machine Directives', blurb: 'Foundries, targeting networks and the core directive.' },
  },
  swarm: {
    fleet: { name: 'Brood', blurb: 'Stronger strains, the great beasts and the brood\'s path.' },
    industry: { name: 'Growth', blurb: 'Income, nurseries and hatching times.' },
    defence: { name: 'Hive Defence', blurb: 'The hive, its guardian growths and their spines.' },
    creed: { name: 'Evolution', blurb: 'Spawning, carapace and the hive\'s adaptation.' },
  },
}
export const fieldsOf = (f: FactionId): GcField[] => FIELD_IDS.map((id) => ({ id, ...FIELDS[f][id] }))

const ids = (ts: Tech[]) => ts.map((t) => t.id)
/** A faction's skirmish research in a branch, as a campaign battle starts with it (the Capital
 * Yard's Rush launch research has no use there and is left out). */
const refit = (b: 'command' | 'wing' | 'escort' | 'line') => (f: FactionId) => ids(branchTechs(f, b).filter((t) => UNIT[t.for]?.tier !== 'yard'))

/** Each faction's own field: four pieces of research, and (see treeOf) its second doctrine fork. */
const CREED: Record<FactionId, GcTech[]> = {
  republic: [
    { id: 'cr-1', field: 'creed', name: 'Senate levies', blurb: 'Every world pays its share: planets bring in 8% more.', cost: 900, days: 6, tier: 1, icon: 'r-st-ore', fx: { income: 0.08 } },
    { id: 'cr-2', field: 'creed', name: 'Deflector academies', blurb: 'In every battle our ships have 15% stronger shields, recharging 20% faster.', cost: 1100, days: 7, tier: 1, icon: 'r-fr-shield', fx: { battle: (f) => [gcBattleId(f, 'own1')] } },
    { id: 'cr-3', field: 'creed', name: 'War colleges', blurb: 'Officers taught to think: all research goes 20% faster.', cost: 1400, days: 8, tier: 2, requires: ['cr-1'], icon: 'r-bs-cmd', fx: { lab: 0.2 } },
    { id: 'cr-4', field: 'creed', name: 'Corps of engineers', blurb: 'Yards, expansions and defense stations cost 15% less.', cost: 1400, days: 8, tier: 2, requires: ['cr-2'], icon: 'r-re-wing', fx: { worksCost: -0.15, orbitalCost: -0.15 } },
  ],
  droid: [
    { id: 'cr-1', field: 'creed', name: 'Automated foundries', blurb: 'Foundries that never stop: ships are built 10% faster.', cost: 900, days: 6, tier: 1, icon: 'd-st-ore', fx: { shipTime: -0.1 } },
    { id: 'cr-2', field: 'creed', name: 'Networked targeting', blurb: 'In every battle our ships deal 8% more damage.', cost: 1100, days: 7, tier: 1, icon: 'd-gs-shell', fx: { battle: (f) => [gcBattleId(f, 'own1')] } },
    { id: 'cr-3', field: 'creed', name: 'Salvage protocols', blurb: 'Nothing is wasted: yards, expansions and defense stations cost 20% less.', cost: 1400, days: 8, tier: 2, requires: ['cr-1'], icon: 'd-st-dock', fx: { worksCost: -0.2, orbitalCost: -0.2 } },
    { id: 'cr-4', field: 'creed', name: 'Kill-chain relays', blurb: 'In every battle our ships\' guns reach 6% further and fire 5% faster.', cost: 1500, days: 8, tier: 2, requires: ['cr-2'], icon: 'd-bs-fire', fx: { battle: (f) => [gcBattleId(f, 'own2')] } },
  ],
  swarm: [
    { id: 'cr-1', field: 'creed', name: 'Spawning pools', blurb: 'Pools on every world of ours: ships hatch 12% faster.', cost: 900, days: 6, tier: 1, icon: 's-hv-surge', fx: { shipTime: -0.12 } },
    { id: 'cr-2', field: 'creed', name: 'Adaptive carapace', blurb: 'In every battle our ships have 10% more hull, and it grows back 30% faster.', cost: 1100, days: 7, tier: 1, icon: 's-gs-shell', fx: { battle: (f) => [gcBattleId(f, 'own1')] } },
    { id: 'cr-3', field: 'creed', name: 'Consuming hunger', blurb: 'Every world is stripped a little deeper: planets bring in 12% more.', cost: 1400, days: 8, tier: 2, requires: ['cr-1'], icon: 's-st-ore', fx: { income: 0.12 } },
    { id: 'cr-4', field: 'creed', name: 'Symbiotic hulls', blurb: 'In every battle our ships have another 5% hull, and it starts growing back 30% sooner after a fight.', cost: 1500, days: 8, tier: 2, requires: ['cr-2'], icon: 's-hv-regrow', fx: { battle: (f) => [gcBattleId(f, 'own2')] } },
  ],
}

const trees = new Map<FactionId, GcTech[]>()
/**
 * A faction's whole campaign tree, field by field, prerequisites before what needs them. The fleet,
 * industry and defence fields are the same research for every faction (under its own pictures); the
 * two doctrine forks are the faction's own from its skirmish tree, and its fourth field is its own.
 */
export function treeOf(f: FactionId): GcTech[] {
  const hit = trees.get(f)
  if (hit) return hit
  const p = prefixOf(f)
  const ship = (tier: 'fighter' | 'frigate' | 'cruiser') => UNIT[`${p}-${tier}`].name.split(' ')[0]
  const big = (id: 'battleship' | 'capital') => UNIT[`${p}-${id}`].name
  /** A picture from the faction's skirmish research: `d` for the Confederacy and the Swarm (their
   * ids match), `r` where the Republic's differs. */
  const pic = (d: string, r = d) => (f === 'republic' ? `r-${r}` : `${p}-${d}`)
  // A doctrine fork of the skirmish tree, taken once for the whole campaign: each way gives its
  // doctrine, and what the skirmish tree has behind it, in every battle.
  const fork = (n: 0 | 1, field: FieldId, tier: number, cost: number, days: number, requires: (string | undefined)[]): GcTech[] =>
    TECHS.filter((t) => t.choice === CHOICES[f][n].id).map((t, i) => {
      const all = behind(t.id)
      return {
        id: `doc${n + 1}-${'ab'[i]}`, field, name: t.name, tier, cost, days, choice: `doc${n + 1}`, icon: t.icon ?? t.id, ...(requires[i] ? { requires: [requires[i]!] } : {}),
        blurb: `${CHOICES[f][n].name}, for the whole campaign: in every battle ${all.map((x) => x.name).join(' and ')} are already researched. ${all.map((x) => x.blurb).join(' ')}`,
        fx: { battle: () => ids(all) },
      }
    })
  const tree: GcTech[] = [
    // --- Fleet
    { id: 'fl-wing', field: 'fleet', name: 'Strike craft refits', blurb: `In every battle our strike craft and gunships (the ${ship('fighter')} and its like) fight with all their research done.`, cost: 900, days: 6, tier: 1, icon: pic('fi-guns', 'fi-torp'), fx: { battle: refit('wing') } },
    { id: 'fl-escort', field: 'fleet', name: 'Escort refits', blurb: `In every battle our corvettes, frigates and destroyers (the ${ship('frigate')} and its like) fight with all their research done.`, cost: 1100, days: 7, tier: 1, icon: pic('fr-plate', 'fr-shield'), fx: { battle: refit('escort') } },
    ...fork(0, 'fleet', 2, 1500, 8, ['fl-wing', 'fl-escort']),
    { id: 'fl-battleship', field: 'fleet', name: 'Battleship hulls', blurb: `Slips and crews for a second kind of flagship: the ${big('battleship')} can be built (at a Capital Yard with its Capital slip).`, cost: 1600, days: 9, tier: 2, requires: ['fl-escort'], icon: pic(f === 'droid' ? 'bs-net' : 'bs-brood', 'bs-cmd'), fx: { unlock: ['battleship'] } },
    { id: 'fl-line', field: 'fleet', name: 'Line refits', blurb: `In every battle our cruisers and flagships (the ${ship('cruiser')} and bigger) fight with all their research done.`, cost: 1800, days: 10, tier: 2, requires: ['fl-escort'], icon: pic('cr-ray', 'cr-cap'), fx: { battle: refit('line') } },
    { id: 'fl-dread', field: 'fleet', name: 'Dreadnought hulls', blurb: `The biggest hull there is: the ${big('capital')} can be built (at a Capital Yard with its Capital slip).`, cost: 2600, days: 12, tier: 3, requires: ['fl-battleship'], world: true, icon: pic('ca-hangar', 'ca-range'), fx: { unlock: ['dreadnought'] } },
    // --- Industry
    { id: 'in-trade', field: 'industry', name: 'Trade charters', blurb: 'Chartered convoys between our worlds: planets bring in 10% more.', cost: 800, days: 5, tier: 1, icon: pic('st-ore'), fx: { income: 0.1 } },
    { id: 'in-yards', field: 'industry', name: 'Prefabricated yards', blurb: 'Yards and expansions shipped in sections: they cost 20% less and go up 25% faster.', cost: 900, days: 6, tier: 1, icon: pic('yd-rush'), fx: { worksCost: -0.2, worksTime: -0.25 } },
    { id: 'in-rush', field: 'industry', name: 'Rushed construction', blurb: 'Yard crews trained to launch a warship before it is finished: a Capital Yard at a station of level 3 can Rush launch the ship it is building once it is half done.', cost: 700, days: 5, tier: 1, icon: pic('yd-rush'), fx: { unlock: ['rush'] } },
    { id: 'in-tax', field: 'industry', name: 'Sector economy', blurb: 'Our worlds trade with each other as one market: planets bring in another 15%.', cost: 1700, days: 9, tier: 2, requires: ['in-trade'], icon: pic('st-ore'), fx: { income: 0.15 } },
    { id: 'in-labs', field: 'industry', name: 'Research institutes', blurb: 'Laboratories on our richest worlds: all research goes 25% faster.', cost: 1400, days: 8, tier: 2, requires: ['in-trade'], icon: 'level', fx: { lab: 0.25 } },
    { id: 'in-lines', field: 'industry', name: 'Assembly lines', blurb: 'Every yard builds to one pattern: ships are built 15% faster.', cost: 1500, days: 8, tier: 2, requires: ['in-yards'], icon: pic('fi-line', 'gs-burn'), fx: { shipTime: -0.15 } },
    { id: 'in-mega', field: 'industry', name: 'Orbital foundries', blurb: 'Foundries in orbit feed every slip: ships are built another 20% faster.', cost: 2600, days: 12, tier: 3, requires: ['in-lines'], world: true, icon: pic('st-dock'), fx: { shipTime: -0.2 } },
    // --- Defence
    { id: 'de-stations', field: 'defence', name: 'Station engineering', blurb: 'Standard hull sections for every station: a Command Station and its levels go up 30% faster.', cost: 800, days: 5, tier: 1, icon: 'level', fx: { stationTime: -0.3 } },
    { id: 'de-refit', field: 'defence', name: 'Station refits', blurb: 'In every battle our Command Stations fight with their own research done: the fire-control array on their guns and the repair docks for our ships.', cost: 1000, days: 6, tier: 1, icon: pic('st-guns'), fx: { battle: refit('command') } },
    { id: 'de-orbital', field: 'defence', name: 'Orbital engineering', blurb: 'Defense stations, their levels and their modules cost 20% less and go up 25% faster.', cost: 1400, days: 8, tier: 2, requires: ['de-stations'], icon: pic('st-guns'), fx: { orbitalCost: -0.2, orbitalTime: -0.25 } },
    { id: 'de-plating', field: 'defence', name: 'Hardened structures', blurb: 'In every battle our stations, yards and defense stations have 20% more hull and 25% stronger shields, recharging 25% faster.', cost: 1600, days: 9, tier: 2, requires: ['de-refit'], icon: pic('st-dock'), fx: { battle: (f) => [gcBattleId(f, 'plating')] } },
    { id: 'de-fort3', field: 'defence', name: 'Fortress stations', blurb: 'A defense station can be raised to its third and highest level: four module slots.', cost: 1500, days: 8, tier: 2, requires: ['de-orbital'], icon: 'level', fx: { unlock: ['fort3'] } },
    { id: 'de-guns', field: 'defence', name: 'Planetary batteries', blurb: 'In every battle the guns of our stations and defense stations reach 12% further and fire 12% faster.', cost: 2400, days: 12, tier: 3, requires: ['de-plating'], world: true, icon: pic('st-guns'), fx: { battle: (f) => [gcBattleId(f, 'guns')] } },
    // --- The faction's own
    ...CREED[f],
    ...fork(1, 'creed', 3, 2200, 11, ['cr-3', 'cr-4']).map((t) => ({ ...t, world: true as const })),
  ]
  trees.set(f, tree)
  return tree
}
/** A faction's campaign research by id (undefined for an id it doesn't have). */
export const gcTech = (f: FactionId, id: string): GcTech | undefined => treeOf(f).find((t) => t.id === id)

/** What a side has researched and is researching: in the campaign save (Side `research`). `left`
 * and `total` are seconds of research at the plain pace; `paid`: what it cost, for a refund. */
export type ResearchState = { done: string[]; queue: { id: string; left: number; total: number; paid: number }[] }
export const emptyResearch = (): ResearchState => ({ done: [], queue: [] })
/** A side's research (a side from before there was any has none: nothing researched). */
export const researchOf = (s: Side): ResearchState => (s.research ??= emptyResearch())
const stateOf = (s: Pick<Side, 'research'>): ResearchState => s.research ?? NONE
const NONE: ResearchState = { done: [], queue: [] }
export const hasResearch = (s: Pick<Side, 'research'>, id: string) => stateOf(s).done.includes(id)

/**
 * What saves from before research get, for every side: the research behind everything those
 * campaigns already allowed (both flagship hulls, a defense station's third level and Rush launch),
 * so nothing a player or an AI had is taken away. Nothing else is researched.
 */
export const LEGACY = ['fl-battleship', 'fl-dread', 'de-fort3', 'in-rush']

const sums = new WeakMap<string[], { n: number; sum: GcSum }>()
/** Everything a side's research adds up to on the galaxy map. */
export function effectsOf(s: Pick<Side, 'research' | 'faction'>): GcSum {
  const done = stateOf(s).done
  const hit = sums.get(done)
  if (hit && hit.n === done.length) return hit.sum
  const sum: GcSum = { income: 0, shipTime: 0, worksTime: 0, worksCost: 0, orbitalTime: 0, orbitalCost: 0, stationTime: 0, lab: 0, unlock: [] }
  for (const id of done) {
    const fx = gcTech(s.faction, id)?.fx
    if (!fx) continue
    for (const k of ['income', 'shipTime', 'worksTime', 'worksCost', 'orbitalTime', 'orbitalCost', 'stationTime', 'lab'] as const) sum[k] += fx[k] ?? 0
    if (fx.unlock) sum.unlock.push(...fx.unlock)
  }
  sums.set(done, { n: done.length, sum })
  return sum
}
/** A price or a time with a side's research taken off: never under 40% of what it was. */
export const scaled = (base: number, by: number) => base * Math.max(0.4, 1 + by)
/** Whether a side's research allows `what` (see Unlock). */
export const unlocked = (s: Pick<Side, 'research' | 'faction'>, what: Unlock) => effectsOf(s).unlock.includes(what)
/** What a ship needs researched before a side may build it, or null: the two flagship hulls. */
export function hullLock(s: Pick<Side, 'research' | 'faction'>, unit: string): string | null {
  const what: Unlock | null = unit.endsWith('-battleship') ? 'battleship' : unit.endsWith('-capital') ? 'dreadnought' : null
  if (!what || unlocked(s, what)) return null
  return `Needs research: ${treeOf(s.faction).find((t) => t.fx.unlock?.includes(what))!.name}`
}
/** Why a side may not do something only research allows, or null when it may. */
export const unlockWhy = (s: Pick<Side, 'research' | 'faction'>, what: Unlock): string | null =>
  unlocked(s, what) ? null : `Needs research: ${treeOf(s.faction).find((t) => t.fx.unlock?.includes(what))!.name}`

/** The research a side's ships and stations have in every battle (sim.ts FleetSide `techs`). */
export function battleTechs(s: Pick<Side, 'research' | 'faction'>): string[] {
  const out = new Set<string>()
  for (const id of stateOf(s).done) for (const t of gcTech(s.faction, id)?.fx.battle?.(s.faction) ?? []) if (TECH[t]) out.add(t)
  return [...out]
}
/**
 * What that research makes of a unit type in a battle that isn't played out (galaxy.ts autoResolve),
 * as the sim would have it: its hull and shields, and how hard and often its guns hit. (Its speed,
 * reach and regrowth don't count there.)
 */
export function battleMods(techs: readonly string[], t: UnitType): { hull: number; shield: number; dps: number } {
  const e: TechEffect = {}
  for (const id of techs) {
    const x = TECH[id]
    if (!x) continue
    const add = (fx: TechEffect) => {
      for (const [k, v] of Object.entries(fx) as [keyof TechEffect, number][]) e[k] = (e[k] ?? 0) + v
    }
    if (x.for === t.id) add(x.effect)
    if (x.fleet && inScope(x.fleet.to, t)) add(x.fleet.effect)
  }
  return { hull: Math.max(0.2, 1 + (e.hull ?? 0)), shield: 1 + (e.shield ?? 0), dps: (1 + (e.damage ?? 0)) / Math.max(0.3, 1 + (e.cooldown ?? 0)) }
}

/** The worlds of a field's kind a side holds. */
export const fieldWorlds = (g: Galaxy, o: number, field: FieldId) => g.planets.filter((p) => p.owner === o && FIELD_WORLDS[field].includes(p.kind))
/** How fast a side researches in a field: 1, plus its worlds of the field's kind and its institutes. */
export const fieldSpeed = (g: Galaxy, o: number, field: FieldId) => 1 + Math.min(WORLD_MAX, fieldWorlds(g, o, field).length) * WORLD_SPEED + effectsOf(g.sides[o]).lab
/** Whether the galaxy has a world of a field's kind at all: where it has none, the field's last
 * step doesn't ask for one. */
const fieldHasWorlds = (g: Galaxy, field: FieldId) => g.planets.some((p) => FIELD_WORLDS[field].includes(p.kind))

/** The research that rules `id` out for a side, or null: another way out of its fork, researched or
 * in the queue. */
export function gcRuledOut(s: Side, id: string): GcTech | null {
  const t = gcTech(s.faction, id)
  if (!t?.choice) return null
  const r = stateOf(s)
  return treeOf(s.faction).find((x) => x.choice === t.choice && x.id !== id && (r.done.includes(x.id) || r.queue.some((q) => q.id === x.id))) ?? null
}
/**
 * What rules a piece of research out for side `o` whatever its credits: it is done, given up with a
 * fork, a prerequisite is missing (one in the queue is enough: the queue runs in order), or it is
 * its field's last step and the side holds no world of the field's kind.
 */
export function gcLock(g: Galaxy, o: number, id: string): string | null {
  const s = g.sides[o]
  const t = gcTech(s.faction, id)
  if (!t) return 'Unknown research'
  const r = stateOf(s)
  if (r.done.includes(id)) return 'Already researched'
  const out = gcRuledOut(s, id)
  if (out) return `Given up for ${out.name}`
  const missing = (t.requires ?? []).filter((x) => !r.done.includes(x) && !r.queue.some((q) => q.id === x))
  if (missing.length) return `Needs ${missing.map((x) => gcTech(s.faction, x)?.name ?? x).join(' and ')} first`
  if (t.world && fieldHasWorlds(g, t.field) && !fieldWorlds(g, o, t.field).length) return `Needs a world of this field's kind: ${worldNames(t.field)}`
  return null
}
const KIND_NAME: Record<PlanetKind, string> = { city: 'city', crystal: 'crystal', stormgiant: 'storm giant', gas: 'gas giant', icegiant: 'ice giant', jungle: 'jungle', ocean: 'ocean', lava: 'volcanic', toxic: 'toxic', desert: 'desert', swamp: 'swamp', ice: 'ice', tundra: 'tundra', barren: 'barren' }
/** A field's kinds of world, in words: "a gas giant, ice giant or storm giant". */
export const worldNames = (field: FieldId) => {
  const n = FIELD_WORLDS[field].map((k) => KIND_NAME[k])
  return `${n.slice(0, -1).join(', ')} or ${n[n.length - 1]} world`.replace(/giant world$/, 'giant')
}
/** Why side `o` can't queue research `id` right now, or null when it can. */
export function cantResearchGc(g: Galaxy, o: number, id: string): string | null {
  const s = g.sides[o]
  if (!s?.alive) return 'No such side'
  const lock = gcLock(g, o, id)
  if (lock) return lock
  const r = stateOf(s)
  if (r.queue.some((q) => q.id === id)) return 'Already in the queue'
  if (r.queue.length >= GC_QUEUE) return 'Research queue full'
  if (s.credits < gcTech(s.faction, id)!.cost) return 'Not enough credits'
  return null
}
const LEDGER = 30
function book(g: Galaxy, s: Side, amount: number, what: string) {
  s.ledger.push({ day: Math.floor(g.time / DAY), amount, what })
  if (s.ledger.length > LEDGER) s.ledger.splice(0, s.ledger.length - LEDGER)
}
/** Queue research `id` for side `o`: paid now, researched when its turn comes. */
export function queueResearch(g: Galaxy, o: number, id: string): string | null {
  const why = cantResearchGc(g, o, id)
  if (why) return why
  const s = g.sides[o]
  const t = gcTech(s.faction, id)!
  s.credits -= t.cost
  s.spent.research = (s.spent.research ?? 0) + t.cost
  book(g, s, -t.cost, `Research: ${t.name}`)
  researchOf(s).queue.push({ id, left: t.days * DAY, total: t.days * DAY, paid: t.cost })
  return null
}
/** Call off the research at `index` in side `o`'s queue, for a full refund; whatever was queued on
 * the strength of it goes too. */
export function cancelResearch(g: Galaxy, o: number, index: number): string | null {
  const s = g.sides[o]
  const r = stateOf(s)
  const q = r.queue[index]
  if (!q) return 'Nothing to cancel'
  r.queue.splice(index, 1)
  s.credits += q.paid
  s.spent.research = Math.max(0, (s.spent.research ?? 0) - q.paid)
  book(g, s, q.paid, `Cancelled research: ${gcTech(s.faction, q.id)?.name ?? q.id}`)
  for (let i = r.queue.length - 1; i >= 0; i--) if (r.queue[i] && gcTech(s.faction, r.queue[i].id)?.requires?.includes(q.id)) cancelResearch(g, o, i)
  return null
}
/** Moves every side's research on by `dt` seconds of the galaxy clock, at its field's pace; what
 * finishes is handed to `done`. */
export function tickResearch(g: Galaxy, dt: number, done: (owner: number, id: string) => void) {
  g.sides.forEach((s, o) => {
    const q = s.alive ? s.research?.queue[0] : undefined
    if (!q) return
    const t = gcTech(s.faction, q.id)
    q.left -= dt * (t ? fieldSpeed(g, o, t.field) : 1)
    if (q.left > 0) return
    s.research!.queue.shift()
    // (A new array, so what the old one added up to is worked out again.)
    if (t && !s.research!.done.includes(q.id)) s.research!.done = [...s.research!.done, q.id]
    done(o, q.id)
  })
}
/** Seconds of the galaxy clock until the research at `index` in side `o`'s queue is done, at the
 * pace of its field now. */
export function researchEta(g: Galaxy, o: number, index: number): number {
  const s = g.sides[o]
  let t = 0
  stateOf(s).queue.slice(0, index + 1).forEach((q) => (t += q.left / fieldSpeed(g, o, gcTech(s.faction, q.id)?.field ?? 'industry')))
  return t
}

/** A side's research as saved, made sound: only research its faction has, no fork taken twice. */
export function cleanResearch(s: Side, legacy: boolean): ResearchState {
  const raw = s.research as Partial<ResearchState> | undefined
  const known = (id: unknown): id is string => typeof id === 'string' && !!gcTech(s.faction, id)
  // (Of a fork taken both ways, which no campaign can come by, the first stays.)
  const forks = new Set<string>()
  const done = [...new Set(Array.isArray(raw?.done) ? raw!.done.filter(known) : [])].filter((id) => {
    const c = gcTech(s.faction, id)!.choice
    if (!c) return true
    if (forks.has(c)) return false
    forks.add(c)
    return true
  })
  if (legacy) for (const id of LEGACY) if (!done.includes(id)) done.push(id)
  const queue = (Array.isArray(raw?.queue) ? raw!.queue : [])
    .filter((q) => q && known(q.id) && !done.includes(q.id) && Number.isFinite(q.left) && Number.isFinite(q.total) && q.total > 0)
    .slice(0, GC_QUEUE)
    .map((q) => ({ id: q.id, left: Math.max(0, Math.min(q.total, q.left)), total: q.total, paid: Number.isFinite(q.paid) ? Math.max(0, q.paid) : 0 }))
  return { done, queue }
}

/** How much an AI side wants each field, by how it plays (galaxy.ts galaxyProfile). */
const FIELD_TASTE: Record<'defensive' | 'balanced' | 'offensive', Record<FieldId, number>> = {
  defensive: { fleet: 0.9, industry: 1.1, defence: 1.4, creed: 1 },
  balanced: { fleet: 1.1, industry: 1.2, defence: 0.9, creed: 1 },
  offensive: { fleet: 1.4, industry: 1, defence: 0.6, creed: 1.1 },
}
/**
 * The research an AI side takes next, or null: of what it can start now, the one it wants most. It
 * wants a field by how it plays, cheaper research before dearer, income early (it pays for the
 * rest), a field more for each world of its kind it holds, and the flagship hulls once it has a
 * Capital Yard to build them in. `dice`: a number from 0 up to 1 from its own dice, which settles
 * near-ties and its choice at a fork, so two campaigns from one seed research alike.
 */
export function pickResearch(g: Galaxy, o: number, profile: 'defensive' | 'balanced' | 'offensive', dice: () => number): GcTech | null {
  const s = g.sides[o]
  const taste = FIELD_TASTE[profile]
  const cyard = g.planets.some((p) => p.owner === o && p.base.yards.cyard === 'up')
  let best: GcTech | null = null
  let score = 0
  for (const t of treeOf(s.faction)) {
    if (gcLock(g, o, t.id) || stateOf(s).queue.some((q) => q.id === t.id)) continue
    let v = (taste[t.field] * (1 + 0.15 * Math.min(WORLD_MAX, fieldWorlds(g, o, t.field).length)) * 1000) / t.cost
    if (t.fx.income) v *= 1.5
    if (t.fx.unlock?.includes('battleship') || t.fx.unlock?.includes('dreadnought')) v *= cyard ? 1.8 : 0.5
    if (t.fx.unlock?.includes('rush')) v *= 0.5
    v *= 0.85 + dice() * 0.3
    if (v > score) {
      score = v
      best = t
    }
  }
  return best
}
