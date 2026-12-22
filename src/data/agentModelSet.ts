// A set of models that follows the account and is merged model by model: the starred models
// (agentFavourites.ts) and the hidden ones (agentHidden.ts). The rules only, no storage, so node
// scripts can check them (scripts/agents-model-names.ts).
//
// Every model ever put in a set has an entry: on or off (taken out again), with a change counter
// (`at`). Per model, the higher counter wins; taking one out is an entry like any other, so it
// sticks however late an older copy that still has it turns up. A change made here counts on from
// the entry it changes, so a device whose clock runs behind still wins with a later change.

export type Entry = { on: boolean; at: number }
export type ModelSet = { models: Record<string, Entry> }

export const EMPTY_SET: ModelSet = { models: {} }
export const validName = (n: unknown): n is string => typeof n === 'string' && n.length > 0 && n.length <= 160

/** Whether `a` wins over `b`: the higher counter; a tie goes to "off", the same on every device. */
export const wins = (a: Entry, b: Entry) => (a.at !== b.at ? a.at > b.at : !a.on && b.on)

/** At most `max` entries: the "off" ones go first, the longest unchanged first. */
export function capped(models: Record<string, Entry>, max: number): Record<string, Entry> {
  const names = Object.keys(models)
  if (names.length <= max) return models
  const keep = names.sort((a, b) => Number(models[b].on) - Number(models[a].on) || models[b].at - models[a].at || (a < b ? -1 : 1)).slice(0, max)
  return Object.fromEntries(keep.map((n) => [n, models[n]]))
}

/** Reads a set; anything that isn't one counts as empty. */
export function normalizeSet(v: unknown, max: number): ModelSet {
  const raw = v && typeof v === 'object' && !Array.isArray(v) ? (v as { models?: unknown }).models : null
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return EMPTY_SET
  const models: Record<string, Entry> = {}
  for (const [name, e] of Object.entries(raw as Record<string, Partial<Entry>>))
    if (validName(name) && e && typeof e === 'object' && typeof e.at === 'number' && Number.isFinite(e.at)) models[name] = { on: e.on === true, at: e.at }
  return { models: capped(models, max) }
}

/** Per model, the side that changed it last wins; a model only one side has is kept. */
export function mergeSets(local: ModelSet, remote: ModelSet, max: number): ModelSet {
  const models = { ...remote.models }
  for (const [name, l] of Object.entries(local.models)) if (!models[name] || wins(l, models[name])) models[name] = l
  return { models: capped(models, max) }
}

/** The models that are in the set, in the order they were put in. */
export function onNames(set: ModelSet): string[] {
  return Object.entries(set.models)
    .filter(([, e]) => e.on)
    .sort(([a, x], [b, y]) => x.at - y.at || (a < b ? -1 : 1))
    .map(([n]) => n)
}

/** `set` with each of `names` in or out, counting on from its entry (whatever the clock says). */
export function withEntries(set: ModelSet, names: string[], on: boolean, max: number, now = Date.now()): ModelSet {
  const changed = names.filter((n) => validName(n) && !!set.models[n]?.on !== on)
  if (!changed.length) return set
  const models = { ...set.models }
  for (const n of changed) models[n] = { on, at: Math.max(now, (models[n]?.at ?? 0) + 1) }
  return { models: capped(models, max) }
}

/** The models a picker lists: the hidden ones left out, but never the one in use (`keep`). */
export function shownModels<M extends { name: string }>(models: M[], hidden: readonly string[], keep?: string | null): M[] {
  if (!hidden.length) return models
  const out = new Set(hidden)
  return models.filter((m) => m.name === keep || !out.has(m.name))
}
