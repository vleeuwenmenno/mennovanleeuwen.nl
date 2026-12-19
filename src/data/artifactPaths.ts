// Path rules for artifact files (src/data/artifacts.ts), shared by the client and the server
// (in the Dockerfile's COPY list). Pure functions, no browser or Node APIs.

import { ARTIFACT_LIMITS } from './artifacts.ts'

export type PathCheck = { ok: true; path: string } | { ok: false; reason: string }

/**
 * Checks one file path as a client or agent sent it and returns its canonical form.
 *
 * Canonical: Unicode NFC, '/'-separated, relative (no leading '/'), no empty, '.' or '..'
 * segments, at most ARTIFACT_LIMITS.pathChars characters, each segment at most 100 characters.
 * Refused (ok: false, with a short human reason): empty paths; a leading '/'; any '\'; NUL or other
 * control characters (U+0000–U+001F, U+007F); '..' or '.' segments; empty segments ('a//b', a
 * trailing '/'); percent-escapes that decode to '.', '/', '\' or NUL (`%2e`, `%2f`, `%5c`, `%00`,
 * any case) — every other '%' is kept literally; segments ending in '.' or ' ' (Windows); the
 * characters `:*?"<>|`.
 * A segment starting with '.' is allowed (e.g. '.nojekyll') but not '.' or '..' themselves.
 */
export function checkArtifactPath(raw: string): PathCheck {
  void raw
  void ARTIFACT_LIMITS
  throw new Error('not implemented')
}

/**
 * Checks a whole version's set of canonical paths (already passed checkArtifactPath).
 * Returns null when fine, else a short human reason. Refused: more than ARTIFACT_LIMITS.files
 * paths; two paths equal after lower-casing (`A.js` and `a.js`), or where one path is a
 * folder of another (`a` and `a/b.js`); no root `index.html` (exactly that, lower case).
 */
export function checkFileSet(paths: string[]): string | null {
  void paths
  throw new Error('not implemented')
}
