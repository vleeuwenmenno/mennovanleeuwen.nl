import { agentSettings, onAgentSettingsRemote } from './agents'
import { capped, mergeSets, normalizeSet, onNames, validName, withEntries, type Entry, type ModelSet } from './agentModelSet'
import { syncedModelSet } from './agentModelSetSync'

// The models starred in the Agents model picker (src/apps/AgentsModelPicker.tsx), in the order
// they were starred: Ctrl+1…9 picks the first nine. They follow the account under a key of their
// own, merged model by model, so starring on one device or tab while another stars, unstars or
// changes any other agents setting keeps both changes.
//
// Every model ever starred has an entry, on (starred) or off (unstarred), with a change counter;
// the merge rules are agentModelSet.ts, shared with the hidden models (agentHidden.ts). The starred
// ones are shown by their counter: the order they were starred in.
//
// They used to be the agents settings' `favoriteModels` (that store has no merge, and a tab still on
// an older release saved its settings without them, which wiped every star). That list is moved
// over once per model: a model the set already has, on or off, is left as it is, so an old copy
// never brings back a star taken off since.

export type FavouriteEntry = Entry
export type FavouriteSet = ModelSet

/** Entries kept at most: the unstarred ones go first, the longest unchanged first. */
const MAX_ENTRIES = 200

export const normalizeFavourites = (v: unknown): FavouriteSet => normalizeSet(v, MAX_ENTRIES)
export const mergeFavourites = (local: FavouriteSet, remote: FavouriteSet): FavouriteSet => mergeSets(local, remote, MAX_ENTRIES)
/** The starred models, in the order they were starred. */
export const starred = onNames
/** `set` with `name` starred or unstarred. */
export const toggled = (set: FavouriteSet, name: string, now = Date.now()): FavouriteSet => withEntries(set, [name], !set.models[name]?.on, MAX_ENTRIES, now)

/** `set` with the models of an older list that it doesn't know yet, starred before anything starred since. */
export function withLegacy(set: FavouriteSet, legacy: unknown): FavouriteSet {
  if (!Array.isArray(legacy)) return set
  const add = [...new Set(legacy.filter(validName))].filter((n) => !set.models[n])
  if (!add.length) return set
  // Counters 1, 2, 3…: in the old order, and below any change made anywhere since.
  const models = { ...set.models }
  add.forEach((n) => (models[n] = { on: true, at: legacy.indexOf(n) + 1 }))
  return { models: capped(models, MAX_ENTRIES) }
}

const set = syncedModelSet('agents:favourites', MAX_ENTRIES)
/** The starred models, in the order they were starred (the same array until they change). */
export const favouriteNames = set.names
/** The starred models, kept up to date. */
export const useFavouriteNames = set.useNames
/** Stars a model, or takes its star off. */
export const toggleFavourite = (name: string) => set.put([name], !set.store.get().models[name]?.on)

/** Moves the agents settings' old list over (no change when every model in it is known). */
const importLegacy = (legacy: unknown) => set.store.set((s) => withLegacy(s, legacy))
importLegacy(agentSettings().favoriteModels)
// An older copy of the settings arriving from the server or another tab may still hold stars made
// on another device before it had this set (or by a tab still on an older release).
onAgentSettingsRemote((s) => importLegacy(s.favoriteModels))
