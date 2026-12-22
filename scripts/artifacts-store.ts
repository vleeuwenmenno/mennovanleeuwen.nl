import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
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
    deleteArtifact,
    deleteUserArtifacts,
    collectBlobs,
  } = await import('../server/artifactStore.ts')
  const { putBlob, readBlob, hashBytes } = await import('../server/artifactBlobs.ts')
  const { userGone } = await import('../server/db.ts')
  const { HttpError } = await import('../server/http.ts')
  const hasStatus = (status: number) => (err: unknown) => {
    assert.ok(err instanceof HttpError)
    assert.equal(err.status, status)
    return true
  }

  // A database from before games gets the column; its artifacts are normal ones.
  {
    const { database } = await import('../server/db.ts')
    database().exec(`CREATE TABLE artifacts (id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, title TEXT NOT NULL, icon TEXT, current_version INTEGER NOT NULL, epoch INTEGER NOT NULL DEFAULT 0, network INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
      INSERT INTO artifacts VALUES ('00000000000000aa', 99, 'Old', 'rocket', 1, 0, 0, 1, 1)`)
  }
  ensureArtifactTables()
  ensureArtifactTables()
  const migrated = listArtifacts(99)
  assert.deepEqual(migrated.map((m) => [m.title, m.icon, m.kind, m.iconUrl]), [['Old', 'rocket', 'normal', null]])
  assert.equal(updateArtifact(99, '00000000000000aa', { title: 'Still old' }).icon, 'rocket')
  console.log('ensureArtifactTables: idempotent, migrates an old database (old word icons kept)')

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
  assert.equal(u.limit, 2048 * 1024 * 1024, 'the account storage limit (artifacts count toward it)')
  assert.equal(u.used, u.bytes)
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
  const nineMb = 'x'.repeat(9 * 1024 * 1024)
  await assert.rejects(
    createArtifact(1, {
      title: 'Version too big',
      author: 'user',
      files: [
        { path: 'index.html', text: nineMb },
        { path: 'a.txt', text: nineMb },
        { path: 'b.txt', text: nineMb },
      ],
    }),
    hasStatus(413),
  )
  console.log('validation: bad path, duplicate, bad base64, remove index.html, fileBytes/versionBytes 413')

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

  // Kind and icon: a library icon must be the user's own, a picture file must be there and small.
  const { database } = await import('../server/db.ts')
  const now = Date.now()
  for (const u of [20, 21]) database().prepare("INSERT INTO users (id, github_id, login, github_token, created_at, updated_at) VALUES (?, ?, ?, 'x', ?, ?)").run(u, u, `u${u}`, now, now)
  database().prepare('INSERT INTO agent_icons (user_id, slug, prompt, body, created_at, updated_at) VALUES (21, ?, ?, ?, ?, ?)').run('die', 'a die', Buffer.from([1]), now, now)
  const g = await createArtifact(20, { title: 'G', author: 'user', kind: 'game', files: [{ path: 'index.html', text: 'x' }, { path: 'icon.png', base64: 'AAEC' }, { path: 'big.svg', text: ' '.repeat(ARTIFACT_LIMITS.iconBytes + 1) }] })
  assert.deepEqual([g.kind, g.icon, g.iconUrl], ['game', null, null])
  assert.throws(() => updateArtifact(20, g.id, { icon: 'icon:die' }), hasStatus(400))
  assert.throws(() => updateArtifact(20, g.id, { icon: 'big.svg' }), hasStatus(400))
  assert.throws(() => updateArtifact(20, g.id, { kind: 'toy' as 'game' }), hasStatus(400))
  assert.throws(() => updateArtifact(21, g.id, { kind: 'normal' }), hasStatus(404))
  const pictured = updateArtifact(20, g.id, { icon: 'icon.png' })
  assert.match(pictured.iconUrl!, new RegExp(`^/api/artifacts/${g.id}/icon\\?v=[0-9a-f]{16}$`))
  assert.equal(pictured.versions, 1)
  // A later version without the file: no picture, no error.
  assert.equal((await addVersion(20, g.id, { remove: ['icon.png'], author: 'user' })).iconUrl, null)
  console.log('kind and icon: checked, owner only, a removed picture leaves none')

  // An installed artifact's launcher follows it, until the user names it or picks an icon.
  const { artifactLauncher, followArtifact } = await import('../src/data/artifactApps.ts')
  const art = { id: g.id, title: 'One', icon: '🎲', iconUrl: null, kind: 'game' as const }
  const l = { id: 'l', url: '', app: 'artifacts', ...artifactLauncher(art) }
  assert.equal(followArtifact(l, art), null)
  const later = { ...art, title: 'Two', icon: 'icon.svg', iconUrl: '/api/artifacts/x/icon?v=1', kind: 'normal' as const }
  assert.deepEqual(followArtifact(l, later), { label: 'Two', glyph: undefined, image: later.iconUrl, props: { installed: g.id, title: 'Two', icon: later.iconUrl } })
  const own = followArtifact({ ...l, label: 'Mine', glyph: '⭐' }, later)!
  assert.deepEqual([own.label, own.glyph, own.image], ['Mine', '⭐', undefined])
  // Installed before games (only installed and title recorded): keeps its own emoji, follows the default icon.
  const old = { id: 'o', url: '', app: 'artifacts', label: 'One', props: { installed: g.id, title: 'One' } }
  assert.equal(followArtifact({ ...old, glyph: '⭐' }, { ...art, kind: 'normal' as const }), null)
  assert.equal(followArtifact(old, art)!.glyph, '🎲')
  console.log('followArtifact: follows name, icon and kind; a name or icon of one\'s own stays')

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

  await assert.rejects(deleteArtifact(2, a.id), hasStatus(404))
  assert.ok(getArtifact(1, a.id))
  await assert.rejects(deleteArtifact(1, '0000000000000000'), hasStatus(404))

  const sharedBytes = Buffer.from('shared-keep')
  const sharedHash = hashBytes(sharedBytes)
  const uniqueBytes = Buffer.from('unique-c')
  const uniqueHash = hashBytes(uniqueBytes)
  const c = await createArtifact(6, {
    title: 'C',
    author: 'user',
    files: [
      { path: 'index.html', text: sharedBytes.toString() },
      { path: 'unique.txt', text: uniqueBytes.toString() },
    ],
  })
  const d = await createArtifact(6, {
    title: 'D',
    author: 'user',
    files: [{ path: 'index.html', text: sharedBytes.toString() }],
  })
  await deleteArtifact(6, c.id)
  assert.equal(getArtifact(6, c.id), null)
  assert.equal(listArtifacts(6).length, 1)
  assert.ok(await readBlob(sharedHash))
  assert.equal(await readBlob(uniqueHash), null)
  assert.equal(await readFile(6, d.id, 1, 'index.html').then((b) => b?.toString()), sharedBytes.toString())
  console.log('deleteArtifact: removes rows, keeps blob used elsewhere, removes unreferenced')

  const orphanBytes = Buffer.from('orphan-content')
  const orphanHash = await putBlob(orphanBytes)
  assert.deepEqual(await readBlob(orphanHash), orphanBytes)
  await collectBlobs()
  assert.equal(await readBlob(orphanHash), null)
  assert.ok(await readBlob(sharedHash))
  console.log('collectBlobs: removes orphan put directly, keeps referenced')

  const u7a = await createArtifact(7, { title: 'U7 a', author: 'user', files: [{ path: 'index.html', text: 'u7-a' }] })
  const u7b = await createArtifact(7, { title: 'U7 b', author: 'user', files: [{ path: 'index.html', text: 'u7-b' }] })
  const h7a = hashBytes(Buffer.from('u7-a'))
  const h7b = hashBytes(Buffer.from('u7-b'))
  await deleteUserArtifacts(7)
  assert.equal(listArtifacts(7).length, 0)
  assert.deepEqual(usage(7), { bytes: 0, used: 0, limit: 2048 * 1024 * 1024, artifacts: 0, maxArtifacts: 200 })
  assert.equal(await readBlob(h7a), null)
  assert.equal(await readBlob(h7b), null)
  void u7a, u7b
  console.log('deleteUserArtifacts: clears all artifacts and blobs of a user')

  await createArtifact(8, { title: 'U8', author: 'user', files: [{ path: 'index.html', text: 'u8' }] })
  userGone(8)
  for (let i = 0; i < 100 && listArtifacts(8).length > 0; i++) await new Promise((r) => setTimeout(r, 10))
  assert.equal(listArtifacts(8).length, 0)
  console.log('onUserGone: account deletion removes artifacts')

  const p = await createArtifact(9, { title: 'Prune', author: 'user', files: [{ path: 'index.html', text: 'prune-v1' }] })
  setPinned(9, p.id, 1, true)
  for (let v = 2; v <= 55; v++) {
    await addVersion(9, p.id, { files: [{ path: 'index.html', text: `prune-v${v}` }], author: 'user' })
  }
  const pruned = getArtifact(9, p.id)!
  assert.equal(pruned.versions, 51)
  assert.equal(pruned.versionList.length, 51)
  assert.equal(pruned.versionList[0].version, 55)
  assert.equal(pruned.currentVersion, 55)
  assert.equal(pruned.versionList.some((v) => v.version === 1 && v.pinned), true)
  assert.equal(pruned.versionList.some((v) => v.version >= 2 && v.version <= 5), false)
  assert.equal(pruned.versionList.some((v) => v.version === 6), true)
  assert.ok(await readFile(9, p.id, 1, 'index.html'))
  assert.ok(await readBlob(hashBytes(Buffer.from('prune-v1'))))
  assert.ok(await readBlob(hashBytes(Buffer.from('prune-v6'))))
  for (const v of [2, 3, 4, 5]) assert.equal(await readBlob(hashBytes(Buffer.from(`prune-v${v}`))), null)
  console.log('pruneVersions: keeps 50 newest + pinned old, pruned blobs gone from disk')

  // Artifacts count toward the account's Storage limit (server/quota.ts): 100 MB here.
  const { setAppSetting } = await import('../server/db.ts')
  setAppSetting('user_storage_mb', '100')
  const QUOTA = 100 * 1024 * 1024
  for (let i = 0; i < 5; i++) {
    await createArtifact(10, {
      title: `Quota ${i}`,
      author: 'user',
      files: [
        { path: 'index.html', base64: randomBytes(ARTIFACT_LIMITS.fileBytes).toString('base64') },
        { path: 'asset.bin', base64: randomBytes(ARTIFACT_LIMITS.fileBytes).toString('base64') },
      ],
    })
  }
  assert.equal(usage(10).bytes, QUOTA)
  assert.equal(usage(10).artifacts, 5)
  await assert.rejects(
    createArtifact(10, { title: 'Over quota', author: 'user', files: [{ path: 'index.html', text: 'x' }] }),
    hasStatus(413),
  )
  console.log('quota: 5 x 20 MB fills the 100 MB account storage, next create is 413')

  // Parallel writes: each one checks the quota after the ones before it committed.
  const big = () => ({ path: 'index.html', base64: randomBytes(ARTIFACT_LIMITS.fileBytes).toString('base64') })
  const raced = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => createArtifact(11, { title: `Race ${i}`, author: 'user', files: [big()] })))
  assert.equal(raced.filter((r) => r.status === 'fulfilled').length, 10)
  assert.equal(usage(11).bytes, QUOTA)
  console.log('parallel creates: the quota holds (10 of 12)')

  // A delete running while another artifact with the same bytes is written keeps the blob.
  const sameBytes = { path: 'index.html', text: 'shared while deleting' }
  const first = await createArtifact(12, { title: 'First', author: 'user', files: [sameBytes] })
  const [, second] = await Promise.all([deleteArtifact(12, first.id), createArtifact(12, { title: 'Second', author: 'user', files: [sameBytes] })])
  assert.ok(await readBlob(hashBytes(Buffer.from(sameBytes.text))), 'blob kept for the second artifact')
  assert.ok(second.id)
  console.log('delete and create at once: the shared blob stays')
} finally {
  rmSync(dir, { recursive: true, force: true })
}
