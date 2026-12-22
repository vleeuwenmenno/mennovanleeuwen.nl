import { readFileSync } from 'node:fs'
import { appSetting, setAppSetting } from './db.ts'
import { guardedFetch, readCapped } from './egress.ts'
import { privateFetch, withoutPrivateRequest } from './privateRequest.ts'

// What `anthropic/` and `openai/` models cost, in US dollars per million tokens, from models.dev
// (https://models.dev/api.json; https://github.com/sst/models.dev, MIT licence). The list is fetched
// at most once a day, without a key, an account or anything else about who asks. modelPrices.json
// is a trimmed snapshot of it (scripts/update-model-prices.ts), used until a fetch works and for
// models the list no longer has. MODELS_DEV_URL points at a stand-in for tests; `off` never fetches.

const PROVIDERS = ['anthropic', 'openai'] as const
type Provider = (typeof PROVIDERS)[number]

type Rates = { input: number; output: number; cache_read?: number; cache_write?: number }
/** `tiers`: the rates of a call whose whole input is over `size` tokens. */
export type Price = Rates & { tiers?: (Rates & { tier: { type: 'context'; size: number } })[] }
export type PriceTable = Record<Provider, Record<string, Price>>

const URL_DEFAULT = 'https://models.dev/api.json'
/** The list is some 7 MB; more than this is not it. */
const MAX_BYTES = 32 * 1024 * 1024
const DAY = 86_400_000
const STORED = 'model_prices'

const object = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null)
/** A believable rate: dollars per million tokens. */
const rate = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 10_000 ? v : undefined)

function rates(v: unknown): Rates | null {
  const o = object(v)
  const input = rate(o?.input), output = rate(o?.output)
  // Nothing for both ways is a list that does not know, not a free model.
  if (!o || input === undefined || output === undefined || (!input && !output)) return null
  const cache_read = rate(o.cache_read), cache_write = rate(o.cache_write)
  return { input, output, ...(cache_read !== undefined ? { cache_read } : {}), ...(cache_write !== undefined ? { cache_write } : {}) }
}

/** One model's `cost` block, or null when it says nothing usable. A tier that is wrong spoils the model: a price that is only half right would be taken for the whole. */
function price(v: unknown): Price | null {
  const base = rates(v)
  if (!base) return null
  const o = object(v)!
  const list = Array.isArray(o.tiers) ? o.tiers : object(o.context_over_200k) ? [{ ...object(o.context_over_200k), tier: { type: 'context', size: 200_000 } }] : []
  const tiers: NonNullable<Price['tiers']> = []
  for (const t of list) {
    const tier = object(object(t)?.tier)
    if (tier?.type !== 'context') continue
    const r = rates(t)
    const size = tier.size
    if (!r || typeof size !== 'number' || !Number.isInteger(size) || size <= 0) return null
    tiers.push({ ...r, tier: { type: 'context', size } })
  }
  return { ...base, ...(tiers.length ? { tiers: tiers.sort((a, b) => a.tier.size - b.tier.size) } : {}) }
}

function models(list: [string, unknown][]): Record<string, Price> {
  const out: Record<string, Price> = {}
  for (const [id, cost] of list.slice(0, 2_000)) {
    if (!/^[\w.:@-]{1,120}$/.test(id) || id === '__proto__') continue
    const p = price(cost)
    if (p) out[id] = p
  }
  return out
}

/** models.dev's api.json, cut down to the two providers' prices; null when it is not that. */
export function trimPrices(raw: unknown): PriceTable | null {
  const table = Object.fromEntries(PROVIDERS.map((p) => [p, models(Object.entries(object(object(object(raw)?.[p])?.models) ?? {}).map(([id, m]) => [id, object(m)?.cost]))])) as PriceTable
  return PROVIDERS.some((p) => Object.keys(table[p]).length) ? table : null
}

/** A list already cut down (the snapshot, and what was fetched and kept). */
const readTable = (v: unknown): PriceTable => Object.fromEntries(PROVIDERS.map((p) => [p, models(Object.entries(object(object(v)?.[p]) ?? {}))])) as PriceTable
const merge = (a: PriceTable, b: PriceTable): PriceTable => ({ anthropic: { ...a.anthropic, ...b.anthropic }, openai: { ...a.openai, ...b.openai } })

