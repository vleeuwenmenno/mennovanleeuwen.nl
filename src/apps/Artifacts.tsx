import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react'
import { type ArtifactDetail, type ArtifactListResponse, type ArtifactSummary } from '../data/artifacts'
import { getArtifact, listArtifacts } from '../data/artifactsClient'
import { importArtifact } from '../data/artifactExport'
import { useLaunchers } from '../data/launchers'
import { timeAgo } from '../data/recents'
import { noteArtifactList, noteArtifactVersion, onArtifactChange } from '../data/artifactfs'
import { openContextMenu, openMenuAt, type MenuItem } from '../os/ContextMenu'
import { artifactMenuItems, MenuIcon, openMenuButton } from './artifactMenu'
import { useAccount } from '../os/account'
import { tell } from '../os/Dialogs'
import { newArtifact } from './newArtifact'
import { newArtifactFromGit } from './ArtifactGit'
import { ConsoleButton, ConsoleDock, consoleMenuItem, useArtifactConsole } from './ArtifactConsole'
import { ArtifactIcon } from './ArtifactIcon'
import { ArtifactsEditor } from './ArtifactsEditor'
import { AutoHideBar, BackIcon, FullIcon, OpenIcon, ReloadIcon, useFullWindow } from './ArtifactBar'
import { useArtifactRender, VersionPicker, ViewerFrame } from './ArtifactViewer'
import { useIsMobile } from '../os/useIsMobile'
import { useWM, type WinState } from '../os/wm'
import './Artifacts.css'

type ListState = { data: ArtifactListResponse | null; loading: boolean; error: string }
type DetailState = { detail: ArtifactDetail | null; loading: boolean; error: string }

const message = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong')

