// Path rules for artifact files (src/data/artifacts.ts), shared by the client and the server
// (in the Dockerfile's COPY list). Pure functions, no browser or Node APIs.

import { ARTIFACT_LIMITS } from './artifacts.ts'

export type PathCheck = { ok: true; path: string } | { ok: false; reason: string }

const BAD_CHARS = /[:*?"<>|]/
// Escapes that decode to '.', '/', '\' or NUL; everything else is kept literally.
const BAD_ESCAPE = /%(?:2e|2f|5c|00)/i
const BAD_CONTROL = /[\u0000-\u001f\u007f]/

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
  const path = raw.normalize('NFC')
  const fail = (reason: string): PathCheck => ({ ok: false, reason })

  if (!path) return fail('path is empty')
  if (path.startsWith('/')) return fail("path starts with '/'")
  if (path.includes('\\')) return fail('path has a backslash')
  if (BAD_CONTROL.test(path)) return fail('path has a control character')
  if (BAD_ESCAPE.test(path)) return fail('path has a forbidden percent-escape')
  if (path.length > ARTIFACT_LIMITS.pathChars) return fail(`path is longer than ${ARTIFACT_LIMITS.pathChars} characters`)
  if (BAD_CHARS.test(path)) return fail('path has a forbidden character')

  const segments = path.split('/')
  for (const seg of segments) {
    if (!seg) return fail('path has an empty segment')
    if (seg === '..') return fail("path has a '..' segment")
    if (seg === '.') return fail("path has a '.' segment")
    if (seg.length > 100) return fail('path segment is longer than 100 characters')
    if (seg.endsWith('.') || seg.endsWith(' ')) return fail("path segment ends with '.' or ' '")
  }
  return { ok: true, path }
}

/**
 * Checks a whole version's set of canonical paths (already passed checkArtifactPath).
 * Returns null when fine, else a short human reason. Refused: more than ARTIFACT_LIMITS.files
 * paths; two paths equal after lower-casing (`A.js` and `a.js`), or where one path is a
 * folder of another (`a` and `a/b.js`); no root `index.html` (exactly that, lower case).
 */
export function checkFileSet(paths: string[]): string | null {
  if (paths.length > ARTIFACT_LIMITS.files) return `more than ${ARTIFACT_LIMITS.files} files`

  const seen = new Set<string>()
  for (const path of paths) {
    const lower = path.toLowerCase()
    if (seen.has(lower)) return `duplicate path ignoring case: ${path}`
    seen.add(lower)
  }

  for (const path of paths) {
    const lower = path.toLowerCase()
    for (let i = lower.indexOf('/'); i !== -1; i = lower.indexOf('/', i + 1)) {
      const folder = lower.slice(0, i)
      if (seen.has(folder)) return `path '${folder}' is a folder of '${path}'`
    }
  }

  if (!paths.includes('index.html')) return 'missing index.html at the root'
  return null
}
