import { HOME_LEFT, HOME_TOP, HOME_GRID } from './homeLayout'
import { pageDock, PAGE_STRIDE, arrangePages, fitPhoneWidget, joinX, localX, mobileWidgetRect, pageOfX } from './homePages'
import { arrangeDesktop, mobileWidgetEnvelope } from './widgetLayout'
import { avoidWidgetOverlap, desktopLayoutPriority, mobileLayoutPriority } from './widgetLayoutPrefs'
import { closeGuards } from './closeGuards'
export { setCloseGuard } from './closeGuards'
import { projectWidget, widgetBounds, type Screen } from './widgetLayout'
import { widgetRunsOnPhone } from '../widgets/platform/phone'
import { installations } from '../widgets/platform/installations'
import { snapReserve } from './dockPrefs'
import { viewH, viewW } from './uiScale'
import { persistentProps } from './windowProps'
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useSyncExternalStore, type ReactNode } from 'react'
import { appHere } from './cvMode'
import { synced } from './synced'
import { mobileWidgetPageCounts, shiftMobilePagesAfter, phoneOrder, changeScreenWidgets, mobileWidgetPlaces, screenWidgets, changeSet, entriesOf, importLayoutWidgets, layoutGate, liveWidgets, newKey, nextAt, onImport, placedOnPhone, widgetPlaces, type WidgetPlace, type WidgetSet } from './widgetPlaces'
import { widgetMigrationUnresolved } from './accountSpace'
import { startupPrefs, useStartupPrefs } from './startup'
import { notify } from './notify'
import { opensMaximized } from './windowPrefs'
import { newTab } from './powerState'
import { rememberedWorkspace, moveTabWorkspace, startTabWorkspaces, stopTabWorkspaces, tabWorkspacePrefs, tabWorkspacesSupported, useTabWorkspaces } from './tabWorkspaces'

export type AppId = 'widgetworkshop' | 'terminal' | 'files' | 'viewer' | 'preview' | 'player' | 'pdf' | 'archive' | 'office' | 'newdoc' | 'newsheet' | 'newslides' | 'notes' | 'keys' | 'projects' | 'recents' | 'cv' | 'contact' | 'games' | 'zed' | 'trash' | 'notebook' | 'widget' | 'settings' | 'mcserver' | 'linkforge' | 'calendar' | 'agents' | 'amp' | 'tasks' | 'contacts' | 'photos' | 'mail' | 'weather' | 'git' | 'changelog' | 'about' | 'imagestudio' | 'videostudio' | 'artifacts' | 'bank'

export type WinState = {
  pid: number
  app: AppId
  x: number
  y: number
  w: number
  h: number
  z: number
  minimized: boolean
  maximized: boolean
  /** Bumped when an already-open app is asked to show something else (e.g. a project) */
  props: Record<string, string | undefined>
  openedAt: number
  /** Set while the window is snapped to a half or quarter of the screen */
  snap?: SnapZone
  /** The geometry to go back to when a snapped window is dragged away */
  restore?: Geometry
  /**
   * Where and how big the window was put (by dragging, resizing or a saved layout), before
   * fitting it to a smaller screen. Saved instead of the fitted geometry, so a visit from a small
   * window does not shrink every window for good.
   */
  want?: Geometry
  /** The screen `want` was put on (widgets): a resize shows its share of the room, not the same pixels. Unknown for older saves. */
  wantScreen?: Screen | null
  /**
   * The note's place in the phone layout's column of notes (stackOrder), once it has been moved
   * there by hand. Only the phone layout reads it; free-standing notes on a big screen ignore it.
   */
  stack?: number
  /**
   * The workspace the window lives on (1 to WORKSPACES). Notes and widgets have none: they are
   * part of the desktop and show on every workspace. Windows saved before workspaces are on 1.
   */
  ws?: number
  /**
   * A CV app's window (src/os/cvMode.ts) opened away from /cv, by the Minecraft widget, a
   * notification or the Activity button: it shows on every page. The CV apps' windows opened on
   * /cv stay there: the plain desktop keeps them aside and saves them back untouched.
   */
  anywhere?: true
}

/** How many workspaces there are, numbered from 1 like Omarchy's (Alt+1 to Alt+9 reach them all). */
export const WORKSPACES = 9

export type SnapZone = 'left' | 'right' | 'tl' | 'tr' | 'bl' | 'br'

const GAP = 10 // Omarchy's gaps_out; windows next to each other get the same gap between them
const BAR = 28

/** Where a snapped window goes, for the current viewport. */
export function snapRect(zone: SnapZone, vw = viewW(), vh = viewH()): Geometry {
  const x0 = GAP
  const y0 = BAR + GAP
  const w = vw - 2 * GAP
  const h = vh - BAR - 2 * GAP - snapReserve()
  const hw = Math.floor((w - GAP) / 2)
  const hh = Math.floor((h - GAP) / 2)
  const right = x0 + hw + GAP
  const bottom = y0 + hh + GAP
  switch (zone) {
    case 'left':
      return { x: x0, y: y0, w: hw, h }
    case 'right':
      return { x: right, y: y0, w: w - hw - GAP, h }
    case 'tl':
      return { x: x0, y: y0, w: hw, h: hh }
    case 'tr':
      return { x: right, y: y0, w: w - hw - GAP, h: hh }
    case 'bl':
      return { x: x0, y: bottom, w: hw, h: h - hh - GAP }
    case 'br':
      return { x: right, y: bottom, w: w - hw - GAP, h: h - hh - GAP }
  }
}

export type GeometryPatch = Partial<Geometry> & { snap?: SnapZone; restore?: Geometry; maximized?: boolean }

export type Geometry = { x: number; y: number; w: number; h: number }

/** Apps that only ever have one window; everything else can be opened again with "New window". */
export const SINGLE_INSTANCE = new Set<AppId>(['amp', 'notes', 'keys', 'trash', 'notebook', 'settings', 'mcserver', 'linkforge', 'weather', 'changelog', 'about', 'imagestudio', 'videostudio', 'bank'])

/**
 * Views that became apps of their own: the Image Studio was a tab of Agents, so an old link or
 * button asking Agents for `tab: 'studio'` opens the Image Studio app instead.
 */
export const movedApp = (app: AppId, props?: WinState['props']): [AppId, WinState['props'] | undefined] =>
  app === 'agents' && props?.tab === 'studio' ? ['imagestudio', props.t ? { t: props.t } : undefined] : [app, props]

/** Apps where opening always means a new one (New Document makes a new file each time); `create` says it is fresh. */
export const ALWAYS_NEW = new Set<AppId>(['newdoc', 'newsheet', 'newslides'])

/**
 * Apps whose windows each show one thing, named by this prop: opening the app with it focuses the
 * window already showing that thing, or opens another one (the arcade's games: one window per
 * game). Windows without it (the arcade itself) are reused among themselves as usual.
 */
export const INSTANCE_PROP: Partial<Record<AppId, string>> = { games: 'game', artifacts: 'installed' }

type Action =
  /** `maximized`: a new window opens maximized (Settings → Windows, on touch screens); a window
   * that was already open keeps its size. */
  | { type: 'open'; app: AppId; geometry: Geometry; props?: WinState['props']; newInstance?: boolean; maximized?: boolean }
  | { type: 'close'; pid: number }
  | { type: 'focus'; pid: number }
  | { type: 'minimize'; pid: number }
  | { type: 'toggleMax'; pid: number }
  | { type: 'setGeometry'; pid: number; geometry: GeometryPatch }
  | { type: 'setProps'; pid: number; props: WinState['props'] }
  | { type: 'restack'; pids: number[] }
  | { type: 'viewport'; width: number; height: number; phone: boolean; layout: { app: AppId; geometry: Geometry }[] }
  | { type: 'reset'; layout: { app: AppId; geometry: Geometry; props?: WinState['props'] }[]; ws?: number }
  | { type: 'restore'; windows: SavedWindow[] }
  | { type: 'workspace'; n: number }
  | { type: 'moveTo'; pid: number; n: number }
  /** This tab got workspace n of its own (null: it did not, and shares them). See os/tabWorkspaces.ts. */
  | { type: 'claim'; n: number | null }
  /** The workspaces other tabs have, which this tab does not go to. */
  | { type: 'away'; ws: number[] }
  /** The widgets on the desktop, from the synced set (src/os/widgetPlaces.ts): widget windows not
   * in it close, the ones missing open, the others move to where it says. */
  | { type: 'widgets'; list: WidgetShown[] }
  /** An empty phone page was taken away: notes and widgets on later pages move down one, nothing else about them changes. */
  | { type: 'shiftPage'; removed: number }

