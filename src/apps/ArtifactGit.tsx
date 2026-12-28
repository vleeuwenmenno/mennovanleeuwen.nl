import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { COMMIT_MESSAGE_MAX, VISIBILITY, type ArtifactGitChange, type ArtifactGitReview, type ArtifactGitStatus, type CommitGitResponse, type LinkGitRequest, type LinkGitResponse, type RepoVisibility, type SecretFinding } from '../data/artifactGit'
import type { ArtifactDetail, ArtifactSummary } from '../data/artifacts'
import { loadArtifactList } from '../data/artifactfs'
import { commitGit, createFromGit, getArtifact, gitStatus, linkGit, lookAtRepo, reviewGit, syncGit, unlinkGit } from '../data/artifactsClient'
import type { GitBranch, GitRepoList } from '../data/gitTypes'
import { timeAgo } from '../data/recents'
import { api } from '../os/account'
import { choose } from '../os/Dialogs'
import { Select } from '../os/Select'
import type { useWM } from '../os/wm'
import { CommitDiff, Secrets } from './ArtifactDiff'
import './Artifacts.css'

// An artifact linked to a branch of a repository (server/artifactGit.ts, README "Linked to Git"):
// linking it, how both sides stand, syncing, committing, what to do when both changed, and
// unlinking. Opened from the ≡ menu (artifactMenu.tsx); From Git… in the gallery makes a new
// artifact with the same form. File names, commit messages and what a host says are plain text.

type WM = ReturnType<typeof useWM>
type Where = Omit<LinkGitRequest, 'start'>

const message = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong')
const ago = (t: number) => timeAgo(new Date(t).toISOString())
const MARK = { added: '+', modified: '~', deleted: '−' } as const
const KIND = { added: 'Added', modified: 'Changed', deleted: 'Deleted' } as const

function Problem({ text }: { text: string }) {
  return text ? (
    <p className="t-red copyable" role="alert">
      {text}
    </p>
  ) : null
}

const LIVE = 'A public link shows every new version of this artifact. While it is linked to Git, each commit on the branch becomes public there at once, by whoever made it.'

function Changes({ list }: { list: ArtifactGitChange[] }) {
  return (
    <ul className="art-git-files copyable" aria-label="Changed files">
      {list.map((c) => (
        <li key={c.path}>
          <span className={c.kind === 'added' ? 't-green' : c.kind === 'deleted' ? 't-red' : 't-yellow'} role="img" aria-label={KIND[c.kind]} title={KIND[c.kind]}>
            {MARK[c.kind]}
          </span>
          <span>{c.path}</span>
          {c.ci && <em title="Part of the host’s automation: it can run with the repository’s secrets">runs on the host</em>}
        </li>
      ))}
    </ul>
  )
}

/** Who can see the repository; anything but private stands out. */
const Visible = ({ to }: { to: RepoVisibility }) => <span className={to === 'private' ? undefined : 't-yellow'}>{VISIBILITY[to]}</span>

const SHOWN = 40
const OTHER = '\u0000other'

