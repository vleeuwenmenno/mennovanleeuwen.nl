import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { HANDLE } from '../os/identity'
import { restoreIcons, useDesktop } from '../os/desktopStore'
import { DESKTOP_ICONS } from '../os/Desktop'
import { openContextMenu, type MenuItem } from '../os/ContextMenu'
import { openLink } from '../data/links'
import { useWM, type AppId, type WinState } from '../os/wm'
import { formatSize, HOME, KIND_LABEL, kindOfName, lookup, prettyPath, resolvePath, stat, walk, type FileKind, type Node } from '../terminal/vfs'
import { createFile, getClipboard, getLibrary, isInside, openSeafile, setClipboard, useClipboard, isSf, libraryName, lock, parseSf, refreshDirs, SF, sfPath, unlock, useDir, useLibraries, useSeafileHome, useSeafilePrefs, setSeafilePrefs, setPlace, PLACES, shareLink, seafileWebUrl, loadLibraries, useUnlocks, type Library, type PlaceId } from '../data/seafile'
import { pickFolder } from '../os/FolderPicker'
import { useBackButton } from '../os/backButton'
import { SeafileTrash } from './SeafileTrash'
import { ask } from '../os/Dialogs'
import { useAccount } from '../os/account'
import { MEDIA_APP, thumbOf, useBrowserUrl } from '../data/media'
import { pickAndUpload } from '../data/uploads'
import { addBookmark, useSidebar } from '../data/filesSidebar'
import { FILES_SORTS, FILES_ZOOM_MAX, FILES_ZOOM_MIN, filesPrefs, type FilesPrefs, type FilesSort, type FilesView } from '../data/appPrefs'
import { FilesSidebar, type SideSection } from './FilesSidebar'
import { isArtifactsType, libraryNames, mounts, posixOf, useMounts, whereIs } from '../data/mounts'
import { lookup as fsLookup, prepareArtifactPath, walk as fsWalk } from '../terminal/fs'
import { ARTIFACTS_MOUNT } from '../data/artifactfs'
import { browserMountPoint } from '../data/mounts'
import { cvMode } from '../os/cvMode'
import { browserBytes, useBrowserFiles } from '../data/browserfs'
import { artifactPlace, artifactRefusal, browserPathOf, canChange, canWriteFolder, deleteNoteFor, importFileOf, inBrowser, downloadFile, makeFile, makeFolder, removePaths, renamePath, transferPaths } from '../data/fileOps'
import { isArchive } from '../data/archive'
import { besideArchive, extract } from '../data/extract'
import { dropInTrash, dropIntoFolder, downloadUrl, folderOp, prepareDownload, trashOp, undoLastMove } from '../data/fileDrop'
import { launch, launcherAt, launcherImage, renameLauncherFile, useLauncherFiles, type Launcher } from '../data/launchers'
import { isLauncherName } from '../data/launcherFiles'
import { isIcsName, isVcfName, openImport, pimAppFor } from '../data/pimFiles'
import { holdToDrag, startNativeDrag, useDropTarget, type DragItem, type DropTarget } from '../os/dnd'
import { useEdgeSwipe } from '../os/useEdgeSwipe'
import { useMediaQuery } from '../os/useMediaQuery'
import { SecretInput } from '../os/SecretInput'
import { VideoThumb } from '../os/VideoThumb'
import { FilesPreview, PREVIEW_DEFAULT, PREVIEW_MAX, PREVIEW_MIN } from './FilesPreview'
import { toUi, uiRect, uiScale } from '../os/uiScale'

