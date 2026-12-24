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

  // Large text files: read in parts that together are the file, byte for byte.
  const { artifactReadLabel } = await import('../src/data/agentSteps.ts')
  const PART = 50_000
  const store = async (content: string | Buffer): Promise<string> => {
    const body = typeof content === 'string' ? { content } : { content: content.toString('base64'), encoding: 'base64' }
    const made = await call('artifact_create', { title: 'Big', files: [{ path: 'index.html', content: '<p>x</p>' }, { path: 'f.txt', ...body }] })
    assert.ok(made.id, JSON.stringify(made))
    return made.id
  }
  /** Follows `next` as given, from `first`, and answers the parts. */
  const parts = async (of: string, first: J): Promise<J[]> => {
    const out: J[] = []
    for (let args: J | undefined = first; args; args = out[out.length - 1].next) {
      const part = await call('artifact_read', { id: of, path: 'f.txt', ...args })
      assert.ok(typeof part.text === 'string', JSON.stringify(part).slice(0, 300))
      assert.ok(Buffer.byteLength(part.text) <= PART, `a part of ${Buffer.byteLength(part.text)} bytes`)
      assert.ok(part.text.isWellFormed() && (part.text || part.size === 0), 'whole characters, and never an empty part')
      out.push(part)
      assert.ok(out.length < 200, 'reading on ends')
    }
    return out
  }
  const lines = (n: number, end: string) => Array.from({ length: n }, (_, i) => `const line${i} = 'é€🎮' // ${'x'.repeat(i % 90)}`).join(end)
  const cases: [string, string | Buffer, J][] = [
    ['LF, over 200,000 bytes', lines(5000, '\n') + '\n', {}],
    ['CRLF without a last line ending', lines(5000, '\r\n'), {}],
    ['blank lines at the end', 'a\n\n\n', { offset: 1 }],
    ['a BOM', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(lines(5000, '\n'))]), {}],
    ['one small line', 'a', { offset: 1 }],
    ['seven lines at a time', lines(60, '\n'), { limit: 7 }],
    ['an empty file', '', { offset: 1 }],
    ['one long line of 3-byte characters', '€'.repeat(100_000), {}],
    ['one long line of 4-byte characters, off by one', 'a' + '🎮'.repeat(60_000), {}],
    ['a long line among short ones', `<img>\n<img src="data:${'A'.repeat(230_000)}">\r\n${lines(200, '\n')}\n`, {}],
    ['a line of exactly one part, then one a byte longer', `${'a'.repeat(PART - 1)}\n${'b'.repeat(PART)}\n${'c'.repeat(PART * 3)}\n`, {}],
  ]
  for (const [what, content, first] of cases) {
    const bytes = Buffer.from(content as string)
    const of = await store(content)
    const read = await parts(of, first)
    assert.ok(Buffer.concat(read.map((p) => Buffer.from(p.text))).equals(bytes), `${what}: the parts are not the file`)
    const total = bytes.toString().split('\n').length - (bytes.toString().endsWith('\n') || !bytes.length ? 1 : 0)
    for (const [i, p] of read.entries()) {
      assert.deepEqual([p.size, p.totalLines, p.version], [bytes.length, total, 1], what)
      assert.equal(p.firstLine, i ? read[i - 1].next.offset : Math.min(1, total), what)
      assert.equal('binary' in p, false)
    }
    assert.equal(read[read.length - 1].lastLine, total, what)
  }
  console.log(`large files: ${cases.length} kinds come back byte for byte from their parts`)

  // A large file without a range: the first part, the facts and how to go on; what the step says.
  const bigText = lines(5000, '\n')
  const big = await store(bigText)
  const head = await call('artifact_read', { id: big, path: 'f.txt' })
  assert.deepEqual(Object.keys(head), ['path', 'size', 'version', 'firstLine', 'lastLine', 'totalLines', 'next', 'text'])
  assert.deepEqual(head.next, { version: 1, offset: head.lastLine + 1 })
  const some = await call('artifact_read', { id: big, path: 'f.txt', offset: 101, limit: 3 })
  assert.equal(some.text, bigText.split('\n').slice(100, 103).join('\n') + '\n')
  assert.deepEqual([some.firstLine, some.lastLine, some.next], [101, 103, { version: 1, offset: 104 }])
  const label = (args: J, result?: J) => artifactReadLabel(args.path, args.offset, result && JSON.stringify(result))
  assert.equal(label({ id: big, path: 'f.txt', offset: 101 }, some), 'Read f.txt of an artifact, lines 101–103')
  assert.equal(label({ id: big, path: 'f.txt' }, head), `Read f.txt of an artifact, lines 1–${head.lastLine}`)
  assert.equal(label({ id: big, path: 'f.txt', offset: 101 }), 'Read f.txt of an artifact, from line 101')
  assert.equal(label({ id, path: 'index.html' }, page), 'Read index.html of an artifact')
  // `next` names the version: a change in between does not mix two.
  await call('artifact_update', { id: big, files: [{ path: 'f.txt', content: 'new' }] })
  assert.equal((await call('artifact_read', { id: big, path: 'f.txt', ...head.next })).firstLine, head.lastLine + 1)

  // Up to 200,000 bytes nothing changed; one more comes in parts.
  const whole = await store('x\n'.repeat(100_000))
  assert.deepEqual(await call('artifact_read', { id: whole, path: 'f.txt' }), { path: 'f.txt', size: 200_000, text: 'x\n'.repeat(100_000) })
  assert.equal((await call('artifact_read', { id: await store('x\n'.repeat(100_000) + 'x'), path: 'f.txt' })).totalLines, 100_001)
  // Bytes that are not UTF-8 stay binary, large or small, with a range or without.
  for (const n of [10, 300_000]) {
    const binary = await store(Buffer.alloc(n, 0xff))
    for (const range of [{}, { offset: 1 }]) assert.deepEqual(await call('artifact_read', { id: binary, path: 'f.txt', ...range }), { path: 'f.txt', size: n, binary: true })
  }
  const emoji = await store('🎮🎮\nb')
  for (const [args, want] of [
    [{ offset: 0 }, /offset must be 1 or more/], [{ offset: -3 }, /offset must be 1 or more/], [{ offset: '5' }, /offset must be an integer/], [{ offset: 1.5 }, /offset must be an integer/],
    [{ limit: 0 }, /limit must be 1 or more/], [{ limit: '10' }, /limit must be an integer/], [{ skip: -1 }, /skip must be 0 or more/],
    [{ offset: 3 }, /offset 3 is past the end: the file has 2 lines/], [{ skip: 5 }, /skip 5 is past the end of line 1, which has 5 characters/], [{ skip: 1 }, /middle of a character/],
    [{ path: undefined, offset: 1 }, /need a path/], [{ path: undefined, limit: 5 }, /need a path/],
  ] as [J, RegExp][]) assert.match((await call('artifact_read', { id: emoji, path: 'f.txt', ...args })).error ?? '', want, JSON.stringify(args))
  assert.ok((await call('artifact_read', { id: emoji, path: 'f.txt', offset: 1 }, user2)).error)
  console.log('large files: first part without a range, labels, versions, binaries and bad ranges')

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

  // It is in every round's system prompt: 600 characters of guidance and a line about artifact_console, plus a sentence when the
  // agent can't look at what it made, and one more for an admin who can set that up.
  const prompt = artifactPrompt()
  assert.ok(prompt.length > 0 && prompt.length <= 850, `prompt is ${prompt.length} chars`)
  assert.match(prompt, /cannot run artifacts yourself here: never ask the user for a public share link/)
  assert.doesNotMatch(prompt, /artifact_view|Settings/)
  const setUp = artifactPrompt(false, true)
  assert.ok(setUp.startsWith(prompt) && setUp.length <= 940, `admin prompt is ${setUp.length} chars`)
  assert.match(setUp, /Settings → Users/)
  assert.doesNotMatch(artifactPrompt(true), /share link|cannot run artifacts/)
  console.log(`artifactPrompt: ${prompt.length} chars, ${setUp.length} for an admin who can set the viewer up`)
} finally {
  rmSync(dir, { recursive: true, force: true })
}
