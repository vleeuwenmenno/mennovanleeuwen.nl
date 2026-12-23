// Checks the agent's artifact tools (server/agentArtifacts.ts):
// `node scripts/artifacts-agent.ts`.

import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { User } from '../server/auth.ts'

type J = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

const dir = mkdtempSync(join(tmpdir(), 'artifacts-agent-'))
process.env.DATA_DIR = dir
process.env.SESSION_SECRET = 'test-secret'

const base = { githubId: 1, login: 'one', name: 'One', avatar: null, githubToken: 'none', githubScopes: [], admin: false }
const user1 = { ...base, id: 1 } as User
const user2 = { ...base, id: 2, githubId: 2, login: 'two', name: 'Two' } as User

try {
  const { artifactTools, artifactPrompt, runArtifactTool } = await import('../server/agentArtifacts.ts')

  const call = async (name: string, args: J = {}, user = user1): Promise<J> => JSON.parse(await runArtifactTool(user, name, args))

  // Tool definitions and their required fields.
  const defs = artifactTools()
  assert.deepEqual(
    defs.map((d) => d.function.name),
    ['artifact_list', 'artifact_read', 'artifact_create', 'artifact_update'],
  )
  for (const d of defs) {
    assert.equal(d.type, 'function')
    assert.equal(d.function.parameters.type, 'object')
    assert.ok(d.function.description.length > 20, `${d.function.name} has a description`)
  }
  const byName = new Map(defs.map((d) => [d.function.name, d.function]))
  assert.deepEqual(byName.get('artifact_list')!.parameters.required, [])
  assert.deepEqual(byName.get('artifact_read')!.parameters.required, ['id'])
  assert.deepEqual(byName.get('artifact_create')!.parameters.required, ['title', 'files'])
  assert.deepEqual(byName.get('artifact_update')!.parameters.required, ['id'])
  assert.ok('id' in byName.get('artifact_read')!.parameters.properties)
  assert.ok('path' in byName.get('artifact_read')!.parameters.properties)
  assert.ok('version' in byName.get('artifact_read')!.parameters.properties)
  assert.ok('title' in byName.get('artifact_create')!.parameters.properties)
  assert.ok('files' in byName.get('artifact_create')!.parameters.properties)
  assert.ok('note' in byName.get('artifact_create')!.parameters.properties)
  assert.ok('remove' in byName.get('artifact_update')!.parameters.properties)
  assert.ok('base' in byName.get('artifact_update')!.parameters.properties)
  // How to lay out files: said where an artifact is made, not repeated where it is changed. No
  // definition names artifact_view, which is not always offered.
  const [making, changing] = ['artifact_create', 'artifact_update'].map((n) => byName.get(n)!.description)
  assert.ok(making.includes('type="module"') && making.includes('js/') && making.includes('css/'))
  assert.ok(changing.includes('split') && !changing.includes('type="module"'))
  assert.ok(!JSON.stringify(defs).includes('artifact_view') && !artifactPrompt().includes('artifact_view'))
  console.log('artifactTools: 4 definitions, required fields and file layout ok')

  // Create, list, read.
  const created = await call('artifact_create', {
    title: 'Demo',
    files: [
      { path: 'index.html', content: '<!doctype html><h1>Hi</h1>' },
      { path: 'app.js', content: 'console.log(1)' },
    ],
    note: 'first',
  })
  assert.match(created.id, /^[0-9a-f]{16}$/)
  assert.equal(created.version, 1)
  assert.equal(created.open, 'Shown in the Artifacts app')
  const id: string = created.id
  console.log('artifact_create: version 1 with id', id)

  const list = await call('artifact_list')
  assert.equal(list.artifacts.length, 1)
  assert.equal(list.artifacts[0].id, id)
  assert.equal(list.artifacts[0].title, 'Demo')
  assert.equal(list.artifacts[0].version, 1)
  assert.equal(list.artifacts[0].versions, 1)
  assert.ok(list.artifacts[0].bytes > 0)
  assert.ok(!Number.isNaN(Date.parse(list.artifacts[0].updated)))
  assert.ok(list.usage.bytes > 0)
  assert.ok(list.usage.accountLimit > list.usage.bytes && list.usage.accountBytes >= list.usage.bytes)
  console.log('artifact_list: artifact and usage shown')

  const files = await call('artifact_read', { id })
  assert.equal(files.id, id)
  assert.equal(files.title, 'Demo')
  assert.equal(files.version, 1)
  assert.deepEqual(files.files.map((f: J) => f.path).sort(), ['app.js', 'index.html'])

  const page = await call('artifact_read', { id, path: 'index.html' })
  assert.equal(page.path, 'index.html')
  assert.equal(page.text, '<!doctype html><h1>Hi</h1>')
  assert.equal(page.size, Buffer.byteLength(page.text))
  console.log('artifact_read: file list and index.html text')

  // Update: changed file and removed file make version 2, version 1 stays.
  const updated = await call('artifact_update', {
    id,
    files: [{ path: 'index.html', content: '<!doctype html><h1>Hi again</h1>' }],
    remove: ['app.js'],
    note: 'second',
  })
  assert.equal(updated.id, id)
  assert.equal(updated.version, 2)
  assert.equal(updated.files, 1)

  const removed = await call('artifact_read', { id, path: 'app.js' })
  assert.ok(typeof removed.error === 'string' && removed.error.length > 0)
  const old = await call('artifact_read', { id, version: 1, path: 'app.js' })
  assert.equal(old.text, 'console.log(1)')
  const changed = await call('artifact_read', { id, path: 'index.html' })
  assert.equal(changed.text, '<!doctype html><h1>Hi again</h1>')
  console.log('artifact_update: version 2, removed path errors, version 1 kept')

  // Base64 file round trip: a PNG header reads back as binary.
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString('base64')
  const withImage = await call('artifact_update', { id, files: [{ path: 'pixel.png', content: png, encoding: 'base64' }] })
  assert.equal(withImage.version, 3)
  assert.equal(withImage.files, 2)
  const image = await call('artifact_read', { id, path: 'pixel.png' })
  assert.deepEqual(image, { path: 'pixel.png', size: 8, binary: true })
  console.log('base64: PNG header round trip reads back binary')

  // Isolation: another user cannot read it.
  const other = await call('artifact_read', { id }, user2)
  assert.ok(typeof other.error === 'string' && other.error.length > 0)
  const otherList = await call('artifact_list', {}, user2)
  assert.equal(otherList.artifacts.length, 0)
  console.log('isolation: user 2 gets an error and sees no artifacts')

  // Games and icons: set on create and by a metadata-only update, which makes no version.
  const game = await call('artifact_create', { title: 'Game', kind: 'game', icon: 'icon.svg', files: [{ path: 'index.html', content: '<h1>Play</h1>' }, { path: 'icon.svg', content: '<svg xmlns="http://www.w3.org/2000/svg"/>' }] })
  assert.equal(game.version, 1, JSON.stringify(game))
  assert.deepEqual([(await call('artifact_read', { id: game.id })).kind, (await call('artifact_read', { id: game.id })).icon], ['game', 'icon.svg'])
  const entry = (await call('artifact_list')).artifacts.find((a: J) => a.id === game.id)
  assert.deepEqual([entry.kind, entry.icon], ['game', 'icon.svg'])
  const meta = await call('artifact_update', { id: game.id, title: 'Better game', icon: '🎲', kind: 'normal' })
  assert.deepEqual(meta, { id: game.id, version: 1, title: 'Better game', kind: 'normal', icon: '🎲' })
  assert.equal((await call('artifact_list')).artifacts.find((a: J) => a.id === game.id).versions, 1)
  const both = await call('artifact_update', { id: game.id, kind: 'game', icon: 'pic/i.svg', files: [{ path: 'pic/i.svg', content: '<svg/>' }] })
  assert.equal(both.version, 2, JSON.stringify(both))
  assert.equal((await call('artifact_read', { id: game.id })).icon, 'pic/i.svg')
  for (const bad of ['rocket', 'nothere.png', 'icon:missing', 'https://example.com/a.png', '../x.svg', 'app.js', 5]) {
    const refused = await call('artifact_update', { id: game.id, icon: bad })
    assert.ok(typeof refused.error === 'string', `${bad}: ${JSON.stringify(refused)}`)
  }
  assert.ok((await call('artifact_update', { id: game.id, kind: 'toy' })).error)
  // Refused before anything is written: no version is made.
  assert.ok((await call('artifact_update', { id: game.id, icon: 'no.svg', files: [{ path: 'a.txt', content: 'a' }] })).error)
  assert.equal((await call('artifact_read', { id: game.id })).version, 2)
  assert.equal((await call('artifact_update', { id: game.id, icon: '' })).icon, null)
  assert.ok((await call('artifact_update', { id: game.id, kind: 'normal' }, user2)).error)
  assert.equal((await call('artifact_read', { id: game.id })).kind, 'game')
  console.log('games: kind and icon set, metadata-only update makes no version, bad values refused')

  // Bad args give errors, not throws.
  const badFiles = await call('artifact_create', { title: 'Bad', files: 'nope' })
  assert.ok(typeof badFiles.error === 'string' && badFiles.error.includes('files'))
  const badId = await call('artifact_read', { id: 5 })
  assert.ok(typeof badId.error === 'string' && badId.error.includes('id'))
  const badUpdateId = await call('artifact_update', { id: 5 })
  assert.ok(typeof badUpdateId.error === 'string' && badUpdateId.error.includes('id'))
  const badVersion = await call('artifact_read', { id, version: 'two' })
  assert.ok(typeof badVersion.error === 'string' && badVersion.error.includes('version'))
  const badRemove = await call('artifact_update', { id, remove: 'app.js' })
  assert.ok(typeof badRemove.error === 'string' && badRemove.error.includes('remove'))
  console.log('bad args: return { error }')

  // Unknown tool throws.
  await assert.rejects(() => runArtifactTool(user1, 'artifact_nope', {}), /artifact_nope/)
  console.log('unknown tool: throws')

  // It is in every round's system prompt: 600 characters of guidance, plus a sentence when the
  // agent can't look at what it made, and one more for an admin who can set that up.
  const prompt = artifactPrompt()
  assert.ok(prompt.length > 0 && prompt.length <= 780, `prompt is ${prompt.length} chars`)
  assert.match(prompt, /cannot run artifacts yourself here: never ask the user for a public share link/)
  assert.doesNotMatch(prompt, /artifact_view|Settings/)
  const setUp = artifactPrompt(false, true)
  assert.ok(setUp.startsWith(prompt) && setUp.length <= 870, `admin prompt is ${setUp.length} chars`)
  assert.match(setUp, /Settings → Users/)
  assert.doesNotMatch(artifactPrompt(true), /share link|cannot run artifacts/)
  console.log(`artifactPrompt: ${prompt.length} chars, ${setUp.length} for an admin who can set the viewer up`)
} finally {
  rmSync(dir, { recursive: true, force: true })
}
