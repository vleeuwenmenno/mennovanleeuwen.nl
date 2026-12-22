// Pretty names for the Agents app's model ids, and who made each model, for the model picker and
// Settings. Ollama Cloud names models like "deepseek-v4.1-flash:1017" or "gpt-oss:120b", OpenAI's
// come as "chatgpt/gpt-5.5" or "openai/gpt-4o" (server/agentChatGPT.ts), Claude's as
// "anthropic/claude-…" with a name of their own (server/agentClaude.ts): this turns them into
// "DeepSeek V4.1 Flash" with a small "1017" variant tag, "GPT-OSS" with "120B", "GPT-5.5", and
// files each under its maker. Recognised by patterns, so new versions of known families need no
// change here; anything else is filed under Other with its raw id as the name.

export type MakerId = 'openai' | 'anthropic' | 'google' | 'deepseek' | 'zai' | 'moonshot' | 'minimax' | 'mistral' | 'nvidia' | 'alibaba' | 'meta' | 'xai' | 'ibm' | 'microsoft' | 'cohere' | 'other'
export type Maker = { id: MakerId; name: string }

/** In the order the picker lists them within a provider. */
export const MAKERS: Maker[] = [
  { id: 'openai', name: 'OpenAI' },
  { id: 'anthropic', name: 'Anthropic' },
  { id: 'google', name: 'Google' },
  { id: 'deepseek', name: 'DeepSeek' },
  { id: 'zai', name: 'Z.ai' },
  { id: 'moonshot', name: 'Moonshot AI' },
  { id: 'minimax', name: 'MiniMax' },
  { id: 'mistral', name: 'Mistral' },
  { id: 'nvidia', name: 'NVIDIA' },
  { id: 'alibaba', name: 'Alibaba' },
  { id: 'meta', name: 'Meta' },
  { id: 'xai', name: 'xAI' },
  { id: 'ibm', name: 'IBM' },
  { id: 'microsoft', name: 'Microsoft' },
  { id: 'cohere', name: 'Cohere' },
  { id: 'other', name: 'Other' },
]
export const makerOf = (id: MakerId): Maker => MAKERS.find((m) => m.id === id) ?? MAKERS[MAKERS.length - 1]

/** Which maker a base id (no provider prefix, no tag) belongs to, by its first word. */
const MAKER_PATTERNS: [RegExp, MakerId][] = [
  [/^(gpt|o\d|chatgpt|codex)\b/, 'openai'],
  [/^claude/, 'anthropic'],
  [/^(gemma|gemini|codegemma)/, 'google'],
  [/^deepseek/, 'deepseek'],
  [/^(glm|chatglm|codegeex)/, 'zai'],
  [/^(kimi|moonshot)/, 'moonshot'],
  [/^minimax/, 'minimax'],
  [/^(mistral|mixtral|magistral|devstral|codestral|ministral|pixtral)/, 'mistral'],
  [/^(nemotron|nvidia)/, 'nvidia'],
  [/^(qwen|qwq)/, 'alibaba'],
  [/^(llama|codellama)/, 'meta'],
  [/^grok/, 'xai'],
  [/^granite/, 'ibm'],
  [/^phi\d?/, 'microsoft'],
  [/^(command|aya)/, 'cohere'],
]

/** Words with their own spelling; others are capitalised. */
const WORDS: Record<string, string> = { deepseek: 'DeepSeek', glm: 'GLM', minimax: 'MiniMax', gpt: 'GPT', oss: 'OSS', qwq: 'QwQ', vl: 'VL', ai: 'AI', it: 'IT', moe: 'MoE', nvidia: 'NVIDIA', codegeex: 'CodeGeeX', chatglm: 'ChatGLM' }
/** Families whose version is written on to the name ("Qwen3"), not after a space ("Gemma 4"). */
const GLUED = new Set(['qwen', 'phi'])

const SIZE = /^\d+(\.\d+)?[bmkt]$/i
const word = (t: string) => WORDS[t] ?? (/^[a-z]\d/.test(t) ? t.toUpperCase() : /^\d/.test(t) ? t.toUpperCase() : t[0].toUpperCase() + t.slice(1))

export type Provider = 'ollama' | 'chatgpt' | 'openai' | 'anthropic' | 'custom'
export const PROVIDER_NAMES: Record<Provider, string> = { ollama: 'Ollama Cloud', chatgpt: 'ChatGPT', openai: 'OpenAI API', anthropic: 'Claude API', custom: 'Custom API' }
export const providerOfModel = (raw: string): Provider => (raw.startsWith('chatgpt/') ? 'chatgpt' : raw.startsWith('openai/') ? 'openai' : raw.startsWith('anthropic/') ? 'anthropic' : raw.startsWith('custom/') ? 'custom' : 'ollama')

