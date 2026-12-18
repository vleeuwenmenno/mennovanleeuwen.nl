import { Fragment, useCallback, useEffect, useState, type ReactNode } from 'react'
import { addMemory, deleteMemory, listMemories, listProjects, updateMemory, type Memory, type Project } from '../data/agents'
import { readObservation } from '../data/imageObservations'
import { linkAt, linkMenu, openContextMenu, selectionIn, tidyMenu, type MenuItem } from '../os/ContextMenu'
import { Select } from '../os/Select'
import { Icon } from './agentsSidebar/bits'
import { ObservationLine, ObservationsDialog } from './AgentsObservations'

// What the agent remembers: the user's memory or a project's, as a tree of categories. Shown as
// Settings → Agents → Memory (AgentsSettings.tsx), in the Agents window, on the Agents page and in
// the Settings app alike.

const copy = (text: string) => void navigator.clipboard?.writeText(text).catch(() => {})
/** Settings → Agents → Memory: the memory view, with the projects to choose from. */
export function MemorySettings({ scope, onScope }: { scope: number | null; onScope: (scope: number | null) => void }) {
  const [projects, setProjects] = useState<Project[]>([])
  useEffect(() => void listProjects().then(setProjects, () => {}), [])
  return <MemoryView scope={scope} projects={projects} onScope={onScope} />
}

/** A right-click's link and selected-text items. */
const textItems = (root: Element, target: Element): MenuItem[] => {
  const href = linkAt(target)
  const sel = selectionIn(root)
  return tidyMenu([...(href ? linkMenu(href) : []), { separator: true }, ...(sel ? [{ label: 'Copy', shortcut: 'Ctrl C', onSelect: () => copy(sel) }] : [])])
}

/** A category path's tree: "People/Friends" sits under "People". */
type CatNode = { name: string; path: string; items: Memory[]; children: CatNode[] }
function catTree(list: Memory[]): CatNode {
  const root: CatNode = { name: '', path: '', items: [], children: [] }
  for (const m of list) {
    let node = root
    for (const part of m.category ? m.category.split('/') : []) {
      const path = node.path ? `${node.path}/${part}` : part
      let next = node.children.find((c) => c.name === part)
      if (!next) node.children.push((next = { name: part, path, items: [], children: [] }))
      node = next
    }
    node.items.push(m)
  }
  const sort = (n: CatNode) => {
    n.children.sort((a, b) => a.name.localeCompare(b.name))
    n.children.forEach(sort)
  }
  sort(root)
  return root
}
const countIn = (n: CatNode): number => n.items.length + n.children.reduce((s, c) => s + countIn(c), 0)

/**
 * The memory, in the main pane: the user's or one project's, as a tree of categories. Memories can
 * be added, edited (text, category, which memory they belong to) and forgotten.
 */
