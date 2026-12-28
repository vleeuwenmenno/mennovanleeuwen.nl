import { getAccount, subscribeAccount } from '../os/account'
import { HOME } from '../terminal/vfs'
import type { ArtifactDetail, ArtifactFile, ArtifactFileInput, ArtifactSummary } from './artifacts'
import { checkArtifactPath } from './artifactPaths'
import { listArtifacts, listFiles, newVersion, readFile } from './artifactsClient'

// The account's artifacts as a filesystem, mounted on ~/Artifacts (data/mounts.ts) for the
// terminal, Xed and Files, whether home is this browser's store or Seafile: the mount lies over
// whatever folder of that name home has (as a mount does on Linux), until `sudo umount ~/Artifacts`. Each artifact is a folder named after its title, showing its current
// version; `<title>@v<N>` (not listed, but there when asked for) shows version N, read-only.
//
// Artifacts are versioned, so a write never changes a version: every save, new file, rename or
// delete makes a new version on top of the current one, as everywhere else in Artifacts. Writes to
// one artifact take turns, and `commitArtifact` puts several files in one version (Xed's save).
// Folders only exist through the files in them: an empty one (mkdir) lives in this tab until a
// file goes in it.
//
// Nothing here is trusted: the server only ever answers with the signed-in account's artifacts.

export const ARTIFACTS_MOUNT = `${HOME}/Artifacts`

const emptyFolders = new Map<string, Set<string>>()
let list: ArtifactSummary[] | null = null
let listOwner: number | null = null
let listLoad: Promise<ArtifactSummary[]> | null = null
let listError = false
/** File lists by `<id>@<version>`; versions never change, so these never go stale. */
const files = new Map<string, ArtifactFile[]>()
const fileLoads = new Map<string, Promise<ArtifactFile[]>>()
const fileErrors = new Set<string>()
/** File texts by content hash. */
const texts = new Map<string, string>()
const textLoads = new Map<string, Promise<string>>()
/** One write at a time per artifact. */
const queues = new Map<string, Promise<unknown>>()

let revision = 0
const listeners = new Set<() => void>()
const emit = () => {
  revision++
  listeners.forEach((l) => l())
}
export const subscribeArtifactFs = (l: () => void) => {
  wire()
  listeners.add(l)
  return () => listeners.delete(l)
}
export const artifactFsRevision = () => revision

/** Something changed under an artifact: a new version (from here or elsewhere) or a new title. */
export type ArtifactChange = { id: string; from: string | null; to: string | null; version: number; ours: boolean }
const changeListeners = new Set<(c: ArtifactChange) => void>()
export const onArtifactChange = (l: (c: ArtifactChange) => void) => {
  changeListeners.add(l)
  return () => changeListeners.delete(l)
}

let wired = false
function wire() {
  if (wired) return
  wired = true
  subscribeAccount(() => {
    const uid = signedIn()
    if (uid === listOwner) return
    // Another account (or none): nothing of the last one's may show.
    list = null
    listOwner = uid
    listLoad = null
    listError = false
    files.clear()
    fileErrors.clear()
    texts.clear()
    emptyFolders.clear()
    emit()
  })
}

const signedIn = () => {
  const a = getAccount()
  return a.status === 'user' ? (a.user?.id ?? null) : null
}

// --- the list and folder names ---------------------------------------------------------------------

/** The artifacts, or null while they load (a load starts when asked). */
export function artifactList(): ArtifactSummary[] | null {
  wire()
  if (signedIn() === null) return []
  if (!list && !listLoad && !listError) void loadArtifactList().catch(() => {})
  return list
}

/** Loads (or with `force`, reloads) the list; emits when it changed. */
export function loadArtifactList(force = false): Promise<ArtifactSummary[]> {
  wire()
  const uid = signedIn()
  if (uid === null) return Promise.resolve([])
  if (list && !force) return Promise.resolve(list)
  if (listLoad) return listLoad
  const load = listArtifacts()
    .then((r) => {
      if (listLoad === load && signedIn() === uid) noteArtifactList(r.artifacts)
      return r.artifacts
    })
    .catch((e) => {
      if (listLoad === load && !list) {
        listError = true
        emit()
      }
      throw e
    })
    .finally(() => {
      if (listLoad === load) listLoad = null
    })
  listLoad = load
  listOwner = uid
  return load
}

