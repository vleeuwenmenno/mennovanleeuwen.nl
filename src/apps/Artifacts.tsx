import { useEffect, useRef, useState, type MouseEvent } from 'react'
import { ARTIFACT_LIMITS, ARTIFACT_SANDBOX, type ArtifactDetail, type ArtifactListResponse } from '../data/artifacts'
import { createArtifact, createShare, deleteArtifact, getArtifact, listArtifacts, renderUrl, updateArtifact } from '../data/artifactsClient'
import { downloadArtifact, exportToFolder, importArtifact } from '../data/artifactExport'
import { addLauncher, useLaunchers } from '../data/launchers'
import { timeAgo } from '../data/recents'
import { artifactFolder, loadArtifactList, noteArtifactList, noteArtifactVersion, onArtifactChange } from '../data/artifactfs'
import { openContextMenu, type MenuItem } from '../os/ContextMenu'
import { uiScale } from '../os/uiScale'
import { useAccount } from '../os/account'
import { ask, askText, choose, tell } from '../os/Dialogs'
import { ArtifactsEditor } from './ArtifactsEditor'
import { useIsMobile } from '../os/useIsMobile'
import { useWM, type WinState } from '../os/wm'
import './Artifacts.css'

type ListState = { data: ArtifactListResponse | null; loading: boolean; error: string }
type DetailState = { detail: ArtifactDetail | null; loading: boolean; error: string }
type RenderState = { url: string; loading: boolean; error: string }

const message = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong')

function formatBytes(n: number) {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1).replace(/\.0$/, '')} KB`
  return `${(n / (1024 * 1024)).toFixed(1).replace(/\.0$/, '')} MB`
}

/** What a new artifact starts with: one page to change in the editor or with an agent. */
const STARTER = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>New artifact</title>
<style>
  body { font: 16px system-ui, sans-serif; display: grid; place-items: center; min-height: 100vh; margin: 0; }
</style>
</head>
<body>
<h1>Hello!</h1>
<script>
  document.querySelector('h1').addEventListener('click', (e) => (e.target.textContent += '!'))
</script>
</body>
</html>
`