export function MemoryView({ scope, projects, onScope }: { scope: number | null; projects: Project[]; onScope: (scope: number | null) => void }) {
  const [items, setItems] = useState<Memory[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [q, setQ] = useState('')
  const [editing, setEditing] = useState<number | 'new' | null>(null)
  const [observations, setObservations] = useState(false)
  const load = useCallback(() => listMemories().then(setItems, (e: Error) => setError(e.message)), [])
  useEffect(() => void load(), [load])
  const project = projects.find((p) => p.id === scope) ?? null
  const query = q.trim().toLowerCase()
  const mine = (items ?? []).filter((m) => m.projectId === scope)
  const list = mine.filter((m) => !query || `${m.category} ${m.text}`.toLowerCase().includes(query))
  const tree = catTree(list)
  const categories = [...new Set((items ?? []).map((m) => m.category).filter(Boolean))].sort()
  const count = (s: number | null) => (items ?? []).filter((m) => m.projectId === s).length
  const scopeValue = scope === null ? 'user' : `p${scope}`
  const save = async (m: Memory | null, input: { text: string; category: string; projectId: number | null }) => {
    try {
      if (m) await updateMemory(m.id, input)
      else await addMemory(input)
      setEditing(null)
      await load()
    } catch (e) {
      setError((e as Error).message)
    }
  }
  const forget = (m: Memory) => void deleteMemory(m.id).then(load, () => {})
  // Image observations show as fields, not their stored text; profile memories name the profiles.
  const profileNames = new Map((items ?? []).flatMap((m) => { const name = m.imageProfile && /^Image profile · (.+?) · (?:user|suggestion)\n/.exec(m.text)?.[1]; return name ? [[m.id, name] as const] : [] }))
  const observation = (m: Memory) => readObservation({ id: m.id, threadId: m.threadId, createdAt: m.createdAt, updatedAt: m.updatedAt }, m.text)
  const learnings = list.filter((m) => m.imageLearning).length
  const itemMenu = (e: React.MouseEvent, m: Memory) =>
    !e.shiftKey &&
    openContextMenu(
      e,
      tidyMenu([
        ...textItems(e.currentTarget, e.target as Element),
        { separator: true },
        { label: 'Edit…', disabled: m.imageLearning || m.imageProfile, onSelect: () => setEditing(m.id) },
        { label: 'Copy', onSelect: () => copy(m.text) },
        {
          label: 'Move to',
          disabled: m.imageLearning || m.imageProfile,
          submenu: [
            { label: 'You (user memory)', checked: m.projectId === null, onSelect: () => void save(m, { text: m.text, category: m.category, projectId: null }) },
            ...projects.map((p) => ({ label: p.name, checked: m.projectId === p.id, onSelect: () => void save(m, { text: m.text, category: m.category, projectId: p.id }) })),
          ],
        },
        { separator: true },
        { label: 'Forget', danger: true, onSelect: () => forget(m) },
      ]),
    )

  const node = (n: CatNode, depth: number): ReactNode => (
    <Fragment key={n.path || 'root'}>
      {n.items.map((m) =>
        editing === m.id ? (
          <MemoryForm key={m.id} memory={m} scope={m.projectId} projects={projects} categories={categories} onSave={(input) => void save(m, input)} onCancel={() => setEditing(null)} />
        ) : (
          <div key={m.id} className="agt-mem" onContextMenu={(e) => itemMenu(e, m)} onDoubleClick={() => { if (!m.imageLearning && !m.imageProfile) setEditing(m.id) }}>
            {m.imageLearning ? (
              <div className="agt-mem-text">
                {(() => {
                  const o = observation(m)
                  return <ObservationLine o={o} profile={o.profileId === null ? 'No profile' : profileNames.get(o.profileId) ?? `Profile ${o.profileId}`} />
                })()}
              </div>
            ) : (
              <span className="agt-mem-text">{m.text}</span>
            )}
            <span className="agt-mem-actions">
              <button className="agt-icon agt-mini" disabled={m.imageLearning || m.imageProfile} onClick={() => setEditing(m.id)} title={m.imageLearning || m.imageProfile ? 'Structured image memory: edit profiles in Images; revise observations with image learning tools' : 'Edit'} aria-label="Edit">
                <Icon name="edit" size={13} />
              </button>
              <button className="agt-icon agt-mini" onClick={() => forget(m)} title="Forget" aria-label="Forget">
                <Icon name="close" size={13} />
              </button>
            </span>
          </div>
        ),
      )}
      {n.children.map((c) => (
        <details key={c.path} className="agt-cat" open={depth < 1 || !!query}>
          <summary>
            <span className="agt-chev">
              <Icon name="chevron" size={12} />
            </span>
            {c.name} <span className="muted">{countIn(c)}</span>
          </summary>
          <div className="agt-cat-body">
            {c.path === 'Images/Learnings' && (
              <button type="button" className="btn btn-small agt-mem-obs-open" onClick={() => setObservations(true)}>
                Overview with filters and profiles…
              </button>
            )}
            {node(c, depth + 1)}
          </div>
        </details>
      ))}
    </Fragment>
  )

  return (
    <>
      <div className="agt-mem-bar">
        <span className="agt-mem-whose">{project ? `${project.name}: memory` : 'Your memory'}</span>
        <Select
          value={scopeValue}
          onChange={(v) => onScope(v === 'user' ? null : Number(String(v).slice(1)))}
          aria-label="Whose memory"
          options={[{ value: 'user', label: 'You', note: String(count(null)) }, ...projects.map((p) => ({ value: `p${p.id}`, label: p.name, note: String(count(p.id)) }))]}
        />
        <button className="btn btn-small btn-primary" onClick={() => setEditing('new')}>
          <Icon name="plus" size={13} /> Add
        </button>
      </div>
      <div className="agt-memory-view">
        <p className="muted agt-mem-help">
          {project
            ? `Facts that only matter to ${project.name}. Threads in this project read them, next to what the agent knows about you.`
            : 'What the agent knows about you. Image profiles and observations are retrieved only for image tasks; edit profiles in Images, or forget them here. The Images/Learnings marker identifies cautious image observations, not proven facts or rankings. Other memories follow every thread.'}
        </p>
        <label className="agt-search agt-mem-search">
          <Icon name="search" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search memory" aria-label="Search memory" spellCheck={false} />
        </label>
        {editing === 'new' && <MemoryForm scope={scope} projects={projects} categories={categories} onSave={(input) => void save(null, input)} onCancel={() => setEditing(null)} />}
        {items && !mine.length && editing !== 'new' && <p className="muted">{project ? `Nothing remembered about ${project.name} yet.` : 'Nothing remembered yet. Ask the agent to remember something, or add it here.'}</p>}
        {items && mine.length > 0 && !list.length && <p className="muted">Nothing matches.</p>}
        {query && learnings > 0 && (
          <p className="muted agt-mem-obs-hint">
            {learnings === list.length ? `All ${learnings} matches are image observations.` : `${learnings} of ${list.length} matches are image observations.`}{' '}
            <button type="button" className="btn btn-small" onClick={() => setObservations(true)}>
              Open the overview
            </button>
          </p>
        )}
        <div className="agt-mem-tree">{node(tree, 0)}</div>
        {error && <p className="t-red copyable">{error}</p>}
      </div>
      {observations && <ObservationsDialog onClose={() => setObservations(false)} onChanged={() => void load()} />}
    </>
  )
}

/** Adding or editing one memory: its text, category path and whose memory it is. */
function MemoryForm({ memory, scope, projects, categories, onSave, onCancel }: { memory?: Memory; scope: number | null; projects: Project[]; categories: string[]; onSave: (input: { text: string; category: string; projectId: number | null }) => void; onCancel: () => void }) {
  const [text, setText] = useState(memory?.text ?? '')
  const [category, setCategory] = useState(memory?.category ?? '')
  const [whose, setWhose] = useState<string>(scope === null ? 'user' : `p${scope}`)
  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    if (text.trim()) onSave({ text: text.trim(), category, projectId: whose === 'user' ? null : Number(whose.slice(1)) })
  }
  const close = categories.filter((c) => c.toLowerCase().startsWith(category.toLowerCase()) && c !== category).slice(0, 6)
  return (
    <form className="agt-mem-form" onSubmit={submit} onKeyDown={(e) => e.key === 'Escape' && onCancel()}>
      <textarea value={text} onChange={(e) => setText(e.target.value)} placeholder="One fact, in a sentence" rows={2} autoFocus aria-label="Memory" />
      <div className="agt-mem-form-row">
        <input value={category} onChange={(e) => setCategory(e.target.value)} placeholder="Category, like People/Friends" aria-label="Category" spellCheck={false} />
        <Select value={whose} onChange={(v) => setWhose(String(v))} aria-label="Whose memory" options={[{ value: 'user', label: 'You' }, ...projects.map((p) => ({ value: `p${p.id}`, label: p.name }))]} />
        <button type="button" className="btn btn-small" onClick={onCancel}>
          Cancel
        </button>
        <button className="btn btn-small btn-primary" disabled={!text.trim()}>
          Save
        </button>
      </div>
      {category && close.length > 0 && (
        <div className="agt-mem-cats">
          {close.map((c) => (
            <button type="button" key={c} onClick={() => setCategory(c)}>
              {c}
            </button>
          ))}
        </div>
      )}
    </form>
  )
}

