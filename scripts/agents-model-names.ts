// Checks the Agents app's pretty model names and makers (src/data/agentModelNames.ts) against the
// ids Ollama Cloud and OpenAI give, the search over them, the thinking effort a thread gets, the
// pickers' provider groups and the hidden models (src/data/agentModelSet.ts).
//
//   node scripts/agents-model-names.ts
//
// Exits 1 on any failure.

import { check, finish } from './empires-harness.ts'
import { effortFor, groupName, groupOfModel, modelMatch, modelName, type Effort, type MakerId } from '../src/data/agentModelNames.ts'
import { EMPTY_SET, mergeSets, normalizeSet, onNames, shownModels, withEntries } from '../src/data/agentModelSet.ts'

type ModelInfo = { name: string; thinking: boolean; vision: boolean; contextLength: number | null; provider?: string; efforts?: Effort[] }
const effectiveEffort = (m: ModelInfo, picked: Effort | null, mode: 'quick' | 'deep') => effortFor(m.efforts, picked, mode)

const CASES: [string, string, string | null, MakerId, string?][] = [
  ['beam', 'beam', null, 'other'],
  ['deepseek-v4-pro:0813', 'DeepSeek V4 Pro', '0813', 'deepseek'],
  ['deepseek-v4.1-flash', 'DeepSeek V4.1 Flash', null, 'deepseek'],
  ['deepseek-v4.1-flash:1017', 'DeepSeek V4.1 Flash', '1017', 'deepseek'],
  ['gemma4:31b', 'Gemma 4', '31B', 'google'],
  ['glm-5.2', 'GLM 5.2', null, 'zai'],
  ['glm-5.3', 'GLM 5.3', null, 'zai'],
  ['glm-5.3-flash', 'GLM 5.3 Flash', null, 'zai'],
  ['gpt-oss:120b', 'GPT-OSS', '120B', 'openai'],
  ['kimi-k2.6', 'Kimi K2.6', null, 'moonshot'],
  ['minimax-m3', 'MiniMax M3', null, 'minimax'],
  ['mistral-large-3:675b', 'Mistral Large 3', '675B', 'mistral'],
  ['nemotron-3-super', 'Nemotron 3 Super', null, 'nvidia'],
  ['qwen3-coder:480b', 'Qwen3 Coder', '480B', 'alibaba'],
  ['llama3.3:70b', 'Llama 3.3', '70B', 'meta'],
  ['devstral-2:123b', 'Devstral 2', '123B', 'mistral'],
  ['chatgpt/gpt-5.5', 'GPT-5.5', null, 'openai', 'GPT-5.5'],
  ['chatgpt/gpt-6-astra', 'GPT-6-Astra', null, 'openai', 'GPT-6-Astra'],
  ['openai/gpt-4o-mini', 'GPT-4o Mini', null, 'openai'],
  ['openai/o4-mini', 'o4 Mini', null, 'openai'],
  ['some-new-model:latest', 'some-new-model', null, 'other'],
  ['custom/e01234567/Qwen/Qwen3-32B', 'Qwen3 32B', null, 'alibaba'],
  ['custom/e01234567/deepseek-ai/DeepSeek-R1:q4', 'DeepSeek R1', 'q4', 'deepseek'],
  ['custom/e01234567/strata-local-v1', 'strata-local-v1', null, 'other'],
  ['custom/e01234567/strata-local-v1:latest', 'strata-local-v1', null, 'other'],
  ['custom/e01234567/gpt-4o', 'GPT-4o', null, 'openai'],
]

for (const [raw, name, variant, maker, label] of CASES) {
  const n = modelName(raw, label)
  check(`${raw} → ${name}${variant ? ` [${variant}]` : ''} by ${maker} (got ${n.name}${n.variant ? ` [${n.variant}]` : ''} by ${n.maker})`, n.name === name && n.variant === variant && n.maker === maker && n.raw === raw)
}
check('providers come from the prefix', modelName('chatgpt/gpt-5.5').provider === 'chatgpt' && modelName('openai/gpt-4o').provider === 'openai' && modelName('custom/e01234567/foo').provider === 'custom' && modelName('glm-5.3').provider === 'ollama')

// Search: pretty name, raw id, maker and provider (including custom endpoint label); in order with gaps; no match is 0.
const ds = modelName('deepseek-v4.1-flash:1017')
check('search by pretty words', modelMatch(ds, 'deepseek flash') > 0)
check('search by raw id', modelMatch(ds, 'v4.1-flash:1017') > 0)
check('search by gaps', modelMatch(ds, 'dsv41') > 0)
check('search by maker', modelMatch(modelName('kimi-k2.6'), 'moonshot') > 0)
check('search by provider', modelMatch(modelName('chatgpt/gpt-5.5', 'GPT-5.5'), 'chatgpt') > 0)
check('search by custom endpoint label', modelMatch(modelName('custom/e01234567/Qwen/Qwen3-32B'), 'strata', 'Strata API') > 0)
check('search by custom endpoint label misses other labels', modelMatch(modelName('custom/e01234567/Qwen/Qwen3-32B'), 'strata', 'Local vLLM') === 0)
check('no match is 0', modelMatch(ds, 'mistral') === 0)
check('a tighter gap match ranks first', modelMatch(ds, 'dsv41') > modelMatch(modelName('deepseek-v4-pro:0813'), 'dsv41'))
check('a run scores above gaps', modelMatch(ds, 'flash') > modelMatch(ds, 'fsh'))

