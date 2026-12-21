import type { FactionId } from './data.ts'
import { restoreWorld, type BattleSnap } from './snapshot.ts'

// Saved skirmishes: a single-player battle frozen under a name, to load again another day. They are
// kept the way campaigns are (galaxy.ts): in slots in this browser, with an index that lists every
// slot with what the load screen shows. Nothing of it goes to the server or follows the account.
//
// What a slot holds is the lobby setup and the battle's snapshot (snapshot.ts), whole: the world is
// frozen as it is rather than field by field, so anything the simulation learns to keep is saved
// with it. A late battle is half a megabyte of text and more, and a browser gives a site about five
// million characters in all, so a slot is stored gzipped (about a twelfth the size), where the
// browser can compress; otherwise as it is.
//
// This file has no React and no browser-only imports: scripts/empires-saves.ts runs it under Node
// with a store of its own.

/** The version of what a slot holds (the wrapper; the world inside carries its own, snapshot.ts). */
export const SAVE_V = 1
/** Named saves a browser keeps at most. The quicksave has a slot of its own on top. */
export const SAVE_SLOTS = 20
/** The quicksave's slot. */
export const QUICK = 'quick'
export const QUICK_NAME = 'Quicksave'

/** A player in a saved battle, for the list: its side, and which one was ours. */
export type SaveSide = { faction: FactionId; team: number; you?: boolean }
/** What the load screen shows of a slot. `size`: characters it takes in the browser's storage. */
export type SkirmishInfo = { id: string; name: string; savedAt: number; map: string; sides: SaveSide[]; time: number; size: number; v: number }
export type SkirmishSave<S> = { v: number; setup: S; snap: BattleSnap }
/** What a battle says of itself when it is saved. */
export type SaveMeta = { name: string; map: string; sides: SaveSide[]; time: number }

/** Just what a save needs of a browser's storage, so a check can bring its own. */
export type SaveStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

const INDEX = 'mvlos.empires.skirmishes'
const SLOT = (id: string) => `mvlos.empires.skirmish.${id}`
const newId = () => `${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`

/** This browser's storage, or null where there is none to be had (blocked, or not a browser). */
function browserStore(): SaveStore | null {
  try {
    return typeof localStorage === 'object' && localStorage ? localStorage : null
  } catch {
    return null
  }
}

function readIndex(store: SaveStore | null): SkirmishInfo[] {
  try {
    const v = JSON.parse(store?.getItem(INDEX) ?? '[]') as SkirmishInfo[]
    return Array.isArray(v) ? v.filter((x) => x && typeof x.id === 'string' && typeof x.name === 'string' && Array.isArray(x.sides)) : []
  } catch {
    return []
  }
}

/** Every saved skirmish, newest first (the quicksave among them). */
export function listSkirmishes(store: SaveStore | null = browserStore()): SkirmishInfo[] {
  return readIndex(store).sort((a, b) => b.savedAt - a.savedAt)
}

// --- Packing -------------------------------------------------------------------------------------------

type Streams = { CompressionStream?: new (f: 'gzip') => TransformStream<Uint8Array, Uint8Array>; DecompressionStream?: new (f: 'gzip') => TransformStream<Uint8Array, Uint8Array> }
const streams = globalThis as unknown as Streams

async function through(data: Uint8Array, t: TransformStream<Uint8Array, Uint8Array>): Promise<Uint8Array> {
  return new Uint8Array(await new Response(new Blob([data as BlobPart]).stream().pipeThrough(t)).arrayBuffer())
}

// Storage holds text, in 16-bit characters. Bytes are written 15 bits to a character, from 0x20
// up: that stays clear of control characters and of the surrogate range, so any browser keeps the
// text exactly as written.
function bytesToText(b: Uint8Array): string {
  const parts: string[] = []
  let chunk: number[] = []
  let acc = 0
  let bits = 0
  for (let i = 0; i < b.length; i++) {
    acc = (acc << 8) | b[i]
    bits += 8
    if (bits >= 15) {
      bits -= 15
      chunk.push(((acc >> bits) & 0x7fff) + 0x20)
      acc &= (1 << bits) - 1
      if (chunk.length === 8192) {
        parts.push(String.fromCharCode(...chunk))
        chunk = []
      }
    }
  }
  if (bits) chunk.push(((acc << (15 - bits)) & 0x7fff) + 0x20)
  parts.push(String.fromCharCode(...chunk))
  return parts.join('')
}
function textToBytes(s: string, from: number, n: number): Uint8Array {
  const out = new Uint8Array(n)
  let acc = 0
  let bits = 0
  let o = 0
  for (let i = from; i < s.length && o < n; i++) {
    acc = (acc << 15) | (s.charCodeAt(i) - 0x20)
    bits += 15
    while (bits >= 8 && o < n) {
      bits -= 8
      out[o++] = (acc >> bits) & 0xff
    }
    acc &= (1 << bits) - 1
  }
  return out
}

/** A save as the text a slot holds: `z<bytes>:` and the gzipped JSON, or `j` and the JSON as it is. */
export async function packSave(save: SkirmishSave<unknown>): Promise<string> {
  const json = JSON.stringify(save)
  if (streams.CompressionStream) {
    try {
      const z = await through(new TextEncoder().encode(json), new streams.CompressionStream('gzip'))
      return `z${z.length}:${bytesToText(z)}`
    } catch {
      // No gzip after all: stored as it is.
    }
  }
  return `j${json}`
}

