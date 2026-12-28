import type { ArtifactGitDiffFile } from '../src/data/artifactGit.ts'
import { PATCH_MAX } from './gitShapes.ts'

// What a commit of an artifact changes, as unified diffs (server/artifactGit.ts), made here from the
// bytes that were last synced and the ones the commit holds. Pure functions.

const CONTEXT = 3
/** How many lines may differ before two texts are no longer compared line by line, but shown as all out, all in: still exactly the change, only longer. */
const MAX_EDITS = 1200

/** The bytes as text, or null: a NUL, or no UTF-8. */
export function textOf(bytes: Uint8Array): string | null {
  if (bytes.includes(0)) return null
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    return null
  }
}

/** Lines without their \n; a text that ends in one has no empty line after it. */
function linesOf(text: string): { lines: string[]; open: boolean } {
  if (!text) return { lines: [], open: false }
  const lines = text.split('\n')
  const open = lines.at(-1) !== ''
  if (!open) lines.pop()
  return { lines, open }
}

/** For the lines of `a` and `b` (Myers' algorithm): which of `a` go and which of `b` come. Null past MAX_EDITS. */
function compare(a: string[], b: string[]): { gone: Uint8Array; come: Uint8Array } | null {
  const n = a.length, m = b.length
  const gone = new Uint8Array(n), come = new Uint8Array(m)
  const most = Math.min(n + m, MAX_EDITS)
  const trail: Int32Array[] = []
  let v = new Int32Array(2 * most + 3)
  const mid = most + 1
  for (let d = 0; d <= most; d++) {
    // Only what this step reads is kept: the diagonals -d-1..d+1 as they were before it.
    trail.push(v.slice(mid - d - 1, mid + d + 2))
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[mid + k - 1] < v[mid + k + 1]) ? v[mid + k + 1] : v[mid + k - 1] + 1
      let y = x - k
      while (x < n && y < m && a[x] === b[y]) (x++, y++)
      v[mid + k] = x
      if (x >= n && y >= m) {
        // Back along the way it came.
        for (let e = d, i = n, j = m; e > 0; e--) {
          const was = trail[e]
          const at = (q: number) => was[q + e + 1]
          const q = i - j
          const from = q === -e || (q !== e && at(q - 1) < at(q + 1)) ? q + 1 : q - 1
          const px = at(from), py = px - from
          if (from === q + 1) come[py] = 1
          else gone[px] = 1
          i = px
          j = py
        }
        return { gone, come }
      }
    }
  }
  return null
}

export type TextDiff = { patch: string; additions: number; deletions: number; /** The numbers of the new text's lines that were added or changed */ added: number[] }

/** A unified diff (its hunks), '' when the texts are the same. */
export function diffText(before: string, after: string): TextDiff {
  const a = linesOf(before), b = linesOf(after)
  // The last line without a line break is another line than the same one with it.
  const END = '\n'
  const x = a.open ? [...a.lines.slice(0, -1), a.lines.at(-1)! + END] : a.lines
  const y = b.open ? [...b.lines.slice(0, -1), b.lines.at(-1)! + END] : b.lines
  let start = 0
  while (start < x.length && start < y.length && x[start] === y[start]) start++
  let ex = x.length, ey = y.length
  while (ex > start && ey > start && x[ex - 1] === y[ey - 1]) (ex--, ey--)
  const found = compare(x.slice(start, ex), y.slice(start, ey))
  const gone = (i: number) => i >= start && i < ex && (!found || found.gone[i - start] === 1)
  const come = (j: number) => j >= start && j < ey && (!found || found.come[j - start] === 1)
  const show = (mark: string, l: string) => (l.endsWith(END) ? `${mark}${l.slice(0, -1)}\n\\ No newline at end of file` : `${mark}${l}`)

  const out: string[] = []
  const added: number[] = []
  let deletions = 0
  let i = start, j = start
  while (i < x.length || j < y.length) {
    // On to the next change.
    while (i < x.length && j < y.length && !gone(i) && !come(j)) (i++, j++)
    if (i >= x.length && j >= y.length) break
    const from = Math.max(0, Math.min(i, CONTEXT))
    const hunk = x.slice(i - from, i).map((l) => show(' ', l))
    const [ox, oy] = [i - from, j - from]
    let quiet = 0
    while (i < x.length || j < y.length) {
      if (i < x.length && gone(i)) (hunk.push(show('-', x[i++])), deletions++, (quiet = 0))
      else if (j < y.length && come(j)) (hunk.push(show('+', y[j])), added.push(++j), (quiet = 0))
      else {
        // Far enough from this change: the next one, unless it is close, starts a hunk of its own.
        if (quiet === CONTEXT * 2) break
        hunk.push(show(' ', x[i++]))
        j++
        quiet++
      }
    }
    if (quiet > CONTEXT) {
      hunk.length -= quiet - CONTEXT
      i -= quiet - CONTEXT
      j -= quiet - CONTEXT
    }
    const [lx, ly] = [i - ox, j - oy]
    out.push(`@@ -${lx ? ox + 1 : ox},${lx} +${ly ? oy + 1 : oy},${ly} @@`, ...hunk)
  }
  return { patch: out.join('\n'), additions: added.length, deletions, added }
}

const linesIn = (s: string) => (s ? s.split('\n').length : 0)

/** From `from` on, `room` characters of a patch at most, up to a line's end where there is one. */
export function partOf(patch: string, from: number, room: number): { patch: string; next: number | null; cut: { lines: number; chars: number } | null } {
  if (patch.length - from <= room) return { patch: patch.slice(from), next: null, cut: null }
  const end = patch.lastIndexOf('\n', from + room)
  let next = end > from ? end + 1 : from + room
  // Not in the middle of a character.
  if (next > from + 1 && /^[\uD800-\uDBFF][\uDC00-\uDFFF]$/.test(patch.slice(next - 1, next + 1))) next--
  return { patch: patch.slice(from, next), next, cut: { lines: linesIn(patch.slice(next)), chars: patch.length - next } }
}

/** What one answer holds of all files' diffs together; the rest is asked for a file at a time. */
const ALL_MAX = 256 * 1024

/** Cuts what is too long to send at once, saying how much is missing of each. */
export function cutDiffs(files: (Omit<ArtifactGitDiffFile, 'cut' | 'next'> & { patch: string | null })[]): ArtifactGitDiffFile[] {
  let left = ALL_MAX
  return files.map((f) => {
    if (f.patch === null) return { ...f, next: null, cut: null }
    const part = left > 0 ? partOf(f.patch, 0, Math.min(PATCH_MAX, left)) : { patch: '', next: f.patch ? 0 : null, cut: f.patch ? { lines: linesIn(f.patch), chars: f.patch.length } : null }
    left -= part.patch.length
    return { ...f, ...part }
  })
}
