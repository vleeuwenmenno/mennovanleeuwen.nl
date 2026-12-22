// Writes server/modelPrices.json, the snapshot of model prices the server falls back on, from
// models.dev (MIT licence, https://github.com/sst/models.dev).
//
//   node scripts/update-model-prices.ts

import { writeFileSync } from 'node:fs'
import { trimPrices } from '../server/agentPrices.ts'

const res = await fetch('https://models.dev/api.json', { signal: AbortSignal.timeout(60_000) })
if (!res.ok) throw new Error(`models.dev answered ${res.status}`)
const table = trimPrices(await res.json())
if (!table) throw new Error('that is not a price list')
const sorted = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)))
const line = ([k, v]: [string, unknown]) => `    ${JSON.stringify(k)}: ${JSON.stringify(v)}`
const block = (name: 'anthropic' | 'openai') => `  ${JSON.stringify(name)}: {\n${Object.entries(sorted(table[name])).map(line).join(',\n')}\n  }`
writeFileSync(
  new URL('../server/modelPrices.json', import.meta.url),
  `{\n  "source": "https://models.dev/api.json",\n  "licence": "MIT, https://github.com/sst/models.dev",\n  "fetched": "${new Date().toISOString().slice(0, 10)}",\n${block('anthropic')},\n${block('openai')}\n}\n`,
)
console.log(`${Object.keys(table.anthropic).length} Anthropic and ${Object.keys(table.openai).length} OpenAI models`)