/** The list as someone else fetched it (the Artifacts app): tells the mount about new versions and titles. */
export function noteArtifactList(next: ArtifactSummary[], ours = false) {
  wire()
  const before = list
  const oldNames = before ? folderNames(before) : null
  list = [...next].sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
  listError = false
  listOwner = signedIn()
  const names = folderNames(list)
  emit()
  if (!before) return
  for (const a of list) {
    const old = before.find((b) => b.id === a.id)
    const from = oldNames!.get(a.id) ?? null
    const to = names.get(a.id) ?? null
    if (old && old.currentVersion === a.currentVersion && from === to) continue
    changeListeners.forEach((l) => l({ id: a.id, from, to, version: a.currentVersion, ours }))
  }
  for (const b of before) if (!list.some((a) => a.id === b.id)) changeListeners.forEach((l) => l({ id: b.id, from: oldNames!.get(b.id) ?? null, to: null, version: 0, ours }))
}

/** One artifact changed elsewhere (a card in Agents, the Artifacts editor): reload the list if it is news. */
export function noteArtifactVersion(id: string, version: number, d?: ArtifactSummary) {
  const known = list?.find((a) => a.id === id)
  const renamed = !!d && !!known && (known.title !== d.title || known.kind !== d.kind || known.icon !== d.icon || known.iconUrl !== d.iconUrl)
  if (list && (!known || known.currentVersion < version || renamed)) void loadArtifactList(true).catch(() => {})
}

function applyDetail(d: ArtifactDetail, ours: boolean) {
  const summary: ArtifactSummary = { id: d.id, title: d.title, icon: d.icon, kind: d.kind, iconUrl: d.iconUrl, currentVersion: d.currentVersion, versions: d.versions, bytes: d.bytes, network: d.network, links: d.links, savedBytes: d.savedBytes, ...(d.git ? { git: d.git } : {}), createdAt: d.createdAt, updatedAt: d.updatedAt }
  noteArtifactList([...(list ?? []).filter((a) => a.id !== d.id), summary], ours)
}

/**
 * An artifact just made here: in the mount straight away, its index.html fetched. Answers its folder
 * (found by id, so a twin title gets its own numbered one); throws when it can't be shown yet.
 */
export async function noteNewArtifact(d: ArtifactDetail): Promise<string> {
  wire()
  // A list asked for before it was made lacks it, and would take it out again when it comes in.
  while (listLoad) await listLoad.catch(() => {})
  // Without the others its folder could get a twin's name.
  if (!list) await loadArtifactList(true)
  if (!artifactById(d.id)) applyDetail(d, true)
  const index = (await loadFiles(d.id, d.currentVersion)).find((f) => f.path === 'index.html')
  if (index) await loadArtifactText(d.id, d.currentVersion, index)
  const folder = artifactFolder(d.id)
  if (!folder) throw new Error('it is not there any more')
  return folder
}