/** Quotes a path for a command line in the terminal. */
const shq = (s: string) => (/^[\w@%+=:,./~-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`)

// A file manager in the style of Omafile (the Omarchy file manager Menno contributes to), browsing
// the same filesystem the terminal uses and, for the signed-in user, Seafile: every library under
// Libraries, and the primary one as home when that is switched on in Settings
// (seafile://<library>/<path>, see src/data/seafile.ts). Without Seafile as home, ~ is kept in
// this browser (src/data/browserfs.ts): writable, and said to be only here wherever it shows.

// View, zoom, sorting, hidden files and the sidebar are the same in every folder and every Files
// window, and in Settings → Apps → Files (src/data/appPrefs.ts).
type View = FilesView
type Sort = FilesSort
type Prefs = FilesPrefs
const RECENT = 'recent://'
const TRASH = 'trash://'

// Files opened from any Files window during this visit, newest first.
const recent: Item[] = []
const remember = (item: Item) => {
  const i = recent.findIndex((r) => r.path === item.path)
  if (i >= 0) recent.splice(i, 1)
  recent.unshift(item)
  recent.length = Math.min(recent.length, 30)
}

const JOKE_TRASH = ['kubernetes-for-my-blog.yaml', 'salt-states-v1/', 'electron-spotify-config.json', 'TODO-final-FINAL-v3.md', 'works-on-my-machine.iso']

type Item = {
  path: string
  name: string
  node: Node | null
  kind: FileKind
  size: number
  mtime: number
  trash?: 'desktop' | 'joke'
  desktopId?: string
  /** A file or folder in Seafile (node is null), or a library at the top of Seafile */
  sf?: { repo: string; p: string; library?: Library }
  /** Its path in the filesystem as reached from here (/mnt/seafile/My Library rather than ~) */
  posix?: string
}


/** The folder above, for Seafile paths too (a library's parent is the list of libraries). */
function parentOf(path: string): string {
  const at = parseSf(path)
  if (at) return path === SF ? SF : at.p === '/' ? SF : sfPath(at.repo, at.p.split('/').slice(0, -1).join('/') || '/')
  return path.split('/').slice(0, -1).join('/') || '/'
}

const SPECIAL_EMBLEMS: Record<string, string> = {
  [HOME]: 'home',
  [`${HOME}/Desktop`]: 'desktop',
  [`${HOME}/Documents`]: 'documents',
  [`${HOME}/Downloads`]: 'downloads',
  [`${HOME}/Music`]: 'music',
  [`${HOME}/Pictures`]: 'pictures',
  [`${HOME}/Videos`]: 'videos',
  [`${HOME}/games`]: 'games',
  [`${HOME}/projects`]: 'code',
  [`${HOME}/contributions`]: 'code',
}

// --- icons ------------------------------------------------------------------------------------

const EMBLEM_PATHS: Record<string, ReactNode> = {
  home: <path d="M24 26.5l8-6.5 8 6.5V35h-5v-5h-6v5h-5z" />,
  desktop: <path d="M24 23h16v10H24zM29 36h6" />,
  documents: <path d="M27 21h8l3 3v12H27zM30 28h6M30 31h6" />,
  downloads: <path d="M32 21v11M27.5 27.5L32 32l4.5-4.5M26 36h12" />,
  music: <path d="M29 34.5a2.5 2.5 0 1 1-2.5-2.5H29V22l9-2v12.5a2.5 2.5 0 1 1-2.5-2.5H38" />,
  pictures: <path d="M24 22h16v14H24zM24 33l5-5 4 4 2-2 5 5" />,
  videos: <path d="M24 23h16v12H24zM30 26v6l5-3z" />,
  games: <path d="M26 25h12a4 4 0 0 1 4 4 3 3 0 0 1-5.5 1.7L35 29h-6l-1.5 1.7A3 3 0 0 1 22 29a4 4 0 0 1 4-4zM27 27v3M25.5 28.5h3" />,
  code: <path d="M28 24l-5 5 5 5M36 24l5 5-5 5" />,
  lock: <path d="M27 28h10v8H27zM29 28v-3a3 3 0 0 1 6 0v3" />,
}

export function FolderIcon({ size, emblem }: { size: number; emblem?: string }) {
  return (
    <svg viewBox="0 0 64 56" width={size} height={size * 0.875} className="fm-folder" aria-hidden>
      <path d="M4 10a4 4 0 0 1 4-4h14l6 6h28a4 4 0 0 1 4 4v4H4z" fill="var(--accent)" opacity="0.7" />
      <rect x="4" y="14" width="56" height="38" rx="4" fill="var(--accent)" />
      {emblem && (
        <g fill="none" stroke="var(--on-accent)" strokeOpacity="0.6" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" transform="translate(0 2)">
          {EMBLEM_PATHS[emblem]}
        </g>
      )}
    </svg>
  )
}

const KIND_COLOR: Partial<Record<FileKind, string>> = { markdown: 'var(--blue)', text: 'var(--muted)', link: 'var(--cyan)', game: 'var(--green)', audio: 'var(--magenta)', video: 'var(--red)', disc: 'var(--orange)', archive: 'var(--yellow)', package: 'var(--green)', pdf: 'var(--red)', document: 'var(--blue)' }

/** Office files in their own program's colour: spreadsheets green, presentations orange, documents blue. */
const EXT_COLOR: Record<string, string> = {
  xlsx: 'var(--green)', xls: 'var(--green)', xlsm: 'var(--green)', ods: 'var(--green)', csv: 'var(--green)', numbers: 'var(--green)',
  pptx: 'var(--orange)', ppt: 'var(--orange)', ppsx: 'var(--orange)', odp: 'var(--orange)', key: 'var(--orange)',
  docx: 'var(--blue)', doc: 'var(--blue)', odt: 'var(--blue)', rtf: 'var(--blue)', pages: 'var(--blue)',
}

export function FileIcon({ size, kind, name }: { size: number; kind: FileKind; name: string }) {
  const ext = name.includes('.') ? name.split('.').pop()!.slice(0, 4).toUpperCase() : 'TXT'
  const color = EXT_COLOR[ext.toLowerCase()] ?? KIND_COLOR[kind] ?? 'var(--muted)'
  return (
    <svg viewBox="0 0 48 60" width={size * 0.8} height={size} className="fm-file" aria-hidden>
      <path d="M6 2h26l12 12v42a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z" fill="var(--bg-light)" stroke="color-mix(in srgb, var(--fg) 30%, transparent)" strokeWidth="1.5" />
      <path d="M32 2v10a2 2 0 0 0 2 2h10" fill="none" stroke="color-mix(in srgb, var(--fg) 30%, transparent)" strokeWidth="1.5" />
      <rect x="4" y="38" width="40" height="12" fill={color} />
      <text x="24" y="47.5" textAnchor="middle" fontSize="9" fontWeight="700" fontFamily="JetBrains Mono, monospace" fill="#fff">
        {ext}
      </text>
    </svg>
  )
}

function Thumb({ item, size, gallery = false, emblem, launcher }: { item: Item; size: number; gallery?: boolean; emblem?: string; launcher?: Launcher | null }) {
  const [broken, setBroken] = useState(false)
  // Pictures kept in this browser show themselves (a blob: address).
  // So do an artifact's (~/Artifacts).
  const stored = useBrowserUrl(item.kind === 'image' && !item.sf && item.node?.type === 'file' && (item.node.browser || item.node.artifact) ? item.path : null)
  // Seafile's pictures come as its thumbnails (not for encrypted libraries: those fall back to the icon).
  const src = useMemo(
    () =>
      item.kind !== 'image'
        ? null
        : item.sf
          ? size >= 40
            ? thumbOf(item.path, gallery ? 512 : 256)
            : null
          : item.node?.type === 'file'
            ? item.node.browser || item.node.artifact
              ? stored.url
              : `data:image/svg+xml;charset=utf-8,${encodeURIComponent(item.node.content())}`
            : null,
    [item, size >= 40, gallery, stored.url],
  )
  // A launcher shows as itself: its emoji, its picture or its site's icon.
  if (launcher) {
    const img = launcher.glyph ? null : launcherImage(launcher)
    return img && !broken ? (
      <img className="fm-launcher-img" src={img} alt="" draggable={false} onError={() => setBroken(true)} style={{ width: size, height: size }} />
    ) : (
      <span className="fm-launcher-glyph" style={{ fontSize: Math.round(size * 0.8) }}>
        {launcher.glyph ?? (launcher.app ? '▦' : '🔗')}
      </span>
    )
  }
  // Videos in Seafile or kept in this browser show a frame from themselves, made in this browser
  // (src/data/videoThumbs.ts); the icon while that is made, or when it cannot be.
  if (item.kind === 'video' && !item.trash && (item.sf || (item.node?.type === 'file' && item.node.browser)))
    return (
      <VideoThumb
        path={item.path}
        version={`${item.mtime}-${item.size}`}
        size={item.size}
        badge={size >= 36}
        className={gallery ? 'is-gallery' : ''}
        imgClassName="fm-thumb is-photo"
        style={gallery ? undefined : { width: Math.round(size * 1.35), height: size }}
        fallback={<FileIcon size={size} kind={item.kind} name={item.name} />}
      />
    )
  // An explicit box: SVGs with only a viewBox have no dependable intrinsic size.
  if (src && !broken)
    return <img className={`fm-thumb ${item.sf ? 'is-photo' : ''}`} src={src} alt="" loading="lazy" onError={() => setBroken(true)} style={gallery ? undefined : { width: Math.round(size * 1.35), height: size }} draggable={false} />
  if (item.kind === 'folder') return <FolderIcon size={size} emblem={emblem ?? SPECIAL_EMBLEMS[item.path]} />
  return <FileIcon size={size} kind={item.kind} name={item.name} />
}

/** "screenshot-202…-22-56.png": keep the start and the end, which are the informative parts. */
function middleEllipsis(name: string, max: number) {
  if (name.length <= max) return name
  const tail = Math.ceil((max - 1) / 2)
  return name.slice(0, max - 1 - tail) + '…' + name.slice(-tail)
}

// --- the app -----------------------------------------------------------------------------------

export function Files({ win }: { win: WinState }) {
  const wm = useWM()
  const desk = useDesktop()
  const account = useAccount()
  const { libraries } = useLibraries()
  const { home: sfHome, library: homeLibrary, places, mapped } = useSeafileHome()
  const home = sfHome ?? HOME
  // /etc/fstab leads: paths show and resolve the way the terminal has them (~/Documents,
  // /mnt/seafile/Photos), while seafile:// paths stay the way Files reaches Seafile.
  // (and ~/Artifacts, whose list and files come in on their own)
  const mountsVersion = useMounts()
  /** Where a filesystem path is for Files: a seafile:// path, or the site's own. Files kept in this browser and artifacts' files go by their path. */
  const toInternal = (posix: string): string | null => {
    const w = whereIs(posix)
    return w.kind === 'sf' ? w.sf : w.kind === 'local' ? w.path : w.kind === 'browser' || w.kind === 'artifact' ? posix : null
  }
  /** A path as the terminal shows it; the site's own home is /srv/site while Seafile is on ~. */
  const toPosix = (p: string): string | null => {
    if (p === path && posixHere) {
      const w = whereIs(posixHere)
      if ((w.kind === 'sf' && w.sf === p) || (w.kind === 'local' && w.path === p) || ((w.kind === 'browser' || w.kind === 'artifact') && posixHere === p)) return posixHere
    }
    if (isSf(p)) return p === SF ? (mounts().find((m) => m.source === 'seafile')?.target ?? null) : posixOf(p)
    if (p === RECENT || p === TRASH || p.includes('://')) return null
    if (sfHome && (p === HOME || p.startsWith(`${HOME}/`))) return `/srv/site${p.slice(HOME.length)}`
    return p
  }
  /** A path handed to Files from elsewhere (Spotlight, the desktop): the site's own files stay the site's. */
  const fromOutside = (p: string): string => {
    if (isSf(p) || p === RECENT || p === TRASH || p.includes('://')) return p
    const placeFolder = PLACES.some((pl) => p === (pl.folder ? `${HOME}/${pl.folder}` : HOME))
    if (sfHome && !placeFolder && p.startsWith(`${HOME}/`) && lookup(p)) return `/srv/site${p.slice(HOME.length)}`
    return toInternal(p) ?? p
  }
  const unlocks = useUnlocks()
  // With Seafile linked, the Trash is Seafile's (unless switched off in Settings).
  const sfPrefs = useSeafilePrefs()
  const sfTrash = !!account.seafile && sfPrefs.trash
  const prefs = filesPrefs.use()
  const { bookmarks } = useSidebar()
  const [path, setPath] = useState(() => (win.props.path ? fromOutside(win.props.path) : home))
  // The way in: a library is both ~ and /mnt/seafile/My Library, and Files stays on the one you took.
  const [posixHere, setPosixHere] = useState<string | null>(null)
  const [back, setBack] = useState<string[]>([])
  const [fwd, setFwd] = useState<string[]>([])
  const [selected, setSelected] = useState<Set<string>>(() => new Set(win.props.select ? [win.props.select] : []))
  const [anchor, setAnchor] = useState<string | null>(null)
  // Phones and tablets: a double tap opens (browsers there don't reliably send dblclick), and
  // once something is selected every item gets a checkbox to add it or take it out.
  const touch = useMediaQuery('(pointer: coarse)')
  const narrow = useMediaQuery('(max-width: 719px)')
  const pointer = useRef<string>('mouse')
  const lastTap = useRef<{ path: string; at: number } | null>(null)
  // On a phone the sidebar is a drawer over the list, opened with the sidebar button or a swipe in
  // from the left edge (and swiped away again).
  const [drawer, setDrawer] = useState(false)
  const fmRoot = useRef<HTMLDivElement>(null)
  useEdgeSwipe(fmRoot, { pid: win.pid, enabled: narrow, open: drawer, onOpen: () => setDrawer(true), onClose: () => setDrawer(false) })
  const [editingPath, setEditingPath] = useState(false)
  const [search, setSearch] = useState<string | null>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const onFind = (event: Event) => {
      if ((event as CustomEvent<{ pid: number }>).detail.pid !== win.pid) return
      if (search === null) {
        setEditingPath(false)
        setSearch('')
      } else {
        searchInput.current?.focus()
        searchInput.current?.select()
      }
    }
    window.addEventListener('mvlos:find', onFind)
    return () => window.removeEventListener('mvlos:find', onFind)
  }, [search, win.pid])
  const [menu, setMenu] = useState<'view' | null>(null)
  const [props, setProps] = useState<Item | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  const [marquee, setMarquee] = useState<{ x: number; y: number; w: number; h: number } | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const clip = useClipboard()
  /** Which library's trash the Trash view opens on (from a folder's Seafile menu) */
  const [trashRepo, setTrashRepo] = useState<string | null>(null)
  const main = useRef<HTMLDivElement>(null)
  const tiles = useRef(new Map<string, HTMLElement>())

  const setPrefs = filesPrefs.patch

  // The preview pane on the right (FilesPreview.tsx): Settings → Apps → Files switches it off, and
  // says whether a new window starts with it shown and whether showing or hiding it here sets that.
  const [paneShown, setPaneShown] = useState(() => filesPrefs.get().previewShow)
  const pane = prefs.preview && !narrow && paneShown
  const togglePane = () => {
    const next = !paneShown
    setPaneShown(next)
    if (filesPrefs.get().previewRemember) setPrefs({ previewShow: next })
  }
  /** The pane's width while its splitter is dragged (saved when let go). */
  const [dragWidth, setDragWidth] = useState<number | null>(null)
  const body = useRef<HTMLDivElement>(null)
  const maxPane = () => Math.max(PREVIEW_MIN, Math.min(PREVIEW_MAX, (body.current?.clientWidth ?? 1200) - 260))
  const clampPane = (w: number) => Math.round(Math.min(maxPane(), Math.max(PREVIEW_MIN, w)))
  const paneWidth = dragWidth ?? Math.min(prefs.previewWidth, maxPane())
  const onSplitDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return
    e.preventDefault()
    const startX = toUi(e.clientX)
    const startW = paneWidth
    let w = startW
    const move = (ev: PointerEvent) => setDragWidth((w = clampPane(startW + startX - toUi(ev.clientX))))
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      setDragWidth(null)
      if (w !== prefs.previewWidth) setPrefs({ previewWidth: w })
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  // Re-read the filesystem when the window comes back to the front (the terminal may have written to /tmp).
  useEffect(() => setTick((t) => t + 1), [wm.focusedPid])
  useEffect(() => {
    if (win.props.path) navigate(fromOutside(win.props.path), false)
    if (win.props.select) setSelected(new Set([win.props.select]))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [win.props])
  // Seafile as home is known once the libraries are in: a window that opened at home goes there.
  const opened = useRef(!!win.props.path)
  useEffect(() => {
    if (sfHome && !opened.current && path === HOME) setPath(sfHome)
    if (sfHome) opened.current = true
  }, [sfHome])
  // An unlocked library locks again on time: list it again then, which asks for the password.
  useEffect(() => {
    const next = Math.min(...Object.values(unlocks).filter((u) => u > Date.now()))
    if (!isFinite(next)) return
    const t = setTimeout(() => Object.keys(unlocks).forEach((repo) => unlocks[repo] <= Date.now() + 500 && refreshDirs(sfPath(repo))), next - Date.now() + 200)
    return () => clearTimeout(t)
  }, [unlocks])
  const sfDir = useDir(isSf(path) && path !== SF ? path : null)

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(null), 2600)
    return () => clearTimeout(t)
  }, [toast])

  const navigate = useCallback(
    (target: string, record = true, posix?: string) => {
      const special = isSf(target) || target === RECENT || target === TRASH || target.includes('://')
      const to = special || target.startsWith('/srv/site') ? target : (toInternal(target) ?? target)
      const via = posix ?? (special ? null : target)
      if (to === path && via === posixHere) return
      if (record) {
        // History keeps the filesystem path where there is one, so Back returns the same way.
        setBack((b) => [...b, toPosix(path) ?? path])
        setFwd([])
      }
      setPath(to)
      setPosixHere(via)
      setSelected(new Set())
      setSearch(null)
      setEditingPath(false)
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [path, sfHome, posixHere],
  )

  // --- listing --------------------------------------------------------------------------------

  const browserVersion = useBrowserFiles()
  const items = useMemo<Item[]>(() => {
    void tick
    void browserVersion
    const toItem = (p: string): Item | null => {
      const node = fsLookup(p)
      if (!node) return null
      const st = stat(p, node)
      return { path: p, name: node.name, node, kind: st.kind, size: st.size, mtime: st.mtime }
    }
    let list: Item[]
    const at = parseSf(path)
    const base = toPosix(path)
    const under = (name: string) => (base ? `${base === '/' ? '' : base}/${name}` : undefined)
    if (path === SF) {
      const names = libraryNames(libraries)
      list = (libraries ?? []).map((l) => ({ path: sfPath(l.id), name: l.name, node: null, kind: 'folder' as FileKind, size: 0, mtime: l.mtime, sf: { repo: l.id, p: '/', library: l }, posix: under(names.get(l.id) ?? l.name) }))
    } else if (at) {
      list = (sfDir.listing?.entries ?? []).map((e) => {
        const p = `${at.p === '/' ? '' : at.p}/${e.name}`
        return { path: sfPath(at.repo, p), name: e.name, node: null, kind: kindOfName(e.name, e.dir), size: e.size, mtime: e.mtime, sf: { repo: at.repo, p }, posix: under(e.name) }
      })
      // What is mounted right inside (~/Artifacts on a Seafile home): the mount, over a folder of that name.
      if (base)
        for (const m of mounts()) {
          if (m.target === base || (m.target.replace(/\/[^/]*$/, '') || '/') !== base || !isArtifactsType(m)) continue
          const node = fsLookup(m.target)
          if (!node) continue
          const name = m.target.split('/').pop()!
          list = [...list.filter((i) => i.name !== name), { path: m.target, name, node, kind: 'folder' as FileKind, size: 0, mtime: Date.now() }]
        }
      if (search) list = list.filter((i) => i.name.toLowerCase().includes(search.toLowerCase()))
    } else if (path === RECENT) list = recent.map((r) => (r.sf ? r : toItem(r.path))).filter((x): x is Item => !!x)
    else if (path === TRASH && sfTrash) list = []
    else if (path === TRASH)
      list = [
        ...DESKTOP_ICONS.filter((i) => desk.trashed.includes(i.id)).map((i) => ({ path: `${TRASH}${i.id}`, name: desk.names[i.id] ?? i.label, node: lookup(resolvePath(HOME, i.path)), kind: i.kind === 'file' ? ('markdown' as FileKind) : ('folder' as FileKind), size: 0, mtime: Date.now(), trash: 'desktop' as const, desktopId: i.id })),
        ...JOKE_TRASH.map((n, idx) => ({ path: `${TRASH}joke-${idx}`, name: n.replace(/\/$/, ''), node: null, kind: n.endsWith('/') ? ('folder' as FileKind) : n.endsWith('.iso') ? ('disc' as FileKind) : n.endsWith('.md') ? ('markdown' as FileKind) : ('text' as FileKind), size: 1024 * (idx + 3) * 17, mtime: Date.now() - (idx + 2) * 864e5 * 30, trash: 'joke' as const })),
      ]
    else if (search) {
      const q = search.toLowerCase()
      list = (browserPathOf(path) !== null ? fsWalk(path) : walk(path))
        .filter((p) => p !== path && p.split('/').pop()!.toLowerCase().includes(q))
        .map(toItem)
        .filter((x): x is Item => !!x)
    } else {
      // Through the mounts, like ls: a mount point lists as the folder mounted there (Seafile
      // folders become Seafile items), and folders that exist only as mount points show up too.
      const node = fsLookup(path)
      const child = (n: string): Item | null => {
        const p = `${path === '/' ? '' : path}/${n}`
        const w = whereIs(p)
        if (w.kind === 'sf') {
          if (w.sf === SF) return { path: SF, name: n, node: null, kind: 'folder', size: 0, mtime: Date.now(), posix: p }
          const at = parseSf(w.sf)!
          return { path: w.sf, name: n, node: null, kind: 'folder', size: 0, mtime: Date.now(), sf: { repo: at.repo, p: at.p }, posix: p }
        }
        return toItem(w.kind === 'local' ? w.path : p) ?? (mounts().some((m) => m.target === p) ? { path: p, name: n, node: { type: 'dir', name: n, children: new Map() }, kind: 'folder', size: 0, mtime: Date.now() } : null)
      }
      list = node?.type === 'dir' ? [...node.children.keys()].map(child).filter((x): x is Item => !!x) : []
    }
    if (!prefs.hidden) list = list.filter((i) => !i.name.startsWith('.'))
    const byName = (a: Item, b: Item) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true })
    const cmp: Record<Sort, (a: Item, b: Item) => number> = {
      az: byName,
      za: (a, b) => -byName(a, b),
      newest: (a, b) => b.mtime - a.mtime,
      oldest: (a, b) => a.mtime - b.mtime,
      largest: (a, b) => b.size - a.size,
      smallest: (a, b) => a.size - b.size,
      type: (a, b) => a.kind.localeCompare(b.kind) || byName(a, b),
    }
    // Folders stay on top, as in every file manager.
    return list.sort((a, b) => (a.kind === 'folder' ? 0 : 1) - (b.kind === 'folder' ? 0 : 1) || cmp[prefs.sort](a, b))
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, search, prefs.hidden, prefs.sort, tick, desk.trashed, desk.names, libraries, sfDir.listing, posixHere, browserVersion, mountsVersion])

  // In ~/Artifacts: the artifact's file list (and the list of artifacts) are fetched on the way in.
  const artifactHere = artifactPlace(path)
  useEffect(() => {
    if (artifactHere) void prepareArtifactPath(path).catch((e: Error) => setToast(e.message))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, !!artifactHere, mountsVersion])

  // .desktop files are launchers: shown by their name and icon (the raw file with hidden files
  // shown), and opened by opening what they point at.
  useLauncherFiles()
  const launcherOf = (item: Item): Launcher | null => (item.kind === 'link' && !item.trash && isLauncherName(item.name) ? (launcherAt(item.path, item.mtime) ?? null) : null)
  const shownName = (item: Item) => {
    const l = launcherOf(item)
    return l && !prefs.hidden ? l.label : item.name
  }

  const writable = path === '/tmp' || path.startsWith('/tmp/')
  /** Kept in this browser: writable, and only here (said in the strip above the files). */
  const inBrowserHere = browserPathOf(path) !== null
  /** Whether files can be made here: Seafile you may write to, or this browser. */
  const sfWritable = (isSf(path) && path !== SF && sfDir.listing?.perm === 'rw') || ((inBrowserHere || !!artifactHere) && canWriteFolder(path))
  /** Why nothing can be made here, in ~/Artifacts (the list of artifacts, an older version), for disabled menu items. */
  const artifactWhy = artifactHere ? artifactRefusal(path, true) : null
  /** ~/Documents, Seafile › Photos/2024 or /etc: how a path reads in the path bar and dialogs. */
  const pretty = (p: string) => {
    const posix = toPosix(p)
    if (posix) return prettyPath(posix)
    if (sfHome && (p === sfHome || p.startsWith(sfHome + '/'))) return '~' + p.slice(sfHome.length)
    const at = parseSf(p)
    if (at) return p === SF ? 'Seafile' : `${libraryName(at.repo)}${at.p === '/' ? '' : at.p}`
    return prettyPath(p)
  }

  // --- actions ----------------------------------------------------------------------------------

  const openItem = (item: Item, how: 'default' | 'viewer' | 'zed' | 'terminal' | 'preview' | 'player' | 'amp' | 'pdf' | 'office' | 'archive' | 'calendar' | 'contacts' = 'default') => {
    if (item.trash) {
      setToast(item.trash === 'desktop' ? 'Put it back first (right-click → Put back).' : 'That file is a cautionary tale. It stays in the trash.')
      return
    }
    if (item.path === SF) return navigate(SF, true, item.posix)
    const l = how === 'default' ? launcherOf(item) : null
    if (l) {
      remember(item)
      return launch(l, wm)
    }
    if (item.sf) return openSeafileItem(item, how)
    const node = item.node
    if (!node) return
    if (node.type === 'dir') {
      if (how === 'terminal') wm.openNew('terminal', { run: `cd ${shq(prettyPath(toPosix(item.path) ?? item.path))} && ls`, t: String(Date.now()) })
      else navigate(item.path)
      return
    }
    remember(item)
    if (how === 'terminal') return wm.openNew('terminal', { run: `cat ${shq(prettyPath(toPosix(item.path) ?? item.path))}`, t: String(Date.now()) })
    if (how === 'viewer') return wm.openNew('viewer', { path: item.path })
    // .ics and .vcf files import into Calendar and Contacts, as when dropped on them.
    const pim = how === 'default' ? pimAppFor(item.name) : how === 'calendar' || how === 'contacts' ? how : null
    if (pim) return openImport(pim, [importFileOf(item.path)])
    if (how === 'preview' || how === 'player' || how === 'pdf' || how === 'archive') return wm.openNew(how, { path: item.path })
    if (how === 'amp') return wm.openNew('amp', { path: item.path, t: String(Date.now()) })
    if (how === 'zed') return wm.open('zed', { path: item.path, view: 'preview', t: String(Date.now()) })
    if (node.open?.url) return void openLink(node.open.url)
    if (node.open?.app) return wm.open(node.open.app as AppId, { ...node.open.props, t: String(Date.now()) })
    if (item.kind === 'markdown') return openItem(item, 'zed')
    wm.openNew(MEDIA_APP[item.kind] ?? 'viewer', { path: item.path })
  }

  /** Seafile: folders open here, files as everywhere else (see openSeafile). */
  function openSeafileItem(item: Item, how: 'default' | 'viewer' | 'zed' | 'terminal' | 'preview' | 'player' | 'amp' | 'pdf' | 'office' | 'archive' | 'calendar' | 'contacts') {
    const posix = toPosix(item.path)
    if (how === 'terminal' && posix) return wm.openNew('terminal', { run: item.kind === 'folder' ? `cd ${shq(prettyPath(posix))} && ls` : `cat ${shq(prettyPath(posix))}`, t: String(Date.now()) })
    if (item.kind === 'folder') return navigate(item.path, true, item.posix)
    remember(item)
    openSeafile(wm, item.path, { how: how === 'terminal' ? 'default' : how }).catch((e: Error) => setToast(e.message))
  }

  /** To the computer: Seafile hands out a link, the browser's own files are saved from here. */
  const download = (item: Item) => void downloadFile(item.path).catch((e: Error) => setToast(e.message))
  const unpack = (zip: string, into: string) => {
    setToast(`Unpacking ${zip.split('/').pop()}…`)
    void extract(zip, into, { clash: 'keep' }).catch((e: Error) => setToast(e.message))
  }

  // --- changing things in Seafile ------------------------------------------------------------

  /** Whether things can be made in that folder: Seafile you may write to (its library's permission), or this browser. */
  const canWrite = (folder: string) => canWriteFolder(folder)
  const named = (paths: string[]) => (paths.length === 1 ? (paths[0].split('/').pop() ?? '') : `${paths.length} items`)
  /** Runs a change, saying what it is doing and then what it did. */
  const busy = (doing: string, done: string, work: Promise<unknown>) => {
    setToast(doing)
    return work.then(() => setToast(done)).catch((e: Error) => setToast(e.message))
  }
  /** What among these can be cut, moved and deleted: Seafile files and folders (not libraries), and what is kept in this browser. */
  const sfOnly = (list: Item[]) => list.filter((i) => (i.sf ? !i.sf.library : canChange(i.path))).map((i) => i.path)

  const newFolder = () => {
    if (!sfWritable) return
    const taken = new Set(items.map((i) => i.name))
    let name = 'New folder'
    for (let n = 2; taken.has(name); n++) name = `New folder ${n}`
    makeFolder(`${path === '/' ? '' : path}/${name}`)
      .then((made) => {
        setSelected(new Set([made]))
        setRenaming(made)
      })
      .catch((e: Error) => setToast(e.message))
  }

  const newTextFile = () => {
    if (!sfWritable) return
    makeFile(`${path === '/' ? '' : path}/untitled.txt`)
      .then((made) => {
        setSelected(new Set([made]))
        setRenaming(made)
      })
      .catch((e: Error) => setToast(e.message))
  }

  const commitRename = (item: Item, value: string) => {
    setRenaming(null)
    const name = value.trim()
    // A launcher's name is its Name= (the file keeps its own), unless the raw files are shown.
    const l = launcherOf(item)
    if (l && !prefs.hidden) {
      if (name && name !== l.label) renameLauncherFile(item.path, name.slice(0, 60)).catch((e: Error) => setToast(e.message))
      return
    }
    if (!name || name === item.name) return
    if (name.includes('/')) return setToast('A name cannot have a / in it')
    renamePath(item.path, name, item.kind === 'folder')
      .then((made) => setSelected(new Set([made])))
      .catch((e: Error) => setToast(e.message))
  }

  const deleteSf = async (paths: string[]) => {
    if (!paths.length) return
    const note = await deleteNoteFor(paths)
    if (!(await ask({ title: note.final ? `Delete ${named(paths)} for good?` : `Delete ${named(paths)}?`, body: note.body, confirm: 'Delete', danger: true }))) return
    setSelected(new Set())
    busy(`Deleting ${named(paths)}…`, `Deleted ${named(paths)}`, removePaths(paths))
  }

  const cut = (paths: string[]) => paths.length && (setClipboard({ op: 'move', paths }), setToast(`Cut ${named(paths)}: paste it somewhere with Ctrl+V`))
  const copy = (paths: string[]) => paths.length && (setClipboard({ op: 'copy', paths }), setToast(`Copied ${named(paths)}`))
  const paste = (into = path) => {
    const c = getClipboard()
    if (!c || !canWrite(into)) return
    if (isInside(c.paths, into)) return setToast('A folder cannot go inside itself')
    busy(`${c.op === 'move' ? 'Moving' : 'Copying'} ${named(c.paths)}…`, `${c.op === 'move' ? 'Moved' : 'Copied'} ${named(c.paths)}`, transferPaths(c.op, c.paths, into)).then(() => c.op === 'move' && setClipboard(null))
  }

  // Dragging (src/os/dnd.ts): files and folders go onto folders, a folder's empty space, the
  // sidebar, other Files windows, the desktop, the dock and app windows. Within a library they
  // move, into another one they copy (Ctrl or Alt copies, Shift moves). A finger holds one to drag it.
  const dragItems = (item: Item): Extract<DragItem, { kind: 'file' }>[] => {
    const list = selected.has(item.path) ? selectedItems() : [item]
    return list
      .filter((i) => (i.sf ? !i.sf.library : canChange(i.path)))
      .map((i) => {
        const l = launcherOf(i)
        return { kind: 'file' as const, path: i.path, name: i.name, dir: i.kind === 'folder', ...(l ? { launcher: { id: l.id, label: l.label, url: l.url, glyph: l.glyph, image: l.image, app: l.app } } : {}) }
      })
  }
  const dragStart = (e: React.DragEvent, item: Item) => {
    const list = dragItems(item)
    if (!list.length || renaming) return e.preventDefault()
    if (!selected.has(item.path)) setSelected(new Set([item.path]))
    // One file can go to the computer too (Chrome), once its address is ready.
    const one = list.length === 1 && !list[0].dir ? downloadUrl(list[0].path) : null
    startNativeDrag(e, list, 'files', { text: list.map((i) => pretty(i.path)).join('\n'), download: one })
  }
  /** Where a drop lands: a folder (data-drop on it), or the folder on show. */
  const filesTarget: DropTarget = {
    accept: (d, spot) => {
      const into = spot ?? path
      if (into === TRASH) return trashOp(d)
      return folderOp(d, into)
    },
    drop: (d, spot, op) => {
      const into = spot ?? path
      if (into === TRASH) return void dropInTrash(d)
      const n = d.os ? 'the files' : d.items.length === 1 ? (d.items[0].kind === 'file' ? (d.items[0].launcher?.label ?? d.items[0].name) : d.items[0].label) : `${d.items.length} items`
      setToast(op === 'move' ? `Moving ${n}…` : `Copying ${n}…`)
      void dropIntoFolder(d, into, op).then((landed) => {
        setToast(landed.length ? `${op === 'move' ? 'Moved' : d.os ? 'Uploading' : 'Copied'} ${n}${into === path ? '' : ` to ${pretty(into)}`}` : null)
        if (into === path && landed.length) setSelected(new Set(landed.map((l) => l.path)))
      })
    },
    // A folder held under the drag opens, so it can go on further in.
    spring: (spot) => spot !== TRASH && navigate(spot),
  }
  useDropTarget(main, filesTarget)

  const readOnly = () =>
    setToast(artifactWhy ?? (isSf(path) ? `${libraryName(parseSf(path)!.repo)} is read-only for you` : inBrowserHere ? "That is one of the site's own files: read-only, but you can copy it" : `Read-only file system. ${browserMountPoint() ? `${prettyPath(browserMountPoint()!)} and /tmp are` : 'Only /tmp is'} writable here.`))

  const trashItems = (list: Item[]) => {
    if (!list.length) return
    if (list.some((i) => i.sf || inBrowser(i.path))) return deleteSf(sfOnly(list))
    if (list.some((i) => artifactPlace(i.path))) {
      const why = list.map((i) => artifactRefusal(i.path)).find(Boolean)
      return why ? setToast(why) : deleteSf(sfOnly(list))
    }
    if (!list.every((i) => i.path.startsWith('/tmp/'))) return readOnly()
    const tmp = lookup('/tmp')
    if (tmp?.type === 'dir') for (const i of list) tmp.children.delete(i.name)
    setSelected(new Set())
    setTick((t) => t + 1)
    setToast(`Deleted ${list.length === 1 ? list[0].name : `${list.length} items`} (it was only ever in memory)`)
  }

  const newFile = () => {
    if (!writable) return readOnly()
    const tmp = lookup('/tmp')
    if (tmp?.type !== 'dir') return
    let name = 'untitled.txt'
    for (let n = 2; tmp.children.has(name); n++) name = `untitled-${n}.txt`
    const created = `Created ${new Date().toLocaleString('en-GB')} in the Files app.\n`
    tmp.children.set(name, { type: 'file', name, content: () => created, mtime: Date.now() })
    setTick((t) => t + 1)
    setSelected(new Set([`/tmp/${name}`]))
  }

  const bookmark = (p: string) => addBookmark(p)
  const copyPath = (p: string) => navigator.clipboard?.writeText(pretty(p)).then(() => setToast(`Copied ${pretty(p)}`)).catch(() => {})

  const selectedItems = () => items.filter((i) => selected.has(i.path))

  function itemMenu(item: Item): MenuItem[] {
    const many = selected.has(item.path) && selected.size > 1
    if (item.trash === 'desktop')
      return [{ label: 'Put back on desktop', onSelect: () => restoreIcons([item.desktopId!]) }, { label: 'Properties', onSelect: () => setProps(item) }]
    if (item.trash === 'joke') return [{ label: 'Restore', disabled: true }, { label: 'Properties', onSelect: () => setProps(item) }]
    if (many) {
      const sel = selectedItems()
      const sfPaths = sfOnly(sel)
      if (sfPaths.length)
        return [
          { label: `Open ${sel.length} items`, onSelect: () => sel.forEach((i) => openItem(i)) },
          { separator: true },
          { label: `Cut ${sfPaths.length} items`, shortcut: 'Ctrl X', onSelect: () => cut(sfPaths) },
          { label: `Copy ${sfPaths.length} items`, shortcut: 'Ctrl C', onSelect: () => copy(sfPaths) },
          { separator: true },
          { label: `Delete ${sfPaths.length} items`, shortcut: 'Del', danger: true, disabled: !sfWritable, onSelect: () => void deleteSf(sfPaths) },
        ]
      return [
        { label: `Open ${sel.length} items`, onSelect: () => sel.forEach((i) => openItem(i)) },
        { separator: true },
        { label: `Move ${sel.length} items to Trash`, shortcut: 'Del', danger: true, onSelect: () => trashItems(sel) },
      ]
    }
    const isDir = item.kind === 'folder'
    const l = launcherOf(item)
    // A launcher opens what it points at; its file can still be edited, moved and deleted.
    const launcherItems: MenuItem[] = l
      ? [
          { label: l.app ? 'Open' : 'Open ↗', shortcut: '↵', onSelect: () => launch(l, wm) },
          ...(l.url ? [{ label: 'Copy link', onSelect: () => void navigator.clipboard?.writeText(l.url).then(() => setToast('Copied the link')).catch(() => {}) }] : []),
          { label: 'Edit the file in Xed', onSelect: () => openItem(item, 'zed') },
          { separator: true },
        ]
      : []
    if (item.sf) {
      const library = item.sf.library
      return [
        ...launcherItems,
        ...(l ? [] : [{ label: 'Open', shortcut: '↵', onSelect: () => openItem(item) }]),
        ...(isDir
          ? [{ label: 'Open in new window', onSelect: () => wm.openNew('files', { path: item.path }) }]
          : [
              {
                label: 'Open with',
                submenu: [
                  { label: 'Default app', onSelect: () => openItem(item) },
                  { label: 'Xed', onSelect: () => openItem(item, 'zed') },
                  { label: 'Viewer', onSelect: () => openItem(item, 'viewer') },
                  ...(isIcsName(item.name) ? [{ label: 'Calendar', onSelect: () => openItem(item, 'calendar') }] : []),
                  ...(isVcfName(item.name) ? [{ label: 'Contacts', onSelect: () => openItem(item, 'contacts') }] : []),
                  ...(item.kind === 'image' ? [{ label: 'Preview', onSelect: () => openItem(item, 'preview') }] : []),
                  ...(item.kind === 'audio' ? [{ label: 'Omamp', onSelect: () => openItem(item, 'amp') }] : []),
                  ...(item.kind === 'video' || item.kind === 'audio' ? [{ label: 'Player', onSelect: () => openItem(item, 'player') }] : []),
                  ...(item.kind === 'pdf' ? [{ label: 'PDF', onSelect: () => openItem(item, 'pdf') }] : []),
                  ...(isArchive(item.name) ? [{ label: 'Archive', onSelect: () => openItem(item, 'archive') }] : []),
                  ...((item.kind === 'document' || /\.(csv|txt|rtf)$/i.test(item.name)) && account.seafile?.office ? [{ label: 'Office (OnlyOffice)', onSelect: () => openItem(item, 'office') }] : []),
                ],
              },
              // Archives unpack on the server, into a folder named after them or one you pick.
              ...(isArchive(item.name)
                ? [
                    { separator: true } as MenuItem,
                    { label: 'Extract here', disabled: !canWrite(parentOf(item.path)), onSelect: () => unpack(item.path, besideArchive(item.path)) },
                    { label: 'Extract to…', onSelect: () => void pickFolder({ title: `Extract ${item.name} into`, start: parentOf(item.path) }).then((to) => to && unpack(item.path, to)) },
                  ]
                : []),
              { label: 'Download', onSelect: () => download(item) },
            ]),
        { label: 'Seafile', submenu: seafileMenu(item.path) },
        { separator: true },
        ...(library
          ? []
          : [
              { label: 'Cut', shortcut: 'Ctrl X', onSelect: () => cut([item.path]) },
              { label: 'Copy', shortcut: 'Ctrl C', onSelect: () => copy([item.path]) },
            ]),
        ...(isDir && clip ? [{ label: `Paste into ${item.name}`, disabled: !canWrite(item.path), onSelect: () => paste(item.path) }] : []),
        ...(isDir && account.seafile?.office && canWrite(item.path) ? [{ label: 'New documents go here', checked: sfPrefs.officeFolder === item.path, onSelect: () => setSeafilePrefs({ officeFolder: item.path }) }] : []),
        ...(library ? [] : [{ label: 'Rename', shortcut: 'F2', disabled: !canWrite(parentOf(item.path)), onSelect: () => setRenaming(item.path) }]),
        { separator: true },
        { label: 'Copy path', onSelect: () => copyPath(item.path) },
        ...(isDir ? [{ label: 'Add to bookmarks', disabled: bookmarks.includes(item.path), onSelect: () => bookmark(item.path) }] : []),
        { label: 'Properties', shortcut: 'Alt ↵', onSelect: () => setProps(item) },
        ...(library ? [] : [{ separator: true } as MenuItem, { label: 'Delete', shortcut: 'Del', danger: true, disabled: !canWrite(parentOf(item.path)), onSelect: () => void deleteSf([item.path]) }]),
      ]
    }
    // Kept in this browser (or the site's own files under it, which can be copied out of).
    const stored = canChange(item.path)
    const onMount = browserPathOf(item.path) !== null || !!artifactPlace(item.path)
    // In ~/Artifacts: why this one can't be renamed or deleted, said on the disabled items.
    const artWhy = artifactPlace(item.path) ? artifactRefusal(item.path) : null
    const artFolder = isDir && artifactPlace(item.path)?.id && !artifactPlace(item.path)!.path ? artifactPlace(item.path)!.id : null
    /** Its bytes can be read here (kept in this browser, or an artifact's file). */
    const readable = stored || !!artifactPlace(item.path)
    return [
      ...launcherItems,
      ...(l ? [] : [{ label: 'Open', shortcut: '↵', onSelect: () => openItem(item) }]),
      ...(artFolder
        ? [
            { label: 'Open in Artifacts', onSelect: () => wm.open('artifacts', { artifact: artFolder, t: String(Date.now()) }) },
            { label: 'Open in Xed', hint: 'As a project: every save is a new version', onSelect: () => wm.openNew('zed', { root: item.path, t: String(Date.now()) }) },
          ]
        : []),
      ...(isDir
        ? [{ label: 'Open in new window', onSelect: () => wm.openNew('files', { path: item.path }) }]
        : [
            {
              label: 'Open with',
              submenu: [
                { label: 'Default app', onSelect: () => openItem(item) },
                { label: 'Xed', onSelect: () => openItem(item, 'zed') },
                { label: 'Viewer', onSelect: () => openItem(item, 'viewer') },
                ...(isIcsName(item.name) ? [{ label: 'Calendar', onSelect: () => openItem(item, 'calendar') }] : []),
                ...(isVcfName(item.name) ? [{ label: 'Contacts', onSelect: () => openItem(item, 'contacts') }] : []),
                ...(item.kind === 'image' ? [{ label: 'Preview', onSelect: () => openItem(item, 'preview') }] : []),
                ...(item.kind === 'audio' ? [{ label: 'Omamp', onSelect: () => openItem(item, 'amp') }] : []),
                ...(item.kind === 'video' || item.kind === 'audio' ? [{ label: 'Player', onSelect: () => openItem(item, 'player') }] : []),
                ...(readable && item.kind === 'pdf' ? [{ label: 'PDF', onSelect: () => openItem(item, 'pdf') }] : []),
                ...(readable && isArchive(item.name) ? [{ label: 'Archive', onSelect: () => openItem(item, 'archive') }] : []),
                { label: 'Terminal (cat)', onSelect: () => openItem(item, 'terminal') },
              ],
            },
            ...(readable ? [{ label: 'Download', onSelect: () => download(item) }] : []),
          ]),
      { label: 'Open in terminal', onSelect: () => openItem(item, 'terminal') },
      ...(onMount
        ? [
            { separator: true } as MenuItem,
            ...(stored ? [{ label: 'Cut', shortcut: 'Ctrl X', onSelect: () => cut([item.path]) }] : []),
            { label: 'Copy', shortcut: 'Ctrl C', onSelect: () => copy([item.path]) },
            ...(isDir && clip ? [{ label: `Paste into ${item.name}`, disabled: !canWrite(item.path), onSelect: () => paste(item.path) }] : []),
            ...(stored ? [{ label: 'Rename', shortcut: 'F2', onSelect: () => setRenaming(item.path) }] : artWhy ? [{ label: 'Rename', disabled: true, hint: artWhy }] : []),
          ]
        : []),
      { separator: true },
      { label: 'Copy path', onSelect: () => copyPath(item.path) },
      ...(isDir ? [{ label: 'Add to bookmarks', disabled: bookmarks.includes(item.path), onSelect: () => bookmark(item.path) }] : []),
      { label: 'Properties', shortcut: 'Alt ↵', onSelect: () => setProps(item) },
      { separator: true },
      stored
        ? { label: 'Delete', shortcut: 'Del', danger: true, hint: artifactPlace(item.path) ? 'A new version without it' : undefined, onSelect: () => void deleteSf([item.path]) }
        : artWhy
          ? { label: 'Delete', disabled: true, hint: artWhy }
          : { label: 'Move to Trash', shortcut: 'Del', danger: true, onSelect: () => trashItems([item]) },
    ]
  }

  /** View, sorting and hidden files: the same in every folder. */
  const viewMenu = (): MenuItem[] => [
    { label: 'Select all', shortcut: 'Ctrl A', onSelect: () => setSelected(new Set(items.map((i) => i.path))) },
    {
      label: 'View',
      submenu: [
        ...(['list', 'grid', 'compact', 'gallery'] as View[]).map((v, i) => ({ label: v[0].toUpperCase() + v.slice(1), shortcut: `Ctrl ${i + 1}`, checked: prefs.view === v, onSelect: () => setPrefs({ view: v }) })),
        { separator: true } as MenuItem,
        { label: 'Show hidden files', checked: prefs.hidden, shortcut: 'Ctrl H', onSelect: () => setPrefs({ hidden: !prefs.hidden }) },
        { label: 'Sidebar', checked: prefs.sidebar, onSelect: () => setPrefs({ sidebar: !prefs.sidebar }) },
        ...(prefs.preview && !narrow ? [{ label: 'Preview pane', checked: paneShown, onSelect: togglePane }] : []),
      ],
    },
    { label: 'Sort by', submenu: SORTS.map(([k, label]) => ({ label, checked: prefs.sort === k, onSelect: () => setPrefs({ sort: k }) })) },
  ]

  /** Seafile's own things for a file or folder: its share link, Seafile's web page for it, the library's trash. */
  const seafileMenu = (target: string): MenuItem[] => {
    const at = parseSf(target)!
    const library = getLibrary(at.repo)
    const web = seafileWebUrl(target)
    return [
      {
        label: 'Copy share link',
        onSelect: () =>
          void shareLink(target)
            .then(({ url, made }) => navigator.clipboard?.writeText(url).then(() => setToast(made ? `Made a share link and copied it: ${url}` : `Copied its share link: ${url}`)))
            .catch((e: Error) => setToast(e.message)),
      },
      ...(web ? [{ label: 'Open in Seafile ↗', onSelect: () => void openLink(web) }] : []),
      { label: `${library?.name ?? 'Library'}'s trash`, disabled: !sfTrash, onSelect: () => (setTrashRepo(at.repo), navigate(TRASH)) },
      ...(library?.encrypted && unlocks[library.id] > Date.now() ? [{ label: 'Lock now', onSelect: () => void lock(library.id).catch((e: Error) => setToast(e.message)) }] : []),
    ]
  }

  /** A new Office file in this folder, open in OnlyOffice straight away. */
  const newOffice = (kind: 'docx' | 'xlsx' | 'pptx') =>
    createFile(`${path}/${{ docx: 'Untitled document.docx', xlsx: 'Untitled spreadsheet.xlsx', pptx: 'Untitled presentation.pptx' }[kind]}`)
      .then((made) => {
        setSelected(new Set([made]))
        wm.openNew('office', { path: made })
      })
      .catch((e: Error) => setToast(e.message))

  function backgroundMenu(): MenuItem[] {
    const special = path === RECENT || path === TRASH
    if (isSf(path) && path !== SF)
      return [
        {
          label: 'New',
          disabled: !sfWritable,
          submenu: [
            { label: 'Folder', onSelect: newFolder },
            { label: 'Text file', onSelect: newTextFile },
            ...(account.seafile?.office
              ? [{ separator: true } as MenuItem, { label: 'Document', onSelect: () => void newOffice('docx') }, { label: 'Spreadsheet', onSelect: () => void newOffice('xlsx') }, { label: 'Presentation', onSelect: () => void newOffice('pptx') }]
              : []),
          ],
        },
        {
          label: 'Upload',
          disabled: !sfWritable,
          submenu: [
            { label: 'Files…', onSelect: () => pickAndUpload(path) },
            { label: 'Folder…', onSelect: () => pickAndUpload(path, true) },
          ],
        },
        ...(clip ? [{ label: `Paste ${named(clip.paths)}`, shortcut: 'Ctrl V', disabled: !sfWritable, onSelect: () => paste() }] : []),
        { separator: true },
        ...viewMenu(),
        { label: 'Refresh', shortcut: 'F5', onSelect: () => refreshDirs(path) },
        { separator: true },
        { label: 'Seafile', submenu: seafileMenu(path) },
        { label: 'Add to bookmarks', disabled: bookmarks.includes(path), onSelect: () => bookmark(path) },
        { label: 'Properties', shortcut: 'Alt ↵', onSelect: () => setProps(currentFolderItem()) },
      ]
    if (inBrowserHere || artifactHere)
      return [
        {
          label: 'New',
          disabled: !sfWritable,
          ...(artifactWhy ? { hint: artifactWhy } : {}),
          submenu: [
            { label: 'Folder', onSelect: newFolder },
            { label: 'Text file', onSelect: newTextFile },
          ],
        },
        {
          label: 'Upload',
          disabled: !sfWritable,
          ...(artifactWhy ? { hint: artifactWhy } : {}),
          submenu: [
            { label: 'Files…', onSelect: () => pickAndUpload(path) },
            { label: 'Folder…', onSelect: () => pickAndUpload(path, true) },
          ],
        },
        ...(clip ? [{ label: `Paste ${named(clip.paths)}`, shortcut: 'Ctrl V', disabled: !sfWritable, onSelect: () => paste() }] : []),
        { label: 'Open terminal here', onSelect: () => wm.openNew('terminal', { run: `cd ${shq(prettyPath(path))} && ls`, t: String(Date.now()) }) },
        { separator: true },
        ...viewMenu(),
        { separator: true },
        { label: 'Add to bookmarks', disabled: bookmarks.includes(path), onSelect: () => bookmark(path) },
      ]
    return [
      ...(writable ? [{ label: 'New text file', onSelect: newFile }] : []),
      ...(toPosix(path) ? [{ label: 'Open terminal here', disabled: special, onSelect: () => wm.openNew('terminal', { run: `cd ${shq(prettyPath(toPosix(path)!))} && ls`, t: String(Date.now()) }) }] : []),
      { separator: true },
      ...viewMenu(),
      ...(path === SF ? [{ label: 'Refresh', shortcut: 'F5', onSelect: () => void loadLibraries(true) }] : []),
      ...(special || path === SF ? [] : [{ separator: true } as MenuItem, { label: 'Add to bookmarks', disabled: bookmarks.includes(path), onSelect: () => bookmark(path) }]),
    ]
  }

  /** The folder being looked at, as an item (for Properties). */
  const currentFolderItem = (): Item => {
    const at = parseSf(path)!
    const library = at.p === '/' ? (getLibrary(at.repo) ?? undefined) : undefined
    return { path, name: at.p === '/' ? libraryName(at.repo) : at.p.split('/').pop()!, node: null, kind: 'folder', size: 0, mtime: 0, sf: { repo: at.repo, p: at.p, library } }
  }

  // --- selection & keyboard -------------------------------------------------------------------

  const clickItem = (e: React.MouseEvent, item: Item) => {
    e.stopPropagation()
    if (pointer.current !== 'mouse') {
      const tap = lastTap.current
      lastTap.current = { path: item.path, at: Date.now() }
      if (tap && tap.path === item.path && Date.now() - tap.at < 450 && renaming !== item.path) {
        lastTap.current = null
        return openItem(item)
      }
    }
    if (e.shiftKey && anchor) {
      const a = items.findIndex((i) => i.path === anchor)
      const b = items.findIndex((i) => i.path === item.path)
      const [lo, hi] = a < b ? [a, b] : [b, a]
      setSelected(new Set(items.slice(lo, hi + 1).map((i) => i.path)))
      return
    }
    if (e.ctrlKey || e.metaKey) {
      const next = new Set(selected)
      if (next.has(item.path)) next.delete(item.path)
      else next.add(item.path)
      setSelected(next)
    } else setSelected(new Set([item.path]))
    setAnchor(item.path)
  }

  /** Arrow keys move to the nearest tile in that direction, whatever the layout. */
  const moveSelection = (dir: 'up' | 'down' | 'left' | 'right', extend: boolean) => {
    const current = anchor && tiles.current.get(anchor) ? anchor : items[0]?.path
    if (!current) return
    const from = tiles.current.get(current)?.getBoundingClientRect()
    if (!from) return
    const cx = from.left + from.width / 2
    const cy = from.top + from.height / 2
    let best: string | null = null
    let bestScore = Infinity
    for (const item of items) {
      if (item.path === current) continue
      const r = tiles.current.get(item.path)?.getBoundingClientRect()
      if (!r) continue
      const dx = r.left + r.width / 2 - cx
      const dy = r.top + r.height / 2 - cy
      const ok = { up: dy < -4, down: dy > 4, left: dx < -4 && Math.abs(dy) < from.height / 2, right: dx > 4 && Math.abs(dy) < from.height / 2 }[dir]
      if (!ok) continue
      const score = dir === 'up' || dir === 'down' ? Math.abs(dy) * 1000 + Math.abs(dx) : Math.abs(dx)
      if (score < bestScore) {
        bestScore = score
        best = item.path
      }
    }
    if (!best) return
    setSelected(extend ? new Set([...selected, best]) : new Set([best]))
    setAnchor(best)
    tiles.current.get(best)?.scrollIntoView({ block: 'nearest' })
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    // Inputs, and the preview pane's own controls (a video's arrow keys seek).
    if ((e.target as HTMLElement).closest('input, .fm-pv')) return
    const ctrl = e.ctrlKey || e.metaKey
    const sel = selectedItems()
    const store = isSf(path) || inBrowserHere || !!artifactHere
    // Copying works for the site's own files under ~ too (into the browser or Seafile).
    const copyable = inBrowserHere || artifactHere ? sel.map((i) => i.path) : sfOnly(sel)
    if (ctrl && store && e.key.toLowerCase() === 'c' && copyable.length) copy(copyable)
    else if (ctrl && store && e.key.toLowerCase() === 'x' && sfOnly(sel).length) cut(sfOnly(sel))
    else if (ctrl && store && e.key.toLowerCase() === 'v') paste()
    else if (e.key === 'F2' && sel.length === 1 && sfOnly(sel).length && sfWritable) setRenaming(sel[0].path)
    else if (ctrl && ['1', '2', '3', '4'].includes(e.key)) setPrefs({ view: (['list', 'grid', 'compact', 'gallery'] as View[])[Number(e.key) - 1] })
    else if (ctrl && e.key.toLowerCase() === 'h') setPrefs({ hidden: !prefs.hidden })
    else if (ctrl && e.key.toLowerCase() === 'a') setSelected(new Set(items.map((i) => i.path)))
    else if (ctrl && e.key.toLowerCase() === 'l') setEditingPath(true)
    else if (ctrl && e.key.toLowerCase() === 'f') setSearch('')
    else if (ctrl && (e.key === '=' || e.key === '+')) setPrefs({ zoom: Math.min(FILES_ZOOM_MAX, prefs.zoom + 10) })
    else if (ctrl && e.key === '-') setPrefs({ zoom: Math.max(FILES_ZOOM_MIN, prefs.zoom - 10) })
    else if (e.altKey && e.key === 'ArrowLeft') goBack()
    else if (e.altKey && e.key === 'ArrowRight') goForward()
    else if ((e.altKey && e.key === 'ArrowUp') || e.key === 'Backspace') goUp()
    else if (e.altKey && e.key === 'Enter' && sel[0]) setProps(sel[0])
    else if (e.key === 'Enter' && sel.length) sel.forEach((i) => openItem(i))
    else if (e.key === 'Delete') trashItems(sel)
    else if (e.key === 'F5' && isSf(path)) refreshDirs(path)
    else if (e.key === 'Escape') setSelected(new Set())
    else if (ctrl && e.key.toLowerCase() === 'z') void undoLastMove()
    else if (e.key.startsWith('Arrow')) moveSelection(e.key.slice(5).toLowerCase() as 'up', e.shiftKey)
    else return
    e.preventDefault()
  }

  const goBack = () => {
    const prev = back[back.length - 1]
    if (prev === undefined) return false
    setBack(back.slice(0, -1))
    setFwd([toPosix(path) ?? path, ...fwd])
    navigate(prev, false)
  }
  const goForward = () => {
    const next = fwd[0]
    if (next === undefined) return
    setFwd(fwd.slice(1))
    setBack([...back, toPosix(path) ?? path])
    navigate(next, false)
  }
  const here = toPosix(path)
  const atTop = here ? here === '/' : path === '/' || path === RECENT || path === TRASH || path === SF
  const goUp = () => {
    if (atTop) return
    if (here) navigate(here.replace(/\/[^/]*$/, '') || '/')
    else navigate(parentOf(path))
  }

  // The mouse's Back and Forward buttons go through this window's folders.
  useBackButton(win.pid, { back: goBack, forward: goForward })

  // Rubber-band selection on empty space.
  const onMainPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('.fm-item, .fm-list-head')) return
    // A finger on empty space scrolls the list; it only clears the selection.
    if (e.pointerType === 'touch') return setSelected(new Set())
    const box = uiRect(main.current!)
    const start = { x: toUi(e.clientX) - box.left + main.current!.scrollLeft, y: toUi(e.clientY) - box.top + main.current!.scrollTop }
    const base = e.ctrlKey || e.metaKey || e.shiftKey ? new Set(selected) : new Set<string>()
    setSelected(base)
    main.current!.focus({ preventScroll: true })
    const move = (ev: PointerEvent) => {
      const x = toUi(ev.clientX) - box.left + main.current!.scrollLeft
      const y = toUi(ev.clientY) - box.top + main.current!.scrollTop
      const rect = { x: Math.min(start.x, x), y: Math.min(start.y, y), w: Math.abs(x - start.x), h: Math.abs(y - start.y) }
      if (rect.w < 4 && rect.h < 4) return
      setMarquee(rect)
      const hit = new Set(base)
      for (const [p, el] of tiles.current) {
        const r = uiRect(el)
        const t = { x: r.left - box.left + main.current!.scrollLeft, y: r.top - box.top + main.current!.scrollTop }
        if (t.x < rect.x + rect.w && t.x + r.width > rect.x && t.y < rect.y + rect.h && t.y + r.height > rect.y) hit.add(p)
      }
      setSelected(hit)
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      setMarquee(null)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  // --- rendering --------------------------------------------------------------------------------

  const z = prefs.zoom / 100
  const iconSize = Math.round((prefs.view === 'gallery' ? 120 : prefs.view === 'compact' ? 22 : prefs.view === 'list' ? 18 : 52) * z)
  const tileWidth = Math.round((prefs.view === 'gallery' ? 210 : 128) * z)
  const captionChars = Math.max(10, Math.floor((tileWidth - 12) / 7.4) * 2)
  const selectedSize = selectedItems().reduce((a, i) => a + (i.kind === 'folder' ? 0 : i.size), 0)
  const trashCount = sfTrash ? null : desk.trashed.length + JOKE_TRASH.length

  const crumbs = useMemo(() => {
    if (path === RECENT) return [{ label: 'Recent', path: RECENT }]
    if (path === TRASH) return [{ label: 'Trash', path: TRASH }]
    // Through the mounts: ~ › Documents, or / › mnt › seafile › Photos.
    const posix = toPosix(path)
    if (posix) {
      const inHome = posix === HOME || posix.startsWith(`${HOME}/`)
      const parts = (inHome ? posix.slice(HOME.length) : posix).split('/').filter(Boolean)
      const out: { label: string; path: string; posix?: string }[] = [{ label: inHome ? '~' : '/', path: toInternal(inHome ? HOME : '/') ?? '/', posix: inHome ? HOME : '/' }]
      let acc = inHome ? HOME : ''
      for (const part of parts) {
        acc += `/${part}`
        out.push({ label: part, path: toInternal(acc) ?? acc, posix: acc })
      }
      out[out.length - 1].path = path
      return out
    }
    const at = parseSf(path)
    if (at) {
      const inSfHome = !!sfHome && (path === sfHome || path.startsWith(sfHome + '/'))
      const out = inSfHome ? [{ label: '~', path: sfHome! }] : [{ label: 'Seafile', path: SF }, ...(path === SF ? [] : [{ label: libraryName(at.repo), path: sfPath(at.repo) }])]
      let acc = ''
      for (const part of at.p.split('/').filter(Boolean)) {
        acc += '/' + part
        out.push({ label: part, path: sfPath(at.repo, acc) })
      }
      return out
    }
    const inHome = path === HOME || path.startsWith(HOME + '/')
    const rest = inHome ? path.slice(HOME.length) : path
    const parts = rest.split('/').filter(Boolean)
    const out = [{ label: inHome ? '~' : '/', path: inHome ? HOME : '/' }]
    let acc = inHome ? HOME : ''
    for (const part of parts) {
      acc += '/' + part
      out.push({ label: part, path: acc })
    }
    return out
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, sfHome, libraries, toPosix(path)])

  // The preview follows the selection: the item last clicked or moved to, or else the last one
  // selected. It waits a moment, so holding an arrow key does not read every file on the way.
  const focusPath = !pane || !selected.size ? null : anchor && selected.has(anchor) ? anchor : [...selected].pop()!
  const [previewPath, setPreviewPath] = useState<string | null>(focusPath)
  useEffect(() => {
    if (focusPath === previewPath) return
    const t = setTimeout(() => setPreviewPath(focusPath), focusPath && previewPath ? 140 : 0)
    return () => clearTimeout(t)
  }, [focusPath, previewPath])
  const previewItem = (previewPath && items.find((i) => i.path === previewPath)) || null

  /** Emblems on Seafile's home folders, and on libraries (home, or a padlock). */
  const emblemOf = (item: Item): string | undefined => {
    if (!item.sf) return undefined
    if (item.sf.library) return item.sf.library.encrypted ? 'lock' : sfHome === item.path ? 'home' : undefined
    const place = places && PLACES.find((p) => places[p.id] === item.path)
    return place ? place.id : undefined
  }

  const openPlace = (target: string) => (target.startsWith('http') ? openLink(target) : navigate(target))

  /** A place's own menu (with Seafile as home): which folder it is, chosen from any library. */
  const placeMenu = (id: PlaceId): MenuItem[] | undefined => {
    if (!places || !homeLibrary) return undefined
    const label = PLACES.find((p) => p.id === id)!.label
    return [
      {
        label: 'Choose folder…',
        onSelect: () =>
          void pickFolder({ title: `The folder for ${label}`, start: places[id] }).then((p) => {
            if (!p) return
            setPlace(id, p)
            setToast(`${label} is now ${pretty(p)}`)
          }),
      },
      { label: `Back to ${id === 'home' ? homeLibrary.name : `${homeLibrary.name}/${PLACES.find((p) => p.id === id)!.folder}`}`, disabled: !mapped[id], onSelect: () => setPlace(id, null) },
    ]
  }

  // The sidebar's sections; FilesSidebar puts them (and their items) in your order and hides what you hid.
  const sections: SideSection[] = [
    {
      id: 'places',
      label: 'Places',
      items: [
        { id: 'home', label: 'Home', target: home, icon: '⌂', menu: placeMenu('home') },
        { id: 'recent', label: 'Recent', target: RECENT, icon: '↺' },
        { id: 'desktop', label: 'Desktop', target: places?.desktop ?? `${HOME}/Desktop`, icon: '▭', menu: placeMenu('desktop') },
        { id: 'documents', label: 'Documents', target: places?.documents ?? `${HOME}/Documents`, icon: '▤', menu: placeMenu('documents') },
        { id: 'downloads', label: 'Downloads', target: places?.downloads ?? `${HOME}/Downloads`, icon: '⤓', menu: placeMenu('downloads') },
        { id: 'music', label: 'Music', target: places?.music ?? `${HOME}/Music`, icon: '♪', menu: placeMenu('music') },
        { id: 'pictures', label: 'Pictures', target: places?.pictures ?? `${HOME}/Pictures`, icon: '▣', menu: placeMenu('pictures') },
        { id: 'videos', label: 'Videos', target: places?.videos ?? `${HOME}/Videos`, icon: '▶', menu: placeMenu('videos') },
        // The account's artifacts (~/Artifacts): every change in there is a new version.
        ...(mounts().some(isArtifactsType) ? [{ id: 'artifacts', label: 'Artifacts', target: ARTIFACTS_MOUNT, icon: '◈', title: `${prettyPath(ARTIFACTS_MOUNT)}: your artifacts, every change a new version` }] : []),
        ...(sfHome ? [{ id: 'site', label: 'Site home', target: '/srv/site', icon: '⌂', title: 'The site’s own home folder, at /srv/site while Seafile is on ~' }] : []),
        { id: 'filesystem', label: 'Filesystem', target: '/', icon: '▭' },
      ],
    },
    // What fstab mounts: /mnt/seafile gives "All libraries"; a library shows if it is mounted anywhere.
    ...(account.seafile && (libraries ?? []).some((l) => posixOf(sfPath(l.id)))
      ? [
          {
            id: 'seafile',
            label: 'Seafile',
            items: [
              ...(toPosix(SF) ? [{ id: 'all', label: 'All libraries', target: SF, icon: '☁', title: toPosix(SF)! }] : []),
              ...(libraries ?? []).filter((l) => posixOf(sfPath(l.id))).map((l) => ({
                id: l.id,
                label: l.name,
                target: sfPath(l.id),
                icon: l.encrypted ? (unlocks[l.id] > Date.now() ? '🔓' : '🔒') : l.id === homeLibrary?.id && sfHome ? '⌂' : '▤',
                title: `${l.name}${l.type !== 'mine' && l.owner ? `, from ${l.owner}` : ''}${l.permission === 'r' ? ' (read-only)' : ''} · ${posixOf(sfPath(l.id))}`,
              })),
            ],
          },
        ]
      : []),
    {
      id: 'bookmarks',
      label: 'Bookmarks',
      items: bookmarks
        .filter((b) => (isSf(b) ? !!account.seafile : fsLookup(b)))
        .map((b) => ({ id: b, label: isSf(b) && parseSf(b)!.p === '/' ? libraryName(parseSf(b)!.repo) : b.split('/').pop()!.replace(/^./, (ch) => ch.toUpperCase()), target: b, icon: '⚲', bookmark: true, title: pretty(b) })),
    },
    {
      id: 'drives',
      label: 'Drives',
      items: [
        { id: 'nvme0n1', label: 'nvme0n1 (read-only)', target: '/', icon: '⛁' },
        { id: 'tmpfs', label: 'tmpfs', target: '/tmp', icon: '⛁' },
        ...(browserMountPoint() ? [{ id: 'browser', label: 'This browser', target: browserMountPoint()!, icon: '⚠', title: `${prettyPath(browserMountPoint()!)}: kept in this browser only, gone when its site data is cleared` }] : []),
      ],
    },
    // Menno's code hosts on his CV page; your own GitHub elsewhere.
    ...(cvMode()
      ? [
          {
            id: 'network',
            label: 'Network',
            items: [
              { id: 'git.mvl.sh', label: 'git.mvl.sh', target: 'https://git.mvl.sh/vleeuwenmenno', icon: '⇄' },
              { id: 'github.com', label: 'github.com', target: 'https://github.com/vleeuwenmenno', icon: '⇄' },
            ],
          },
        ]
      : account.user
        ? [{ id: 'network', label: 'Network', items: [{ id: 'github.com', label: 'github.com', target: `https://github.com/${account.user.login}`, icon: '⇄' }] }]
        : []),
  ]

  return (
    <div className="fm" ref={fmRoot} onKeyDown={onKeyDown}>
      <div className="fm-toolbar">
        <button
          className={`fm-tool fm-tool-sidebar ${(narrow ? drawer : prefs.sidebar) ? '' : 'is-off'}`}
          onClick={() => (narrow ? setDrawer((d) => !d) : setPrefs({ sidebar: !prefs.sidebar }))}
          title={narrow ? 'Places (or swipe in from the left)' : 'Show or hide the sidebar'}
          aria-label={narrow ? 'Show places' : 'Toggle sidebar'}
          aria-expanded={narrow ? drawer : undefined}
        >
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
            <rect x="3" y="4" width="18" height="16" />
            <path d="M9 4v16" />
          </svg>
        </button>
        <button className="fm-tool" onClick={goBack} disabled={!back.length} title="Back (Alt+←)" aria-label="Back">
          ←
        </button>
        <button className="fm-tool" onClick={goForward} disabled={!fwd.length} title="Forward (Alt+→)" aria-label="Forward">
          →
        </button>
        <button className="fm-tool" onClick={goUp} disabled={atTop} title="Up (Alt+↑)" aria-label="Up">
          ↑
        </button>
        <div className="fm-path" onClick={() => search === null && !editingPath && setEditingPath(true)}>
          {search !== null ? (
            <input
              ref={searchInput}
              className="fm-path-input"
              autoFocus
              value={search}
              placeholder={`Search in ${pretty(path)}`}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setSearch(null)
                  main.current?.focus()
                }
                e.stopPropagation()
              }}
            />
          ) : editingPath ? (
            <input
              className="fm-path-input"
              autoFocus
              defaultValue={pretty(path)}
              onFocus={(e) => e.currentTarget.select()}
              onBlur={() => setEditingPath(false)}
              onKeyDown={(e) => {
                e.stopPropagation()
                if (e.key === 'Escape') setEditingPath(false)
                if (e.key === 'Enter') {
                  const value = e.currentTarget.value.trim()
                  // A filesystem path goes where /etc/fstab says (~ is Seafile's home when that is
                  // mounted); seafile://… is taken as it is.
                  if (value.startsWith(SF)) return navigate(value.replace(/\/+$/, '') || SF)
                  const posix = resolvePath(toPosix(path) ?? HOME, value)
                  const inside = toInternal(posix)
                  if (inside && isSf(inside)) return navigate(inside, true, posix)
                  const target = inside ?? posix
                  const node = lookup(target)
                  if (node?.type === 'dir') navigate(target)
                  else setToast(`${value}: no such folder`)
                }
              }}
            />
          ) : (
            crumbs.map((c, i) => (
              <span key={c.path} className="fm-crumb-wrap">
                {i > 0 && <span className="fm-crumb-sep">›</span>}
                <button
                  className="fm-crumb"
                  onClick={(e) => {
                    e.stopPropagation()
                    navigate(c.path, true, 'posix' in c ? c.posix : undefined)
                  }}
                >
                  {c.label}
                </button>
              </span>
            ))
          )}
          <button
            className="fm-path-search"
            onClick={(e) => {
              e.stopPropagation()
              setEditingPath(false)
              setSearch(search === null ? '' : null)
            }}
            title="Search (Ctrl+F)"
            aria-label="Search"
          >
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden>
              <circle cx="11" cy="11" r="7" />
              <path d="M20 20l-3.5-3.5" />
            </svg>
          </button>
        </div>
        <div className="fm-menu-wrap">
          <button className={`fm-tool ${menu === 'view' ? 'is-open' : ''}`} onClick={() => setMenu(menu === 'view' ? null : 'view')} title="View options" aria-label="View options">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
              <rect x="4" y="4" width="16" height="16" />
              <path d="M4 10h16M4 15h16M10 4v16M15 4v16" />
            </svg>
          </button>
          {menu === 'view' && <ViewMenu prefs={prefs} setPrefs={setPrefs} close={() => setMenu(null)} />}
        </div>
        <button
          className="fm-tool"
          title="Menu"
          aria-label="Menu"
          onClick={(e) =>
            openContextMenu({ clientX: e.currentTarget.getBoundingClientRect().right - 220 * uiScale(), clientY: e.currentTarget.getBoundingClientRect().bottom + 4, preventDefault() {}, stopPropagation() {} }, [
              { label: 'New window', onSelect: () => wm.openNew('files', { path }) },
              ...(isSf(path) || inBrowserHere
                ? [
                    { label: 'New folder', disabled: !sfWritable, onSelect: newFolder },
                    ...(inBrowserHere ? [{ label: 'New text file', disabled: !sfWritable, onSelect: newTextFile }] : []),
                    { label: 'Upload files…', disabled: !sfWritable, onSelect: () => pickAndUpload(path) },
                    { label: 'Upload folder…', disabled: !sfWritable, onSelect: () => pickAndUpload(path, true) },
                  ]
                : [{ label: 'New text file', disabled: !writable, onSelect: newFile }]),
              { label: 'Open terminal here', disabled: !toPosix(path), onSelect: () => wm.openNew('terminal', { run: `cd ${shq(prettyPath(toPosix(path) ?? path))} && ls`, t: String(Date.now()) }) },
              { separator: true },
              { label: 'Copy location', disabled: path.includes('://') && !isSf(path), onSelect: () => copyPath(path) },
              { label: 'Add to bookmarks', disabled: (path.includes('://') && !isSf(path)) || path === SF || bookmarks.includes(path), onSelect: () => bookmark(path) },
              { separator: true },
              { label: 'Keyboard shortcuts', onSelect: () => setToast('Ctrl+1-4 views · Ctrl+H hidden · Ctrl+L path · Ctrl+F search · Alt+arrows navigate · Alt+Enter properties') },
            ])
          }
        >
          ≡
        </button>
        {prefs.preview && !narrow && (
          <button className={`fm-tool fm-tool-preview ${pane ? '' : 'is-off'}`} onClick={togglePane} title="Show or hide the preview" aria-label="Toggle preview pane" aria-pressed={pane}>
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
              <rect x="3" y="4" width="18" height="16" />
              <path d="M15 4v16" />
            </svg>
          </button>
        )}
      </div>

      {inBrowserHere && (
        <div className="fm-browser-note" role="note">
          <span>⚠ Saved in this browser only. Clearing the site's data deletes these files.{sfHome ? ' Copy what you want to keep into Seafile.' : ''}</span>
          {sfHome ? (
            <button className="link-btn" onClick={() => navigate(sfHome)}>
              Seafile home
            </button>
          ) : (
            <button className="link-btn" onClick={() => wm.open('settings', { section: 'integrations', sub: 'seafile', t: String(Date.now()) })}>
              Set up Seafile
            </button>
          )}
        </div>
      )}
      <div className={`fm-body ${narrow && drawer ? 'has-drawer' : ''}`} ref={body}>
        {narrow && drawer && <div className="fm-scrim" onPointerDown={() => setDrawer(false)} aria-hidden />}
        {(narrow ? drawer : prefs.sidebar) && (
          <FilesSidebar
            sections={sections}
            active={path}
            onOpen={(target) => (setDrawer(false), openPlace(target))}
            dropTarget={filesTarget}
            footer={
              <button className={`fm-side-item ${path === TRASH ? 'is-active' : ''}`} onClick={() => (setDrawer(false), navigate(TRASH))} data-drop={TRASH}>
                <span className="fm-side-icon">🗑</span>
                <span className="fm-side-label">Trash</span>
                {trashCount !== null && <span className="fm-side-count">{trashCount}</span>}
              </button>
            }
          />
        )}

        <div
          className={`fm-main fm-view-${prefs.view} ${touch && selected.size > 0 ? 'has-checks' : ''}`}
          ref={main}
          tabIndex={0}
          onPointerDown={onMainPointerDown}
          onContextMenu={(e) => {
            if ((e.target as HTMLElement).closest('.fm-item')) return
            setSelected(new Set())
            openContextMenu(e, backgroundMenu())
          }}
          style={{ ['--tile' as string]: `${tileWidth}px`, ['--icon' as string]: `${iconSize}px` }}
        >
          {prefs.view === 'list' && (
            <div className="fm-list-head">
              {(
                [
                  ['Name', 'az', 'za', 'name'],
                  ['Size', 'largest', 'smallest', 'size'],
                  ['Modified', 'newest', 'oldest', 'date'],
                  ['Type', 'type', 'type', 'type'],
                ] as [string, Sort, Sort, string][]
              ).map(([label, a, b, col]) => (
                <button key={label} onClick={() => setPrefs({ sort: prefs.sort === a ? b : a })} className={`fm-head-${col} ${prefs.sort === a || prefs.sort === b ? 'is-sorted' : ''}`}>
                  {label}
                  {prefs.sort === a ? ' ↓' : prefs.sort === b && a !== b ? ' ↑' : ''}
                </button>
              ))}
            </div>
          )}
          {isSf(path) && path !== SF && sfDir.status === 423 ? (
            <Unlock repo={parseSf(path)!.repo} />
          ) : isSf(path) && path !== SF && sfDir.error ? (
            <div className="fm-empty fm-sf-state">
              {sfDir.status === 404 && places && PLACES.some((p) => places[p.id] === path) ? (
                <>
                  <p>
                    {libraryName(parseSf(path)!.repo)} has no {path.split('/').pop()} folder (any more).
                  </p>
                  <span className="office-actions">
                    <button className="btn btn-small btn-primary" onClick={() => makeFolder(path).then(() => refreshDirs(path)).catch((e: Error) => setToast(e.message))}>
                      Create it
                    </button>
                    <button
                      className="btn btn-small"
                      onClick={() => {
                        const place = PLACES.find((p) => places[p.id] === path)!
                        void pickFolder({ title: `The folder for ${place.label}` }).then((p) => p && (setPlace(place.id, p), navigate(p)))
                      }}
                    >
                      Choose another…
                    </button>
                  </span>
                </>
              ) : (
                <>
                  <p>{sfDir.status === 404 ? 'That folder is not there (any more).' : sfDir.error}</p>
                  <button className="btn btn-small" onClick={sfDir.reload}>
                    Try again
                  </button>
                </>
              )}
            </div>
          ) : null}
          {path === TRASH && sfTrash && <SeafileTrash key={trashRepo ?? 'primary'} repo={trashRepo} onOpenFolder={navigate} toast={setToast} />}
          {items.map((item) => (
            <div
              key={item.path}
              ref={(el) => {
                if (el) tiles.current.set(item.path, el)
                else tiles.current.delete(item.path)
              }}
              className={`fm-item ${selected.has(item.path) ? 'is-selected' : ''} ${item.name.startsWith('.') ? 'is-hidden' : ''} ${clip?.op === 'move' && clip.paths.includes(item.path) ? 'is-cut' : ''} ${launcherOf(item) ? 'is-launcher' : ''}`}
              // Touch drags with a held finger instead (holdToDrag), which browsers do not do themselves.
              draggable={!touch && (item.sf ? !item.sf.library : canChange(item.path)) && renaming !== item.path}
              onDragStart={(e) => dragStart(e, item)}
              data-drop={item.kind === 'folder' && canWrite(item.path) ? item.path : undefined}
              onPointerDown={(e) => {
                pointer.current = e.pointerType
                if (e.pointerType === 'touch') holdToDrag(e, () => (renaming ? null : dragItems(item)), 'files')
                else if (item.kind !== 'folder' && (item.sf || inBrowser(item.path))) prepareDownload(item.path, item.size)
              }}
              onClick={(e) => clickItem(e, item)}
              // Touch opens on its own double tap (clickItem); this is the mouse's.
              onDoubleClick={() => pointer.current === 'mouse' && renaming !== item.path && openItem(item)}
              onContextMenu={(e) => {
                if (!selected.has(item.path)) setSelected(new Set([item.path]))
                openContextMenu(e, itemMenu(item))
              }}
              title={search !== null ? pretty(item.path) : launcherOf(item) ? `${shownName(item)} (${item.name})` : item.name}
            >
              {touch && selected.size > 0 && (
                <span
                  className={`fm-check ${selected.has(item.path) ? 'is-on' : ''}`}
                  role="checkbox"
                  aria-checked={selected.has(item.path)}
                  aria-label={`Select ${item.name}`}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation()
                    lastTap.current = null
                    const next = new Set(selected)
                    if (next.has(item.path)) next.delete(item.path)
                    else next.add(item.path)
                    setSelected(next)
                    setAnchor(item.path)
                  }}
                />
              )}
              <span className="fm-icon">
                <Thumb item={item} size={iconSize} gallery={prefs.view === 'gallery'} emblem={emblemOf(item)} launcher={launcherOf(item)} />
              </span>
              {renaming === item.path ? (
                <input
                  className="fm-rename"
                  defaultValue={shownName(item)}
                  autoFocus
                  spellCheck={false}
                  aria-label={`New name for ${shownName(item)}`}
                  // The name without its extension is selected, as in every file manager.
                  onFocus={(e) => {
                    const v = shownName(item)
                    const dot = item.kind === 'folder' || v !== item.name ? -1 : v.lastIndexOf('.')
                    e.currentTarget.setSelectionRange(0, dot > 0 ? dot : v.length)
                  }}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => e.stopPropagation()}
                  onKeyDown={(e) => {
                    e.stopPropagation()
                    if (e.key === 'Enter') e.currentTarget.blur()
                    if (e.key === 'Escape') {
                      e.currentTarget.value = shownName(item)
                      e.currentTarget.blur()
                    }
                  }}
                  onBlur={(e) => commitRename(item, e.currentTarget.value)}
                />
              ) : (
                <span className="fm-name">{prefs.view === 'grid' || prefs.view === 'gallery' ? middleEllipsis(shownName(item), captionChars) : shownName(item)}</span>
              )}
              {prefs.view === 'list' && (
                <>
                  <span className="fm-col fm-col-size">{item.kind === 'folder' ? (item.sf ? (item.sf.library ? formatSize(item.sf.library.size) : '') : `${item.size} items`) : formatSize(item.size)}</span>
                  <span className="fm-col fm-col-date">{new Date(item.mtime).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span>
                  <span className="fm-col fm-col-type">{launcherOf(item) ? 'Launcher' : KIND_LABEL[item.kind]}</span>
                </>
              )}
              {search !== null && prefs.view !== 'list' && !item.sf && <span className="fm-where">{prettyPath(item.path.split('/').slice(0, -1).join('/') || '/')}</span>}
            </div>
          ))}
          {!items.length && !(isSf(path) && (sfDir.error || sfDir.loading)) && !(path === TRASH && sfTrash) && (
            <p className="fm-empty">{search ? `Nothing matching “${search}” in ${pretty(path)}` : path === RECENT ? 'Files you open show up here.' : path === SF ? (libraries ? 'No libraries.' : 'Loading libraries…') : 'This folder is empty.'}</p>
          )}
          {isSf(path) && sfDir.loading && !sfDir.listing && !items.length && <p className="fm-empty">Loading…</p>}
          {marquee && <div className="fm-marquee" style={{ left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h }} />}
        </div>
        {pane && (
          <>
            <div
              className={`fm-pv-split ${dragWidth !== null ? 'is-dragging' : ''}`}
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize the preview"
              aria-valuemin={PREVIEW_MIN}
              aria-valuemax={PREVIEW_MAX}
              aria-valuenow={paneWidth}
              tabIndex={0}
              onPointerDown={onSplitDown}
              onDoubleClick={() => setPrefs({ previewWidth: PREVIEW_DEFAULT })}
              onKeyDown={(e) => {
                const step = e.shiftKey ? 50 : 10
                if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                  e.preventDefault()
                  e.stopPropagation()
                  setPrefs({ previewWidth: clampPane(paneWidth + (e.key === 'ArrowLeft' ? step : -step)) })
                }
              }}
            />
            <aside className="fm-pv" style={{ width: paneWidth }} aria-label="Preview">
              <FilesPreview
                item={previewItem}
                folder={{ name: crumbs[crumbs.length - 1]?.label ?? pretty(path), count: items.length }}
                trash={path === TRASH}
                onOpen={(i) => openItem(i as Item)}
                openLabel={previewItem?.kind === 'folder' ? 'Open folder' : undefined}
              />
            </aside>
          </>
        )}
      </div>

      <footer className="fm-status">
        <span>
          {items.length} item{items.length === 1 ? '' : 's'}
          {selectedItems().length > 0 && ` · ${selectedItems().length} selected${selectedSize ? ` (${formatSize(selectedSize)})` : ''}`}
          {writable && ' · writable'}
          {inBrowserHere && ` · this browser only · ${formatSize(browserBytes())} used`}
          {isSf(path) && path !== SF && sfDir.listing && (sfDir.listing.perm === 'rw' ? ` · ${libraryName(parseSf(path)!.repo)}` : ` · ${libraryName(parseSf(path)!.repo)} (read-only)`)}
        </span>
        <span>View size {prefs.zoom}%</span>
      </footer>

      {toast && <div className="fm-toast">{toast}</div>}
      {props && <Properties item={props} close={() => setProps(null)} pretty={pretty} />}
    </div>
  )
}