/** A widget as the synced set puts it on this screen (see widgetsShown). */
type WidgetShown = { id: string; kind: string; g: Geometry; /** The screen `g` was put on, when known */ screen?: Screen | null; minimized: boolean; stack?: number }

/** `touched` flips once the visitor moves, resizes or opens something; until then a viewport
 * change re-applies the opening layout instead of just clamping. `focused` is the window that
 * last received focus; it falls back to the frontmost one when that window closes or minimizes. */
type State = {
  windows: WinState[]
  nextPid: number
  topZ: number
  touched: boolean
  focused: number | null
  /** The workspace on screen. */
  ws: number
  /** Phone-sized screen: there is one workspace's worth of room, so every window counts as shown. */
  phone: boolean
  /** Counts what the visitor did (open, close, move, focus...), not what the screen size did to
   * the windows: only those changes are saved, so two screens don't keep overwriting each other. */
  edits: number
  /** Workspaces another tab of this browser has (one workspace per tab): this tab doesn't go
   * there, and a window sent there goes without the screen following it. */
  away: number[]
  /** While this tab is still finding a workspace of its own, the windows opened meanwhile (a
   * /?open= link): they go along to the workspace it gets. Null once it has one, or shares. */
  unplaced: number[] | null
  /** Where each widget goes in the stacking order when it shows (by widget id): the z it had in
   * the saved layout this state was restored from (see widgetMark). A widget without one goes
   * behind the windows. */
  widgetZ: Record<string, number>
}

/** Actions that are the visitor's own doing (as opposed to a viewport change or a restore). */
const USER_ACTIONS = new Set<Action['type']>(['open', 'close', 'focus', 'minimize', 'toggleMax', 'setGeometry', 'setProps', 'restack', 'moveTo', 'shiftPage'])

const isPhone = () => window.innerWidth < 720

/** The workspace a window lives on, or null for notes and widgets (they are on all of them). */
export const workspaceOf = (w: Pick<WinState, 'app' | 'ws'>): number | null => (NOTE_APPS.has(w.app) ? null : (w.ws ?? 1))

/** Whether a window is on the screen's workspace (minimized or not): always on a phone, where
 * every window is reachable as if there were just one workspace. A widget only shows on a phone when
 * its package says it works there (`phone: true`, see widgetRunsOnPhone); the others stay hidden. */
const onScreen = (state: Pick<State, 'ws' | 'phone'>, w: WinState) => !(state.phone && w.app === 'widget' && !widgetRunsOnPhone(w.props.kind, w.props.id)) && (state.phone || workspaceOf(w) === null || workspaceOf(w) === state.ws)

/** The frontmost window that shows on the current workspace, for focus to fall back to. */
const topShown = (state: Pick<State, 'ws' | 'phone'>, windows: WinState[]) =>
  windows.filter((w) => !w.minimized && onScreen(state, w)).reduce<WinState | null>((a, w) => (!a || w.z > a.z ? w : a), null)

// Which workspace is on screen is this browser's own business (another device can be looking at
// a different one), so it is kept here rather than in the synced window layout.
const WS_KEY = 'mvlos.workspace'
function savedWorkspace(): number {
  try {
    const n = Number(localStorage.getItem(WS_KEY))
    return Number.isInteger(n) && n >= 1 && n <= WORKSPACES ? n : 1
  } catch {
    return 1
  }
}
function saveWorkspace(n: number) {
  try {
    localStorage.setItem(WS_KEY, String(n))
  } catch {
    /* not kept */
  }
}


/** Whether a window is on a workspace another tab has. */
const isAway = (state: Pick<State, 'away'>, w: WinState) => {
  const n = workspaceOf(w)
  return n !== null && state.away.includes(n)
}

/** Opens the opening layout on an empty desk, as if nobody had touched it yet, on workspace `ws`. */
function fresh(layout: { app: AppId; geometry: Geometry; props?: WinState['props'] }[], ws = 1): State {
  let s: State = { windows: [], nextPid: 100, topZ: 10, touched: false, focused: null, ws, phone: isPhone(), edits: 0, away: [], unplaced: null, widgetZ: {} }
  for (const w of layout) s = reducer(s, { type: 'open', app: w.app, geometry: w.geometry, props: w.props })
  return { ...s, touched: false, edits: 0 }
}

// ---------------------------------------------------------------------------------------------
// Saved layouts: which windows are open, where, and what they show. Phones and bigger screens
// keep separate layouts, since one rarely fits the other.

export type SavedWindow = Geometry & Pick<WinState, 'app' | 'minimized' | 'maximized' | 'snap' | 'restore' | 'props' | 'stack' | 'ws' | 'anywhere'>

/** Whether a saved window shows on this page: everything does at /cv; elsewhere a CV app's window
 * only when it was opened away from /cv (see WinState.anywhere). */
const belongsHere = (w: Pick<SavedWindow, 'app' | 'anywhere'>) => appHere(w.app) || !!w.anywhere

/**
 * A widget's place in the stacking order, kept in the window layout among the windows (which are
 * saved back to front): only its id, no kind, so it is not a widget to move into the set
 * (importLayoutWidgets skips it) and releases before it ignore it. Where the widget is and what it
 * shows stay in the synced set of widgets (src/os/widgetPlaces.ts).
 */
const widgetMark = (id: string) => ({ app: 'widget', props: { id } }) as unknown as SavedWindow
const markOf = (w: SavedWindow): string | null => (w.app === 'widget' && !w.props?.kind && typeof w.props?.id === 'string' ? w.props.id : null)

/** Saved layouts from before widgets: a sticky was its own app. */
function migrate(w: SavedWindow): SavedWindow {
  return (w.app as string) === 'sticky' ? { ...w, app: 'widget', props: { kind: 'sticky', id: w.props.id } } : w
}

type LayoutStore = ReturnType<typeof synced<SavedWindow[] | null>>
let layout: LayoutStore | null = null
/** The saved layout for the kind of screen this page loaded on (null: the opening layout). It
 * stays the same store when the window is resized, so a narrowed desktop doesn't overwrite the
 * phone layout. */
export function layoutStore(): LayoutStore {
  // When this device and another both changed the layout, the change just made here wins.
  // A browser that never saved a layout to the account (signing in for the first time) takes the
  // account's instead: its opening windows must not replace the windows of every other device.
  layout ??= synced<SavedWindow[] | null>(`windows:${window.innerWidth < 720 ? 'mobile' : 'desktop'}`, null, {
    merge: (local) => local,
    yieldWhenNew: true,
    // Widgets in a layout an older release saved move into their own set before the merge above
    // can drop that layout.
    onIncoming: importLayoutWidgets,
  })
  return layout
}

function serialize(windows: WinState[]): SavedWindow[] {
  return windows
    .slice()
    .sort((a, b) => a.z - b.z)
    .map((w) => (w.app === 'widget' ? widgetMark(w.props.id ?? '') : {
      app: w.app,
      x: Math.round(w.want?.x ?? w.x),
      y: Math.round(w.want?.y ?? w.y),
      w: Math.round(w.want?.w ?? w.w),
      h: Math.round(w.want?.h ?? w.h),
      minimized: w.minimized,
      maximized: w.maximized,
      snap: w.snap,
      restore: w.restore,
      stack: w.stack,
      ws: workspaceOf(w) ?? undefined,
      anywhere: w.anywhere,
      props: persistentProps(w.app, w.props),
    }))
}

/** A state showing `saved`. Windows already open that match one (same app, same props) keep
 * their pid, so their app keeps running (a terminal keeps its history) and just moves. */
