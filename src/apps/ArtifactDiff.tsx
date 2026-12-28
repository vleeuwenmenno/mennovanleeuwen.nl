import { useEffect, useState } from 'react'
import { findingText, type ArtifactGitDiffFile, type ArtifactGitReview, type DiffPart, type SecretFinding } from '../data/artifactGit'
import { diffPart } from '../data/artifactsClient'
import type { GitFile, GitFileStatus } from '../data/gitTypes'
import { FileBox } from './git/Diff'
import './git/git.css'
import './ArtifactDiff.css'

// What a commit of an artifact would hold, file by file (server/artifactGit.ts reviewGit): in the Git
// dialog (ArtifactGit.tsx) and on an agent's approval card (Agents.tsx). The Git app's own diff
// boxes, plain text throughout. A diff cut for its size says so and loads the rest here.

const STATUS: Record<ArtifactGitDiffFile['kind'], GitFileStatus> = { added: 'added', modified: 'modified', deleted: 'removed' }
const size = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / (1024 * 1024)).toFixed(1)} MB`)

function File({ f, review, open, onToggle }: { f: ArtifactGitDiffFile; review: ArtifactGitReview; open: boolean; onToggle: () => void }) {
  const [got, setGot] = useState<DiffPart>({ patch: f.patch, cut: f.cut, next: f.next })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const more = async () => {
    setBusy(true)
    setError('')
    try {
      const part = await diffPart(review, f.path, got.next!)
      setGot((g) => ({ ...part, patch: (g.patch ?? '') + (part.patch ?? '') }))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong')
    } finally {
      setBusy(false)
    }
  }
  const box: GitFile = { filename: f.path, previousFilename: null, status: STATUS[f.kind], additions: f.additions, deletions: f.deletions, patch: got.patch || null, binary: f.patch === null, tooLarge: false }
  const sizes = f.oldSize === null ? `new, ${size(f.newSize ?? 0)}` : f.newSize === null ? `was ${size(f.oldSize)}` : `${size(f.oldSize)} before, ${size(f.newSize)} now`
  return (
    <FileBox
      f={box}
      open={open}
      onToggle={onToggle}
      note={
        <>
          {f.ci && <p className="git-file-note t-yellow">Part of the host’s automation: it can run there, with the repository’s secrets.</p>}
          {f.patch === null && <p className="git-file-note muted">Binary file: {sizes}.</p>}
          {f.patch === '' && !f.cut && <p className="git-file-note muted">An empty file.</p>}
          {got.cut && (
            <p className="git-file-note art-diff-cut" role="note">
              <span>
                <strong>Cut:</strong> {got.cut.lines.toLocaleString()} more {got.cut.lines === 1 ? 'line' : 'lines'} ({size(got.cut.chars)}) of this diff {got.cut.lines === 1 ? 'is' : 'are'} not shown.
              </span>
              <button type="button" className="btn btn-small" disabled={busy} onClick={() => void more()}>
                {busy ? 'Loading…' : 'Show more'}
              </button>
            </p>
          )}
          {error && (
            <p className="git-file-note t-red copyable" role="alert">
              {error}
            </p>
          )}
        </>
      }
    />
  )
}

export function CommitDiff({ review }: { review: ArtifactGitReview }) {
  const { files } = review
  const total = files.reduce((n, f) => n + f.additions + f.deletions, 0)
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set())
  // Another comparison starts afresh; big ones start folded past the first few.
  useEffect(() => setOpen(new Set(files.filter((_, i) => total < 1500 || i < 5).map((f) => f.path))), [review, files, total])
  const add = files.reduce((n, f) => n + f.additions, 0)
  const cut = files.filter((f) => f.cut).length
  return (
    <div className="art-diff">
      <p className="art-diff-sum">
        {files.length} {files.length === 1 ? 'file' : 'files'} · <span className="git-add">+{add}</span> <span className="git-del">−{total - add}</span>
        {cut > 0 && <strong className="t-yellow"> · {cut === 1 ? 'one diff is' : `${cut} diffs are`} cut: see there for the rest</strong>}
      </p>
      <div className="art-diff-files" tabIndex={0} role="group" aria-label="Changed files">
        {files.map((f) => (
          <File key={`${review.base}:${review.version}:${f.path}`} f={f} review={review} open={open.has(f.path)} onToggle={() => setOpen((s) => new Set(s.has(f.path) ? [...s].filter((p) => p !== f.path) : [...s, f.path]))} />
        ))}
      </div>
    </div>
  )
}

/** Likely secrets, said without their values. */
export function Secrets({ list }: { list: SecretFinding[] }) {
  return list.length ? (
    <div className="art-diff-secrets" role="alert">
      <strong>This looks like it has {list.length === 1 ? 'a secret' : 'secrets'} in it</strong>
      <ul>
        {list.map((f, i) => (
          <li key={i}>{findingText(f)}</li>
        ))}
      </ul>
      <small>Values are hidden here and in the diff. This check knows common formats: it is a help, not a guarantee. A secret that was committed should be replaced, also when the commit is removed.</small>
    </div>
  ) : null
}
