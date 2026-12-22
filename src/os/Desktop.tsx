import './homeLayout.css'
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { openSticky } from '../apps/Sticky'
import { addLauncher, isLauncherApp, launch, launcherAt, launcherImage, launchersAreFiles, removeLauncher, updateLauncher, useLauncherFiles, useLaunchers, type Launcher } from '../data/launchers'
import { isLauncherName } from '../data/launcherFiles'
import { AppIcon } from './icons'
import { VideoThumb } from './VideoThumb'
import { createNote } from '../data/notes'
import { addWidgetItems } from '../widgets/registry'
import { projects } from '../data/profile'
import { HOME, kindOfName, type FileKind } from '../terminal/vfs'
import { pickAndUpload } from '../data/uploads'
import { isIcsName, isVcfName } from '../data/pimFiles'
import { getClipboard, setClipboard, openSeafile, refreshDirs, revalidateDir, setSeafilePrefs, useDir, useSeafileHome, useSeafilePrefs } from '../data/seafile'
import { deleteNoteFor as deleteNote, downloadFile as download, makeFile as createFile, makeFolder as mkdir, removePaths as deleteItems, renamePath as renameItem, transferPaths as transferItems } from '../data/fileOps'
import { dropIntoFolder, folderOp, undoLastMove, type Landed } from '../data/fileDrop'
import { beginPointerDrag, keysOf, useDropTarget, type DragItem, type PointerDrag } from './dnd'
import { listBrowser, useBrowserFiles } from '../data/browserfs'
import { whereIs } from '../data/mounts'
import { notify } from './notify'
import { cvMode } from './cvMode'
import { useAccount } from './account'
import { ask } from './Dialogs'
import { cancelTouchMenu, closeContextMenu, forgetSecondHold, isSecondHold, openContextMenu, openHeldMenu, ownTouchPress, primeSecondHold, TOUCH_HOLD_MS, touchSpoiled, type MenuItem } from './ContextMenu'
import { resetLayout, restoreIcons, trashIcons, updateDesktop, useDesktop, type IconPos } from './desktopStore'
import { openLink } from '../data/links'
import { useSwing } from './swing'
import { mobileWidgetEnvelope, widgetEnvelope } from './widgetLayout'
import { drawnHeight, drawnWidth, useWM, type AppId } from './wm'
import { freeHomeRect, iconLayout, deskBottomReserve, ICON_W, ICON_H, HOME_LEFT, HOME_TOP, type HomeRect } from './homeLayout'
import { watchBottomReserve } from './bottomReserve'
import { cellOnPreviousPage, dropCell, fromContentX, iconPages, joinX, localX, pageOfX, savedIconPage, takenCells, type PageObstacle } from './homePages'
import { addHomePage, edgeDwell, goToPage, homeScroller, homeUi, itemsOnPage, onPageRemoved } from './homePager'
import { HomePager, pageMenu } from './HomePager'
import { NOTE_APPS, notesHidden } from './deskPrefs'
import { useIsMobile } from './useIsMobile'
import { uiPoint, viewH, viewW } from './uiScale'

// A desktop that behaves like one: click to select, Ctrl/Shift-click to add, drag a marquee over
// empty space, drag icons around (they snap to a grid), double-click or Enter to open, F2 to
// rename, Delete to move to the Trash, and right-click for everything else.

export type DesktopIcon = {
  id: string
  label: string
  glyph: string
  /** A real logo, shown instead of the emoji glyph */
  image?: string
  /** `link`: a launcher of the visitor's own (src/data/launchers.ts) */
  kind: 'file' | 'folder' | 'project' | 'link'
  path: string
  open: { app: AppId; props?: Record<string, string> }
  terminal: string
  url?: string
  /** A file or folder in the Desktop folder (Seafile's, or the browser's): path is its path there */
  sf?: { dir: boolean }
  /** A launcher of your own; with `sf`, the .desktop file it is read from */
  launcher?: Launcher
  /** A video in the Desktop folder, shown as a frame from it (src/data/videoThumbs.ts): its version and bytes */
  video?: { version: string; size: number }
}

/** Emoji for what is in the Seafile Desktop folder, by kind. */
const SF_GLYPH: Partial<Record<FileKind, string>> = { folder: '📁', image: '🖼️', markdown: '📝', text: '📄', pdf: '📕', document: '📃', audio: '🎵', video: '🎬', archive: '🗜️', disc: '💿', link: '🔗' }

/** Menno's portfolio on the desktop: only on his CV page (src/os/cvMode.ts). */
const CV_ICONS = new Set(['projects', 'contributions', 'boltwarden', 'pepper', 'cv', 'readme'])

// Order is the default layout, top to bottom: folders, projects, then files. Folders and projects
// get capitalized names like apps; files keep their real file names.
export const DESKTOP_ICONS: DesktopIcon[] = ([
  { id: 'projects', label: 'Projects', glyph: '📁', kind: 'folder', path: '~/projects', open: { app: 'files', props: { path: `${HOME}/projects` } }, terminal: 'cd ~/projects && ls -l' },
  { id: 'contributions', label: 'Contributions', glyph: '📂', kind: 'folder', path: '~/contributions', open: { app: 'files', props: { path: `${HOME}/contributions` } }, terminal: 'cd ~/contributions && ls -l' },
  { id: 'games', label: 'Games', glyph: '🎮', kind: 'folder', path: '~/games', open: { app: 'files', props: { path: `${HOME}/games` } }, terminal: 'cd ~/games && ls -l' },
  ...(['boltwarden', 'pepper'] as const).map((slug) => {
    const p = projects.find((x) => x.slug === slug)!
    return {
      id: slug,
      label: p.name,
      glyph: slug === 'boltwarden' ? '🔐' : '🌶️',
      image: slug === 'boltwarden' ? '/icons/boltwarden.svg' : undefined,
      kind: 'project' as const,
      path: `~/projects/${slug}`,
      open: { app: 'projects' as const, props: { slug } },
      terminal: `cat ~/projects/${slug}/README.md`,
      url: p.url,
    }
  }),
  { id: 'cv', label: 'cv.md', glyph: '📄', kind: 'file', path: '~/cv.md', open: { app: 'zed', props: { path: `${HOME}/cv.md`, view: 'preview' } }, terminal: 'cat ~/cv.md' },
  { id: 'readme', label: 'README.md', glyph: '📝', kind: 'file', path: '~/README.md', open: { app: 'zed', props: { path: `${HOME}/README.md`, view: 'preview' } }, terminal: 'cat ~/README.md' },
] as DesktopIcon[]).filter((i) => cvMode() || !CV_ICONS.has(i.id))

