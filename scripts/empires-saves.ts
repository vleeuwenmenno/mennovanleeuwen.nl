// Checks Empires At War's saved skirmishes (src/apps/games/empires/skirmishSaves.ts): a battle
// saved and loaded again must go on exactly as the one that was never saved, and the slots must
// behave when the browser's storage is full, blocked, or holds saves from other versions.
//
//   node scripts/empires-saves.ts [minutes before the save] [minutes after it]
//
// 1. A battle with six AI admirals runs N minutes and is saved the way the game saves it: through
//    saveSkirmishGame into a store (here one in memory), gzipped. It is loaded into a fresh world
//    with fresh admirals, and both run M minutes more: their state hashes must agree all the way.
//    It prints how big that save is, as text and as stored.
// 2. The same without gzip (a browser that can't compress stores the text as it is).
// 3. The slots: the cap on named saves, saving over one, the quicksave's own slot, deleting, a
//    store that is full (the save it was to replace stays loadable), one that takes nothing, and
//    none at all.
// 4. Versions: a world saved before there was one ship size loads when it was fought at Big sizes
//    and is refused as saved by an older version at Classic ones; a save from a newer game and a
//    damaged one are refused too.

import { MAPS } from '../src/apps/games/empires/maps.ts'
import { STEP, newWorld, stateHash, tick, type World } from '../src/apps/games/empires/sim.ts'
import { PROFILE_IDS, newBrain, think, type Brain } from '../src/apps/games/empires/ai.ts'
import { restoreBrain, restoreWorld, snapBrain, snapshotWorld, type BattleSnap } from '../src/apps/games/empires/snapshot.ts'
import { QUICK, SAVE_SLOTS, SAVE_V, deleteSkirmish, listSkirmishes, loadSkirmishGame, packSave, saveSkirmishGame, unpackSave, type SaveMeta, type SaveStore } from '../src/apps/games/empires/skirmishSaves.ts'
import type { FactionId } from '../src/apps/games/empires/data.ts'

const before = Number(process.argv[2] ?? 14)
const after = Number(process.argv[3] ?? 3)

let failed = false
const fail = (msg: string) => {
  console.error(`FAILED: ${msg}`)
  failed = true
}

/** A browser's storage in memory, with room for `quota` characters (keys and values). */
class MemStore implements SaveStore {
  items = new Map<string, string>()
  quota: number
  constructor(quota = Infinity) {
    this.quota = quota
  }
  used() {
    let n = 0
    for (const [k, v] of this.items) n += k.length + v.length
    return n
  }
  getItem(k: string) {
    return this.items.get(k) ?? null
  }
  setItem(k: string, v: string) {
    const old = this.items.get(k)
    if (this.used() - (old === undefined ? 0 : k.length + old.length) + k.length + v.length > this.quota) throw new Error('QuotaExceededError')
    this.items.set(k, v)
  }
  removeItem(k: string) {
    this.items.delete(k)
  }
}

type Copy = { w: World; brains: Brain[] }
const map = MAPS.find((m) => m.spawns.length === 6) ?? MAPS[0]
const factions: FactionId[] = ['republic', 'droid', 'swarm']
const seats = map.spawns.map((_, i) => ({ faction: factions[i % 3], team: i % 2, spawn: i }))
const make = (): Copy => ({
  w: newWorld(map, seats, { seed: 9001, credits: 10000 }),
  brains: seats.map((_, i) => newBrain(i, 'hard', PROFILE_IDS[i % PROFILE_IDS.length])),
})
const step = (c: Copy) => {
  for (const b of c.brains) think(c.w, b, STEP)
  tick(c.w)
  c.w.events.length = 0
}
/** The battle as the game freezes it (EmpiresAtWar.tsx `freeze`). */
const snapOf = (c: Copy): BattleSnap => ({
  world: snapshotWorld(c.w),
  brains: c.brains.map(snapBrain),
  cam: { x: c.w.w / 2, y: c.w.h / 2, zoom: 0.4 },
  sel: c.w.units.filter((u) => !u.dead && u.owner === 0).slice(0, 12).map((u) => u.id),
  groups: [['1', c.w.units.filter((u) => !u.dead && u.owner === 0).slice(0, 5).map((u) => u.id)]],
  speed: 2,
})
const metaOf = (c: Copy, name: string): SaveMeta => ({ name, map: c.w.map.name, sides: seats.map((s, i) => ({ faction: s.faction, team: s.team, ...(i === 0 ? { you: true } : {}) })), time: c.w.time })
const setup = { map: map.id, credits: 10000, slots: seats.map((s, i) => ({ kind: i ? 'ai' : 'you', faction: s.faction, team: s.team })) }
const thaw = (snap: BattleSnap): Copy | null => {
  const w = restoreWorld(snap.world)
  return w ? { w, brains: snap.brains.map(restoreBrain) } : null
}