/** A title as a folder name: no slashes, never empty or a dot name. */
const folderBase = (a: ArtifactSummary) => {
  const name = a.title.replace(/\//g, '-').replace(/[\u0000-\u001f\u007f]/g, '').trim()
  return !name || name === '.' || name === '..' ? `artifact-${a.id.slice(0, 6)}` : name
}

/** Each artifact's folder under ~/Artifacts: its title, numbered when two share one (oldest first). */
export function folderNames(of: ArtifactSummary[] | null = list): Map<string, string> {
  const out = new Map<string, string>()
  const taken = new Map<string, number>()
  for (const a of of ?? []) {
    const base = folderBase(a)
    const key = base.toLowerCase()
    const n = (taken.get(key) ?? 0) + 1
    taken.set(key, n)
    out.set(a.id, n === 1 ? base : `${base} (${n})`)
  }
  return out
}

/** A folder name back to its artifact, and the version it pins (`<name>@v3`), or null. */
export function parseFolder(name: string): { id: string; version: number | null } | null {
  const names = [...folderNames()]
  const exact = names.find(([, n]) => n === name)
  if (exact) return { id: exact[0], version: null }
  const m = /^(.*)@v(\d+)$/.exec(name)
  const pinned = m && names.find(([, n]) => n === m[1])
  return pinned ? { id: pinned[0], version: Number(m![2]) } : null
}

/** Where an artifact is in the filesystem: its folder, or `<folder>@v<N>` for a version that is not the current one. */
export function artifactFolder(id: string, version?: number | null): string | null {
  const name = folderNames().get(id)
  if (!name) return null
  const current = list?.find((a) => a.id === id)?.currentVersion
  return `${ARTIFACTS_MOUNT}/${name}${version && version !== current ? `@v${version}` : ''}`
}

export const artifactById = (id: string) => list?.find((a) => a.id === id) ?? null

/** The version a folder shows: the pinned one, or the current one. */
export const shownVersion = (id: string, version: number | null) => version ?? artifactById(id)?.currentVersion ?? null

// --- files -----------------------------------------------------------------------------------------

const key = (id: string, version: number) => `${id}@${version}`

/**
 * A version's files, or undefined until loadFiles has fetched them. Looking does not fetch: a walk
 * over / (find, Xed's folder search) must not ask for every artifact's files.
 */
export const cachedFiles = (id: string, version: number): ArtifactFile[] | undefined => files.get(key(id, version))

export function loadFiles(id: string, version: number): Promise<ArtifactFile[]> {
  const k = key(id, version)
  const hit = files.get(k)
  if (hit) return Promise.resolve(hit)
  const running = fileLoads.get(k)
  if (running) return running
  const uid = signedIn()
  const load = listFiles(id, version)
    .then((r) => {
      if (signedIn() === uid) {
        files.set(k, r.files)
        fileErrors.delete(k)
        emit()
      }
      return r.files
    })
    .catch((e) => {
      fileErrors.add(k)
      emit()
      throw e
    })
    .finally(() => fileLoads.delete(k))
  fileLoads.set(k, load)
  return load
}

/** The version's files could not be listed (it is gone, or the connection is). */
export const artifactFilesFailed = (id: string, version: number) => fileErrors.has(key(id, version))

/** What a path inside a version is: a file, a folder (made by its files, or empty and made here), or nothing. */
export function statArtifact(id: string, version: number, path: string): { file: ArtifactFile } | { dir: true } | null | undefined {
  if (!path) return { dir: true }
  const all = cachedFiles(id, version)
  if (!all) return undefined
  const file = all.find((f) => f.path === path)
  if (file) return { file }
  if (all.some((f) => f.path.startsWith(`${path}/`))) return { dir: true }
  if (version === artifactById(id)?.currentVersion && [...(emptyFolders.get(id) ?? [])].some((p) => p === path || p.startsWith(`${path}/`))) return { dir: true }
  return null
}

/** The names right inside a folder of a version: files and folders. */
export function childrenOf(id: string, version: number, dir: string): { name: string; file?: ArtifactFile }[] {
  const all = cachedFiles(id, version) ?? []
  const prefix = dir ? `${dir}/` : ''
  const out = new Map<string, ArtifactFile | undefined>()
  for (const f of all) {
    if (!f.path.startsWith(prefix)) continue
    const rest = f.path.slice(prefix.length)
    const slash = rest.indexOf('/')
    if (slash === -1) out.set(rest, f)
    else if (!out.has(rest.slice(0, slash))) out.set(rest.slice(0, slash), undefined)
  }
  if (version === artifactById(id)?.currentVersion)
    for (const p of emptyFolders.get(id) ?? []) {
      if (!p.startsWith(prefix)) continue
      const name = p.slice(prefix.length).split('/')[0]
      if (name && !out.has(name)) out.set(name, undefined)
    }
  return [...out].map(([name, file]) => ({ name, file }))
}

/** A file's text from the cache ('' when not fetched yet). */
export const cachedArtifactText = (hash: string) => texts.get(hash)
export const hasArtifactText = (hash: string) => texts.has(hash)

/** Fetches a file's text (once per content). */
export function loadArtifactText(id: string, version: number, file: ArtifactFile): Promise<string> {
  const hit = texts.get(file.hash)
  if (hit !== undefined) return Promise.resolve(hit)
  const running = textLoads.get(file.hash)
  if (running) return running
  const load = readFile(id, version, file.path)
    .then((b) => b.text())
    .then((t) => {
      texts.set(file.hash, t)
      return t
    })
    .finally(() => textLoads.delete(file.hash))
  textLoads.set(file.hash, load)
  return load
}

const TYPES: Record<string, string> = {
  svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', ico: 'image/x-icon', bmp: 'image/bmp',
  pdf: 'application/pdf', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4', mp4: 'video/mp4', webm: 'video/webm',
  html: 'text/html', htm: 'text/html', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript', json: 'application/json', txt: 'text/plain', md: 'text/markdown', zip: 'application/zip',
}

/**
 * A file's bytes, typed by its name: the API sends every file as application/octet-stream, which
 * a picture or a player can't show (an SVG least of all).
 */
export const readArtifactBlob = (id: string, version: number, path: string) =>
  readFile(id, version, path).then((b) => new Blob([b], { type: TYPES[path.split('.').pop()!.toLowerCase()] ?? 'application/octet-stream' }))

// --- writing ---------------------------------------------------------------------------------------

export type ArtifactCommit = { files?: ArtifactFileInput[]; remove?: string[]; note: string; base?: number }

/** Checks and canonicalises a path inside an artifact; throws its reason. */
export function artifactPath(raw: string): string {
  const c = checkArtifactPath(raw)
  if (!c.ok) throw new Error(c.reason)
  return c.path
}

/**
 * Makes one new version: `files` written over the current version (or `base`), `remove` taken out.
 * Writes to the same artifact take turns, so two saves never race each other.
 */
export function commitArtifact(id: string, change: ArtifactCommit): Promise<ArtifactDetail> {
  const before = queues.get(id) ?? Promise.resolve()
  const run = before.catch(() => {}).then(async () => {
    const note = change.note.length > 200 ? `${change.note.slice(0, 199)}…` : change.note
    const d = await newVersion(id, { base: change.base, files: change.files, remove: change.remove, note })
    const listed = await loadFiles(id, d.currentVersion).catch(() => null)
    // What was just written is known: no need to fetch it back.
    for (const f of change.files ?? []) {
      if (!('text' in f)) continue
      const hit = listed?.find((x) => x.path === f.path)
      if (hit) texts.set(hit.hash, f.text)
    }
    // Folders that now have files no longer need keeping.
    const kept = emptyFolders.get(id)
    if (kept && listed) for (const p of [...kept]) if (listed.some((x) => x.path.startsWith(`${p}/`))) kept.delete(p)
    applyDetail(d, true)
    return d
  })
  queues.set(id, run)
  void run.finally(() => {
    if (queues.get(id) === run) queues.delete(id)
  }).catch(() => {})
  return run
}

/** mkdir: a folder with nothing in it yet, kept in this tab until a file goes in it. */
export function addEmptyFolder(id: string, path: string) {
  const set = emptyFolders.get(id) ?? new Set<string>()
  set.add(path)
  emptyFolders.set(id, set)
  emit()
}

/** Forgets empty folders at or under `path` (rm -r, a rename); answers whether there were any. */
export function dropEmptyFolders(id: string, path: string): boolean {
  const set = emptyFolders.get(id)
  if (!set) return false
  let any = false
  for (const p of [...set])
    if (p === path || p.startsWith(`${path}/`)) {
      set.delete(p)
      any = true
    }
  if (any) emit()
  return any
}

/** Empty folders under `path`, for a rename that carries them along. */
export const emptyFoldersUnder = (id: string, path: string) => [...(emptyFolders.get(id) ?? [])].filter((p) => p === path || p.startsWith(`${path}/`))

/** Bytes as base64, for files that are not text. */
export async function blobBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}

/** For checks: drops every cache, as a sign-out would. */
export function resetArtifactFs() {
  list = null
  listLoad = null
  listError = false
  files.clear()
  fileLoads.clear()
  fileErrors.clear()
  texts.clear()
  textLoads.clear()
  emptyFolders.clear()
  queues.clear()
  emit()
}