/** The pickers' groups: what a model runs on. ChatGPT's and the OpenAI API's are one. */
export type ModelGroup = 'openai' | 'claude' | 'ollama' | 'local'
export const MODEL_GROUPS: ModelGroup[] = ['openai', 'claude', 'ollama', 'local']
const GROUP_OF: Record<Provider, ModelGroup> = { chatgpt: 'openai', openai: 'openai', anthropic: 'claude', ollama: 'ollama', custom: 'local' }
export const groupOfModel = (raw: string): ModelGroup => GROUP_OF[providerOfModel(raw)]
/** The custom endpoint a model is on ("custom/<endpoint>/<id>"), or ''. */
export const endpointOfModel = (raw: string): string => (providerOfModel(raw) === 'custom' ? raw.split('/')[1] ?? '' : '')

/**
 * A group's name, fit to what is set up: "ChatGPT" with only the sign-in, "OpenAI" with an API key,
 * and the endpoint's own name when there is only one, else "Local AI".
 */
export function groupName(group: ModelGroup, models: { name: string; providerLabel?: string }[]): string {
  if (group === 'claude') return 'Claude'
  if (group === 'ollama') return 'Ollama'
  const here = models.filter((m) => groupOfModel(m.name) === group)
  if (group === 'openai') return here.length && here.every((m) => providerOfModel(m.name) === 'chatgpt') ? 'ChatGPT' : 'OpenAI'
  const endpoints = new Set(here.map((m) => endpointOfModel(m.name)))
  return (endpoints.size === 1 && here[0].providerLabel) || 'Local AI'
}

/** The model ID without its provider (or custom endpoint) prefix. */
export function modelRawId(raw: string): string {
  const p = providerOfModel(raw)
  if (p === 'ollama') return raw
  if (p === 'custom') {
    const m = /^custom\/[^/]+\/(.+)$/.exec(raw)
    return m ? m[1] : raw.slice(raw.indexOf('/') + 1)
  }
  return raw.slice(raw.indexOf('/') + 1)
}

export type ModelName = {
  /** The id as the server has it */
  raw: string
  /** "DeepSeek V4.1 Flash" */
  name: string
  /** A small tag after the name: a size ("120B") or a dated build ("1017"), or null */
  variant: string | null
  maker: MakerId
  /** The family: the name's first word ("DeepSeek", "GLM", "GPT-OSS") */
  family: string
  provider: Provider
}

/** OpenAI's names: "gpt-5.5" → "GPT-5.5", "gpt-4o-mini" → "GPT-4o Mini", "gpt-oss" → "GPT-OSS", "o4-mini" → "o4 Mini". */
function openaiName(tokens: string[]): string {
  if (tokens[0] === 'gpt' && tokens[1] === 'oss') return ['GPT-OSS', ...tokens.slice(2).map(word)].join(' ')
  if (tokens[0] === 'gpt' && tokens[1]) return [`GPT-${tokens[1]}`, ...tokens.slice(2).map(word)].join(' ')
  if (/^o\d/.test(tokens[0])) return [tokens[0], ...tokens.slice(1).map(word)].join(' ')
  return tokens.map(word).join(' ')
}

/**
 * The pretty name, variant and maker of a model id. `label` is the provider's own display name
 * when it sends one (ChatGPT's model list does), which wins for the name.
 */
export function modelName(raw: string, label?: string): ModelName {
  const provider = providerOfModel(raw)
  const id = modelRawId(raw)
  const idNoTag = id.split(':')[0]
  const [fullBase, tag = ''] = id.toLowerCase().split(':')
  const segment = fullBase.includes('/') ? fullBase.slice(fullBase.lastIndexOf('/') + 1) : fullBase
  const segMaker = segment !== fullBase ? MAKER_PATTERNS.find(([re]) => re.test(segment))?.[1] : undefined
  const directMaker = segMaker ? undefined : MAKER_PATTERNS.find(([re]) => re.test(fullBase))?.[1]
  const maker = segMaker ?? directMaker ?? 'other'
  const base = segMaker ? segment : fullBase
  const variant = !tag || tag === 'latest' || tag === 'cloud' ? null : SIZE.test(tag) ? tag.toUpperCase() : tag.replace(/-cloud$/, '').slice(0, 16)
  if (maker === 'other') return { raw, name: label?.trim() || (provider === 'ollama' ? fullBase : idNoTag), variant, maker, family: fullBase, provider }
  // "gemma4" → gemma 4, "qwen3" stays one word; sizes inside the name ("30b") become "30B".
  let tokens = base.split(/[-_\s]+/).filter(Boolean)
  const m = /^([a-z]+)(\d[\w.]*)$/.exec(tokens[0])
  if (m && !GLUED.has(m[1]) && maker !== 'openai') tokens = [m[1], m[2], ...tokens.slice(1)]
  const pretty = label?.trim() || (maker === 'openai' ? openaiName(tokens) : tokens.map((t) => (SIZE.test(t) ? t.toUpperCase() : GLUED.has(t.replace(/\d.*$/, '')) ? word(t.replace(/\d.*$/, '')) + t.replace(/^[a-z]+/, '') : word(t))).join(' '))
  // Claude's ids write a version with a hyphen ("claude-opus-5-5"): without the provider's label, "5.5".
  const name = !label?.trim() && maker === 'anthropic' ? pretty.replace(/\b(\d) (\d)\b/g, '$1.$2') : pretty
  return { raw, name, variant, maker, family: name.split(' ')[0], provider }
}