const SORTS = FILES_SORTS

function ViewMenu({ prefs, setPrefs, close }: { prefs: Prefs; setPrefs: (p: Partial<Prefs>) => void; close: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const onDown = (e: PointerEvent) => !ref.current?.parentElement?.contains(e.target as Element) && close()
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close()
    window.addEventListener('pointerdown', onDown, true)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('pointerdown', onDown, true)
      window.removeEventListener('keydown', onKey)
    }
  }, [close])
  const views: [View, string, string, string][] = [
    ['list', 'List', 'Ctrl+1', '☰'],
    ['grid', 'Grid', 'Ctrl+2', '▦'],
    ['compact', 'Compact', 'Ctrl+3', '▥'],
    ['gallery', 'Gallery', 'Ctrl+4', '▣'],
  ]
  return (
    <div className="fm-dropdown" ref={ref}>
      {views.map(([v, label, key, icon]) => (
        <button key={v} className="fm-dd-row" onClick={() => setPrefs({ view: v })}>
          <span className="fm-dd-check">{prefs.view === v ? '✓' : icon}</span>
          <span className="fm-dd-label">{label}</span>
          <span className="fm-dd-key">{key}</span>
        </button>
      ))}
      <div className="fm-dd-sep" />
      <div className="fm-dd-row fm-dd-zoom">
        <span className="fm-dd-check">⌕</span>
        <span className="fm-dd-label">Zoom</span>
        <button onClick={() => setPrefs({ zoom: Math.max(FILES_ZOOM_MIN, prefs.zoom - 10) })} aria-label="Zoom out">
          −
        </button>
        <span className="fm-dd-key">{prefs.zoom}%</span>
        <button onClick={() => setPrefs({ zoom: Math.min(FILES_ZOOM_MAX, prefs.zoom + 10) })} aria-label="Zoom in">
          +
        </button>
      </div>
      <div className="fm-dd-sep" />
      <p className="fm-dd-head">Sort by</p>
      {SORTS.map(([k, label]) => (
        <button key={k} className="fm-dd-row" onClick={() => setPrefs({ sort: k })}>
          <span className="fm-dd-check">{prefs.sort === k ? '✓' : ''}</span>
          <span className="fm-dd-label">{label}</span>
        </button>
      ))}
      <div className="fm-dd-sep" />
      <button className="fm-dd-row" onClick={() => setPrefs({ hidden: !prefs.hidden })}>
        <span className="fm-dd-check">{prefs.hidden ? '✓' : '◌'}</span>
        <span className="fm-dd-label">Show hidden files</span>
        <span className="fm-dd-key">Ctrl+H</span>
      </button>
    </div>
  )
}