function formatBytes(n: number) {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1).replace(/\.0$/, '')} KB`
  return `${(n / (1024 * 1024)).toFixed(1).replace(/\.0$/, '')} MB`
}

// The Artifacts app: the gallery of the account's artifacts and the read-only viewer (a sandboxed
// frame per version). The server API is in src/data/artifacts.ts; the wrappers in artifactsClient.ts.
export function Artifacts({ win, onBack, returnTo }: { win: WinState; /** When shown inside another app (Agents' Artifacts view): back to it */ onBack?: () => void; /** Opened from somewhere (a chat): the viewer's Back goes there, not to the gallery, for the artifact asked for */ returnTo?: () => void }) {
  const wm = useWM()
  const launchers = useLaunchers()
  const account = useAccount()
  const mobile = useIsMobile()
  const uid = account.status === 'user' ? (account.user?.id ?? null) : null
  const admin = account.status === 'user' && !!account.user?.admin
  const [editing, setEditing] = useState(false)
  const importRef = useRef<HTMLInputElement>(null)

  // An installed artifact's own window (a launcher's `installed` prop) shows only its frame, with a
  // bar over it that hides itself (ArtifactBar.tsx). Otherwise the open artifact is ours;
  // win.props.artifact only asks to open one (it is not written back).
  const installedId = win.props.installed ?? null
  // Xed's Run (src/apps/xedRun.ts) opens that same window with `run`: a slim bar over the frame, and
  // `version` for an older version (until a newer one is made: then it follows, as it always does).
  const runMode = installedId !== null && win.props.run === '1'
  const asked = installedId !== null && win.props.version ? Number(win.props.version) || null : null
  const pin = useRef<number | null>(asked)
  // An older version picked in that window's bar: it stays through new versions, and is kept nowhere
  // but here, so opening the window again always shows the latest.
  const chosen = useRef<number | null>(null)
  const { full, toggle: toggleFull } = useFullWindow(win)
  const stage = useRef<HTMLDivElement>(null)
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
        const older = installedId !== null ? (chosen.current ?? pin.current) : null
        setVersion(older !== null && d.versionList.some((v) => v.version === older) ? older : d.currentVersion)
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
      if (chosen.current === null) return setDetailTick((n) => n + 1)
      // An older version picked by hand keeps running; only the list and what is the latest change.
      void getArtifact(c.id).then(
        // Back at the latest in the meantime: then this one is it.
        (d) => (chosen.current === null ? setDetailTick((n) => n + 1) : setDetail((s) => (s.detail?.id === d.id && d.currentVersion > s.detail.currentVersion ? { ...s, detail: d } : s))),
        () => {},
      )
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
    chosen.current = null
    setRunTick((n) => n + 1)
    setDetailTick((n) => n + 1)
  }, [installedId, win.props.t, asked])

  const { render, again } = useArtifactRender(openId, version)
  const cons = useArtifactConsole(openId)
  // Xed's Run window has the console too, an installed artifact's doesn't: its page runs as it is. Once
  // it had it, it keeps it, since the frame would load again without.
  const ran = useRef(false)
  if (runMode) ran.current = true
  const log = installedId === null || ran.current ? cons.log : undefined

  // The run window's title names the version on show (titleOf in src/os/apps.tsx).
  const shownNow = runMode && detail.detail && version !== null ? String(version) : null
  useEffect(() => {
    if (shownNow !== null && win.props.shown !== shownNow) wm.setProps(win.pid, { shown: shownNow })
  }, [shownNow, win.pid, win.props.shown, wm])

  const back = () => {
    if (returnTo && openId === win.props.artifact) return returnTo()
    setOpenId(null)
    setListTick((n) => n + 1)
  }

  const reload = () => {
    if (render.url) setFrameTick((n) => n + 1)
    else again()
  }

  /** The keyboard goes to the artifact; with `fresh`, to the frame about to replace the one there now. */
  const focusFrame = (fresh = false) => {
    const find = () => stage.current?.querySelector('iframe') ?? null
    const old = find()
    if (!fresh) return old?.focus()
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    let tries = 50
    const t = setInterval(() => {
      const now = find()
      if ((!now || now === old) && --tries) return
      clearInterval(t)
      // Unless something else has taken it in the meantime.
      if (now !== old && document.activeElement === document.body) now?.focus()
    }, 100)
  }
  // Going full screen, or back, is to use the artifact.
  const wasFull = useRef(full)
  useEffect(() => {
    if (wasFull.current !== full && wm.focusedPid === win.pid) focusFrame()
    wasFull.current = full
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [full])

  const make = async () => {
    const made = await newArtifact()
    if (!made) return
    setOpenId(made.id)
    setEditing(true)
  }

  const fromGit = async () => {
    const made = await newArtifactFromGit(wm)
    if (made) setOpenId(made.id)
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
    ...(editing ? [] : [consoleMenuItem(cons)]),
    { label: editing ? 'Preview' : 'Edit', hint: editing ? 'Back to the running artifact' : 'Files, uploads and a new version on save', onSelect: () => setEditing((e) => !e) },
    ...artifactMenuItems({
      d,
      v,
      admin,
      wm,
      launchers,
      onDetail: (next) => setDetail((s) => (s.detail?.id === next.id ? { ...s, detail: next } : s)),
      onNetwork: again,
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
    const shown = version ?? d?.currentVersion ?? 0
    const older = !!d && shown !== d.currentVersion
    const xed = runMode && win.props.xed ? wm.windows.find((w) => w.pid === Number(win.props.xed) && w.app === 'zed') : undefined
    const pick = (v: number) => {
      const latest = v === d?.currentVersion
      chosen.current = latest ? null : v
      if (latest) pin.current = null
      setVersion(v)
      setFrameTick(0)
    }
    // Xed's Run keeps its bar above the frame; full screen has the same bar as any installed artifact.
    const slim = runMode && !full
    const title = d?.title ?? win.props.title ?? 'Artifact'
    // One set of buttons for both bars. An .art-label goes when there is no room for it.
    const backToXed = xed && (
      <button type="button" className="art-btn art-bar-btn art-back" onClick={() => wm.focus(xed.pid)} aria-label="Back to Xed" title="Back to Xed">
        <BackIcon />
        <span>Xed</span>
      </button>
    )
    const toLatest = older && (
      <button
        type="button"
        className="art-btn art-bar-btn art-latest"
        title={`Back to the latest version, v${d.currentVersion}`}
        onClick={() => {
          focusFrame(true)
          pick(d.currentVersion)
        }}
      >
        Latest
      </button>
    )
    const buttons = (
      <>
        {log && <ConsoleButton c={cons} className="art-bar-btn" />}
        <button
          type="button"
          className="art-btn art-bar-btn"
          aria-label="Reload"
          title="Reload"
          onClick={() => {
            focusFrame(true)
            reload()
          }}
        >
          <ReloadIcon />
          <span className="art-label">Reload</span>
        </button>
        <button type="button" className="art-btn art-bar-btn" onClick={toggleFull} aria-label={full ? 'Leave full screen' : 'Full screen'} title={full ? 'Leave full screen (Esc)' : 'Full screen: only the artifact'}>
          <FullIcon on={full} />
          <span className="art-label">{full ? 'Leave full screen' : 'Full screen'}</span>
        </button>
        <button type="button" className="art-btn art-bar-btn art-open" onClick={() => wm.open('artifacts', { artifact: openId, t: String(Date.now()) })} aria-label="Open in Artifacts" title="Open in Artifacts: versions, share, edit">
          <OpenIcon />
          <span className="art-label">Open in Artifacts</span>
        </button>
      </>
    )
    return (
      // Full screen is this element filling the page (Artifacts.css): the frame stays where it is.
      <div className={`${rootClass} art-app${full ? ' is-full' : ''}`} {...(full ? { 'data-no-mod-drag': '' } : {})}>
        {slim && d && (
          <div className="art-bar art-run-bar" role="toolbar" aria-label="Run">
            {backToXed}
            <span className="art-run-version" title={older ? `Version ${shown}, an older one (the current is v${d.currentVersion})` : `Version ${shown}, the current one: saving in Xed shows the new version here`}>
              v{shown}
              {older ? ' · older' : ''}
            </span>
            {toLatest}
            {/* The title is the window's (with the version): none here, to keep the bar slim. */}
            <span className="art-run-space" />
            {buttons}
          </div>
        )}
        <div className="art-stage" ref={stage}>
          {!slim && (
            <AutoHideBar ready={!!d} full={full} marked={older}>
              {backToXed}
              <span className="art-title" title={title}>
                {title}
              </span>
              {d && (
                <VersionPicker
                  d={d}
                  version={shown}
                  status
                  onPick={(v) => {
                    // With the keyboard the picker keeps the focus: the arrow keys go through the versions.
                    if (!document.activeElement?.matches(':focus-visible')) focusFrame(true)
                    pick(v)
                  }}
                />
              )}
              {toLatest}
              {buttons}
            </AutoHideBar>
          )}
          <ConsoleDock c={cons} about={d ? { id: d.id, title: d.title, version: shown } : null}>
            <div className="art-frame">
              {d ? (
                <ViewerFrame d={d} render={render} tick={`${frameTick}:${runTick}`} onRetry={again} log={log} />
              ) : !detail.error ? (
                <div className="art-frame-state muted">Loading…</div>
              ) : /not found|404/i.test(detail.error) ? (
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
              )}
            </div>
          </ConsoleDock>
        </div>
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

    return (
      <div className={`${rootClass} art-viewer`}>
        <div className="art-bar">
          <button type="button" className="art-btn art-bar-btn" onClick={back} aria-label="Back" title="Back">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M15 18l-6-6 6-6" />
            </svg>
            {!mobile && <span>Back</span>}
          </button>
          <VersionPicker
            d={d}
            version={version ?? d.currentVersion}
            onPick={(v) => {
              setVersion(v)
              setFrameTick(0)
            }}
          />
          <h2 className="art-title" title={d.title}>
            {d.title}
          </h2>
          {!editing && <ConsoleButton c={cons} className="art-bar-btn" />}
          <button type="button" className="art-btn art-bar-btn" aria-label="Menu" aria-haspopup="menu" title="Menu" onClick={(e) => openMenuButton(e, menuItems(d, version ?? d.currentVersion))}>
            <MenuIcon />
          </button>
        </div>
        <ConsoleDock c={editing ? { ...cons, open: false } : cons} about={{ id: d.id, title: d.title, version: version ?? d.currentVersion }}>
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
            ) : (
              <ViewerFrame d={d} render={render} tick={String(frameTick)} onRetry={again} log={log} />
            )}
          </div>
        </ConsoleDock>
      </div>
    )
  }

  /** The artifact as an action left it, or without it; the storage in use comes with the next list. */
  const patch = (id: string, next: ArtifactDetail | null) => {
    setList((s) => (s.data ? { ...s, data: { ...s.data, artifacts: s.data.artifacts.flatMap((a) => (a.id !== id ? [a] : next ? [next] : [])) } } : s))
    listArtifacts().then(
      (data) => setList((s) => ({ ...s, data })),
      () => {},
    )
  }
  /** A card's menu: from the summary, so it is there at once. Whether that is still so is looked up meanwhile. */
  const cardItems = (a: ArtifactSummary): MenuItem[] => {
    getArtifact(a.id).then(
      (d) => setList((s) => (s.data ? { ...s, data: { ...s.data, artifacts: s.data.artifacts.map((x) => (x.id === d.id ? d : x)) } } : s)),
      (e) => /not found/i.test(message(e)) && patch(a.id, null),
    )
    return [
      { label: 'Open', onSelect: () => setOpenId(a.id) },
      { separator: true },
      ...artifactMenuItems({ d: a, v: a.currentVersion, admin, wm, launchers, onDetail: (next) => patch(a.id, next), onDeleted: () => patch(a.id, null) }),
    ]
  }
  const cardMenu = (e: MouseEvent, a: ArtifactSummary) => {
    // Shift+right-click is the browser's own menu.
    if (e.shiftKey) return
    openContextMenu(e, cardItems(a))
  }
  /** The Menu key and Shift+F10, on the card or its ≡. */
  const cardKeys = (e: KeyboardEvent<HTMLElement>, a: ArtifactSummary) => {
    if (e.key !== 'ContextMenu' && !(e.key === 'F10' && e.shiftKey)) return
    e.preventDefault()
    e.stopPropagation()
    openMenuAt(e.target as HTMLElement, cardItems(a), 'below', true)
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
          <button type="button" className="art-btn" onClick={() => void fromGit()}>
            From Git…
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
              <li key={a.id} className="art-cell" onContextMenu={(e) => cardMenu(e, a)} onKeyDown={(e) => cardKeys(e, a)}>
                <button type="button" className="art-card" onClick={() => setOpenId(a.id)}>
                  <span className="art-icon" aria-hidden>
                    <ArtifactIcon icon={a.icon} iconUrl={a.iconUrl} />
                  </span>
                  <span className="art-card-text">
                    <span className="art-card-title">{a.title}</span>
                    {(a.kind === 'game' || a.links.live > 0 || a.links.hidden > 0) && (
                      <span className="art-badges">
                        {a.kind === 'game' && <span className="art-badge">Game</span>}
                        {a.links.live > 0 ? (
                          <span className="art-badge is-public" title={a.links.live === 1 ? 'Anyone with its public link can open it' : `Anyone with one of its ${a.links.live} public links can open it`}>
                            Public
                          </span>
                        ) : (
                          a.links.hidden > 0 && (
                            <span className="art-badge is-hidden" title="It has public links, all hidden: visitors get Not found">
                              Hidden
                            </span>
                          )
                        )}
                      </span>
                    )}
                    <span className="muted art-card-meta">updated {timeAgo(new Date(a.updatedAt).toISOString())}</span>
                    <span className="muted art-card-meta">
                      {formatBytes(a.bytes)} · v{a.currentVersion}
                    </span>
                  </span>
                </button>
                <button type="button" className="art-btn art-card-menu" aria-label={`Menu of ${a.title}`} aria-haspopup="menu" title="Menu" onClick={(e) => openMenuAt(e.currentTarget, cardItems(a), 'below', e.detail === 0, { end: true })}>
                  <MenuIcon />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