function restored(saved: SavedWindow[], current: WinState[] = [], ws = 1): State {
  // Widgets aren't part of the layout (src/os/widgetPlaces.ts): the ones on the desktop stay, and
  // go back where the layout's marks put them among the windows (behind them without one).
  const widgets = current.filter((w) => w.app === 'widget')
  const unused = current.filter((w) => w.app !== 'widget')
  const key = (w: { app: AppId; props: WinState['props'] }) => `${w.app}|${JSON.stringify(Object.entries(persistentProps(w.app, w.props)).sort())}`
  let pid = Math.max(100, ...current.map((w) => w.pid + 1))
  // Back to front, windows and widget marks in one count.
  let z = 10
  const widgetZ: Record<string, number> = {}
  const zOf = new Map<SavedWindow, number>()
  for (const w of saved) {
    const id = markOf(w)
    if (id !== null) widgetZ[id] ??= ++z
    else if (w.app !== 'widget') zOf.set(w, ++z)
  }
  const top = z
  const windows: WinState[] = saved.filter((w) => zOf.has(w)).map((w) => {
    const at = zOf.get(w)!
    const i = unused.findIndex((u) => key(u) === key(w))
    const same = i >= 0 ? unused.splice(i, 1)[0] : null
    const want = { x: w.x, y: w.y, w: w.w, h: w.h }
    w = { ...w, ws: NOTE_APPS.has(w.app) ? undefined : Math.min(WORKSPACES, Math.max(1, Math.round(w.ws ?? 1))) }
    return same ? { ...same, ...w, want, props: same.props, pid: same.pid, z: at } : { ...w, want, props: persistentProps(w.app, w.props), pid: pid++, z: at, openedAt: Date.now() }
  })
  const view = { ws, phone: isPhone() }
  const base: State = { windows, nextPid: pid, topZ: top, touched: true, focused: null, ...view, edits: 0, away: [], unplaced: null, widgetZ }
  const s = stacked(base, windows, widgets)
  return { ...s, focused: topShown(view, s.windows)?.pid ?? null }
}

function reducer(state: State, action: Action): State {
  const next = apply(state, action)
  return next !== state && USER_ACTIONS.has(action.type) ? { ...next, edits: state.edits + 1 } : next
}

function apply(state: State, action: Action): State {
  switch (action.type) {
    case 'reset': {
      // A tab with a workspace of its own starts over on it. Widgets are part of the desktop, not
      // windows: they stay.
      const list = state.windows.filter((w) => w.app === 'widget').map((w) => ({ id: w.props.id ?? '', kind: w.props.kind ?? '', g: w.want ?? { x: w.x, y: w.y, w: w.w, h: w.h }, screen: w.wantScreen, minimized: w.minimized, stack: w.stack }))
      return { ...showWidgets(fresh(action.layout, action.ws), list), away: state.away }
    }
    case 'widgets':
      return showWidgets(state, action.list)
    case 'shiftPage': {
      // Only the page moves: the saved width, height and place on the page stay as they are.
      const down = (x: number) => (pageOfX(x) > action.removed ? x - PAGE_STRIDE : x)
      return { ...state, touched: true, windows: state.windows.map((w) => (NOTE_APPS.has(w.app) && w.app !== 'widget' ? { ...w, x: down(w.x), ...(w.want ? { want: { ...w.want, x: down(w.want.x) } } : {}) } : w)) }
    }
    case 'restore':
      return { ...restored(action.windows, state.windows, state.ws), away: state.away, unplaced: state.unplaced }
    case 'workspace': {
      const n = Math.min(WORKSPACES, Math.max(1, action.n))
      if (n === state.ws || state.away.includes(n)) return state
      return { ...state, ws: n, focused: topShown({ ...state, ws: n }, state.windows)?.pid ?? null }
    }
    case 'claim': {
      // Windows opened while the tab was still looking come along to its workspace.
      const n = action.n
      if (n === null) return state.unplaced ? { ...state, unplaced: null } : state
      const along = new Set(state.unplaced)
      const windows = along.size ? state.windows.map((w) => (along.has(w.pid) && !NOTE_APPS.has(w.app) ? { ...w, ws: n } : w)) : state.windows
      return { ...state, ws: n, windows, unplaced: null, focused: topShown({ ...state, ws: n }, windows)?.pid ?? null }
    }
    case 'away':
      return action.ws.join() === state.away.join() ? state : { ...state, away: action.ws }
    case 'moveTo': {
      // Like Hyprland's movetoworkspace: the window goes, and the screen follows it there. To a
      // workspace another tab has, the window goes to that tab and this one stays where it is.
      const target = state.windows.find((w) => w.pid === action.pid)
      const n = Math.min(WORKSPACES, Math.max(1, action.n))
      if (!target || NOTE_APPS.has(target.app)) return state
      const z = state.topZ + 1
      const windows = state.windows.map((w) => (w.pid === action.pid ? { ...w, ws: n, z } : w))
      if (state.away.includes(n) && n !== state.ws) return { ...state, touched: true, topZ: z, windows, focused: topShown(state, windows)?.pid ?? null }
      return { ...state, touched: true, topZ: z, ws: n, windows, focused: target.minimized ? (topShown({ ...state, ws: n }, windows)?.pid ?? null) : target.pid }
    }
    case 'open': {
      const existing = reused(state, action.app, action.props, action.newInstance)
      // That window is in another tab: the caller says so (and offers to bring it over).
      if (existing && isAway(state, existing)) return state
      const z = state.topZ + 1
      if (existing) {
        // That window keeps its own props (a game's session), with the new ones on top.
        const key = INSTANCE_PROP[action.app]
        const thing = key ? action.props?.[key] : undefined
        const props = !action.props ? existing.props : thing !== undefined ? { ...existing.props, ...action.props } : { ...action.props }
        return {
          ...state,
          touched: true,
          topZ: z,
          // Its workspace comes on screen with it.
          ws: workspaceOf(existing) ?? state.ws,
          focused: existing.pid,
          windows: state.windows.map((w) => (w.pid === existing.pid ? { ...w, z, minimized: false, props } : w)),
        }
      }
      const win: WinState = {
        pid: state.nextPid,
        app: action.app,
        ...action.geometry,
        z,
        minimized: false,
        // Notes and widgets are part of the desktop, never maximized.
        maximized: !!action.maximized && !NOTE_APPS.has(action.app),
        props: action.props ?? {},
        openedAt: Date.now(),
        // New windows open on the workspace on screen; notes and widgets belong to all of them.
        ws: NOTE_APPS.has(action.app) ? undefined : state.ws,
        // A CV app opened away from /cv (the Minecraft widget, a notification): here, on every page.
        anywhere: appHere(action.app) ? undefined : true,
        // A widget added by hand is put where it opens, on this screen: that is its place, and a resize
        // shows its share of the room without changing it (projectWidget), before any drag or reload.
        ...(action.app === 'widget' ? { want: { ...action.geometry }, wantScreen: state.phone ? null : { vw: viewW(), vh: viewH() } } : {}),
      }
      return { ...state, touched: true, focused: win.pid, windows: [...state.windows, win], nextPid: state.nextPid + 1, topZ: z, unplaced: state.unplaced && [...state.unplaced, win.pid] }
    }
    case 'close':
      return { ...state, focused: state.focused === action.pid ? null : state.focused, windows: state.windows.filter((w) => w.pid !== action.pid) }
    case 'focus': {
      const target = state.windows.find((w) => w.pid === action.pid)
      if (!target) return state
      const ws = workspaceOf(target) ?? state.ws
      // On a workspace another tab has: the caller says so.
      if (ws !== state.ws && state.away.includes(ws)) return state
      if (target.z === state.topZ && !target.minimized && ws === state.ws) return state.focused === action.pid ? state : { ...state, focused: action.pid }
      const z = state.topZ + 1
      // Focusing a window on another workspace (from the dock, Spotlight) goes there.
      return { ...state, topZ: z, ws, focused: action.pid, windows: state.windows.map((w) => (w.pid === action.pid ? { ...w, z, minimized: false } : w)) }
    }
    case 'minimize':
      return { ...state, focused: state.focused === action.pid ? null : state.focused, windows: state.windows.map((w) => (w.pid === action.pid ? { ...w, minimized: true } : w)) }
    case 'toggleMax':
      return { ...state, windows: state.windows.map((w) => (w.pid === action.pid ? { ...w, maximized: !w.maximized } : w)) }
    case 'setGeometry':
      return {
        ...state,
        touched: true,
        windows: state.windows.map((w) => {
          if (w.pid !== action.pid) return w
          const next = { ...w, ...action.geometry }
          // Moved or resized by hand (not snapped or maximized): that is where it should be from now on.
          // A widget put by hand is put on this screen: that is its new place, whatever it was before.
          return next.snap || next.maximized ? next : { ...next, want: { x: next.x, y: next.y, w: next.w, h: next.h }, ...(w.app === 'widget' ? { wantScreen: { vw: viewW(), vh: viewH() } } : {}) }
        }),
      }
    case 'setProps':
      return { ...state, windows: state.windows.map((w) => (w.pid === action.pid ? { ...w, props: { ...w.props, ...action.props } } : w)) }
    case 'restack': {
      const at = new Map(action.pids.map((pid, i) => [pid, i]))
      return { ...state, touched: true, windows: state.windows.map((w) => (at.has(w.pid) ? { ...w, stack: at.get(w.pid) } : w)) }
    }
    case 'viewport': {
      const { width, height } = action
      return {
        ...state,
        phone: action.phone,
        windows: state.windows.map((w) => {
          if (w.app === 'widget') {
            if (!action.phone) return { ...w, ...projectWidget(w.want ?? w, w.wantScreen, width, height) }
            // A phone page is only as wide as the screen: shown narrower (and kept on its page) when
            // it is smaller than the widget, wide again when it grows back; the saved place is untouched.
            return { ...w, ...fitPhoneWidget(w.want ?? w, width) }
          }
          if (w.snap) return { ...w, ...snapRect(w.snap, width, height) }
          const fresh = !state.touched && action.layout.find((l) => l.app === w.app)
          // Fitted from where it was put, not from an earlier fitting: a bigger screen gets it back as it was.
          const g = fresh ? fresh.geometry : (w.want ?? w)
          if (NOTE_APPS.has(w.app) && !w.maximized) return { ...w, want: fresh ? undefined : (w.want ?? { x: w.x, y: w.y, w: w.w, h: w.h }), ...fitNote(g, width, height, action.phone, drawnHeights.get(w.pid)) }
          const ww = Math.max(240, Math.min(g.w, width - 16))
          const hh = Math.max(160, Math.min(g.h, height - 140))
          return { ...w, want: fresh ? undefined : (w.want ?? { x: w.x, y: w.y, w: w.w, h: w.h }), w: ww, h: hh, x: Math.min(Math.max(g.x, 8 - ww + 120), width - 120), y: Math.min(Math.max(g.y, 40), height - 80) }
        }),
      }
    }
  }
}

