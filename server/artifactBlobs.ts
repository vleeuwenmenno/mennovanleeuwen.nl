import { createHash, randomBytes } from 'node:crypto'
import { access, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { dataDir } from './db.ts'

// Content-addressed storage for artifact file bytes: one file per distinct content, named by its
// sha256, under DATA_DIR/artifacts/blobs/<first 2 hex>/<64 hex>. Which blobs are still used is
// the database's business (server/artifactStore.ts); this module only stores bytes.

/** The blob folder (DATA_DIR/artifacts/blobs). */
export const blobRoot = () => join(dataDir(), 'artifacts', 'blobs')

/** sha256 of the bytes, lowercase hex. */
export function hashBytes(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/** Throws (Error) unless `hash` is 64 lowercase hex characters. Every function taking a hash calls it first. */
export function assertHash(hash: string): void {
  if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error('bad blob hash')
}

/** The file of a blob (whether or not it exists). */
export function blobPath(hash: string): string {
  assertHash(hash)
  return join(blobRoot(), hash.slice(0, 2), hash)
}

const errCode = (err: unknown): string | undefined =>
  typeof err === 'object' && err !== null && 'code' in err ? String(err.code) : undefined

/**
 * Stores bytes and returns their hash. Writes to a temporary file in the same folder (mode 0600,
 * folders 0700) and renames it into place, so a crash never leaves a half-written blob under its
 * hash; when the blob already exists nothing is written. Safe to call twice at once for the same bytes.
 */
export async function putBlob(bytes: Uint8Array): Promise<string> {
  const hash = hashBytes(bytes)
  const final = blobPath(hash)
  try {
    await access(final)
    return hash
  } catch (err) {
    if (errCode(err) !== 'ENOENT') throw err
  }
  await mkdir(dirname(final), { recursive: true, mode: 0o700 })
  const tmp = `${final}.${randomBytes(8).toString('hex')}.tmp`
  try {
    await writeFile(tmp, bytes, { flag: 'wx', mode: 0o600 })
    await rename(tmp, final)
  } catch (err) {
    await unlink(tmp).catch(() => {})
    throw err
  }
  return hash
}

/** The bytes of a blob, or null when it does not exist. */
export async function readBlob(hash: string): Promise<Buffer | null> {
  const path = blobPath(hash)
  try {
    return await readFile(path)
  } catch (err) {
    if (errCode(err) === 'ENOENT') return null
    throw err
  }
}

/** Removes a blob; no error when it is already gone. */
export async function deleteBlob(hash: string): Promise<void> {
  const path = blobPath(hash)
  try {
    await unlink(path)
  } catch (err) {
    if (errCode(err) !== 'ENOENT') throw err
  }
}