function Properties({ item, close, pretty }: { item: Item; close: () => void; pretty: (p: string) => string }) {
  const isTmp = item.path.startsWith('/tmp/')
  const library = item.sf && (item.sf.library ?? getLibrary(item.sf.repo))
  const rows: [string, string][] = item.sf
    ? [
        ['Name', item.name],
        ['Location', item.sf.library ? 'Seafile' : pretty(parentOf(item.path))],
        ['Type', item.sf.library ? `Library${library?.encrypted ? ', encrypted' : ''}` : KIND_LABEL[item.kind]],
        ...(item.kind !== 'folder' ? [['Size', `${formatSize(item.size)} (${item.size.toLocaleString('en-GB')} bytes)`] as [string, string]] : item.sf.library ? [['Size', formatSize(item.sf.library.size)] as [string, string]] : []),
        ['Modified', item.mtime ? new Date(item.mtime).toLocaleString('en-GB') : '—'],
        ...(library ? [['Library', `${library.name}${library.owner && library.type !== 'mine' ? ` (${library.owner})` : ''}`] as [string, string], ['Access', library.permission === 'rw' ? 'Read and write' : 'Read-only'] as [string, string]] : []),
      ]
    : [
    ['Name', item.name],
    ['Location', item.trash ? 'Trash' : prettyPath(item.path.split('/').slice(0, -1).join('/') || '/')],
    ['Type', KIND_LABEL[item.kind]],
    ['Size', item.kind === 'folder' ? `${item.size} items` : `${formatSize(item.size)} (${item.size.toLocaleString('en-GB')} bytes)`],
    ['Modified', new Date(item.mtime).toLocaleString('en-GB')],
    ['Owner', `${HANDLE} (1000)`],
    ['Permissions', item.kind === 'folder' ? (isTmp ? 'drwxrwxrwt' : 'dr-xr-xr-x') : isTmp ? '-rw-rw-rw-' : '-r--r--r--'],
      ]
  return (
    <div className="fm-modal" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div className="fm-dialog" role="dialog" aria-label={`${item.name} properties`} onKeyDown={(e) => e.key === 'Escape' && close()}>
        <header>
          <span className="fm-dialog-icon">{item.kind === 'folder' ? <FolderIcon size={40} /> : <FileIcon size={40} kind={item.kind} name={item.name} />}</span>
          <strong>{item.name}</strong>
        </header>
        <dl>
          {rows.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
        <div className="fm-dialog-actions">
          <button className="btn btn-primary" autoFocus onClick={close}>
            Close
          </button>
        </div>
      </div>
    </div>
  )
}


/** An encrypted library: its password, once, for as long as Settings says (Seafile never sees it stored). */
function Unlock({ repo }: { repo: string }) {
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    unlock(repo, password)
      .catch((err: Error) => setError(err.message))
      .finally(() => setBusy(false))
  }
  return (
    <form className="fm-unlock" onSubmit={submit} onPointerDown={(e) => e.stopPropagation()}>
      <FolderIcon size={64} emblem="lock" />
      <p>
        <strong>{libraryName(repo)}</strong> is encrypted.
      </p>
      <SecretInput value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Library password" autoFocus required onKeyDown={(e) => e.stopPropagation()} />
      <button className="btn btn-primary" disabled={busy}>
        {busy ? 'Unlocking…' : 'Unlock'}
      </button>
      {error && <p className="t-red copyable">{error}</p>}
      <p className="muted">The password goes to Seafile and is not kept anywhere. It is asked again after the time set in Settings → Integrations.</p>
    </form>
  )
}
