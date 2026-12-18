import { useCallback, useEffect, useState } from 'react'
import { deleteThread, listProjects, listThreads, threadMatches, updateThread, type Project, type Thread } from '../data/agents'
import { dropDraft } from '../data/agentDrafts'
import { ask } from '../os/Dialogs'
import { useWM } from '../os/wm'
import { Icon, shortWhen } from './agentsSidebar/bits'

// Archived threads (Settings → Agents → Archived): out of the sidebar's way, kept until deleted.
// Each one can be opened, moved back to the threads, or deleted for good. Shown wherever the
// Agents settings are: the Agents window, the Agents page and the Settings app.

/** Said on window when a thread was archived, moved back or deleted from here, so an open Agents app reloads its list. */
export const THREADS_CHANGED = 'mvlos:agents-threads-changed'
const changed = () => window.dispatchEvent(new CustomEvent(THREADS_CHANGED))

export function ArchivedSettings() {
  const wm = useWM()
  const [threads, setThreads] = useState<Thread[] | null>(null)
  const [projects, setProjects] = useState<Project[]>([])
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const load = useCallback(() => {
    listThreads(true).then(
      (list) => (setThreads(list.filter((t) => t.archived).sort((a, b) => b.updatedAt - a.updatedAt)), setError(null)),
      (e: Error) => setError(e.message),
    )
    listProjects().then(setProjects, () => {})
  }, [])
  useEffect(() => {
    load()
    window.addEventListener(THREADS_CHANGED, load)
    return () => window.removeEventListener(THREADS_CHANGED, load)
  }, [load])
  const query = q.trim().toLowerCase()
  const shown = (threads ?? []).filter((t) => threadMatches(t, query))
  const act = async (t: Thread, run: () => Promise<unknown>) => {
    setBusy(t.id)
    setError(null)
    try {
      await run()
      changed()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }
  const restore = (t: Thread) => void act(t, () => updateThread(t.id, { archived: false }))
  const remove = async (t: Thread) => {
    if (!(await ask({ title: `Delete “${t.title}”?`, body: 'The thread and everything in it is gone for good.', confirm: 'Delete', danger: true }))) return
    await act(t, async () => {
      await deleteThread(t.id)
      dropDraft(t.id)
    })
  }
  const open = (t: Thread) => wm.open('agents', { thread: t.id, t: String(Date.now()) })
  const projectName = (t: Thread) => (t.projectId === null ? null : (projects.find((p) => p.id === t.projectId)?.name ?? null))

  return (
    <>
      {(threads?.length ?? 0) > 0 && (
        <label className="agt-search agt-arch-search">
          <Icon name="search" />
          <input value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && q && (e.stopPropagation(), setQ(''))} placeholder="Search archived" aria-label="Search archived threads" spellCheck={false} />
        </label>
      )}
      {threads === null && !error && <p className="muted">Loading…</p>}
      {threads?.length === 0 && <p className="muted">Nothing archived. Archive a thread from its menu to keep it out of the sidebar.</p>}
      {threads && threads.length > 0 && !shown.length && <p className="muted">Nothing matches.</p>}
      {shown.length > 0 && (
        <ul className="set-list agt-arch">
          {shown.map((t) => {
            const project = projectName(t)
            return (
              <li key={t.id} className="set-row agt-arch-row">
                <button type="button" className="agt-arch-open" onClick={() => open(t)} title="Open this thread">
                  <strong>{t.title}</strong>
                  <span className="muted">
                    {shortWhen(t.updatedAt)}
                    {project ? ` · ${project}` : ''}
                  </span>
                </button>
                <span className="agt-arch-actions">
                  <button type="button" className="btn btn-small" disabled={busy === t.id} onClick={() => restore(t)} title="Move it back to the threads">
                    Restore
                  </button>
                  <button type="button" className="btn btn-small btn-danger" disabled={busy === t.id} onClick={() => void remove(t)} aria-label={`Delete “${t.title}”`}>
                    Delete
                  </button>
                </span>
              </li>
            )
          })}
        </ul>
      )}
      {error && <p className="t-red copyable">{error}</p>}
    </>
  )
}
