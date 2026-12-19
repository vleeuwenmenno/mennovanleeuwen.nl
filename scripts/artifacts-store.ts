import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'artifacts-store-'))
process.env.DATA_DIR = dir
process.env.SESSION_SECRET = 'test-secret'

try {
  const { ARTIFACT_LIMITS } = await import('../src/data/artifacts.ts')
  const {
    ensureArtifactTables,
    createArtifact,
    getArtifact,
    listArtifacts,
    usage,
    addVersion,
    updateArtifact,
    setPinned,
    rotateEpoch,
    listFiles,
    readFile,
    renderInfo,
    renderFile,
  } = await import('../server/artifactStore.ts')
  const { HttpError } = await import('../server/http.ts')
  const hasStatus = (status: number) => (err: unknown) => {
    assert.ok(err instanceof HttpError)
    assert.equal(err.status, status)
    return true
  }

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
  assert.throws(() => listFiles(2, a.id, 1), hasStatus(404))
  assert.throws(() => updateArtifact(2, a.id, { title: 'steal' }), hasStatus(404))
  assert.throws(() => setPinned(2, a.id, 1, true), hasStatus(404))
  console.log('ownership: user 2 sees none of user 1')

  const v1Files = listFiles(1, a.id, 1)
  assert.deepEqual(v1Files.map((f) => f.path), ['caf\u00e9.txt', 'img.bin', 'index.html'])
  assert.equal(v1Files.find((f) => f.path === 'caf\u00e9.txt')!.size, Buffer.byteLength('caf\u00e9'))
  assert.deepEqual(await readFile(1, a.id, 1, 'img.bin'), img)
  assert.deepEqual(await readFile(1, a.id, 1, nfdPath), Buffer.from('caf\u00e9'))
  assert.equal(await readFile(1, a.id, 1, 'missing.txt'), null)
  console.log('listFiles/readFile: NFC canonical paths, bytes round trip, missing null')

  const v2 = await addVersion(1, a.id, {
    base: 1,
    files: [
      { path: 'index.html', text: '<h1>v2</h1>' },
      { path: 'new.txt', text: 'new' },
    ],
    remove: [nfdPath],
    note: '  second  ',
    author: 'agent',
  })
  assert.equal(v2.currentVersion, 2)
  assert.equal(v2.versions, 2)
  assert.deepEqual(v2.versionList.map((v) => v.version), [2, 1])
  assert.equal(v2.versionList[0].note, 'second')
  assert.equal(v2.versionList[0].author, 'agent')
  assert.equal(v2.versionList[0].files, 3)
  assert.equal(v2.versionList[1].files, 3)
  assert.equal(v2.bytes, Buffer.byteLength('<h1>v2</h1>') + Buffer.byteLength('new') + img.length)
  assert.deepEqual(listFiles(1, a.id, 2).map((f) => f.path), ['img.bin', 'index.html', 'new.txt'])
  assert.equal(await readFile(1, a.id, 2, 'caf\u00e9.txt'), null)
  assert.deepEqual(await readFile(1, a.id, 1, 'caf\u00e9.txt'), Buffer.from('caf\u00e9'))

  const v3 = await addVersion(1, a.id, { files: [{ path: 'new.txt', text: 'v3' }], author: 'user' })
  assert.equal(v3.currentVersion, 3)
  assert.equal(v3.versions, 3)
  assert.equal(await readFile(1, a.id, 3, 'new.txt').then((b) => b?.toString()), 'v3')
  assert.equal(await readFile(1, a.id, 2, 'new.txt').then((b) => b?.toString()), 'new')
  console.log('addVersion: base, overwrite, remove, default base, newest current')

  await assert.rejects(addVersion(1, a.id, { remove: ['index.html'], author: 'user' }), hasStatus(400))
  await assert.rejects(addVersion(1, a.id, { remove: ['nope.txt'], author: 'user' }), hasStatus(400))
  await assert.rejects(
    createArtifact(1, { title: 'Bad path', author: 'user', files: [{ path: '../evil.txt', text: 'x' }, { path: 'index.html', text: 'x' }] }),
    hasStatus(400),
  )
  await assert.rejects(
    createArtifact(1, {
      title: 'Dup',
      author: 'user',
      files: [{ path: 'index.html', text: 'x' }, { path: nfdPath, text: 'a' }, { path: 'caf\u00e9.txt', text: 'b' }],
    }),
    hasStatus(400),
  )
  await assert.rejects(
    createArtifact(1, { title: 'Bad b64', author: 'user', files: [{ path: 'index.html', text: 'x' }, { path: 'a.bin', base64: 'abc' }] }),
    hasStatus(400),
  )
  await assert.rejects(
    createArtifact(1, { title: 'Both', author: 'user', files: [{ path: 'index.html', text: 'x', base64: 'eA==' }] }),
    hasStatus(400),
  )
  await assert.rejects(
    createArtifact(1, {
      title: 'Too big',
      author: 'user',
      files: [{ path: 'index.html', text: 'x'.repeat(ARTIFACT_LIMITS.fileBytes + 1) }],
    }),
    hasStatus(413),
  )
  console.log('validation: bad path, duplicate, bad base64, remove index.html, fileBytes 413')

  const pinned = setPinned(1, a.id, 1, true)
  assert.equal(pinned.versionList.find((v) => v.version === 1)!.pinned, true)
  assert.equal(pinned.versionList.find((v) => v.version === 2)!.pinned, false)
  const updated = updateArtifact(1, a.id, { title: '  Renamed  ', icon: null, network: true, currentVersion: 1 })
  assert.equal(updated.title, 'Renamed')
  assert.equal(updated.icon, null)
  assert.equal(updated.network, true)
  assert.equal(updated.currentVersion, 1)
  assert.equal(updated.bytes, Buffer.byteLength(html) + Buffer.byteLength('caf\u00e9') + img.length)
  assert.throws(() => updateArtifact(1, a.id, { currentVersion: 99 }), hasStatus(404))
  assert.throws(() => updateArtifact(1, a.id, { title: '   ' }), hasStatus(400))
  assert.throws(() => listFiles(1, a.id, 99), hasStatus(404))
  assert.throws(() => updateArtifact(1, a.id, { icon: '' }), hasStatus(400))
  await assert.rejects(readFile(1, a.id, 99, 'index.html'), hasStatus(404))
  console.log('setPinned/updateArtifact/listFiles: pin, rename, unknown version 404')

  assert.deepEqual(renderInfo(a.id), { epoch: 0, network: true })
  rotateEpoch(1, a.id)
  assert.equal(renderInfo(a.id)!.epoch, 1)
  assert.equal(renderInfo('0000000000000000'), null)
  const rf = renderFile(a.id, 2, 'new.txt')
  assert.ok(rf)
  assert.equal(rf.size, 3)
  assert.equal(rf.hash, listFiles(1, a.id, 2).find((f) => f.path === 'new.txt')!.hash)
  assert.equal(renderFile(a.id, 2, 'missing.txt'), null)
  assert.equal(renderFile('0000000000000000', 1, 'index.html'), null)
  assert.throws(() => rotateEpoch(2, a.id), hasStatus(404))
  console.log('rotateEpoch/renderInfo/renderFile: epoch bump, render lookup, missing null')
} finally {
  rmSync(dir, { recursive: true, force: true })
}