/**
 * The window opening `app` would bring forward instead of opening another: the app's frontmost
 * one, unless a new one was asked for. An app with an instance prop only reuses the window
 * showing the same thing, and a thing never gets a second window. An app that can have more
 * windows leaves the ones in other tabs alone (it opens one here); one that can't (Settings, a
 * game) still finds its window there.
 */
function reused(state: State, app: AppId, props: WinState['props'] | undefined, newInstance?: boolean): WinState | undefined {
  const key = INSTANCE_PROP[app]
  const thing = key ? props?.[key] : undefined
  const single = SINGLE_INSTANCE.has(app) || thing !== undefined
  if (newInstance && !single) return undefined
  return state.windows.filter((w) => w.app === app && (!key || w.props[key] === thing) && (single || !isAway(state, w))).sort((a, b) => b.z - a.z)[0]
}

/** Notes (the headline note, the shortcuts, sticky and other widgets): the windows with note chrome. */
export const NOTE_APPS = new Set<AppId>(['notes', 'keys', 'widget'])

/**
 * The notes in the order the phone layout stacks them, top to bottom: the ones moved by hand by
 * their place (stack), then the rest in the order they are kept in (the order they were opened),
 * so a note added later goes to the bottom.
 */
export function stackOrder(windows: WinState[]): number[] {
  return windows
    .map((w, i) => ({ w, i }))
    .filter(({ w }) => NOTE_APPS.has(w.app))
    .sort((a, b) => (a.w.stack ?? Infinity) - (b.w.stack ?? Infinity) || a.i - b.i)
    .map(({ w }) => w.pid)
}
/** How tall each note is drawn (pid → px): a long note runs on below its box (Window.tsx measures it). */
const drawnWidths = new Map<number, number>()
const drawnHeights = new Map<number, number>()
export const drawnWidth = (pid: number) => drawnWidths.get(pid)
export const drawnHeight = (pid: number) => drawnHeights.get(pid)
export function setDrawnSize(pid: number, size: { w: number; h: number } | null) {
  if (size === null) { drawnWidths.delete(pid); drawnHeights.delete(pid) }
  else { drawnWidths.set(pid, size.w); drawnHeights.set(pid, size.h) }
}

/** Room around a note: notes hang at a slant of up to 3.5°, which takes their corners ~12px out. */
const NOTE_MARGIN = 16
const NOTE_TOP = 28 + NOTE_MARGIN

/**
 * Where a note goes on a screen of this size: never hanging off an edge, made smaller when the
 * screen is smaller than the note. Phones scroll the desktop down, so there a note only has to
 * fit across and below the top bar.
 */
export function fitNote(g: Geometry, width: number, height: number, phone: boolean, drawn = g.h, pages = phone): Geometry {
  const w = Math.max(160, Math.min(g.w, width - 2 * NOTE_MARGIN))
  const h = phone ? g.h : Math.max(140, Math.min(g.h, height - NOTE_TOP - NOTE_MARGIN))
  // Kept clear of the bottom by what shows, which can be more than its box.
  const shown = Math.max(h, drawn)
  // Phones: fixed pages, x counts the page too (homePages.ts) and nothing hangs below the dock.
  if (pages) {
    const x = Math.max(NOTE_MARGIN, Math.min(localX(g.x), width - w - NOTE_MARGIN))
    return { w, h, x: joinX(pageOfX(g.x), x), y: Math.max(NOTE_TOP, Math.min(g.y, Math.max(NOTE_TOP, height - pageDock() - Math.min(shown, height - NOTE_TOP - pageDock())))) }
  }
  return {
    w,
    h,
    x: Math.max(NOTE_MARGIN, Math.min(g.x, width - w - NOTE_MARGIN)),
    y: phone ? Math.max(g.y, NOTE_TOP) : Math.max(NOTE_TOP, Math.min(g.y, height - shown - NOTE_MARGIN)),
  }
}

// ---------------------------------------------------------------------------------------------
// Widgets: their windows follow the synced set of widgets (src/os/widgetPlaces.ts), not the layout.

/** Where a window's `want` shows on this screen (a widget's place is kept as put on its own screen). */
export function wantedHere(w: WinState): Geometry | undefined {
  if (w.app !== 'widget' || !w.want || isPhone()) return w.want
  const shown = projectWidget(w.want, w.wantScreen, viewW(), viewH())
  // Placed in the scrollable area below the screen (past what a widget can travel): that row is
  // kept as put, for the widget that has priority (see displayWindows).
  const from = w.wantScreen
  const overflow = !from || widgetBounds(w.want, from.vw, from.vh).maxY < w.want.y - 1
  return overflow ? { ...shown, y: w.want.y } : shown
}
const sameScreen = (a?: Screen | null, b?: Screen | null) => (a?.vw ?? 0) === (b?.vw ?? 0) && (a?.vh ?? 0) === (b?.vh ?? 0)
const sameGeometry = (a: Geometry | undefined, b: Geometry) => !!a && Math.round(a.x) === Math.round(b.x) && Math.round(a.y) === Math.round(b.y) && Math.round(a.w) === Math.round(b.w) && Math.round(a.h) === Math.round(b.h)

/**
 * Where a widget from the set goes on this screen. A big screen puts it where it was put, moved
 * along with the screen's size when that was another one (a widget near the right edge stays
 * near the right edge), and fitted on after that. One placed on a phone has no place on a big
 * screen yet: it gets the usual spot for a new widget. Mobile has independent grid geometry;
 * older column layouts use their saved order for the initial grid rows.
 */
