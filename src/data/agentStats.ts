// Thread stats for nerds (the Agents app's Stats tab and the agents command's /stats): what the
// server measured per model call and tool call (server/agentStats.ts, GET /api/agents/threads/<id>/stats),
// added up for the thread and per turn. Calls saved before stats were kept count as calls, with "—"
// for what they lack.

import { effortPhrase } from './agentModelNames.ts'
import type { VoiceStats } from './callStats.ts'

export type CallStats = {
  provider: 'ollama' | 'chatgpt' | 'openai' | 'anthropic' | 'custom'
  model: string
  effort?: string
  input?: number
  cached?: number
  output?: number
  reasoning?: number
  cacheWrite?: number
  /** US dollars; null: no price known. Only calls to anthropic/ and openai/ have one. */
  cost?: number | null
  /** Worked out later, at today's price: the call is from before costs were kept */
  estimated?: boolean
  ttft?: number
  gen?: number
  promptEval?: number
  load?: number
  ms: number
}
export type StatsCall = { kind: 'reply' | 'compact'; stats: CallStats | null }
export type StatsTool = { name: string; ms: number | null; waited?: number }
export type StatsTurn = { id: number; at: number; text: string; calls: StatsCall[]; tools: StatsTool[] }
export type ThreadStats = { /** Its voice calls, when there were any */ voice?: VoiceStats; model: string; turns: StatsTurn[]; /** The calls of its subagents, which ran in threads of their own */ subagents?: { count: number; calls: StatsCall[] } }

// --- money ------------------------------------------------------------------------------------------

export type SpendProvider = 'anthropic' | 'openai'
/** Dollars. `unpriced`: calls whose model had no known price, so they are in no amount. */
export type ProviderSpend = {
  today: number
  month: number
  total: number
  /** The first UTC day anything was recorded (YYYY-MM-DD), or null */
  since: string | null
  unpriced: number
  /** The balance the account entered, and what the spending since left of it */
  credit: { balance: number; left: number; unpriced: number; at: number; low: number | null } | null
  /** The monthly API credit of a Claude plan, as the account set it: it pays before `credit` does */
  included?: IncludedCredit | null
}
/** `used`: this period, by estimate; it can be over `amount`. `renews`: the day of the month; `renewsAt`: the start of that UTC day. */
export type IncludedCredit = { amount: number; renews: number; used: number; unpriced: number; renewsAt: number }
/**
 * `used` in percent. `name`: what to call it when its length doesn't say; `credit`: a limit in dollars;
 * `estimate`: worked out here, so in fewer digits, and its reset is a UTC day rather than a time.
 */
export type PlanWindow = { used: number; minutes: number | null; resetAt: number | null; name?: string; credit?: { used: number; of: number }; estimate?: boolean }
/** `purchased`: dollars left of credit bought on top of the plan. */
export type PlanUsage = { at: number; windows: PlanWindow[]; purchased?: number }
/** Ollama Cloud's, asked apart from the rest (GET /api/agents/spend/ollama); `error` when Ollama didn't say. */
export type OllamaPlan = { usage: PlanUsage | null; error?: string }
export type Spend = { anthropic: ProviderSpend; openai: ProviderSpend; chatgpt: PlanUsage | null }

/** $12.34, $0.042, $0.0042, <$0.0001. */
export function money(usd: number): string {
  const v = Math.abs(usd)
  const sign = usd < 0 ? '−' : ''
  if (v === 0) return '$0.00'
  if (v < 0.0001) return `${sign}<$0.0001`
  return `${sign}$${v.toFixed(v < 0.01 ? 4 : v < 1 ? 3 : 2)}`
}

export type CostSummary = {
  /** Of the calls with a known cost */
  usd: number
  priced: number
  /** Calls to a paid provider with no known price (or no counts) */
  unknown: number
  /** Of the priced ones, worked out at today's price */
  estimated: number
  /** Calls on a plan (ChatGPT, Ollama Cloud): no price per call */
  included: number
  /** Calls with no stats at all (saved before they were kept) */
  unmeasured: number
  models: { model: string; usd: number; priced: number; unknown: number; estimated: number }[]
}

