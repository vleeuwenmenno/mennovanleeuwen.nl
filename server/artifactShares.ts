import type { IncomingMessage, ServerResponse } from 'node:http'
import type { ArtifactShare } from '../src/data/artifacts.ts'

// Public shares of one artifact version: /a/s/<share token> is a page of this site, with no
// script of its own, showing a "User-made content" bar and the version in a sandboxed frame from
// /a/r/<render token>/. Only admins may create shares. Rows live in artifact_shares
// (server/artifactStore.ts).

export function listShares(userId: number, id: string): ArtifactShare[] {
  void userId, id
  throw new Error('not implemented')
}

export function createShare(userId: number, admin: boolean, id: string, input: { version?: number; expiresIn: number | null }): ArtifactShare {
  void userId, admin, id, input
  throw new Error('not implemented')
}

export function deleteShare(userId: number, id: string, token: string): void {
  void userId, id, token
  throw new Error('not implemented')
}

/** Handles GET/HEAD /a/s/<token>; false for every other path. */
export async function handleArtifactShare(req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
  void req, res, path
  return false
}
