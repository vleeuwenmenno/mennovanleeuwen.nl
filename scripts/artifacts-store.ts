import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'artifacts-store-'))
process.env.DATA_DIR = dir
process.env.SESSION_SECRET = 'test-secret'

try {
  const { ARTIFACT_LIMITS } = await import('../src/data/artifacts.ts')
  const { ensureArtifactTables, createArtifact, getArtifact, listArtifacts, usage } = await import(
    '../server/artifactStore.ts'
  )

  ensureArtifactTables()
  ensureArtifactTables()
  console.log('ensureArtifactTables: idempotent')

  const nfdPath = 'caf\u00e9.txt'.normalize('NFD')
  const html = '<h1>hello</h1>'
  const img = Buffer.from([0, 1, 2, 250, 255])
  const a = await createArtifact(1, {
    title: '  My app  ',
    icon: ' 🚀 ',
    note: '  first note  ',
    author: 'user',
    files: [
      { path: 'index.html', text: html },
      { path: nfdPath, text: 'caf\u00e9' },
      { path: 'img.bin', base64: img.toString('base64') },
    ],
  })
  assert.match(a.id, /^[0-9a-f]{16}$/)
  assert.equal(a.title, 'My app')
  assert.equal(a.icon, '🚀')
  assert.equal(a.currentVersion, 1)
  assert.equal(a.versions, 1)
  assert.equal(a.bytes, Buffer.byteLength(html) + Buffer.byteLength('caf\u00e9') + img.length)
  assert.equal(a.network, false)
  assert.equal(a.versionList.length, 1)
  assert.equal(a.versionList[0].note, 'first note')
  assert.equal(a.versionList[0].author, 'user')
  assert.equal(a.versionList[0].pinned, false)
  assert.equal(a.versionList[0].files, 3)
  const detail = getArtifact(1, a.id)
  assert.ok(detail)
  assert.deepEqual(detail, a)
  console.log('createArtifact/getArtifact: round trip, icon/note trimmed, canonical paths')

  const shared = 'same content'
  const b = await createArtifact(1, {
    title: 'Shared bytes',
    author: 'agent',
    files: [
      { path: 'index.html', text: shared },
      { path: 'copy.txt', text: shared },
    ],
  })
  const listed = listArtifacts(1)
  assert.equal(listed.length, 2)
  assert.deepEqual(new Set(listed.map((x) => x.id)), new Set([a.id, b.id]))
  const u = usage(1)
  assert.equal(u.artifacts, 2)
  assert.equal(u.limit, ARTIFACT_LIMITS.userBytes)
  assert.equal(
    u.bytes,
    Buffer.byteLength(html) + Buffer.byteLength('caf\u00e9') + img.length + Buffer.byteLength(shared),
  )
  console.log('listArtifacts/usage: two artifacts, shared content counted once')


  assert.equal(getArtifact(2, a.id), null)
  assert.equal(getArtifact(1, 'not-an-id'), null)
  assert.equal(listArtifacts(2).length, 0)
  assert.equal(usage(2).artifacts, 0)
  assert.equal(usage(2).bytes, 0)
  console.log('ownership: user 2 sees none of user 1')
} finally {
  rmSync(dir, { recursive: true, force: true })
}