/** Host, repository, branch and folder. `onDone` throws what went wrong. */
function WhereForm({ label, onSubmit, openSettings }: { label: string; onSubmit: (at: Where) => Promise<void>; openSettings: () => void }) {
  const [all, setAll] = useState<GitRepoList | null>(null)
  const [host, setHost] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState<{ source: string; fullName: string; branch: string } | null>(null)
  const [branches, setBranches] = useState<GitBranch[] | null>(null)
  const [typed, setTyped] = useState(false)
  const [visibility, setVisibility] = useState<RepoVisibility | null>(null)
  const [folder, setFolder] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const ids = useId()

  useEffect(() => {
    api<GitRepoList>('/api/repos').then(
      (r) => (setAll(r), setHost(r.sources[0]?.id ?? null), setError(r.errors.join('. '))),
      (e) => setError(message(e)),
    )
  }, [])
  const repo = picked && `${picked.source}/${picked.fullName}`
  useEffect(() => {
    setBranches(null)
    setTyped(false)
    if (!picked) return
    let alive = true
    setVisibility(null)
    const [owner, name] = picked.fullName.split('/')
    lookAtRepo({ source: picked.source, owner, repo: name }).then(
      (r) => alive && setVisibility(r.visibility),
      () => alive && setVisibility('unknown'),
    )
    api<GitBranch[]>(`/api/repos/${encodeURIComponent(picked.source)}/${picked.fullName}/branches`).then(
      (b) => {
        if (!alive) return
        setBranches(b)
        // One typed by name, whose default branch the list couldn't say.
        setPicked((p) => p && (p.branch ? p : { ...p, branch: (b.find((x) => x.name === 'main') ?? b.find((x) => x.name === 'master') ?? b[0])?.name ?? '' }))
      },
      (e) => alive && (setBranches([]), setTyped(true), setError(message(e))),
    )
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repo])

  const q = query.trim().toLowerCase()
  const found = useMemo(() => (all?.repos ?? []).filter((r) => r.source === host && r.fullName.toLowerCase().includes(q)), [all, host, q])
  const named = /^[\w.-]+\/[\w.-]+$/.test(query.trim()) && !found.some((r) => r.fullName.toLowerCase() === q) ? query.trim() : null

  if (all && !all.sources.length)
    return (
      <>
        <p>No code host is linked to your account yet. Link GitHub, or a Gitea or Forgejo instance (Codeberg is one), first.</p>
        <div className="art-share-actions">
          <button type="button" className="btn btn-small btn-primary" onClick={openSettings}>
            Open Settings → Code hosts
          </button>
        </div>
      </>
    )

  const submit = async () => {
    if (!picked || !picked.branch) return
    const [owner, name] = picked.fullName.split('/')
    setBusy(true)
    setError('')
    try {
      await onSubmit({ source: picked.source, owner, repo: name, branch: picked.branch, folder })
    } catch (e) {
      setError(message(e))
      setBusy(false)
    }
  }
  return (
    <form
      className="art-git-form"
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
    >
      {!picked ? (
        <>
          {(all?.sources.length ?? 0) > 1 && (
            <div className="art-git-field">
              <span>Host</span>
              <Select value={host} onChange={setHost} options={all!.sources.map((s) => ({ value: s.id, label: s.label, hint: s.login ? `@${s.login}` : undefined }))} aria-label="Code host" />
            </div>
          )}
          <label className="art-git-field">
            <span>Repository</span>
            <input className="dlg-input" data-autofocus="" value={query} placeholder="Search, or owner/name" onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()} autoComplete="off" autoCapitalize="off" spellCheck={false} />
          </label>
          <div className="art-git-repos" role="group" aria-label="Repositories">
            {!all && !error && <p className="muted">Loading your repositories…</p>}
            {found.slice(0, SHOWN).map((r) => (
              <button key={r.fullName} type="button" onClick={() => (setError(''), setPicked({ source: r.source, fullName: r.fullName, branch: r.defaultBranch }))}>
                <span>{r.fullName}</span>
                {r.private && <small>private</small>}
              </button>
            ))}
            {named && host && (
              <button type="button" onClick={() => (setError(''), setPicked({ source: host, fullName: named, branch: '' }))}>
                <span>Use {named}</span>
              </button>
            )}
            {all && !found.length && !named && <p className="muted">No repository matches. One that isn’t yours: type owner/name.</p>}
            {found.length > SHOWN && <p className="muted">{found.length - SHOWN} more: type a part of the name.</p>}
          </div>
          {all && host === 'github' && !all.privateScope && <p className="art-git-small">Only public GitHub repositories, for reading: “Allow private” in Settings → Code hosts shows private ones and lets you commit.</p>}
        </>
      ) : (
        <>
          <div className="art-git-field">
            <span>Repository</span>
            <span className="art-git-picked">
              <strong>{picked.fullName}</strong>
              <button type="button" className="btn btn-small" disabled={busy} onClick={() => (setError(''), setPicked(null))}>
                Change
              </button>
            </span>
          </div>
          <div className="art-git-field">
            <span>Visibility</span>
            <span role="status">{visibility ? <Visible to={visibility} /> : 'Asking the host…'}</span>
          </div>
          <div className="art-git-field">
            <label htmlFor={typed ? `${ids}b` : undefined}>Branch</label>
            {typed ? (
              <input id={`${ids}b`} className="dlg-input" value={picked.branch} onChange={(e) => setPicked({ ...picked, branch: e.target.value })} autoComplete="off" autoCapitalize="off" spellCheck={false} />
            ) : (
              <Select
                value={picked.branch}
                disabled={!branches}
                placeholder={branches ? picked.branch || 'Pick one' : 'Loading…'}
                onChange={(b) => (b === OTHER ? setTyped(true) : setPicked({ ...picked, branch: b }))}
                options={[...(branches ?? []).map((b) => ({ value: b.name, label: b.name })), { value: OTHER, label: 'Another one…', hint: 'Type its name' }]}
                aria-label="Branch"
              />
            )}
          </div>
          <label className="art-git-field">
            <span>Folder</span>
            <input className="dlg-input" value={folder} placeholder="empty: the whole repository" onChange={(e) => setFolder(e.target.value)} autoComplete="off" autoCapitalize="off" spellCheck={false} />
          </label>
          <p className="art-git-small">It has to hold an index.html. Nothing is built here: for a project with a build step, pick the branch or folder with the built files, like gh-pages, dist or docs.</p>
          <div className="art-share-actions">
            <button type="submit" className="btn btn-small btn-primary" disabled={busy || !picked.branch}>
              {busy ? 'Reading the repository…' : label}
            </button>
          </div>
        </>
      )}
      <Problem text={error} />
    </form>
  )
}

