// The parts of an artifact viewer, shared by the Artifacts app (Artifacts.tsx) and the panel beside
// an Agents chat (AgentsArtifactPanel.tsx): a version's render address, the version picker and the
// frame with what stands in for it.

import { useEffect, useState } from 'react'
import type { ConsoleLog } from '../data/artifactConsole'
import type { ArtifactDetail } from '../data/artifacts'
import { renderUrl } from '../data/artifactsClient'
import { ArtifactFrame } from './ArtifactFrame'
import './Artifacts.css'

export type ArtifactRender = { id: string; version: number; url: string; error: string }

const NONE: ArtifactRender = { id: '', version: 0, url: '', error: '' }

/**
 * The render address of one version. The last one stays while the next is asked for, so a new
 * version replaces the frame in one step. `again` asks for a new address (Retry, network switched).
 */
export function useArtifactRender(id: string | null, version: number | null) {
  const [render, setRender] = useState(NONE)
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (id === null || version === null) {
      setRender(NONE)
      return
    }
    let alive = true
    setRender((r) => (r.id === id ? { ...r, error: '' } : NONE))
    renderUrl(id, version).then(
      (r) => {
        if (alive) setRender({ id, version, url: r.url, error: '' })
      },
      (e) => {
        if (alive) setRender({ id, version, url: '', error: e instanceof Error ? e.message : 'Something went wrong' })
      },
    )
    return () => {
      alive = false
    }
  }, [id, version, tick])
  return { render, again: () => setTick((n) => n + 1) }
}

/** A compact "v2 ▾" (with `status`, "v2 · latest ▾"): the select itself lies over it, so touch and keys get the system picker. */
export function VersionPicker({ d, version, status, onPick }: { d: ArtifactDetail; version: number; status?: boolean; onPick: (v: number) => void }) {
  const versions = [...d.versionList].sort((a, b) => b.version - a.version)
  return (
    <label className={`art-version${status && version !== d.currentVersion ? ' is-older' : ''}`} title={`Version ${version}${version === d.currentVersion ? ' (current)' : ''}`}>
      <span aria-hidden>
        v{version}
        {status && <span className="art-status">{version === d.currentVersion ? ' · latest' : ' · older'}</span>}
      </span>
      <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M6 9l6 6 6-6" />
      </svg>
      <select aria-label="Version" value={version} onChange={(e) => onPick(Number(e.target.value))}>
        {versions.map((v) => (
          <option key={v.version} value={v.version}>
            v{v.version}
            {v.version === d.currentVersion ? ' (current)' : ''}
            {v.note ? ` · ${v.note}` : ''}
          </option>
        ))}
      </select>
    </label>
  )
}

/** The artifact's frame, or why it isn't there yet. A new `tick` loads the page again. `log` hears its console. */
export function ViewerFrame({ d, render, tick, onRetry, log }: { d: ArtifactDetail; render: ArtifactRender; tick: string; onRetry: () => void; log?: ConsoleLog }) {
  if (render.url) return <ArtifactFrame key={`${render.url}:${tick}`} artifactId={d.id} src={render.url} title={d.title} stateClass="art-frame-state muted" log={log} version={render.version} />
  if (render.error)
    return (
      <div className="art-frame-state">
        <p className="art-error" role="alert">
          {render.error}
        </p>
        <button type="button" className="art-btn" onClick={onRetry}>
          Retry
        </button>
      </div>
    )
  return <div className="art-frame-state muted">Loading preview…</div>
}
