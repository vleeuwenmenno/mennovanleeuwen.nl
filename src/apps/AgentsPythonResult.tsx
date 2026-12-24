// A python_run step in an Agents thread (src/apps/Agents.tsx ToolCard; server/agentPython.ts): the
// script, collapsed; what it printed; exactly how it ended; and the files it made or changed, as a small
// list that downloads them (the artifact card under the step opens the whole set).

import { useState } from 'react'
import { readFile } from '../data/artifactsClient'
import { fileSize } from '../data/agents'
import { pythonDetail, pythonFailure, type PythonAnswer } from '../data/agentSteps'
import './AgentsPythonResult.css'

/** The step's body: the script (collapsed), stdout, stderr and notes. */
export function PythonResult({ code, r, pending }: { code: string; r: PythonAnswer | null; pending: boolean }) {
  const lines = code.split('\n').length
  const failed = !!r && !!pythonFailure(r)
  return (
    <div className="agt-py">
      <details className="agt-py-code">
        <summary>
          Script · {lines} {lines === 1 ? 'line' : 'lines'}
        </summary>
        <pre className="agt-tool-body">{code.slice(0, 20_000)}</pre>
      </details>
      {!r ? (
        <p className="muted agt-ask-why">{pending ? 'Running in the sandbox…' : 'No result (the turn stopped).'}</p>
      ) : (
        <>
          {r.stdout && <pre className="agt-tool-body">{r.stdout.slice(0, 8000)}</pre>}
          {r.stderr && <pre className={`agt-tool-body ${failed ? 't-red' : 'agt-py-stderr'}`}>{r.stderr.slice(0, 6000)}</pre>}
          <p className="muted agt-ask-why">
            {pythonDetail(r)}
            {r.output_cut && ' · output cut'}
            {r.note && ` · ${r.note}`}
          </p>
          {r.error && <p className="t-red agt-ask-why">{r.error}</p>}
          {!!r.skipped?.length && <p className="muted agt-ask-why">Not kept: {r.skipped.join('; ')}</p>}
        </>
      )}
    </div>
  )
}

/** One line of the list: a file to download, or one the run deleted (no size). */
type Row = { path: string; size?: number; mark?: 'new' | 'changed' | 'removed' }

/** The rows by folder, the top one first: a folder's whole path is one heading, so nothing nests deeper. */
function byFolder(rows: Row[]): [string, Row[]][] {
  const folders = new Map<string, Row[]>()
  for (const r of [...rows].sort((a, b) => (a.path < b.path ? -1 : 1))) {
    const dir = r.path.slice(0, r.path.lastIndexOf('/') + 1)
    folders.set(dir, [...(folders.get(dir) ?? []), r])
  }
  return [...folders].sort(([a], [b]) => (a < b ? -1 : 1))
}

/** The files of a run, each a download: up to three at once, more behind one line that opens them. */
export function PythonFiles({ r }: { r: PythonAnswer }) {
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const art = r.artifact
  if (!art || !/^[0-9a-f]{16}$/.test(art.id)) return null
  // In a new artifact every file is new: that goes without saying.
  const told = r.unchanged !== undefined || !!r.removed?.length
  const rows: Row[] = [...r.files.map((f) => ({ path: f.path, size: f.size, mark: told ? f.status : undefined })), ...(r.removed ?? []).map((path) => ({ path, mark: 'removed' as const }))]
  if (!rows.length) return null
  const download = async (path: string) => {
    setBusy(path)
    setError('')
    try {
      const blob = await readFile(art.id, art.version, path)
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = path.split('/').pop() || 'file'
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The download failed')
    } finally {
      setBusy('')
    }
  }
  const marks = (['changed', 'new', 'removed'] as const).flatMap((mark) => {
    const n = rows.filter((f) => f.mark === mark).length
    return n ? [`${n} ${mark}`] : []
  })
  const list = (
    <ul className="agt-pyfiles-list" aria-label="Files the script made">
      {byFolder(rows).map(([dir, files]) => {
        const items = files.map((f) => {
          const name = f.path.slice(dir.length)
          const text = (
            <>
              <span className="agt-pyfiles-name">{name}</span>
              {f.mark && <span className={`agt-pyfiles-mark is-${f.mark}`}>{f.mark}</span>}
              {f.size !== undefined && <span className="agt-pyfiles-size">{fileSize(f.size)}</span>}
            </>
          )
          return (
            <li key={f.path}>
              {f.mark === 'removed' ? (
                <span className="agt-pyfiles-row is-removed" title={f.path}>
                  {text}
                </span>
              ) : (
                <button type="button" className="agt-pyfiles-row" disabled={busy === f.path} onClick={() => void download(f.path)} title={`Download ${f.path}`} aria-label={`Download ${f.path}, ${f.mark ? `${f.mark}, ` : ''}${fileSize(f.size!)}`}>
                  {text}
                  <span className="agt-pyfiles-get" aria-hidden>
                    ↓
                  </span>
                </button>
              )}
            </li>
          )
        })
        if (!dir) return items
        return (
          <li key={dir}>
            <span className="agt-pyfiles-dir" title={dir}>
              {dir}
            </span>
            <ul aria-label={dir}>{items}</ul>
          </li>
        )
      })}
    </ul>
  )
  const more = !!r.unchanged && <p className="agt-pyfiles-more">+{r.unchanged} unchanged</p>
  return (
    <div className="agt-pyfiles">
      {rows.length <= 3 ? (
        <>
          {list}
          {more}
        </>
      ) : (
        <details>
          <summary>
            <span className="agt-pyfiles-chevron" aria-hidden>
              ›
            </span>
            <span className="agt-pyfiles-sum">
              {[r.files.length ? `${r.files.length} ${r.files.length === 1 ? 'file' : 'files'}` : '', r.files.length ? fileSize(r.files.reduce((n, f) => n + f.size, 0)) : '', ...marks].filter(Boolean).join(' · ')}
            </span>
          </summary>
          {list}
          {more}
        </details>
      )}
      {error && (
        <p className="t-red agt-ask-why" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}