// --- 1 and 2: the round trip -------------------------------------------------------------------------

const a = make()
const started = performance.now()
const ticksBefore = Math.round((before * 60) / STEP)
for (let t = 1; t <= ticksBefore && a.w.winner === -1; t++) step(a)
if (a.w.winner !== -1) fail(`the battle was over before the save, at ${(a.w.time / 60).toFixed(1)} min: nothing was checked`)
const alive = a.w.units.filter((u) => !u.dead).length
const ships = a.w.units.filter((u) => !u.dead).reduce((n, u) => n + 1 + (u.t.squad && u.t.squad > 1 ? u.t.squad - 1 : 0), 0)

const store = new MemStore()
const snap = snapOf(a)
const rawSize = JSON.stringify({ v: SAVE_V, setup, snap }).length
const saved = await saveSkirmishGame(metaOf(a, 'Round trip'), setup, snap, undefined, store)
if (!saved.ok) throw new Error(`the save failed: ${saved.why}`)
console.log(`${map.name}: saved at ${(a.w.time / 60).toFixed(1)} min with ${alive} units alive (${ships} ships, counting every fighter of a squadron), ${a.w.shots.length} shots in flight`)
console.log(`save size: ${(rawSize / 1024).toFixed(0)} K characters as text, ${(saved.info.size / 1024).toFixed(0)} K characters stored (gzipped, ${(rawSize / saved.info.size).toFixed(1)} times smaller); ${SAVE_SLOTS} slots and a quicksave of that size take ${(((SAVE_SLOTS + 1) * saved.info.size) / 1024 / 1024).toFixed(2)} M of a browser's 5 M`)

const loaded = await loadSkirmishGame<typeof setup>(saved.info.id, store)
if (!loaded.ok) throw new Error(`the save did not load: ${loaded.why}`)
if (JSON.stringify(loaded.save.setup) !== JSON.stringify(setup)) fail('the lobby setup came back different')
if (JSON.stringify(loaded.save.snap) !== JSON.stringify(snap)) fail('the snapshot came back different from what was saved')
const b = thaw(loaded.save.snap)
if (!b) throw new Error('the loaded world did not restore')
// Without gzip: what a browser that can't compress stores.
const g = globalThis as unknown as { CompressionStream?: unknown }
const gz = g.CompressionStream
g.CompressionStream = undefined
const plainText = await packSave({ v: SAVE_V, setup, snap })
g.CompressionStream = gz
if (plainText[0] !== 'j') fail('without CompressionStream the save is not stored as plain text')
const plain = await unpackSave<typeof setup>(plainText)
const c = plain ? thaw(plain.snap) : null
if (!c) throw new Error('the save stored without gzip did not load')