function widgetGeometry(p: WidgetPlace, i: number, phone: boolean, place: (n: number) => Geometry): { g: Geometry; screen: Screen | null } {
  if (phone) return { g: mobileWidgetRect(p, i, viewW(), viewH()), screen: null }
  // Saved before places knew their screen: used as they are, not worked out from a guess.
  if (p.screenUnknown) return { g: { x: p.x, y: p.y, w: p.w, h: p.h }, screen: null }
  if (placedOnPhone(p)) return { g: place(i), screen: { vw: viewW(), vh: viewH() } }
  // The place as it was put, on the screen it was put on; `projectWidget` shows it on this one.
  return { g: { x: p.x, y: p.y, w: p.w, h: p.h }, screen: p.vw > 0 && p.vh > 0 ? { vw: p.vw, vh: p.vh } : null }
}

/** The widgets of the set that this build knows, as this screen shows them. */
function widgetsShown(all: WidgetSet, phone: boolean, known: (kind: string) => boolean, place: (n: number) => Geometry): WidgetShown[] {
  // A widget's index is its place among all of the set's widgets, known kinds or not: it is what
  // the first phone edit freezes the old column's rows and pages by (migrateMobileWidgets), so
  // a kind this build does not know yet must not shift the ones after it.
  return (phone ? phoneOrder(all).map(([, p]) => p) : liveWidgets(all))
    .map((p, i) => ({ p, i }))
    .filter(({ p }) => known(p.kind))
    .map(({ p, i }) => ({ id: p.id, kind: p.kind, ...widgetGeometry(p, i, phone, place), minimized: !!p.minimized, stack: p.stack }))
}

/** The lowest z a window gets: the first one opened on an empty desk (fresh). Desktop icons being
 * dragged (z-index 2) stay behind every window. */
const LOWEST_Z = 11

/**
 * `state` showing `windows` and these widget windows (kept after them, in the order the phone's
 * column goes by), each put in the stacking order: where the layout it was restored from had it
 * (widgetZ), or else behind every window. A widget showing from the set (after a reload, or put
 * there by another device or tab) is not the visitor's doing, so it doesn't come to the front;
 * adding one or clicking it does.
 */
function stacked(state: State, windows: WinState[], widgets: WinState[]): State {
  const placed = widgets.map((w) => ({ ...w, z: state.widgetZ[w.props.id ?? ''] ?? NaN }))
  const behind = placed.filter((w) => Number.isNaN(w.z))
  let all = [...windows, ...placed]
  let topZ = state.topZ
  let widgetZ = state.widgetZ
  if (behind.length) {
    const low = Math.min(topZ + 1, ...all.filter((w) => !Number.isNaN(w.z)).map((w) => w.z))
    behind.forEach((w, i) => (w.z = low - behind.length + i))
    // Short of room below: everything moves up, in the same order.
    const lift = Math.max(0, LOWEST_Z - (low - behind.length))
    if (lift) {
      all = all.map((w) => ({ ...w, z: w.z + lift }))
      topZ += lift
      widgetZ = Object.fromEntries(Object.entries(widgetZ).map(([id, z]) => [id, z + lift]))
    }
  }
  for (const w of all) topZ = Math.max(topZ, w.z)
  return { ...state, windows: all, topZ, widgetZ }
}

/** `state` with exactly these widgets: windows keep their pid where the widget was already open. */
function showWidgets(state: State, list: WidgetShown[]): State {
  const wanted = new Map(list.map((p) => [p.id, p]))
  const seen = new Set<string>()
  let changed = false
  let pid = state.nextPid
  const fit = (g: Geometry, screen?: Screen | null) => (state.phone ? { ...g, ...fitPhoneWidget(g, viewW()) } : projectWidget(g, screen, viewW(), viewH()))
  const windows: WinState[] = []
  for (const w of state.windows) {
    if (w.app !== 'widget') {
      windows.push(w)
      continue
    }
    const p = w.props.id ? wanted.get(w.props.id) : undefined
    // Taken off the desktop elsewhere (or a second window of the same widget).
    if (!p || seen.has(p.id)) {
      changed = true
      continue
    }
    seen.add(p.id)
    if (sameGeometry(w.want ?? w, p.g) && sameScreen(w.wantScreen, p.screen) && w.minimized === p.minimized && w.stack === p.stack) windows.push(w)
    else {
      changed = true
      windows.push({ ...w, ...fit(p.g, p.screen), want: p.g, wantScreen: p.screen, minimized: p.minimized, stack: p.stack, snap: undefined, maximized: false })
    }
  }
  const added: WinState[] = []
  for (const p of list) {
    if (seen.has(p.id)) continue
    changed = true
    added.push({ pid: pid++, app: 'widget', ...fit(p.g, p.screen), want: p.g, wantScreen: p.screen, z: 0, minimized: p.minimized, maximized: false, props: { kind: p.kind, id: p.id }, openedAt: Date.now(), stack: p.stack })
  }
  if (!changed) return state
  const focused = windows.some((w) => w.pid === state.focused) ? state.focused : null
  return { ...stacked(state, windows, added), nextPid: pid, focused }
}

type WM = {
  windows: WinState[]
  focusedPid: number | null
  /** Focuses the app's frontmost window (passing it `props`), or opens one if none is open. */
  open: (app: AppId, props?: WinState['props']) => void
  /** Always opens another window, except for single-instance apps. */
  openNew: (app: AppId, props?: WinState['props']) => void
  close: (pid: number) => void
  /** Raises and focuses a window. */
  focus: (pid: number) => void
  minimize: (pid: number) => void
  toggleMax: (pid: number) => void
  /** Automatic sizing does not claim local overlap priority. */
  setGeometry: (pid: number, geometry: GeometryPatch, opts?: { automatic?: boolean }) => void
  /** A phone page was removed: notes and widgets on later pages move down one page. */
  shiftPagesAfter: (removed: number) => void
  /** A window changing what it shows itself (Preview going to the next picture): its title and saved layout follow. */
  setProps: (pid: number, props: WinState['props']) => void
  /** Puts the notes in this order in the phone layout's column (pids, top to bottom). */
  restack: (pids: number[]) => void
  /** Closes everything and opens the opening layout again (after a reboot), or nothing at all. */
  reset: (empty?: boolean) => void
  /** Fits the windows to the screen again (a note that turned out taller than its box). */
  refit: () => void
  /** The workspace on screen (1 to WORKSPACES). */
  workspace: number
  /** Puts another workspace on screen; its windows show and the others' hide (they keep running). */
  setWorkspace: (n: number) => void
  /** Moves a window to a workspace and goes there with it. Notes and widgets stay on all of them. */
  moveToWorkspace: (pid: number, n: number) => void
  /** Whether a window is on the workspace on screen (minimized or not). Always true on a phone,
   * which shows every window as if there were one workspace. */
  shown: (w: WinState) => boolean
  /** Whether workspaces are in use: not on a phone. */
  workspaces: boolean
  /** The workspaces other tabs of this browser have, while this tab has one of its own (one
   * workspace per tab, os/tabWorkspaces.ts). This tab doesn't go there. */
  elsewhere: number[]
}

const Ctx = createContext<WM | null>(null)

const asking = new Set<number>()
/** Files' trash view (see apps/Files.tsx). */
const TRASH_PATH = 'trash://'

