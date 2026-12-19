import type { ArtifactAuthor, ArtifactDetail, ArtifactFile, ArtifactFileInput, ArtifactSummary, ArtifactUsage } from '../src/data/artifacts.ts'

// The artifacts' records in SQLite (server/db.ts `database()`), with their bytes in the blob
// store (server/artifactBlobs.ts). Tables are created on first use by ensureArtifactTables().
//
// Tables:
//   artifacts          (id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, title TEXT NOT NULL, icon TEXT,
//                       current_version INTEGER NOT NULL, epoch INTEGER NOT NULL DEFAULT 0,
//                       network INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)
//   artifact_versions  (artifact_id TEXT NOT NULL, version INTEGER NOT NULL, note TEXT NOT NULL, author TEXT NOT NULL,
//                       pinned INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, PRIMARY KEY (artifact_id, version))
//   artifact_files     (artifact_id TEXT NOT NULL, version INTEGER NOT NULL, path TEXT NOT NULL, hash TEXT NOT NULL,
//                       size INTEGER NOT NULL, PRIMARY KEY (artifact_id, version, path))
//   artifact_shares    (token TEXT PRIMARY KEY, artifact_id TEXT NOT NULL, version INTEGER NOT NULL,
//                       created_at INTEGER NOT NULL, expires_at INTEGER)
// plus an index on artifact_files(hash) and artifacts(user_id).
//
// Errors are HttpError (server/http.ts): 400 for bad input (with the reason from
// src/data/artifactPaths.ts), 404 for an artifact or version that is not the user's or does not
// exist, 413 for limits (ARTIFACT_LIMITS) and the account's quota.

/** Creates the tables and indexes if missing. Idempotent; every function below calls it first. */
export function ensureArtifactTables(): void {
  throw new Error('not implemented')
}

export function listArtifacts(userId: number): ArtifactSummary[] {
  void userId
  throw new Error('not implemented')
}

/** Null when it does not exist or is not this user's. versionList newest first. */
export function getArtifact(userId: number, id: string): ArtifactDetail | null {
  void userId, id
  throw new Error('not implemented')
}

/**
 * Bytes: each distinct hash among all files of all versions of all this user's artifacts, counted once.
 */
export function usage(userId: number): ArtifactUsage {
  void userId
  throw new Error('not implemented')
}

/**
 * A new artifact with version 1. Checks: title trimmed, 1..titleChars; every path with
 * checkArtifactPath (the canonical path is stored), the set with checkFileSet; file and version
 * sizes; the artifact count; the user's quota (usage plus the bytes of hashes this user does not
 * have yet). Bytes go to the blob store before the rows are written in one transaction.
 * id: 16 random lowercase hex characters.
 */
export async function createArtifact(userId: number, input: { title: string; icon?: string | null; files: ArtifactFileInput[]; note?: string; author: ArtifactAuthor }): Promise<ArtifactDetail> {
  void userId, input
  throw new Error('not implemented')
}

/**
 * A new version (max existing version + 1): the files of `base` (default: current), `files`
 * written over them (paths canonicalised first), `remove` (canonical paths, each must exist in
 * base) taken out. Same checks as createArtifact. It becomes the current version; then pruneVersions.
 */
export async function addVersion(userId: number, id: string, input: { base?: number; files?: ArtifactFileInput[]; remove?: string[]; note?: string; author: ArtifactAuthor }): Promise<ArtifactDetail> {
  void userId, id, input
  throw new Error('not implemented')
}

/** title (same rule as create), icon (null or 1..16 characters), network, currentVersion (must exist). */
export function updateArtifact(userId: number, id: string, patch: { title?: string; icon?: string | null; network?: boolean; currentVersion?: number }): ArtifactDetail {
  void userId, id, patch
  throw new Error('not implemented')
}

export function setPinned(userId: number, id: string, version: number, pinned: boolean): ArtifactDetail {
  void userId, id, version, pinned
  throw new Error('not implemented')
}

/** Removes the artifact, its versions, files and shares, then collects unused blobs. */
export async function deleteArtifact(userId: number, id: string): Promise<void> {
  void userId, id
  throw new Error('not implemented')
}

/** Bumps the epoch: every render token made before stops working. */
export function rotateEpoch(userId: number, id: string): void {
  void userId, id
  throw new Error('not implemented')
}

/** Files of a version, sorted by path. 404 when the version does not exist. */
export function listFiles(userId: number, id: string, version: number): ArtifactFile[] {
  void userId, id, version
  throw new Error('not implemented')
}

/** The bytes of one file of a version, or null when there is no such file. 404 for an unknown artifact/version. */
export async function readFile(userId: number, id: string, version: number, path: string): Promise<Buffer | null> {
  void userId, id, version, path
  throw new Error('not implemented')
}

/**
 * Keeps the newest ARTIFACT_LIMITS.keepVersions versions plus every pinned, current or shared one
 * (a row in artifact_shares); deletes the rest's rows, then collectBlobs.
 */
export async function pruneVersions(id: string): Promise<void> {
  void id
  throw new Error('not implemented')
}

/** Deletes every blob in the blob store no artifact_files row refers to (only the given hashes when passed). */
export async function collectBlobs(hashes?: string[]): Promise<void> {
  void hashes
  throw new Error('not implemented')
}

// ---- For the render route (no user: the token is the capability) ----

/** The epoch and network switch of an artifact, or null when it does not exist. */
export function renderInfo(id: string): { epoch: number; network: boolean } | null {
  void id
  throw new Error('not implemented')
}

/** The hash and size of a file of a version, or null. `path` is canonical. */
export function renderFile(id: string, version: number, path: string): { hash: string; size: number } | null {
  void id, version, path
  throw new Error('not implemented')
}

/** Removes every artifact of a user (registered with onUserGone from server/db.ts). */
export async function deleteUserArtifacts(userId: number): Promise<void> {
  void userId
  throw new Error('not implemented')
}
