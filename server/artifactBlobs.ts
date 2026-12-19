import { dataDir } from './db.ts'

// Content-addressed storage for artifact file bytes: one file per distinct content, named by its
// sha256, under DATA_DIR/artifacts/blobs/<first 2 hex>/<64 hex>. Which blobs are still used is
// the database's business (server/artifactStore.ts); this module only stores bytes.

/** The blob folder (DATA_DIR/artifacts/blobs). */
export const blobRoot = () => `${dataDir()}/artifacts/blobs`

/** sha256 of the bytes, lowercase hex. */
export function hashBytes(bytes: Uint8Array): string {
  void bytes
  throw new Error('not implemented')
}

/** Throws (Error) unless `hash` is 64 lowercase hex characters. Every function taking a hash calls it first. */
export function assertHash(hash: string): void {
  void hash
  throw new Error('not implemented')
}

/** The file of a blob (whether or not it exists). */
export function blobPath(hash: string): string {
  void hash
  throw new Error('not implemented')
}

/**
 * Stores bytes and returns their hash. Writes to a temporary file in the same folder (mode 0600,
 * folders 0700) and renames it into place, so a crash never leaves a half-written blob under its
 * hash; when the blob already exists nothing is written. Safe to call twice at once for the same bytes.
 */
export async function putBlob(bytes: Uint8Array): Promise<string> {
  void bytes
  throw new Error('not implemented')
}

/** The bytes of a blob, or null when it does not exist. */
export async function readBlob(hash: string): Promise<Buffer | null> {
  void hash
  throw new Error('not implemented')
}

/** Removes a blob; no error when it is already gone. */
export async function deleteBlob(hash: string): Promise<void> {
  void hash
  throw new Error('not implemented')
}
