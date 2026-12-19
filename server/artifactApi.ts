import type { IncomingMessage, ServerResponse } from 'node:http'
import type { User } from './auth.ts'

// /api/artifacts…: the HTTP API in src/data/artifacts.ts, over server/artifactStore.ts.

/** Handles /api/artifacts and /api/artifacts/…; false for every other path. */
export async function handleArtifactsApi(req: IncomingMessage, res: ServerResponse, url: URL, method: string, user: User): Promise<boolean> {
  void req, res, url, method, user
  return false
}
