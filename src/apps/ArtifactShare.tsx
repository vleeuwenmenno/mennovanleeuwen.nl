import { useEffect, useId, useRef, useState } from 'react'
import type { ArtifactDetail, ArtifactShare, ArtifactShareKind, ArtifactSummary } from '../data/artifacts'
import { createShare, deleteShare, getArtifact, hideShare, listShares, updateShare } from '../data/artifactsClient'
import { openMenuAt, type MenuItem } from '../os/ContextMenu'
import { choose } from '../os/Dialogs'
import { Select } from '../os/Select'
import { useIsMobile } from '../os/useIsMobile'
import './Artifacts.css'

// An artifact's public links (server/artifactShares.ts), for admins: the ones there are, each with
// what it shows, and making a new one. Opened from the ≡ menu (artifactMenu.tsx).

const message = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong')
export const shareLink = (s: ArtifactShare) => `${location.origin}${s.url}`
const day = (t: number) => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
export const shareShows = (s: ArtifactShare) => (s.kind === 'version' ? `Only v${s.version}` : s.kind === 'latest' ? `Always the latest (now v${s.version})` : `Visitors choose a version (latest is v${s.version})`)

export const shareUntil = (s: ArtifactShare) => (s.expiresAt === null ? 'until removed' : `until ${day(s.expiresAt)}`)

type Expiry = '86400' | '604800' | 'none'
const EXPIRY: { value: Expiry; label: string }[] = [
  { value: '86400', label: 'For a day' },
  { value: '604800', label: 'For a week' },
  { value: 'none', label: 'Until removed' },
]

/** The three kinds, each saying what becomes public. `git`: the artifact is linked to a repository, whose commits are versions too. */
function KindPicker({ v, git, value, onChange }: { v: number; git?: string; value: ArtifactShareKind; onChange: (kind: ArtifactShareKind) => void }) {
  const name = useId()
  const kinds: [ArtifactShareKind, string, string][] = [
    ['version', `Only this version (v${v})`, 'New versions stay private.'],
    ['latest', 'Always the latest version', 'Every new version is public at once, also one an agent makes.'],
    ['choose', 'Let visitors choose a version', 'All kept versions become public: the older ones, and every new one at once, also one an agent makes.'],
  ]
  return (
    <div className="art-share-kinds" role="radiogroup" aria-label="What the link shows">
      {kinds.map(([kind, label, hint]) => (
        <label key={kind} className={value === kind ? 'is-on' : undefined}>
          <input type="radio" name={name} checked={value === kind} onChange={() => onChange(kind)} />
          <span>
            <strong>{label}</strong>
            <small>{hint}</small>
          </span>
        </label>
      ))}
      {git && value !== 'version' && <p className="art-git-warn">This artifact is linked to {git}: every commit there becomes public at once too, by whoever made it.</p>}
    </div>
  )
}

type RowMode = 'show' | 'change' | 'remove' | 'publish'

