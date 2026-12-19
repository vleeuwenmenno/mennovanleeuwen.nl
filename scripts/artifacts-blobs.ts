import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'artifacts-blobs-'))
process.env.DATA_DIR = dir
process.env.SESSION_SECRET = 'test-secret'

try {
  const { assertHash, blobPath, blobRoot, deleteBlob, hashBytes, putBlob, readBlob } = await import(
    '../server/artifactBlobs.ts'
  )

  assert.equal(hashBytes(new Uint8Array()), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
  assert.equal(hashBytes(new TextEncoder().encode('abc')), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  console.log('hashBytes: known sha256 values match')

  const data = randomBytes(1024 * 1024)
  const hash = await putBlob(data)
  assert.equal(hash, hashBytes(data))
  assert.deepEqual(await readBlob(hash), data)
  console.log('putBlob/readBlob: 1 MB round trip')

  assert.equal(await putBlob(data), hash)
  assert.deepEqual(readdirSync(dirname(blobPath(hash))), [hash])
  console.log('putBlob twice: same hash, one file')

  const concurrent = randomBytes(64 * 1024)
  const hashes = await Promise.all(Array.from({ length: 10 }, () => putBlob(concurrent)))
  assert.equal(new Set(hashes).size, 1)
  assert.equal(hashes[0], hashBytes(concurrent))
  const names = readdirSync(dirname(blobPath(hashes[0])))
  assert.deepEqual(names, [hashes[0]])
  console.log('putBlob x10 concurrent: all succeed, no temp files')

  if (process.platform !== 'win32') {
    assert.equal(statSync(blobPath(hash)).mode & 0o777, 0o600)
    assert.equal(statSync(dirname(blobPath(hash))).mode & 0o777, 0o700)
    assert.equal(statSync(blobRoot()).mode & 0o777, 0o700)
    console.log('modes: file 0600, shard and root 0700')
  } else {
    console.log('modes: skipped on win32')
  }

  for (const bad of ['../etc/passwd', 'a'.repeat(63), 'a'.repeat(65), 'A'.repeat(64), '']) {
    assert.throws(() => assertHash(bad), { message: 'bad blob hash' })
    assert.throws(() => blobPath(bad), { message: 'bad blob hash' })
    await assert.rejects(readBlob(bad), { message: 'bad blob hash' })
    await assert.rejects(deleteBlob(bad), { message: 'bad blob hash' })
  }
  console.log('bad hashes: rejected by all functions')

  assert.equal(await readBlob(hashBytes(new TextEncoder().encode('missing'))), null)
  console.log('readBlob unknown hash: null')

  await deleteBlob(hash)
  assert.equal(await readBlob(hash), null)
  await deleteBlob(hash)
  console.log('deleteBlob: removes, second delete is a no-op')
} finally {
  rmSync(dir, { recursive: true, force: true })
}