if (stateHash(b.w) !== stateHash(a.w) || stateHash(c.w) !== stateHash(a.w)) fail('a loaded battle differs from the saved one before a single tick')
const ticksAfter = Math.round((after * 60) / STEP)
let compared = 0
for (let t = 1; t <= ticksAfter && a.w.winner === -1 && !failed; t++) {
  step(a)
  step(b)
  step(c)
  if (t % 30 === 0 || t === ticksAfter) {
    compared++
    const h = stateHash(a.w)
    if (stateHash(b.w) !== h) fail(`the loaded battle drifted from the unsaved one ${t} ticks (${(t * STEP).toFixed(1)} s) after the save`)
    else if (stateHash(c.w) !== h) fail(`the battle loaded from a save without gzip drifted ${t} ticks after the save`)
  }
}
if (!compared) fail('the battle ended at the save: nothing was compared after it')
if (b.w.winner !== a.w.winner) fail('the loaded battle ended differently')
console.log(`played on ${(compared ? (a.w.time / 60 - before) : 0).toFixed(1)} min in three copies (unsaved, loaded, loaded without gzip): ${compared} hashes compared, final hash ${stateHash(a.w).toString(16)}, ${((performance.now() - started) / 1000).toFixed(1)} s`)

// --- 3: the slots --------------------------------------------------------------------------------------

// A small battle for these: the slots don't care how big it is.
const small = make()
for (let t = 0; t < 40; t++) step(small)
const smallSnap = snapOf(small)
{
  const s = new MemStore()
  const ids: string[] = []
  for (let i = 0; i < SAVE_SLOTS; i++) {
    const r = await saveSkirmishGame(metaOf(small, `Save ${i + 1}`), setup, smallSnap, undefined, s)
    if (!r.ok) throw new Error(`save ${i + 1} of ${SAVE_SLOTS} failed: ${r.why}`)
    ids.push(r.info.id)
  }
  if (new Set(ids).size !== SAVE_SLOTS) fail('two saves were given the same slot')
  const over = await saveSkirmishGame(metaOf(small, 'One too many'), setup, smallSnap, undefined, s)
  if (over.ok || over.why !== 'slots') fail(`a save past the ${SAVE_SLOTS} slots was not refused`)
  const quick = await saveSkirmishGame(metaOf(small, 'ignored'), setup, smallSnap, QUICK, s)
  if (!quick.ok || quick.info.name !== 'Quicksave') fail('the quicksave has no slot of its own beside the named ones')
  const again = await saveSkirmishGame(metaOf(small, 'Renamed'), setup, smallSnap, ids[3], s)
  if (!again.ok || listSkirmishes(s).length !== SAVE_SLOTS + 1 || listSkirmishes(s).find((x) => x.id === ids[3])?.name !== 'Renamed') fail('saving over a slot did not replace it')
  const list = listSkirmishes(s)
  const first = list[0]
  if (first.map !== map.name || first.sides.length !== seats.length || !first.sides[0].you || Math.abs(first.time - small.w.time) > 1e-9 || !(first.savedAt > 0)) fail('the list does not say what was saved (map, sides, battle time, date)')
  if (list.some((x, i) => i > 0 && x.savedAt > list[i - 1].savedAt)) fail('the list is not newest first')
  deleteSkirmish(ids[0], s)
  if (listSkirmishes(s).some((x) => x.id === ids[0]) || (await loadSkirmishGame(ids[0], s)).ok) fail('a deleted save is still there')
  if (!(await saveSkirmishGame(metaOf(small, 'After a delete'), setup, smallSnap, undefined, s)).ok) fail('deleting a save did not free its slot')
  if (!(await loadSkirmishGame(QUICK, s)).ok) fail('the quicksave did not load')
}
{
  // A full store: room for one small save and the list, and no more.
  const one = (await packSave({ v: SAVE_V, setup, snap: smallSnap })).length
  const s = new MemStore(one + 2000)
  const first = await saveSkirmishGame(metaOf(small, 'Fits'), setup, smallSnap, undefined, s)
  if (!first.ok) throw new Error(`the save that fits failed: ${first.why}`)
  const second = await saveSkirmishGame(metaOf(small, 'Does not fit'), setup, smallSnap, undefined, s)
  if (second.ok || second.why !== 'full') fail('a save into a full store was not refused as full')
  if (listSkirmishes(s).length !== 1 || s.items.size !== 2) fail('a save that did not fit left something behind')
  // Saving a much bigger battle over the one that fits fails, and the old one is still whole.
  const big = await saveSkirmishGame(metaOf(a, 'Too big'), setup, snap, first.info.id, s)
  const kept = await loadSkirmishGame<typeof setup>(first.info.id, s)
  if (big.ok || big.why !== 'full') fail('a save too big for the store was not refused as full')
  if (!kept.ok || kept.save.snap.world !== smallSnap.world || listSkirmishes(s)[0].name !== 'Fits') fail('a failed save over a slot damaged the save that was there')
  // Filled to the last character, so that not even a one-character write fits: still "full".
  s.setItem('pad', 'x'.repeat(s.quota - s.used() - 3))
  const brim = await saveSkirmishGame(metaOf(small, 'Brim'), setup, smallSnap, undefined, s)
  if (brim.ok || brim.why !== 'full') fail('a store filled to the last character was not reported as full')
  // A store that takes nothing, and no store at all.
  const blocked = await saveSkirmishGame(metaOf(small, 'Blocked'), setup, smallSnap, undefined, new MemStore(0))
  if (blocked.ok || blocked.why !== 'blocked') fail('a store that takes nothing was not reported as blocked')
  const none = await saveSkirmishGame(metaOf(small, 'None'), setup, smallSnap, undefined, null)
  if (none.ok || none.why !== 'blocked' || listSkirmishes(null).length || (await loadSkirmishGame('x', null)).ok) fail('without any storage, saving, listing or loading did not fail quietly')
  const throwing: SaveStore = { getItem: () => { throw new Error('SecurityError') }, setItem: () => { throw new Error('SecurityError') }, removeItem: () => { throw new Error('SecurityError') } }
  const t = await saveSkirmishGame(metaOf(small, 'Throws'), setup, smallSnap, undefined, throwing)
  deleteSkirmish('x', throwing)
  if (t.ok || t.why !== 'blocked' || listSkirmishes(throwing).length || (await loadSkirmishGame('x', throwing)).ok) fail('a store that throws on every call was not handled')
}