// The Artifacts app: the gallery of the account's artifacts and the read-only viewer (a sandboxed
// frame per version). The server API is in src/data/artifacts.ts; the wrappers in artifactsClient.ts.
export function Artifacts({ win, onBack }: { win: WinState; /** When shown inside another app (Agents' Artifacts view): back to it */ onBack?: () => void }) {
  const wm = useWM()
  const launchers = useLaunchers()
  const account = useAccount()
  const mobile = useIsMobile()
  const uid = account.status === 'user' ? (account.user?.id ?? null) : null
  const admin = account.status === 'user' && !!account.user?.admin
  const [editing, setEditing] = useState(false)
  const importRef = useRef<HTMLInputElement>(null)

  // An installed artifact's own window (a launcher's `installed` prop) shows only its frame. Otherwise
  // the open artifact is ours; win.props.artifact only asks to open one (it is not written back).
  const installedId = win.props.installed ?? null
  const [openId, setOpenId] = useState<string | null>(installedId ?? win.props.artifact ?? null)
  useEffect(() => {
    setOpenId(installedId ?? win.props.artifact ?? null)
    // The stamp too: asking for the same artifact again (Open in a chat card) opens it again.
  }, [uid, installedId, win.props.artifact, win.props.t])

  const [list, setList] = useState<ListState>({ data: null, loading: false, error: '' })
  const [listTick, setListTick] = useState(0)
  useEffect(() => {
    if (uid === null) {
      setList({ data: null, loading: false, error: '' })
      return
    }
    let alive = true
    setList((s) => ({ ...s, loading: true, error: '' }))
    listArtifacts().then(
      (data) => {
        if (alive) setList({ data, loading: false, error: '' })
        // The /mnt/artifacts mount (Xed, the terminal) hears of new versions and titles.
        noteArtifactList(data.artifacts)
      },
      (e) => {
        if (alive) setList((s) => ({ ...s, loading: false, error: message(e) }))
      },
    )
    return () => {
      alive = false
    }
  }, [uid, listTick])

  const [detail, setDetail] = useState<DetailState>({ detail: null, loading: false, error: '' })
  const [version, setVersion] = useState<number | null>(null)
  const [detailTick, setDetailTick] = useState(0)
  const [frameTick, setFrameTick] = useState(0)
  useEffect(() => {
    if (openId === null) {
      setDetail({ detail: null, loading: false, error: '' })
      setVersion(null)
      return
    }
    let alive = true
    setDetail({ detail: null, loading: true, error: '' })
    setVersion(null)
    setFrameTick(0)
    setEditing(false)
    getArtifact(openId).then(
      (d) => {
        if (!alive) return
        setDetail({ detail: d, loading: false, error: '' })
        setVersion(d.currentVersion)
        noteArtifactVersion(d.id, d.currentVersion)
      },
      (e) => {
        if (alive) setDetail({ detail: null, loading: false, error: message(e) })
      },
    )
    return () => {
      alive = false
    }
  }, [openId, detailTick])

  // A new version made elsewhere (saved in Xed, written in the terminal): shown here once it is
  // made, unless the editor is open (its changes would go).
  const live = useRef({ openId, editing, current: detail.detail?.currentVersion ?? 0 })
  live.current = { openId, editing, current: detail.detail?.currentVersion ?? 0 }
  useEffect(() => {
    const off = onArtifactChange((c) => {
      const now = live.current
      if (c.id === now.openId && !now.editing && c.version > now.current) setDetailTick((n) => n + 1)
    })
    return () => void off()
  }, [])

  const [render, setRender] = useState<RenderState>({ url: '', loading: false, error: '' })
  const [urlTick, setUrlTick] = useState(0)
  useEffect(() => {
    if (openId === null || version === null) {
      setRender({ url: '', loading: false, error: '' })
      return
    }
    let alive = true
    setRender({ url: '', loading: true, error: '' })
    renderUrl(openId, version).then(
      (r) => {
        if (alive) setRender({ url: r.url, loading: false, error: '' })
      },
      (e) => {
        if (alive) setRender({ url: '', loading: false, error: message(e) })
      },
    )
    return () => {
      alive = false
    }
  }, [openId, version, urlTick])

  const back = () => {
    setOpenId(null)
    setListTick((n) => n + 1)
  }

  const reload = () => {
    if (render.url) setFrameTick((n) => n + 1)
    else setUrlTick((n) => n + 1)
  }

  const rename = async (d: ArtifactDetail) => {
    const title = await askText({
      title: 'Rename artifact',
      label: 'Title',
      value: d.title,
      confirm: 'Rename',
      validate: (text) =>
        !text ? 'Type a title.' : text.length > ARTIFACT_LIMITS.titleChars ? `Use at most ${ARTIFACT_LIMITS.titleChars} characters.` : null,
    })
    if (title === null) return
    try {
      const next = await updateArtifact(d.id, { title })
      setDetail((s) => (s.detail?.id === next.id ? { ...s, detail: next } : s))
    } catch (e) {
      await tell({ title: 'Could not rename', body: message(e) })
    }
  }

  const remove = async (d: ArtifactDetail) => {
    const ok = await ask({
      title: 'Delete artifact?',
      body: `“${d.title}” and all its versions will be deleted. This cannot be undone.`,
      confirm: 'Delete',
      danger: true,
    })
    if (!ok) return
    try {
      await deleteArtifact(d.id)
      back()
    } catch (e) {
      await tell({ title: 'Could not delete', body: message(e) })
    }
  }

  const make = async () => {
    const title = await askText({ title: 'New artifact', label: 'Title', confirm: 'Create', validate: (t) => (!t.trim() ? 'Type a title.' : t.length > ARTIFACT_LIMITS.titleChars ? `Use at most ${ARTIFACT_LIMITS.titleChars} characters.` : null) })
    if (title === null) return
    try {
      const made = await createArtifact({ title: title.trim(), files: [{ path: 'index.html', text: STARTER }] })
      setOpenId(made.id)
      setEditing(true)
    } catch (e) {
      await tell({ title: 'Could not create', body: message(e) })
    }
  }

  const importZip = async (file: File | undefined) => {
    if (!file) return
    try {
      const made = await importArtifact(file)
      setOpenId(made.id)
    } catch (e) {
      await tell({ title: 'Could not import', body: message(e) })
    }
  }

  const share = async (d: ArtifactDetail, v: number) => {
    const pick = await choose({
      title: `Share v${v} publicly?`,
      body: 'Anyone with the link can open this version, in a sandbox, until the link expires or you remove it.',
      buttons: [
        { id: '86400', label: 'For a day' },
        { id: '604800', label: 'For a week', primary: true },
        { id: 'none', label: 'Until removed' },
      ],
    })
    if (pick === null) return
    try {
      const made = await createShare(d.id, { version: v, expiresIn: pick === 'none' ? null : Number(pick) })
      const link = `${location.origin}${made.url}`
      await navigator.clipboard?.writeText(link).catch(() => {})
      await tell({ title: 'Share link', body: <p className="art-link">{link}<br /><span className="muted">Copied to the clipboard, where the browser allows it.</span></p> })
    } catch (e) {
      await tell({ title: 'Could not share', body: message(e) })
    }
  }

  const installed = (d: ArtifactDetail) => launchers.some((l) => l.app === 'artifacts' && l.props?.installed === d.id)

  /** A menu action: its own errors in a dialog. */
  const act = (fn: () => unknown) => () =>
    void (async () => {
      try {
        await fn()
      } catch (e) {
        await tell({ title: 'Something went wrong', body: message(e) })
      }
    })()

  const install = async (d: ArtifactDetail) => {
    addLauncher({ label: d.title, url: '', app: 'artifacts', props: { installed: d.id, title: d.title }, desktop: false, ...(d.icon ? { glyph: d.icon } : {}) })
    await tell({ title: 'Installed', body: `“${d.title}” is in All apps and Spotlight. You can put it in the dock, and remove it in Settings → Launchers.` })
  }

  const toggleNetwork = async (d: ArtifactDetail) => {
    const on = !d.network
    if (on && !(await ask({ title: 'Allow network?', body: 'The artifact may then load and send data to any https address. It still cannot reach your account.', confirm: 'Allow' }))) return
    const next = await updateArtifact(d.id, { network: on })
    setDetail((s) => ({ ...s, detail: next }))
    setUrlTick((n) => n + 1)
  }

  /** Xed with the artifact as its project (/mnt/artifacts/<title>), at the version shown: an older one opens as <title>@v<N>. */
  const openInXed = async (d: ArtifactDetail, v: number) => {
    await loadArtifactList(true)
    const folder = artifactFolder(d.id, v)
    if (!folder) throw new Error('This artifact is not there any more.')
    wm.openNew('zed', { root: folder, path: `${folder}/index.html`, t: String(Date.now()) })
  }

  /** The viewer's menu: everything but Back, the version and the title. */
  const menuItems = (d: ArtifactDetail, v: number): MenuItem[] => [
    { label: 'Reload', onSelect: reload },
    ...(render.url ? [{ label: 'Open in new tab', hint: 'Just the artifact, in its sandbox', onSelect: () => void window.open(render.url, '_blank', 'noopener,noreferrer') }] : []),
    { label: editing ? 'Preview' : 'Edit', hint: editing ? 'Back to the running artifact' : 'Files, uploads and a new version on save', onSelect: () => setEditing((e) => !e) },
    { label: 'Open in Xed', hint: v === d.currentVersion ? 'Every save is a new version' : `v${v}: saving makes a new version on top of it`, onSelect: act(() => openInXed(d, v)) },
    { separator: true },
    ...(admin ? [{ label: `Share v${v}…`, onSelect: act(() => share(d, v)) }] : []),
    installed(d) ? { label: 'Installed ✓ — open launchers', onSelect: () => wm.open('settings', { section: 'launchers', t: String(Date.now()) }) } : { label: 'Install as app…', onSelect: act(() => install(d)) },
    { label: 'Download .zip', onSelect: act(() => downloadArtifact(d, v)) },
    {
      label: 'Save to Files…',
      onSelect: act(async () => {
        const where = await exportToFolder(d, v)
        if (where) await tell({ title: 'Saved to Files', body: where })
      }),
    },
    { label: d.network ? 'Turn network off' : 'Allow network…', onSelect: act(() => toggleNetwork(d)) },
    { separator: true },
    { label: 'Rename…', onSelect: act(() => rename(d)) },
    { label: 'Delete…', danger: true, onSelect: act(() => remove(d)) },
  ]

  /** Opens the menu under its button, right-aligned; from the keyboard, the first item takes focus. */
  const openMenu = (e: MouseEvent<HTMLButtonElement>, d: ArtifactDetail, v: number) => {
    const r = e.currentTarget.getBoundingClientRect()
    openContextMenu({ clientX: Math.max(8, r.right - 220 * uiScale()), clientY: r.bottom + 4, preventDefault() {}, stopPropagation() {} }, menuItems(d, v))
    if (e.detail === 0) requestAnimationFrame(() => document.querySelector<HTMLButtonElement>('.ctx-menu .ctx-item:not(:disabled)')?.focus())
  }

  const rootClass = `artifacts${mobile ? ' is-mobile' : ''}`

  if (uid === null)
    return (
      <div className={`${rootClass} is-gate`}>
        <p className="muted">Sign in to make and keep artifacts.</p>
      </div>
    )

  if (installedId !== null && openId !== null) {
    const d = detail.detail
    if (!d)
      return (
        <div className={`${rootClass} art-app`}>
          {detail.error ? (
            /not found|404/i.test(detail.error) ? (
              <div className="art-frame-state">
                <p className="muted">This artifact was deleted.</p>
                <button type="button" className="art-btn" onClick={() => wm.open('artifacts')}>
                  Open Artifacts
                </button>
              </div>
            ) : (
              <div className="art-frame-state">
                <p className="art-error" role="alert">
                  {detail.error}
                </p>
                <button type="button" className="art-btn" onClick={() => setDetailTick((n) => n + 1)}>
                  Retry
                </button>
              </div>
            )
          ) : (
            <div className="art-frame-state muted">Loading…</div>
          )}
        </div>
      )
    return (
      <div className={`${rootClass} art-app`}>
        {render.url ? (
          <div className="art-frame">
            <iframe
              key={`${d.id}:${version ?? d.currentVersion}:${frameTick}`}
              src={render.url}
              sandbox={ARTIFACT_SANDBOX}
              allow=""
              referrerPolicy="no-referrer"
              title={d.title}
            />
          </div>
        ) : render.error ? (
          <div className="art-frame-state">
            <p className="art-error" role="alert">
              {render.error}
            </p>
            <button type="button" className="art-btn" onClick={() => setUrlTick((n) => n + 1)}>
              Retry
            </button>
          </div>
        ) : (
          <div className="art-frame-state muted">Loading preview…</div>
        )}
      </div>
    )
  }

  if (openId !== null) {
    const d = detail.detail
    if (!d)
      return (
        <div className={`${rootClass} is-gate`}>
          {detail.error ? (
            <>
              <p className="art-error" role="alert">
                {detail.error}
              </p>
              <div className="art-row">
                <button type="button" className="art-btn" onClick={() => setDetailTick((n) => n + 1)}>
                  Retry
                </button>
                <button type="button" className="art-btn" onClick={back}>
                  Back
                </button>
              </div>
            </>
          ) : (
            <p className="muted">Loading…</p>
          )}
        </div>
      )

    const versions = [...d.versionList].sort((a, b) => b.version - a.version)
    return (
      <div className={`${rootClass} art-viewer`}>
        <div className="art-bar">
          <button type="button" className="art-btn art-bar-btn" onClick={back} aria-label="Back" title="Back">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M15 18l-6-6 6-6" />
            </svg>
            {!mobile && <span>Back</span>}
          </button>
          {/* A compact "v2 ▾": the select itself lies over it, so touch and keys get the system picker. */}
          <label className="art-version" title={`Version ${version ?? d.currentVersion}${(version ?? d.currentVersion) === d.currentVersion ? ' (current)' : ''}`}>
            <span aria-hidden>v{version ?? d.currentVersion}</span>
            <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M6 9l6 6 6-6" />
            </svg>
            <select
              aria-label="Version"
              value={version ?? d.currentVersion}
              onChange={(e) => {
                setVersion(Number(e.target.value))
                setFrameTick(0)
              }}
            >
              {versions.map((v) => (
                <option key={v.version} value={v.version}>
                  v{v.version}
                  {v.version === d.currentVersion ? ' (current)' : ''}
                  {v.note ? ` · ${v.note}` : ''}
                </option>
              ))}
            </select>
          </label>
          <h2 className="art-title" title={d.title}>
            {d.title}
          </h2>
          <button type="button" className="art-btn art-bar-btn" aria-label="Menu" aria-haspopup="menu" title="Menu" onClick={(e) => openMenu(e, d, version ?? d.currentVersion)}>
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
              <path d="M4 7h16M4 12h16M4 17h16" />
            </svg>
          </button>
        </div>
        <div className="art-frame">
          {editing ? (
            <ArtifactsEditor
              artifact={d}
              version={version ?? d.currentVersion}
              onSaved={(next) => {
                setDetail((s) => ({ ...s, detail: next }))
                setVersion(next.currentVersion)
                setEditing(false)
              }}
              onClose={() => setEditing(false)}
            />
          ) : render.url ? (
            <iframe
              key={`${d.id}:${version ?? d.currentVersion}:${frameTick}`}
              src={render.url}
              sandbox={ARTIFACT_SANDBOX}
              allow=""
              referrerPolicy="no-referrer"
              title={d.title}
            />
          ) : render.error ? (
            <div className="art-frame-state">
              <p className="art-error" role="alert">
                {render.error}
              </p>
              <button type="button" className="art-btn" onClick={() => setUrlTick((n) => n + 1)}>
                Retry
              </button>
            </div>
          ) : (
            <div className="art-frame-state muted">Loading preview…</div>
          )}
        </div>
      </div>
    )
  }

  const data = list.data
  return (
    <div className={`${rootClass} art-gallery`}>
      <header className="art-head">
        {onBack && (
          <button type="button" className="art-btn art-back" onClick={onBack}>
            ← Agents
          </button>
        )}
        <h2>Artifacts</h2>
        <span className="art-head-actions">
          <button type="button" className="art-btn" onClick={() => void make()}>
            New
          </button>
          <button type="button" className="art-btn" onClick={() => importRef.current?.click()}>
            Import .zip
          </button>
          <input
            ref={importRef}
            hidden
            type="file"
            accept=".zip,application/zip"
            onChange={(e) => {
              const file = e.target.files?.[0]
              e.target.value = ''
              void importZip(file)
            }}
          />
        </span>
        {data && (
          <span className="muted art-usage" title="Artifacts count toward your account's storage (Settings → Sync)">
            {formatBytes(data.usage.bytes)} used{data.usage.limit !== null ? ` · ${formatBytes(data.usage.limit)} account storage` : ''}
          </span>
        )}
      </header>
      {list.error && (
        <p className="art-error art-list-error" role="alert">
          {list.error}{' '}
          <button type="button" className="art-btn" onClick={() => setListTick((n) => n + 1)}>
            Retry
          </button>
        </p>
      )}
      <div className="art-body">
        {!data && list.loading && <p className="muted art-empty">Loading your artifacts…</p>}
        {data && data.artifacts.length === 0 && (
          <p className="muted art-empty">No artifacts yet. Ask an agent to build one: a small game, a chart, a 3D scene.</p>
        )}
        {data && data.artifacts.length > 0 && (
          <ul className="art-list">
            {data.artifacts.map((a) => (
              <li key={a.id}>
                <button type="button" className="art-card" onClick={() => setOpenId(a.id)}>
                  <span className="art-icon" aria-hidden>
                    {a.icon || '◈'}
                  </span>
                  <span className="art-card-text">
                    <span className="art-card-title">{a.title}</span>
                    <span className="muted art-card-meta">updated {timeAgo(new Date(a.updatedAt).toISOString())}</span>
                    <span className="muted art-card-meta">
                      {formatBytes(a.bytes)} · v{a.currentVersion}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