/** A model in a line about models, with its size or build: "Opus 5.5" (Claude's without the "Claude"), "GPT-6.3 Astra", "GPT-OSS 120B". */
export function shortModelName(raw: string, label?: string): string {
  const n = modelName(raw, label)
  const name = n.maker === 'anthropic' ? n.name.replace(/^Claude /, '') : n.name
  return n.variant ? `${name} ${n.variant}` : name
}

/**
 * How well `query` matches a model: 0 is no match. Every word of the query must appear in the
 * pretty name, raw id, maker or provider (including custom endpoint label), as a run or (scored
 * lower) with gaps, like "dsv4" for DeepSeek V4.
 */
export function modelMatch(n: ModelName, query: string, providerLabel?: string): number {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return 1
  const hay = `${n.name} ${n.variant ?? ''} ${n.raw} ${makerOf(n.maker).name} ${PROVIDER_NAMES[n.provider]} ${n.provider === 'custom' ? 'Local AI' : n.provider === 'anthropic' ? 'Anthropic' : ''} ${providerLabel ?? ''}`.toLowerCase()
  const compact = hay.replace(/[\s.:/-]+/g, '')
  let score = 0
  for (const w of words) {
    if (hay.startsWith(w) || hay.includes(` ${w}`)) score += 4
    else if (hay.includes(w)) score += 3
    else if (compact.includes(w.replace(/[\s.:/-]+/g, ''))) score += 2
    else {
      // In order with gaps: the tighter the run, the better (up to just under a whole match).
      let best = Infinity
      for (let start = compact.indexOf(w[0]); start >= 0; start = compact.indexOf(w[0], start + 1)) {
        let at = start + 1
        for (const ch of w.slice(1)) {
          at = compact.indexOf(ch, at)
          if (at < 0) break
          at++
        }
        if (at > 0) best = Math.min(best, at - start)
      }
      if (best === Infinity) return 0
      score += 1 + Math.min(0.9, w.length / best)
    }
  }
  return score
}

// --- thinking effort ---------------------------------------------------------------------------

/**
 * Thinking effort levels, lowest first (server/agentChatGPT.ts has the same). Ollama's models think
 * or not (off, on), gpt-oss takes low to high, OpenAI's and Claude's take what their list says.
 */
export const EFFORTS = ['off', 'on', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const
export type Effort = (typeof EFFORTS)[number]
export const EFFORT_NAMES: Record<Effort, string> = { off: 'Off', on: 'On', none: 'Off', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'XHigh', max: 'Max', ultra: 'Ultra' }
/** An effort in a sentence: "High effort", or for a model that only thinks or not, "Thinking on". */
export const effortPhrase = (effort: string): string => (effort === 'on' ? 'Thinking on' : effort === 'off' || effort === 'none' ? 'Thinking off' : `${EFFORT_NAMES[effort as Effort] ?? effort} effort`)

/**
 * The effort a thread runs with: its own pick when the model takes it (else the nearest the model
 * has), or what the mode means (quick low, deep high; Ollama's on/off models: on). `picked` may also
 * be what Settings has for the mode or the helper. The server resolves with this too (server/agents.ts).
 */
export function effortFor(list: Effort[] | undefined, picked: Effort | null | undefined, mode: 'quick' | 'deep'): Effort | null {
  if (!list?.length) return null
  const want: Effort = picked ?? (list.includes('on') ? 'on' : mode === 'deep' ? 'high' : 'low')
  if (list.includes(want)) return want
  if (want === 'off' || want === 'none') return list.find((e) => e === 'off' || e === 'none') ?? list[0]
  if (want === 'on') return list.includes('medium') ? 'medium' : list[Math.floor(list.length / 2)]
  if (list.includes('on')) return 'on'
  const order: Effort[] = EFFORTS.filter((e) => e !== 'on')
  return [...list].sort((a, b) => Math.abs(order.indexOf(a) - order.indexOf(want)) - Math.abs(order.indexOf(b) - order.indexOf(want)))[0]
}