// Effort: the mode's when none is picked; the nearest the model has otherwise.
const gpt: ModelInfo = { name: 'chatgpt/gpt-5.5', thinking: true, vision: true, contextLength: 272000, provider: 'chatgpt', efforts: ['low', 'medium', 'high', 'xhigh'] }
const glm: ModelInfo = { name: 'glm-5.3', thinking: true, vision: false, contextLength: 200000, provider: 'ollama', efforts: ['off', 'on'] }
const oss: ModelInfo = { name: 'gpt-oss:120b', thinking: true, vision: false, contextLength: 131072, provider: 'ollama', efforts: ['low', 'medium', 'high'] }
const plain: ModelInfo = { name: 'beam', thinking: false, vision: false, contextLength: null }
check('quick is low, deep is high', effectiveEffort(gpt, null, 'quick') === 'low' && effectiveEffort(gpt, null, 'deep') === 'high')
check('Ollama on/off models think by default in both modes', effectiveEffort(glm, null, 'quick') === 'on' && effectiveEffort(glm, null, 'deep') === 'on')
check('gpt-oss follows the mode', effectiveEffort(oss, null, 'quick') === 'low' && effectiveEffort(oss, null, 'deep') === 'high')
check('a picked level stays', effectiveEffort(gpt, 'xhigh', 'quick') === 'xhigh')
check('a level the model lacks goes to the nearest', effectiveEffort(gpt, 'minimal', 'quick') === 'low' && effectiveEffort(oss, 'xhigh', 'quick') === 'high')
check('off on a model without off is its lowest', effectiveEffort(gpt, 'off', 'quick') === 'low')
check('a level on an on/off model is on', effectiveEffort(glm, 'high', 'quick') === 'on')
check('no effort for a model that cannot think', effectiveEffort(plain, 'high', 'quick') === null)

// Provider groups: what a model runs on, and what each is called.
const named = (...names: string[]) => names.map((name) => ({ name }))
check('groups come from the provider, not the maker', ['chatgpt/gpt-5.5', 'openai/gpt-4o', 'anthropic/claude-x', 'gpt-oss:120b', 'custom/e1/claude'].map(groupOfModel).join() === 'openai,openai,claude,ollama,local')
check('ChatGPT with only the sign-in, OpenAI with a key', groupName('openai', named('chatgpt/gpt-5.5')) === 'ChatGPT' && groupName('openai', named('chatgpt/gpt-5.5', 'openai/gpt-4o')) === 'OpenAI')
check('one endpoint names the local group, two are Local AI', groupName('local', [{ name: 'custom/e1/a', providerLabel: 'Strata' }, { name: 'custom/e1/b', providerLabel: 'Strata' }]) === 'Strata' && groupName('local', [{ name: 'custom/e1/a', providerLabel: 'Strata' }, { name: 'custom/e2/a', providerLabel: 'vLLM' }]) === 'Local AI')
check('search by local ai', modelMatch(modelName('custom/e1/foo'), 'local') > 0)

// Hidden models: merged model by model, new ones shown, the one in use kept.
const MAX = 2000
const phone = withEntries(EMPTY_SET, ['a', 'b'], true, MAX, 100)
const laptop = withEntries(EMPTY_SET, ['c'], true, MAX, 100)
const both = mergeSets(phone, laptop, MAX)
check('hidden on two devices: both kept, either way round', onNames(both).join() === 'a,b,c' && onNames(mergeSets(laptop, phone, MAX)).join() === 'a,b,c')
const reshown = withEntries(both, ['a'], false, MAX, 50)
check('showing again beats an older copy, even with a slow clock', onNames(mergeSets(both, reshown, MAX)).join() === 'b,c' && onNames(mergeSets(reshown, both, MAX)).join() === 'b,c')
check('nothing to change keeps the same set', withEntries(both, ['a', 'b'], true, MAX) === both && withEntries(both, ['new'], false, MAX) === both)
check('junk reads as nothing hidden', onNames(normalizeSet('x', MAX)).length === 0)
const offered = named('a', 'b', 'c', 'new')
check('hidden ones are left out, new ones show', shownModels(offered, ['a', 'b']).map((m) => m.name).join() === 'c,new')
check('the one in use stays', shownModels(offered, ['a', 'b'], 'b').map((m) => m.name).join() === 'b,c,new')
check('all hidden leaves only the one in use', shownModels(offered, ['a', 'b', 'c', 'new'], 'c').length === 1 && shownModels(offered, ['a', 'b', 'c', 'new'], '').length === 0)

finish()
