import { useSyncExternalStore } from 'react'
import { synced } from '../os/synced'
import { EMPTY_SET, mergeSets, normalizeSet, onNames, validName, wins, withEntries, type Entry, type ModelSet } from './agentModelSet'

/** A synced model set (agentModelSet.ts) under `key`, with at most `max` entries. */
export function syncedModelSet(key: string, max: number) {
  const merge = (l: ModelSet, r: ModelSet) => mergeSets(l, r, max)
  const store = synced<ModelSet>(key, EMPTY_SET, { normalize: (v) => normalizeSet(v, max), merge, mergeTabs: true })
  let namesOf = store.get()
  let cached = onNames(namesOf)
  /** The models in the set, in the order put in (the same array until they change). */
  const names = (): string[] => {
    const set = store.get()
    if (set !== namesOf) (namesOf = set), (cached = onNames(set))
    return cached
  }
  /**
   * The entries changed in this tab. Another tab's save is taken as it is (synced's storage event),
   * and one made at the same moment as a change here may not have had it yet: these are merged back
   * in whenever a copy from elsewhere arrives without them, so neither tab's change is lost.
   */
  const mine: Record<string, Entry> = {}
  store.onRemote((set) => {
    if (Object.entries(mine).some(([n, e]) => !set.models[n] || wins(e, set.models[n]))) store.set((s) => merge({ models: mine }, s))
  })
  /** Puts these models in the set, or takes them out. */
  const put = (list: string[], on: boolean) =>
    store.set((s) => {
      const next = withEntries(s, list, on, max)
      for (const n of list) if (next !== s && validName(n) && next.models[n]) mine[n] = next.models[n]
      return next
    })
  return { store, names, put, useNames: () => useSyncExternalStore(store.subscribe, names) }
}