export function costOf(calls: StatsCall[]): CostSummary {
  const out: CostSummary = { usd: 0, priced: 0, unknown: 0, estimated: 0, included: 0, unmeasured: 0, models: [] }
  for (const { stats: s } of calls) {
    if (!s) out.unmeasured++
    else if (s.provider === 'chatgpt' || s.provider === 'ollama') out.included++
    else if (s.provider === 'anthropic' || s.provider === 'openai') {
      let m = out.models.find((x) => x.model === s.model)
      if (!m) out.models.push((m = { model: s.model, usd: 0, priced: 0, unknown: 0, estimated: 0 }))
      if (typeof s.cost !== 'number') (out.unknown++, m.unknown++)
      else {
        out.usd += s.cost
        out.priced++
        m.usd += s.cost
        m.priced++
        if (s.estimated) (out.estimated++, m.estimated++)
      }
    }
  }
  return out
}

/** "$0.042", "≈$0.042" (worked out later), "$0.042 + unknown", "—". */
const amountText = (c: { usd: number; priced: number; unknown: number; estimated: number }, more = 0) => (c.priced ? `${c.estimated ? '≈' : ''}${money(c.usd)}${c.unknown + more ? ' + unknown' : ''}` : '—')

/** What a set of calls cost, in words; null when no price applies to any of them (a custom API). */
export function costText(c: CostSummary): string | null {
  if (c.priced || c.unknown) return `${amountText(c, c.unmeasured)}${c.included ? ' · other calls included in your plan' : ''}`
  return c.included ? 'Included in your plan' : null
}

/** The same, short, for a turn's line: only where money was spent. */
export const costShort = (calls: StatsCall[]) => {
  const c = costOf(calls)
  return c.priced || c.unknown ? amountText(c) : null
}

/** A model without its provider and release date, for a line that names several. */
const shortModel = (model: string) => model.slice(model.indexOf('/') + 1).replace(/-\d{8}$/, '')

export type StatsSummary = {
  calls: number
  /** Calls with no stats (saved before they were kept) */
  unmeasured: number
  toolCalls: number
  llmMs: number
  toolMs: number
  /** Of the tool time, waiting for the user to allow a change or answer a form */
  waitedMs: number
  ttftAvg: number | null
  /** Output tokens over the time spent writing them */
  tokPerSec: number | null
  /** Cached over input tokens, only over the calls whose provider says; null when none does */
  cacheHit: number | null
  /** Input tokens of the calls that report a cache figure */
  cacheInput: number
  input: number
  output: number
  /** Null when no call reported reasoning tokens */
  reasoning: number | null
  providers: CallStats['provider'][]
  cost: CostSummary
}

export function summarize(calls: StatsCall[], tools: StatsTool[]): StatsSummary {
  const measured = calls.flatMap((c) => (c.stats ? [c.stats] : []))
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)
  const ttfts = measured.flatMap((s) => (typeof s.ttft === 'number' ? [s.ttft] : []))
  const writing = measured.filter((s) => typeof s.output === 'number' && typeof s.gen === 'number' && s.gen > 0)
  const genMs = sum(writing.map((s) => s.gen!))
  const cachedCalls = measured.filter((s) => typeof s.cached === 'number' && typeof s.input === 'number')
  const cacheInput = sum(cachedCalls.map((s) => s.input!))
  const withReasoning = measured.filter((s) => typeof s.reasoning === 'number')
  return {
    calls: calls.length,
    unmeasured: calls.length - measured.length,
    toolCalls: tools.length,
    llmMs: sum(measured.map((s) => s.ms)),
    toolMs: sum(tools.map((t) => t.ms ?? 0)),
    waitedMs: sum(tools.map((t) => t.waited ?? 0)),
    ttftAvg: ttfts.length ? sum(ttfts) / ttfts.length : null,
    tokPerSec: genMs > 0 ? sum(writing.map((s) => s.output!)) / (genMs / 1000) : null,
    cacheHit: cacheInput > 0 ? sum(cachedCalls.map((s) => s.cached!)) / cacheInput : null,
    cacheInput,
    input: sum(measured.map((s) => s.input ?? 0)),
    output: sum(measured.map((s) => s.output ?? 0)),
    reasoning: withReasoning.length ? sum(withReasoning.map((s) => s.reasoning!)) : null,
    providers: [...new Set(measured.map((s) => s.provider))],
    cost: costOf(calls),
  }
}

export const threadSummary = (s: ThreadStats) => summarize(s.turns.flatMap((t) => t.calls), s.turns.flatMap((t) => t.tools))

