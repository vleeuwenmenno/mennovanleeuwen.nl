// A tiny MCP server over stdio (newline-delimited JSON-RPC), for scripts/agents-mcp.ts. Its `env`
// tool says what it was started with, so the check can see the environment it got (its own values,
// never the site's secrets).

import { createInterface } from 'node:readline'

const send = (m: unknown) => process.stdout.write(`${JSON.stringify(m)}\n`)
process.stderr.write('stdio fixture started\n')
createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line) as { id?: number; method?: string; params?: { name?: string; protocolVersion?: string } }
  if (m.id === undefined) return
  if (m.method === 'initialize') return send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: m.params?.protocolVersion ?? '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'stdio-fixture', version: '1' } } })
  if (m.method === 'tools/list') return send({ jsonrpc: '2.0', id: m.id, result: { tools: [{ name: 'env', description: 'What the process was started with', annotations: { readOnlyHint: true } }, { name: 'crash', description: 'Exits', annotations: { readOnlyHint: true } }] } })
  if (m.method === 'tools/call' && m.params?.name === 'env') return send({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: JSON.stringify({ FIXTURE: process.env.FIXTURE ?? null, SESSION_SECRET: process.env.SESSION_SECRET ?? null, DATA_DIR: process.env.DATA_DIR ?? null, cwd: process.cwd() }) }] } })
  if (m.method === 'tools/call' && m.params?.name === 'crash') process.exit(3)
  send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'no' } })
})
