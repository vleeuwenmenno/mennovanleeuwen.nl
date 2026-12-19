import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { ARTIFACT_LIMITS, type ArtifactDetail, type ArtifactFile, type ArtifactFileInput } from '../data/artifacts'
import { checkArtifactPath } from '../data/artifactPaths'
import { listFiles, newVersion, readFile } from '../data/artifactsClient'
import { ask, askText, tell } from '../os/Dialogs'
import { useIsMobile } from '../os/useIsMobile'
import './ArtifactsEditor.css'

type Change = { text: string } | { base64: string }

const TEXT_EXTS = new Set(['html', 'htm', 'css', 'js', 'mjs', 'json', 'map', 'txt', 'md', 'svg', 'csv', 'glsl', 'vert', 'frag', 'obj', 'gltf', 'xml'])
const MAX_TEXT_BYTES = 1024 * 1024

const message = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong')

function formatBytes(n: number) {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1).replace(/\.0$/, '')} KB`
  return `${(n / (1024 * 1024)).toFixed(1).replace(/\.0$/, '')} MB`
}

function extOf(path: string) {
  const name = path.slice(path.lastIndexOf('/') + 1)
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
}

function isTextPath(path: string, size: number) {
  return size <= MAX_TEXT_BYTES && TEXT_EXTS.has(extOf(path))
}

function base64Size(base64: string) {
  const pad = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0
  return Math.max(0, Math.floor((base64.length * 3) / 4) - pad)
}

function changeSize(c: Change) {
  return 'text' in c ? new TextEncoder().encode(c.text).length : base64Size(c.base64)
}

function decodeBase64(base64: string) {
  try {
    const bin = atob(base64)
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    return new TextDecoder().decode(bytes)
  } catch {
    return ''
  }
}

function readBase64(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const data = typeof reader.result === 'string' ? reader.result : ''
      const comma = data.indexOf(',')
      resolve(comma === -1 ? '' : data.slice(comma + 1))
    }
    reader.onerror = () => reject(reader.error ?? new Error('Could not read file'))
    reader.readAsDataURL(file)
  })
}

type Props = { artifact: ArtifactDetail; version: number; onSaved: (next: ArtifactDetail) => void; onClose: () => void }

/** Edits the files of one artifact version: a file list, a text editor, uploads and a new version on Save. */
export function ArtifactsEditor({ artifact, version, onSaved, onClose }: Props) {
  const mobile = useIsMobile()
  const [files, setFiles] = useState<ArtifactFile[] | null>(null)
  const [loadError, setLoadError] = useState('')
  const [loadTick, setLoadTick] = useState(0)
  const [selected, setSelected] = useState<string | null>(null)
  const [changes, setChanges] = useState<Map<string, Change>>(new Map())
  const [removed, setRemoved] = useState<Set<string>>(new Set())
  const [saving, setSaving] = useState(false)
  const [text, setText] = useState<{ path: string; text: string } | null>(null)
  const [textLoading, setTextLoading] = useState(false)
  const [textError, setTextError] = useState('')
  const [textTick, setTextTick] = useState(0)
  const cache = useRef(new Map<string, string>())
  const taRef = useRef<HTMLTextAreaElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    let alive = true
    cache.current = new Map()
    setFiles(null)
    setLoadError('')
    setSelected(null)
    setChanges(new Map())
    setRemoved(new Set())
    listFiles(artifact.id, version).then(
      (r) => {
        if (!alive) return
        const sorted = [...r.files].sort((a, b) => a.path.localeCompare(b.path))
        const first = sorted.find((f) => f.path === 'index.html') ?? sorted[0]
        setFiles(sorted)
        setSelected(first?.path ?? null)
      },
      (e) => {
        if (alive) setLoadError(message(e))
      },
    )
    return () => {
      alive = false
    }
  }, [artifact.id, version, loadTick])

  useEffect(() => {
    if (selected === null || files === null) {
      setText(null)
      setTextError('')
      setTextLoading(false)
      return
    }
    const file = files.find((f) => f.path === selected)
    if (!file || changes.has(selected) || !isTextPath(file.path, file.size)) {
      setText(null)
      setTextError('')
      setTextLoading(false)
      return
    }
    const cached = cache.current.get(selected)
    if (cached !== undefined) {
      setText({ path: selected, text: cached })
      setTextError('')
      setTextLoading(false)
      return
    }
    let alive = true
    setText(null)
    setTextError('')
    setTextLoading(true)
    readFile(artifact.id, version, selected)
      .then((blob) => blob.text())
      .then(
        (loaded) => {
          if (!alive) return
          cache.current.set(selected, loaded)
          setText({ path: selected, text: loaded })
          setTextLoading(false)
        },
        (e) => {
          if (!alive) return
          setTextLoading(false)
          setTextError(message(e))
        },
      )
    return () => {
      alive = false
    }
  }, [selected, files, artifact.id, version, textTick])

  const originalPaths = useMemo(() => new Set((files ?? []).map((f) => f.path)), [files])
  const paths = useMemo(() => {
    if (files === null) return []
    const base = files.filter((f) => !removed.has(f.path)).map((f) => f.path)
    const added = [...changes.keys()].filter((p) => !originalPaths.has(p))
    return [...base, ...added].sort((a, b) => a.localeCompare(b)).map((path) => ({
      path,
      isNew: !originalPaths.has(path),
      changed: changes.has(path),
    }))
  }, [files, removed, changes, originalPaths])

  const original = selected !== null && files !== null ? files.find((f) => f.path === selected) : undefined
  const change = selected !== null ? changes.get(selected) : undefined
  const originalText = text && text.path === selected ? text.text : null
  const binary = selected !== null && original !== undefined && !change && !isTextPath(original.path, original.size)
  const uploadedBinary = selected !== null && change !== undefined && !('text' in change) && !isTextPath(selected, changeSize(change))
  const fileSize = binary ? (original?.size ?? 0) : uploadedBinary ? changeSize(change!) : 0
  const currentText = change
    ? 'text' in change
      ? change.text
      : uploadedBinary
        ? null
        : decodeBase64(change.base64)
    : originalText
  const dirty = changes.size > 0 || removed.size > 0

  const editText = (value: string) => {
    if (selected === null) return
    setChanges((prev) => {
      const next = new Map(prev)
      next.set(selected, { text: value })
      return next
    })
  }

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== 'Tab' || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
    e.preventDefault()
    const ta = e.currentTarget
    const start = ta.selectionStart
    const end = ta.selectionEnd
    const value = ta.value
    editText(value.slice(0, start) + '  ' + value.slice(end))
    requestAnimationFrame(() => {
      const el = taRef.current
      if (el) el.selectionStart = el.selectionEnd = start + 2
    })
  }

  const addFile = async () => {
    const existing = new Set(paths.map((p) => p.path.toLowerCase()))
    const raw = await askText({
      title: 'New file',
      label: 'File path',
      placeholder: 'assets/app.js',
      confirm: 'Create',
      validate: (value) => {
        const check = checkArtifactPath(value)
        if (!check.ok) return check.reason
        return existing.has(check.path.toLowerCase()) ? 'A file with that path already exists.' : null
      },
    })
    if (raw === null) return
    const check = checkArtifactPath(raw)
    if (!check.ok) return
    const path = check.path
    setChanges((prev) => new Map(prev).set(path, { text: '' }))
    setRemoved((prev) => {
      if (!prev.has(path)) return prev
      const next = new Set(prev)
      next.delete(path)
      return next
    })
    setSelected(path)
  }

  const upload = async (picked: File[]) => {
    if (picked.length === 0) return
    const nextChanges = new Map(changes)
    const nextRemoved = new Set(removed)
    let problem = ''
    let last = ''
    for (const file of picked) {
      const check = checkArtifactPath(file.name)
      if (!check.ok) {
        problem = problem || `${file.name}: ${check.reason}`
        continue
      }
      const path = check.path
      try {
        const base64 = await readBase64(file)
        nextChanges.set(path, { base64 })
        nextRemoved.delete(path)
        last = path
      } catch {
        problem = problem || `Could not read ${file.name}`
      }
    }
    setChanges(nextChanges)
    setRemoved(nextRemoved)
    if (last) setSelected(last)
    if (problem) await tell({ title: 'Could not add file', body: problem })
  }

  const deleteSelected = async () => {
    if (selected === null) return
    if (selected === 'index.html') {
      await tell({ title: 'Cannot delete index.html', body: 'Every artifact needs an index.html at the root.' })
      return
    }
    const ok = await ask({
      title: `Delete ${selected}?`,
      body: 'It is removed from the new version when you save.',
      confirm: 'Delete file',
      danger: true,
    })
    if (!ok) return
    const nextChanges = new Map(changes)
    nextChanges.delete(selected)
    const nextRemoved = new Set(removed)
    if (originalPaths.has(selected)) nextRemoved.add(selected)
    setChanges(nextChanges)
    setRemoved(nextRemoved)
    const remaining = paths.map((p) => p.path).filter((p) => p !== selected)
    const index = paths.findIndex((p) => p.path === selected)
    setSelected(remaining[Math.min(index, remaining.length - 1)] ?? null)
  }

  const save = async () => {
    if (!dirty || saving) return
    const note = await askText({
      title: 'Save new version',
      label: 'Version note (optional)',
      confirm: 'Save',
      validate: (value) => (value.length > ARTIFACT_LIMITS.noteChars ? `Use at most ${ARTIFACT_LIMITS.noteChars} characters.` : null),
    })
    if (note === null) return
    const inputs: ArtifactFileInput[] = [...changes].map(([path, c]) =>
      'text' in c ? { path, text: c.text } : { path, base64: c.base64 },
    )
    setSaving(true)
    try {
      const next = await newVersion(artifact.id, { base: version, files: inputs, remove: [...removed], note })
      onSaved(next)
    } catch (e) {
      await tell({ title: 'Could not save', body: message(e) })
    } finally {
      setSaving(false)
    }
  }

  const close = async () => {
    if (dirty) {
      const ok = await ask({
        title: 'Discard changes?',
        body: 'Your edits are not saved yet.',
        confirm: 'Discard changes',
        danger: false,
      })
      if (!ok) return
    }
    onClose()
  }

  const rootClass = `art-editor${mobile ? ' is-mobile' : ''}`

  if (loadError)
    return (
      <div className={rootClass}>
        <div className="art-ed-state">
          <p className="art-error" role="alert">
            {loadError}
          </p>
          <div className="art-ed-row">
            <button type="button" className="art-btn" onClick={() => setLoadTick((n) => n + 1)}>
              Retry
            </button>
            <button type="button" className="art-btn" onClick={onClose}>
              Close
            </button>
          </div>
        </div>
      </div>
    )

  if (files === null)
    return (
      <div className={rootClass}>
        <div className="art-ed-state muted">Loading…</div>
      </div>
    )

  return (
    <div className={rootClass}>
      <div className="art-ed-bar">
        <button type="button" className="art-btn" disabled={saving} onClick={() => void addFile()}>
          New file
        </button>
        <button type="button" className="art-btn" disabled={saving} onClick={() => fileRef.current?.click()}>
          Upload
        </button>
        <input
          ref={fileRef}
          className="art-ed-input"
          type="file"
          multiple
          onChange={(e) => {
            // Copied before the field is cleared, which empties its file list.
            const list = Array.from(e.target.files ?? [])
            e.target.value = ''
            void upload(list)
          }}
        />
        <button type="button" className="art-btn art-danger" disabled={saving || selected === null} onClick={() => void deleteSelected()}>
          Delete file
        </button>
        <span className="art-ed-spacer" />
        <button type="button" className="art-btn" disabled={saving || !dirty} onClick={() => void save()}>
          {saving ? 'Saving…' : 'Save'}
        </button>
        <button type="button" className="art-btn" disabled={saving} onClick={() => void close()}>
          Close
        </button>
      </div>
      <div className="art-ed-body">
        <select
          className="art-ed-select"
          aria-label="File"
          value={selected ?? ''}
          onChange={(e) => setSelected(e.target.value || null)}
        >
          {paths.map((p) => (
            <option key={p.path} value={p.path}>
              {p.path}
              {p.isNew ? ' · new' : p.changed ? ' · changed' : ''}
            </option>
          ))}
        </select>
        <nav className="art-ed-files" aria-label="Files">
          {paths.map((p) => (
            <button
              key={p.path}
              type="button"
              aria-current={selected === p.path ? 'true' : undefined}
              className={`art-ed-item${selected === p.path ? ' is-selected' : ''}`}
              onClick={() => setSelected(p.path)}
            >
              <span className="art-ed-path" title={p.path}>
                {p.path}
              </span>
              {p.isNew ? (
                <span className="art-ed-new">new</span>
              ) : p.changed ? (
                <span className="art-ed-dot" title="changed" aria-label="changed" />
              ) : null}
            </button>
          ))}
        </nav>
        <div className="art-ed-pane">
          {selected === null ? (
            <div className="art-ed-state muted">No files.</div>
          ) : binary || uploadedBinary ? (
            <div className="art-ed-state muted">Binary file · {formatBytes(fileSize)}</div>
          ) : textError && !change ? (
            <div className="art-ed-state">
              <p className="art-error" role="alert">
                {textError}
              </p>
              <div className="art-ed-row">
                <button type="button" className="art-btn" onClick={() => setTextTick((n) => n + 1)}>
                  Retry
                </button>
              </div>
            </div>
          ) : textLoading || currentText === null ? (
            <div className="art-ed-state muted">Loading…</div>
          ) : (
            <textarea
              ref={taRef}
              className="art-ed-text"
              aria-label="File content"
              spellCheck={false}
              wrap="off"
              value={currentText}
              onChange={(e) => editText(e.target.value)}
              onKeyDown={onKeyDown}
            />
          )}
        </div>
      </div>
    </div>
  )
}