const CELL_W = ICON_W
const CELL_H = ICON_H
const TOP = HOME_TOP
const LEFT = HOME_LEFT
function gridSize() {
  return { cols: Math.max(1, Math.floor((viewW() - LEFT * 2) / CELL_W)), rows: Math.max(1, Math.floor((viewH() - TOP - deskBottomReserve()) / CELL_H)) }
}
const rightX = () => LEFT + (gridSize().cols - 1) * CELL_W
const toPx = (p: IconPos) => ({ x: (p.page ?? 0) * viewW() + rightX() - p.col * CELL_W, y: TOP + p.row * CELL_H })
const key = (p: IconPos) => `${p.col},${p.row}`

/**
 * Several icons dragged at once gather in a pile under the pointer, like Finder's, the grabbed one
 * on top. The pile is their arrangement shrunk: each icon sits off the grabbed one in the
 * direction it really is, a quarter as far (and no further than PILE_REACH), so you can see the
 * shape they will fan back out into. `dx`/`dy` is how far the icon is from the grabbed one; `k`
 * is its place in the pile, 0 on top.
 */
const PILE_SCALE = 0.25
const PILE_REACH = 52
const pileOffset = (dx: number, dy: number, k: number) => {
  const shrink = (v: number) => Math.max(-PILE_REACH, Math.min(PILE_REACH, v * PILE_SCALE))
  return { x: shrink(dx), y: shrink(dy), tilt: k ? (k % 2 ? 1 : -1) * 1.5 : 0 }
}

/** Explicit moves keep their requested overflow row, then find a nearby free cell. */
function snap(x: number, y: number, taken: Set<string>, obstacles: HomeRect[] = []): IconPos {
  const { cols } = gridSize()
  const occupied = [...obstacles, ...[...taken].map((k) => {
    const [col, row] = k.split(',').map(Number)
    return { ...toPx({ col, row }), w: CELL_W, h: CELL_H }
  })]
  const r = freeHomeRect({ x, y, w: CELL_W, h: CELL_H }, occupied,
    LEFT * 2 + cols * CELL_W, viewH(), CELL_W, CELL_H, true)
  return { col: Math.round((rightX() - r.x) / CELL_W), row: Math.round((r.y - TOP) / CELL_H) }
}

type Drag =
  | { kind: 'icons'; startX: number; startY: number; ids: string[]; moved: boolean; clickedId: string; additive: boolean; /** Finding targets under the pointer (src/os/dnd.ts) */ out?: PointerDrag }
  | { kind: 'marquee'; startX: number; startY: number; base: Set<string> }

