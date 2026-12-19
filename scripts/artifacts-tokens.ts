// Checks render and share tokens (server/artifactTokens.ts): round trip, rejection when the epoch
// or version differs, a flipped mac character, a missing artifact, malformed tokens, determinism,
// a different server secret, and the shape and uniqueness of share tokens.
//
//   node scripts/artifacts-tokens.ts
//
// Exits 1 on any failure.

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const scratch = mkdtempSync(join(tmpdir(), 'artifacts-tokens-'))
process.env.DATA_DIR = scratch
process.env.SESSION_SECRET = 'test-secret'

const { renderToken, verifyRenderToken, newShareToken } = await import('../server/artifactTokens.ts')

const ID = '0123456789abcdef'
const VERSION = 3
const EPOCH = 7
const epochOf = (id: string) => (id === ID ? EPOCH : null)
const otherEpoch = (id: string) => (id === ID ? EPOCH + 1 : null)
const missing = () => null

// Round trip
{
  const token = renderToken(ID, VERSION, EPOCH)
  assert.match(token, /^[0-9a-f]{16}\.[1-9][0-9]{0,8}\.[0-9a-f]{32}$/)
  assert.deepEqual(verifyRenderToken(token, epochOf), { id: ID, version: VERSION })
  console.log('round trip: ok')
}

// Deterministic
{
  assert.equal(renderToken(ID, VERSION, EPOCH), renderToken(ID, VERSION, EPOCH))
  console.log('deterministic: ok')
}

// Epoch and version mismatch
{
  const token = renderToken(ID, VERSION, EPOCH)
  assert.equal(verifyRenderToken(token, otherEpoch), null)
  // Keep the mac, change the version field
  const mac = token.split('.')[2]
  assert.equal(verifyRenderToken(`${ID}.4.${mac}`, epochOf), null)
  assert.equal(verifyRenderToken(`${ID}.2.${mac}`, epochOf), null)
  console.log('epoch and version mismatch: ok')
}

// Flipped mac character
{
  const token = renderToken(ID, VERSION, EPOCH)
  const [id, version, mac] = token.split('.')
  const flipped = (mac[0] === '0' ? '1' : '0') + mac.slice(1)
  assert.equal(verifyRenderToken(`${id}.${version}.${flipped}`, epochOf), null)
  console.log('flipped mac: ok')
}

// Unknown artifact
{
  const token = renderToken(ID, VERSION, EPOCH)
  assert.equal(verifyRenderToken(token, missing), null)
  const other = renderToken('fedcba9876543210', VERSION, EPOCH)
  assert.equal(verifyRenderToken(other, epochOf), null)
  console.log('missing artifact: ok')
}

// Malformed tokens
{
  const token = renderToken(ID, VERSION, EPOCH)
  const [, version, mac] = token.split('.')
  const bad = [
    `${ID.toUpperCase()}.${version}.${mac}`,
    `${ID.slice(1)}.${version}.${mac}`,
    `${ID}0.${version}.${mac}`,
    `${ID}.0.${mac}`,
    `${ID}.01.${mac}`,
    `${ID}.1234567890.${mac}`,
    `${ID}.-1.${mac}`,
    `${ID}.${version}.${mac.slice(1)}`,
    `${ID}.${version}.${mac}0`,
    `${token}.extra`,
    `${token}/`,
    '',
    'a'.repeat(10 * 1024),
  ]
  for (const input of bad) assert.equal(verifyRenderToken(input, epochOf), null, JSON.stringify(input.slice(0, 60)))
  console.log(`malformed (${bad.length}): ok`)
}

// Different SESSION_SECRET gives a different token
{
  const childScratch = mkdtempSync(join(tmpdir(), 'artifacts-tokens-child-'))
  try {
    const mod = join(process.cwd(), 'server/artifactTokens.ts')
    const src = `const { renderToken } = await import(${JSON.stringify(mod)}); process.stdout.write(renderToken(${JSON.stringify(ID)}, ${VERSION}, ${EPOCH}))`
    const res = spawnSync(process.execPath, ['--input-type=module', '-e', src], {
      env: { ...process.env, DATA_DIR: childScratch, SESSION_SECRET: 'other-secret' },
      encoding: 'utf8',
    })
    assert.equal(res.status, 0, res.stderr)
    assert.notEqual(res.stdout, renderToken(ID, VERSION, EPOCH))
    console.log('different secret: ok')
  } finally {
    rmSync(childScratch, { recursive: true, force: true })
  }
}

// Share tokens
{
  const seen = new Set<string>()
  for (let i = 0; i < 1000; i++) {
    const t = newShareToken()
    assert.match(t, /^[A-Za-z0-9_-]{32}$/)
    seen.add(t)
  }
  assert.equal(seen.size, 1000)
  console.log('share tokens (1000 distinct): ok')
}

rmSync(scratch, { recursive: true, force: true })
console.log('all artifact token checks passed')
