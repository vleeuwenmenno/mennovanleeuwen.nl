// A python_run step in an Agents thread (src/apps/Agents.tsx ToolCard; server/agentPython.ts): the
// script, collapsed; what it printed; how it ended; and the files it made, as chips that download
// them (the artifact card under the step opens the whole set in the Artifacts view).

import { useState } from 'react'
import { readFile } from '../data/artifactsClient'
import { fileSize } from '../data/agents'
import './AgentsPythonResult.css'

/** What python_run returns (server/agentPython.ts runPythonTool). */
export type PythonAnswer = {
  exit_code: number | null
  signal?: number
  timed_out: boolean
  sandbox_error?: boolean
  duration_ms: number
  stdout: string
  stderr: string
  output_cut?: boolean
  files: { path: string; size: number }[]
  artifact?: { id: string; version: number; title: string }
  skipped?: string[]
  note?: string
  error?: string
}

/** A python_run result, or null for anything else (an { error } alone, or an older shape). */
export function pythonAnswer(parsed: unknown): PythonAnswer | null {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const r = parsed as Partial<PythonAnswer>
  return typeof r.stdout === 'string' && typeof r.stderr === 'string' && Array.isArray(r.files) ? (r as PythonAnswer) : null
}

const seconds = (ms: number) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`)

/** "exit 0 · 0.8 s · 3 files", for the step's summary line. */
export function pythonStatus(r: PythonAnswer): string {
  const end = r.timed_out ? 'out of time' : r.sandbox_error ? 'sandbox failed' : r.signal ? `killed (signal ${r.signal})` : `exit ${r.exit_code}`
  return [end, seconds(r.duration_ms), r.files.length ? `${r.files.length} ${r.files.length === 1 ? 'file' : 'files'}` : ''].filter(Boolean).join(' · ')
}

/** The step's body: the script (collapsed), stdout, stderr and notes. */
export function PythonResult({ code, r, pending }: { code: string; r: PythonAnswer | null; pending: boolean }) {
  const lines = code.split('\n').length
  const failed = !!r && (r.exit_code !== 0 || r.timed_out)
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
            {pythonStatus(r)}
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

/** The files a run made, as chips that download each one. Shown under the step, open or not. */
export function PythonFiles({ r }: { r: PythonAnswer }) {
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const art = r.artifact
  if (!art || !/^[0-9a-f]{16}$/.test(art.id) || !r.files.length) return null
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
  return (
    <div className="agt-py-files">
      <ul aria-label="Files the script made">
        {r.files.map((f) => (
          <li key={f.path}>
            <button type="button" className="agt-py-chip" disabled={busy === f.path} onClick={() => void download(f.path)} title={`Download ${f.path}`}>
              <span className="agt-py-chip-icon" aria-hidden>
                ↓
              </span>
              <span className="agt-py-chip-name">{f.path}</span>
              <span className="agt-py-chip-size">{fileSize(f.size)}</span>
            </button>
          </li>
        ))}
      </ul>
      {error && (
        <p className="t-red agt-ask-why" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}