const STATE: Record<NonNullable<ArtifactGitStatus['state']>, string> = {
  clean: 'Both sides are the same',
  ahead: 'Changes here are not committed yet',
  behind: 'Newer commits on the branch',
  diverged: 'Both sides changed',
}

function GitPanel({ d, onChanged, openSettings }: { d: ArtifactSummary; onChanged: () => void; openSettings: () => void }) {
  const [s, setS] = useState<ArtifactGitStatus | null>(null)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [text, setText] = useState('')
  const [branch, setBranch] = useState('')
  const [unlinking, setUnlinking] = useState(false)
  const [asking, setAsking] = useState<{ at: Where; list: ArtifactGitChange[]; visibility: RepoVisibility } | null>(null)
  const [review, setReview] = useState<ArtifactGitReview | null>(null)
  const [reviewError, setReviewError] = useState('')
  const [secrets, setSecrets] = useState<{ list: SecretFinding[]; key: string } | null>(null)
  const [made, setMade] = useState<CommitGitResponse['commit'] | null>(null)
  const shown = useRef<number | null>(null)

  /** What the server says now; the artifact elsewhere on the page follows when it changed. */
  const take = (next: ArtifactGitStatus, linked = false) => {
    setS(next)
    if (linked || (shown.current !== null && shown.current !== next.version)) onChanged()
    shown.current = next.version
  }
  useEffect(() => {
    let alive = true
    // What is known first, then what the host says.
    void (async () => {
      try {
        const known = await gitStatus(d.id)
        if (!alive) return
        take(known)
        if (!known.link) return
        setBusy('check')
        const now = await gitStatus(d.id, true)
        // How things stand says it; notes are for what the user does here.
        if (alive) take({ ...now, note: undefined })
      } catch (e) {
        if (alive) setError(message(e))
      } finally {
        if (alive) setBusy((b) => (b === 'check' ? '' : b))
      }
    })()
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d.id])

  // What a commit would hold, compared again whenever that can have changed.
  const comparing = s?.link && s.changes.length ? `${s.version}:${s.link.head}:${s.changes.length}` : ''
  const [again, setAgain] = useState(0)
  useEffect(() => {
    setReview(null)
    setReviewError('')
    setSecrets(null)
    if (!comparing) return
    let alive = true
    reviewGit(d.id).then(
      (r) => alive && setReview(r),
      (e) => alive && setReviewError(message(e)),
    )
    return () => {
      alive = false
    }
  }, [d.id, comparing, again])

  const run = async (what: string, fn: () => Promise<void>) => {
    setBusy(what)
    setError('')
    setMade(null)
    try {
      await fn()
    } catch (e) {
      setError(message(e))
      // What stopped it (a newer commit, another version) shows in how things stand now.
      await gitStatus(d.id).then(take, () => {})
    } finally {
      setBusy('')
    }
  }
  const link = async (at: Where, start?: 'git' | 'mine') => {
    const answer: LinkGitResponse = await linkGit(d.id, { ...at, ...(start ? { start } : {}) })
    if ('differs' in answer) return setAsking({ at, list: answer.differs, visibility: answer.visibility })
    setAsking(null)
    take(answer, true)
  }
  const commit = (newBranch?: string, allow?: string) =>
    run('commit', async () => {
      // Exactly what is on show, or not at all.
      const { version, base, visibility } = review!
      const answer = await commitGit(d.id, { message: text, version, base, visibility, ...(newBranch ? { newBranch } : {}), ...(allow ? { secrets: allow } : {}) }).catch((e) => {
        setAgain((n) => n + 1)
        throw e
      })
      if ('secrets' in answer) return setSecrets({ list: answer.secrets, key: answer.key })
      setSecrets(null)
      take(answer)
      setMade(answer.commit)
      setText('')
      setBranch('')
    })

  if (!s) return <div className="art-share">{error ? <Problem text={error} /> : <p>Loading…</p>}</div>
  if (!s.link)
    return (
      <div className="art-share">
        {s.liveShares > 0 && <p className="art-git-warn">{LIVE}</p>}
        {asking ? (
          <>
            <p>
              The files in <strong>{asking.at.owner}/{asking.at.repo}</strong> are not the artifact’s. Which ones do you go on with? Compared with the repository, the artifact has:
            </p>
            <Changes list={asking.list} />
            <p>
              Who can see the repository: <Visible to={asking.visibility} />.
            </p>
            <div className="art-git-choices">
              <button type="button" className="btn btn-small btn-primary" disabled={!!busy} onClick={() => void run('link', () => link(asking.at, 'git'))}>
                Use the files from Git
              </button>
              <small>They become a new version. What is here now stays as the version before it.</small>
              <button type="button" className="btn btn-small" disabled={!!busy} onClick={() => void run('link', () => link(asking.at, 'mine'))}>
                Keep the artifact’s files
              </button>
              <small>Nothing changes yet. The difference is ready for you to commit.</small>
            </div>
            <Problem text={error} />
            <div className="art-share-actions">
              <button type="button" className="btn btn-small" disabled={!!busy} onClick={() => (setAsking(null), setError(''))}>
                Back
              </button>
            </div>
          </>
        ) : (
          <>
            <p>Commits on the branch become new versions here, and your changes here can be committed to it.</p>
            <WhereForm label="Link" onSubmit={(at) => link(at)} openSettings={openSettings} />
          </>
        )}
      </div>
    )

  const l = s.link
  const canCommit = !busy && !!text.trim() && !!review && !secrets
  const onto = s.state === 'diverged' ? branch.trim() : undefined
  return (
    <div className="art-share">
      <div className="art-share-link">
        <div className="art-share-what">
          <strong>
            {l.url ? (
              <a href={l.url} target="_blank" rel="noopener noreferrer">
                {l.owner}/{l.repo}
              </a>
            ) : (
              `${l.owner}/${l.repo}`
            )}
          </strong>
          <small>
            {l.label} · branch {l.branch}
            {l.folder ? ` · folder ${l.folder}` : ''}
          </small>
          <small>
            <Visible to={review?.visibility ?? l.visibility} />
          </small>
          <small>
            {l.head.slice(0, 7)} {l.message}
          </small>
          <small>
            Synced {ago(l.syncedAt)} · {busy === 'check' ? 'checking…' : `checked ${ago(l.checkedAt)}`}
          </small>
        </div>
        <div className="art-share-actions">
          <span className={s.state === 'clean' ? 't-green' : 't-yellow'} role="status">
            {STATE[s.state!]}
          </span>
          <button type="button" className="btn btn-small" disabled={!!busy} onClick={() => void run('sync', async () => take(await syncGit(d.id)))}>
            {busy === 'sync' ? 'Syncing…' : 'Sync now'}
          </button>
        </div>
      </div>
      {s.note && !error && s.state !== 'diverged' && (
        <p className="copyable">
          {s.note}
          {made && (
            <>
              {' '}
              <a href={made.url} target="_blank" rel="noopener noreferrer">
                View the commit
              </a>
            </>
          )}
        </p>
      )}
      <Problem text={error || (l.error ? `Last check: ${l.error}` : '')} />
      {s.liveShares > 0 && <p className="art-git-warn">{LIVE}</p>}
      {s.state === 'diverged' && (
        <>
          <p>There are newer commits on {l.branch}, and changes here that are not in them. Nothing is merged for you; pick one:</p>
          {made && (
            <p className="copyable">
              Your changes are on the branch {made.branch}.{' '}
              <a href={made.url} target="_blank" rel="noopener noreferrer">
                View the commit
              </a>
            </p>
          )}
          <div className="art-git-choices">
            <button type="button" className={`btn btn-small${made ? ' btn-primary' : ''}`} disabled={!!busy} onClick={() => void run('sync', async () => take(await syncGit(d.id, { take: 'git' })))}>
              Take Git’s version
            </button>
            <small>It becomes a new version on top. Yours (v{s.version}) stays in the versions, so nothing is lost.</small>
          </div>
        </>
      )}
      {s.changes.length > 0 && (
        <form
          className="art-git-form"
          onSubmit={(e) => {
            e.preventDefault()
            if (canCommit) void commit(onto)
          }}
        >
          <strong className="art-share-head">
            {s.state === 'diverged' ? 'Or commit yours to a new branch' : 'Not committed'} · {s.changes.length} {s.changes.length === 1 ? 'file' : 'files'}
          </strong>
          {review ? <CommitDiff review={review} /> : <Changes list={s.changes} />}
          {!review && !reviewError && <p className="art-git-small">Comparing…</p>}
          {reviewError && (
            <div className="art-share-actions">
              <span className="t-red copyable">The changes can’t be shown, so they can’t be committed yet: {reviewError}</span>
              <button type="button" className="btn btn-small" onClick={() => setAgain((n) => n + 1)}>
                Retry
              </button>
            </div>
          )}
          {!secrets && review && <Secrets list={review.secrets} />}
          {s.state === 'diverged' && <input className="dlg-input" value={branch} placeholder="Name of the new branch" aria-label="Name of the new branch" onChange={(e) => (setBranch(e.target.value), setSecrets(null))} autoComplete="off" autoCapitalize="off" spellCheck={false} />}
          <textarea className="dlg-input" rows={3} value={text} maxLength={COMMIT_MESSAGE_MAX} placeholder="What changed, and why" aria-label="Commit message" onChange={(e) => (setText(e.target.value), setSecrets(null))} />
          {s.state === 'diverged' && <p className="art-git-small">{l.branch} and this link stay as they are. Merge the branch on {l.label}, then take Git’s version.</p>}
          {secrets && (
            <>
              <Secrets list={secrets.list} />
              <div className="art-share-actions" role="group" aria-label="Commit what looks like a secret?">
                <span>
                  Nothing was committed yet. Commit this to {l.owner}/{l.repo} anyway? <Visible to={review!.visibility} />
                </span>
                <button type="button" className="btn btn-small" autoFocus onClick={() => setSecrets(null)}>
                  Back
                </button>
                <button type="button" className="btn btn-small btn-danger" disabled={!!busy} onClick={() => void commit(onto, secrets.key)}>
                  Commit anyway
                </button>
              </div>
            </>
          )}
          <div className="art-share-actions" hidden={!!secrets}>
            <button type="submit" className="btn btn-small btn-primary" disabled={!canCommit || s.state === 'behind' || (s.state === 'diverged' && !branch.trim())}>
              {busy === 'commit' ? 'Committing…' : s.state === 'diverged' ? 'Commit to the new branch' : `Commit to ${l.branch}`}
            </button>
          </div>
        </form>
      )}
      {unlinking ? (
        <div className="art-share-actions" role="group" aria-label="Unlink from Git?">
          <span>Unlink? The artifact and its versions stay, and so does the repository. They no longer follow each other.</span>
          <button type="button" className="btn btn-small" autoFocus onClick={() => setUnlinking(false)}>
            Keep
          </button>
          <button type="button" className="btn btn-small btn-danger" disabled={!!busy} onClick={() => void run('unlink', async () => (take(await unlinkGit(d.id), true), setUnlinking(false)))}>
            Unlink
          </button>
        </div>
      ) : (
        <div className="art-share-actions">
          <button type="button" className="btn btn-small" disabled={!!busy} onClick={() => setUnlinking(true)}>
            Unlink…
          </button>
        </div>
      )}
    </div>
  )
}