/** 850ms, 3.2s, 14m54s, 2h05m. */
export function duration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '—'
  if (ms < 1000) return `${Math.round(ms)}ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`
  const s = Math.round(ms / 1000)
  if (s < 3600) return `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`
  return `${Math.floor(s / 3600)}h${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m`
}

/** 980, 16.4k, 1.2M. */
export function tokens(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—'
  if (n < 1000) return String(Math.round(n))
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`
  return `${(n / 1_000_000).toFixed(1)}M`
}

export const percent = (f: number | null) => (f === null ? '—' : `${Math.round(f * 100)}%`)
export const rate = (r: number | null) => (r === null ? '—' : `${r < 10 ? r.toFixed(1) : Math.round(r)} tok/s`)

/** Why there is no cache figure: Ollama's API does not report one. */
export function cacheNote(s: StatsSummary): string | null {
  if (s.cacheHit !== null) return null
  if (!s.providers.length) return null
  return s.providers.every((p) => p === 'ollama') ? 'not reported by Ollama' : 'not reported'
}

/** The headline lines, as in other harnesses: "LLM 14m54s · Tool 49m12s", then speed, cache and tokens. */
export function summaryLines(s: StatsSummary, subagents?: ThreadStats['subagents']): [string, string][] {
  const cost = costText(s.cost)
  const theirs = subagents ? costText(costOf(subagents.calls)) : null
  const money: [string, string][] = [
    ...(cost ? [['Cost', cost] as [string, string]] : []),
    ...(s.cost.models.length > 1 ? [['By model', s.cost.models.map((m) => `${shortModel(m.model)} ${amountText(m)}`).join(' · ')] as [string, string]] : []),
    ...(theirs ? [['Subagents', `${theirs} (${subagents!.count} ${subagents!.count === 1 ? 'subagent' : 'subagents'}, not in Cost)`] as [string, string]] : []),
  ]
  return [
    ['Time', `LLM ${duration(s.llmMs)} · Tool ${duration(s.toolMs)}${s.waitedMs ? ` (${duration(s.waitedMs)} waiting for you)` : ''}`],
    ['Speed', `TTFT avg ${duration(s.ttftAvg)} · ${rate(s.tokPerSec)}`],
    ['Cache hit', s.cacheHit !== null ? `${percent(s.cacheHit)} of ${tokens(s.cacheInput)} input` : (cacheNote(s) ?? '—')],
    ['Tokens', `Input ${tokens(s.input)} · Output ${tokens(s.output)}${s.reasoning !== null ? ` · Reasoning ${tokens(s.reasoning)}` : ''}`],
    ...money,
    ['Calls', `${s.calls} model ${s.calls === 1 ? 'call' : 'calls'}${s.unmeasured ? ` (${s.unmeasured} from before stats)` : ''} · ${s.toolCalls} tool ${s.toolCalls === 1 ? 'call' : 'calls'}`],
  ]
}

/** One model call on a line: "1.2s · TTFT 300ms · 4.1k in (98% cached) · 210 out · 85 tok/s". */
export function callLine(c: StatsCall): string {
  const s = c.stats
  const kind = c.kind === 'compact' ? 'compaction · ' : ''
  if (!s) return `${kind}—`
  const cached = typeof s.cached === 'number' && s.input ? ` (${percent(s.cached / s.input)} cached)` : ''
  const speed = typeof s.output === 'number' && s.gen ? ` · ${rate(s.output / (s.gen / 1000))}` : ''
  const reasoning = typeof s.reasoning === 'number' ? ` (${tokens(s.reasoning)} reasoning)` : ''
  const prompt = typeof s.promptEval === 'number' ? ` · prompt ${duration(s.promptEval)}` : ''
  const paid = s.provider === 'anthropic' || s.provider === 'openai'
  const cost = !paid ? '' : typeof s.cost === 'number' ? ` · ${s.estimated ? '≈' : ''}${money(s.cost)}` : ' · cost —'
  const effort = s.effort ? ` · ${effortPhrase(s.effort)}` : ''
  return `${kind}${duration(s.ms)}${effort} · TTFT ${duration(s.ttft)}${prompt} · ${tokens(s.input)} in${cached} · ${tokens(s.output)} out${reasoning}${speed}${cost}`
}