function ShareRow({ share, git, onChange, onRemoved }: { share: ArtifactShare; git?: string; onChange: (s: ArtifactShare) => void; onRemoved: () => void }) {
  const mobile = useIsMobile()
  const [copied, setCopied] = useState(false)
  const [mode, setMode] = useState<RowMode>('show')
  const [kind, setKind] = useState<ArtifactShareKind>(share.kind)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const row = useRef<HTMLDivElement>(null)
  const more = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!copied) return
    const t = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(t)
  }, [copied])
  // What a row grows into can be below the edge of what is on show.
  useEffect(() => {
    if (mode !== 'show') row.current?.scrollIntoView({ block: 'nearest' })
  }, [mode])
  const run = async (fn: () => Promise<void>) => {
    setBusy(true)
    setError('')
    try {
      await fn()
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  const back = () => {
    setMode('show')
    setError('')
    requestAnimationFrame(() => more.current?.focus({ preventScroll: true }))
  }
  const open = () => window.open(share.url, '_blank', 'noopener')
  const menu: MenuItem[] = [
    ...(mobile && !share.hidden ? [{ label: 'Open', onSelect: open }] : []),
    share.hidden ? { label: 'Show again', hint: 'The same address works again', onSelect: () => (share.kind === 'version' ? void run(async () => onChange(await hideShare(share.artifactId, share.token, false))) : setMode('publish')) } : { label: 'Hide', hint: 'Visitors get Not found, until you show it again', onSelect: () => void run(async () => onChange(await hideShare(share.artifactId, share.token, true))) },
    { label: 'Change…', onSelect: () => (setKind(share.kind), setMode('change')) },
    { separator: true },
    { label: 'Remove…', danger: true, onSelect: () => setMode('remove') },
  ]
  return (
    <div className="art-share-link" ref={row}>
      <div className="art-share-what">
        <strong>
          {shareShows(share)}
          {share.hidden && <span className="art-badge is-hidden">Hidden</span>}
        </strong>
        <small>
          Made {day(share.createdAt)} · {shareUntil(share)}
          {share.hidden && ' · visitors get Not found'}
        </small>
      </div>
      {mode === 'show' && (
        <div className="art-share-row">
          <input className="dlg-input" value={shareLink(share)} readOnly onFocus={(e) => e.currentTarget.select()} aria-label="Share link" spellCheck={false} />
          <button type="button" className="btn btn-small art-share-copy" onClick={() => void navigator.clipboard?.writeText(shareLink(share)).then(() => setCopied(true), () => {})}>
            {copied ? 'Copied' : 'Copy'}
          </button>
          {!mobile && !share.hidden && (
            <button type="button" className="btn btn-small" onClick={open}>
              Open
            </button>
          )}
          <button ref={more} type="button" className="btn btn-small art-share-more" aria-label="More for this link" aria-haspopup="menu" onClick={(e) => openMenuAt(e.currentTarget, menu, 'below', e.detail === 0)}>
            ⋯
          </button>
        </div>
      )}
      {mode === 'change' && (
        <>
          <KindPicker v={share.version} git={git} value={kind} onChange={setKind} />
          <div className="art-share-actions">
            <span>The link stays the same.</span>
            <button type="button" className="btn btn-small" autoFocus onClick={back}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-small btn-primary"
              disabled={busy || kind === share.kind}
              onClick={() =>
                void run(async () => {
                  onChange(await updateShare(share.artifactId, share.token, kind === 'version' ? { kind, version: share.version } : { kind }))
                  back()
                })
              }
            >
              Change
            </button>
          </div>
        </>
      )}
      {/* A second step here: a removed link can't be brought back, and Dialogs shows one dialog at a time. */}
      {mode === 'remove' && (
        <div className="art-share-actions" role="group" aria-label="Remove this link?">
          <span>Remove this link? It stops working at once and can’t be restored.</span>
          <button type="button" className="btn btn-small" autoFocus onClick={back}>
            Keep
          </button>
          <button type="button" className="btn btn-small btn-danger" disabled={busy} onClick={() => void run(() => deleteShare(share.artifactId, share.token).then(onRemoved))}>
            Remove
          </button>
        </div>
      )}
      {mode === 'publish' && (
        <div className="art-share-actions" role="group" aria-label="Show this link again?">
          <span>Show it again? Every new version becomes public at once, also one an agent makes{git ? `, and every commit on ${git}, by whoever made it` : ''}.</span>
          <button type="button" className="btn btn-small" autoFocus onClick={back}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-small btn-primary"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                onChange(await hideShare(share.artifactId, share.token, false))
                back()
              })
            }
          >
            Show
          </button>
        </div>
      )}
      {error && (
        <p className="t-red copyable" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}

function SharePanel({ d, v }: { d: ArtifactSummary; v: number }) {
  const [shares, setShares] = useState<ArtifactShare[] | null>(null)
  const [kind, setKind] = useState<ArtifactShareKind>('version')
  const [expiry, setExpiry] = useState<Expiry>('604800')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    listShares(d.id).then(
      (r) => setShares(r.shares),
      (e) => (setShares([]), setError(message(e))),
    )
  }, [d.id])
  const create = async () => {
    setBusy(true)
    setError('')
    try {
      const made = await createShare(d.id, { ...(kind === 'version' ? { version: v } : { kind }), expiresIn: expiry === 'none' ? null : Number(expiry) })
      setShares((list) => [made, ...(list ?? [])])
      setKind('version')
      void navigator.clipboard?.writeText(shareLink(made)).catch(() => {})
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="art-share">
      <p>Anyone with the link can open it, in a sandbox, until it expires or you remove it.</p>
      <KindPicker v={v} git={d.git} value={kind} onChange={setKind} />
      <div className="art-share-row">
        <Select value={expiry} onChange={setExpiry} options={EXPIRY} aria-label="How long the link works" />
        <button type="button" className="btn btn-small btn-primary" disabled={busy || shares === null} onClick={() => void create()}>
          {busy ? 'Creating…' : 'Create link'}
        </button>
      </div>
      {error && (
        <p className="t-red copyable" role="alert">
          {error}
        </p>
      )}
      <p className="art-share-tip">For your own phone, use “Add to home screen…” in the menu instead: always the latest, and it keeps saves. Public links don’t save.</p>
      {!!shares?.length && <strong className="art-share-head">Links to this artifact</strong>}
      {shares?.map((s) => (
        <ShareRow key={s.token} share={s} git={d.git} onChange={(next) => setShares((list) => list?.map((x) => (x.token === next.token ? next : x)) ?? null)} onRemoved={() => setShares((list) => list?.filter((x) => x.token !== s.token) ?? null)} />
      ))}
    </div>
  )
}

/** The share dialog, with version `v` on show. */
export async function openArtifactShares(d: ArtifactSummary, v: number, onDetail?: (next: ArtifactDetail) => void) {
  await choose({ title: 'Share publicly', body: <SharePanel d={d} v={v} />, buttons: [{ id: 'done', label: 'Done' }] })
  // Which links there are may have changed: the badges and menus.
  await getArtifact(d.id).then(onDetail, () => {})
}