/** The save in a slot's text, or null when it can't be read. */
export async function unpackSave<S>(text: string): Promise<SkirmishSave<S> | null> {
  try {
    if (text[0] === 'j') return JSON.parse(text.slice(1)) as SkirmishSave<S>
    if (text[0] !== 'z' || !streams.DecompressionStream) return null
    const colon = text.indexOf(':')
    const n = Number(text.slice(1, colon))
    if (colon < 0 || !Number.isInteger(n) || n < 0) return null
    const raw = await through(textToBytes(text, colon + 1, n), new streams.DecompressionStream('gzip'))
    return JSON.parse(new TextDecoder().decode(raw)) as SkirmishSave<S>
  } catch {
    return null
  }
}

// --- Saving and loading --------------------------------------------------------------------------------

/** Why a save didn't happen: every slot taken, the browser's storage full, or no storage at all. */
export type SaveFail = 'slots' | 'full' | 'blocked'
export const SAVE_FAIL: Record<SaveFail, string> = {
  slots: `All ${SAVE_SLOTS} save slots are in use: save over one, or delete one first.`,
  full: 'Could not save: this browser\'s storage is full. Delete an older save and try again. The battle carries on.',
  blocked: 'Could not save: this browser doesn\'t let the game keep anything (private mode, or storage switched off). The battle carries on.',
}

/** A store that refused a save: full, or one that keeps nothing at all? One that takes a small
 * write, or already holds something (a store filled to the last character takes not even that),
 * is full. */
function whyNot(store: SaveStore): SaveFail {
  const k = 'mvlos.empires.skirmish-probe'
  try {
    store.setItem(k, '1')
    store.removeItem(k)
    return 'full'
  } catch {
    // Not even that.
  }
  try {
    return ((store as Partial<Storage>).length ?? 0) > 0 || store.getItem(INDEX) !== null ? 'full' : 'blocked'
  } catch {
    return 'blocked'
  }
}

/**
 * Saves a battle: into the slot `id` (over what it held), or a new one. A slot is replaced in one
 * go, so a save that doesn't fit leaves the one it was to replace as it was.
 */
export async function saveSkirmishGame<S>(meta: SaveMeta, setup: S, snap: BattleSnap, id?: string, store: SaveStore | null = browserStore()): Promise<{ ok: true; info: SkirmishInfo } | { ok: false; why: SaveFail }> {
  if (!store) return { ok: false, why: 'blocked' }
  const index = readIndex(store)
  if (id === undefined && index.filter((x) => x.id !== QUICK).length >= SAVE_SLOTS) return { ok: false, why: 'slots' }
  const text = await packSave({ v: SAVE_V, setup, snap })
  const slot = id ?? newId()
  const info: SkirmishInfo = { id: slot, name: (slot === QUICK ? QUICK_NAME : meta.name.trim().slice(0, 40)) || 'Skirmish', savedAt: Date.now(), map: meta.map, sides: meta.sides, time: meta.time, size: text.length, v: SAVE_V }
  try {
    store.setItem(SLOT(slot), text)
  } catch {
    return { ok: false, why: whyNot(store) }
  }
  try {
    store.setItem(INDEX, JSON.stringify([info, ...readIndex(store).filter((x) => x.id !== slot)]))
  } catch {
    // The slot went in and the list didn't: a new slot nobody could find is taken out again. (Over
    // an old save, the list still names it, with what it said before.)
    if (!index.some((x) => x.id === slot)) {
      try {
        store.removeItem(SLOT(slot))
      } catch {
        // Nothing more to do.
      }
      return { ok: false, why: 'full' }
    }
  }
  return { ok: true, info }
}

/** Why a save can't be loaded: gone, from a version of the game that can't carry it on (older, or
 * newer than this page), or unreadable. */
export type LoadFail = 'missing' | 'outdated' | 'newer' | 'damaged'
export const LOAD_FAIL: Record<LoadFail, string> = {
  missing: 'This save is no longer in this browser\'s storage.',
  outdated: 'This battle was saved by an older version of the game and can\'t be carried on.',
  newer: 'This battle was saved by a newer version of the game: reload the page to load it.',
  damaged: 'This save can\'t be read.',
}

/**
 * A saved battle, checked: the world in it must restore (older snapshots are brought up to date by
 * restoreWorld where it can), so a save that can't be carried on is refused here, before the battle
 * being played is given up for it.
 */
export async function loadSkirmishGame<S>(id: string, store: SaveStore | null = browserStore()): Promise<{ ok: true; save: SkirmishSave<S> } | { ok: false; why: LoadFail }> {
  let text: string | null = null
  try {
    text = store?.getItem(SLOT(id)) ?? null
  } catch {
    // Storage blocked: as good as gone.
  }
  if (text === null) return { ok: false, why: 'missing' }
  const save = await unpackSave<S>(text)
  if (!save || typeof save !== 'object' || typeof save.v !== 'number' || !save.setup || typeof save.snap?.world !== 'string' || !Array.isArray(save.snap.brains)) return { ok: false, why: 'damaged' }
  if (save.v > SAVE_V) return { ok: false, why: 'newer' }
  if (!restoreWorld(save.snap.world)) {
    // A world that parses and names a version is one this game has moved on from.
    let versioned = false
    try {
      versioned = typeof (JSON.parse(save.snap.world) as { v?: unknown })?.v === 'number'
    } catch {
      // Not even JSON.
    }
    return { ok: false, why: versioned ? 'outdated' : 'damaged' }
  }
  return { ok: true, save }
}

export function deleteSkirmish(id: string, store: SaveStore | null = browserStore()) {
  if (!store) return
  try {
    store.removeItem(SLOT(id))
    store.setItem(INDEX, JSON.stringify(readIndex(store).filter((x) => x.id !== id)))
  } catch {
    // Nothing to remove, or nowhere to say so.
  }
}

/** "12:05" of battle time. */
export const battleClock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`
