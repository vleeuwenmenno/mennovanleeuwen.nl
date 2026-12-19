import { useEffect, useState } from 'react'
import { ARTIFACT_LIMITS, ARTIFACT_SANDBOX, type ArtifactDetail, type ArtifactListResponse } from '../data/artifacts'
import { deleteArtifact, getArtifact, listArtifacts, renderUrl, updateArtifact } from '../data/artifactsClient'
import { timeAgo } from '../data/recents'
import { useAccount } from '../os/account'
import { ask, askText, tell } from '../os/Dialogs'
import { useIsMobile } from '../os/useIsMobile'
import type { WinState } from '../os/wm'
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

// The Artifacts app: the gallery of the account's artifacts and the read-only viewer (a sandboxed
// frame per version). The server API is in src/data/artifacts.ts; the wrappers in artifactsClient.ts.
export function Artifacts({ win }: { win: WinState }) {
  const account = useAccount()
  const mobile = useIsMobile()
  const uid = account.status === 'user' ? (account.user?.id ?? null) : null

  // The open artifact is ours; win.props.artifact only asks to open one (it is not written back).
  const [openId, setOpenId] = useState<string | null>(win.props.artifact ?? null)
  useEffect(() => {
    setOpenId(win.props.artifact ?? null)
  }, [uid, win.props.artifact])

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
    getArtifact(openId).then(
      (d) => {
        if (!alive) return
        setDetail({ detail: d, loading: false, error: '' })
        setVersion(d.currentVersion)
      },
      (e) => {
        if (alive) setDetail({ detail: null, loading: false, error: message(e) })
      },
    )
    return () => {
      alive = false
    }
  }, [openId, detailTick])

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

  const rootClass = `artifacts${mobile ? ' is-mobile' : ''}`

  if (uid === null)
    return (
      <div className={`${rootClass} is-gate`}>
        <p className="muted">Sign in to make and keep artifacts.</p>
      </div>
    )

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
          <button type="button" className="art-btn" onClick={back}>
            ← Back
          </button>
          <h2 className="art-title" title={d.title}>
            {d.title}
          </h2>
          <select
            className="art-select"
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
                {v.note ? ` · ${v.note}` : ''}
              </option>
            ))}
          </select>
          <button type="button" className="art-btn" onClick={reload}>
            Reload
          </button>
          {render.url ? (
            <a className="art-btn" href={render.url} target="_blank" rel="noopener noreferrer">
              Open in new tab
            </a>
          ) : null}
          <button type="button" className="art-btn" onClick={() => void rename(d)}>
            Rename
          </button>
          <button type="button" className="art-btn art-danger" onClick={() => void remove(d)}>
            Delete
          </button>
        </div>
        <div className="art-frame">
          {render.url ? (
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
        <h2>Artifacts</h2>
        {data && (
          <span className="muted art-usage">
            {formatBytes(data.usage.bytes)} of {formatBytes(data.usage.limit)}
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