let snapshot: PriceTable | null = null
function shipped(): PriceTable {
  if (snapshot) return snapshot
  try {
    snapshot = readTable(JSON.parse(readFileSync(new URL('./modelPrices.json', import.meta.url), 'utf8')))
  } catch (e) {
    console.warn('[agents] no price snapshot:', (e as Error).message)
    snapshot = readTable({})
  }
  return snapshot
}

let current: { table: PriceTable; fetched: PriceTable; at: number } | null = null
function load() {
  if (current) return current
  let fetched = readTable({})
  let at = 0
  try {
    const kept = object(JSON.parse(appSetting(STORED) ?? 'null'))
    if (kept) {
      fetched = readTable(kept.prices)
      at = typeof kept.at === 'number' && kept.at <= Date.now() ? kept.at : 0
    }
  } catch {
    /* a broken row is fetched again */
  }
  current = { table: merge(shipped(), fetched), fetched, at }
  return current
}

let pending: Promise<void> | null = null

/** Fetches the list again when the last try is a day old. Never throws; prices stay as they were when it fails. */
export function refreshPrices(now = Date.now()): Promise<void> {
  const url = process.env.MODELS_DEV_URL || URL_DEFAULT
  if (url === 'off') return Promise.resolve()
  if (pending) return pending
  const state = load()
  if (now - state.at < DAY) return Promise.resolve()
  state.at = now
  // The server's own errand: nobody's session, key or cancellation rides along.
  pending = withoutPrivateRequest(async () => {
    try {
      const init = { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(30_000) }
      // A stand-in named by the operator may be on this machine; the public list goes the guarded way.
      const res = process.env.MODELS_DEV_URL ? await privateFetch(url, init) : await guardedFetch(null, url, init)
      if (!res.ok) {
        await res.body?.cancel()
        throw new Error(`it answered ${res.status}`)
      }
      const fetched = trimPrices(JSON.parse((await readCapped(res, MAX_BYTES)).toString('utf8')))
      if (!fetched) throw new Error('that is not a price list')
      state.fetched = merge(state.fetched, fetched)
      state.table = merge(shipped(), state.fetched)
      setAppSetting(STORED, JSON.stringify({ at: now, prices: state.fetched }))
    } catch (e) {
      console.warn('[agents] model prices not updated:', (e as Error).message)
    }
  }).finally(() => { pending = null })
  return pending
}

/** A model id as a price is looked up: exactly, else without the date it ends in. Nothing that only looks alike. */
export function matchPrice(table: PriceTable, model: string): Price | null {
  const slash = model.indexOf('/')
  const provider = PROVIDERS.find((p) => p === model.slice(0, slash))
  if (!provider) return null
  const id = model.slice(slash + 1)
  const list = table[provider]
  const undated = id.replace(/-(\d{8}|\d{4}-\d{2}-\d{2})$/, '')
  return Object.hasOwn(list, id) ? list[id] : Object.hasOwn(list, undated) ? list[undated] : null
}

/** What a model costs now, or null when nobody says. */
export function priceOf(model: string): Price | null {
  void refreshPrices()
  return matchPrice(load().table, model)
}

export type PricedUsage = { input?: number; cached?: number; cacheWrite?: number; output?: number }

/**
 * A call's cost in dollars, to the millionth, or null when it cannot be known (no price, or no
 * counts). `input` is the whole prompt, the cached and cache-written tokens with it; `output` has the
 * reasoning in it already. A kind of token without a price of its own costs what input costs.
 */
export function costUsd(p: Price | null, u: PricedUsage): number | null {
  if (!p || u.input === undefined || u.output === undefined) return null
  const r = [...(p.tiers ?? [])].reverse().find((t) => u.input! > t.tier.size) ?? p
  const read = Math.min(u.cached ?? 0, u.input)
  const write = Math.min(u.cacheWrite ?? 0, u.input - read)
  // Tokens times dollars per million is millionths of a dollar.
  const micro = (u.input - read - write) * r.input + read * (r.cache_read ?? r.input) + write * (r.cache_write ?? r.input) + u.output * r.output
  return Math.round(micro) / 1e6
}
