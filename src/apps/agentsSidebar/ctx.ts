import type { MenuItem } from '../../os/ContextMenu'
import type { Project, Thread } from '../../data/agents'
import type { ThreadSelection } from './selection'

/** What is being dragged in the sidebar. */
export type Drag = { kind: 'project'; id: number } | { kind: 'thread'; id: string } | null

/** What the app's main pane shows (the sidebar marks Settings, Tasks and Artifacts when they do; Memory and Archived are sections of Settings). */
export type MainKind = 'thread' | 'settings' | 'tasks' | 'artifacts'

/** What can be done to the selected threads at once (see select.tsx for the bar that offers it). */
export type Bulk = {
  /** An action is under way. */
  busy: boolean
  /** Archive them (Settings → Agents → Archived moves them back). */
  archive: () => void
  /** Ask, then delete them (a running one is stopped). */
  remove: () => void
  /** Put them in a project, or out of any (null). */
  move: (projectId: number | null) => void
  /** The projects to pick from, for a menu. */
  moveMenu: () => MenuItem[]
  /** The right-click menu of a selected row: acts on the whole selection. */
  menu: () => MenuItem[]
}

/**
 * Everything a sidebar style needs from the app: the threads and projects, what is selected, and
 * every action. The app (Agents.tsx) owns the state; the styles only draw it, so each one can be
 * removed without touching the others.
 */
export type SideCtx = {
  narrow: boolean
  /**
   * Drawn on the Agents page (/agents): the page has its own search, New chat, Tasks and account
   * menu above and below, so a style leaves out its own head (search, New thread, hide) and foot.
   */
  page?: boolean
  q: string
  setQ: (q: string) => void
  /** The search, trimmed and lowercased ('' when there is none). */
  query: string
  listError: string | null
  /** Every thread loaded (not the archived ones). */
  threads: Thread[]
  /**
   * The account's assistant, shown fixed above the lists (AgentsAssistant.tsx); null while it is
   * switched off. It is in none of `threads`, `shown` or a selection. `thread`: null until it is
   * first used.
   */
  assistant: { name: string; thread: Thread | null; active: boolean; open: () => void; menu: () => MenuItem[] } | null
  /** The threads the search lets through. */
  shown: Thread[]
  projects: Project[]
  inProject: (t: Thread) => boolean
  selected: string | null
  mainKind: MainKind
  /** Whether a thread has an answer that has not been looked at (this browser's memory of it). */
  isUnread: (t: Thread) => boolean

  renaming: string | null
  setRenaming: (id: string | null) => void
  rename: (t: Thread, title: string) => void
  renamingProject: number | null
  setRenamingProject: (id: number | null) => void
  addingProject: boolean
  setAddingProject: (on: boolean) => void
  addProject: (name: string) => void
  renameProject: (p: Project, name: string) => void
  folded: number[]
  toggleFold: (id: number) => void

  drag: Drag
  dropAt: string | null
  dropZone: (key: string, accept: (d: NonNullable<Drag>) => boolean, onDrop: (d: NonNullable<Drag>) => void) => Record<string, unknown>
  dragging: (d: Drag) => Record<string, unknown>
  move: (t: Thread, projectId: number | null) => void
  reorder: (moved: number, before: number) => void

  menu: (t: Thread) => MenuItem[]
  selection: ThreadSelection
  bulk: Bulk
  projectMenu: (p: Project) => MenuItem[]

  open: (id: string | null, project?: number | null) => void
  newThread: () => void
  newProject: () => void
  openStudio: () => void
  /** The Tasks tab: background tasks and their runs */
  openTasks: () => void
  /** The Artifacts tab: the artifact gallery, at one artifact when given */
  openArtifacts: (focus?: string | null) => void
  /** Runs going now, and runs waiting for an answer (the Tasks tab's badge) */
  taskBadge: { active: number; waiting: number }
  /** Settings → Agents → Memory, at the user's memory or a project's */
  openMemory: (scope?: number | null) => void
  openSettings: () => void
  /** Settings → Agents → Archived */
  openArchived: () => void
  /** Fold the sidebar to its rail (not offered in a narrow window). */
  hide: () => void
  /** Unfold it again (from the rail). */
  show: () => void
  /** Unfold it and put the cursor in the search (from the rail). */
  findThreads: () => void
}
