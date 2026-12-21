// An artifact an agent made or changed, as a card under its step in the chat (src/apps/Agents.tsx
// ToolCard): its title and version, a sandboxed preview on demand, and Open (the Artifacts view in
// Agents, at this artifact).

import { useEffect, useState } from 'react'
import { ARTIFACT_SANDBOX, type ArtifactDetail } from '../data/artifacts'
import { getArtifact, renderUrl } from '../data/artifactsClient'
import { noteArtifactVersion } from '../data/artifactfs'
import './AgentsArtifactCard.css'

type DetailState = { detail: ArtifactDetail | null; loading: boolean; gone: boolean }
type RenderState = { url: string; loading: boolean; error: string }

const message = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong')

export function AgentsArtifactCard({ id, onOpen }: { /** 16 hex: the artifact */ id: string; /** Show it in the Artifacts view */ onOpen: (id: string) => void }) {
  const [detail, setDetail] = useState<DetailState>({ detail: null, loading: true, gone: false })
  const [preview, setPreview] = useState(false)
  const [render, setRender] = useState<RenderState>({ url: '', loading: false, error: '' })
  const [tick, setTick] = useState(0)

  useEffect(() => {
    let alive = true
    setDetail({ detail: null, loading: true, gone: false })
    setPreview(false)
    setRender({ url: '', loading: false, error: '' })
    getArtifact(id).then(
      (d) => {
        if (!alive) return
        setDetail({ detail: d, loading: false, gone: false })
        // An agent's new version: Xed and the terminal (/mnt/artifacts) pick it up.
        noteArtifactVersion(d.id, d.currentVersion)
      },
      () => {
        if (alive) setDetail({ detail: null, loading: false, gone: true })
      },
    )
    return () => {
      alive = false
    }
  }, [id])

  const d = detail.detail
  useEffect(() => {
    if (!preview || !d) {
      setRender({ url: '', loading: false, error: '' })
      return
    }
    let alive = true
    setRender({ url: '', loading: true, error: '' })
    renderUrl(id).then(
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
  }, [preview, id, d, tick])

  if (detail.gone) return <p className="agt-art agt-art-slim is-muted">This artifact is no longer there.</p>
  if (!d) return <p className="agt-art agt-art-slim is-muted">Artifact…</p>

  return (
    <div className="agt-art">
      <div className="agt-art-head">
        <span className="agt-art-icon" aria-hidden>
          {d.icon || '◈'}
        </span>
        <span className="agt-art-title" title={d.title}>
          {d.title}
        </span>
        <span className="agt-art-version">v{d.currentVersion}</span>
        <button type="button" className="btn btn-small" aria-pressed={preview} onClick={() => setPreview((p) => !p)}>
          Preview
        </button>
        <button type="button" className="btn btn-small" onClick={() => onOpen(id)}>
          Open
        </button>
      </div>
      {preview && (
        <div className="agt-art-body">
          {render.url ? (
            <iframe
              className="agt-art-frame"
              src={render.url}
              sandbox={ARTIFACT_SANDBOX}
              allow=""
              referrerPolicy="no-referrer"
              title={d.title}
              loading="lazy"
            />
          ) : render.error ? (
            <div className="agt-art-state">
              <p className="agt-art-error" role="alert">
                {render.error}
              </p>
              <button type="button" className="btn btn-small" onClick={() => setTick((n) => n + 1)}>
                Retry
              </button>
            </div>
          ) : (
            <div className="agt-art-state is-muted">Loading preview…</div>
          )}
        </div>
      )}
    </div>
  )
}