// --- 4: versions -----------------------------------------------------------------------------------------

{
  const s = new MemStore()
  const world = JSON.parse(smallSnap.world)
  const put = async (id: string, save: unknown) => s.setItem(`mvlos.empires.skirmish.${id}`, await packSave(save as Parameters<typeof packSave>[0]))
  const asOld = (sizes?: string) => JSON.stringify({ ...world, v: 1, ...(sizes ? { sizes } : {}) })
  await put('big', { v: SAVE_V, setup, snap: { ...smallSnap, world: asOld('big') } })
  await put('classic', { v: SAVE_V, setup, snap: { ...smallSnap, world: asOld('classic') } })
  await put('newer', { v: SAVE_V + 1, setup, snap: smallSnap })
  await put('nosnap', { v: SAVE_V, setup })
  s.setItem('mvlos.empires.skirmish.junk', 'z12:not gzip at all')
  s.setItem('mvlos.empires.skirmish.cut', (await packSave({ v: SAVE_V, setup, snap: smallSnap })).slice(0, 400))
  const big = await loadSkirmishGame<typeof setup>('big', s)
  const bigWorld = big.ok ? restoreWorld(big.save.snap.world) : null
  if (!bigWorld || stateHash(bigWorld) !== stateHash(small.w)) fail('a save from an older version that can be brought up to date did not load as the same battle')
  const why = async (id: string) => {
    const r = await loadSkirmishGame(id, s)
    return r.ok ? 'ok' : r.why
  }
  if ((await why('classic')) !== 'outdated') fail('a save from an older version that cannot be carried on is not refused as outdated')
  if ((await why('newer')) !== 'newer') fail('a save from a newer version is not refused as newer')
  if ((await why('nosnap')) !== 'damaged' || (await why('junk')) !== 'damaged' || (await why('cut')) !== 'damaged') fail('a damaged save is not refused as damaged')
  if ((await why('gone')) !== 'missing') fail('a slot that is not there is not reported missing')
}

if (failed) process.exit(1)
console.log('saves round-trip: the loaded battle stays in step with the unsaved one; slots, full and blocked storage, and saves from other versions behave')