export function Desktop() {
  const wm = useWM()
  const desk = useDesktop()
  // A phone with its notes put away shows the icons as a grid of tiles, opened with a tap.
  // Both hooks every render (not `mobile && hidden`): a screen crossing the phone width would
  // otherwise change the order of hooks.
  const mobile = useIsMobile()
  const hidden = notesHidden.use()
  const phoneGrid = mobile
  const suppressTap = useRef(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [offset, setOffset] = useState({ dx: 0, dy: 0 })
  const [marquee, setMarquee] = useState<{ x: number; y: number; w: number; h: number } | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [viewport, setViewport] = useState(0)
  const drag = useRef<Drag | null>(null)
  const holdRef = useRef<{ armed: boolean; el: HTMLElement; startX: number; startY: number; x: number; y: number; stop: () => void } | null>(null)
  const lastMove = useRef<ReactPointerEvent | null>(null)
  // A new page only when the last one holds something: dwelling on an empty last page just stays there.
  const dwell = useRef(edgeDwell(() => itemsOnPage(homeUi.get().count - 1) > 0))
  const moveRef = useRef<(e: ReactPointerEvent) => void>(() => {})
  useEffect(() => () => holdRef.current?.stop(), [])
  useEffect(() => watchBottomReserve(), [])
  // Mirrors `offset` so pointerup sees the last move even if no render happened in between.
  const offsetRef = useRef({ dx: 0, dy: 0 })
  const surface = useRef<HTMLDivElement>(null)
  // Dragged icons sway (--swing on the surface, used by the selected icons).
  const swing = useSwing(surface, 'icons')
  // Just dropped: icons already in their new cell, still drawn where they were let go, so they
  // glide the last bit instead of jumping back to where they started.
  const [settle, setSettle] = useState<Record<string, { dx: number; dy: number }> | null>(null)

  const launchers = useLaunchers()
  useLauncherFiles()
  const [broken, setBroken] = useState<Set<string>>(new Set())
  // Launchers on the desktop: .desktop files in its folder when launchers are files (signed in),
  // else the list kept in this browser.
  const filesMode = launchersAreFiles()
  const linkIcon = (l: Launcher): DesktopIcon => ({
    id: `launcher:${l.id}`,
    label: l.label,
    glyph: l.glyph ?? (l.app ? '▦' : '🔗'),
    image: l.glyph ? undefined : launcherImage(l),
    kind: 'link',
    path: l.file ?? l.url,
    open: { app: 'settings', props: { section: 'launchers' } },
    terminal: l.file ? `cat ${l.file}` : `curl -sI ${l.url}`,
    url: l.url,
    sf: l.file ? { dir: false } : undefined,
    launcher: l,
  })
  const linkIcons = filesMode ? [] : launchers.filter((l) => l.desktop !== false && !l.file).map(linkIcon)
  // With Seafile as home, its Desktop folder (as in Files) joins the site's icons and your launchers.
  const { home: sfHome, places } = useSeafileHome()
  const { siteIcons, officeDesktop } = useSeafilePrefs()
  const account = useAccount()
  // New Document and friends, when OnlyOffice is set up and asked for on the desktop.
  const officeIcons: DesktopIcon[] =
    officeDesktop && account.seafile?.office
      ? [
          { id: 'office:docx', label: 'New Document', glyph: '📝', kind: 'file', path: 'New Document', open: { app: 'newdoc' }, terminal: '' },
          { id: 'office:xlsx', label: 'New Spreadsheet', glyph: '📊', kind: 'file', path: 'New Spreadsheet', open: { app: 'newsheet' }, terminal: '' },
          { id: 'office:pptx', label: 'New Presentation', glyph: '📽️', kind: 'file', path: 'New Presentation', open: { app: 'newslides' }, terminal: '' },
        ]
      : []
  const seafileDesktop = sfHome && places ? places.desktop : null
  // Without Seafile as home, ~/Desktop is kept in this browser: its files are on the desktop too.
  useBrowserFiles()
  const browserDesk = !seafileDesktop ? whereIs(`${HOME}/Desktop`) : null
  const browserDesktop = browserDesk?.kind === 'browser' ? `${HOME}/Desktop` : null
  /** The folder the desktop shows and drops into: Seafile's Desktop, or the browser's. */
  const sfDesktop = seafileDesktop ?? browserDesktop
  const sfDir = useDir(seafileDesktop, 15_000)
  useEffect(() => {
    if (!seafileDesktop) return
    const again = () => document.visibilityState === 'visible' && revalidateDir(seafileDesktop)
    const t = setInterval(again, 60_000)
    window.addEventListener('focus', again)
    return () => {
      clearInterval(t)
      window.removeEventListener('focus', again)
    }
  }, [seafileDesktop])
  const entries = browserDesk?.kind === 'browser' ? listBrowser(browserDesk.path).map((e) => ({ name: e.path.split('/').pop()!, dir: e.dir, mtime: e.mtime, size: e.size })) : (sfDir.listing?.entries ?? [])
  const byFile = new Map(launchers.filter((l) => l.file).map((l) => [l.file!, l]))
  const sfIcons = entries
    .filter((e) => !e.name.startsWith('.'))
    .flatMap<DesktopIcon>((e) => {
      // A .desktop file shows as the launcher it is (its name and icon), not as a file; one still
      // being read shows once it is.
      if (!e.dir && isLauncherName(e.name) && sfDesktop) {
        const at = `${sfDesktop}/${e.name}`
        const l = byFile.get(at) ?? launcherAt(at, e.mtime)
        if (l) return [linkIcon(byFile.has(at) ? l : { ...l, desktop: true })]
        if (l === undefined) return []
      }
      const kind = kindOfName(e.name, e.dir)
      // Spreadsheets and presentations get their own picture; other Office files the document one.
      const glyph = /\.(xlsx?|xlsm|ods|csv|numbers)$/i.test(e.name) ? '📊' : /\.(pptx?|ppsx|odp|key)$/i.test(e.name) ? '📽️' : (SF_GLYPH[kind] ?? '📄')
      const video = !e.dir && kind === 'video' ? { version: `${e.mtime}-${e.size}`, size: e.size } : undefined
      return [{ id: `sf:${e.name}`, label: e.name, glyph, kind: e.dir ? 'folder' : 'file', path: `${sfDesktop}/${e.name}`, open: { app: 'files' }, terminal: '', sf: { dir: e.dir }, video } satisfies DesktopIcon]
    })
  // The site's own icons stay unless switched off (then the desktop is just the Seafile Desktop folder and launchers).
  const siteShown = !seafileDesktop || siteIcons
  const visible = [...(siteShown ? DESKTOP_ICONS.filter((i) => !desk.trashed.includes(i.id)) : []), ...sfIcons, ...officeIcons, ...linkIcons]
  const noteWindows = wm.windows.filter((w) => NOTE_APPS.has(w.app) && !w.minimized && wm.shown(w))
  // A phone has pages (homePages.ts): its icons keep clear of that page's widgets, hidden or not,
  // so putting the widgets away and back never moves an icon.
  const pageObstacles: PageObstacle[] = mobile ? noteWindows.map((w) => ({ page: pageOfX(w.x), rect: mobileWidgetEnvelope({ x: localX(w.x), y: w.y, w: w.w, h: w.h }, drawnWidth(w.pid), drawnHeight(w.pid)) })) : []
  const pageObstacleKey = JSON.stringify(pageObstacles)
  const obstacles = hidden || mobile ? [] : noteWindows.map((w) => widgetEnvelope(w, drawnWidth(w.pid), drawnHeight(w.pid)))
  const obstacleKey = JSON.stringify(obstacles)
  const storedPositions = mobile ? desk.mobilePositions ?? desk.positions : desk.positions
  const positions: Record<string, IconPos> = useMemo(() => mobile
    ? iconPages(visible.map((i) => i.id), storedPositions, viewW(), viewH(), pageObstacles)
    : iconLayout(visible.map((i) => i.id), storedPositions, viewW(), viewH(), obstacles),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [visible.map((i) => i.id).join(), storedPositions, viewport, obstacleKey, pageObstacleKey, mobile])
  // A phone edit changes the icons in sight; the ones out of sight (trashed, hidden) keep their cells.
  const savePositions = (next: Record<string, IconPos>) => updateDesktop((s) => ({ ...s, ...(mobile ? { mobilePositions: { ...(s.mobilePositions ?? s.positions), ...next } } : { positions: next }) }))
  const extent = mobile ? undefined : Math.max(viewH(), ...Object.values(positions).map((p) => TOP + (p.row + 1) * CELL_H + deskBottomReserve()), ...obstacles.map((r) => r.y + r.h + deskBottomReserve()))

  // How many icons each page holds, for the page dots (which pages can be taken away).
  const iconCounts = useMemo(() => {
    const counts: number[] = []
    if (mobile) {
      for (const p of Object.values(positions)) counts[p.page ?? 0] = (counts[p.page ?? 0] ?? 0) + 1
      // Icons out of sight that can come back (trashed, or the site's own while hidden) still hold their page.
      const shown = new Set(visible.map((i) => i.id))
      const restorable = new Set([...desk.trashed, ...DESKTOP_ICONS.map((i) => i.id)])
      for (const [id, p] of Object.entries(storedPositions)) if (!shown.has(id) && restorable.has(id)) counts[savedIconPage(p)] = (counts[savedIconPage(p)] ?? 0) + 1
    }
    return Array.from(counts, (n) => n ?? 0)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [positions, mobile, storedPositions, desk.trashed])
  useEffect(() => { if (mobile) homeUi.set({ icons: iconCounts }) }, [iconCounts, mobile])

  // Taking an empty page away: the icons on later pages move down one. Everything is pinned
  // (page and cell) so nothing else is guessed again afterwards.
  // The ones out of sight (trashed, hidden) move with the rest, so showing them again finds them in place.
  useEffect(() => mobile ? onPageRemoved((removed) => updateDesktop((s) => ({ ...s,
    mobilePositions: {
      ...Object.fromEntries(Object.entries(s.mobilePositions ?? s.positions).map(([id, p]) => [id, savedIconPage(p) > removed ? cellOnPreviousPage(p) : p])),
      ...Object.fromEntries(Object.entries(positions).map(([id, p]) => [id, (p.page ?? 0) > removed ? { ...p, page: (p.page ?? 0) - 1 } : p])),
    } }))) : undefined, [mobile, positions])

  useEffect(() => {
    const onResize = () => setViewport((n) => n + 1)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  const label = (i: DesktopIcon) => desk.names[i.id] ?? i.label
  const launcherId = (i: DesktopIcon | string) => (typeof i === 'string' ? i : i.id).replace(/^launcher:/, '')
  const open = (i: DesktopIcon) => {
    if (i.launcher) return launch(i.launcher, wm)
    if (i.sf) return void openSeafile(wm, i.path, { dir: i.sf.dir }).catch((e: Error) => notify({ title: 'Could not open it', body: e.message }))
    ;(i.kind === 'folder' ? wm.openNew : wm.open)(i.open.app, { ...i.open.props, t: String(Date.now()) })
  }
  const newNote = () => openSticky(wm, createNote().id)
  const openInTerminal = (i: DesktopIcon) => wm.open('terminal', { run: i.terminal, t: String(Date.now()) })
  const selectedIcons = () => visible.filter((i) => selected.has(i.id))

  const sfPathOf = (id: string) => visible.find((i) => i.id === id)?.path
  const failed = (title: string) => (e: Error) => notify({ title, body: e.message })

  function moveToTrash(ids: string[]) {
    // New Document and friends just leave the desktop (Settings → Integrations → OnlyOffice brings them back).
    if (ids.some((id) => id.startsWith('office:'))) {
      setSeafilePrefs({ officeDesktop: false })
      ids = ids.filter((id) => !id.startsWith('office:'))
    }
    // Launchers are just removed (their .desktop file too); the trash is for the built-in icons.
    ids.filter((id) => id.startsWith('launcher:')).forEach((id) => removeLauncher(launcherId(id)))
    ids = ids.filter((id) => !id.startsWith('launcher:'))
    // Seafile's own files and folders are deleted there (into the library's trash), after asking.
    const sfPaths = ids.filter((id) => id.startsWith('sf:')).map(sfPathOf).filter((p): p is string => !!p)
    if (sfPaths.length) {
      const what = sfPaths.length === 1 ? sfPaths[0].split('/').pop() : `${sfPaths.length} items`
      void deleteNote(sfPaths)
        .then((note) => ask({ title: note.final ? `Delete ${what} for good?` : `Delete ${what}?`, body: note.body, confirm: 'Delete', danger: true }))
        .then((ok) => {
          if (ok) deleteItems(sfPaths).catch(failed('Could not delete it'))
        })
      ids = ids.filter((id) => !id.startsWith('sf:'))
    }
    trashIcons(ids)
    setSelected(new Set())
  }

  /** Pointer positions in the same scroll-content space as icon and marquee geometry. */
  const contentPoint = (e: { clientX: number; clientY: number }) => {
    const p = uiPoint(e)
    const scroller = surface.current?.parentElement
    return { x: p.x + (scroller?.scrollLeft ?? 0), y: p.y + (scroller?.scrollTop ?? 0) }
  }

  // --- pointer handling -----------------------------------------------------------------

  function onIconPointerDown(e: ReactPointerEvent, icon: DesktopIcon) {
    if (e.button !== 0 || renaming) return
    e.stopPropagation()
    suppressTap.current = false
    const additive = e.shiftKey || e.ctrlKey || e.metaKey
    let ids: string[]
    if (additive) {
      ids = [...selected, icon.id]
    } else if (selected.has(icon.id)) {
      ids = [...selected]
    } else {
      ids = [icon.id]
      setSelected(new Set(ids))
    }
    if (additive && !selected.has(icon.id)) setSelected(new Set(ids))
    // The grabbed icon first: it tops the pile and lands nearest the drop.
    ids = [icon.id, ...ids.filter((id) => id !== icon.id)]
    const at = contentPoint(e)
    drag.current = { kind: 'icons', startX: at.x, startY: at.y, ids, moved: false, clickedId: icon.id, additive }
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    if (mobile && e.pointerType === 'touch') armHold(e, icon)
  }

  /**
   * A finger on an icon on the phone: a swipe turns the page, a tap opens it, and only holding
   * still lifts it (a buzz). Lifted, the page stops following the finger and the icon does. A lift
   * never opens the menu: let go without moving, then hold the icon again within a few seconds
   * (SECOND_HOLD_MS) and that second hold opens its menu, with a second buzz.
   */
  function armHold(e: ReactPointerEvent, icon: DesktopIcon) {
    holdRef.current?.stop()
    const startX = e.clientX
    const startY = e.clientY
    const el = e.currentTarget as HTMLElement
    // The finger is this gesture's: no long press, and no contextmenu from the browser, on top of it.
    ownTouchPress(e.pointerId)
    const second = isSecondHold(el)
    const hold = { armed: false, el, startX, startY, x: startX, y: startY, stop: () => {} }
    const block = (t: TouchEvent) => hold.armed && t.cancelable && t.preventDefault()
    // The page turning under a still finger carries the icon with it.
    const rescroll = () => hold.armed && lastMove.current && moveRef.current(lastMove.current)
    const scroller = homeScroller()
    document.addEventListener('touchmove', block, { passive: false })
    scroller?.addEventListener('scroll', rescroll, { passive: true })
    const timer = setTimeout(() => {
      if (!drag.current || drag.current.kind !== 'icons') return
      // A second finger is a pinch or a two-finger scroll, never a hold.
      if (touchSpoiled()) return void (forgetSecondHold(), hold.stop(), (drag.current = null))
      suppressTap.current = true
      if (second) {
        forgetSecondHold()
        setSelected(new Set([icon.id]))
        // The icon stays where it is: the menu is this hold's whole job, and a finger moving
        // after it opened never drags.
        if (openHeldMenu(el, hold.x, hold.y)) return void (drag.current = null)
      }
      hold.armed = true
      try { navigator.vibrate?.(10) } catch { /* no vibration motor */ }
      homeScroller()?.classList.add('is-arranging')
      setSelected(new Set([icon.id]))
    }, TOUCH_HOLD_MS)
    hold.stop = () => {
      clearTimeout(timer)
      document.removeEventListener('touchmove', block)
      scroller?.removeEventListener('scroll', rescroll)
      scroller?.classList.remove('is-arranging')
      dwell.current.end()
      if (holdRef.current === hold) holdRef.current = null
    }
    holdRef.current = hold
  }

  function onSurfacePointerDown(e: ReactPointerEvent) {
    if (e.button !== 0 || e.target !== surface.current) return
    if (phoneGrid) return void setSelected(new Set())
    setRenaming(null)
    const base = e.shiftKey || e.ctrlKey || e.metaKey ? new Set(selected) : new Set<string>()
    setSelected(base)
    const at = contentPoint(e)
    drag.current = { kind: 'marquee', startX: at.x, startY: at.y, base }
    surface.current?.setPointerCapture(e.pointerId)
  }

  function onPointerMove(e: ReactPointerEvent) {
    const d = drag.current
    if (!d) return
    const hold = holdRef.current
    if (hold) {
      hold.x = e.clientX
      hold.y = e.clientY
      // Moved before the hold was up: a swipe. The page has the finger, not the icon.
      if (!hold.armed) {
        if (Math.hypot(e.clientX - hold.startX, e.clientY - hold.startY) > 8) {
          forgetSecondHold()
          hold.stop()
          drag.current = null
        }
        return
      }
      lastMove.current = e
      dwell.current.update(e.clientX)
    }
    // Page pixels, as the icons are placed in (the UI scale, uiScale.ts).
    const { x: px, y: py } = contentPoint(e)
    const dx = px - d.startX
    const dy = py - d.startY
    if (d.kind === 'icons') {
      if (!d.moved && Math.hypot(dx, dy) < 4) return
      if (!d.moved) {
        suppressTap.current = true
        swing.start(e.clientX)
        // Icons on the move: a finger resting again mid-drag is not a long press.
        cancelTouchMenu()
        // Folders, Files windows, the dock and the trash can take them; the desktop draws the
        // icons itself, so the ghost only shows once they are over something else.
        d.out = beginPointerDrag(itemsFor(d.ids), 'desktop', { ghost: 'away', home: surface.current })
      } else swing.move(e.clientX)
      d.moved = true
      document.body.classList.add('is-dragging')
      offsetRef.current = { dx, dy }
      setOffset({ dx, dy })
      d.out?.move(e.clientX, e.clientY, keysOf(e))
    } else {
      const rect = { x: Math.min(d.startX, px), y: Math.min(d.startY, py), w: Math.abs(dx), h: Math.abs(dy) }
      setMarquee(rect)
      const hit = new Set(d.base)
      for (const i of visible) {
        const p = toPx(positions[i.id])
        if (p.x < rect.x + rect.w && p.x + CELL_W - 8 > rect.x && p.y < rect.y + rect.h && p.y + CELL_H - 8 > rect.y) hit.add(i.id)
      }
      setSelected(hit)
    }
  }

  /** What dragging these icons carries: their files, launchers, or (for the trash) the icons themselves. */
  function itemsFor(ids: string[]): DragItem[] {
    return ids.flatMap<DragItem>((id) => {
      const i = visible.find((v) => v.id === id)
      if (!i || i.id.startsWith('office:')) return []
      const l = i.launcher
      if (l && i.sf) return [{ kind: 'file', path: i.path, name: i.path.split('/').pop()!, dir: false, launcher: { id: l.id, label: l.label, url: l.url, glyph: l.glyph, image: l.image, app: l.app } }]
      if (l) return [{ kind: 'launcher', id: l.id, label: l.label, url: l.url, glyph: l.glyph, image: l.image, app: l.app, props: l.props }]
      if (i.sf) return [{ kind: 'file', path: i.path, name: i.label, dir: i.sf.dir }]
      return [{ kind: 'icon', id: i.id, label: label(i), glyph: i.glyph }]
    })
  }

  /** The free cell nearest a point (`x` logical page space, `y` page pixels) on the phone's pages, clear of `except` and of widgets. */
  function mobileCell(x: number, y: number, except: Set<string>, extra: IconPos[] = []): IconPos | undefined {
    const others = [...visible.filter((i) => !except.has(i.id)).map((i) => positions[i.id]), ...extra].filter(Boolean)
    return dropCell(x, y, viewW(), viewH(), takenCells(others.map((c) => ({ page: c.page ?? 0, col: c.col, row: c.row })), viewW(), pageObstacles), Math.max(homeUi.get().count, 1))
  }

  moveRef.current = onPointerMove

  function onPointerUp(e?: ReactPointerEvent) {
    const d = drag.current
    drag.current = null
    const held = holdRef.current
    held?.stop()
    document.body.classList.remove('is-dragging')
    swing.end()
    if (d?.kind === 'marquee') {
      setMarquee(null)
      return
    }
    if (!d) return
    // Let go over something that takes them (a folder, a Files window, the dock): it has them now.
    const tookIt = d.out && e ? d.out.end(e.clientX, e.clientY, keysOf(e)) : (d.out?.cancel(), false)
    if (d.moved && tookIt) {
      offsetRef.current = { dx: 0, dy: 0 }
      setOffset({ dx: 0, dy: 0 })
      return
    }
    if (!d.moved) {
      // Lifted and put back down without moving: the next hold on this icon is its menu's.
      if (held?.armed && e) return void primeSecondHold(held.el)
      // A plain click on an already-selected icon narrows the selection to it; Ctrl-click toggles.
      if (d.additive && selected.has(d.clickedId) && d.ids.length > 1) setSelected(new Set([...selected].filter((s) => s !== d.clickedId)))
      else if (!d.additive) setSelected(new Set([d.clickedId]))
      return
    }
    if (mobile) {
      const id = d.ids[0]
      const from = positions[id]
      const p = toPx(from)
      // Where the finger is now, in the page space as it is scrolled right now.
      if (e) {
        const now = contentPoint(e)
        offsetRef.current = { dx: now.x - d.startX, dy: now.y - d.startY }
      }
      const at = mobileCell(fromContentX(p.x + offsetRef.current.dx, CELL_W, viewW(), Math.max(homeUi.get().count, 2)), p.y + offsetRef.current.dy, new Set([id]))
      // No pinned swap: the icon takes the nearest free cell; the others stay where they are.
      savePositions({ ...positions, [id]: at ?? from })
      offsetRef.current = { dx: 0, dy: 0 }
      setOffset({ dx: 0, dy: 0 })
      return
    }
    const moving = new Set(d.ids)
    const taken = new Set(visible.filter((i) => !moving.has(i.id)).map((i) => key(positions[i.id])))
    const next: Record<string, IconPos> = {}
    const from: Record<string, { dx: number; dy: number }> = {}
    // Each icon lands where it was before the drag, moved by as much as the pointer moved, so a
    // pile fans back out into the shape it had. The grabbed icon goes first, so it gets the cell
    // under the pointer; a cell already taken sends an icon to the nearest free one.
    const top = toPx(positions[d.clickedId])
    const drop = { x: top.x + offsetRef.current.dx, y: top.y + offsetRef.current.dy }
    d.ids.forEach((id, k) => {
      const p = toPx(positions[id])
      const cell = snap(p.x + offsetRef.current.dx, p.y + offsetRef.current.dy, taken, obstacles)
      taken.add(key(cell))
      next[id] = cell
      // It glides out from where it sat in the pile.
      const fan = d.ids.length > 1 ? pileOffset(p.x - top.x, p.y - top.y, k) : { x: 0, y: 0 }
      const to = toPx(cell)
      from[id] = { dx: drop.x + fan.x - to.x, dy: drop.y + fan.y - to.y }
    })
    // Pin every icon so the ones that did not move stay put too.
    savePositions({ ...positions, ...next })
    offsetRef.current = { dx: 0, dy: 0 }
    setOffset({ dx: 0, dy: 0 })
    setSettle(from)
  }

  /** Puts what was just dropped where it was let go, side by side. */
  function placeLanded(landed: Landed, at: { x: number; y: number }) {
    if (!landed.length) return
    const taken = new Set(visible.map((i) => key(positions[i.id])))
    const next: Record<string, IconPos> = {}
    const placed: IconPos[] = []
    landed.forEach((l, k) => {
      const scrolled = surface.current?.parentElement
      const cell = mobile
        ? mobileCell(fromContentX(at.x + (scrolled?.scrollLeft ?? 0) - CELL_W / 2 - k * CELL_W, CELL_W, viewW(), Math.max(homeUi.get().count, 2)), at.y - 30, new Set(), placed) ?? { page: 0, col: 0, row: 0 }
        : snap(at.x - CELL_W / 2 - k * CELL_W, at.y + (scrolled?.scrollTop ?? 0) - 30, taken, obstacles)
      placed.push(cell)
      taken.add(key(cell))
      next[l.launcherId ? `launcher:${l.launcherId}` : `sf:${l.path.split('/').pop()}`] = cell
    })
    savePositions({ ...storedPositions, ...positions, ...next })
  }

  // Dropping on the desktop: into its folder (files from Files windows and the computer, rows from
  // Archive, launchers and apps as .desktop files), or onto a folder icon (data-drop). The desktop's
  // own icons moved about are not drops: onPointerUp puts them in their new cells.
  const launcherDrop = (items: DragItem[]) => items.length > 0 && items.every((i) => i.kind === 'launcher' || i.kind === 'app')
  useDropTarget(surface, {
    accept: (d, spot) => {
      if (spot) return folderOp(d, spot)
      if (d.source === 'desktop') return null
      // Without a Desktop folder (a visitor), launchers and apps still go on the desktop, as before.
      if (!filesMode && launcherDrop(d.items)) return d.items.some((i) => i.kind === 'app' || (i.kind === 'launcher' && launchers.find((l) => l.id === i.id)?.desktop === false)) ? 'link' : null
      return sfDesktop ? folderOp(d, sfDesktop) : null
    },
    drop: (d, spot, op, at) => {
      if (spot) return void dropIntoFolder(d, spot, op)
      if (!filesMode && launcherDrop(d.items)) {
        const landed: Landed = []
        for (const i of d.items) {
          if (i.kind === 'launcher') updateLauncher(i.id, { desktop: true })
          if (i.kind === 'app') landed.push({ path: '', launcherId: addLauncher({ label: i.label, url: '', app: i.app }).id })
          else if (i.kind === 'launcher') landed.push({ path: '', launcherId: i.id })
        }
        return placeLanded(landed, at)
      }
      if (sfDesktop) void dropIntoFolder(d, sfDesktop, op).then((landed) => placeLanded(landed, at))
    },
    spring: (spot) => wm.openNew('files', { path: spot }),
  })

  // One frame drawn where they were dropped, then the offset eases to nothing (see .is-settling).
  useEffect(() => {
    if (!settle) return
    let frame = requestAnimationFrame(() => (frame = requestAnimationFrame(() => setSettle(null))))
    return () => cancelAnimationFrame(frame)
  }, [settle])

  // --- keyboard ------------------------------------------------------------------------

  function onKeyDown(e: KeyboardEvent) {
    if (renaming) return
    const sel = selectedIcons()
    if (e.shiftKey && e.key.startsWith('Arrow') && sel.length === 1) {
      const id = sel[0].id
      const p = positions[id]
      const delta = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]
      if (delta) {
        const next = mobile
          ? mobileCell(fromContentX(toPx(p).x + delta[0] * CELL_W, CELL_W, viewW(), Math.max(homeUi.get().count, 2)), toPx(p).y + delta[1] * CELL_H, new Set([id])) ?? p
          : snap(toPx(p).x + delta[0] * CELL_W, toPx(p).y + delta[1] * CELL_H,
              new Set(visible.filter((i) => i.id !== id).map((i) => key(positions[i.id]))), obstacles)
        savePositions({ ...positions, [id]: next })
      }
    } else if (e.key === 'Enter' && sel.length) sel.forEach(open)
    else if ((e.key === 'Delete' || e.key === 'Backspace') && sel.length) moveToTrash(sel.map((i) => i.id))
    else if (e.key === 'F2' && sel.length === 1) setRenaming(sel[0].id)
    else if (e.key === 'Escape') setSelected(new Set())
    else if (e.key.toLowerCase() === 'z' && (e.ctrlKey || e.metaKey)) void undoLastMove()
    else if (e.key.toLowerCase() === 'a' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault()
      setSelected(new Set(visible.map((i) => i.id)))
    } else return
    e.preventDefault()
  }

  // --- context menus ---------------------------------------------------------------------

  /** On a phone every icon can also be sent to another page by its menu (the alternative to dragging it there). */
  function iconMenu(icon: DesktopIcon): MenuItem[] {
    const items = iconMenuBase(icon)
    if (!mobile || (selected.has(icon.id) && selected.size > 1)) return items
    return [...items, { separator: true }, pageMenu(positions[icon.id]?.page ?? 0, (page) => moveIconToPage(icon.id, page))]
  }

  function moveIconToPage(id: string, page: number) {
    if (page >= homeUi.get().count && addHomePage() === null) return
    const cell = mobileCell(joinX(page, rightX()), TOP, new Set([id]))
    if (cell) savePositions({ ...positions, [id]: cell })
    requestAnimationFrame(() => requestAnimationFrame(() => goToPage(cell?.page ?? page)))
  }

  function iconMenuBase(icon: DesktopIcon): MenuItem[] {
    const many = selected.has(icon.id) && selected.size > 1
    if (many) {
      const ids = [...selected]
      return [
        { label: `Open ${ids.length} items`, onSelect: () => selectedIcons().forEach(open) },
        { separator: true },
        { label: `Move ${ids.length} items to Trash`, shortcut: 'Del', danger: true, onSelect: () => moveToTrash(ids) },
      ]
    }
    if (icon.launcher) {
      const l = icon.launcher
      return [
        { label: l.app ? 'Open' : 'Open ↗', shortcut: '↵', onSelect: () => open(icon) },
        ...(l.url ? [{ label: 'Copy link', onSelect: () => navigator.clipboard?.writeText(l.url).catch(() => {}) }] : []),
        ...(l.file ? [{ label: 'Show in Files', onSelect: () => wm.openNew('files', { path: l.file!.split('/').slice(0, -1).join('/'), select: l.file }) }, { label: 'Edit the file in Xed', onSelect: () => void openSeafile(wm, l.file!, { how: 'zed' }) }] : []),
        { separator: true },
        { label: 'Rename', shortcut: 'F2', onSelect: () => setRenaming(icon.id) },
        { label: 'Edit launchers…', onSelect: () => wm.open('settings', { section: 'launchers', t: String(Date.now()) }) },
        { separator: true },
        { label: 'Remove launcher', shortcut: 'Del', danger: true, onSelect: () => moveToTrash([icon.id]) },
      ]
    }
    if (icon.sf) {
      const folder = icon.path.split('/').slice(0, -1).join('/')
      return [
        { label: 'Open', shortcut: '↵', onSelect: () => open(icon) },
        ...(icon.sf.dir
          ? []
          : [
              {
                label: 'Open with',
                submenu: [
                  ...(isIcsName(icon.path) ? [{ label: 'Calendar', onSelect: () => void openSeafile(wm, icon.path, { how: 'calendar' }) }] : []),
                  ...(isVcfName(icon.path) ? [{ label: 'Contacts', onSelect: () => void openSeafile(wm, icon.path, { how: 'contacts' }) }] : []),
                  { label: 'Xed', onSelect: () => void openSeafile(wm, icon.path, { how: 'zed' }) },
                  { label: 'Viewer', onSelect: () => void openSeafile(wm, icon.path, { how: 'viewer' }) },
                  { label: 'Preview', onSelect: () => void openSeafile(wm, icon.path, { how: 'preview' }) },
                  { label: 'Player', onSelect: () => void openSeafile(wm, icon.path, { how: 'player' }) },
                  { label: 'Omamp', onSelect: () => void openSeafile(wm, icon.path, { how: 'amp' }) },
                  { label: 'Office', onSelect: () => void openSeafile(wm, icon.path, { how: 'office' }) },
                ],
              },
              { label: 'Download', onSelect: () => void download(icon.path).catch((e: Error) => notify({ title: 'Could not download it', body: e.message })) },
            ]),
        { label: 'Show in Files', onSelect: () => wm.openNew('files', { path: folder, select: icon.path }) },
        { separator: true },
        { label: 'Rename', shortcut: 'F2', onSelect: () => setRenaming(icon.id) },
        { label: 'Delete', shortcut: 'Del', danger: true, onSelect: () => moveToTrash([icon.id]) },
      ]
    }
    if (icon.id.startsWith('office:'))
      return [
        { label: `${icon.label}`, shortcut: '↵', onSelect: () => open(icon) },
        { separator: true },
        { label: 'Remove from desktop', onSelect: () => moveToTrash([icon.id]) },
      ]
    return [
      { label: 'Open', shortcut: '↵', onSelect: () => open(icon) },
      { label: 'Open in Terminal', onSelect: () => openInTerminal(icon) },
      ...(icon.url ? [{ label: 'Visit website ↗', onSelect: () => openLink(icon.url!) }] : []),
      { separator: true },
      { label: 'Copy path', onSelect: () => navigator.clipboard?.writeText(icon.path).catch(() => {}) },
      { label: 'Rename', shortcut: 'F2', onSelect: () => setRenaming(icon.id) },
      ...(desk.names[icon.id] ? [{ label: 'Restore original name', onSelect: () => updateDesktop((s) => ({ ...s, names: Object.fromEntries(Object.entries(s.names).filter(([k]) => k !== icon.id)) })) }] : []),
      { separator: true },
      { label: 'Move to Trash', shortcut: 'Del', danger: true, onSelect: () => moveToTrash([icon.id]) },
    ]
  }

  /** A new Seafile folder or file where the desktop was right-clicked, named straight away. */
  function createHere(kind: 'folder' | 'file', at: { x: number; y: number }) {
    if (!sfDesktop) return
    const taken = new Set(sfIcons.map((i) => i.label))
    const base = kind === 'folder' ? 'New folder' : 'untitled.txt'
    let name = base
    for (let n = 2; taken.has(name); n++) name = kind === 'folder' ? `New folder ${n}` : `untitled-${n}.txt`
    const cell = mobile
      ? mobileCell(fromContentX(at.x - CELL_W / 2, CELL_W, viewW(), Math.max(homeUi.get().count, 2)), at.y - 30, new Set()) ?? { page: 0, col: 0, row: 0 }
      : snap(at.x - CELL_W / 2, at.y - 30, new Set(visible.map((i) => key(positions[i.id]))), obstacles)
    ;(kind === 'folder' ? mkdir(`${sfDesktop}/${name}`) : createFile(`${sfDesktop}/${name}`))
      .then((made) => {
        const id = `sf:${made.split('/').pop()}`
        savePositions({ ...storedPositions, ...positions, [id]: cell })
        setSelected(new Set([id]))
        setRenaming(id)
      })
      .catch(failed(kind === 'folder' ? 'Could not make the folder' : 'Could not make the file'))
  }

  function desktopMenu(at: { x: number; y: number }): MenuItem[] {
    const clip = getClipboard()
    return [
      ...(mobile ? [{ label: 'Edit home screen', onSelect: () => homeUi.set({ editing: true }) }, { separator: true } as MenuItem] : []),
      {
        label: 'New',
        submenu: [
          ...(sfDesktop
            ? [{ label: 'Folder', onSelect: () => createHere('folder', at) }, { label: 'Text file', onSelect: () => createHere('file', at) }, { separator: true } as MenuItem]
            : []),
          { label: 'Sticky note', onSelect: newNote },
          { label: 'Widget', submenu: addWidgetItems(wm) },
          { label: 'Launcher…', onSelect: () => wm.open('settings', { section: 'launchers', t: String(Date.now()) }) },
        ],
      },
      ...(sfDesktop
        ? [
            { label: 'Upload files…', onSelect: () => pickAndUpload(sfDesktop) },
            { label: 'Upload folder…', onSelect: () => pickAndUpload(sfDesktop, true) },
            ...(clip ? [{ label: `Paste ${clip.paths.length === 1 ? clip.paths[0].split('/').pop() : `${clip.paths.length} items`}`, onSelect: () => void transferItems(clip.op, clip.paths, sfDesktop).then(() => clip.op === 'move' && setClipboard(null)).catch(failed('Could not paste')) }] : []),
            { label: 'Show in Files', onSelect: () => wm.openNew('files', { path: sfDesktop }) },
          ]
        : []),
      { separator: true },
      { label: 'Select all', shortcut: 'Ctrl A', onSelect: () => setSelected(new Set(visible.map((i) => i.id))) },
      { label: 'Clean up icons', onSelect: () => resetLayout(mobile) },
      ...(seafileDesktop ? [{ label: 'Show the site’s icons', checked: siteIcons, onSelect: () => setSeafilePrefs({ siteIcons: !siteIcons }) }, { label: 'Refresh', onSelect: () => refreshDirs(seafileDesktop) }] : []),
      ...(desk.trashed.length && siteShown ? [{ label: `Put back ${desk.trashed.length} trashed icon${desk.trashed.length === 1 ? '' : 's'}`, onSelect: () => restoreIcons(desk.trashed) }] : []),
      { separator: true },
      {
        label: 'Open',
        submenu: [
          { label: 'Terminal', onSelect: () => wm.open('terminal') },
          { label: 'Files', onSelect: () => wm.openNew('files') },
          { label: 'Notebook', onSelect: () => wm.open('notebook') },
          ...(cvMode() ? [{ label: 'Activity', onSelect: () => wm.open('recents') }] : []),
          { label: 'About this system', onSelect: () => wm.open('about', { t: String(Date.now()) }) },
        ],
      },
    ]
  }

  return (
    <>
    <div
      ref={surface}
      className={`desk ${phoneGrid ? `is-home ${hidden ? 'is-home-icons' : ''}` : ''}`}
      style={{ minHeight: extent }}
      tabIndex={-1}
      onPointerDown={onSurfacePointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => onPointerUp()}
      onKeyDown={onKeyDown}
      onContextMenu={(e) => {
        if (e.target !== surface.current) return
        setSelected(new Set())
        openContextMenu(e, desktopMenu(contentPoint(e)))
      }}
    >
      {visible.map((icon) => {
        const p = toPx(positions[icon.id])
        const isSel = selected.has(icon.id)
        const dragging = isSel && (offset.dx || offset.dy)
        const landing = settle?.[icon.id]
        const d = drag.current?.kind === 'icons' ? drag.current : null
        const pile = dragging && d && d.ids.length > 1 ? d.ids : null
        const k = pile ? pile.indexOf(icon.id) : 0
        let transform: string | undefined
        if (dragging && pile) {
          const top = toPx(positions[pile[0]])
          const fan = pileOffset(p.x - top.x, p.y - top.y, k)
          transform = `translate(${top.x + offset.dx + fan.x - p.x}px, ${top.y + offset.dy + fan.y - p.y}px) rotate(${fan.tilt}deg)`
        } else if (dragging) transform = `translate(${offset.dx}px, ${offset.dy}px)`
        else if (landing) transform = `translate(${landing.dx}px, ${landing.dy}px)`
        return (
          <div
            key={icon.id}
            className={`desk-icon ${isSel ? 'is-selected' : ''} ${dragging ? 'is-moving' : ''} ${pile && k > 0 ? 'is-piled' : ''} ${landing ? 'is-settling' : ''}`}
            data-drop={icon.sf?.dir ? icon.path : undefined}
            style={{ left: p.x, top: p.y, transform, zIndex: pile ? 3 + pile.length - k : undefined }}
            tabIndex={0}
            role="button"
            aria-label={label(icon)}
            aria-selected={isSel}
            aria-keyshortcuts="Shift+ArrowUp Shift+ArrowDown Shift+ArrowLeft Shift+ArrowRight"
            title={label(icon)}
            onPointerDown={(e) => onIconPointerDown(e, icon)}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onDoubleClick={() => !phoneGrid && open(icon)}
            onClick={() => phoneGrid && !renaming && !suppressTap.current && open(icon)}
            onFocus={() => !selected.has(icon.id) && !drag.current && setSelected(new Set([icon.id]))}
            onContextMenu={(e) => {
              closeContextMenu()
              if (!selected.has(icon.id)) setSelected(new Set([icon.id]))
              openContextMenu(e, iconMenu(icon))
            }}
          >
            {/* A launcher that opens an app (X-MvL-App) wears that app's icon, unless it has an emoji of its own. */}
            {icon.launcher?.app && !icon.launcher.glyph && (!icon.launcher.image || broken.has(icon.id)) && isLauncherApp(icon.launcher.app) ? (
              <span className="desk-glyph">
                <AppIcon app={icon.launcher.app as AppId} size={44} tone />
              </span>
            ) : icon.video ? (
              <VideoThumb path={icon.path} version={icon.video.version} size={icon.video.size} className="desk-video" imgClassName="desk-thumb" fallback={<span className="desk-glyph">{icon.glyph}</span>} />
            ) : icon.image && !broken.has(icon.id) ? (
              <img className={`desk-img ${icon.kind === 'link' && !icon.launcher?.image ? 'is-favicon' : ''}`} src={icon.image} alt="" draggable={false} onError={() => setBroken((b) => new Set(b).add(icon.id))} />
            ) : (
              <span className="desk-glyph">{icon.glyph}</span>
            )}
            {renaming === icon.id ? (
              <input
                className="desk-rename"
                defaultValue={label(icon)}
                autoFocus
                onFocus={(e) => e.currentTarget.select()}
                onPointerDown={(e) => e.stopPropagation()}
                onKeyDown={(e) => {
                  e.stopPropagation()
                  if (e.key === 'Escape') setRenaming(null)
                  if (e.key === 'Enter') e.currentTarget.blur()
                }}
                onBlur={(e) => {
                  const v = e.currentTarget.value.trim().slice(0, 40)
                  if (v && v !== label(icon) && icon.launcher) updateLauncher(icon.launcher.id, { label: v })
                  else if (v && v !== label(icon) && icon.sf) {
                    // A Seafile file is renamed there; its place on the desktop goes with it.
                    const sf = icon.sf
                    renameItem(icon.path, v, sf.dir)
                      .then((made) => {
                        const id = `sf:${made.split('/').pop()}`
                        updateDesktop((s) => ({ ...s,
                          positions: { ...s.positions, ...((s.positions[icon.id] ?? (!mobile ? positions[icon.id] : undefined)) ? { [id]: s.positions[icon.id] ?? positions[icon.id] } : {}) },
                          ...(s.mobilePositions || mobile ? { mobilePositions: { ...s.mobilePositions, [id]: s.mobilePositions?.[icon.id] ?? positions[icon.id] } } : {}),
                        }))
                      })
                      .catch(failed('Could not rename it'))
                  } else if (v && v !== label(icon)) updateDesktop((s) => ({ ...s, names: { ...s.names, [icon.id]: v } }))
                  setRenaming(null)
                }}
              />
            ) : (
              <span className="desk-label">{label(icon)}</span>
            )}
            {pile && k === 0 && (
              <span className="desk-count" aria-hidden>
                {pile.length}
              </span>
            )}
          </div>
        )
      })}
      {marquee && <div className="marquee" style={{ left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h }} />}
    </div>
    {mobile && <HomePager />}
    </>
  )
}
