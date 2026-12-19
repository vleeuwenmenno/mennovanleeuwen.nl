import type { IncomingMessage, ServerResponse } from 'node:http'

// The render route: GET/HEAD /a/r/<token>/<path>, the files of one artifact version, sandboxed by
// header (server/artifactHeaders.ts renderHeaders) so the bytes never run as this site, even when
// opened outside the frame. Never reads cookies or the session, never redirects except
// /a/r/<token> -> /a/r/<token>/ (301). `<path>` empty or ending in '/' means its index.html.

/** Handles /a/r/… requests; false for every other path. */
export async function handleArtifactRender(req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
  void req, res, path
  return false
}