/** Closes the dialog, and on to where a code host is linked. */
const settings = (wm: WM, dialog: AbortController) => () => {
  dialog.abort()
  wm.open('settings', { section: 'instances', t: String(Date.now()) })
}

/** The Git dialog of an artifact. */
export async function openArtifactGit(d: ArtifactSummary, wm: WM, onDetail?: (next: ArtifactDetail) => void) {
  const dialog = new AbortController()
  const changed = () =>
    void (async () => {
      // Open viewers, Xed and the terminal hear of a new version from the list.
      await loadArtifactList(true).catch(() => {})
      await getArtifact(d.id).then(onDetail, () => {})
    })()
  await choose({ title: `“${d.title}” and Git`, body: <GitPanel key={d.id} d={d} onChanged={changed} openSettings={settings(wm, dialog)} />, buttons: [{ id: 'done', label: 'Done' }] }, dialog.signal)
}

/** From Git…: a new artifact made of a repository's files and linked to it; null when closed. */
export async function newArtifactFromGit(wm: WM): Promise<ArtifactDetail | null> {
  const dialog = new AbortController()
  let made: ArtifactDetail | null = null
  const body = (
    <div className="art-share">
      <p>A new artifact with the files of a repository, linked to it: commits on the branch become new versions, and your changes can be committed back.</p>
      <WhereForm
        label="Make the artifact"
        onSubmit={async (at) => {
          made = await createFromGit(at)
          dialog.abort()
        }}
        openSettings={settings(wm, dialog)}
      />
    </div>
  )
  await choose({ title: 'New artifact from Git', body, buttons: [{ id: 'cancel', label: 'Close' }] }, dialog.signal)
  return made
}