export function WindowManagerProvider({
  children,
  initial: relayout,
  placement,
  isApp,
  nameOf = (w) => w.app,
  knownWidget = () => true,
}: {
  children: ReactNode
  initial: () => { app: AppId; geometry: Geometry; props?: WinState['props'] }[]
  placement: (app: AppId, openCount: number, props?: WinState['props']) => Geometry
  /** Filters saved layouts down to apps that still exist. */
  isApp: (app: string) => boolean
  /** A window's name, for telling where it is. */
  nameOf?: (w: WinState) => string
  /** Whether this build has a widget of this kind (one from a newer release is left alone). */
  knownWidget?: (kind: string) => boolean
}) {
  // A widget's `phone` flag lives in its installed revision: when that changes, what a phone shows changes.
  const phoneRecords = installations.use()
  // The saved windows that belong to another page (the CV apps' windows from /cv, on the plain
  // desktop): not shown here, but saved back with this page's windows so /cv keeps them.
  const held = useRef<SavedWindow[]>([])
  // Widgets saved in a layout (before they had a set of their own, or by an older release) move
  // into the set, unless it has them already (or had them, and they were removed since).
  const usable = useCallback(
    (saved: SavedWindow[] | null) => {
      const known = saved?.map(migrate).filter((w) => isApp(w.app)) ?? null
      importLayoutWidgets(known)
      // Widgets themselves stay out; their marks (their place in the stacking order) stay in.
      const rest = known?.filter((w) => w.app !== 'widget' || markOf(w) !== null) ?? null
      held.current = rest?.filter((w) => !belongsHere(w)) ?? []
      return rest?.filter(belongsHere) ?? null
    },
    [isApp],
  )
  const widgetPlace = useCallback((n: number) => placement('widget', n), [placement])
  const shownWidgets = useCallback((all: WidgetSet, phone: boolean) => widgetsShown(all, phone, knownWidget, widgetPlace), [knownWidget, widgetPlace])
  const [state, dispatch] = useReducer(reducer, null, () => {
    // Settings → Windows: last time's windows, the welcome windows, or an empty desktop.
    // Widgets are there whatever the desktop starts with: they are part of it, not windows.
    const start = startupPrefs().windows
    const saved = usable(layoutStore().get())
    const withWidgets = (s: State) => showWidgets(s, shownWidgets(screenWidgets(s.phone), s.phone))
    if (start === 'empty') return withWidgets(fresh([]))
    // One workspace per tab: a reload starts on the workspace it had (it is about to get it back).
    const perTab = start === 'last' && tabWorkspacePrefs.get().perTab && tabWorkspacesSupported && !isPhone()
    const s = withWidgets(start === 'last' && saved ? restored(saved, [], (perTab && rememberedWorkspace()) || savedWorkspace()) : fresh(relayout()))
    return perTab ? { ...s, unplaced: [] } : s
  })

  // A phone shows every window as one workspace, so it leaves the desktop's choice alone.
  useEffect(() => {
    if (!state.phone) saveWorkspace(state.ws)
  }, [state.ws, state.phone])

  const stateRef = useRef(state)
  stateRef.current = state

  // One workspace per tab (os/tabWorkspaces.ts): only where the windows are one layout shared by
  // the tabs (Last windows; otherwise each tab has windows of its own anyway), and not on a phone,
  // which has the one workspace.
  const tabPrefs = tabWorkspacePrefs.use()
  const tabs = useTabWorkspaces()
  const { windows: startWindows } = useStartupPrefs()
  const perTab = tabPrefs.perTab && tabWorkspacesSupported && !state.phone && startWindows === 'last'
  const claimed = useRef(false)
  useEffect(() => {
    if (!perTab) {
      stopTabWorkspaces()
      dispatch({ type: 'claim', n: null })
      return
    }
    // Opening: the workspace from before a reload, waiting a moment for the page before it to let
    // go of it. Turned on later: the workspace on screen, if no other tab has it.
    const first = !claimed.current
    claimed.current = true
    const reload = (performance.getEntriesByType?.('navigation')[0] as PerformanceNavigationTiming | undefined)?.type === 'reload'
    const pref = tabWorkspacePrefs.get()
    void startTabWorkspaces({
      prefer: first ? rememberedWorkspace() : stateRef.current.ws,
      wait: first && reload ? 3000 : 0,
      adopt: newTab ? pref.adoptNewTab : pref.adopt,
      occupied: () => new Set(stateRef.current.windows.map(workspaceOf).filter((n): n is number => n !== null)),
      count: WORKSPACES,
      onClaim: (n) => dispatch({ type: 'claim', n }),
    })
  }, [perTab])
  useEffect(() => dispatch({ type: 'away', ws: tabs.status === 'own' ? tabs.others : [] }), [tabs.status, tabs.others])
  // Going to another workspace takes it for this tab, and leaves the one before (windows and all)
  // for the next tab to adopt. Another tab got there first (rare: the bar knew it was free): back.
  useEffect(() => {
    if (tabs.status !== 'own' || tabs.mine === null || tabs.mine === state.ws || state.phone) return
    const n = state.ws
    const mine = tabs.mine
    void moveTabWorkspace(n).then((ok) => {
      if (ok) return
      notify({ title: `Workspace ${n} is open in another tab`, transient: true })
      if (stateRef.current.ws === n) dispatch({ type: 'claim', n: mine })
    })
  }, [state.ws, state.phone, tabs.status, tabs.mine])
  // The browser tab says which workspace it has: "MvL OS · 3".
  useEffect(() => {
    if (tabs.status !== 'own' || tabs.mine === null) return
    const base = document.title
    document.title = `${base} · ${tabs.mine}`
    return () => {
      document.title = base
    }
  }, [tabs.status, tabs.mine])

  /** A window in another tab, asked for here: say where it is, and bring it over on a click. */
  const elsewhereNotice = useCallback(
    (w: WinState, then: () => void) =>
      notify({
        title: `${nameOf(w)} is open in another tab`,
        body: `It is on workspace ${workspaceOf(w)} there. Click to bring it here.`,
        transient: true,
        onClick: () => {
          if (!stateRef.current.windows.some((x) => x.pid === w.pid)) return
          dispatch({ type: 'moveTo', pid: w.pid, n: stateRef.current.ws })
          then()
        },
      }),
    [nameOf],
  )

  // Widgets, both ways. Another device (or tab) changed the set: show it as it is now. A widget
  // added, moved, minimized, put elsewhere in the phone's column or taken off here: into the set,
  // right away, so a change arriving from elsewhere a moment later is merged with it, not undone.
  // What showing the set did to the windows (`applied`) is not a change made here.
  const applied = useRef(new Map<string, WidgetShown>())
  const showSet = useCallback(
    (all: WidgetSet) => {
      const list = shownWidgets(stateRef.current.phone ? screenWidgets(true) : all, stateRef.current.phone)
      for (const p of list) applied.current.set(p.id, p)
      dispatch({ type: 'widgets', list })
    },
    [shownWidgets],
  )

  // Save what the visitor did (debounced), not what fitting the windows to this screen did. A
  // newer layout from another device replaces this one unless there is an unsaved change here;
  // the synced store has already checked that it really is newer than what this tab saved.
  const savedEdits = useRef(0)
  const saveNow = useCallback(() => {
    if (stateRef.current.edits === savedEdits.current) return
    if (widgetMigrationUnresolved()) return
    // Starting with the welcome windows or nothing: the layout saved before stays as it was, for
    // when Last windows is chosen again (and other devices keep theirs).
    if (startupPrefs().windows !== 'last') return
    savedEdits.current = stateRef.current.edits
    // Widgets as marks only: where each is in the stacking order (see widgetMark).
    layoutStore().set([...held.current, ...serialize(stateRef.current.windows)])
  }, [])
  useEffect(() => {
    if (state.edits === savedEdits.current) return
    const t = setTimeout(saveNow, 400)
    return () => clearTimeout(t)
  }, [state.edits, saveNow])
  // Closing the tab (or switching away) right after closing a window must not lose that: save
  // straight away. Capturing, so it runs before the synced stores send their last saves.
  useEffect(() => {
    const onHide = () => document.visibilityState === 'hidden' && saveNow()
    document.addEventListener('visibilitychange', onHide, true)
    window.addEventListener('pagehide', saveNow, true)
    return () => {
      document.removeEventListener('visibilitychange', onHide, true)
      window.removeEventListener('pagehide', saveNow, true)
    }
  }, [saveNow])
  // A browser that never had the account's layout (signing in for the first time) takes the first
  // copy of it, even though its own opening windows have just been fitted (which counts as a
  // change). Only a copy that has been to the account counts (see layoutGate).
  const gate = useRef<ReturnType<typeof layoutGate> | null>(null)
  gate.current ??= layoutGate(!layoutStore().everSynced())
  useEffect(
    () =>
      layoutStore().onRemote((saved) => {
        if (!gate.current!(layoutStore().everSynced(), stateRef.current.edits !== savedEdits.current)) return
        // Starting fresh each time means not taking another device's windows either.
        if (startupPrefs().windows !== 'last') return
        const next = usable(saved)
        if (next) {
          savedEdits.current = 0
          dispatch({ type: 'restore', windows: next })
        }
      }),
    [usable, showSet],
  )

  // A successful first push also establishes this browser's layout. Metadata-only
  // updates from another tab count too, even when no remote value callback runs.
  useEffect(() => layoutStore().onSynced(() => gate.current!.consume()), [])

  useEffect(() => {
    const desktop = widgetPlaces.onRemote(showSet)
    const mobile = mobileWidgetPlaces.onRemote(() => { if (stateRef.current.phone) showSet(screenWidgets(true)) })
    return () => { desktop(); mobile() }
  }, [showSet])
  useEffect(() => onImport(() => showSet(widgetPlaces.get())), [showSet])
  // The phone's column and a big screen's places differ: turning the screen into the other kind
  // shows the set again for it.
  const firstPhone = useRef(state.phone)
  useEffect(() => {
    if (state.phone === firstPhone.current) return
    firstPhone.current = state.phone
    showSet(widgetPlaces.get())
  }, [state.phone, showSet])
  const explicitWidgetCloses = useRef(new Set<string>())
  const lastWidgets = useRef<Map<string, WinState> | null>(null)
  const lastWidgetScreen = useRef(state.phone)
  useLayoutEffect(() => {
    const now = new Map<string, WinState>()
    for (const w of state.windows) if (w.app === 'widget' && w.props.id && w.props.kind && !now.has(w.props.id)) now.set(w.props.id, w)
    const before = lastWidgets.current
    lastWidgets.current = now
    // A viewport switch projects a different set; it is never a user deletion/addition.
    if (lastWidgetScreen.current !== state.phone) {
      lastWidgetScreen.current = state.phone
      lastWidgets.current = null
      return
    }
    if (!before) return
    const all = screenWidgets(state.phone)
    const vw = viewW()
    const vh = viewH()
    const put: Record<string, WidgetPlace> = {}
    const remove: string[] = []
    for (const [id, w] of now) {
      const was = before.get(id)
      const g = w.want ?? { x: w.x, y: w.y, w: w.w, h: w.h }
      if (was && sameGeometry(was.want ?? was, g) && was.minimized === w.minimized && was.stack === w.stack) continue
      const shown = applied.current.get(id)
      if (shown && sameGeometry(shown.g, g) && shown.minimized === w.minimized && shown.stack === w.stack) continue
      const entry = entriesOf(all, id)[0]
      const rec = entry?.place
      // A resize shows the place's share of the room without changing it, so what is saved is
      // still tagged with the screen it was put on, not the one the window happens to be on.
      // A place saved before screens were known stays unknown until it is moved or resized by hand
      // (that sets wantScreen): minimizing it must not invent the screen it happens to be on.
      // (Also a place whose screen is only partly there, a width with no height: nothing is made up.)
      const keepUnknown = !state.phone && !w.wantScreen && !!rec
      const from = keepUnknown ? { vw: rec!.vw, vh: rec!.vh } : !state.phone && w.wantScreen ? w.wantScreen : { vw, vh }
      const round = { x: Math.round(state.phone ? localX(g.x) : g.x), y: Math.round(g.y), w: Math.round(g.w), h: Math.round(g.h), vw: from.vw, vh: from.vh, phone: keepUnknown ? rec!.phone : state.phone }
      put[entry?.key ?? newKey(all, id)] = { id, kind: w.props.kind!, ...round, ...(keepUnknown && rec!.screenUnknown ? { screenUnknown: true } : {}),
        ...(state.phone ? { homeGrid: true, page: pageOfX(g.x) } : {}), stack: w.stack,
        minimized: w.minimized || undefined, at: nextAt(rec) }

      applied.current.delete(id)
    }
    for (const id of before.keys()) {
      if (now.has(id)) continue
      applied.current.delete(id)
      // Runtime discovery, hydration and visibility are not removal authority.
      if (!explicitWidgetCloses.current.delete(id)) continue
      for (const e of entriesOf(all, id)) remove.push(e.key)
    }
    if (Object.keys(put).length || remove.length) changeScreenWidgets(state.phone, (cur) => changeSet(cur, put, remove))
  }, [state.windows, state.phone])

  // A CV app opened away from /cv opens right here, on every page from then on (WinState.anywhere).
  // Its window from /cv, if there is one and none is open here, makes way for it, so /cv doesn't
  // end up with two.
  const takeOver = useCallback((app: AppId, props?: WinState['props']) => {
    if (appHere(app) || reused(stateRef.current, app, props)) return
    held.current = held.current.filter((w) => w.app !== app)
  }, [])

  // "Trash" is a place, not an app: it opens in Files (whose trash:// view lists trashed items).
  const open = useCallback(
    (app: AppId, props?: WinState['props']) => {
      ;[app, props] = movedApp(app, props)
      takeOver(app, props)
      const maximized = opensMaximized()
      if (app === 'trash') return dispatch({ type: 'open', app: 'files', props: { path: TRASH_PATH, t: String(Date.now()) }, geometry: placement('files', state.windows.length), maximized })
      if (ALWAYS_NEW.has(app)) return dispatch({ type: 'open', app, props: { ...props, create: String(Date.now()) }, newInstance: true, geometry: placement(app, state.windows.length, props), maximized })
      const action: Action = { type: 'open', app, props, geometry: placement(app, state.windows.length, props), maximized }
      // Its one window is in another tab (one workspace per tab).
      const there = reused(stateRef.current, app, props)
      if (there && isAway(stateRef.current, there)) return elsewhereNotice(there, () => dispatch(action))
      dispatch(action)
    },
    [placement, state.windows.length, elsewhereNotice, takeOver],
  )
  const openNew = useCallback(
    (app: AppId, props?: WinState['props']) => {
      ;[app, props] = movedApp(app, props)
      if (SINGLE_INSTANCE.has(app)) takeOver(app, props)
      const maximized = opensMaximized()
      if (app === 'trash') return dispatch({ type: 'open', app: 'files', props: { path: TRASH_PATH }, newInstance: true, geometry: placement('files', state.windows.length), maximized })
      dispatch({ type: 'open', app, props: ALWAYS_NEW.has(app) ? { ...props, create: String(Date.now()) } : props, newInstance: true, geometry: placement(app, state.windows.length, props), maximized })
    },
    [placement, state.windows.length, takeOver],
  )

  useEffect(() => {
    let t: ReturnType<typeof setTimeout>
    const onResize = () => {
      clearTimeout(t)
      t = setTimeout(() => dispatch({ type: 'viewport', width: viewW(), height: viewH(), phone: isPhone(), layout: relayout() }), 120)
    }
    // The first layout can run before the viewport has its final size (embedded previews, slow paints).
    onResize()
    window.addEventListener('resize', onResize)
    return () => {
      clearTimeout(t)
      window.removeEventListener('resize', onResize)
    }
  }, [relayout])

  // Projection only: persistence and remote reconciliation above always see state.windows.
  // A manual move/resize owns its displayed position; neighbours are only nudged in this view.
  const avoidOverlap = avoidWidgetOverlap.use()
  const desktopPriority = desktopLayoutPriority.use()
  const mobilePriority = mobileLayoutPriority.use()
  const layoutPriority = state.phone ? mobilePriority : desktopPriority
  // Watch only the resolved identity: replacing an entry can leave every window's geometry
  // unchanged, while a pointer move should not add a second render for each placement save.
  const priorityWidgetId = useSyncExternalStore((notify) => {
    const a = widgetPlaces.subscribe(notify), b = mobileWidgetPlaces.subscribe(notify)
    return () => { a(); b() }
  }, () =>
    layoutPriority?.startsWith('widget:') ? screenWidgets(state.phone).places[layoutPriority.slice(7)]?.id : undefined,
  )
  const displayWindows = useMemo(() => {
    if (!state.phone && !avoidOverlap) return state.windows
    const notes = state.windows.filter((w) => NOTE_APPS.has(w.app) && !w.minimized && onScreen(state, w))
      .sort((a, b) => (a.props.id ?? a.app).localeCompare(b.props.id ?? b.app) || a.pid - b.pid)
    // Pids are session-local. Resolve the remembered entry only if it still exists; a removed
    // widget's priority must not attach to a reused pid or to a new placement of the same widget.
    const priorityPid = notes.find((w) => w.app === 'widget' ? !!priorityWidgetId && w.props.id === priorityWidgetId : layoutPriority === `note:${w.app}`)?.pid
    // A viewport fit may clamp state geometry; explicit overflow placement keeps its canonical Y.
    const positions = state.phone
      ? arrangePages(notes.map((w) => ({ id: w.pid, x: w.x, y: w.pid === priorityPid && w.want ? w.want.y : w.y, w: w.w, h: w.h, envelope: (i) => mobileWidgetEnvelope(i, drawnWidths.get(w.pid) ?? i.w, drawnHeights.get(w.pid) ?? i.h) })), viewW(), viewH(), priorityPid)
      : arrangeDesktop(notes.map((w) => ({ ...w, ...(w.pid === priorityPid && w.want ? { y: wantedHere(w)!.y } : {}), drawnW: drawnWidths.get(w.pid), drawnH: drawnHeights.get(w.pid) })), viewW(), viewH(), priorityPid, false)
    return state.windows.map((w) => positions.has(w.pid) ? { ...w, ...positions.get(w.pid)! } : w)
  }, [state.windows, state.phone, avoidOverlap, layoutPriority, priorityWidgetId, phoneRecords])

  const value = useMemo<WM>(() => {
    const visible = state.windows.filter((w) => !w.minimized && onScreen(state, w))
    const top = topShown(state, state.windows)
    const focused = visible.some((w) => w.pid === state.focused) ? state.focused : (top?.pid ?? null)
    return {
      windows: displayWindows,
      focusedPid: focused,
      open,
      openNew,
      close: (pid) => {
        const finish = () => {
          const target=stateRef.current.windows.find(w=>w.pid===pid)
          if(target?.app==='widget'&&target.props.id)explicitWidgetCloses.current.add(target.props.id)
          dispatch({type:'close',pid})
        }
        if (!closeGuards.has(pid)) return finish()
        if (asking.has(pid)) return // its question is already on screen
        asking.add(pid)
        Promise.resolve()
          .then(() => closeGuards.allow(pid))
          .then((ok) => ok && finish())
          .finally(() => asking.delete(pid))
      },
      focus: (pid) => {
        const target = state.windows.find((w) => w.pid === pid)
        if (target && workspaceOf(target) !== state.ws && isAway(state, target)) return elsewhereNotice(target, () => dispatch({ type: 'focus', pid }))
        dispatch({ type: 'focus', pid })
      },
      minimize: (pid) => dispatch({ type: 'minimize', pid }),
      toggleMax: (pid) => dispatch({ type: 'toggleMax', pid }),
      shiftPagesAfter: (removed) => {
        // Widgets: the saved set moves as a whole (every key, every kind) and is shown again from it,
        // which is not a change made by a window. Notes in the window layout: only their page moves.
        // Only when a widget is on a later page: with none, the phone keeps inheriting the desktop's set.
        if (stateRef.current.phone && mobileWidgetPageCounts(screenWidgets(true), viewW(), viewH()).some((n, i) => i > removed && n > 0)) {
          changeScreenWidgets(true, (set) => shiftMobilePagesAfter(set, removed, viewW(), viewH()))
          showSet(screenWidgets(true))
        }
        dispatch({ type: 'shiftPage', removed })
      },
      setGeometry: (pid, geometry, { automatic = false } = {}) => {
        const shown = displayWindows.find((w) => w.pid === pid)
        if (shown && NOTE_APPS.has(shown.app)) {
          if (!automatic) {
            const entry = shown.app === 'widget' ? entriesOf(screenWidgets(state.phone), shown.props.id ?? '')[0] : undefined
            ;(state.phone ? mobileLayoutPriority : desktopLayoutPriority).set(shown.app === 'widget' ? (entry ? `widget:${entry.key}` : null) : `note:${shown.app}`)
          }
          // Resizing a nudged note keeps its visible origin; only this note becomes canonical.
          geometry = { x: shown.x, y: shown.y, w: shown.w, h: shown.h, ...geometry }
        }
        if (shown && NOTE_APPS.has(shown.app) && state.phone && !automatic) {
          const snap = (n: number, origin: number) => origin + Math.round((n - origin) / HOME_GRID) * HOME_GRID
          geometry = { ...geometry,
            ...(geometry.x !== undefined ? { x: joinX(pageOfX(geometry.x), Math.max(HOME_LEFT, snap(localX(geometry.x), HOME_LEFT))) } : {}),
            ...(geometry.y !== undefined ? { y: Math.max(HOME_TOP, snap(geometry.y, HOME_TOP)) } : {}),
          }
        }
        dispatch({ type: 'setGeometry', pid, geometry })
      },
      setProps: (pid, props) => dispatch({ type: 'setProps', pid, props }),
      restack: (pids) => dispatch({ type: 'restack', pids }),
      refit: () => dispatch({ type: 'viewport', width: viewW(), height: viewH(), phone: isPhone(), layout: relayout() }),
      workspace: state.ws,
      setWorkspace: (n) => {
        // Another tab has it, and a page can't bring another browser tab forward: say so instead.
        if (n !== state.ws && state.away.includes(n)) return notify({ title: `Workspace ${n} is open in another tab`, transient: true })
        dispatch({ type: 'workspace', n })
      },
      moveToWorkspace: (pid, n) => {
        dispatch({ type: 'moveTo', pid, n })
        const w = state.windows.find((x) => x.pid === pid)
        if (w && workspaceOf(w) !== null && n !== state.ws && state.away.includes(n)) notify({ title: `Moved to workspace ${n} (other tab)`, body: nameOf(w), transient: true })
      },
      shown: (w) => onScreen(state, w),
      workspaces: !state.phone,
      elsewhere: state.away,
      reset: (empty) => {
        dispatch({ type: 'reset', layout: empty ? [] : relayout(), ws: tabs.status === 'own' ? state.ws : undefined })
        savedEdits.current = 0
        held.current = []
        layoutStore().set(null)
      },
    }
  }, [state.windows, displayWindows, state.focused, state.ws, state.phone, state.away, open, openNew, relayout, elsewhereNotice, nameOf, tabs.status, phoneRecords])

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

/**
 * A window manager with one window that is the whole page: a game opened by its direct link
 * (/play/<game>, src/apps/games/Play.tsx), without the desktop around it. The game sees the window
 * manager it expects (its window always focused, so its keys work), and the page has no other
 * windows to move, close or switch to, so those do nothing. Opening an app leaves for MvL OS. The
 * Agents page (/agents, src/apps/agentsPage/AgentsPage.tsx) uses it too, with its own `open` (other
 * apps in a new tab of MvL OS) and `setProps` (its window's props are the page's state).
 */
export function SoloWindowProvider({ win, children, open, setProps }: { win: WinState; children: ReactNode; /** Where opening an app goes (default: the game's link, or MvL OS) */ open?: (app: AppId, props?: WinState['props']) => void; /** Props the page keeps for its one window (default: none) */ setProps?: (props: WinState['props']) => void }) {
  const value = useMemo<WM>(() => {
    const none = () => {}
    const go = open ?? ((app: AppId, props?: WinState['props']) => location.assign(app === 'games' && props?.game ? `/play/${encodeURIComponent(props.game)}` : '/'))
    return {
      windows: [win],
      focusedPid: win.pid,
      open: go,
      openNew: go,
      close: none,
      focus: none,
      minimize: none,
      toggleMax: none,
      setGeometry: none,
      shiftPagesAfter: none,
      setProps: setProps ? (pid, props) => pid === win.pid && setProps(props) : none,
      restack: none,
      reset: none,
      refit: none,
      workspace: 1,
      setWorkspace: none,
      moveToWorkspace: none,
      shown: () => true,
      workspaces: false,
      elsewhere: [],
    }
  }, [win, open, setProps])
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

/** The window manager, or null outside one (a component that only adds a button with it). */
export const useMaybeWM = () => useContext(Ctx)

export function useWM() {
  const wm = useContext(Ctx)
  if (!wm) throw new Error('useWM outside WindowManagerProvider')
  return wm
}
