import { useEffect, useRef, useState } from 'react'
import { ARTIFACT_LIMITS, type ArtifactDetail, type ArtifactListResponse } from '../data/artifacts'
import { createArtifact, getArtifact, listArtifacts, renderUrl } from '../data/artifactsClient'
import { importArtifact } from '../data/artifactExport'
import { useLaunchers } from '../data/launchers'
import { timeAgo } from '../data/recents'
import { noteArtifactList, noteArtifactVersion, onArtifactChange } from '../data/artifactfs'
import { type MenuItem } from '../os/ContextMenu'
import { artifactMenuItems, MenuIcon, openMenuButton } from './artifactMenu'
import { useAccount } from '../os/account'
import { askText, tell } from '../os/Dialogs'
import { ArtifactsEditor } from './ArtifactsEditor'
import { ArtifactFrame } from './ArtifactFrame'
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

/** An artifact's picture, or its emoji; the default mark when it has neither or the picture won't load. */
function GalleryIcon({ icon, url }: { icon: string | null; url: string | null }) {
  const [broken, setBroken] = useState<string>()
  if (url && broken !== url) return <img src={url} alt="" onError={() => setBroken(url)} />
  return <>{(icon && !/^icon:|\.\w+$/.test(icon) && icon) || '◈'}</>
}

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
  // Xed's Run (src/apps/xedRun.ts) opens that same window with `run`: a slim bar over the frame, and
  // `version` for an older version (until a newer one is made: then it follows, as it always does).
  const runMode = installedId !== null && win.props.run === '1'
  const asked = installedId !== null && win.props.version ? Number(win.props.version) || null : null
  const pin = useRef<number | null>(asked)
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
        // The ~/Artifacts mount (Xed, the terminal) hears of new versions and titles.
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
        setVersion(installedId !== null && pin.current !== null && d.versionList.some((v) => v.version === pin.current) ? pin.current : d.currentVersion)
        noteArtifactVersion(d.id, d.currentVersion, d)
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
      if (c.id !== now.openId || now.editing || c.version <= now.current) return
      pin.current = null
      setDetailTick((n) => n + 1)
    })
    return () => void off()
  }, [])

  // Run again (a new `t` from Xed): the version asked for, in a fresh frame even when it is the same one.
  const [runTick, setRunTick] = useState(0)
  const lastT = useRef(win.props.t)
  useEffect(() => {
    if (installedId === null || win.props.t === lastT.current) return
    lastT.current = win.props.t
    pin.current = asked
    setRunTick((n) => n + 1)
    setDetailTick((n) => n + 1)
  }, [installedId, win.props.t, asked])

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

  // The run window's title names the version on show (titleOf in src/os/apps.tsx).
  const shownNow = runMode && detail.detail && version !== null ? String(version) : null
  useEffect(() => {
    if (shownNow !== null && win.props.shown !== shownNow) wm.setProps(win.pid, { shown: shownNow })
  }, [shownNow, win.pid, win.props.shown, wm])

  const back = () => {
    setOpenId(null)
    setListTick((n) => n + 1)
  }

  const reload = () => {
    if (render.url) setFrameTick((n) => n + 1)
    else setUrlTick((n) => n + 1)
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

  /** The viewer's ≡ menu: its own Reload and Edit, then what the Agents card offers too (artifactMenu.tsx). */
  const menuItems = (d: ArtifactDetail, v: number): MenuItem[] => [
    { label: 'Reload', onSelect: reload },
    { label: editing ? 'Preview' : 'Edit', hint: editing ? 'Back to the running artifact' : 'Files, uploads and a new version on save', onSelect: () => setEditing((e) => !e) },
    ...artifactMenuItems({
      d,
      v,
      admin,
      wm,
      launchers,
      frameUrl: render.url || null,
      onDetail: (next) => setDetail((s) => (s.detail?.id === next.id ? { ...s, detail: next } : s)),
      onNetwork: () => setUrlTick((n) => n + 1),
      onDeleted: back,
    }),
  ]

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
    const shown = version ?? d.currentVersion
    const xed = runMode && win.props.xed ? wm.windows.find((w) => w.pid === Number(win.props.xed) && w.app === 'zed') : undefined
    return (
      <div className={`${rootClass} art-app`}>
        {runMode && (
          <div className="art-bar art-run-bar" role="toolbar" aria-label="Run">
            {xed && (
              <button type="button" className="art-btn art-bar-btn" onClick={() => wm.focus(xed.pid)} aria-label="Back to Xed" title="Back to Xed">
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <path d="M15 18l-6-6 6-6" />
                </svg>
                <span>Xed</span>
              </button>
            )}
            <span className="art-run-version" title={shown === d.currentVersion ? `Version ${shown}, the current one: saving in Xed shows the new version here` : `Version ${shown}, an older one (the current is v${d.currentVersion})`}>
              v{shown}
              {shown !== d.currentVersion ? ' · older' : ''}
            </span>
            {/* The title is the window's (with the version): none here, to keep the bar slim. */}
            <span className="art-run-space" />
            <button type="button" className="art-btn art-bar-btn" onClick={reload} aria-label="Reload" title="Reload">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7" />
              </svg>
              {!mobile && <span>Reload</span>}
            </button>
            <button type="button" className="art-btn art-bar-btn" onClick={() => wm.open('artifacts', { artifact: d.id, t: String(Date.now()) })} title="Open in Artifacts: versions, share, edit">
              {mobile ? 'Artifacts' : 'Open in Artifacts'}
            </button>
          </div>
        )}
        {render.url ? (
          <div className="art-frame">
            <ArtifactFrame key={`${d.id}:${version ?? d.currentVersion}:${frameTick}:${runTick}`} artifactId={d.id} src={render.url} title={d.title} stateClass="art-frame-state muted" />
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
          <button type="button" className="art-btn art-bar-btn" aria-label="Menu" aria-haspopup="menu" title="Menu" onClick={(e) => openMenuButton(e, menuItems(d, version ?? d.currentVersion))}>
            <MenuIcon />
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
            <ArtifactFrame key={`${d.id}:${version ?? d.currentVersion}:${frameTick}`} artifactId={d.id} src={render.url} title={d.title} stateClass="art-frame-state muted" />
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
                    <GalleryIcon icon={a.icon} url={a.iconUrl} />
                  </span>
                  <span className="art-card-text">
                    <span className="art-card-title">{a.title}</span>
                    {a.kind === 'game' && <span className="art-badge">Game</span>}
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
