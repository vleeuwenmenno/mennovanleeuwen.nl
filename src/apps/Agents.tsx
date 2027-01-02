import { browserStoreIdentity } from '../data/browserfs'
import { useClientCalls } from '../terminal/agents/useClientCalls'
import { toUi } from '../os/uiScale'
import { Icon, NEW_TITLE, regenerateHint, RenameBox, Scramble, titlePending } from './agentsSidebar/bits'
import { AgentsSidebar, Rail, reportBulk, runBulk, sideKeys, useThreadSelection, type Bulk, type SideCtx } from './agentsSidebar'
import { type Drag } from './agentsSidebar/ctx'
import { useUnread } from './agentsSidebar/unread'
import { GptImageDrawing, GptImageResult } from './AgentsGptImage'
import { InpaintDialog, type InpaintSource } from './AgentsInpaint'
import { MaskCards, type SavedMask } from './AgentsMaskCard'
import { PhotoPicker } from './photos/PhotoPicker'
import { checkPhotoAttachmentBudget, photoShare } from '../data/photoAttachments'
import { isHeifFile, isRawFile } from '../data/stillPicture'
import { mentionAt, mentionText } from '../data/agentMentions'
import { openSessionImages } from './AgentsSessionImages'
import { agentMasks, generatedImage, getLoraDetails, IMAGE_SETTINGS_EVENT, upscaleImage, refineImage, inpaintImage, type MaskedEditInput, type RefineImageInput, type UpscaleImageInput, type LoraDetail } from '../data/agentImages'
import { LoraDetailPane, LoraRow } from './AgentsLoraPicker'
import { useIsMobile } from '../os/useIsMobile'
import { useEdgeSwipe, useSideDrawer } from '../os/useEdgeSwipe'
import { useBackButton } from '../os/backButton'
import { useMediaQuery } from '../os/useMediaQuery'
import { Fragment, lazy, Suspense, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import {
  ALL_TOOLS,
  allowThreadBank,
  groupOffered,
  USUAL_TOOLS,
  usualOn,
  startSubagent,
  watchSubagents,
  ALWAYS_ON_TOOLS,
  choosableTools,
  TOOL_GROUPS,
  TOOL_CATEGORIES,
  toolState,
  agentModels,
  answerForm,
  type Form,
  type Question,
  createProject,
  deleteProject,
  listProjects,
  orderProjects,
  renameProject,
  type Project,
  type Todo,
  answerApproval,
  MAIL_READ_TOOLS,
  MAIL_READS_EVENT,
  toAttachment,
  textAttachment,
  MAX_MESSAGE,
  PASTE_AS_FILE,
  type Attachment,
  type ToolGroup,
  createThread,
  deleteThread,
  getContext,
  getDefaults,
  getThreadStats,
  getThread,
  listThreads,
  followThread,
  claimClientCall,
  sendClientResult,
  sendMessage,
  agentSettings,
  setAgentSettings,
  stopThread,
  queueMessage,
  overrideTurn,
  editQueued,
  saveQueued,
  releaseQueued,
  removeQueued,
  sendQueuedNow,
  steerQueued,
  type WhileWorking,
  type QueuedMessage,
  isDropped,
  retryTurn,
  stepsLeft,
  branchThread,
  generateAnother,
  rewindThread,
  interruptionText,
  clearedText,
  compactionText,
  isCompact,
  keptText,
  regenerateTitle,
  threadMatches,
  alsoKnownAs,
  tokenCount,
  askLabel,
  toolLabel,
  type MessageMeta,
  toolNow,
  liveAfter,
  updateThread,
  useAgentModelsVersion,
  useAgentSettings,
  type ContextInfo,
  type AgentMessage,
  type Older,
  type Mode,
  type ModelInfo,
  type Effort,
  EFFORT_NAMES,
  effectiveEffort,
  type CallSummary,
  type PendingApproval,
  type TurnEvent,
  type Thread,
  type ToolCall,
  listSkills,
  SIDEBAR_STYLES,
  listMentionTools,
  type MentionTool,
  PERMISSIONS,
  siteOf,
  type Permission,
  type Skill,
  type Workdir,
  previewUrl,
} from '../data/agents'
import { callLine, costShort, duration, percent, summarize, summaryLines, threadSummary, type ThreadStats } from '../data/agentStats'
import { diffLines } from '../terminal/agents/diff'
import { dropDraft, getDraft, setDraft } from '../data/agentDrafts'
import { posixOf } from '../data/mounts'
import { prettyPath } from '../terminal/vfs'
import { libraryName, parseSf } from '../data/seafile'
import { readBytes } from '../data/fileOps'
import { useDropTarget, type Drag as DropDrag } from '../os/dnd'
import { notify } from '../os/notify'
import { useEmojiTyping } from '../os/emojiTyping'
import { pickFiles, pickFolder } from '../os/FolderPicker'
import { hasAgentProvider, hasCalendar, signIn, useAccount } from '../os/account'
import { useMailAccounts } from '../data/mail'
import { fieldMenu, linkAt, linkMenu, openContextMenu, openMenuAt, selectionIn, tidyMenu, type MenuItem } from '../os/ContextMenu'
import { searchWeb } from '../data/searchEngine'
import { ask, ask as confirmDialog, askText, choose, tell } from '../os/Dialogs'
import { setCloseGuard, useWM, type WinState } from '../os/wm'
import { pullAll } from '../os/synced'
import { mayTakeFocus } from '../os/overlays'
import { allowNotifications } from '../os/agentWatch'
import { AgentsSettings, isSectionId, sectionOf, showAgentsMemory, showAgentsSection, usePromptLocation, type SectionId } from './AgentsSettings'
import { THREADS_CHANGED } from './AgentsArchived'
import { ProvidersSettings } from './AgentsProviders'
import { TrustHint } from './AgentsPluginTrust'
import { leaveLabel, openAgentsSettings, settingsWhere } from './agentsTarget'
import { AlwaysChips, showProjectSkills } from './AgentsSkillRules'
import { openShareDialog } from './AgentsShare'
import { DEVICE_SOURCE, DeviceInputs, mouseAttachItems, touchAttachItems, type AttachActions, type DeviceSource } from './AgentsAttach'
import { AttachedFiles, memoryPicture, sentPages, sentPicture, ImageCard, Thumbnails, ToolPictures } from './AgentsImages'
import { ACTION, ActionRow, MoreButton, tidy } from './AgentsActions'
import { WebFetchRecovery, READ_FAILED, askPageText, type PastePage } from './AgentsWebRecovery'
import { failedWebRead, appendToDraft, pageTextParts } from '../data/agentWebRecovery'
import { HoldPictures, MarkdownPreview } from '../data/markdown/MarkdownPreview'
import { xedThreads } from '../data/xedThreads'
import { seafileAt } from '../data/agentPlaces'
import { rememberableCommands } from '../terminal/msh/remembered'
import { currenciesIn } from '../data/money'
import { MoneyThread } from '../os/MoneyAmount'
import { TaskEditDialog, TasksView, type TasksFocus } from './AgentsTasks'
import { Artifacts } from './Artifacts'
import { AgentsArtifactCard } from './AgentsArtifactCard'
import { AgentsArtifactPanel } from './AgentsArtifactPanel'
import { answerConsoleCall, isConsoleCall } from './artifactConsoleCalls'
import { artifactHistory, artifactInLink, parseArtifactReturn, type ArtifactReturn, type ChatScroll } from './agentsArtifacts'
import { PythonFiles, PythonResult } from './AgentsPythonResult'
import { TurnWaiting, useWriting, writingNow, type WritingNow } from './AgentsWaiting'
import { outlivesRewind } from '../data/compactKeep'
import { pythonAnswer, pythonFailure, pythonStatus, pythonStep } from '../data/agentSteps'
import { useTaskBadge, useTasksChanged, type TasksChange } from '../data/agentTasks'
import { OpenSubagent, OpenSubagentButton, ParentMessage, SubagentCard, SubagentNews, SubagentResult, SubagentsButton, SubagentsHome, subagentOfStep, TaskQuietLine, TaskRunBlock, TaskRunStrip, type GiveOptions, type HomeView } from './AgentsSubagents'
import { noteStep, noteSubagents } from '../data/subagentLive'
import type { TaskSpec } from '../data/agentTaskPolicy'
import { accountStorage } from '../os/accountSpace'
import { localPref } from '../os/localPref'
import { favouriteKey, favouriteModels, ModelPicker } from './AgentsModelPicker'
import { UnreachableCut } from './AgentsUnreachable'
import { CheckinMessage, NewLine } from './AgentsCheckin'
import { useNewSince } from './agentsSidebar/unread'
import { MenuSheet, type SheetItem } from './AgentsSheet'
import { AllowPluginAlways, AllowPluginFor, PermissionsChip, usePermissionEvents } from './AgentsPermissions'
import { agentsPageUrl, pathOf, routeOf, type PageRoute } from '../os/agentsPageMode'
import { AgentsPageLayout, PageLead, pageGreeting, pageSuggestions, type PageChrome } from './agentsPage/PageLayout'
import { groupOfModel, modelName, providerOfModel } from '../data/agentModelNames'
import { ProviderIcon } from './ProviderIcon'
import { useDictation } from '../data/dictation'
import { callControls, inCall, setCall, startCall, useCall } from '../data/callState'
import { CallBar, CallButton, CallStatsView, HeardMark, SpokenMark, useCallHost } from './AgentsCall'
import { DictationButton, offerVocabulary, type Dictated } from './AgentsDictation'
import { AssistantIcon, askStartFresh, confirmDeleteHistory, DaySeparator, dayKey } from './AgentsAssistant'
import { landsOnAssistant, useAssistant } from './useAssistant'
import { shareArrived } from './agentsPage/share'
import { ModelDivider, PendingModelDivider } from './AgentsModelDivider'
import { QueuedMessages } from './AgentsQueued'
import { CompactSendButton, otherWay, WHILE_WORKING, WorkingSendButton } from './AgentsSendButton'
import { roomLine, roomText, useRoomAhead } from './agentsRoom'
import { latestTop, queuedBelow } from './agentsFollow'
import { ASSISTANT_FRESH, useAssistantPrefs, bankWarning } from '../data/assistant'
import { forgetWindow, keepWindow, lastWindow, mergeWindow, OLDER_PAGE, OPEN_PAGE, TURN_PAGE, WHOLE_LEAN, wholeMessage, type LastWindow } from '../data/agentWindows'
import { anchorsItself, holdPlace, messageAt, placeIn, toMessage, watchHand, type Place } from './agentsScroll'
import { NotRefreshed, OlderRow, ThreadOpening, useBackOnline, useWholeCall, useWholeText, wholeCall, wholeThoughts, WholeText, type WholeCall } from './AgentsThreadLoading'
import { AboutCall, StepNames, ToolCallView } from './AgentsToolCall'
import { isPluginTool } from '../data/toolCard'
import { assistantName } from '../data/assistantPrefs'
import { lastAnswered, modelSwitches, pendingModel, type ModelSwitch } from '../data/modelSwitch'

// Agents: a research assistant on Ollama Cloud (server/agents.ts). Threads on the left, the
// conversation on the right with each tool call
// as a card. Quick answers fast with a search or two; Deep searches from several angles and reads
// the sources before it writes.

type Live = { content: string; thinking: string }
/** The word for the assistant in a window's props and the page's address. */
const ASSISTANT = 'assistant'
type PendingUserMessage = { id: number; content: string; files: Attachment[] }

/** The Agents app: in its window, or with `page` as the Agents page (/agents, src/apps/agentsPage/AgentsPage.tsx), the same app laid out like a chat website. */
export function Agents({ win, page = false }: { win: WinState; page?: boolean }) {
  const account = useAccount()
  const wm = useWM()
  // The Image Studio has its own window now: a window restored with the old view asks for that.
  useEffect(() => {
    if (win.props.tab !== 'studio') return
    wm.setProps(win.pid, { tab: '' })
    wm.open('imagestudio', { t: String(Date.now()) })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [win.props.t, win.props.tab])
  if (account.status === 'loading') return <div className="nb-blank muted">Loading…</div>
  if (account.status !== 'user')
    return (
      <div className="nb-blank">
        <p className="muted">Agents is a research assistant for signed-in users.</p>
        {account.status === 'anon' && (
          <button className="btn btn-primary" onClick={signIn}>
            Sign in with GitHub
          </button>
        )}
      </div>
    )
  // Any configured provider is enough: Ollama Cloud, ChatGPT/OpenAI, Claude, or a custom OpenAI-compatible API.
  const canChat = hasAgentProvider(account)
  if (!canChat)
    return (
      // Connected right here (the same cards as Settings → Agents → Providers), also on the Agents page.
      <div className="nb-blank agt-connect">
        <div className="agt-connect-box">
          <h3>Connect a model provider to start</h3>
          <p className="muted">Ollama Cloud, an OpenAI API key, Sign in with ChatGPT, a Claude (Anthropic) API key, or your own OpenAI-compatible API.</p>
          <ProvidersSettings />
          <button className="btn btn-small" onClick={() => wm.open('imagestudio', { t: String(Date.now()) })} title="Generate pictures with your own ComfyUI; no model provider needed">
            {leaveLabel('Open Image Studio')}
          </button>
        </div>
      </div>
    )
  return <AgentsApp win={win} page={page} />
}

/** What the main pane shows: a conversation, the settings, the memory (the user's or a project's), the background tasks (a task or run in focus), or the artifacts (an artifact in focus). */
type Main = { kind: 'thread' } | { kind: 'settings' } | { kind: 'tasks'; focus: TasksFocus | null } | { kind: 'artifacts'; focus: string | null }
/** The main pane an Agents page address asks for. */
const mainOf = (r: PageRoute): Main => (r.kind === 'settings' ? { kind: 'settings' } : r.kind === 'tasks' ? { kind: 'tasks', focus: null } : r.kind === 'artifacts' ? { kind: 'artifacts', focus: null } : { kind: 'thread' })
/** Shows a page address's settings section (an older /agents/memory/<project> address: that project's memory). */
const showRouteSection = (r: Extract<PageRoute, { kind: 'settings' }>): SectionId => {
  const id = sectionOf(r.section) ?? 'overview'
  if (id === 'memory') showAgentsMemory(r.scope ?? null)
  else showAgentsSection(id)
  return id
}

const FOLDED_PROJECTS = 'mvlos.agents.folded'
const readFolded = (): number[] => {
  try {
    return JSON.parse(accountStorage.get(FOLDED_PROJECTS) ?? '[]') as number[]
  } catch {
    return []
  }
}
function AgentsApp({ win, page }: { win: WinState; page: boolean }) {
  const wm = useWM()
  const [threads, setThreads] = useState<Thread[]>([])
  const [projects, setProjects] = useState<Project[]>([])
  const [q, setQ] = useState('')
  // The Agents page starts where its address points (src/os/agentsPageMode.ts).
  const [route] = useState<PageRoute | null>(() => (page ? routeOf() : null))
  // The Artifacts view opened from a chat: where its Back goes. It outlives a reload, in the
  // page's history entry or the window's props.
  const [from, setFrom] = useState<ArtifactReturn | null>(() => (route ? (route.kind === 'artifacts' ? artifactHistory().agFrom ?? null : null) : parseArtifactReturn(win.props.artfrom)))
  // `thread: 'new'` asks for a new thread (the Image Studio's Send to chat → New thread).
  const [selected, setSelected] = useState<string | null>(from ? from.thread : win.props.thread && win.props.thread !== 'new' && win.props.thread !== ASSISTANT ? win.props.thread : null)
  // Opened with nothing asked for: on the assistant, when Settings → Agents → Assistant says so.
  const [bare] = useState(() => !from && !win.props.thread && !win.props.ask && !win.props.tab && (!route || (route.kind === 'thread' && !route.thread)) && !shareArrived)
  const [landing] = useState(() => bare && landsOnAssistant())
  // Which conversation is shown. Not the same as `selected`: a new thread gets its id from its
  // first message and keeps streaming into the same view.
  // 'assistant': the assistant is being opened (useAssistant), until its id is known.
  const [view, setView] = useState(() => (from ? from.thread ?? 'new' : landing ? ASSISTANT : win.props.thread || 'new'))
  // The project a new thread goes into (its + in the sidebar), until it has an id.
  const [draftProject, setDraftProject] = useState<number | null>(null)
  // In a narrow window only one side shows: the list, or the conversation.
  const [pane, setPane] = useState<'list' | 'chat'>(win.props.thread || landing || from ? 'chat' : 'list')
  const [main, setMain] = useState<Main>(() => (from ? { kind: 'artifacts', focus: from.id } : route ? mainOf(route) : { kind: 'thread' }))
  // A stamp in the Artifacts view's window props, so asking for the same artifact again still opens it.
  const [artifactsT, setArtifactsT] = useState(0)
  // The settings' section on screen, for the Agents page's address.
  const [section, setSection] = useState<SectionId | null>(() => (route?.kind === 'settings' && isSectionId(route.section) ? showRouteSection(route) : null))
  // The Agents page on a phone: the sidebar is a drawer, closed again by going somewhere from it.
  const [drawer, setDrawer] = useState(false)
  const open = (id: string | null, project: number | null = null) => {
    setMain({ kind: 'thread' })
    setSelected(id)
    setDraftProject(id ? null : project)
    setView(id ?? `new-${Date.now()}`)
    setPane('chat')
    setDrawer(false)
  }
  useCallHost()
  const assistant = useAssistant({ threads, view, selected, setView, setSelected, open, showChat: () => (setMain({ kind: 'thread' }), setPane('chat'), setDrawer(false)), refresh: () => refresh(), bare })
  // Spotlight's "Ask Agents": a new thread that sends the question straight away (or, to the
  // assistant, "Ask the assistant"). The question is
  // taken off the window's props once read, since the window (and its props) outlive a reload.
  const [question, setQuestion] = useState<{ text: string; mode: Mode } | null>(null)
  const consumed = useRef<string | null>(null)
  useEffect(() => {
    const { ask: text, ask_to: to, mode, t } = win.props
    if (!text || consumed.current === t) return
    consumed.current = t ?? ''
    wm.setProps(win.pid, { ask: '', mode: '', ask_to: '' })
    if (Date.now() - Number(t ?? 0) > 60_000) return
    setQuestion({ text, mode: mode === 'deep' ? 'deep' : 'quick' })
    if (to === ASSISTANT) assistant.go()
    else open(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [win.props.t])
  // Spotlight's Continue in Agents: the quick answer's thread, opened (props.thread with a new t).
  useEffect(() => {
    const { thread: id, t } = win.props
    if (!id || !t || consumed.current === t) return
    consumed.current = t
    if (id === 'new') open(null)
    else if (id === ASSISTANT) assistant.go()
    else if (id !== selected) open(id)
    refresh()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [win.props.t])
  const [listError, setListError] = useState<string | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [renamingProject, setRenamingProject] = useState<number | null>(null)
  const [addingProject, setAddingProject] = useState(false)
  const [folded, setFolded] = useState<number[]>(readFolded)
  const [drag, setDrag] = useState<Drag>(null)
  const [dropAt, setDropAt] = useState<string | null>(null)
  // Opened on a view (Settings → Agents → Memory → Show).
  useEffect(() => {
    const t = win.props.tab
    if (t === 'memory') openMemory(null)
    // A task's notification (or /?open=agents&tab=tasks&task=…&run=…): the Tasks tab, at that run.
    else if (t === 'tasks') setMain({ kind: 'tasks', focus: { task: win.props.task || undefined, run: win.props.run || undefined } }), setPane('chat')
    else if (t === 'archived') openArchived()
    // Settings → Agents asked for on the Agents page, where there is no Settings app (src/apps/agentsPage/AgentsPage.tsx).
    else if (t === 'settings') setMain({ kind: 'settings' }), setPane('chat')
    else return
    wm.setProps(win.pid, { tab: '', task: '', run: '' })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [win.props.t])

  usePromptLocation()

  // The Agents page keeps where it is in its address (src/os/agentsPageMode.ts): going to another
  // thread or panel is a step Back can undo. Some changes only replace the address of the step they
  // are part of: a new thread getting its id from its first message, another section of the settings
  // or another memory, and the step the phone's drawer added (below).
  const here: PageRoute =
    main.kind === 'settings' ? { kind: 'settings', section } : main.kind === 'tasks' ? { kind: 'tasks' } : main.kind === 'artifacts' ? { kind: 'artifacts' } : { kind: 'thread', thread: assistant.shown ? ASSISTANT : selected }
  const herePath = pathOf(here)
  const shownStep = useRef({ view, kind: main.kind })
  useEffect(() => {
    if (!page) return
    const was = shownStep.current
    shownStep.current = { view, kind: main.kind }
    if (location.pathname === herePath && !history.state?.agpDrawer) return
    const sameStep = history.state?.agpDrawer || (was.kind === main.kind && (main.kind !== 'thread' || was.view === view))
    const state = main.kind === 'artifacts' && from ? { agFrom: from } : null
    if (sameStep) history.replaceState(state, '', herePath)
    else history.pushState(state, '', herePath)
  }, [page, herePath, view, main.kind])
  // The phone's drawer is a step of its own, so the phone's Back gesture closes it instead of
  // leaving the place under it. Closed any other way, the step goes again (going somewhere from
  // the drawer replaces it, above).
  const drawerNow = useRef(drawer)
  drawerNow.current = drawer
  const ownBack = useRef(false)
  useEffect(() => {
    if (!page) return
    if (drawer && !history.state?.agpDrawer) history.pushState({ agpDrawer: true }, '', location.pathname)
    else if (!drawer && history.state?.agpDrawer) {
      ownBack.current = true
      history.back()
    }
  }, [page, drawer])
  const mainNow = useRef(main)
  mainNow.current = main
  const selectedNow = useRef(selected)
  selectedNow.current = selected
  const viewNow = useRef(view)
  viewNow.current = view
  const assistantNow = useRef(assistant)
  assistantNow.current = assistant
  useEffect(() => {
    if (!page) return
    const onPop = () => {
      if (ownBack.current) return void (ownBack.current = false)
      if (drawerNow.current) return setDrawer(false)
      const r = routeOf()
      const { agArt, agFrom, agScroll } = artifactHistory()
      // Used: this entry's chat is on screen as it was, or loads with it now.
      if (agScroll) queueMicrotask(() => history.replaceState({ ...history.state, agScroll: undefined }, ''))
      if (r.kind === 'thread') {
        const thread = r.thread === ASSISTANT ? (assistantNow.current.thread?.id ?? null) : r.thread
        // Back to the chat already under the Artifacts view: shown as it was, not opened anew.
        if (thread !== selectedNow.current || (thread === null && mainNow.current.kind === 'thread')) {
          if (r.thread === ASSISTANT) assistantNow.current.go()
          else open(r.thread)
        } else setMain({ kind: 'thread' }), setPane('chat')
        // The entry says whether the panel was open there.
        const key = thread ?? viewNow.current
        setPanels(({ [key]: _, ...rest }) => (agArt ? { ...rest, [key]: agArt } : rest))
        return
      }
      if (r.kind === 'settings') setSection(showRouteSection(r))
      if (r.kind === 'artifacts' && agFrom) {
        setFrom(agFrom)
        setArtifactsT((n) => n + 1)
        setMain({ kind: 'artifacts', focus: agFrom.id })
      } else setMain(mainOf(r))
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page])

  // Closing while threads are answering: stop them, or let them go on on the server (they are
  // announced when done, and found again here later).
  useEffect(() => {
    // The page has no window to close: threads keep answering on the server when the tab goes.
    if (page) return
    return setCloseGuard(win.pid, async () => {
      const busy = (await listThreads(false).catch(() => [] as Thread[])).filter((t) => t.running)
      if (!busy.length) return true
      const choice = await choose({
        title: busy.length === 1 ? `“${busy[0].title}” is still answering` : `${busy.length} threads are still answering`,
        body: 'They can keep going on the server while Agents is closed, even with this tab closed, and you get a notification when an answer is in. Or stop them now.',
        buttons: [
          { id: 'cancel', label: 'Cancel' },
          { id: 'stop', label: busy.length === 1 ? 'Stop and close' : 'Stop all and close', danger: true },
          { id: 'keep', label: 'Keep running', primary: true },
        ],
      })
      if (choice === 'stop') {
        await Promise.all(busy.map((t) => stopThread(t.id).catch(() => {})))
        return true
      }
      if (choice !== 'keep') return false
      // The click on Keep running lets the browser ask about its own notifications, once.
      void allowNotifications()
      return true
    })
  }, [win.pid, page])

  const refresh = useCallback(() => {
    listThreads(false).then(
      // Running ones are announced when done, if that happens while their answer is not on screen.
      (list) => (setThreads(list), setListError(null)),
      (e: Error) => setListError(e.message),
    )
    listProjects().then(setProjects, () => {})
  }, [])
  useEffect(refresh, [refresh])
  // Moved back or deleted in Settings → Agents → Archived.
  useEffect(() => {
    window.addEventListener(THREADS_CHANGED, refresh)
    return () => window.removeEventListener(THREADS_CHANGED, refresh)
  }, [refresh])
  // Titles being thought of arrive a moment after the answer starts, titles being checked a moment
  // after it ends, and threads answering in the background finish on their own: look again until
  // the titles are in and nothing is running.
  useEffect(() => {
    const titling = threads.some((t) => t.titling || t.checkingTitle || t.suggestingReply)
    if (!titling && !threads.some((t) => t.running || t.helpers)) return
    const timer = setTimeout(refresh, titling ? 1500 : 3000)
    return () => clearTimeout(timer)
  }, [threads, refresh])
  const rename = (t: Thread, title: string) => {
    setRenaming(null)
    if (title.trim() && title.trim() !== t.title) updateThread(t.id, { title: title.trim() }).then(refresh, () => {})
  }

  const query = q.trim().toLowerCase()
  // Earlier titles count too: a thread is found by the name it had when you last saw it.
  // The assistant has its own row above the lists: it is in none of them.
  const listed = useMemo(() => threads.filter((t) => !t.assistant), [threads])
  const shown = useMemo(() => listed.filter((t) => threadMatches(t, query)), [listed, query])
  const inProject = useCallback((t: Thread) => t.projectId !== null && projects.some((p) => p.id === t.projectId), [projects])

  const remove = async (t: Thread) => {
    if (!(await ask({ title: `Delete “${t.title}”?`, body: 'The thread and everything in it is gone for good. Archive it instead to keep it out of the way.', confirm: 'Delete', danger: true }))) return
    await deleteThread(t.id).catch(() => {})
    dropDraft(t.id)
    forgetWindow(t.id)
    if (selected === t.id) open(null)
    refresh()
  }
  const archive = async (t: Thread, value: boolean) => {
    await updateThread(t.id, { archived: value }).catch(() => {})
    if (selected === t.id) open(null)
    refresh()
  }
  const pin = (t: Thread) => void updateThread(t.id, { pinned: !t.pinned }).then(refresh, () => {})
  // A fresh title from the title model, shown as being thought of until it lands.
  const regenerate = (t: Thread) => {
    setThreads((list) => list.map((x) => (x.id === t.id ? { ...x, titling: true } : x)))
    regenerateTitle(t.id).then(refresh, (e: Error) => (refresh(), void tell({ title: 'No new title', body: e.message })))
  }
  const move = (t: Thread, projectId: number | null) => void updateThread(t.id, { projectId }).then(refresh, () => {})

  // What the sidebar's selection can do to many threads at once. The server has no bulk endpoint,
  // so every thread takes the call a single one does, a few at a time, and what failed is said
  // rather than dropped (see agentsSidebar/bulk.ts).
  const selection = useThreadSelection()
  const [bulkBusy, setBulkBusy] = useState(false)
  /** The selected threads, in the order the list shows them. */
  const selectedThreads = () => {
    const byId = new Map(threads.map((t) => [t.id, t]))
    // The list's order first, then any selected thread the list no longer shows; each once.
    const ids = [...new Set([...selection.order(), ...selection.ids])].filter((id) => selection.has(id))
    return ids.flatMap((id) => byId.get(id) ?? [])
  }
  const runSelection = async (verb: string, job: (t: Thread) => Promise<unknown>) => {
    const list = selectedThreads()
    if (!list.length) return
    setBulkBusy(true)
    try {
      const result = await runBulk(list, job)
      reportBulk(verb, result, (t) => t.title)
      if (result.done.some((t) => t.id === selected)) open(null)
      selection.clear()
      refresh()
    } finally {
      setBulkBusy(false)
    }
  }
  const bulk: Bulk = {
    busy: bulkBusy,
    archive: () => void runSelection('Archived', (t) => updateThread(t.id, { archived: true })),
    remove: () =>
      void (async () => {
        const list = selectedThreads()
        if (!list.length) return
        const running = list.filter((t) => t.running).length
        const ok = await ask({
          title: `Delete ${list.length === 1 ? `“${list[0].title}”` : `${list.length} threads`}?`,
          body: `${running ? `${running === 1 ? 'One is' : `${running} are`} still answering and will be stopped. ` : ''}The threads and everything in them are gone for good. Archive them instead to keep them out of the way.`,
          confirm: list.length === 1 ? 'Delete' : `Delete ${list.length}`,
          danger: true,
        })
        if (!ok) return
        await runSelection('Deleted', async (t) => {
          await deleteThread(t.id)
          dropDraft(t.id)
          forgetWindow(t.id)
        })
      })(),
    move: (projectId) => void runSelection('Moved', (t) => updateThread(t.id, { projectId })),
    moveMenu: () =>
      tidyMenu([
        ...projects.map((p) => ({ label: p.name, onSelect: () => bulk.move(p.id) })),
        ...(projects.length ? [{ separator: true as const }] : []),
        { label: 'No project', onSelect: () => bulk.move(null) },
      ]),
    menu: () => [
      { label: 'Archive', onSelect: bulk.archive },
      { label: 'Move to project', submenu: bulk.moveMenu() },
      { separator: true },
      { label: 'Delete…', danger: true, onSelect: bulk.remove },
    ],
  }
  const menu = (t: Thread): MenuItem[] => [
    { label: 'Open', onSelect: () => open(t.id) },
    { label: t.pinned ? 'Unpin' : 'Pin', onSelect: () => pin(t) },
    {
      label: 'Move to project',
      submenu: tidyMenu([
        ...projects.map((p) => ({ label: p.name, checked: t.projectId === p.id, onSelect: () => move(t, p.id) })),
        { separator: true },
        { label: 'No project', checked: !inProject(t), onSelect: () => move(t, null) },
      ]),
    },
    { label: 'Rename…', onSelect: () => setRenaming(t.id) },
    { label: 'Regenerate title', hint: regenerateHint(t), disabled: t.titling, onSelect: () => regenerate(t) },
    { label: 'Copy as Markdown', onSelect: () => copyWholeThread(t.id) },
    { label: 'Share thread…', onSelect: () => void openShareDialog(t) },
    { separator: true },
    t.archived ? { label: 'Move back to threads', onSelect: () => archive(t, false) } : { label: 'Archive', onSelect: () => archive(t, true) },
    { label: 'Delete…', danger: true, onSelect: () => remove(t) },
  ]

  // Projects: fold them, rename, reorder by dragging, delete (their threads stay).
  const toggleFold = (id: number) =>
    setFolded((f) => {
      const next = f.includes(id) ? f.filter((x) => x !== id) : [...f, id]
      try {
        accountStorage.set(FOLDED_PROJECTS, JSON.stringify(next))
      } catch {
        /* not remembered */
      }
      return next
    })
  const removeProject = async (p: Project) => {
    if (!(await ask({ title: `Delete the project “${p.name}”?`, body: 'Its threads stay, outside any project. What the agent remembers about this project is deleted.', confirm: 'Delete project', danger: true }))) return
    await deleteProject(p.id).catch(() => {})
    refresh()
  }
  const projectMenu = (p: Project): MenuItem[] => [
    { label: 'New thread in this project', onSelect: () => open(null, p.id) },
    { label: 'Project memory', onSelect: () => openMemory(p.id) },
    { label: 'Always-on skills…', onSelect: () => (showProjectSkills(p.id), showAgentsSection('skills'), openSettings()) },
    { label: 'Rename…', onSelect: () => setRenamingProject(p.id) },
    { separator: true },
    { label: 'Delete project…', danger: true, onSelect: () => void removeProject(p) },
  ]
  const reorder = (moved: number, before: number) => {
    if (moved === before) return
    const ids = projects.map((p) => p.id).filter((id) => id !== moved)
    ids.splice(ids.indexOf(before), 0, moved)
    setProjects(ids.map((id) => projects.find((p) => p.id === id)!))
    void orderProjects(ids).then(setProjects, () => {})
  }
  // A project drags before another project; a thread drags into a project, or out (onto Threads).
  const dropZone = (key: string, accept: (d: NonNullable<Drag>) => boolean, onDrop: (d: NonNullable<Drag>) => void) => ({
    onDragOver: (e: React.DragEvent) => {
      if (!drag || !accept(drag)) return
      e.preventDefault()
      setDropAt(key)
    },
    onDragLeave: () => setDropAt((k) => (k === key ? null : k)),
    onDrop: (e: React.DragEvent) => {
      e.preventDefault()
      if (drag && accept(drag)) onDrop(drag)
      setDrag(null)
      setDropAt(null)
    },
  })
  const dragging = (d: Drag) => ({
    draggable: true,
    onDragStart: (e: React.DragEvent) => {
      e.dataTransfer.effectAllowed = 'move'
      e.dataTransfer.setData('text/plain', d!.kind === 'project' ? `project ${d!.id}` : `thread ${d!.id}`)
      setDrag(d)
    },
    onDragEnd: () => (setDrag(null), setDropAt(null)),
  })

  // The sidebar folds to a rail of icons; remembered on this device. In a narrow window the list
  // and the conversation take turns instead, so there is nothing to fold.
  const root = useRef<HTMLDivElement>(null)
  /** Ctrl+F asked for the thread search before that field was on screen. */
  const findFocus = useRef(false)
  const [narrowWindow, setNarrow] = useState(false)
  useEffect(() => {
    const el = root.current
    if (!el || page) return
    const ro = new ResizeObserver(([e]) => setNarrow(e.contentRect.width <= 620))
    ro.observe(el)
    return () => ro.disconnect()
  }, [page])
  // On the page, phones get the sidebar as a drawer over the conversation instead.
  const phone = useIsMobile()
  const narrow = page ? phone : narrowWindow
  // A swipe in from the left edge: the page's drawer on a phone (and swiped left, it closes), and in
  // the native apps a narrow window's thread list (src/os/useEdgeSwipe.ts).
  // The artifact panel (AgentsArtifactPanel.tsx): which artifact each chat has beside it, this session.
  const [panels, setPanels] = useState<Record<string, string>>(() => {
    const { agArt } = route?.kind === 'thread' ? artifactHistory() : {}
    return agArt && route?.kind === 'thread' && route.thread && route.thread !== ASSISTANT ? { [route.thread]: agArt } : {}
  })
  const panelKey = selected ?? view
  const panelId = main.kind === 'thread' && (page || !narrow || pane === 'chat') ? (panels[panelKey] ?? null) : null
  const [panelCovering, setPanelCovering] = useState(false)
  const panelCovers = !!panelId && panelCovering
  const openPanel = (id: string) => setPanels((p) => ({ ...p, [panelKey]: id }))
  // The panel's console puts the page's errors in the open chat's message box (Conversation sets it).
  const attachText = useRef<AttachText | null>(null)
  const closePanel = () => setPanels(({ [panelKey]: _, ...rest }) => rest)
  useEdgeSwipe(root, { pid: null, enabled: page && phone && !panelCovers, open: drawer, onOpen: () => setDrawer(true), onClose: () => setDrawer(false) })
  useSideDrawer(win.pid, { enabled: !page && narrow && !panelCovers, open: pane === 'list' && main.kind === 'thread', onOpen: () => (setMain({ kind: 'thread' }), setPane('list')) })

  // The panel's history entry on the page, so Back closes it (and a reload keeps it).
  useEffect(() => {
    if (!page) return
    const had = artifactHistory()
    if (panelId) {
      const state = { ...history.state, agArt: panelId, agKey: panelKey }
      if (!had.agArt) history.pushState(state, '', location.pathname)
      else if (had.agArt !== panelId) history.replaceState(state, '', location.pathname)
    } else if (had.agArt && had.agKey === panelKey && main.kind === 'thread') {
      ownBack.current = true
      history.back()
    }
  }, [page, panelId, panelKey, main.kind])

  const [collapsed, setCollapsed] = useState(() => {
    try {
      return accountStorage.get(page ? PAGE_SIDEBAR_KEY : SIDEBAR_KEY) === 'collapsed'
    } catch {
      return false
    }
  })
  const fold = (c: boolean) => {
    setCollapsed(c)
    try {
      accountStorage.set(page ? PAGE_SIDEBAR_KEY : SIDEBAR_KEY, c ? 'collapsed' : 'open')
    } catch {
      /* not remembered */
    }
  }
  const rail = collapsed && !narrow
  // Threads with an answer nobody looked at yet (this browser's memory): the sidebar styles show them.
  const isUnread = useUnread(threads, main.kind === 'thread' && (page || !narrow || pane === 'chat') ? selected : null)
  const { sidebarStyle } = useAgentSettings()

  // Ctrl+F never reaches the app (the desktop takes the keypress itself), so it arrives as
  // mvlos:find. Focus the search this window is showing. Two Agents windows stay apart because
  // the field is looked up inside this one.
  const focusFindField = (memory: boolean) => {
    const winEl = root.current?.closest('.window')
    if (!winEl) return false
    const field = winEl.querySelector<HTMLInputElement>(memory ? 'input[aria-label="Search memory"]' : 'input[aria-label="Search threads"]')
    if (!field) return false
    if (document.activeElement === field) field.select()
    else field.focus()
    return true
  }
  useEffect(() => {
    const onFind = (e: Event) => {
      const pid = (e as CustomEvent<{ pid: number }>).detail?.pid
      if (pid !== win.pid) return
      const memory = main.kind === 'settings' && section === 'memory'
      // The thread search is not on screen in the rail, or on a narrow window's chat pane.
      // Open it first; the effect below focuses once it has been drawn.
      if (!memory && (rail || (narrow && pane === 'chat'))) {
        findFocus.current = true
        if (rail) fold(false)
        if (narrow && pane === 'chat') setPane('list')
        return
      }
      focusFindField(memory)
    }
    window.addEventListener('mvlos:find', onFind)
    return () => window.removeEventListener('mvlos:find', onFind)
  }, [win.pid, main.kind, narrow, pane, rail])
  useEffect(() => {
    if (!findFocus.current) return
    if (focusFindField(main.kind === 'settings' && section === 'memory')) findFocus.current = false
  }, [pane, collapsed, narrow, main.kind, section])

  const sideWidth = sideWidthPref.use()
  // At most half the app, never under the minimum.
  const sideMax = (w: number) => Math.max(SIDE_MIN, Math.floor(w / 2))
  const setSideWidth = (w: number) => sideWidthPref.set(Math.min(Math.max(Math.round(w), SIDE_MIN), sideMax(root.current?.clientWidth ?? 2 * w)))
  const startResize = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    const handle = e.currentTarget
    handle.setPointerCapture(e.pointerId)
    const left = root.current?.getBoundingClientRect().left ?? 0
    const move = (ev: PointerEvent) => setSideWidth(toUi(ev.clientX - left))
    const end = () => {
      handle.removeEventListener('pointermove', move)
      handle.removeEventListener('pointerup', end)
      handle.removeEventListener('pointercancel', end)
      root.current?.classList.remove('is-resizing')
    }
    root.current?.classList.add('is-resizing')
    handle.addEventListener('pointermove', move)
    handle.addEventListener('pointerup', end)
    handle.addEventListener('pointercancel', end)
  }
  const resizeKey = (e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 48 : 16
    const key: Record<string, () => void> = {
      ArrowLeft: () => setSideWidth(sideWidth - step),
      ArrowRight: () => setSideWidth(sideWidth + step),
      Home: () => setSideWidth(SIDE_MIN),
      End: () => setSideWidth(Infinity),
      Enter: () => sideWidthPref.set(SIDE_DEFAULT),
    }
    if (!key[e.key]) return
    e.preventDefault()
    key[e.key]()
  }
  const newThread = () => {
    open(null)
  }
  const openSettings = () => {
    if (main.kind !== 'settings') setSection(null)
    setMain({ kind: 'settings' })
    setPane('chat')
    setDrawer(false)
  }
  // Memory and the archived threads are sections of the settings.
  const openSection = (show: () => void) => {
    show()
    setMain({ kind: 'settings' })
    setPane('chat')
    setDrawer(false)
  }
  const openMemory = (scope: number | null = null) => openSection(() => showAgentsMemory(scope))
  const openArchived = () => openSection(() => showAgentsSection('archived'))
  // The Image Studio is an app of its own.
  const openStudio = () => wm.open('imagestudio', { t: String(Date.now()) })
  const openTasks = () => {
    setMain({ kind: 'tasks', focus: null })
    setPane('chat')
    setDrawer(false)
  }
  const openArtifacts = (focus: string | null = null, back: ArtifactReturn | null = null) => {
    setFrom(back)
    // Already there (the sidebar's Artifacts): the entry forgets the chat it came from.
    if (page && !back && main.kind === 'artifacts') history.replaceState(null, '', location.pathname)
    setArtifactsT((n) => n + 1)
    setMain({ kind: 'artifacts', focus })
    setPane('chat')
    setDrawer(false)
  }
  // From a chat: where it was scrolled to goes along, so Back finds it there.
  const chatScroll = (): ChatScroll => {
    const el = root.current?.querySelector<HTMLElement>('.agt-chat .agt-scroll')
    return el ? { top: el.scrollTop, pinned: el.scrollTop >= latestTop(el) - 40, at: messageAt(el) } : { top: 0, pinned: true }
  }
  const openInArtifacts = (id: string) => {
    const scroll = chatScroll()
    // On the chat's own entry too, should going back to it load the page again.
    if (page) history.replaceState({ ...history.state, agScroll: { ...scroll, thread: selected } }, '')
    openArtifacts(id, { id, thread: selected, ...scroll })
  }
  const backToChat = () => {
    if (page && artifactHistory().agFrom) return history.back()
    setMain({ kind: 'thread' })
    setPane('chat')
  }
  useEffect(() => {
    if (main.kind !== 'artifacts') setFrom(null)
  }, [main.kind])
  useEffect(() => {
    if (!page && (win.props.artfrom ?? '') !== (from ? JSON.stringify(from) : '')) wm.setProps(win.pid, { artfrom: from ? JSON.stringify(from) : '' })
  }, [page, from, win.pid, win.props.artfrom, wm])
  // The window's Back (the mouse button, the browser's, a phone's): the panel, then back to the chat.
  useBackButton(win.pid, {
    back: () => {
      if (page) return false
      if (panelId) return closePanel()
      if (main.kind === 'artifacts' && from) return backToChat()
      return false
    },
  })
  // Runs going and runs waiting for an answer, for the Tasks tab's badge.
  const taskBadge = useTaskBadge()
  const newProject = () => {
    fold(false)
    setPane('list')
    setAddingProject(true)
  }

  // The Agents page (/agents), at the thread on screen, in a new tab.
  const openFullPage = () => void window.open(agentsPageUrl(main.kind === 'thread' ? (assistant.shown ? ASSISTANT : selected) : null), '_blank', 'noopener')
  const assistantMenu = (): MenuItem[] => {
    const t = assistant.thread
    return [
      { label: 'Open', onSelect: assistant.go },
      { label: 'Start fresh…', hint: 'A clean context; the messages stay to read', disabled: !t || t.running, onSelect: () => void askStartFresh(assistant.name, !!t?.bank) },
      ...(t ? [{ label: 'Copy as Markdown', onSelect: () => copyWholeThread(t.id) }, { label: 'Share thread…', onSelect: () => void openShareDialog(t) }] : []),
      { separator: true },
      { label: 'Assistant settings…', onSelect: () => openSection(() => showAgentsSection('assistant')) },
      { label: 'Delete history…', danger: true, disabled: !t, onSelect: () => void confirmDeleteHistory(assistant.name) },
    ]
  }

  // Right-clicks nobody nearer handled: text fields get cut/copy/paste, a selection or a link its
  // own items, and the rest no browser menu.
  const rootMenu = (e: React.MouseEvent) => {
    if (e.shiftKey) return
    const el = e.target as Element
    const field = isField(el)
    if (field) return openContextMenu(e, fieldMenu(field))
    const items = textItems(e.currentTarget, el)
    if (items.length) openContextMenu(e, items)
    else e.preventDefault()
  }
  const sideMenu = (e: React.MouseEvent) => {
    const el = e.target as Element
    if (e.shiftKey || isField(el) || el.closest('.agt-item, .agt-project-head')) return
    openContextMenu(
      e,
      tidyMenu([
        ...textItems(e.currentTarget, el),
        { separator: true },
        { label: 'New thread', onSelect: newThread },
        { label: 'New project…', onSelect: newProject },
        { separator: true },
        { label: 'Archived', onSelect: openArchived },
        { label: 'Memory', onSelect: () => openMemory(null) },
        { label: 'Tasks', onSelect: openTasks },
        { label: 'Artifacts', onSelect: () => openArtifacts() },
        { label: leaveLabel('Image Studio'), onSelect: openStudio },
        { label: 'Settings…', onSelect: openSettings },
        ...(page ? [] : [{ label: 'Open in full page', hint: 'Agents on a page of its own, in a new tab', onSelect: openFullPage }]),
        { separator: true },
        { label: 'Sidebar style', submenu: SIDEBAR_STYLES.map((s) => ({ label: s.label, checked: sidebarStyle === s.id, onSelect: () => setAgentSettings({ sidebarStyle: s.id }) })) },
        ...(narrow ? [] : [{ separator: true as const }, { label: rail ? 'Show the sidebar' : 'Hide the sidebar', onSelect: () => fold(!rail) }]),
      ]),
    )
  }

  const sideCtx: SideCtx = {
    narrow,
    q,
    setQ,
    query,
    listError,
    threads: listed,
    shown,
    assistant: assistant.on ? { name: assistant.name, thread: assistant.thread, active: main.kind === 'thread' && assistant.shown, open: assistant.go, menu: assistantMenu } : null,
    projects,
    inProject,
    selected,
    mainKind: main.kind,
    isUnread,
    renaming,
    setRenaming,
    rename,
    renamingProject,
    setRenamingProject,
    addingProject,
    setAddingProject,
    addProject: (name) => void createProject(name).then(refresh, () => {}),
    renameProject: (p, name) => void renameProject(p.id, name).then(refresh, () => {}),
    folded,
    toggleFold,
    drag,
    dropAt,
    dropZone,
    dragging,
    move,
    reorder,
    menu,
    selection,
    bulk,
    projectMenu,
    open,
    newThread,
    newProject,
    openStudio,
    openTasks,
    openArtifacts,
    taskBadge,
    openMemory,
    openSettings,
    openArchived,
    hide: () => fold(true),
    show: () => fold(false),
    findThreads: () => {
      findFocus.current = true
      fold(false)
      setPane('list')
    },
  }

  // The Agents page: a chat website's layout around the same app (src/apps/agentsPage/PageLayout.tsx).
  const pageChrome: PageChrome | undefined = page
    ? { lead: <PageLead phone={phone} collapsed={collapsed} onMenu={() => setDrawer(true)} onShow={() => fold(false)} onNew={newThread} /> }
    : undefined
  // The chat stays mounted (hidden) under an Artifacts view opened from it: its place, the message
  // box and an answer coming in are as they were on the way back.
  const kept = main.kind === 'artifacts' && !!from && from.thread === selected && view !== ASSISTANT
  const chat =
    main.kind !== 'thread' && !kept ? null : view === ASSISTANT ? (
      <p className="agt-wait muted">Opening {assistant.name}…</p>
    ) : (
      <div className={`agt-chat${kept ? ' is-kept' : ''}`}>
        <Conversation
          key={view}
          restore={[from, artifactHistory().agScroll].find((r) => r && r.thread === selected) ?? undefined}
          listThread={threads.find((t) => t.id === selected)}
          id={selected}
          draftProject={draftProject}
          projects={projects}
          ask={view.startsWith('new') || assistant.shown ? question : null}
          onAsked={() => setQuestion(null)}
          onBack={() => (page ? setDrawer(true) : setPane('list'))}
          onCreated={(t) => {
            setSelected(t.id)
          }}
          onChanged={refresh}
          onArchive={archive}
          onDelete={remove}
          onOpenRun={(focus) => (setMain({ kind: 'tasks', focus }), setPane('chat'))}
          onOpenArtifact={openPanel}
          onOpenArtifactFull={openInArtifacts}
          attachText={attachText}
          onOpenThread={(id) => (open(id), refresh())}
          onFullPage={page ? undefined : openFullPage}
          page={pageChrome}
        />
      </div>
    )
  const other =
    main.kind === 'settings' ? (
      <SettingsPane onSection={setSection} onBack={() => (setMain({ kind: 'thread' }), setPane('list'), page && phone && setDrawer(true))} />
    ) : main.kind === 'tasks' ? (
      <TasksView focus={main.focus} fromThread={selected} onBack={() => (setMain({ kind: 'thread' }), setPane('list'), page && phone && setDrawer(true))} onOpenThread={(id) => (open(id), refresh())} />
    ) : main.kind === 'artifacts' ? (
      <Artifacts win={{ ...win, props: main.focus ? { artifact: main.focus, t: String(artifactsT) } : {} }} returnTo={from ? backToChat : undefined} onBack={() => (setMain({ kind: 'thread' }), setPane('list'), page && phone && setDrawer(true))} />
    ) : null
  const panel = panelId && (
    <AgentsArtifactPanel key={`${panelKey}:${panelId}`} id={panelId} chat={selected} root={root} phone={phone} onClose={closePanel} onCover={setPanelCovering} onOpenInArtifacts={openInArtifacts} onAddToMessage={(text) => (attachText.current ? attachText.current(text, 'Console errors', 'Artifact console') : 'The chat is not open')} />
  )
  // A call goes on while the settings, the tasks or the artifacts are on screen.
  const callBar = <CallBar thread={null} onOpen={(id) => (open(id), refresh())} />
  if (page)
    return (
      <AgentsPageLayout ref={root} ctx={sideCtx} phone={phone} collapsed={collapsed} drawer={drawer} onDrawer={setDrawer} onContextMenu={rootMenu} onSideMenu={sideMenu} panel={panel}>
        {chat}
        {/* Settings, Tasks, Artifacts and Memory get the page's roomier look from this frame (page.css). */}
        {other && <div className={`agp-panel is-${main.kind}`}>{callBar}{other}</div>}
      </AgentsPageLayout>
    )
  return (
    <div ref={root} className={`nb agt is-${pane} ${rail ? 'is-rail' : ''}`} style={rail || narrow ? undefined : ({ '--agt-side-w': `min(${sideWidth}px, 50%)` } as React.CSSProperties)} onContextMenu={rootMenu}>
      {rail ? (
        <Rail ctx={sideCtx} onContextMenu={sideMenu} />
      ) : (
        <aside className={`nb-side agt-side is-side-${sidebarStyle}`} onContextMenu={sideMenu} onKeyDown={(e) => sideKeys(e, sideCtx)}>
          <AgentsSidebar style={sidebarStyle} ctx={sideCtx} />
          {!narrow && (
            <div
              className="agt-resize"
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize the sidebar"
              aria-valuemin={SIDE_MIN}
              aria-valuenow={sideWidth}
              tabIndex={0}
              title="Drag to resize, double-click to reset"
              onPointerDown={startResize}
              onDoubleClick={() => sideWidthPref.set(SIDE_DEFAULT)}
              onKeyDown={resizeKey}
            />
          )}
        </aside>
      )}
      <section className="nb-main">
        {chat}
        {other && callBar}
        {other}
      </section>
      {panel}
    </div>
  )
}


/** The agent's plan for a long job: "3/12" with the step it is on; tap for the whole list. */
function TodoChip({ todos, running, onDismiss }: { todos: Todo[]; running: boolean; onDismiss: () => void }) {
  const [open, setOpen] = useState(false)
  const done = todos.filter((t) => t.status === 'done').length
  const active = todos.find((t) => t.status === 'active') ?? todos.find((t) => t.status === 'pending')
  return (
    <div className={`agt-todos ${open ? 'is-open' : ''}`}>
      {open && (
        <ol className="agt-todo-list">
          {todos.map((t, i) => (
            <li key={i} className={`is-${t.status}`}>
              <span className={`agt-todo-mark ${t.status === 'active' && running ? 'is-live' : ''}`} aria-label={t.status}>
                {t.status === 'done' ? '✓' : t.status === 'active' ? '●' : '○'}
              </span>
              {t.text}
            </li>
          ))}
        </ol>
      )}
      <button type="button" className="agt-todo-bar" onClick={() => setOpen((o) => !o)} aria-expanded={open} title={open ? 'Hide the plan' : 'Show the plan'}>
        <span className="agt-todo-count">
          {done}/{todos.length}
        </span>
        <span className="agt-todo-track" aria-hidden>
          <span style={{ width: `${(done / Math.max(1, todos.length)) * 100}%` }} />
        </span>
        <span className="agt-todo-now">{done === todos.length ? 'All done' : active?.text}</span>
        <span className={`agt-chev ${open ? '' : 'is-up'}`}>
          <Icon name="chevron" size={12} />
        </span>
      </button>
      <button type="button" className="agt-todo-dismiss" onClick={onDismiss} aria-label="Dismiss the plan" title="Dismiss the plan (the agent forgets it too)">
        ×
      </button>
    </div>
  )
}

export type EmbeddedConversation = {
  folder: { path: string; label: string; browser: ReturnType<typeof browserStoreIdentity> }
  workdir: Workdir | null
  attachment?: { id: number; file: Attachment }
  onCallDone: () => void
  onState: (thread: Thread | null, answering: boolean) => void
}
/** Adds text to the message box as a file, never sending it; says why when it can't. */
export type AttachText = (text: string, name: string, source: string) => string | null
type ConversationProps = {
  embedded?: EmbeddedConversation
  id: string | null
  /** The project a new thread goes into */
  draftProject: number | null
  projects: Project[]
  /** The thread as the list last saw it: a title set there (or thought of later) shows here too */
  listThread?: Thread
  /** A question to send as soon as the conversation opens (from Spotlight) */
  ask: { text: string; mode: Mode } | null
  onAsked: () => void
  onBack: () => void
  onCreated: (t: Thread) => void
  onChanged: () => void
  onArchive: (t: Thread, archived: boolean) => void
  onDelete: (t: Thread) => void
  /** Opens a task's run in the Tasks tab (a task that continues this thread) */
  onOpenRun: (focus: TasksFocus) => void
  /** Shows an artifact beside the chat (an artifact the agent made) */
  onOpenArtifact?: (id: string) => void
  /** Opens it in the Artifacts tab instead */
  onOpenArtifactFull?: (id: string) => void
  /** Set to what adds a file to this conversation's message box, while it is there */
  attachText?: React.RefObject<AttachText | null>
  /** Where the chat was scrolled to when it was left for an artifact, should it have to load again */
  restore?: ChatScroll
  /** Opens another thread (a subagent's work, branched) */
  onOpenThread: (id: string) => void
  /** The window's "Open in full page": this thread on the Agents page, in a new tab */
  onFullPage?: () => void
  /** On the Agents page: its chrome (the sidebar button), a greeting over the message box while the thread is empty */
  page?: PageChrome
}

export function Conversation({ embedded, id, draftProject, projects, listThread, ask, onAsked, onBack, onCreated, onChanged, onArchive, onDelete, onOpenRun, onOpenArtifact, onOpenArtifactFull, attachText, restore, onOpenThread, onFullPage, page }: ConversationProps) {
  const wm = useWM()
  // A thread opened earlier this session shows as it was left, at once, and is read again. Until
  // the first of either, the list's copy says which thread this is: its title, model and tools.
  const [left] = useState<LastWindow | null>(() => (id ? lastWindow(id) : null))
  const [thread, setThread] = useState<Thread | null>(() => (left ? { ...left.thread, ...(listThread ? { ...listThread, subagents: left.thread.subagents, taskRuns: left.thread.taskRuns } : {}) } : id && listThread?.id === id ? listThread : null))
  const [messages, setMessages] = useState<AgentMessage[]>(left?.messages ?? [])
  // Its messages are here (as left, or read): until then the conversation says it is opening.
  const [loaded, setLoaded] = useState(!id || !!left)
  const opening = !!id && (!loaded || (!!thread && thread.id !== id))
  const [openError, setOpenError] = useState<Error | null>(null)
  const [openAgain, setOpenAgain] = useState(0)
  const tryAgain = useCallback(() => setOpenAgain((n) => n + 1), [])
  useBackOnline(!!openError, tryAgain)
  // A conversation loads from its end: whether there is more before it, what wrote the last reply there.
  const [older, setOlder] = useState<Older | null>(left?.older ?? null)
  const messagesNow = useRef(messages)
  messagesNow.current = messages
  /** Shows a thread as read from the server, keeping the older messages already loaded. */
  const take = (r: { messages: AgentMessage[] } & Partial<Older>, have = messagesNow.current) => {
    const merged = r.more === undefined ? { messages: r.messages, kept: false } : mergeWindow(have, r.messages)
    messagesNow.current = merged.messages
    setMessages(merged.messages)
    if (!merged.kept) setOlder(r.more === undefined ? null : { more: r.more, by: r.by ?? null, turn: r.turn ?? null })
  }
  // Kept for coming back to it, as the conversation closes.
  const leaving = useRef<LastWindow | null>(null)
  leaving.current = id && loaded && thread?.id === id ? { thread, messages, older } : null
  useEffect(() => () => void (leaving.current && keepWindow(leaving.current)), [id])
  const assistantPrefs = useAssistantPrefs()
  // The currencies the answers mention, offered when you open an amount in one (src/os/MoneyAmount.tsx).
  const threadCurrencies = useMemo(() => currenciesIn(messages.filter((m) => m.role === 'assistant' && m.content).map((m) => m.content)), [messages])
  const [models, setModels] = useState<ModelInfo[]>([])
  const [draftMode, setDraftMode] = useState<Mode>(() => ask?.mode ?? agentSettings().mode)
  const [approvals, setApprovals] = useState<PendingApproval[]>([])
  // The message box starts from what was left there last time (src/data/agentDrafts.ts).
  const [photoPicker, setPhotoPicker] = useState(false)
  const [files, setFiles] = useState<Attachment[]>(() => getDraft(id ?? 'new')?.files ?? (embedded ? [textAttachment(`Xed work folder: ${embedded.folder.label}. Terminal calls are confined to this folder. Use terminal and terminal_capabilities for browser-kept files.`, 'Xed work folder.txt')] : []))
  const latestFiles = useRef(files)
  latestFiles.current = files
  const [reading, setReading] = useState(0)
  // Where reading a big file is (a PDF's pages, then its page pictures), beside "Reading 1…".
  const [readingNote, setReadingNote] = useState<string | null>(null)
  const settingsNow = useAgentSettings()
  const whileWorking = settingsNow.whileWorking
  const [draftTools, setDraftTools] = useState<ToolGroup[]>(settingsNow.tools)
  const account = useAccount()
  const { accounts: mailAccounts } = useMailAccounts()
  const deviceInputs = { camera: useRef<HTMLInputElement>(null), library: useRef<HTMLInputElement>(null), files: useRef<HTMLInputElement>(null) }
  const [draftModel, setDraftModel] = useState<string | null>(null)
  // The thinking effort a new thread starts with (null: as the mode has it).
  const [draftEffort, setDraftEffort] = useState<Effort | null>(null)
  const [picking, setPicking] = useState(false)
  // The composer's sheets on a touch screen: a phone's "+" (attach, mode, tools, work folder, images,
  // permissions), and attach on its own (a tablet's "+", and the text field's menu). Null: closed.
  const [sheet, setSheet] = useState<'plus' | 'attach' | null>(null)
  const closeSheet = useCallback(() => setSheet(null), [])
  // The thread's subagents, all in one place (AgentsSubagents.tsx): the list, one, or a new one. Null: closed.
  const [home, setHome] = useState<HomeView | null>(null)
  const openHelper = useCallback((id: string | null) => setHome(id ? { at: 'one', id } : { at: 'list' }), [])
  useEffect(() => setHome((h) => (h?.at === 'one' ? null : h)), [thread?.id])
  useLayoutEffect(() => noteSubagents(thread?.subagents), [thread?.subagents])
  const modelPill = useRef<HTMLButtonElement>(null)
  const boxBar = useRef<HTMLDivElement>(null)
  const [draftWorkdir, setDraftWorkdir] = useState<Workdir | null>(embedded?.workdir ?? null)
  // New threads start in Auto: like Ask first, but web addresses it builds are checked for you.
  const [draftPermission, setDraftPermission] = useState<Permission>('auto')
  // Always-on skills switched off with their chips before the thread exists.
  const [draftSkillsOff, setDraftSkillsOff] = useState<string[]>([])
  const [skills, setSkills] = useState<Skill[]>([])
  const [mentionTools, setMentionTools] = useState<MentionTool[]>([])
  const [loraRevision, setLoraRevision] = useState(0)
  useEffect(() => {
    const changed = () => setLoraRevision((n) => n + 1)
    window.addEventListener(IMAGE_SETTINGS_EVENT, changed)
    return () => window.removeEventListener(IMAGE_SETTINGS_EVENT, changed)
  }, [])
  const [loras, setLoras] = useState<LoraDetail[] | null>(null)
  const [loraManager, setLoraManager] = useState(false)
  const phone = useIsMobile()
  const [loraError, setLoraError] = useState('')
  const [loraLoading, setLoraLoading] = useState(false)
  const [caret, setCaret] = useState(0)
  const [suggestionIndex, setSuggestionIndex] = useState(0)
  const [suggestionsDismissed, setSuggestionsDismissed] = useState(false)
  useEffect(() => { listMentionTools().then(setMentionTools, () => {}) }, [])
  const [text, setText] = useState(() => getDraft(id ?? 'new')?.text ?? '')
  // The message being sent, shown at once until the server's saved copy streams back.
  const [pendingUser, setPendingUser] = useState<PendingUserMessage | null>(null)
  const pendingSeq = useRef(-1)
  const [live, setLive] = useState<Live | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [renaming, setRenaming] = useState(false)
  const [ctxOpen, setCtxOpen] = useState(false)
  // Which side of the context-ring panel shows: the window's breakdown, or the thread's stats for nerds.
  const [ctxTab, setCtxTab] = useState<'context' | 'stats'>('context')
  const ctxId = useId()
  useEffect(() => setCtxOpen(false), [thread?.id])
  const [openingImages, setOpeningImages] = useState(false)
  // A compaction under way (asked for, or by itself in the middle of a turn): shown in place of the reply.
  const [compacting, setCompacting] = useState<{ auto: boolean } | null>(null)
  // A queued message being edited in the message box, and what was in the box before (back after).
  const [editingQ, setEditingQ] = useState<{ id: string; stash: { text: string; files: Attachment[] } } | null>(null)
  const abort = useRef<AbortController | null>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  const input = useRef<HTMLTextAreaElement>(null)
  const emoji = useEmojiTyping(input, text)
  // Dictation (src/data/dictation.ts): what is heard goes in at the cursor (or after the text),
  // for review; it is never sent by itself. Each dictated piece is remembered, so what the user
  // changes in it before sending can be offered as vocabulary (learnFromSent).
  const dictationAt = useRef({ before: '', after: '' })
  const dictated = useRef<Dictated[]>([])
  const [dictationNote, setDictationNote] = useState<string | null>(null)
  const dictation = useDictation(
    ({ text: heard, final, corrections }) => {
      const { before, after } = dictationAt.current
      const lead = before && heard && !/\s$/.test(before) ? ' ' : ''
      const tail = after && heard && !/^\s/.test(after) ? ' ' : ''
      const next = `${before}${lead}${heard}${tail}${after}`
      setText(next)
      if (!final) return
      if (heard) {
        const a = before.length + lead.length
        dictated.current = [...dictated.current.slice(-9), { text: heard, whole: next, a, b: a + heard.length }]
        if (corrections?.length) setDictationNote(`Vocabulary: ${corrections.map((c) => `${c.from} → ${c.to}`).join(', ')}`)
      }
      requestAnimationFrame(() => {
        const el = input.current
        if (!el) return
        el.focus()
        const caret = before.length + lead.length + heard.length
        el.setSelectionRange(caret, caret)
      })
    },
    () => {
      const el = input.current
      const from = el ? el.selectionStart : text.length
      const to = el ? el.selectionEnd : text.length
      // Not focused yet (a tap on the mic first): after the text.
      const at = el && document.activeElement === el ? [from, to] : [text.length, text.length]
      dictationAt.current = { before: text.slice(0, at[0]), after: text.slice(at[1]) }
      setDictationNote(null)
    },
    input,
  )
  useEffect(() => {
    if (!dictationNote) return
    const t = setTimeout(() => setDictationNote(null), 6000)
    return () => clearTimeout(t)
  }, [dictationNote])
  /** On sending: what the user changed in dictated text, offered as new vocabulary. */
  const learnFromSent = (sent: string) => {
    const pieces = dictated.current
    dictated.current = []
    if (pieces.length) void offerVocabulary(pieces, sent)
  }
  const attachedRequest = useRef<number | null>(null)
  useEffect(() => {
    const a = embedded?.attachment
    if (!a || attachedRequest.current === a.id) return
    attachedRequest.current = a.id
    setFiles(current => {
      if (current.length >= 10) { setError('Remove an attachment first (10 maximum).'); return current }
      return [...current, a.file]
    })
    input.current?.focus()
  }, [embedded?.attachment])
  useEffect(() => {
    if (!attachText) return
    const add: AttachText = (text, name, source) => {
      const now = latestFiles.current
      if (now.length >= 10) return 'Remove an attachment first (10 at most)'
      const n = now.filter((f) => f.source === source).length
      // Kept here too: two in a row can come before the next render.
      latestFiles.current = [...now, { ...textAttachment(text, n ? `${name} ${n + 1}.txt` : `${name}.txt`), source }]
      setFiles(latestFiles.current)
      return null
    }
    attachText.current = add
    return () => {
      if (attachText.current === add) attachText.current = null
    }
  }, [attachText])

  // A thread created by the first message keeps streaming into this view: don't reload it then.
  const streamed = useRef<string | null>(null)
  // Whether it was read since it opened: a place to go back to may be further up than what it was left with.
  const fresh = useRef(false)
  useLayoutEffect(() => {
    if (!id || streamed.current === id) return
    // Gone to another thread in place (a branch): nothing of this one may show under its name.
    if (thread && thread.id !== id) {
      setThread(listThread?.id === id ? listThread : null)
      setMessages([])
      setOlder(null)
      setApprovals([])
      setLoaded(false)
    }
    const ctl = new AbortController()
    fresh.current = false
    setOpenError(null)
    getThread(id, { ...OPEN_PAGE, ...(restoring.current?.at ? { to: restoring.current.at.msg } : {}) }, ctl.signal).then(
      (r) => {
        if (ctl.signal.aborted) return
        fresh.current = true
        setLoaded(true)
        // Something was sent meanwhile, or its turn is followed already: that stream is newer than this.
        if (sending.current || following.current) return
        setThread(r.thread)
        take(r)
        setApprovals(r.pending)
      },
      (e: Error) => {
        if (ctl.signal.aborted) return
        if (/no such thread/i.test(e.message)) forgetWindow(id), setLoaded(false)
        setOpenError(e)
      },
    )
    // Closed, or on to another thread: what this one still sends is let go.
    return () => ctl.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, openAgain])
  // Kept for coming back: per thread, or for the new thread while there is none yet. A queued
  // message being edited is not a draft.
  useEffect(() => void (!editingQ && setDraft(id ?? 'new', text, files)), [id, text, files, editingQ])
  const modelsVersion = useAgentModelsVersion()
  const [autoDefaults, setAutoDefaults] = useState<{ quick: string; deep: string } | null>(null)
  useEffect(() => {
    let alive = true
    agentModels().then(
      (list) => alive && setModels(list),
      () => alive && setModels([]),
    )
    getDefaults().then(
      (d) => alive && setAutoDefaults(d),
      () => alive && setAutoDefaults(null),
    )
    return () => {
      alive = false
    }
  }, [modelsVersion])
  useEffect(() => {
    if (mayTakeFocus()) input.current?.focus()
    return () => abort.current?.abort()
  }, [])

  useEffect(() => {
    if (!listThread) return
    setThread((t) =>
      t && t.id === listThread.id && (t.title !== listThread.title || t.titling !== listThread.titling || t.aliases.length !== listThread.aliases.length || t.titleSource !== listThread.titleSource)
        ? { ...t, title: listThread.title, titling: listThread.titling, aliases: listThread.aliases, titleSource: listThread.titleSource, checkingTitle: listThread.checkingTitle }
        : t,
    )
  }, [listThread?.title, listThread?.titling, listThread?.aliases.length, listThread?.titleSource])
  // A suggested reply is thought of after the answer, when the turn's stream has ended: it arrives with the list.
  useEffect(() => {
    if (!listThread) return
    setThread((t) => (t && t.id === listThread.id && !t.running && !listThread.running && (t.suggestedReply ?? null) !== (listThread.suggestedReply ?? null) ? { ...t, suggestedReply: listThread.suggestedReply ?? null, suggestingReply: listThread.suggestingReply } : t))
  }, [listThread?.suggestedReply, listThread?.suggestingReply, listThread?.running])

  // What is allowed without asking, changed in Settings or on a card: open threads show it at once.
  usePermissionEvents(setThread)

  // A subagent's card (or its answer), from this thread's turn stream or its subagents' watch.
  const onChildEvent = (e: Extract<TurnEvent, { type: 'child' }>) => {
    const c = e.event
    if (c.type === 'approval') setApprovals((a) => (a.some((x) => x.callId === c.callId) ? a : [...a, { callId: c.callId, messageId: c.messageId, index: c.index, kind: 'approval', call: c.call, summary: c.summary, check: c.check, child: e.child }]))
    else if (c.type === 'approved') setApprovals((a) => a.filter((x) => x.callId !== c.callId))
  }
  // This window runs the terminal tool for the threads it follows or sends to: no terminal window is needed.
  // The thread as the last event said it (the work folder is read from it) and the calls under way, to stop them.
  const execThread = useRef<Thread | null>(null)
  const execCalls = useClientCalls(id, streamed.current)
  const runClientCall = async (e: Extract<TurnEvent, { type: 'client' }>) => {
    const snapshot = execThread.current
    if (!snapshot) return
    const { id, workdir } = snapshot
    if (isConsoleCall(e.call)) return answerConsoleCall(id, e.callId, e.call)
    const calls = execCalls
    calls.select(id)
    await calls.run(e.callId, () => claimClientCall(id, e.callId), async (signal) => {
      try {
        const { runAgentCall, runInFolder } = await import('../terminal/agents/exec')
        const { HOME } = await import('../terminal/vfs')
        signal.throwIfAborted()
        const binding = xedThreads.get().find(x => x.id === id && x.account === account.user?.id)
        const folder = embedded?.folder ?? (binding ? { path: binding.root, label: binding.root, browser: binding.browser ?? null } : null)
        if (folder) {
          const at = seafileAt(folder.path)
          const expected = embedded ? (embedded.workdir ? JSON.stringify({ repo: embedded.workdir.repo, path: embedded.workdir.path }) : null) : binding!.backing
          if (at === undefined || (at ? JSON.stringify(at) : null) !== expected || (workdir ? JSON.stringify({ repo: workdir.repo, path: workdir.path }) : null) !== expected) throw new Error('The project work folder changed. Reopen this project before running tools.')
          if (!workdir && JSON.stringify(folder.browser) !== JSON.stringify(browserStoreIdentity())) throw new Error('The browser project store changed. Reopen this project before running tools.')
          if (!workdir) return await runInFolder({ name: e.call.name, arguments: e.call.arguments ?? {}, folder: { ...folder, browser: folder.browser ?? undefined }, fallbackDir: folder.path, grant: e.grant, signal })
        }
        return await runAgentCall({ name: e.call.name, arguments: e.call.arguments ?? {}, workdir, fallbackDir: HOME, grant: e.grant, signal })
      } catch (err) { return { output: `msh: ${(err as Error).message}`, status: 1 } }
    }, async (a) => { try { await sendClientResult(id, e.callId, a.output, a.status, { result: 'result' in a ? a.result : undefined, capabilities: 'capabilities' in a ? a.capabilities : undefined }) } finally { embedded?.onCallDone() } }).catch(() => {})
  }
  // The tool call the model is writing now, and how far the server's clock is ahead (a joined turn's).
  const [callNow] = useState(writingNow)
  const [ahead, setAhead] = useState<number | null>(null)
  // When the stream last said what waits in the queue. It is newer than the answer to a request made
  // before that: a late answer would bring back a message that was sent meanwhile.
  const queueTold = useRef(0)
  /** The thread as a change to its queue answered, asked at `since` (performance.now()). */
  const queueChanged = (r: { thread: Thread }, since: number) => {
    if (queueTold.current < since) setThread(r.thread)
  }
  // What a turn streams, whether this window started it or joined it later.
  const onEvent = (e: TurnEvent) => {
    if (e.type === 'queue' || e.type === 'snapshot') queueTold.current = performance.now()
    if (e.type === 'snapshot' || e.type === 'thread') execThread.current = e.thread
    if (e.type === 'snapshot') for (const p of e.pending) if (p.kind === 'client' && p.call) void runClientCall({ type: 'client', callId: p.callId, messageId: p.messageId, index: p.index, call: p.call, grant: p.grant })
    if (e.type === 'client') void runClientCall(e)
    if (e.type === 'clientDone') { execCalls.done(e.callId); embedded?.onCallDone() }
    if (e.type === 'message' && e.message.role === 'tool') embedded?.onCallDone()
    if (e.type === 'snapshot') {
      setThread(e.thread)
      take(e)
      setPendingUser(null)
      // A picture being drawn: its start on this window's clock, from how long it has been going.
      setApprovals(e.pending.map((p) => (p.gpt ? { ...p, gpt: { ...p.gpt, startedAt: Date.now() - (p.gpt.elapsed ?? 0) } } : p)))
      setLive(e.live)
      callNow.set(e.live?.writing ?? null)
      setAhead(typeof e.now === 'number' ? e.now - Date.now() : null)
      found(e.messages, e.thread)
    } else if (e.type === 'delta') {
      // How far a call being written is only changes the waiting line, not the conversation.
      if (e.writing !== undefined) callNow.set(e.writing)
      else if (e.content || e.thinking) callNow.set(null)
      setLive((l) => (l && !e.content && !e.thinking ? l : liveAfter(l, e)))
    }
    else if (e.type === 'imageGeneration') setApprovals((a) => [...a, { callId: e.callId, messageId: e.messageId, index: e.index, kind: 'image', width: e.width, height: e.height, ...(e.gpt ? { gpt: { ...e.gpt, startedAt: Date.now() } } : {}) }])
    else if (e.type === 'gptPreview') setApprovals((a) => a.map((x) => (x.callId === e.callId && x.gpt ? { ...x, gpt: { ...x.gpt, previews: e.previews } } : x)))
    else if (e.type === 'imageProgress') setApprovals((a) => a.map((x) => (x.callId === e.callId ? { ...x, progress: e.progress } : x)))
    else if (e.type === 'approval') setApprovals((a) => [...a, { callId: e.callId, messageId: e.messageId, index: e.index, kind: 'approval', call: e.call, summary: e.summary, check: e.check }])
    else if (e.type === 'client') setApprovals((a) => [...a, { callId: e.callId, messageId: e.messageId, index: e.index, kind: 'client', call: e.call }])
    else if (e.type === 'question') setApprovals((a) => [...a, { callId: e.callId, messageId: e.messageId, index: e.index, kind: 'question', form: e.form }])
    else if (e.type === 'answered' || e.type === 'approved' || e.type === 'clientDone' || e.type === 'imageGenerationDone') setApprovals((a) => a.filter((x) => x.callId !== e.callId))
    else if (e.type === 'compact') setCompacting(e.state === 'start' ? { auto: e.auto } : null)
    else if (e.type === 'message') {
      // Saved: the message takes the place of the one shown as on its way.
      if (e.message.role === 'user') (setPendingUser(null), setThread((t) => (t?.sending ? { ...t, sending: null } : t)))
      // (One that is there already is said again when it changed: the pages of a PDF read, a spoken message that went on.)
      setMessages((ms) => (ms.some((m) => m.id === e.message.id) ? ms.map((m) => (m.id === e.message.id ? e.message : m)) : [...ms, e.message]))
      if (e.message.role === 'compact') setCompacting(null)
      // The agent changed the Notebook on the server: fetch it now rather than at the next sync.
      if (e.message.role === 'tool' && /^(create|update|delete)_note$/.test(e.message.toolName ?? '')) void pullAll()
      // A user message mid-stream is the next queued one: what a stopped turn left unsaved goes.
      if (e.message.role === 'assistant' || e.message.role === 'user') (setLive({ content: '', thinking: '' }), callNow.set(null))
    } else if (e.type === 'thread') {
      setThread(e.thread)
      // At rest now (the last thing a chain of turns says): no reply is being written any more.
      if (!e.thread.running) (setLive(null), setCompacting(null))
      onChanged()
    } else if (e.type === 'queue') setThread((t) => (t ? { ...t, queue: e.queue, sending: e.sending ?? null } : t))
    else if (e.type === 'subagents') setThread((t) => (t ? { ...t, subagents: e.subagents } : t))
    else if (e.type === 'subagentStep') noteStep(e.id, e.step)
    else if (e.type === 'child') onChildEvent(e)
    // A failed turn: the thread's `interrupted` says so when it ends, with Retry (see below).
  }

  // A stream that drops (the network, or the server restarting for an update) is not the end of
  // the turn: the follow effect below finds it again, trying for a minute, and only then says the
  // connection dropped. `lostAt` is when it went; `unsent` a message that may not have got there.
  const lostAt = useRef<number | null>(null)
  const tries = useRef(0)
  const [reconnecting, setReconnecting] = useState(false)
  const [dropped, setDropped] = useState(false)
  const unsent = useRef<{ text: string; files: Attachment[]; sent: string } | null>(null)
  const lose = () => {
    if (lostAt.current === null) (lostAt.current = Date.now()), (tries.current = 0)
    setReconnecting(true)
    setDropped(false)
  }
  /** The thread answered again: back in touch. A message the drop swallowed goes back in the box. */
  const found = (msgs: AgentMessage[], t: Thread) => {
    lostAt.current = null
    setReconnecting(false)
    setDropped(false)
    const u = unsent.current
    unsent.current = null
    // (A part of a long turn can have none of yours: then it did get there. One it read halfway came later.)
    const last = [...msgs].reverse().find((m) => m.role === 'user' && m.meta?.kind !== 'steer')
    // Stopped before it was saved: it waits in the queue.
    if (u && (last ? last.content !== u.sent : !msgs.length) && !t.queue.some((q) => q.text === u.sent)) {
      setText((t) => t || u.text)
      setFiles((f) => (f.length ? f : u.files))
      setError('The connection dropped before your message got there: it is back in the box')
    }
  }

  // Answering, but not from this window (opened again later, or another tab): join the turn and
  // follow it live. When the stream ends, the saved thread says whether it is really done; a
  // broken stream to a turn still running joins again.
  const [rejoin, setRejoin] = useState(0)
  const following = useRef(false)
  useEffect(() => {
    if (!id || opening || busy || !(thread?.running || lostAt.current !== null)) return
    const ctl = new AbortController()
    const heard = (e: TurnEvent) => {
      if (ctl.signal.aborted) return
      following.current = true
      onEvent(e)
    }
    followThread(id, heard, ctl.signal, { exec: true, page: TURN_PAGE })
      .catch(() => {})
      .finally(() => {
        if (ctl.signal.aborted) return
        following.current = false
        getThread(id, OPEN_PAGE).then(
          (r) => {
            if (ctl.signal.aborted) return
            setThread(r.thread)
            take(r)
            setApprovals(r.pending)
            setLive(null)
            found(r.messages, r.thread)
            onChanged()
            if (r.thread.running) setTimeout(() => setRejoin((n) => n + 1), 2000)
          },
          () => {
            if (ctl.signal.aborted) return
            // No answer: the server may be restarting. Look again, a little slower each time, for a minute.
            lose()
            if (Date.now() - (lostAt.current ?? Date.now()) > 60_000) {
              lostAt.current = null
              setReconnecting(false)
              setDropped(true)
              setLive(null)
              // Not known to be running any more: what the window offers is Retry and Look again.
              setThread((t) => (t ? { ...t, running: false } : t))
              return
            }
            setTimeout(() => setRejoin((n) => n + 1), Math.min(5000, 1000 * 2 ** tries.current++))
          },
        )
      })
    return () => {
      ctl.abort()
      following.current = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, opening, busy, thread?.running, rejoin])

  // In a voice call here: its turns start on the server, and each is followed from its beginning.
  const call = useCall()
  const calling = call && call.thread === id ? call : null
  const callTurns = calling?.turns ?? 0
  const followed = useRef(callTurns)
  useEffect(() => {
    if (followed.current === callTurns) return
    followed.current = callTurns
    if (!callTurns || sending.current) return
    setThread((t) => (t && !t.running ? { ...t, running: true, interrupted: null } : t))
    setRejoin((n) => n + 1)
  }, [callTurns])
  const callTitle = calling && thread?.title !== calling.title ? thread?.title : undefined
  useEffect(() => { if (callTitle) setCall((v) => ({ ...v, title: callTitle })) }, [callTitle])
  // Dictating into the box is not said to the call.
  const dictating = dictation.state === 'recording' || dictation.state === 'starting'
  useEffect(() => {
    if (!dictating || !inCall()) return
    callControls.hold(true)
    return () => callControls.hold(false)
  }, [dictating])

  const runningNow = useRef(false)
  runningNow.current = !!thread?.running
  // Its subagents, while it has any: their changes and cards, and a turn starting from their results,
  // also while this thread is at rest (the turn itself is then followed above).
  const hasSubagents = !!thread?.subagents?.length
  useEffect(() => {
    if (!id || !hasSubagents) return
    const ctl = new AbortController()
    const heard = (e: TurnEvent) => {
      if (e.type === 'subagents') setThread((t) => (t && t.id === id ? { ...t, subagents: e.subagents } : t))
      else if (e.type === 'subagentStep') noteStep(e.id, e.step)
      else if (e.type === 'child') onChildEvent(e)
      // A subagent reads an artifact's console while this thread is at rest.
      else if (e.type === 'client' && isConsoleCall(e.call)) void answerConsoleCall(id, e.callId, e.call)
      // One you started landed its answer while the thread is at rest: nothing else comes with it.
      else if (e.type === 'message') setMessages((ms) => (ms.some((m) => m.id === e.message.id) ? ms : [...ms, e.message]))
      // A turn from their results: followed while it runs; one already over (a quick one) is read again.
      else if (e.type === 'thread' && e.thread.id === id && !sending.current) {
        if (e.thread.running) setThread(e.thread)
        else getThread(id, OPEN_PAGE).then((r) => !sending.current && (setThread(r.thread), take(r), setApprovals(r.pending)), () => {})
      }
    }
    // A phone that slept, or a server that restarted, drops the stream: watched again, and what came meanwhile is read.
    void (async () => {
      for (let tries = 0; !ctl.signal.aborted; tries++) {
        const since = Date.now()
        if (tries) reread()
        await watchSubagents(id, heard, ctl.signal).catch(() => {})
        if (Date.now() - since > 30_000) tries = 0
        await new Promise((go) => setTimeout(go, Math.min(15_000, 1000 * 2 ** tries)))
      }
    })()
    return () => ctl.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, hasSubagents])
  // A task that continues this thread started, asks, or landed here: read the thread again (at rest only).
  const tasksChanged = useCallback(() => {
    if (!id || sending.current || thread?.running) return
    getThread(id, OPEN_PAGE).then((r) => {
      if (sending.current) return
      setThread(r.thread)
      take(r)
      setApprovals(r.pending)
    }, () => {})
  }, [id, thread?.running])
  useTasksChanged(tasksChanged)
  // The assistant stays open for weeks: read again when it started fresh, or when the list shows
  // something newer than what is here (a task's report, a message from another device).
  const reread = useCallback(() => {
    if (!id || sending.current || runningNow.current) return
    getThread(id, OPEN_PAGE).then((r) => !sending.current && (setThread(r.thread), take(r), setApprovals(r.pending)), () => {})
  }, [id])
  useEffect(() => {
    if (!thread?.assistant) return
    window.addEventListener(ASSISTANT_FRESH, reread)
    return () => window.removeEventListener(ASSISTANT_FRESH, reread)
  }, [thread?.assistant, reread])
  useTasksChanged(useCallback((c: TasksChange) => { if (c.thread && c.thread === thread?.id) reread() }, [thread?.id, reread]))
  useEffect(() => {
    if (thread?.assistant && listThread && !thread.running && !listThread.running && listThread.updatedAt > thread.updatedAt) reread()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listThread?.updatedAt])

  // A subagent started from another window or device: the list says so first.
  const helpersThere = !!listThread?.helpers
  useEffect(() => { if (helpersThere && !hasSubagents) reread() }, [helpersThere, hasSubagents, reread])

  // Earlier messages come well before the top is reached, and what you were reading stays where it is.
  const loadingOlder = useRef(false)
  const [olderState, setOlderState] = useState<'idle' | 'busy' | 'failed'>('idle')
  // How many came by themselves since you last scrolled up: a window they don't fill stops asking.
  const byItself = useRef(0)
  const hand = useRef<ReturnType<typeof watchHand> | null>(null)
  useEffect(() => {
    const el = scroller.current
    if (!el) return
    const h = (hand.current = watchHand(el))
    return () => h.stop()
  }, [])
  const olderOf = useRef<AbortController | null>(null)
  useEffect(() => () => olderOf.current?.abort(), [id])
  const loadOlder = () => {
    const first = messagesNow.current[0]
    if (!id || opening || !older?.more || loadingOlder.current) return
    const ctl = (olderOf.current = new AbortController())
    loadingOlder.current = true
    setOlderState('busy')
    getThread(id, { ...OLDER_PAGE, ...(first ? { before: first.id } : {}) }, ctl.signal)
      .then(async (r) => {
        await hand.current?.rest()
        const el = scroller.current
        const now = messagesNow.current[0]
        // Changed meanwhile (a rewind, a reload that stands on its own): these no longer fit.
        if (ctl.signal.aborted || !el || now?.id !== first?.id || now?.createdAt !== first?.createdAt) return setOlderState('idle')
        const place = placeIn(el)
        // In the page before anything else runs, so the place can be held in the same frame.
        flushSync(() => {
          setMessages((ms) => [...r.messages, ...ms])
          setOlder({ more: !!r.more, by: r.by ?? null, turn: r.turn ?? null })
          setOlderState('idle')
        })
        if (!pinned.current) holdPlace(el, place)
      })
      .catch(() => !ctl.signal.aborted && setOlderState('failed'))
      .finally(() => {
        if (olderOf.current === ctl) loadingOlder.current = false
        reachOlderNow.current()
      })
  }
  const reachOlder = () => {
    const el = scroller.current
    if (!el || !el.clientHeight || !older?.more || olderState !== 'idle' || loadingOlder.current || byItself.current >= 3) return
    if (el.scrollTop > Math.max(1200, el.clientHeight * 2)) return
    byItself.current++
    loadOlder()
  }
  const reachOlderNow = useRef(reachOlder)
  reachOlderNow.current = reachOlder
  useBackOnline(olderState === 'failed', loadOlder)

  // Follow the answer as it grows, unless scrolled up to read; then offer a jump back down instead.
  // With messages queued under it, the answer is what is followed (agentsFollow.ts), and it never
  // scrolls back up on someone reading further down.
  const [scrolledUp, setScrolledUp] = useState(false)
  const [queueBelow, setQueueBelow] = useState(false)
  const paneHeight = useRef(0)
  const paneWidth = useRef(0)
  const restoring = useRef(restore && !restore.pinned ? restore : null)
  useLayoutEffect(() => {
    const el = scroller.current
    const to = restoring.current
    if (!to || !el || !messages.length) return
    // By message, once that part of the thread is here; by height when it is not known.
    if (to.at) {
      pinned.current = false
      if (!toMessage(el, to.at)) {
        if (!fresh.current) return
        el.scrollTop = to.top
      }
    } else el.scrollTop = to.top
    restoring.current = null
    pinned.current = false
    setScrolledUp(true)
  }, [messages])
  // What is at the top of the view, to hold it there where the browser doesn't by itself.
  const place = useRef<Place | null>(null)
  const followNow = useCallback(() => {
    const el = scroller.current
    if (!el) return
    paneHeight.current = el.clientHeight
    paneWidth.current = el.clientWidth
    if (pinned.current) el.scrollTop = Math.max(el.scrollTop, latestTop(el))
    else if (!anchorsItself) holdPlace(el, place.current)
    setQueueBelow(queuedBelow(el))
  }, [])
  useEffect(followNow, [messages, live, pendingUser, thread?.queue, thread?.sending, followNow])
  // (After the line above: from the end of the conversation, not from its top.)
  const lastTop = useRef(0)
  useEffect(() => reachOlderNow.current(), [messages, older, olderState])
  // The files of messages queued here, for their pictures until they are sent.
  const queuedFiles = useRef(new Map<string, Attachment[]>())
  // Growth that is not a new message (an image frame, a tool card, progress text) follows too, and
  // so does the pane itself getting shorter: a phone's keyboard opening, a message box growing.
  useEffect(() => {
    const el = scroller.current
    if (!el) return
    const sizes = new ResizeObserver(followNow)
    const watch = () => { sizes.disconnect(); sizes.observe(el); for (const child of Array.from(el.children)) sizes.observe(child) }
    const children = new MutationObserver(() => { watch(); followNow() })
    watch()
    children.observe(el, { childList: true })
    return () => { sizes.disconnect(); children.disconnect() }
  }, [id])
  useEffect(() => { pinned.current = true; setScrolledUp(false) }, [id])

  const mode = thread?.mode ?? draftMode
  const model = thread?.model ?? draftModel ?? ''
  const configuredUsual = (draftMode === 'deep' ? settingsNow.deepModel : settingsNow.quickModel) ?? null
  const usualDisconnected =
    !!configuredUsual &&
    ((providerOfModel(configuredUsual) === 'ollama' && !account.integrations.ollama) ||
      (models.length > 0 && !models.some((m) => m.name === configuredUsual)))
  const usualModel = configuredUsual && !usualDisconnected ? configuredUsual : null
  const autoFallback = (draftMode === 'deep' ? autoDefaults?.deep : autoDefaults?.quick) || ''
  const resolvedUsual =
    usualModel ??
    (autoFallback && (!models.length || models.some((m) => m.name === autoFallback))
      ? autoFallback
      : usualDisconnected
        ? (models[0]?.name ?? null)
        : null)

  const setMode = (m: Mode) => {
    setAgentSettings({ mode: m })
    if (thread) updateThread(thread.id, { mode: m }).then((t) => (setThread(t), onChanged()), (e: Error) => setError(e.message))
    else (setDraftMode(m), setDraftModel(null))
  }
  /** The model just picked, on its way to the server: what is sent right after waits for it, and does not go to the old one. */
  const modelSaving = useRef<Promise<boolean> | null>(null)
  const setModel = (name: string) => {
    if (!thread) return setDraftModel(name)
    const saving = updateThread(thread.id, { model: name }).then((t) => (setThread(t), onChanged(), true), (e: Error) => (setError(e.message), false))
    modelSaving.current = saving
    void saving.then(() => { if (modelSaving.current === saving) modelSaving.current = null })
  }
  const effortPicked = thread ? (thread.effort ?? null) : draftEffort
  const setEffort = (e: Effort | null) => {
    if (thread) updateThread(thread.id, { effort: e }).then((t) => setThread(t), (err: Error) => setError(err.message))
    else setDraftEffort(e)
  }

  // The work folder (a Seafile folder its file tools work in) and how changes are allowed.
  const workdir = thread ? thread.workdir : draftWorkdir
  const permission = thread ? thread.permission : draftPermission
  const setWorkdir = (w: Workdir | null) => {
    if (thread) updateThread(thread.id, { workdir: w }).then((t) => (setThread(t), onChanged()), (e: Error) => setError(e.message))
    else {
      setDraftWorkdir(w)
      if (w && !draftTools.includes('files')) setDraftTools((t) => [...t, 'files'])
    }
  }
  const setPermission = (p: Permission) => {
    if (thread) updateThread(thread.id, { permission: p }).then((t) => (setThread(t), onChanged()), (e: Error) => setError(e.message))
    else setDraftPermission(p)
  }
  const chooseFolder = async () => {
    const sf = await pickFolder({ title: 'Work folder', start: null })
    const at = sf ? parseSf(sf) : null
    if (!sf || !at) return
    const posix = posixOf(sf)
    setWorkdir({ repo: at.repo, path: at.p || '/', label: posix ? prettyPath(posix) : `${libraryName(at.repo)}${at.p === '/' ? '' : at.p}` })
  }
  const folderMenu = (e: React.MouseEvent) =>
    openMenuAt(e.currentTarget, [
      { label: 'Choose a folder…', hint: 'In Seafile: the agent reads, searches and edits files there', disabled: !account.seafile, onSelect: () => void chooseFolder() },
      { label: 'No work folder', checked: !workdir, onSelect: () => setWorkdir(null) },
    ])
  // The assistant has no mode, work folder or permissions to choose: Quick, on Auto (server/agentAssistant.ts ASSISTANT_FIXED).
  const fixed = !!thread?.assistant
  const permissionMenu = (e: React.MouseEvent) =>
    openMenuAt(e.currentTarget, PERMISSIONS.map((p) => ({ label: PERMISSION_LABEL[p], hint: PERMISSION_HELP[p], checked: permission === p, onSelect: () => setPermission(p) })))
  useEffect(() => {
    listSkills(thread ? { thread: thread.id } : { folder: workdir }).then(setSkills, () => {})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [thread?.id, workdir?.repo, workdir?.path])

  // A ref, not `busy`: two sends in one render (a double Enter, a re-run effect) must not both go.
  // `sending` is the turn this window streams, `queueing` a message going to the queue (or
  // answering what it asked, or an edit saved) while one streams.
  const sending = useRef(false)
  const queueing = useRef(false)
  // Edit on a gpt_image picture: what should change, then a message asking the agent to draw it
  // again from that picture (its id goes along, so gpt_image gets it as a reference).
  const editPicture = async (name: string, ref: string) => {
    const change = await askText({ title: 'Edit picture', body: <>What should change in “{name}”?</>, label: 'What should change?', placeholder: 'Make the sky orange and the title bigger', confirm: 'Redraw', validate: (t) => (t.trim() ? null : 'Say what should change') })
    if (change?.trim()) void send(`Change the picture “${name}” (${ref}): ${change.trim()}`)
  }
  // Page text pasted for a web read that failed goes into the box, for the user to read and send; it is
  // never sent from here. It is added only if this same thread is still open and no queued message is
  // being edited when the dialog closes.
  const mounted = useRef(true)
  useEffect(() => ((mounted.current = true), () => void (mounted.current = false)), [])
  const openThread = useRef<string | undefined>(undefined)
  openThread.current = thread?.id
  const latestText = useRef(text)
  latestText.current = text
  const editingQNow = useRef(false)
  editingQNow.current = !!editingQ
  const pastePage = async (origin: string, url: string) => {
    let pasted: string | null = ''
    let problem: string | null = null
    for (;;) {
      pasted = await askPageText(url, pasted ?? '', problem)
      if (pasted === null) return
      if (!mounted.current || openThread.current !== origin || editingQNow.current) return void tell({ title: 'Page text not added', body: 'That thread was closed, or a queued message was being edited, before the text was added. Nothing was added: open the thread and try again.' })
      const parts = pageTextParts(url, pasted, PASTE_AS_FILE, latestText.current.length, MAX_MESSAGE)
      let file: Attachment | undefined
      if (parts.file) {
        if (latestFiles.current.length >= 10) {
          problem = 'This text is too long for the message box, so it would be an attachment, and there are 10 already. Remove an attachment, then press Add to message again.'
          continue
        }
        try {
          const n = latestFiles.current.filter((f) => f.name.startsWith('Page text')).length
          file = textAttachment(parts.file, n ? `Page text ${n + 1}.txt` : 'Page text.txt')
        } catch (e) {
          problem = (e as Error).message
          continue
        }
      }
      setText((t) => appendToDraft(t, parts.message))
      if (file) setFiles((f) => (f.length >= 10 ? f : [...f, file]))
      setError(null)
      input.current?.focus()
      return
    }
  }
  const pasteHere: PastePage | undefined = thread ? { run: (url) => void pastePage(thread.id, url), blocked: editingQ ? 'Finish editing the queued message first' : undefined } : undefined
  const askingBank = useRef(false)
  /**
   * A thread with bank data on a model that may not see it: asks before anything is sent. The server
   * refuses such a turn whatever this says.
   */
  const mayRunWithBank = async (): Promise<boolean> => {
    if (!thread?.bank || thread.bank.allowed) return true
    if (askingBank.current) return false
    askingBank.current = true
    const info = models.find((m) => m.name === thread.model)
    const name = modelName(thread.model, info?.label).name
    const pick = await choose({
      title: `Let ${name} see this thread's bank data?`,
      body: (
        <>
          <p>The agent read your bank accounts in this thread. {name} runs {thread.model.startsWith('custom/') ? 'on one of your own endpoints' : 'at another company, which would get all of this thread, amounts and names included'}, and you have not allowed it to see that.</p>
          <p className="muted">This is for this thread only. Which models may always see bank data is in Settings → Integrations → Bank accounts.</p>
        </>
      ),
      buttons: [{ id: 'no', label: 'Cancel' }, { id: 'yes', label: 'Allow for this thread', danger: true }],
    })
    askingBank.current = false
    if (pick !== 'yes') return false
    try {
      setThread(await allowThreadBank(thread.id, thread.model, true))
      return true
    } catch (e) {
      setError((e as Error).message)
      return false
    }
  }
  const tellBank = () =>
    tell({
      title: 'This thread has bank data in it',
      body: 'Only models you allowed can go on with it. Anything that could take some of it elsewhere (a web search, an address the agent made up, a note, a file, a plugin) asks you first, in every mode. Sharing it warns you.',
    })
  // Pressed Send while the thread was still opening: it is not sent, and says so.
  const [early, setEarly] = useState(false)
  useEffect(() => { if (!opening) setEarly(false) }, [opening])
  /** `how`: what it does while the agent works, when not as the button says; `asNeeded`: Compact now (the server clears old tool output when that is enough). */
  const send = async (asked?: string, how: WhileWorking | 'now' = whileWorking, asNeeded = false) => {
    // Not known yet what is in this thread, or whether it is answering.
    if (opening) return setEarly(true)
    const typed = (asked ?? text).trim()
    let attached = asked === undefined ? files : []
    const toQueue = asked === undefined && (!!editingQ || (answering && !!thread))
    if ((!typed && !attached.length) || (toQueue ? queueing.current : sending.current) || reading) return
    // /subagent <task> gives it away at once, also while the agent answers; without a task it asks for one.
    const given = asked === undefined && !editingQ ? /^\/subagent(?:\s+([\s\S]*))?$/i.exec(typed) : null
    if (given) {
      if (!given[1]) return setText(''), setHome({ at: 'new' })
      setError(null)
      return give(given[1], { model: null, chat: hasConversation, writeFiles: false }).catch((e: Error) => setError(e.message))
    }
    if (asked === undefined) learnFromSent(text)
    // Too long to send as typed text: it goes along as a file instead.
    let message = typed
    if (typed.length > MAX_MESSAGE) {
      if (attached.length >= 10) return setError('That message is too long to send with 10 attachments: remove one first')
      try {
        attached = [...attached, textAttachment(typed, 'Message.txt')]
      } catch (e) {
        return setError((e as Error).message)
      }
      message = ''
    }
    // Editing a queued message: Enter saves it back in its place.
    if (editingQ && asked === undefined) return saveEdit(message, attached)
    // /compact summarises the thread so far: a thread not made yet has nothing to summarise.
    if (isCompact(message) && !attached.length && !hasConversation) return setError('There is nothing to compact yet: /compact summarises the conversation so far')
    // While it works, a message waits in the queue, or for the agent's next step; while it waits on
    // you (changes to allow, a plan, a form), it answers all of that instead.
    if (!(await mayRunWithBank())) return
    if (answering && thread && asked === undefined) {
      queueing.current = true
      setError(null)
      try {
        const since = performance.now()
        const r = waiting ? await overrideTurn(thread.id, message, attached) : await queueMessage(thread.id, message, attached, how)
        const added = 'item' in r && r.item ? r.item : r.thread.queue.at(-1)?.id
        if (added && attached.length) queuedFiles.current.set(added, attached)
        queueChanged(r, since)
        if (how === 'now' && !waiting) expectWord(since)
        setText('')
        setFiles([])
        dropDraft(thread.id)
      } catch (e) {
        setError((e as Error).message)
      } finally {
        queueing.current = false
      }
      return
    }
    sending.current = true
    setError(null)
    setBusy(true)
    pinned.current = true
    // Show it in the conversation at once; the stream's saved copy replaces it.
    if (!isCompact(message) || attached.length) setPendingUser({ id: pendingSeq.current--, content: message, files: attached })
    // Asked from Spotlight: what is in the box stays there.
    if (asked === undefined) {
      setText('')
      setFiles([])
      dropDraft('new')
      if (thread) dropDraft(thread.id)
    }
    let target = thread
    try {
      if (!target) {
        target = await createThread({ mode: draftMode, tools: draftTools, projectId: draftProject, workdir: draftWorkdir, permission: draftPermission, skillsOff: draftSkillsOff, ...(draftModel ? { model: draftModel } : {}), ...(draftEffort ? { effort: draftEffort } : {}) })
        streamed.current = target.id
        setThread(target)
        onCreated(target)
        if (asked === undefined) dropDraft(target.id)
      }
      setLive({ content: '', thinking: '' })
      const ctl = new AbortController()
      abort.current = ctl
      let accepted = false
      try {
        if ((await modelSaving.current) === false) throw new Error('The model you picked could not be set, so nothing was sent')
        await sendMessage(target.id, message, attached, (e) => ((accepted ||= (e.type === 'message' && e.message.role === 'user') || e.type === 'compact'), onEvent(e)), ctl.signal, { exec: true, asNeeded })
      } catch (e) {
        // Dropped on the way, not refused: the turn may well go on (or the server is restarting).
        if (!isDropped(e) || ctl.signal.aborted) throw e
        if (!accepted && asked === undefined) unsent.current = { text: typed, files, sent: message }
        lose()
      }
    } catch (e) {
      if ((e as Error).name !== 'AbortError') {
        setError((e as Error).message)
        // A compaction from the thread's menu was never in the box.
        if (asked === undefined || !isCompact(typed)) {
          setText((t) => t || typed)
          setFiles((f) => (f.length ? f : asked === undefined ? files : []))
        }
      }
    } finally {
      abort.current = null
      sending.current = false
      setBusy(false)
      setPendingUser(null)
      setLive(null)
      setCompacting(null)
      setApprovals([])
      onChanged()
    }
  }

  // A call needs a thread to be in: a new one is made first, as for a message.
  const makingCall = useRef(false)
  const startCalling = () => {
    if (opening || makingCall.current) return
    if (thread) return startCall(thread.id, thread.title)
    makingCall.current = true
    setError(null)
    createThread({ mode: draftMode, tools: draftTools, projectId: draftProject, workdir: draftWorkdir, permission: draftPermission, skillsOff: draftSkillsOff, ...(draftModel ? { model: draftModel } : {}), ...(draftEffort ? { effort: draftEffort } : {}) })
      .then((t) => {
        streamed.current = t.id
        setThread(t)
        onCreated(t)
        onChanged()
        startCall(t.id, t.title)
      })
      .catch((e: Error) => setError(e.message))
      .finally(() => (makingCall.current = false))
  }

  // A task for a new subagent: the message box's own text and files, which stay there until it has started.
  const giving = useRef(false)
  const give = async (task: string, o: GiveOptions) => {
    if (giving.current) return
    giving.current = true
    try {
      if (files.length && reading) throw new Error('Still reading a file: try again in a moment')
      let target = thread
      if (!target) {
        target = await createThread({ mode: draftMode, tools: draftTools, projectId: draftProject, workdir: draftWorkdir, permission: draftPermission, skillsOff: draftSkillsOff, ...(draftModel ? { model: draftModel } : {}), ...(draftEffort ? { effort: draftEffort } : {}) })
        streamed.current = target.id
        setThread(target)
        onCreated(target)
      }
      const r = await startSubagent(target.id, { task, attachments: files, ...o })
      setThread(r.thread)
      setText('')
      setFiles([])
      dropDraft('new')
      dropDraft(target.id)
      setHome(null)
      onChanged()
    } finally {
      giving.current = false
    }
  }

  // Compact: the model summarises the thread so far and works from the summary from then on (all
  // messages stay here). Optional instructions say what the summary should keep. While it works,
  // the compaction waits in the queue like a message.
  const compactNow = (focus = '') => {
    if (!thread) return
    const text = `/compact ${focus.trim()}`.trim()
    if (!answering) return void send(text)
    const since = performance.now()
    queueMessage(thread.id, text, []).then(
      (r) => queueChanged(r, since),
      (e: Error) => setError(e.message),
    )
  }
  const compactDialog = async () => {
    if (!thread) return
    let focus = ''
    const ok = await confirmDialog({
      title: 'Compact this conversation?',
      body: (
        <>
          <p>The model writes a summary of the older part of the conversation and works from that, your own messages and the latest ones from now on, which frees up its context window. Every message stays here to read, and it can look one up again.</p>
          <label className="agt-compact-focus">
            <span className="muted">What should the summary keep in particular? (optional)</span>
            <textarea rows={3} placeholder="For example: the API details and the open bugs" onChange={(e) => (focus = e.target.value)} />
          </label>
          {answering && <p className="muted">It is working now: the compaction waits in the queue until it is done.</p>}
        </>
      ),
      confirm: 'Compact',
    })
    if (ok) compactNow(focus)
  }

  // Asked from Spotlight: send it once the window is up (once, even when effects run twice).
  const askSent = useRef<object | null>(null)
  useEffect(() => {
    // Into a thread that is there already (the assistant): once it has loaded, queued when it is busy.
    if (!ask || askSent.current === ask || opening) return
    askSent.current = ask
    onAsked()
    if (thread?.running) void queueMessage(thread.id, ask.text, []).then((r) => setThread(r.thread), (e: Error) => setError(e.message))
    else void send(ask.text)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ask, opening])

  // Retry: the last turn again (what it left goes), streamed into this window like a message. `goOn`:
  // it carries on after its last step instead, and nothing goes.
  const retry = async (other?: string, goOn = false) => {
    // Another model is checked by the server: the thread's own is not the one asked.
    if (!thread || sending.current || (!other && !(await mayRunWithBank()))) return
    sending.current = true
    setError(null)
    setDropped(false)
    setBusy(true)
    pinned.current = true
    // A /compact cut short is compacted again: nothing goes.
    let at = thread.interrupted?.compact ? -1 : messages.map((m) => m.role).lastIndexOf('user')
    // Your message is further back than what is loaded: all of this is its reply.
    if (at < 0 && !thread.interrupted?.compact && older?.turn === 'user') at = 0
    // Another model goes on from what already ran, so nothing runs twice (server/agents.ts retryTurn).
    if (goOn || (other && at >= 0 && messages.slice(at).some((m) => m.role === 'tool'))) at = -1
    setMessages((ms) => (at >= 0 ? [...ms.slice(0, at), ...(ms[at]?.role === 'user' ? ms.slice(at).filter((m) => outlivesRewind(m, ms[at].id)) : [])] : ms))
    setThread((t) => (t ? { ...t, interrupted: null } : t))
    setLive({ content: '', thinking: '' })
    const ctl = new AbortController()
    abort.current = ctl
    try {
      await retryTurn(thread.id, onEvent, ctl.signal, { exec: true, goOn, ...(other ? { model: other } : {}) })
    } catch (e) {
      if (isDropped(e) && !ctl.signal.aborted) lose()
      else if ((e as Error).name !== 'AbortError') {
        setError((e as Error).message)
        void getThread(thread.id, OPEN_PAGE).then((r) => (setThread(r.thread), take(r), setApprovals(r.pending)), () => {})
      }
    } finally {
      abort.current = null
      sending.current = false
      setBusy(false)
      setLive(null)
      setCompacting(null)
      setApprovals([])
      onChanged()
    }
  }

  const branchFrom = async (message: AgentMessage) => {
    if (!thread || answering || sending.current) return
    sending.current = true
    try {
      const result = await branchThread(thread.id, message.id)
      onCreated(result.thread)
      onChanged()
    } catch (e) { setError((e as Error).message) }
    finally { sending.current = false }
  }
  const again = async (imageId: string, operation?: UpscaleImageInput | RefineImageInput | MaskedEditInput) => {
    if (!thread || answering || sending.current) return
    sending.current = true
    setError(null); setDropped(false); setBusy(true); pinned.current = true
    const ctl = new AbortController()
    abort.current = ctl
    try { await (operation ? operation.operation === 'inpaint' || operation.operation === 'remove' ? inpaintImage(thread.id, operation, onEvent, ctl.signal) : operation.operation === 'refine' ? refineImage(thread.id, operation, onEvent, ctl.signal) : upscaleImage(thread.id, operation, onEvent, ctl.signal) : generateAnother(thread.id, imageId, onEvent, ctl.signal)) }
    catch (e) {
      if (isDropped(e) && !ctl.signal.aborted) lose()
      else if ((e as Error).name !== 'AbortError') setError((e as Error).message)
    } finally {
      abort.current = null; sending.current = false; setBusy(false); setLive(null); setApprovals([]); onChanged()
    }
  }
  // Where Retry sits when the last turn ended well: in the row of its last answer, or of its last
  // image when it drew one after (or instead of) writing. Null: nothing to put it under.
  // Nothing after your last message was said since a fresh start: there is nothing to run again.
  // A long turn's beginning may not be loaded: the window says what it was.
  const lastAsk = [...messages].reverse().find((m) => m.role === 'user' || m.compact?.fresh)
  const freshSince = lastAsk ? lastAsk.role === 'compact' : older?.turn === 'fresh'
  const asked = messages.some((m) => m.role === 'user') || older?.turn === 'user'
  // A turn cut short after some steps can carry on from there.
  const canGoOn = !thread?.interrupted?.compact && stepsLeft(messages, older?.turn === 'user')
  const retryAt = (() => {
    if (messages.at(-1)?.role === 'compact') return null
    let at: number | null = null
    for (let i = messages.length - 1; i >= 0 && messages[i].role !== 'user'; i--) {
      const m = messages[i]
      if ((m.role === 'assistant' && m.content.trim()) || (m.role === 'tool' && m.toolName === 'generate_image' && generatedImage(m.content))) { at = m.id; break }
    }
    return at
  })()
  /** A message's own actions (Branch off; Generate another for an image unless its row has it). */
  const messageActions = (message: AgentMessage, inRow = false): MenuItem[] => {
    const image = !inRow && message.toolName === 'generate_image' ? generatedImage(message.content) : null
    return [
      { label: 'Branch off from here', hint: answering ? 'Wait for this thread to finish' : 'Continue in a new thread; keep the original', disabled: answering, onSelect: () => void branchFrom(message) },
      ...(image ? [{ label: image.settings?.operation === 'upscale' ? 'Upscale again' : image.settings?.operation === 'refine' ? 'Refine again' : 'Generate another', hint: !image.settings ? 'This image has no recorded generation settings' : !tools.includes('images') ? 'Turn on Images in Tools first' : answering ? 'Wait for this thread to finish' : image.settings?.operation === 'upscale' ? 'Repeat the upscale from its original source and recorded settings' : image.settings?.operation === 'refine' ? 'Refine the original source again with a fresh seed' : 'Draw this image again with the same prompt and settings', disabled: answering || !tools.includes('images') || !image.settings, onSelect: () => void again(image.id) }] : []),
    ]
  }

  // Rewind to one of your messages: it and everything after it go (asked first, saying what is not
  // undone), and it comes back into the message box to edit and send again.
  const rewindTo = async (m: AgentMessage, edit: boolean) => {
    if (!thread) return
    const after = messages.filter((x) => x.id > m.id && x.role !== 'compact' && x.role !== 'cleared')
    const mine = after.filter((x) => x.role === 'user').length
    const theirs = after.length - mine
    const parts = [mine ? `${mine} more of yours` : '', theirs ? `${theirs} from the agent (replies and tool results)` : ''].filter(Boolean).join(' and ')
    // A compaction after it that summarised messages that go: it goes too.
    const compactions = messages.filter((x) => x.id > m.id && x.role === 'compact' && !outlivesRewind(x, m.id)).length
    const ok = await confirmDialog({
      title: edit ? 'Edit and send this message again?' : 'Rewind to this message?',
      body: (
        <>
          <p>
            This message {after.length ? `and the ${after.length} after it (${parts})` : ''} {after.length ? 'leave' : 'leaves'} the thread, and it goes back into the message box{text.trim() || files.length ? ', in place of what is there now' : ''}.
            {answering ? ' The agent is stopped first.' : ''}
          </p>
          {compactions > 0 && <p className="muted">{compactions === 1 ? 'The compaction after it goes too' : `The ${compactions} compactions after it go too`}: the agent works from the messages before it again.</p>}
          <p className="muted">What its tools did is not undone: memories, the plan, notes and calendar events stay as they are, and files it changed in the work folder are not restored. Queued messages stay queued.</p>
        </>
      ),
      confirm: edit ? 'Rewind and edit' : 'Rewind',
      danger: true,
    })
    if (!ok) return
    try {
      const r = await rewindThread(thread.id, m.id)
      if (editingQ) cancelEdit()
      const rest = messagesNow.current.filter((x) => x.id < m.id || outlivesRewind(x, m.id))
      const now = await getThread(thread.id, OPEN_PAGE).catch(() => null)
      setThread(now?.thread ?? r.thread)
      if (now) take(now, rest)
      else setMessages(rest)
      setApprovals([])
      setLive(null)
      setError(null)
      setDropped(false)
      setText(r.message.text)
      setFiles(r.message.attachments)
      onChanged()
      requestAnimationFrame(() => {
        const el = input.current
        if (!el) return
        el.focus()
        if (edit) el.setSelectionRange(el.value.length, el.value.length)
      })
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const decide = (callId: string, allow: boolean, extra?: Parameters<typeof answerApproval>[3]) => {
    if (!thread) return
    setApprovals((a) => a.filter((x) => x.callId !== callId))
    answerApproval(thread.id, callId, allow, extra).catch((e: Error) => setError(e.message))
  }
  const respond = (callId: string, answers: Record<string, unknown> | null) => {
    if (!thread) return
    setApprovals((a) => a.filter((x) => x.callId !== callId))
    answerForm(thread.id, callId, answers).catch((e: Error) => setError(e.message))
  }

  const stop = () => {
    execCalls.stop()
    abort.current?.abort()
    if (thread) stopThread(thread.id).catch(() => {})
  }

  // The queue: messages written while it works, kept by the server and sent one by one after it.
  // Editing one takes it into the message box (files too) and holds the queue until it is saved or
  // put back, so it is never sent halfway through a change.
  const queue = thread?.queue ?? []
  // A subagent's card waits on its own: typing here never answers it.
  const waiting = approvals.some((a) => (a.kind === 'approval' || a.kind === 'question') && !a.child)
  const startEdit = async (q: QueuedMessage) => {
    if (!thread || editingQ) return
    try {
      const r = await editQueued(thread.id, q.id)
      setEditingQ({ id: q.id, stash: { text, files } })
      setText(r.item.text)
      setFiles(r.item.attachments)
      setThread(r.thread)
      setError(null)
      requestAnimationFrame(() => {
        const el = input.current
        el?.focus()
        el?.setSelectionRange(el.value.length, el.value.length)
      })
    } catch (e) {
      setError((e as Error).message)
    }
  }
  /** Back to what was in the box before the edit. */
  const endEdit = () => {
    if (!editingQ) return
    setText(editingQ.stash.text)
    setFiles(editingQ.stash.files)
    setEditingQ(null)
  }
  const cancelEdit = () => {
    if (editingQ && thread) releaseQueued(thread.id, editingQ.id).then((r) => setThread(r.thread), () => {})
    endEdit()
  }
  const saveEdit = async (message: string, attached: Attachment[]) => {
    if (!thread || !editingQ) return false
    queueing.current = true
    const since = performance.now()
    try {
      queueChanged(await saveQueued(thread.id, editingQ.id, { text: message, attachments: attached }), since)
      endEdit()
      return true
    } catch (e) {
      setError((e as Error).message)
      return false
    } finally {
      queueing.current = false
    }
  }
  const silence = useRef(0)
  useEffect(() => () => clearTimeout(silence.current), [id])
  // The stream says what was sent now within moments. One that stays silent died without a word (a
  // phone that slept): let go, and the turn is joined afresh.
  const expectWord = (since: number) => {
    clearTimeout(silence.current)
    silence.current = window.setTimeout(() => queueTold.current < since && (abort.current?.abort(), setRejoin((n) => n + 1)), 4000)
  }
  const sendNow = async (q: QueuedMessage) => {
    if (!thread) return
    // The one being edited goes as it is in the box now.
    if (editingQ?.id === q.id && !(await saveEdit(text.trim(), files))) return
    const since = performance.now()
    sendQueuedNow(thread.id, q.id).then(
      (r) => {
        queueChanged(r, since)
        onChanged()
        expectWord(since)
      },
      (e: Error) => setError(e.message),
    )
  }
  const steerQueue = (q: QueuedMessage, steer: boolean) => {
    if (!thread) return
    const since = performance.now()
    steerQueued(thread.id, q.id, steer).then((r) => queueChanged(r, since), (e: Error) => setError(e.message))
  }
  const removeQueue = (q: QueuedMessage) => {
    if (!thread) return
    if (editingQ?.id === q.id) endEdit()
    const since = performance.now()
    removeQueued(thread.id, q.id).then((r) => queueChanged(r, since), (e: Error) => setError(e.message))
  }
  // An editing window says it is still there, so the queue keeps waiting (the server lets it go on
  // two minutes after the last word); closing the window mid-edit lets it go on straight away.
  const editingNow = useRef<{ thread: string; id: string } | null>(null)
  editingNow.current = editingQ && thread ? { thread: thread.id, id: editingQ.id } : null
  useEffect(() => {
    if (!editingQ || !thread) return
    const t = setInterval(() => void editQueued(thread.id, editingQ.id).catch(() => {}), 60_000)
    return () => clearInterval(t)
  }, [editingQ?.id, thread?.id])
  useEffect(
    () => () => {
      const e = editingNow.current
      if (e) void releaseQueued(e.thread, e.id).catch(() => {})
    },
    [],
  )
  // Sent or removed from elsewhere while being edited: what was written stays in the box.
  useEffect(() => {
    if (editingQ && thread && !queue.some((q) => q.id === editingQ.id)) {
      setEditingQ(null)
      setError('That queued message was sent or removed meanwhile; what you wrote is still in the box')
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queue, editingQ?.id])

  const regenerate = () => {
    if (!thread) return
    setThread({ ...thread, titling: true })
    regenerateTitle(thread.id).then(
      (r) => (setThread(r.thread), onChanged()),
      (e: Error) => (setThread((t) => (t ? { ...t, titling: false } : t)), setError(e.message)),
    )
  }
  const rename = (title: string) => {
    setRenaming(false)
    title = title.trim()
    if (thread && title.trim() && title.trim() !== thread.title) updateThread(thread.id, { title }).then((t) => (setThread(t), onChanged()), () => {})
  }

  // A thread can be shared once the agent has answered something in it (server/shares.ts).
  // (What is not loaded was a conversation too.)
  const hasAnswer = !!older?.more || messages.some((m) => m.role === 'assistant' && m.content.trim())
  // A thread can be compacted once something was said in it.
  const hasConversation = !!older?.more || messages.some((m) => m.role === 'user' || m.role === 'assistant')

  // Right-click menus in the conversation: what is under the pointer (a link, the selection, code,
  // a tool call, a message) first, then the thread's own items.
  const quote = (text: string) => {
    setText((t) => `${t ? `${t.trimEnd()}\n\n` : ''}${text.split('\n').map((l) => `> ${l}`).join('\n')}\n\n`)
    requestAnimationFrame(() => {
      const el = input.current
      el?.focus()
      el?.setSelectionRange(el.value.length, el.value.length)
    })
  }
  // A windowed thread is read whole first.
  const copyThread = (t: Thread) => (older?.more ? copyWholeThread(t.id) : copy(threadMarkdown(t.title, messages)))
  // What the assistant offers in place of rename, pin, move, archive and delete.
  const assistantItems = (t: Thread): MenuItem[] => [
    { label: 'Start fresh…', hint: 'A clean context; the messages stay to read', disabled: answering || !hasConversation, onSelect: () => void askStartFresh(assistantName(assistantPrefs), !!t.bank) },
    { label: 'Share thread…', disabled: !hasAnswer, onSelect: () => void openShareDialog(t) },
    { label: 'Compact conversation…', hint: 'Summarise it so far, to free up the context window', disabled: !hasConversation, onSelect: () => void compactDialog() },
  ]
  const assistantEnd = (): MenuItem[] => [
    { label: 'Assistant settings…', onSelect: () => openAgentsSettings(wm.open, 'assistant') },
    { separator: true },
    { label: 'Delete history…', danger: true, onSelect: () => void confirmDeleteHistory(assistantName(assistantPrefs)) },
  ]
  const threadItems = (): MenuItem[] =>
    thread?.assistant
      ? [{ label: 'Copy thread as Markdown', disabled: !messages.length, onSelect: () => copyThread(thread) }, ...assistantItems(thread), ...assistantEnd()]
      : thread
      ? [
          { label: 'Copy thread as Markdown', disabled: !messages.length, onSelect: () => copyThread(thread) },
          { label: 'Share thread…', disabled: !hasAnswer, onSelect: () => void openShareDialog(thread) },
          { label: thread.pinned ? 'Unpin' : 'Pin', onSelect: () => void updateThread(thread.id, { pinned: !thread.pinned }).then((t) => (setThread(t), onChanged()), () => {}) },
          ...(projects.length
            ? [
                {
                  label: 'Move to project',
                  submenu: tidyMenu([
                    ...projects.map((p) => ({ label: p.name, checked: thread.projectId === p.id, onSelect: () => void updateThread(thread.id, { projectId: p.id }).then((t) => (setThread(t), onChanged()), () => {}) })),
                    { separator: true },
                    { label: 'No project', checked: thread.projectId === null, onSelect: () => void updateThread(thread.id, { projectId: null }).then((t) => (setThread(t), onChanged()), () => {}) },
                  ]),
                },
              ]
            : []),
          { label: 'Rename…', onSelect: () => setRenaming(true) },
          { label: 'Regenerate title', hint: regenerateHint(thread), disabled: thread.titling, onSelect: regenerate },
          { label: 'Compact conversation…', hint: 'Summarise it so far, to free up the context window', disabled: !hasConversation, onSelect: () => void compactDialog() },
          thread.archived ? { label: 'Move back to threads', onSelect: () => onArchive(thread, false) } : { label: 'Archive', onSelect: () => onArchive(thread, true) },
          { label: 'Delete…', danger: true, onSelect: () => onDelete(thread) },
        ]
      : []
  const convMenu = (e: React.MouseEvent) => {
    if (e.shiftKey) return
    const el = e.target as Element
    const items: MenuItem[] = [...textItems(e.currentTarget, el, quote), { separator: true }]
    const code = el.closest('pre')
    if (code && !el.closest('[data-tool]')) items.push({ label: 'Copy code', onSelect: () => copy(code.textContent ?? '') }, { separator: true })
    const tool = el.closest<HTMLElement>('[data-tool]')?.dataset.tool?.split(':')
    const msg = messages.find((m) => m.id === Number(tool?.[0] ?? el.closest<HTMLElement>('[data-msg]')?.dataset.msg))
    if (tool && msg?.toolCalls) {
      const call = msg.toolCalls[Number(tool[1])]
      const result = messages.slice(messages.indexOf(msg) + 1).filter((m) => m.role === 'tool')[Number(tool[1])]
      items.push(
        { label: 'Copy what it was given', onSelect: () => (call.cut && thread ? copyLater(wholeMessage(thread.id, msg).then((w) => JSON.stringify(w.toolCalls?.[Number(tool[1])]?.arguments ?? {}, null, 2))) : copy(JSON.stringify(call.arguments, null, 2))) },
        { label: 'Copy the result', disabled: !result, onSelect: () => result && (result.cut && thread ? copyLater(wholeMessage(thread.id, result).then((w) => w.content)) : copy(result.content)) },
        { separator: true },
      )
    } else if (msg?.role === 'compact') items.push({ label: 'Copy summary', onSelect: () => copy(msg.content) }, { separator: true })
    else if (msg?.role === 'user')
      items.push(
        { label: 'Copy message', onSelect: () => copy(msg.content) },
        { label: 'Use as a new message', disabled: answering, onSelect: () => (setText(msg.content), input.current?.focus()) },
        { label: 'Edit & resend…', onSelect: () => void rewindTo(msg, true) },
        { label: 'Rewind to here…', onSelect: () => void rewindTo(msg, false) },
        { separator: true },
      )
    else if (msg?.role === 'assistant')
      items.push(
        { label: 'Copy answer', onSelect: () => copy(msg.content) },
        ...(thread && msg.content.trim() ? [{ label: 'Share this answer…', onSelect: () => void openShareDialog(thread, msg) }] : []),
        { label: selectionIn(e.currentTarget) ? 'Quote the whole answer' : 'Quote in reply', onSelect: () => quote(msg.content) },
        ...(msg.thinking ? [{ label: 'Copy thoughts', onSelect: () => (msg.cut?.words && thread ? copyLater(wholeMessage(thread.id, msg).then((w) => w.thinking ?? '')) : copy(msg.thinking!)) }] : []),
        { separator: true },
      )
    if (msg) {
      const target = tool ? messages.slice(messages.indexOf(msg) + 1).filter((m) => m.role === 'tool')[Number(tool[1])] ?? msg : msg
      items.push(...messageActions(target), { separator: true })
    }
    items.push({
      label: 'Select all',
      shortcut: 'Ctrl A',
      onSelect: () => {
        const box = scroller.current
        if (!box) return
        const range = document.createRange()
        range.selectNodeContents(box)
        window.getSelection()?.removeAllRanges()
        window.getSelection()?.addRange(range)
      },
    })
    items.push({ separator: true }, ...threadItems())
    openContextMenu(e, tidyMenu(items))
  }
  const composerMenu = (e: React.MouseEvent<HTMLTextAreaElement>) => {
    if (e.shiftKey) return
    openContextMenu(
      e,
      tidyMenu([
        ...fieldMenu(e.currentTarget),
        { separator: true },
        ...(touch ? [{ label: 'Attach…', onSelect: () => setSheet('attach') }] : mouseAttachItems(attach, 'Attach from')),
        { separator: true },
        ...(fixed ? [] : [
          { label: 'Quick', checked: mode === 'quick', disabled: answering, onSelect: () => setMode('quick') },
          { label: 'Deep research', checked: mode === 'deep', disabled: answering, onSelect: () => setMode('deep') },
          { separator: true as const },
        ]),
        ...(answering ? [{ label: 'Stop', onSelect: stop }] : []),
        { label: editingQ ? 'Save queued message' : waiting ? 'Send instead' : answering ? WHILE_WORKING.find((w) => w.id === whileWorking)!.label : 'Send', shortcut: 'Enter', disabled: (!text.trim() && !files.length) || reading > 0, onSelect: () => void send() },
      ]),
    )
  }

  // The message box grows with what is typed, up to its CSS max-height (four lines), and shrinks
  // again once sent.
  useLayoutEffect(() => {
    const el = input.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [text])

  const answering = busy || !!thread?.running
  // Nothing was said here yet. A thread that is still opening is not that.
  const empty = !opening && !messages.length && !pendingUser && !live
  // Where the answering model changes (src/data/modelSwitch.ts), and, while something is answering
  // or waiting, where a model picked meanwhile will take over.
  const runningModel = answering ? (thread?.answeringModel ?? null) : null
  useEffect(() => { if (!answering) callNow.set(null) }, [answering, callNow])
  const workingModel = runningModel ?? model
  const waitingLine = <TurnWaiting messages={messages} approvals={approvals} writing={callNow} ahead={ahead} model={workingModel ? modelName(workingModel, models.find((m) => m.name === workingModel)?.label).name : null} />
  const writing = !!live?.content
  // In the assistant: what arrived since you last looked gets a line above it, like the list's dot.
  // (Asked for by id, so it is read before the list marks the thread seen.)
  const since = useNewSince(id, messages, !!older?.more)
  const newFrom = thread?.assistant ? since : null
  const standingIn = answering ? (thread?.answeringInsteadOf ?? null) : null
  const switches = useMemo(() => modelSwitches(messages, { before: older?.by, running: runningModel ? { model: runningModel, ...(standingIn ? { insteadOf: standingIn } : {}) } : null, writing }), [messages, older?.by, runningModel, standingIn, writing])
  // A stand-in for one turn is no switch: the thread's model is still the thread's.
  const pendingNext = thread && !standingIn ? pendingModel({ set: thread.model, busy: !!runningModel || (!answering && thread.queue.length > 0), answering: runningModel, last: lastAnswered(messages, older?.by) }) : null
  useEffect(() => { embedded?.onState(thread, answering) }, [thread, answering])
  // Messages left in the queue after a stop: another window (or the terminal) may send, edit or
  // drop them, and nothing streams while the thread is at rest, so look now and then.
  useEffect(() => {
    if (!thread || answering || !thread.queue.length) return
    const t = setInterval(() => void getThread(thread.id, TURN_PAGE).then((r) => setThread((now) => (now?.id === r.thread.id ? r.thread : now)), () => {}), 4000)
    return () => clearInterval(t)
  }, [thread?.id, answering, thread?.queue.length])
  const projectName = projects.find((p) => p.id === (thread ? thread.projectId : draftProject))?.name ?? null
  const modelOptions = models.length ? models : model ? [{ name: model, thinking: false, vision: false, contextLength: null }] : []
  const tools = choosableTools(thread?.tools ?? draftTools)
  const activeMention = mentionAt(text, caret)
  const slashAt = /^\/([\w.-]*)$/.exec(text.slice(0, caret))
  const completion = activeMention ?? (slashAt ? { start: 0, sigil: '/', query: slashAt[1].toLowerCase() } : null)
  useEffect(() => {
    setLoras(null); setLoraError(''); setLoraLoading(false)
    if (activeMention?.sigil !== '#') return
    const abort = new AbortController()
    setLoraLoading(true)
    getLoraDetails(thread?.id, abort.signal).then((result) => {
      if (!abort.signal.aborted) { setLoras(result.loras); setLoraManager(result.manager) }
    }, () => { if (!abort.signal.aborted) setLoraError(`Connect ComfyUI in ${settingsWhere('Images')}.`) }).finally(() => { if (!abort.signal.aborted) setLoraLoading(false) })
    return () => abort.abort()
  }, [activeMention?.sigil, thread?.id, loraRevision])
  useEffect(() => { setSuggestionIndex(0); setSuggestionsDismissed(false) }, [text, caret])
  const suggestions: { name: string; hint: string; lora?: LoraDetail }[] = !completion ? [] : (completion.sigil === '#'
    ? (loras ?? []).map((l) => ({ name: l.name, hint: l.title, lora: l }))
    : completion.sigil === '@'
      ? mentionTools.map((t) => ({ name: t.name, hint: `${TOOL_GROUPS.find((g) => g.id === t.group)?.name ?? 'Always available'} · ${!t.group || ALWAYS_ON_TOOLS.includes(t.group) || tools.includes(t.group) ? 'on' : 'off'}` }))
      : [{ name: 'subagent', hint: 'Give a task to a helper that works beside this chat' }, ...(completion.sigil === '/' && hasConversation ? [{ name: 'compact', hint: 'Summarise the conversation to free context' }] : []), ...skills.filter((sk) => sk.enabled).map((sk) => ({ name: sk.name, hint: sk.description }))])
    .filter((s: { name: string; hint: string; lora?: LoraDetail }) => (s.lora ? `${s.name} ${s.lora.title}` : s.name).toLowerCase().includes(completion!.query)).slice(0, 50)
  const showSuggestions = !!completion && !suggestionsDismissed
  const acceptSuggestion = (name: string) => {
    if (!completion) return
    const inserted = `${mentionText(completion.sigil, name)} `
    const end = caret + (text.slice(caret).match(/^[^\s]*/)?.[0].length ?? 0)
    const nextCaret = completion.start + inserted.length
    setText(text.slice(0, completion.start) + inserted + text.slice(end)); setCaret(nextCaret)
    requestAnimationFrame(() => { input.current?.focus(); input.current?.setSelectionRange(nextCaret, nextCaret) })
  }
  useEffect(() => { composerBox.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }) }, [suggestionIndex])

  // A suggested reply (the server thinks of it after an answer that asks you something): the hint of
  // the empty box, which Tab or Use fills in. Only in the box's normal state.
  const touch = useMediaQuery('(pointer: coarse)') || phone
  // Typing anything (or taking it, then clearing the box) is an answer to it: the hint does not come back.
  const [replyDismissed, setReplyDismissed] = useState<string | null>(null)
  const replyKey = thread?.suggestedReply ? `${thread.id}:${thread.suggestedReply}` : null
  useEffect(() => { if (text && replyKey) setReplyDismissed(replyKey) }, [text, replyKey])
  useEffect(() => { if (answering) setReplyDismissed(null) }, [answering])
  const suggestion = settingsNow.replySuggestions && thread?.suggestedReply && replyDismissed !== replyKey && !text && !answering && !waiting && !editingQ && !queue.length ? thread.suggestedReply : null
  // The hint is a placeholder, which a textarea does not count in its height: measured by setting it as the value for a moment.
  useEffect(() => {
    const el = input.current
    if (!el || el.value || !suggestion) return
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
    if (!set) return
    el.style.height = 'auto'
    set.call(el, el.placeholder)
    el.style.height = `${el.scrollHeight}px`
    set.call(el, '')
  }, [suggestion, touch])
  const takeSuggestion = () => {
    if (!suggestion) return
    setText(suggestion); setCaret(suggestion.length)
    requestAnimationFrame(() => { input.current?.focus(); input.current?.setSelectionRange(suggestion.length, suggestion.length) })
  }

  // Tools: one group at a time, for this thread (and new threads start with the last choice).
  const toggleTool = async (g: ToolGroup) => {
    // In the assistant, which goes on for ever, reading the bank has a lasting consequence: say it first.
    if (g === 'bank' && !tools.includes(g) && thread?.assistant && !thread.bank && !(await confirmDialog({ title: `Switch on Bank accounts for ${thread.title}?`, body: bankWarning(thread.title), confirm: 'Switch on' }))) return
    const next = tools.includes(g) ? tools.filter((t) => t !== g) : ALL_TOOLS.filter((t) => t === g || tools.includes(t))
    setAgentSettings({ tools: next })
    if (thread) updateThread(thread.id, { tools: next }).then((t) => setThread(t), (e: Error) => setError(e.message))
    else setDraftTools(next)
  }
  const toolMenu = (e: React.MouseEvent) =>
    openMenuAt(e.currentTarget, [
      ...TOOL_CATEGORIES.map((c) => {
        const groups = c.groups.flatMap((id) => TOOL_GROUPS.find((g) => g.id === id && groupOffered(g, account)) ?? [])
        const enabled = groups.filter((g) => tools.includes(g.id)).length
        return {
          label: c.name,
          shortcut: `${enabled}/${groups.length}`,
          submenu: groups.map((g) => {
            const on = tools.includes(g.id)
            const blocked = (g.seafile && !account.seafile) || (g.immich && !account.integrations.immich) || (g.calendar && !hasCalendar(account)) || (g.mail && !mailAccounts?.length) || (g.id === 'files' && !workdir)
            const { hint, muted } = toolState(g, on, !!blocked)
            // Greyed but clickable while it is on, so it can be switched off; off and blocked it cannot be switched on.
            return { label: g.name, checked: on, muted: muted && on, disabled: muted && !on, hint, onSelect: () => void toggleTool(g.id) }
          }),
        }
      }),
      { separator: true },
      { label: usualOn(tools) === USUAL_TOOLS.length ? 'Turn all off (just the model)' : 'Turn all on', onSelect: () => (usualOn(tools) === USUAL_TOOLS.length ? setTools([]) : setTools(ALL_TOOLS.filter((t) => USUAL_TOOLS.includes(t) || tools.includes(t)))) },
      ...(embedded ? [] : [{ label: 'Image settings…', hint: 'Which model, size and style pictures in this chat are made with', disabled: openingImages, onSelect: () => void sessionImages() }]),
    ], 'above')
  const setTools = (next: ToolGroup[]) => {
    setAgentSettings({ tools: next })
    if (thread) updateThread(thread.id, { tools: next }).then((t) => setThread(t), () => {})
    else setDraftTools(next)
  }
  const modeMenu = (e: React.MouseEvent) =>
    openMenuAt(
      e.currentTarget,
      (['quick', 'deep'] as Mode[]).map((m) => ({ label: m === 'quick' ? 'Quick' : 'Deep research', hint: MODE_HELP[m], checked: mode === m, onSelect: () => setMode(m) })),
      'above',
    )
  // The model: the picker (AgentsModelPicker.tsx), its pretty name on the pill, and the thinking
  // effort beside it for models that take one.
  const shownModel = model || resolvedUsual || ''
  const shownInfo = models.find((m) => m.name === shownModel)
  // Warned only when the model that will answer is known (the thread's, or the usual one from Settings) and has no vision.
  const visionless = files.some((f) => f.kind === 'image') && !!shownInfo && !shownInfo.vision
  const pretty = shownModel ? modelName(shownModel, shownInfo?.label) : null
  // Whether sending first makes room in the thread, which the send button then says; with an empty box it does only that.
  const room = useRoomAhead(thread, messages, { idle: !opening && !answering && !editingQ, text, files })
  const nothingToSend = !text.trim() && !files.length
  const roomId = useId()
  // The pill's compact form drops the family where the rest still says which model it is:
  // "DeepSeek V4.1 Flash" → "V4.1 Flash", "Claude Opus 5.5" → "Opus 5.5", but "GLM 5.3" stays.
  const rest = pretty && pretty.name.startsWith(`${pretty.family} `) ? pretty.name.slice(pretty.family.length + 1) : ''
  const shortName = pretty ? (/^[a-z].{3}/i.test(rest) ? rest : pretty.name) : ''
  const roomNote = room.never || (room.way && touch) ? roomLine(room, (room.never ? pretty?.name : shortName) || 'this model', nothingToSend) : null
  const efforts = shownInfo?.efforts ?? []
  const effort = effectiveEffort(shownInfo, effortPicked, mode, settingsNow)
  const modeEffort = effectiveEffort(shownInfo, null, mode, settingsNow)
  const modeEffortHint = settingsNow[mode === 'deep' ? 'deepEffort' : 'quickEffort'] ? 'Set in Settings → Agents → Models' : mode === 'deep' ? 'Deep research thinks harder' : 'Quick thinks briefly'
  // The pill shows as much of the name as the bar has room for, after the provider's icon: full +
  // tag, full, short (data-level; CSS shows the matching form). Measured when the bar resizes or the name changes, never per frame.
  const fitKey = `${pretty?.name}|${pretty?.variant}|${shownModel}`
  useLayoutEffect(() => {
    const bar = boxBar.current
    const pill = modelPill.current
    if (!bar || !pill) return
    // Never down to the icon alone: at the last level the short name truncates instead (CSS).
    const fit = () => {
      const forms = ['.agt-model-name', '.agt-model-name', '.agt-model-short']
      let level = 0
      for (; level < 2; level++) {
        pill.dataset.level = String(level)
        const el = pill.querySelector<HTMLElement>(forms[level])
        if (el && el.scrollWidth <= el.clientWidth + 1 && bar.scrollWidth <= bar.clientWidth + 1) break
      }
      pill.dataset.level = String(level)
    }
    fit()
    const ro = new ResizeObserver(fit)
    ro.observe(bar)
    return () => ro.disconnect()
  }, [fitKey, !!effort, answering, !!room.way])
  const effortMenu = (e: React.MouseEvent) =>
    openMenuAt(
      e.currentTarget,
      [
        { label: `${fixed ? 'Automatic' : 'As the mode'} (${EFFORT_NAMES[modeEffort ?? 'low']})`, hint: modeEffortHint, checked: !effortPicked, onSelect: () => setEffort(null) },
        { separator: true },
        ...efforts.map((x) => ({ label: EFFORT_NAMES[x], checked: !!effortPicked && x === effort, onSelect: () => setEffort(x) })),
      ],
      'above',
    )
  // A phone's message box keeps one row: "+" (attach, mode, tools, work folder, images,
  // permissions, as a sheet; while it answers only Permissions can change, as with the chips), the
  // model, the microphone and Send. The thinking effort moves into
  // the model sheet's Options. The Xed pane and wider windows keep the full row.
  const compact = phone && !embedded
  const toolItems = (): SheetItem[] => [
    ...TOOL_CATEGORIES.map((c) => {
      const groups = c.groups.flatMap((id) => TOOL_GROUPS.find((g) => g.id === id && groupOffered(g, account)) ?? [])
      const enabled = groups.filter((g) => tools.includes(g.id)).length
      return {
        label: c.name,
        shortcut: `${enabled} of ${groups.length}`,
        submenu: groups.map((g): SheetItem => {
          const on = tools.includes(g.id)
          const blocked = (g.seafile && !account.seafile) || (g.immich && !account.integrations.immich) || (g.calendar && !hasCalendar(account)) || (g.mail && !mailAccounts?.length) || (g.id === 'files' && !workdir)
          const { hint, muted } = toolState(g, on, !!blocked)
          return { label: g.name, checked: on, muted: muted && on, disabled: muted && !on, hint, stay: true, onSelect: () => toggleTool(g.id) }
        }),
      }
    }),
    { separator: true },
    { label: usualOn(tools) === USUAL_TOOLS.length ? 'Turn all off (just the model)' : 'Turn all on', stay: true, onSelect: () => (usualOn(tools) === USUAL_TOOLS.length ? setTools([]) : setTools(ALL_TOOLS.filter((t) => USUAL_TOOLS.includes(t) || tools.includes(t)))) },
  ]
  // What can be attached, from where (AgentsAttach.tsx). Opened from the tap itself: a browser opens a file picker for nothing less.
  const attach: AttachActions = {
    device: (from) => deviceInputs[from].current?.click(),
    photos: () => setPhotoPicker(true),
    ...(account.seafile ? { seafile: () => void pickFiles({ title: 'Attach files' }).then((p) => void (p?.length && fromPaths(p))) } : {}),
  }
  const subagentItem = (): SheetItem => ({ label: 'Give to a subagent…', hint: 'A helper works on it beside this chat', icon: <Icon name="compose" size={18} />, disabled: !!editingQ, onSelect: () => setHome({ at: 'new' }) })
  const plusItems = (): SheetItem[] => [
    { label: 'Attach…', hint: 'Camera, photos or files', icon: <Icon name="clip" size={18} />, submenu: touchAttachItems(attach) },
    subagentItem(),
    { separator: true },
    ...(fixed ? [] : [{ label: 'Mode', icon: <Icon name={mode === 'deep' ? 'deep' : 'bolt'} size={18} />, shortcut: mode === 'deep' ? 'Deep research' : 'Quick', disabled: answering, submenu: (['quick', 'deep'] as Mode[]).map((m) => ({ label: m === 'quick' ? 'Quick' : 'Deep research', hint: MODE_HELP[m], checked: mode === m, onSelect: () => setMode(m) })) }]),
    { label: 'Tools', icon: <Icon name="tools" size={18} />, shortcut: `${usualOn(tools)} of ${USUAL_TOOLS.length}${tools.includes('bank') ? ' and bank' : ''}`, disabled: answering, submenu: toolItems() },
    ...(!fixed && (account.seafile || workdir)
      ? [{ label: 'Work folder', icon: <Icon name="folder" size={18} />, shortcut: workdir ? workdir.label : 'None', disabled: answering, submenu: [
          { label: 'Choose a folder…', hint: 'In Seafile: the agent reads, searches and edits files there', disabled: !account.seafile, onSelect: () => void chooseFolder() },
          { label: 'No work folder', checked: !workdir, onSelect: () => setWorkdir(null) },
        ] }]
      : []),
    { label: 'Image settings', icon: <Icon name="studio" size={18} />, hint: 'Which model, size and style pictures in this chat are made with', disabled: answering || openingImages, onSelect: () => void sessionImages() },
    ...(fixed ? [] : [{ label: 'Permissions', icon: <Icon name="check" size={18} />, shortcut: PERMISSION_LABEL[permission], submenu: PERMISSIONS.map((p) => ({ label: PERMISSION_LABEL[p], hint: PERMISSION_HELP[p], checked: permission === p, onSelect: () => setPermission(p) })) }]),
  ]
  // "+" says when something differs from a plain chat: Deep research, fewer tools, a folder, Bypass.
  const plusFlags = [mode === 'deep' && 'Deep research', usualOn(tools) < USUAL_TOOLS.length && `${usualOn(tools)} of ${USUAL_TOOLS.length} tools`, tools.includes('bank') && 'bank accounts', workdir && `folder ${workdir.label}`, permission === 'bypass' && 'Bypass'].filter(Boolean) as string[]
  // The model sheet's Options: the thinking effort, for models that take one.
  const effortOptions = efforts.length > 0 && effort && (
    <div className="agt-opt">
      <span className="agt-opt-label">
        Thinking
        <span className="agt-opt-hint">{effortPicked ? EFFORT_NAMES[effort] : `As the mode (${EFFORT_NAMES[effort]})`}</span>
      </span>
      <div className="agt-seg" role="radiogroup" aria-label="Thinking effort">
        <button type="button" role="radio" aria-checked={!effortPicked} className={!effortPicked ? 'is-on' : ''} onClick={() => setEffort(null)} title={modeEffortHint}>
          Auto
        </button>
        {efforts.map((x) => (
          <button key={x} type="button" role="radio" aria-checked={!!effortPicked && x === effort} className={effortPicked && x === effort ? 'is-on' : ''} onClick={() => setEffort(x)}>
            {EFFORT_SHORT[x] ?? EFFORT_NAMES[x]}
          </button>
        ))}
      </div>
    </div>
  )
  const pickFavourite = (i: number) => {
    const m = favouriteModels(modelOptions)[i]
    if (m) setModel(m.name)
    return !!m
  }

  // Attachments: from Seafile (the desktop's own picker, or dragged from Files) or this computer.
  const addFiles = async (load: () => Promise<Attachment>[], note?: string) => {
    const jobs = load()
    setReading((n) => n + jobs.length)
    const done = await Promise.allSettled(jobs)
    setReading((n) => n - jobs.length)
    setReadingNote(null)
    const ok = done.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []))
    const failed = done.flatMap((r) => (r.status === 'rejected' ? [(r.reason as Error).message] : []))
    // Another picker may have finished during the read. Check actual encoded sizes
    // (including GIFs, which keep their frames) and publish the batch atomically.
    if (ok.length) {
      const combined = [...latestFiles.current, ...ok]
      try {
        checkPhotoAttachmentBudget(combined)
        latestFiles.current = combined
        setFiles(combined)
      } catch (e) {
        failed.push((e as Error).message)
      }
    }
    setError([...failed, ...(note ? [note] : [])].join(' · ') || null)
    input.current?.focus()
  }
  // Files from Seafile or this browser (the picker, or dragged from Files and the desktop).
  const fromPaths = (paths: string[]) =>
    addFiles(() =>
      paths.map(async (p) => {
        const at = parseSf(p)
        const name = (at ? at.p : p).split('/').pop() || 'file'
        return toAttachment(await readBytes(p), name, at ? `Seafile: ${libraryName(at.repo)} ${at.p}` : `Files: ${p}`, setReadingNote)
      }),
    )
  // A drop on the composer: files attach like the button and paste do, a launcher is typed in as
  // its address, and a folder is said no to, since it has nothing to read.
  const composerBox = useRef<HTMLFormElement>(null)
  useDropTarget(composerBox, {
    accept: (d) => (d.os || d.items.some((i) => i.kind === 'file' || i.kind === 'launcher') ? 'copy' : null),
    drop: (d) => void dropOnComposer(d),
  })
  const dropOnComposer = async (d: DropDrag) => {
    const paths: string[] = []
    const urls: string[] = []
    let folders = 0
    for (const i of d.items) {
      const l = i.kind === 'launcher' ? i : i.kind === 'file' ? i.launcher : undefined
      if (l?.url) urls.push(l.url)
      else if (i.kind === 'file') i.dir ? folders++ : paths.push(i.path)
    }
    const fromPc = d.os ? await d.files() : []
    folders += new Set(fromPc.filter((p) => p.rel).map((p) => p.rel.split('/')[0])).size
    if (urls.length) setText((t) => `${t}${t && !t.endsWith('\n') ? '\n' : ''}${urls.join('\n')}`)
    if (paths.length) void fromPaths(paths)
    if (fromPc.some((p) => !p.rel)) void fromComputer(fromPc.filter((p) => !p.rel).map((p) => p.file))
    if (folders) notify({ title: folders > 1 ? 'Folders cannot be attached' : 'A folder cannot be attached', body: 'Attach the files inside it, or zip the folder first.', transient: true })
    input.current?.focus()
  }
  const fromComputer = (list: FileList | File[]) => addFiles(() => [...list].map((f) => toAttachment(f, f.name, touch ? DEVICE_SOURCE.files : 'This computer', setReadingNote)))
  // Photos from the phone's camera or library go through the same reading, each drawn down when they
  // are too big for the message (photoShare). The library can hand over more than fit: those are named.
  const fromPhone = (from: DeviceSource, list: File[]) => {
    if (from === 'files') return fromComputer(list)
    const room = Math.max(0, 10 - latestFiles.current.length - reading)
    const take = list.slice(0, room)
    const left = list.length - take.length
    const share = photoShare(take.map((f) => (isHeifFile(f.name, f.type) || isRawFile(f.name, f.type) ? Infinity : f.size)), latestFiles.current)
    return addFiles(
      () => take.map((f) => toAttachment(f, f.name, DEVICE_SOURCE[from], setReadingNote, share)),
      left ? `${left === 1 ? '1 photo was' : `${left} photos were`} left out: a message takes 10 attachments` : undefined,
    )
  }
  const attachMenu = (e: React.MouseEvent) =>
    touch ? setSheet('attach') : openMenuAt(e.currentTarget, [...mouseAttachItems(attach, 'From'), { separator: true }, subagentItem()], 'above')

  const sessionImages = async () => {
    setOpeningImages(true)
    try {
      let target = thread
      if (!target) {
        target = await createThread({ mode: draftMode, tools: draftTools, projectId: draftProject, workdir: draftWorkdir, permission: draftPermission, skillsOff: draftSkillsOff, ...(draftModel ? { model: draftModel } : {}), ...(draftEffort ? { effort: draftEffort } : {}) })
        streamed.current = target.id
        setThread(target)
        onCreated(target)
      }
      await openSessionImages(target.id)
    } catch (e) { setError((e as Error).message) } finally { setOpeningImages(false) }
  }

  const childAsks = new Set(approvals.flatMap((a) => (a.child && a.kind === 'approval' ? [a.child.id] : []))).size
  const canWrite = !!workdir && tools.includes('files') && permission !== 'plan'
  const subagentsHome = home && (
    <SubagentsHome
      thread={thread}
      view={home}
      onView={setHome}
      onClose={() => setHome(null)}
      approvals={approvals}
      onDecide={(callId, allow) => decide(callId, allow)}
      onOpenThread={onOpenThread}
      task={text}
      onTask={setText}
      files={files.map((f) => f.name)}
      models={modelOptions}
      usual={{ model: settingsNow.subagentModel ?? (model || resolvedUsual || null), set: !!settingsNow.subagentModel }}
      hasChat={hasConversation}
      canWrite={canWrite}
      planning={permission === 'plan'}
      onGive={(o) => give(text.trim().replace(/^\/subagent\s+/i, ''), o)}
    />
  )
  const body = (
    <>
      {photoPicker && <PhotoPicker limit={Math.max(0, 10 - files.length)} onClose={() => setPhotoPicker(false)} onAttach={(added) => {
        const combined = [...latestFiles.current, ...added]
        checkPhotoAttachmentBudget(combined)
        latestFiles.current = combined
        setFiles(combined)
        setError(null)
      }} />}
      <div className="agt-bar">
      <div className="nb-toolbar agt-toolbar" onContextMenu={(e) => thread && !e.shiftKey && !isField(e.target as Element) && openContextMenu(e, tidyMenu(threadItems()))}>
        {!embedded && <>{page ? page.lead : <button className="btn btn-small agt-back" onClick={onBack} aria-label="Back to threads">
          ‹
        </button>}
        {projectName && <span className="agt-crumb" title={`In the project ${projectName}`}>{projectName}</span>}
        {thread?.assistant ? (
          <span className="agt-title agt-assistant-title"><AssistantIcon size={14} /> {assistantName(assistantPrefs)}</span>
        ) : thread && renaming ? (
          <RenameBox thread={thread} onSave={rename} onCancel={() => setRenaming(false)} />
        ) : (
          <button className="agt-title" onDoubleClick={() => thread && setRenaming(true)} title={thread ? [alsoKnownAs(thread), 'Double-click to rename'].filter(Boolean).join('\n') : undefined}>
            {thread ? <Scramble text={thread.title} pending={titlePending(thread) || (busy && thread.title === NEW_TITLE)} /> : id ? (listThread?.title ?? 'Opening…') : 'New thread'}
          </button>
        )}
        </>}<span className="nb-spacer" />
        <div className="agt-bar-chips">
        {!embedded && !compact && !fixed && (account.seafile || workdir) && (
          <button className={`agt-chip ${workdir ? 'is-on' : ''}`} onClick={folderMenu} disabled={answering} title={workdir ? `Work folder: ${workdir.label}` : 'Give it a folder to work in'}>
            <Icon name="folder" size={13} /> <span className="agt-chip-label">{workdir ? workdir.label : 'No folder'}</span>
          </button>
        )}
        {thread?.bank && (
          <button type="button" className={`agt-chip agt-chip-bank ${thread.bank.allowed ? '' : 'is-blocked'}`} onClick={() => (thread.bank?.allowed ? void tellBank() : void mayRunWithBank())} aria-label={thread.bank.allowed ? 'Bank data' : 'Bank data: model not allowed'} title="The agent read your bank accounts in this thread">
            <span className="agt-bank-icon">
              <Icon name="bank" size={14} />
            </span>
            <span className="agt-chip-label">{thread.bank.allowed ? 'Bank data' : 'Bank data: model not allowed'}</span>
          </button>
        )}
        {!embedded && thread && <PermissionsChip thread={thread} onChange={setThread} onError={setError} />}
        {!compact && !fixed && (
          <button className={`agt-chip is-${permission}`} onClick={permissionMenu} title={PERMISSION_HELP[permission]}>
            {PERMISSION_LABEL[permission]}
          </button>
        )}
        </div>
        {!embedded && <CallButton thread={thread?.id ?? null} disabled={opening} start={startCalling} />}
        {thread && <SubagentsButton list={thread.subagents ?? []} asks={childAsks} open={!!home} onToggle={() => setHome((h) => (h ? null : { at: 'list' }))} />}
        {thread && <ContextMeter thread={thread} models={models} open={ctxOpen} panelId={ctxId} onToggle={() => (setCtxOpen((o) => !o), setCtxTab('context'))} />}
        {page && thread && hasAnswer && (
          <button type="button" className="agt-chip agp-share" onClick={() => void openShareDialog(thread)} title="Share this thread as a link">
            <Icon name="share" size={13} /> <span className="agt-chip-label">Share</span>
          </button>
        )}
        {onFullPage && !thread && (
          <button type="button" className="agt-icon agt-more" onClick={onFullPage} aria-label="Open in full page" title="Open Agents on a page of its own, in a new tab">
            <Icon name="expand" />
          </button>
        )}
        {thread && (
          <button
            className="agt-icon agt-more"
            aria-label="More"
            onClick={(e) =>
              openContextMenu(e, thread.assistant ? [
                ...assistantItems(thread),
                { label: 'Thread stats', hint: 'Model and tool time, speed, cache hits and tokens', onSelect: () => (setCtxTab('stats'), setCtxOpen(true)) },
                ...(onFullPage ? [{ label: 'Open in full page', hint: 'The assistant on a page of its own, in a new tab', onSelect: onFullPage }] : []),
                ...assistantEnd(),
              ] : [
                { label: 'Rename…', onSelect: () => setRenaming(true) },
                { label: 'Regenerate title', hint: regenerateHint(thread), disabled: thread.titling || !messages.length, onSelect: regenerate },
                { label: 'Share thread…', disabled: !hasAnswer, onSelect: () => void openShareDialog(thread) },
                { label: 'Compact conversation…', hint: 'Summarise it so far, to free up the context window', disabled: !hasConversation, onSelect: () => void compactDialog() },
                { label: 'Thread stats', hint: 'Model and tool time, speed, cache hits and tokens', onSelect: () => (setCtxTab('stats'), setCtxOpen(true)) },
                ...(onFullPage ? [{ label: 'Open in full page', hint: 'This thread on a page of its own, in a new tab', onSelect: onFullPage }] : []),
                thread.archived ? { label: 'Move back to threads', onSelect: () => onArchive(thread, false) } : { label: 'Archive', onSelect: () => onArchive(thread, true) },
                { separator: true },
                { label: 'Delete…', danger: true, onSelect: () => onDelete(thread) },
              ])
            }
          >
            <Icon name="more" />
          </button>
        )}
      </div>
      </div>
      <div className="agt-sub-at"><HoldPictures.Provider value={!!thread?.bank}>{subagentsHome}</HoldPictures.Provider></div>
      {thread && <SubagentNews thread={thread} approvals={approvals} />}

      {thread && ctxOpen && <ContextPanel panelId={ctxId} id={thread.id} version={messages.at(-1)?.id ?? 0} tab={ctxTab} onTab={setCtxTab} onClose={() => setCtxOpen(false)} onCompact={hasConversation ? () => void compactDialog() : undefined} />}

      <div
        className="agt-scroll selectable"
        ref={scroller}
        aria-busy={(opening && !openError) || undefined}
        onContextMenu={convMenu}
        // A link in an answer to one of your artifacts opens it here, not in a new tab.
        onClick={(e) => {
          const art = onOpenArtifact && artifactInLink(e)
          if (art) e.preventDefault(), onOpenArtifact(art)
        }}
        onScroll={(e) => {
          const el = e.currentTarget
          // It only goes up and down: focus or a script can still push a box with hidden overflow sideways.
          if (el.scrollLeft) el.scrollLeft = 0
          // A scroll that comes with a new size (the keyboard opening, the artifact panel) is not
          // someone scrolling up.
          const resized = el.clientHeight !== paneHeight.current || el.clientWidth !== paneWidth.current
          paneHeight.current = el.clientHeight
          paneWidth.current = el.clientWidth
          if (resized && pinned.current) return followNow()
          pinned.current = el.scrollTop >= latestTop(el) - 40
          setScrolledUp(!pinned.current)
          setQueueBelow(queuedBelow(el))
          if (el.scrollTop < lastTop.current - 1) byItself.current = 0
          lastTop.current = el.scrollTop
          if (!anchorsItself) place.current = pinned.current ? null : placeIn(el)
          reachOlder()
        }}
      >
        {opening && <ThreadOpening key={openAgain} error={openError} onRetry={tryAgain} />}
        {!opening && older?.more && <OlderRow state={olderState} onLoad={loadOlder} />}
        {empty && thread?.assistant && (
          <div className="agt-empty">
            <p className="agt-empty-title">Ask {assistantName(assistantPrefs)} anything</p>
            <p className="muted">Your personal assistant: one conversation that stays. For a long job it can start a thread or a background task and report back here.</p>
          </div>
        )}
        {empty && page && !thread?.assistant && (
          <div className="agt-empty agp-hello">
            <h1 className="agp-greeting">{pageGreeting(account.user?.name ?? account.user?.login ?? null, mode)}</h1>
          </div>
        )}
        {empty && !page && !thread?.assistant && (
          <div className="agt-empty">
            <p className="agt-empty-title">{mode === 'deep' ? 'What should it research?' : 'What do you want to know?'}</p>
            <p className="muted">{MODE_HELP[mode]}</p>
            <p className="muted agt-empty-tools">Tools on: {tools.length ? TOOL_GROUPS.filter((g) => tools.includes(g.id)).map((g) => g.name).join(', ') : 'none, just the model'}.</p>
          </div>
        )}
        <HoldPictures.Provider value={!!thread?.bank}>
        <OpenSubagent.Provider value={openHelper}>
        <MoneyThread currencies={threadCurrencies}>
          <Messages newFrom={newFrom} onOpenThread={onOpenThread} switches={switches} models={models} days={!!thread?.assistant} mailAlways={!!thread?.mailReadsAlways} threadId={thread?.id ?? null} messages={messages} pending={pendingUser} answering={answering} approvals={approvals.filter((a) => !a.child)} onOpenRun={(task, run) => onOpenRun({ task, run })} onOpenArtifact={onOpenArtifact} onOpenArtifactFull={onOpenArtifactFull} onDecide={decide} onAnswer={respond} onRewind={(m, edit) => void rewindTo(m, edit)} onShare={(m) => thread && void openShareDialog(thread, m)} retry={retryAt !== null && !answering && !reconnecting && !dropped && !thread?.interrupted ? { at: retryAt, onRetry: () => void retry() } : undefined} actions={messageActions} onInpaint={(input) => void again(input.source_image_id, input)} onRefine={(input) => void again(input.source_image_id, input)} onUpscale={(input) => void again(input.source_image_id, input)} onAgain={(imageId) => void again(imageId)} imagesOn={tools.includes('images')} onEditPicture={tools.includes('gpt_images') ? (name, ref) => void editPicture(name, ref) : undefined} onEditImage={(name, sourceId) => {
            if (files.filter((f) => f.source !== 'Image-to-image source').length >= 10) { setError('Remove an attachment before selecting an image source (10 attachments maximum).'); return }
            const reference = `The user selected “${name}” as the source for an image-to-image edit. source_image_id: ${sourceId}. Use this exact owned reference with generate_image, not a URL or a new text-to-image recreation. Apply only the change requested in the user's message; this is a whole-image edit, not masked inpainting.`
            setFiles((current) => [...current.filter((f) => f.source !== 'Image-to-image source'), { name: `${name} (image source)`, source: 'Image-to-image source', kind: 'text', mime: 'text/plain', size: reference.length, text: reference }])
            setText((t) => t.startsWith('Edit this image: ') ? t : `Edit this image: ${t}`)
            input.current?.focus()
          }} paste={pasteHere} onMaskSaved={(saved) => {
            // The hand-off back: the saved mask rides along with the next message, which the user sends when ready.
            if (files.filter((f) => f.source !== 'Edited mask').length >= 10) { setError('Remove an attachment before handing back the mask (10 attachments maximum).'); return }
            const what = saved.from.target ? ` for “${saved.from.target}”` : ''
            const reference = `The user edited the mask${what} in the mask editor and saved it. mask_id: ${saved.mask_id}, source_image_id: ${saved.source_image_id}${saved.coverage !== undefined ? `, coverage ${Math.round(saved.coverage * 1000) / 10}%` : ''}. Continue the requested edit with this exact mask_id and source_image_id (generate_image operation remove, or inpaint for a replacement). Do not make a new mask.`
            setFiles((current) => [...current.filter((f) => f.source !== 'Edited mask'), { name: 'Edited mask', source: 'Edited mask', kind: 'text', mime: 'text/plain', size: reference.length, text: reference }])
            setText((t) => t.trim() ? t : 'Continue with my edited mask.')
            input.current?.focus()
          }} />
        </MoneyThread>
        </OpenSubagent.Provider>
        {reconnecting ? (
          <p className="agt-wait muted">Reconnecting… the connection dropped, or the server is restarting for an update.</p>
        ) : compacting ? (
          <p className="agt-wait muted agt-compacting">{compacting.auto ? 'The context is nearly full: compacting the conversation…' : 'Compacting the conversation…'}</p>
        ) : live ? (
          <MoneyThread currencies={threadCurrencies}>
            <LiveReply live={live} writing={callNow} waiting={waitingLine} />
          </MoneyThread>
        ) : (
          answering && waitingLine
        )}
        </HoldPictures.Provider>
        {/* Not under a compaction that went well: Retry would answer the message before it again. A
            turn that ended well has Retry in its last answer's (or image's) row; this line is for
            a dropped or interrupted turn, or one that left nothing to put it under. */}
        {!answering && !reconnecting && thread && !freshSince && !dropped && !opening && thread.interrupted?.unreachable && asked && <UnreachableCut what={thread.interrupted.unreachable} error={thread.interrupted.error} models={models} goesOn={canGoOn} onRetry={(model) => void retry(model, !model && canGoOn)} />}
        {!answering && !reconnecting && thread && !freshSince && !(thread.interrupted?.unreachable && !dropped) && !opening && asked && (dropped || !!thread.interrupted || (messages.at(-1)?.role !== 'compact' && retryAt === null)) && (
          <div className={`agt-cut ${dropped || thread.interrupted ? 'is-error' : ''}`}>
            {dropped ? <span>The connection dropped</span> : thread.interrupted && <span>{interruptionText(thread.interrupted)}</span>}
            {(dropped || thread.interrupted) && canGoOn && (
              <button type="button" className="btn btn-small btn-primary" onClick={() => void retry(undefined, true)} title="Carry on after the last step; everything it did stays">
                Continue
              </button>
            )}
            <button type="button" className={dropped || thread.interrupted ? 'btn btn-small' : 'agt-retry'} onClick={() => void retry()} title="Run your last message again; what the agent wrote for it goes">
              ↻ {(dropped || thread.interrupted) && canGoOn ? 'Start over' : 'Retry'}
            </button>
            {dropped && (
              <button type="button" className="btn btn-small" onClick={() => (lose(), setRejoin((n) => n + 1))} title="Look for the turn again">
                Look again
              </button>
            )}
          </div>
        )}
        {pendingNext && <PendingModelDivider next={pendingNext.next} current={pendingNext.current} answering={answering} subagents={!!thread?.tools.length && !!thread.subagents?.length} models={models} />}
        {thread && <QueuedMessages queue={queue} sending={thread.sending ?? null} answering={answering} editing={editingQ?.id ?? null} localFiles={queuedFiles.current} onEdit={(q) => void startEdit(q)} onSend={(q) => void sendNow(q)} onRemove={removeQueue} onSteer={steerQueue} />}
        {!opening && openError && <NotRefreshed error={openError} onRetry={tryAgain} />}
        {error && <p className="agt-error t-red copyable">{error}</p>}
        {(scrolledUp || queueBelow) && (
          <div className="agt-jumps">
            {scrolledUp && (
              <button type="button" className="btn btn-small agt-jump-latest" onClick={() => { const el = scroller.current; if (el) { pinned.current = true; setScrolledUp(false); el.scrollTo({ top: latestTop(el), behavior: 'smooth' }) } }}>
                ↓ Jump to latest
              </button>
            )}
            {queueBelow && queue.length > 0 && (
              <button type="button" className="btn btn-small agt-jump-latest agt-jump-queued" onClick={() => scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: 'smooth' })}>
                {queue.length} queued ↓
              </button>
            )}
          </div>
        )}
      </div>

      {thread && <TaskRunStrip thread={thread} onOpenRun={(task, run) => onOpenRun({ task, run })} onError={setError} />}
      {thread && <HoldPictures.Provider value={!!thread.bank}><SubagentCard thread={thread} approvals={approvals} onDecide={(callId, allow) => decide(callId, allow)} onOpen={openHelper} onError={setError} /></HoldPictures.Provider>}
      {!!thread?.todos.length && (
        <TodoChip
          todos={thread.todos}
          running={answering}
          onDismiss={() => void updateThread(thread.id, { todos: null }).then((t) => (setThread(t), onChanged()), (e: Error) => setError(e.message))}
        />
      )}
      <AlwaysChips thread={thread} draft={{ projectId: draftProject, mode: draftMode, permission: draftPermission, off: draftSkillsOff, setOff: setDraftSkillsOff }} onThread={(t) => (setThread(t), onChanged())} onError={setError} />
      {!embedded && <CallBar thread={thread?.id ?? null} onOpen={onOpenThread} again={startCalling} />}
      <form
        ref={composerBox}
        className="agt-composer"
        onSubmit={(e) => {
          e.preventDefault()
          void send()
        }}
      >
        <div
          className="agt-box"
          onClick={(e) => e.target === e.currentTarget && input.current?.focus()}
          onKeyDown={(e) => {
            // Ctrl+1…9: the first nine favourite models (Alt+1…9 is the workspaces').
            const fav = favouriteKey(e)
            if (fav !== null && pickFavourite(fav)) e.preventDefault()
          }}
        >
          {(files.length > 0 || reading > 0) && (
            <AttachedFiles files={files} pictureOf={(f) => memoryPicture(f as Attachment)} onRemove={(i) => setFiles((list) => list.filter((_, j) => j !== i))} more={reading > 0 && <li className="muted" title={readingNote ?? undefined}>Reading {reading}…{readingNote ? ` ${readingNote}` : ''}</li>} />
          )}
          {emoji.popup}
          {showSuggestions && (() => {
            // LoRAs get a detail pane for the highlighted one: beside the list, or on a phone under its row
            // (a first tap there shows it, a second inserts it, or Use in the detail).
            const highlighted = suggestions[Math.min(suggestionIndex, suggestions.length - 1)]?.lora
            const list = <ul className="agt-slash" role="listbox" aria-label="Commands and mentions">
              {suggestions.map((s, i) => <li key={s.name} role="option" aria-selected={i === suggestionIndex} onMouseEnter={s.lora && !phone ? () => setSuggestionIndex(i) : undefined}>
                <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => (s.lora && phone && i !== suggestionIndex ? setSuggestionIndex(i) : acceptSuggestion(s.name))}>{s.lora ? <LoraRow lora={s.lora} /> : <><b>{completion.sigil}{s.name}</b> <span className="muted">{s.hint}</span></>}</button>
                {s.lora && phone && i === suggestionIndex && <LoraDetailPane lora={s.lora} manager={loraManager} onUse={() => acceptSuggestion(s.name)} />}
              </li>)}
              {!suggestions.length && <li className="muted">{completion.sigil === '#' ? loraLoading ? 'Loading LoRAs…' : loraError || 'No installed LoRAs match.' : 'No matches.'}{loraError && completion.sigil === '#' && <button type="button" onClick={() => setLoraError('')}>Retry</button>}</li>}
            </ul>
            return highlighted && !phone ? <div className="agt-slash-split">{list}<LoraDetailPane lora={highlighted} manager={loraManager} /></div> : list
          })()}
          {editingQ && (
            <div className="agt-editing">
              <span>
                Editing queued message {queue.findIndex((q) => q.id === editingQ.id) + 1} <span className="muted">· Enter saves · Esc puts it back as it was</span>
              </span>
              <button type="button" className="btn btn-small" onClick={cancelEdit}>
                Cancel
              </button>
            </div>
          )}
          <textarea
            ref={input}
            data-xed-composer={embedded ? '' : undefined}
            value={text}
            onChange={(e) => emoji.change(e, (v, c) => { setText(v); setCaret(c) })}
            onSelect={(e) => { setCaret(e.currentTarget.selectionStart); emoji.select(e.currentTarget) }}
            onKeyDown={(e) => {
              if (emoji.keyDown(e)) return
              if (showSuggestions && !e.nativeEvent.isComposing) {
                if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setSuggestionsDismissed(true); return }
                if (suggestions.length && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { e.preventDefault(); setSuggestionIndex((i) => (i + (e.key === 'ArrowDown' ? 1 : -1) + suggestions.length) % suggestions.length); return }
                // Right accepts too, like Tab and Enter: only with a list open (this branch), no modifier, and the
                // caret at the end of the word, so moving through a word already written still moves the caret.
                if (suggestions.length && (e.key === 'Tab' || e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey || e.key === 'ArrowRight' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && !/^\S/.test(text.slice(caret)))) { e.preventDefault(); acceptSuggestion(suggestions[Math.min(suggestionIndex, suggestions.length - 1)].name); return }
              }
              // Tab in the empty box takes the suggested reply (after the lists above, which Tab accepts first).
              if (e.key === 'Tab' && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && !e.nativeEvent.isComposing && suggestion && !text) { e.preventDefault(); takeSuggestion(); return }
              // Up in an empty box edits the last queued message, Esc puts an edit back.
              if (e.key === 'ArrowUp' && !text && !files.length && !editingQ && queue.length && !e.shiftKey) {
                e.preventDefault()
                void startEdit(queue[queue.length - 1])
                return
              }
              if (e.key === 'Escape' && editingQ) {
                e.preventDefault()
                e.stopPropagation()
                cancelEdit()
                return
              }
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                // Ctrl+Enter always sends, also from inside a code block; elsewhere, while the agent works,
                // it does what the send button does not say (steer for queue, or the other way round).
                const always = e.ctrlKey || e.metaKey
                if (always || !codeBlockEnter(e.currentTarget)) void send(undefined, always && !inCodeBlock(e.currentTarget) ? otherWay(whileWorking) : whileWorking)
              }
            }}
            onPaste={(e) => {
              if (e.clipboardData.files.length) {
                e.preventDefault()
                void fromComputer(e.clipboardData.files)
                return
              }
              // A long paste (logs, raw data) goes along as a file, so the message box stays readable.
              const pasted = e.clipboardData.getData('text/plain')
              if (pasted.length >= PASTE_AS_FILE) {
                e.preventDefault()
                const n = files.filter((f) => f.source === 'Pasted').length
                void addFiles(() => [Promise.resolve().then(() => textAttachment(pasted, n ? `Pasted text ${n + 1}.txt` : 'Pasted text.txt'))])
              }
            }}
            onContextMenu={composerMenu}
            placeholder={dictation.state === 'starting' ? 'Opening the microphone…' : dictation.state === 'recording' ? (dictation.kind === 'browser' ? 'Listening…' : dictation.latched ? 'Recording… tap the mic to finish' : 'Recording… let go to finish') : dictation.state === 'transcribing' ? 'Writing it down…' : suggestion ? `Suggested reply: “${suggestion}”${touch ? '' : ' — Tab to complete, or type your own'}` : editingQ ? 'The queued message' : waiting ? 'Tell it what to do instead…' : answering ? whileWorking === 'steer' ? 'Steer it: read at its next step…' : 'Queue a message for when it is done…' : mode === 'deep' ? 'What should it research?' : 'Ask anything'}
            rows={1}
            aria-label="Message"
          />
          {suggestion && touch && (
            <button type="button" className="agt-suggest-use" onMouseDown={(e) => e.preventDefault()} onClick={takeSuggestion} aria-label={`Use the suggested reply: ${suggestion}`}>
              Use suggested reply
            </button>
          )}
          <div className="agt-box-bar" ref={boxBar} data-dictating={dictation.kind === 'server' && (dictation.state === 'recording' || dictation.state === 'starting') ? '' : undefined}>
            {compact ? (
              <button type="button" className={`agt-icon agt-plus ${plusFlags.length ? 'has-flags' : ''}`} onClick={() => setSheet('plus')} aria-label={`Attach files and options${plusFlags.length ? `: ${plusFlags.join(', ')}` : ''}`} aria-haspopup="dialog" aria-expanded={sheet === 'plus'}>
                <Icon name="plus" size={20} />
              </button>
            ) : (
              <button type="button" className="agt-icon" onClick={attachMenu} aria-label="Attach files" aria-haspopup={touch ? 'dialog' : 'menu'} title="Attach files, or give a task to a subagent">
                <Icon name="plus" />
              </button>
            )}
            {!compact && <>
            {!fixed && <button type="button" className="agt-pill" onClick={modeMenu} disabled={answering} title={MODE_HELP[mode]}>
              <Icon name={mode === 'deep' ? 'deep' : 'bolt'} size={13} />
              <span className="agt-pill-label">{mode === 'deep' ? 'Deep' : 'Quick'}</span>
              <Icon name="chevron" size={12} />
            </button>}
            <button type="button" className={`agt-pill ${usualOn(tools) < USUAL_TOOLS.length ? 'is-limited' : ''}`} onClick={toolMenu} disabled={answering} title={`Tools it may use: ${usualOn(tools)} of ${USUAL_TOOLS.length}${tools.includes('bank') ? ', and bank accounts' : ''}`}>
              <Icon name="tools" size={13} />
              <span className="agt-pill-label">Tools</span>
              <span className="agt-count">{tools.length}</span>
            </button>
            <span className="agt-grow" />
            </>}
            <button
              ref={modelPill}
              type="button"
              className="agt-pill agt-model-pill"
              onClick={() => setPicking((o) => !o)}
              aria-label={pretty ? `Model: ${pretty.name}${pretty.variant ? ` ${pretty.variant}` : ''}` : 'Model'}
              title={pretty ? `${pretty.name}${pretty.variant ? ` ${pretty.variant}` : ''} (${shownModel})${model ? '' : ', the usual one'}` : 'Model'}
              aria-haspopup="dialog"
              aria-expanded={picking}
            >
              {pretty && <ProviderIcon group={groupOfModel(shownModel)} size={13} />}
              <span className="agt-model-name">{pretty ? pretty.name : 'Automatic'}</span>
              <span className="agt-model-short">{pretty ? shortName : 'Auto'}</span>
              {pretty?.variant && <span className="agt-model-variant">{pretty.variant}</span>}
              <Icon name="chevron" size={12} />
            </button>
            {!compact && efforts.length > 0 && effort && (
              <button type="button" className="agt-pill agt-effort-pill" onClick={effortMenu} title={`Thinking effort: ${EFFORT_NAMES[effort]}${effortPicked ? '' : ' (as the mode has it)'}`} aria-label={`Thinking effort: ${EFFORT_NAMES[effort]}`}>
                <span className="agt-pill-label">{EFFORT_NAMES[effort]}</span>
                <span className="agt-effort-short" aria-hidden>{EFFORT_SHORT[effort] ?? EFFORT_NAMES[effort]}</span>
                <Icon name="chevron" size={12} />
              </button>
            )}
            {picking && (
              <ModelPicker
                models={modelOptions}
                value={model}
                usual={
                  thread
                    ? null
                    : {
                        hint: usualModel
                          ? `${modelName(usualModel, models.find((m) => m.name === usualModel)?.label).name}, as set in Settings`
                          : resolvedUsual
                            ? `${modelName(resolvedUsual, models.find((m) => m.name === resolvedUsual)?.label).name}, picked for the mode`
                            : 'Picked for the mode (Settings can choose)',
                      }
                }
                anchor={modelPill.current}
                defaultName={usualModel || resolvedUsual || null}
                options={touch ? effortOptions : undefined}
                onClose={() => setPicking(false)}
                onPick={(name) => {
                  setPicking(false)
                  if (name === null) setDraftModel(null)
                  else setModel(name)
                  requestAnimationFrame(() => input.current?.focus())
                }}
              />
            )}
            {sheet === 'plus' && <MenuSheet title="Add to this chat" items={plusItems} onClose={closeSheet} />}
            {sheet === 'attach' && <MenuSheet title="Attach" items={() => [...touchAttachItems(attach), ...(compact ? [] : [{ separator: true as const }, subagentItem()])]} onClose={closeSheet} />}
            {dictation.available && <DictationButton d={dictation} touch={touch} />}
            {answering && (
              <button type="button" className="agt-send is-stop" onClick={stop} aria-label="Stop" title="Stop (the queue waits)">
                <Icon name="stop" size={14} />
              </button>
            )}
            {editingQ ? (
              <button className="agt-send has-label" disabled={(!text.trim() && !files.length) || reading > 0} title="Save the queued message (Enter)">
                Save
              </button>
            ) : !answering && room.way ? (
              <CompactSendButton
                now={nothingToSend}
                short={compact}
                disabled={reading > 0}
                hint={roomText(room, pretty?.name ?? 'this model', nothingToSend)}
                describedBy={roomNote ? roomId : undefined}
                onNow={(keyboard) => {
                  // Pressed with the keyboard, the box gets the focus the button loses; a phone's keyboard stays down.
                  if (keyboard && !touch) input.current?.focus()
                  void send('/compact', undefined, true)
                }}
              />
            ) : !answering ? (
              <button className="agt-send" disabled={(!text.trim() && !files.length) || reading > 0 || opening} aria-label="Send" title={opening ? 'The thread is still opening' : 'Send (Enter; Shift+Enter for a new line)'}>
                <Icon name="send" size={16} />
              </button>
            ) : waiting ? (
              <button className="agt-send has-label" disabled={(!text.trim() && !files.length) || reading > 0} title="Send instead (Enter): declines the changes it asks for, or answers its question, with this message">
                <Icon name="send" size={14} /> Send instead
              </button>
            ) : (
              (text.trim() || files.length > 0) && (
                <WorkingSendButton how={whileWorking} touch={touch} disabled={reading > 0} onHow={(how) => setAgentSettings({ whileWorking: how })} onNow={() => void send(undefined, 'now')} />
              )
            )}
          </div>
        </div>
        {roomNote && <p className="agt-room-note muted" id={roomId}>{roomNote}</p>}
        {early && <p className="agt-send-wait muted" role="status">This thread is still opening. What you wrote is kept: send it once the messages are here.</p>}
        {dictationNote && <p className="agt-dict-note muted" role="status">{dictationNote}</p>}
        {visionless && <p className="agt-warn">{pretty?.name ?? model} can't see pictures: pick a model that sees, or the pictures go as names only.</p>}
        {page && empty && !answering && !text && (
          <div className="agp-suggest" aria-label="Ideas to start with">
            {pageSuggestions(mode).map((sug) => (
              <button key={sug.label} type="button" className="agp-suggest-chip" onClick={() => (setText(sug.prompt), requestAnimationFrame(() => input.current?.focus()))}>
                {sug.label}
              </button>
            ))}
          </div>
        )}
        <DeviceInputs refs={deviceInputs} onPick={(from, list) => void fromPhone(from, list)} />
      </form>
    </>
  )
  // On the Agents page an empty thread is a greeting with the message box under it, in the middle;
  // once it has messages, the box sits at the bottom (src/apps/agentsPage/page.css).
  if (!page) return body
  return <div className={`agp-conv ${empty ? 'is-empty' : ''}`}>{body}</div>
}

/** The conversation, with each assistant step's tool calls shown as cards beside their results. */
function Messages({ newFrom, switches, models, onOpenThread, days, threadId, messages, pending, answering, approvals, onDecide, onAnswer, onRewind, onShare, mailAlways, actions, onAgain, onUpscale, onRefine, onInpaint, imagesOn, retry, onEditImage, onEditPicture, onMaskSaved, onOpenRun, onOpenArtifact, onOpenArtifactFull, paste }: { /** Where Start fresh moved a conversation with bank data */ onOpenThread?: (id: string) => void; /** Where the answering model changes, by the message the divider goes before */ switches: Map<number, ModelSwitch>; models: ModelInfo[]; /** Lines between the days (the assistant) */ days?: boolean; /** The message being sent, shown at once until its saved copy streams back */ pending?: PendingUserMessage | null; /** Where pasted page text goes (a failed web read's card) */ paste?: PastePage; /** Opens a task's run (a task that continues this thread landed here) */ onOpenRun: (task: string, run: string) => void; /** Shows an artifact the agent made beside the chat */ onOpenArtifact?: (id: string) => void; /** Or in the Artifacts tab */ onOpenArtifactFull?: (id: string) => void; onEditImage: (name: string, sourceId: string) => void; /** Edit on a gpt_image picture (its name and id), when GPT images is on in this thread */ onEditPicture?: (name: string, ref: string) => void; /** A mask fixed by hand in the editor, handed back to the agent through the message box */ onMaskSaved: (saved: SavedMask) => void; /** Retry the last turn, offered in the row of message `at` (its last answer or image) */ retry?: { at: number; onRetry: () => void }; /** The first message that came since you last looked (the assistant): a "New" line above it */ newFrom?: number | null; actions: (m: AgentMessage, inRow?: boolean) => MenuItem[]; onAgain: (imageId: string) => void; onUpscale: (input: UpscaleImageInput) => void; onInpaint: (input: MaskedEditInput) => void; onRefine: (input: RefineImageInput) => void; imagesOn: boolean; /** Mail reads are always allowed already: their cards don't offer it again */ mailAlways?: boolean; /** For the pictures you sent, which load from the thread */ threadId: string | null; messages: AgentMessage[]; answering: boolean; approvals: PendingApproval[]; onDecide: (callId: string, allow: boolean, extra?: Parameters<typeof answerApproval>[3]) => void; onAnswer: (callId: string, answers: Record<string, unknown> | null) => void; /** Rewind to one of your messages; `edit`: then edit it (the box takes focus) */ onRewind: (m: AgentMessage, edit: boolean) => void; /** Share one answer (the dialog) */ onShare: (m: AgentMessage) => void }) {
  const [maskSource, setMaskSource] = useState<InpaintSource | null>(null)
  // Every message and card ends in the same action row (AgentsActions.tsx): its own buttons, then More.
  const row = (m: AgentMessage, label: string, own: MenuItem[] = [], buttons: ReactNode[] = []) => (
    <ActionRow label={`${label} actions`}>{[...buttons, <MoreButton key="more" label={label} items={tidy([...own, { separator: true }, ...actions(m, true)])} />]}</ActionRow>
  )
  const retryButton = (id: number) => retry?.at === id ? <button key="retry" type="button" className={ACTION} onClick={retry.onRetry} title="Run your last message again; what the agent wrote for it goes">Retry</button> : null
  const out: ReactNode[] = []
  // A turn's answer is its last message with text: Share sits under it, once the turn is done.
  const answers = new Set<number>()
  let last: number | null = null
  for (const m of messages) {
    if (m.role === 'user') {
      // (One it read halfway: what it wrote before that was no answer yet.)
      if (m.meta?.kind === 'steer') continue
      if (last !== null) answers.add(last)
      last = null
    } else if (m.role === 'assistant' && m.content.trim()) last = m.id
  }
  if (last !== null && !answering) answers.add(last)
  let day = ''
  const newDay = (at: number) => {
    if (!days || dayKey(at) === day) return
    day = dayKey(at)
    out.push(<DaySeparator key={`day-${day}`} at={at} />)
  }
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i]
    if (m.role !== 'tool') newDay(m.createdAt)
    if (m.id === newFrom) out.push(<NewLine key="new-line" />)
    const change = switches.get(m.id)
    if (change) out.push(<ModelDivider key={`model-${m.id}`} change={change} models={models} />)
    if (m.role === 'user') {
      out.push(
        <div key={m.id} className="agt-user-wrap agt-act-host" data-msg={m.id}>
          <div className="agt-user">
            {m.voice?.spoken && <SpokenMark />}
            {m.content && (
              <div className="zed-preview agt-user-text">
                <MarkdownPreview text={m.content} breaks />
              </div>
            )}
            {!!m.attachments?.length && <AttachedFiles files={m.attachments} pictureOf={threadId ? sentPicture(threadId, m) : () => null} pagesOf={threadId ? sentPages(threadId, m) : () => []} sent />}
          </div>
          {row(m, 'Your message', [
            ...(imagesOn && threadId ? (m.attachments ?? []).flatMap((f, i) => f.kind === 'image' ? [{ label: `Edit image: ${f.name}`, disabled: answering, onSelect: () => onEditImage(f.name, `attachment:${m.id}:${i}`) },
              { label: `Edit selected area: ${f.name}`, disabled: answering, onSelect: () => setMaskSource({ id: `attachment:${m.id}:${i}`, name: f.name, url: `/api/agents/threads/${threadId}/messages/${m.id}/attachments/${i}` }) }] : []) : []),
            ...(m.content ? [{ label: 'Copy', hint: 'Copy the message', onSelect: () => copy(m.content) }] : []),
            { label: 'Edit & resend…', hint: 'Take the thread back to this message and edit it to send again', onSelect: () => onRewind(m, true) },
            { label: 'Rewind to here…', hint: 'Remove this message and everything after it; it goes back into the message box', onSelect: () => onRewind(m, false) },
          ])}
        </div>,
      )
      continue
    }
    if (m.role === 'tool') continue // drawn with the call that asked for it
    if (m.role === 'compact') {
      out.push(m.compact?.fresh ? <CompactDivider key={m.id} m={m} onOpenThread={onOpenThread} /> : <div key={m.id} className="agt-act-host" data-msg={m.id}><CompactDivider m={m} />{row(m, 'Summary', [{ label: 'Copy summary', onSelect: () => copy(m.content) }])}</div>)
      continue
    }
    if (m.role === 'cleared') {
      out.push(<ClearedLine key={m.id} m={m} />)
      continue
    }
    // A task that continues this thread: one block per run that reported, one muted line for its quiet runs.
    if (m.role === 'report' && m.meta?.kind === 'checkin') {
      out.push(<CheckinMessage key={m.id} m={m} onOpenThread={onOpenThread} onOpenRun={onOpenRun} actions={row(m, 'Morning check-in', [{ label: 'Copy', onSelect: () => copy(m.content) }])} />)
      continue
    }
    if (m.role === 'report' && m.meta?.kind === 'taskQuiet') {
      out.push(<TaskQuietLine key={m.id} m={m} onOpenRun={onOpenRun} />)
      continue
    }
    if (m.role === 'report' && m.meta?.kind === 'taskRun') {
      out.push(<TaskRunBlock key={m.id} m={m} onOpenRun={onOpenRun} actions={row(m, 'Task run', [{ label: 'Copy report', onSelect: () => copy(m.content) }])} />)
      continue
    }
    // A finished subagent's overview and answer: data from another agent, never this agent's own words.
    if (m.role === 'subagent') {
      out.push(<SubagentResult key={m.id} m={m} actions={row(m, 'Subagent result', [{ label: 'Copy', onSelect: () => copy(m.content) }])} />)
      continue
    }
    // In a subagent's own work (opened as a thread): what its parent agent wrote to it.
    if (m.role === 'agent') {
      out.push(<ParentMessage key={m.id} m={m} />)
      continue
    }
    // A background task's report: its own card, never the agent's answer (the model reads it as quoted data).
    if (m.role === 'report') {
      out.push(
        <div key={m.id} className="agt-act-host agt-task-report-msg" data-msg={m.id} role="note" aria-label="Task report">
          <p className="agt-task-report-head">
            <Icon name="tasks" size={13} /> Task report <span className="muted">· from a background task, in Agents → Tasks</span>
          </p>
          <article className="zed-preview agt-answer">
            <MarkdownPreview text={m.content} />
          </article>
          {row(m, 'Task report', [{ label: 'Copy report', onSelect: () => copy(m.content) }])}
        </div>,
      )
      continue
    }
    const calls = m.toolCalls ?? []
    const results = messages.slice(i + 1, i + 1 + calls.length).filter((r) => r.role === 'tool')
    out.push(
      <Fragment key={m.id}>
        {m.thinking && (
          <div data-msg={m.id}>
            <Thinking text={m.thinking} words={m.cut?.words} whole={wholeThoughts(threadId, m)} />
          </div>
        )}
        {m.content.trim() && (
          <div className="agt-answer-wrap agt-act-host" data-msg={m.id}>
            <article className="zed-preview agt-answer">
              <MarkdownPreview text={m.content} money />
            </article>
            <HeardMark m={m} />
            {row(m, 'Answer', [{ label: 'Copy answer', onSelect: () => copy(m.content) }], [...(answers.has(m.id) ? [<button key="share" type="button" className={ACTION} onClick={() => onShare(m)} title="Share this answer and the message it answers as a link">Share</button>] : []), retryButton(m.id)])}
          </div>
        )}
        {!m.content.trim() && !calls.length && <div className="agt-act-host" data-msg={m.id}>{row(m, 'Message')}</div>}
        {calls.map((c, j) => {
          const wait = approvals.find((a) => a.messageId === m.id && a.index === j)
          if (wait?.kind === 'question' && wait.form) return <QuestionForm key={wait.callId} form={wait.form} onAnswer={(answers) => onAnswer(wait.callId, answers)} />
          if (c.name === 'ask_user' && results[j]) return <div key={j} className="agt-act-host" data-tool={`${m.id}:${j}`}><AnsweredForm tag={`${m.id}:${j}`} call={c} result={results[j].content} />{row(results[j], 'Answered question')}</div>
          const image = c.name === 'generate_image' ? generatedImage(results[j]?.content) : null
          if (image || c.name !== 'gpt_image' && wait?.kind === 'image' && wait.width && wait.height) return (
            <div key={j} className="agt-act-host" data-tool={`${m.id}:${j}`}>
              <ImageCard inpaint={image && imagesOn && threadId ? { threadId, disabled: answering, onSubmit: onInpaint } : undefined} refine={image && imagesOn && threadId ? { threadId, disabled: answering, onSubmit: onRefine } : undefined} operation={c.arguments?.operation === 'remove' ? 'remove' : c.arguments?.operation === 'inpaint' ? 'inpaint' : c.arguments?.operation === 'upscale' ? 'upscale' : c.arguments?.operation === 'refine' ? 'refine' : 'generate'} upscale={image && imagesOn ? { disabled: answering, onSubmit: onUpscale } : undefined} retry={results[j] ? retryButton(results[j].id) : null} image={image ?? undefined} width={image?.width ?? wait!.width!} height={image?.height ?? wait!.height!} pending={!image} progress={wait?.progress} edit={image && imagesOn ? { disabled: answering, onClick: () => onEditImage(image.name, image.id) } : undefined} more={actions(results[j] ?? m, true)}
                again={image ? { disabled: answering || !imagesOn || !image.settings, hint: !image.settings ? 'This image has no recorded generation settings' : !imagesOn ? 'Turn on Images in Tools first' : answering ? 'Wait for this thread to finish' : image.settings?.operation === 'upscale' ? 'Repeat the upscale from its original source and recorded settings' : image.settings?.operation === 'refine' ? 'Refine the original source again with a fresh seed' : 'Draw this image again with the same prompt and settings', onClick: () => onAgain(image.id) } : undefined} />
            </div>
          )
          // Masks the agent made or listed show as tinted pictures, each with Edit mask.
          const masks = (c.name === 'make_image_mask' || c.name === 'list_image_masks') && results[j] ? agentMasks(results[j].content) : []
          return <div key={j} className="agt-act-host" data-tool={`${m.id}:${j}`}><ToolCard tag={`${m.id}:${j}`} whole={wholeCall(threadId, m, j, results[j])} call={c} result={results[j]?.content} checked={results[j]?.checked} meta={results[j]?.meta} pending={!results[j] && answering} inTerminal={wait?.kind === 'client'} summary={wait?.summary} check={wait?.check} mailAlways={mailAlways} paste={paste} onOpenArtifact={onOpenArtifact} onOpenArtifactFull={onOpenArtifactFull} approval={wait?.kind === 'approval' ? (allow, extra) => onDecide(wait.callId, allow, extra) : undefined} />{masks.length > 0 && <MaskCards masks={masks} threadId={imagesOn ? threadId : null} disabled={answering} onSaved={onMaskSaved} />}{c.name === 'gpt_image' && !results[j] && wait?.gpt && threadId && wait.width && wait.height && <GptImageDrawing threadId={threadId} callId={wait.callId} width={wait.width} height={wait.height} drawing={wait.gpt} infographic={c.arguments?.mode === 'infographic'} />}{(c.name === 'plan_video' || c.name === 'render_video') && results[j] && <VideoStudioLink result={results[j].content} />}{c.name === 'gpt_image' && results[j] && <GptImageResult threadId={threadId} result={results[j]} onEdit={onEditPicture && !answering ? onEditPicture : undefined} />}{c.name !== 'gpt_image' && results[j] && <ToolPictures threadId={threadId} result={results[j]} />}{results[j] && row(results[j], 'Tool', [{ label: 'Copy the result', onSelect: () => copy(results[j].content) }])}</div>
        })}
      </Fragment>,
    )
  }
  if (pending) newDay(Date.now())
  if (pending) out.push(
    <div key={pending.id} className="agt-user-wrap" data-pending="">
      <div className="agt-user">
        {pending.content && (
          <div className="zed-preview agt-user-text">
            <MarkdownPreview text={pending.content} breaks />
          </div>
        )}
        {!!pending.files.length && <AttachedFiles files={pending.files} pictureOf={(f) => (f.kind === 'image' ? memoryPicture(f as Attachment) : null)} sent />}
      </div>
    </div>,
  )
  return <>{out}{maskSource && threadId && <InpaintDialog image={maskSource} threadId={threadId} disabled={answering} onClose={() => setMaskSource(null)} onInpaint={input => { setMaskSource(null); onInpaint(input) }} />}</>
}

/** Under plan_video and render_video: the project, opened in the Video Studio. */
function VideoStudioLink({ result }: { result: string }) {
  const wm = useWM()
  let project = ''
  try {
    const r = JSON.parse(result) as { project_id?: unknown }
    if (typeof r.project_id === 'string' && /^[0-9a-f-]{36}$/.test(r.project_id)) project = r.project_id
  } catch {
    /* not JSON: an error text */
  }
  if (!project) return null
  return (
    <div className="agt-video-link">
      <button type="button" className="btn btn-small" onClick={() => wm.open('videostudio', { project, t: String(Date.now()) })}>
        {leaveLabel('Open in Video Studio')}
      </button>
    </div>
  )
}

/**
 * Where the thread was compacted: a divider across the conversation saying how, which opens to the
 * summary the agent works from since. The messages above it stay as they were.
 */
function CompactDivider({ m, onOpenThread }: { m: AgentMessage; onOpenThread?: (id: string) => void }) {
  const c = m.compact
  // Start fresh: no summary to open, only where the context begins again.
  if (c?.fresh)
    return (
      <div className="agt-compact agt-fresh" data-msg={m.id} role={c.moved ? 'note' : 'separator'} aria-label={c.moved ? undefined : 'Started fresh: what is above stays to read, and is no longer in mind'} title={c.moved ? 'The conversation before this had bank data in it' : 'What is above stays here to read; it is no longer in mind'}>
        <span className="agt-compact-label">
          Started fresh
          {c.moved && (
            <>
              {' · '}
              <button type="button" className="agt-fresh-moved" onClick={() => onOpenThread?.(c.moved!)}>
                Earlier conversation is in Archived
              </button>
            </>
          )}
        </span>
      </div>
    )
  return (
    <details className="agt-compact" data-msg={m.id}>
      <summary>
        <span className="agt-compact-label">
          {compactionText(c)}
          {c?.instructions && <span className="muted"> · {c.instructions}</span>}
        </span>
        <span className="agt-compact-more muted">Summary</span>
      </summary>
      <div className="agt-compact-body">
        <p className="muted">
          From here on the agent works from this summary instead of the {c ? `${c.messages} ${c.messages === 1 ? 'message' : 'messages'}` : 'messages'} {c?.kept ? 'it stands for' : 'above it'}
          {c ? ` (about ${tokenCount(c.before)} tokens down to ${tokenCount(c.after)})` : ''}. {keptText(c) ? `It kept ${keptText(c)}. ` : ''}Everything stays here for you to read{c && 'keep' in c ? ', and the agent can look it up again' : ''}.
        </p>
        <article className="zed-preview agt-answer">
          <MarkdownPreview text={m.content} money />
        </article>
      </div>
    </details>
  )
}

/** Where old tool output was cleared: one quiet line, which opens to what that means. */
export function ClearedLine({ m }: { m: AgentMessage }) {
  const c = m.meta?.kind === 'cleared' ? m.meta : null
  return (
    <details className="agt-compact agt-cleared" data-msg={m.id}>
      <summary>
        <span className="agt-compact-label">{clearedText(m)}</span>
      </summary>
      <div className="agt-compact-body">
        <p className="muted">
          The context was nearly full, so {c ? `${c.results} older tool ${c.results === 1 ? 'result' : 'results'}` : 'older tool results'} above {c?.results === 1 ? 'goes' : 'go'} to the agent as a short note each from here on. The conversation itself is untouched. Everything stays here for you to read, and the agent can look it up again.
        </p>
      </div>
    </details>
  )
}

/** The model's thoughts: one small grey line to tap, showing the latest thought while it thinks. */
function Thinking({ text: said, live = false, words: count, whole = null }: { text: string; live?: boolean; /** How many words it has, when it came short, and where the rest is */ words?: number; whole?: (() => Promise<string>) | null }) {
  const all = useWholeText(whole)
  const text = all.got ?? said
  const words = count ?? text.trim().split(/\s+/).length
  const latest = live ? text.trim().split('\n').filter(Boolean).pop()?.slice(-140) : null
  return (
    <details className={`agt-think ${live ? 'is-live' : ''}`} onToggle={(e) => e.currentTarget.open && all.read()}>
      <summary>
        <span className="agt-think-chevron" aria-hidden>
          ›
        </span>
        {live ? 'Thinking…' : `Thoughts · ${words} ${words === 1 ? 'word' : 'words'}`}
        {latest && <span className="agt-think-latest"> {latest}</span>}
      </summary>
      <WholeText of={all}>
        <p>{text.trim()}</p>
      </WholeText>
    </details>
  )
}

/** The reply as it comes; `waiting` (the line saying what goes on) under it while nothing is, or once it writes a call. */
function LiveReply({ live, writing, waiting }: { live: Live; writing: WritingNow; waiting: ReactNode }) {
  const calling = !!useWriting(writing)
  return (
    <>
      {live.thinking && <Thinking text={live.thinking} live={!live.content && !calling} />}
      {live.content && (
        <article className="zed-preview agt-answer">
          <MarkdownPreview text={live.content} money />
        </article>
      )}
      {(calling || (!live.content && !live.thinking)) && waiting}
    </>
  )
}

const FENCE = /^\s*```/
/** Whether the caret is inside a code block that was opened above it. */
const inCodeBlock = (el: HTMLTextAreaElement) => el.value.slice(0, el.selectionStart).split('\n').slice(0, -1).filter((l) => FENCE.test(l)).length % 2 === 1
/**
 * Enter in the message box while writing a code block: on a line that opens one (``` or ```lang)
 * it adds the closing ``` and puts the cursor between the two; inside a block it is a new line.
 * Answers false when Enter should send. Typed with insertText, so Ctrl+Z takes it back.
 */
function codeBlockEnter(el: HTMLTextAreaElement): boolean {
  const pos = el.selectionStart
  const line = el.value.slice(0, pos).split('\n').at(-1)!
  const open = inCodeBlock(el)
  const insert = (text: string, cursorBack = 0) => {
    if (!document.execCommand('insertText', false, text)) el.setRangeText(text, el.selectionStart, el.selectionEnd, 'end')
    if (cursorBack) el.setSelectionRange(el.selectionStart - cursorBack, el.selectionStart - cursorBack)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  }
  if (!open && /^\s*```[\w+#.-]*\s*$/.test(line) && el.selectionEnd === pos) {
    // The rest of the line goes inside; a block that is closed further down already is left alone.
    const after = el.value.slice(pos).split('\n').slice(1)
    if (after.some((l) => FENCE.test(l))) insert('\n')
    else insert('\n\n```', 4)
    return true
  }
  if (open) {
    insert('\n')
    return true
  }
  return false
}

type SearchHit = { title: string; url: string; snippet?: string }
/** An event as calendar_list_events gives it to the model (server/agentCalendar.ts). */
type CalendarHit = { id?: string; title: string; when: string; calendar: string }
/** A conversation as mail_search gives it to the model (server/agentMail.ts). */
type MailHit = { message_id?: string; subject: string; from: string; date: string }

/** The diff on an artifact_git_commit card. */
const CommitDiff = lazy(() => import('./ArtifactDiff').then((m) => ({ default: m.CommitDiff })))

/** One tool call: what it did in a line, and when opened, what it was given and what came back. */
function ToolCard({ tag, whole, call: shortCall, result: shortResult, checked, meta, pending, approval, inTerminal, summary, check, mailAlways, paste, onOpenArtifact, onOpenArtifactFull }: { /** The step in full, when it came short: read when the card is opened */ whole: (() => Promise<WholeCall>) | null; /** Where pasted page text goes, for a web read that failed */ paste?: PastePage; /** Mail reads are always allowed already */ mailAlways?: boolean; tag: string; call: ToolCall; result?: string; /** Why it ran without asking (a checked web read) */ checked?: string; /** What its result keeps: the names a plugin call was about */ meta?: MessageMeta; pending: boolean; approval?: (allow: boolean, extra?: Parameters<typeof answerApproval>[3]) => void; inTerminal?: boolean; summary?: CallSummary; /** What Auto's check said about a web read it would not clear */ check?: string; /** Shows an artifact beside the chat (absent where ToolCard is shown without one) */ onOpenArtifact?: (id: string) => void; onOpenArtifactFull?: (id: string) => void }) {
  const all = useWholeCall(whole)
  /** Opened at least once: a closed card's general view is not worked out. */
  const [opened, setOpened] = useState(false)
  const call = all.got?.call ?? shortCall
  const result = all.got ? all.got.result : shortResult
  let parsed: unknown = null
  try {
    parsed = result ? JSON.parse(result) : null
  } catch {
    parsed = result
  }
  const python = call.name === 'python_run' ? pythonAnswer(parsed) : null
  const pythonFailed = python ? pythonFailure(python) : ''
  const failed = !!pythonFailed || (!!parsed && typeof parsed === 'object' && !Array.isArray(parsed) && 'error' in parsed)
  // A finished successful artifact step's saved id, to show its card under the step.
  // artifact_view's screenshots: their sizes, said on the step.
  const viewed = call.name === 'artifact_view' && parsed && typeof parsed === 'object' && Array.isArray((parsed as { screenshots?: unknown }).screenshots) ? (parsed as { screenshots: { size?: unknown }[] }).screenshots.flatMap((s) => (typeof s?.size === 'string' ? [s.size] : [])) : []
  // seafile_read of a PDF: which of its pages were read.
  const pdfRead = call.name === 'seafile_read' && parsed && typeof parsed === 'object' ? (parsed as { pdf?: { pages?: unknown; read?: unknown } }).pdf : undefined
  const artifactId = (call.name === 'artifact_create' || call.name === 'artifact_update') && !pending && parsed && typeof parsed === 'object' && !Array.isArray(parsed) && !('error' in parsed) && typeof (parsed as { id?: unknown }).id === 'string' && /^[0-9a-f]{16}$/.test((parsed as { id: string }).id) ? (parsed as { id: string }).id : python?.artifact && /^[0-9a-f]{16}$/.test(python.artifact.id) ? python.artifact.id : ''
  const readFailed = !!failedWebRead(call, result)
  const helper = subagentOfStep(call.name, result)
  const step = call.name === 'python_run' ? pythonStep(call) : null
  const hits = call.name === 'web_search' && Array.isArray(parsed) ? (parsed as SearchHit[]) : null
  const events = call.name === 'calendar_list_events' && parsed && typeof parsed === 'object' && Array.isArray((parsed as { events?: unknown }).events) ? (parsed as { events: CalendarHit[]; more?: number }) : null
  // find_image's pictures, kept on this server (server/findImage.ts): only ids of that shape are shown.
  const found = call.name === 'find_image' && parsed && typeof parsed === 'object' && Array.isArray((parsed as { images?: unknown }).images) ? (parsed as { images: { reference?: string; title?: string; site?: string; page?: string }[] }).images.filter((i) => /^image:w[0-9a-f]{24}$/.test(i.reference ?? '')) : null
  const photos = call.name === 'photos_search' && parsed && typeof parsed === 'object' && Array.isArray((parsed as { photos?: unknown }).photos) ? (parsed as { photos: unknown[] }).photos.length : null
  const mails = call.name === 'mail_search' && parsed && typeof parsed === 'object' && Array.isArray((parsed as { results?: unknown }).results) ? (parsed as { results: { account: string; conversations?: MailHit[] }[] }).results.flatMap((r) => r.conversations ?? []) : null
  if (approval)
    return (
      <div className="agt-tool is-asking" role="group" aria-label="Allow this change?" data-tool={tag}>
        <p className="agt-ask-title">
          <span className="agt-tool-icon" aria-hidden>
            ?
          </span>
          <span className="agt-tool-label">{summary?.title ?? askLabel(call)}</span>
        </p>
        {summary?.image && /^\/api\/agents\/(?:images\/[0-9a-f-]{36}|threads\/[0-9a-f-]{36}\/messages\/[0-9]+\/attachments\/[0-9])$/.test(summary.image.url) && <Thumbnails pictures={[{ name: summary.image.name, src: summary.image.url, source: 'Image-to-image source', size: summary.image.size, preview: true }]} />}
        {summary?.about && <AboutCall summary={summary} />}
        {summary && !summary.about && (
          <dl className="agt-answers agt-ask-summary">
            {summary.rows.map(([label, value], i) => (
              <div key={i}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        )}
        {summary?.commit && (
          <Suspense fallback={<p className="muted agt-ask-why">Loading the changes…</p>}>
            <CommitDiff review={summary.commit} />
          </Suspense>
        )}
        {summary?.body !== undefined && !summary.commit && !summary.about && <pre className="agt-tool-body agt-ask-mail">{summary.body || '(no text)'}</pre>}
        {call.name.startsWith('mail_') && (
          <p className="muted agt-ask-why">{MAIL_READ_TOOLS.has(call.name) ? 'Mail asks you first, in every mode: what it reads is private. You can let it search and read mail in this thread for 15 minutes, or always; sending and changes still ask.' : 'Mail always asks you first, in every mode: what it reads and sends is private.'}</p>
        )}
        {call.name === 'generate_image' && !summary && <pre className="agt-tool-body">{JSON.stringify(call.arguments, null, 2)}</pre>}
        {call.name === 'seafile_write' && typeof call.arguments.content === 'string' && <pre className="agt-tool-body">{call.arguments.content.slice(0, 4000)}</pre>}
        {call.name === 'update_note' && typeof call.arguments.text === 'string' && <pre className="agt-tool-body">{call.arguments.text.slice(0, 4000)}</pre>}
        {call.name === 'web_fetch' && typeof call.arguments.url === 'string' && (
          <>
            <p className="muted agt-ask-why">This address did not come from your messages, a search result or a page it read. Allow it only if it looks right: an address can carry what the agent knows to someone else's site.</p>
            <pre className="agt-tool-body agt-ask-url">{call.arguments.url.slice(0, 2000)}</pre>
            {check && <p className="muted agt-ask-why agt-ask-check">{check}</p>}
          </>
        )}
        {/* A call that only asks because of what is in the thread: everything it would send along. */}
        {check && call.name !== 'web_fetch' && (
          <>
            <p className="muted agt-ask-why agt-ask-check">{check}</p>
            {!summary && call.name !== 'terminal' && <pre className="agt-tool-body agt-ask-url">{JSON.stringify(call.arguments, null, 2).slice(0, 6000)}</pre>}
          </>
        )}
        {summary?.trust && <TrustHint server={summary.trust} />}
        <ApprovalPreview call={call} />
        {(call.name === 'create_task' || call.name === 'update_task') && !!summary?.spec && <TaskCardEdit spec={summary.spec as TaskSpec} decide={approval} />}
        <ApprovalActions call={call} decide={approval} mailAlways={mailAlways} plugin={summary?.plugin} careful={summary?.about?.warn} />
      </div>
    )
  return (
    <>
    <details className={`agt-tool ${failed ? 'is-failed' : ''}`} data-tool={tag} open={readFailed || undefined} onToggle={(e) => e.target === e.currentTarget && e.currentTarget.open && (setOpened(true), all.read())}>
      <summary>
        <span className="agt-tool-icon" aria-hidden>
          {pending ? '◌' : failed ? '✕' : '✓'}
        </span>
        <span className="agt-tool-label" title={call.name === 'web_fetch' && typeof call.arguments?.url === 'string' ? call.arguments.url : isPluginTool(call.name) ? call.name : undefined}>{step?.python ? step.label : pending ? toolNow(call) : toolLabel(call, result)}</span>
        <StepNames meta={meta} />
        {step?.python && <span className="muted"> · Python</span>}
        {inTerminal && <span className="muted"> · running…</span>}
        {helper && <OpenSubagentButton id={helper.id} name={helper.name} />}
        {checked && (
          <span className="muted agt-tool-checked" title={checked}>
            {' '}
            · {checked}
          </span>
        )}
        {hits && <span className="muted"> · {hits.length} results</span>}
        {pythonFailed && <span className="t-red"> · {pythonFailed}</span>}
        {python && pythonStatus(python) && <span className="muted"> · {pythonStatus(python)}</span>}
        {viewed.length > 0 && <span className="muted"> · {[...new Set(viewed)].join('; ')}</span>}
        {typeof pdfRead?.pages === 'number' && <span className="muted"> · {pdfRead.pages === 1 ? '1 page' : `pages ${String(pdfRead.read)} of ${pdfRead.pages}`}</span>}
        {found && <span className="muted"> · {found.length} {found.length === 1 ? 'picture' : 'pictures'}</span>}
        {photos !== null && <span className="muted"> · {photos} {photos === 1 ? 'photo' : 'photos'}</span>}
        {events && (
          <span className="muted">
            {' '}
            · {events.events.length + (events.more ?? 0)} {events.events.length + (events.more ?? 0) === 1 ? 'event' : 'events'}
          </span>
        )}
        {mails && (
          <span className="muted">
            {' '}
            · {mails.length} {mails.length === 1 ? 'conversation' : 'conversations'}
          </span>
        )}
        {failed && !python && <span className="t-red"> · {readFailed ? READ_FAILED : String((parsed as { error: unknown }).error)}</span>}
      </summary>
      <WholeText of={all}>
      {readFailed ? (
        <WebFetchRecovery call={call} result={result} paste={paste} />
      ) : hits ? (
        <ul className="agt-hits">
          {hits.map((h) => (
            <li key={h.url}>
              {/* Results come from a search provider: only web links are links. */}
              {/^https?:\/\//i.test(h.url) ? (
                <a href={h.url} target="_blank" rel="noopener noreferrer">
                  {h.title || h.url}
                </a>
              ) : (
                <span>{h.title || h.url}</span>
              )}
              <span className="muted"> {h.url.replace(/^https?:\/\/(www\.)?/, '').split('/')[0]}</span>
            </li>
          ))}
        </ul>
      ) : found?.length ? (
        <ul className="agt-hits agt-found">
          {found.map((f) => (
            <li key={f.reference}>
              <img src={previewUrl(`/api/agents/images/${f.reference!.slice(6)}`)} alt={f.title ?? ''} width={48} height={48} loading="lazy" draggable={false} />
              {f.page && /^https?:\/\//i.test(f.page) ? (
                <a href={f.page} target="_blank" rel="noopener noreferrer">
                  {f.title || f.site || f.page}
                </a>
              ) : (
                <span>{f.title || f.site}</span>
              )}
              {f.site && <span className="muted"> {f.site}</span>}
            </li>
          ))}
        </ul>
      ) : mails?.length ? (
        <ul className="agt-hits">
          {mails.map((m, i) => (
            <li key={m.message_id ?? i}>
              <span>{m.subject || '(no subject)'}</span>
              <span className="muted">
                {' '}
                {m.from} · {m.date}
              </span>
            </li>
          ))}
        </ul>
      ) : events?.events.length ? (
        <ul className="agt-hits">
          {events.events.map((e, i) => (
            <li key={e.id ?? i}>
              <span>{e.title}</span>
              <span className="muted">
                {' '}
                {e.when} · {e.calendar}
              </span>
            </li>
          ))}
          {!!events.more && <li className="muted">and {events.more} more</li>}
        </ul>
      ) : call.name === 'python_run' && (python || !result) ? (
        <PythonResult code={typeof call.arguments?.code === 'string' ? call.arguments.code : ''} r={python} pending={pending} />
      ) : call.name === 'terminal' && parsed && typeof parsed === 'object' && typeof (parsed as { stdout?: unknown }).stdout === 'string' ? (
        <TerminalResult call={call} r={parsed as TerminalAnswer} />
      ) : (
        opened && <ToolCallView call={call} result={result || undefined} none={pending ? 'Running…' : 'No result (the turn stopped).'} errorSaid />
      )}
      </WholeText>
    </details>
    {python && <PythonFiles r={python} />}
    {artifactId && onOpenArtifact && <AgentsArtifactCard id={artifactId} onOpen={onOpenArtifact} onOpenFull={onOpenArtifactFull} />}
    </>
  )
}

type TerminalAnswer = { exit_code: number; stdout: string; stderr: string; duration_ms?: number; truncated?: { stdout: number; stderr: number }; terminated?: string | null }
const STOPPED: Record<string, string> = { timeout: 'stopped: out of time', cancelled: 'stopped: cancelled', steps: 'stopped: too many steps', output: 'stopped: too much output', memory: 'stopped: too much memory' }

/** What a terminal call answered: the command, stdout and stderr apart, how it ended. */
function TerminalResult({ call, r }: { call: ToolCall; r: TerminalAnswer }) {
  const cut = (r.truncated?.stdout ?? 0) + (r.truncated?.stderr ?? 0)
  return (
    <>
      <pre className="agt-tool-body">{`$ ${String(call.arguments?.command ?? '').slice(0, 2000)}${r.stdout ? `\n${r.stdout.slice(0, 6000)}` : ''}`}</pre>
      {r.stderr && <pre className="agt-tool-body t-red">{r.stderr.slice(0, 4000)}</pre>}
      <p className="muted agt-ask-why">
        exit {r.exit_code}
        {r.duration_ms !== undefined && ` · ${r.duration_ms < 1000 ? `${r.duration_ms} ms` : `${(r.duration_ms / 1000).toFixed(1)} s`}`}
        {r.terminated && ` · ${STOPPED[r.terminated] ?? r.terminated}`}
        {cut > 0 && ` · ${cut} characters cut`}
      </p>
    </>
  )
}

/** A background task the agent wants to make or change: open it in the task editor, and allow it as changed there. */
function TaskCardEdit({ spec, decide }: { spec: TaskSpec; decide: (allow: boolean, extra?: Parameters<typeof answerApproval>[3]) => void }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <p className="muted agt-ask-why">Tasks run on their own later, with what the policy above lets them do. This always asks you first, in every mode.</p>
      <div className="agt-ask-actions">
        <button className="btn btn-small" onClick={() => setOpen(true)}>
          Change before allowing…
        </button>
      </div>
      {open && <TaskEditDialog spec={spec} onCancel={() => setOpen(false)} onDone={(edit) => (setOpen(false), decide(true, { edit }))} />}
    </>
  )
}

/** The effort pill's word in a narrow message box ("Medium" → "Med"); the others are short already. */
const EFFORT_SHORT: Partial<Record<Effort, string>> = { minimal: 'Min', medium: 'Med', xhigh: 'XHi' }
const PERMISSION_LABEL: Record<Permission, string> = { default: 'Ask first', auto: 'Auto', acceptEdits: 'Edits allowed', plan: 'Plan', bypass: 'Bypass' }
const PERMISSION_HELP: Record<Permission, string> = {
  default: 'Each change, and each web address it made up, waits for you to allow it',
  auto: 'Web addresses it made up are checked for you (rules, then the safety check model); changes still ask',
  acceptEdits: 'File edits in the work folder go through, and so do terminal commands that only write there; deleting, the network and web reads (checked like Auto) still ask',
  plan: 'Read only: it looks around, then shows you a plan to approve',
  bypass: 'Nothing asks: edits, deletes, commands and web reads all run. Calendar changes, mail, and AGENTS.md, CLAUDE.md, .agents/ and .claude/ still ask',
}
const FILE_EDITS = new Set(['write_file', 'edit_file', 'multi_edit', 'make_dir', 'move_path'])

/** What a change looks like: a diff for an edit, the text for a write, the command, the plan. */
function ApprovalPreview({ call }: { call: ToolCall }) {
  const a = call.arguments ?? {}
  if (call.name === 'edit_file' || call.name === 'multi_edit') {
    const edits = call.name === 'multi_edit' && Array.isArray(a.edits) ? (a.edits as Record<string, unknown>[]) : [a]
    return (
      <pre className="agt-tool-body agt-diff">
        {edits.flatMap((e, k) => [
          ...(k ? [<span key={`s${k}`} className="muted">⋯{'\n'}</span>] : []),
          ...diffLines(String(e.old_string ?? ''), String(e.new_string ?? '')).map((d, i) => (
            <span key={`${k}-${i}`} className={d.kind === '-' ? 't-red' : d.kind === '+' ? 't-green' : 'muted'}>
              {`${d.kind} ${d.text}\n`}
            </span>
          )),
        ])}
      </pre>
    )
  }
  if (call.name === 'write_file' && typeof a.content === 'string') return <pre className="agt-tool-body">{a.content.slice(0, 6000)}</pre>
  if (call.name === 'terminal' && typeof a.command === 'string')
    return (
      <>
        <pre className="agt-tool-body agt-ask-command">{a.command.slice(0, 4000)}</pre>
        {typeof a.description === 'string' && <p className="muted agt-ask-why">{a.description}</p>}
      </>
    )
  if (call.name === 'exit_plan_mode' && typeof a.plan === 'string')
    return (
      <article className="zed-preview agt-answer agt-plan-card">
        <MarkdownPreview text={a.plan} />
      </article>
    )
  return null
}

/** Allow, allow from now on, or decline (with what to do instead), by what is asked. `mailAlways`: mail reads are always allowed already. */
function ApprovalActions({ call, decide, mailAlways, plugin: pluginTool, careful }: { /** It can't be told what this changes: Decline comes first, as the main one */ careful?: boolean; call: ToolCall; decide: (allow: boolean, extra?: Parameters<typeof answerApproval>[3]) => void; mailAlways?: boolean; /** A plugin call's tool, when it can be allowed from this card */ plugin?: CallSummary['plugin'] }) {
  const [feedback, setFeedback] = useState('')
  const plan = call.name === 'exit_plan_mode'
  const decline = (
    <button className={`btn btn-small ${careful ? 'btn-primary' : ''}`} onClick={() => decide(false, feedback.trim() ? { feedback: feedback.trim() } : {})}>
      {plan ? 'Keep planning' : 'Decline'}
    </button>
  )
  return (
    <>
      <div className="agt-ask-actions">
        {careful && decline}
        {plan ? (
          <>
            <button className="btn btn-small btn-primary" onClick={() => decide(true, { mode: 'acceptEdits' })}>
              Start, edits allowed
            </button>
            <button className="btn btn-small" onClick={() => decide(true, { mode: 'auto' })} title="Goes on in Auto: each edit asks, web addresses it makes up are checked for you">
              Start, ask for each edit
            </button>
          </>
        ) : (
          <>
            <button className={`btn btn-small ${careful ? '' : 'btn-primary'}`} onClick={() => decide(true)}>
              Allow
            </button>
            {FILE_EDITS.has(call.name) && (
              <button className="btn btn-small" onClick={() => decide(true, { always: 'edits' })} title="File edits in the work folder go through from now on">
                Allow all edits
              </button>
            )}
            {call.name === 'web_fetch' && typeof call.arguments?.url === 'string' && siteOf(call.arguments.url) && (
              <button className="btn btn-small" onClick={() => decide(true, { always: 'domain' })} title={`Reads on ${siteOf(call.arguments.url)} go through without asking from now on, in all your threads (${settingsWhere('Permissions')})`}>
                Allow {siteOf(call.arguments.url)}
              </button>
            )}
            {pluginTool && <AllowPluginFor tool={pluginTool} decide={decide} />}
            {MAIL_READ_TOOLS.has(call.name) && !mailAlways && (
              <button className="btn btn-small" onClick={() => decide(true, { always: 'mail_reads' })} title="Searches and reads of your mail run without asking in this thread for 15 minutes. Drafts, sends and changes still ask every time.">
                Allow mail reads for 15 min
              </button>
            )}
            {call.name === 'terminal' && typeof call.arguments?.command === 'string' && rememberableCommands(call.arguments.command) && (
              <button className="btn btn-small" onClick={() => decide(true, { always: 'command' })} title="Commands like this one run without asking in this thread">
                Always allow this command
              </button>
            )}
          </>
        )}
        {!careful && decline}
        {MAIL_READ_TOOLS.has(call.name) && !mailAlways && (
          <button className="btn btn-small btn-ghost agt-ask-quiet" onClick={() => (decide(true, { always: 'mail_reads_always' }), window.dispatchEvent(new CustomEvent(MAIL_READS_EVENT, { detail: 'always' })))} title="Searches and reads of your mail run without asking from now on, in every thread and mode (change it in Settings → Agents → Permissions). Drafts, sends and changes still ask every time.">
            Always allow mail reads
          </button>
        )}
        {pluginTool && <AllowPluginAlways tool={pluginTool} decide={decide} />}
      </div>
      <input
        className="agt-ask-feedback"
        value={feedback}
        onChange={(e) => setFeedback(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && feedback.trim()) decide(false, { feedback: feedback.trim() })
        }}
        placeholder={plan ? 'What should change in the plan? (Enter sends)' : 'Or tell it what to do instead (Enter sends)'}
        aria-label="What to do instead"
      />
    </>
  )
}

// --- right-click menus ------------------------------------------------------------------------

const copy = (text: string) => void navigator.clipboard?.writeText(text).catch(() => {})
/** Copies text that has to be read first; the clipboard gets the promise of it, or Safari no longer counts it as your click. */
function copyLater(text: Promise<string>) {
  const failed = (e: unknown) => void tell({ title: 'Nothing was copied', body: (e as Error)?.message || 'It could not be read.' })
  const plainly = () => text.then((t) => navigator.clipboard?.writeText(t)).catch(failed)
  if (typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write) return void plainly()
  navigator.clipboard.write([new ClipboardItem({ 'text/plain': text.then((t) => new Blob([t], { type: 'text/plain' })) })]).catch(() => void plainly())
}
/** Every message, whatever part of the thread is on screen. */
const copyWholeThread = (id: string) => copyLater(getThread(id, WHOLE_LEAN).then((r) => threadMarkdown(r.thread.title, r.messages)))
const short = (text: string, n = 28) => {
  const t = text.replace(/\s+/g, ' ').trim()
  return t.length > n ? `${t.slice(0, n - 1)}…` : t
}
const isField = (el: Element) => el.closest<HTMLInputElement | HTMLTextAreaElement>('input:not([type=checkbox]):not([type=radio]):not([type=file]):not([type=range]), textarea')

/** A link under the pointer and the selected text, for any menu in the app. */
function textItems(root: Element, target: Element, quote?: (text: string) => void): MenuItem[] {
  const href = linkAt(target)
  const sel = selectionIn(root)
  return tidyMenu([
    ...(href ? linkMenu(href) : []),
    { separator: true },
    ...(sel
      ? [
          { label: 'Copy', shortcut: 'Ctrl C', onSelect: () => copy(sel) },
          ...(quote ? [{ label: 'Quote in reply', onSelect: () => quote(sel) }] : []),
          { label: `Search the web for “${short(sel)}”`, onSelect: () => searchWeb(sel) },
        ]
      : []),
  ])
}

/** The whole thread as Markdown: questions, answers, and what each tool call did. */
function threadMarkdown(title: string, messages: AgentMessage[]): string {
  const out = [`# ${title}`]
  for (const m of messages) {
    if (m.role === 'user') out.push(`## You\n\n${m.content}${m.attachments?.length ? `\n\nAttached: ${m.attachments.map((a) => a.name).join(', ')}` : ''}`)
    else if (m.role === 'assistant') {
      const results = messages.slice(messages.indexOf(m) + 1).filter((r, k, rest) => r.role === 'tool' && rest.slice(0, k).every((x) => x.role === 'tool'))
      const steps = (m.toolCalls ?? []).map((c, j) => `- ${toolLabel(c, results[j]?.content)}`).join('\n')
      if (m.content.trim() || steps) out.push(`## Agent\n\n${[steps, m.content.trim()].filter(Boolean).join('\n\n')}`)
    } else if (m.role === 'cleared') continue
    else if (m.role === 'compact') out.push(`---\n\n*${compactionText(m.compact)}. The summary the agent works from since:*\n\n${m.content.split('\n').map((l) => `> ${l}`).join('\n')}\n\n---`)
    else if (m.role === 'report' && m.meta?.kind === 'checkin') out.push(`## Morning check-in\n\n${m.content}`)
    else if (m.role === 'report' && m.meta?.kind !== 'taskQuiet') out.push(`## Task report\n\n${m.content.split('\n').map((l) => `> ${l}`).join('\n')}`)
    else if (m.role === 'subagent') out.push(`## Subagent\n\n${m.content.split('\n').map((l) => `> ${l}`).join('\n')}`)
    else if (m.role === 'agent') out.push(`## Parent agent\n\n${m.content}`)
  }
  return out.join('\n\n') + '\n'
}

// --- the sidebar's pieces ---------------------------------------------------------------------

const SIDEBAR_KEY = 'mvlos.agents.sidebar'
/** The Agents page's sidebar, hidden or shown on its own: the window's rail is another thing. */
const PAGE_SIDEBAR_KEY = 'mvlos.agents.pageSidebar'
const SIDE_DEFAULT = 270
const SIDE_MIN = 180
// Per browser, not synced: how wide the sidebar is. Anything unreadable falls back to the default.
const sideWidthPref = localPref<number>('mvlos.agents.sidebarWidth', (raw) => {
  const n = Number(raw)
  return raw && Number.isFinite(n) && n >= SIDE_MIN ? Math.round(n) : SIDE_DEFAULT
}, String)

// --- modes -----------------------------------------------------------------------------------

const MODE_HELP: Record<Mode, string> = {
  quick: 'Answers straight away, searching the web or your files only when it needs to, in a few seconds.',
  deep: 'Researches first: searches from several angles, reads the sources, compares them, then writes a structured answer with citations. Takes a minute or a few.',
}

// --- the context window ------------------------------------------------------------------------

const PART_COLORS = ['var(--magenta)', 'var(--muted)', 'var(--yellow)', 'var(--orange)', 'var(--blue)', 'var(--green)', 'var(--fg)', 'var(--cyan)']

/** How full the model's context was after the last reply, as a small ring in the thread's top bar; opens and closes the breakdown. */
function ContextMeter({ thread, models, open, panelId, onToggle }: { thread: Thread; models: ModelInfo[]; open: boolean; panelId: string; onToggle: () => void }) {
  const size = models.find((m) => m.name === thread.model)?.contextLength ?? null
  const used = thread.contextTokens
  const share = used !== null && size ? Math.min(1, used / size) : 0
  const C = 2 * Math.PI * 7
  const label = used !== null ? `${used.toLocaleString()}${size ? ` of ${size.toLocaleString()}` : ''} tokens in context (${share < 0.01 && used ? '<1' : Math.round(share * 100)}%)` : 'Context window'
  return (
    <button type="button" className={`agt-ring ${open ? 'is-on' : ''} ${share > 0.8 ? 'is-full' : ''}`} onClick={onToggle} aria-expanded={open} aria-controls={open ? panelId : undefined} title={label} aria-label={label}>
      <svg viewBox="0 0 18 18" width="18" height="18" aria-hidden>
        <circle cx="9" cy="9" r="7" className="agt-ring-track" />
        <circle cx="9" cy="9" r="7" className="agt-ring-fill" strokeDasharray={`${Math.max(share, used ? 0.03 : 0) * C} ${C}`} transform="rotate(-90 9 9)" />
      </svg>
    </button>
  )
}

/**
 * What the next message sends the model, part by part, against the window's size, with where it
 * compacts by itself (a mark on the bar) and the last compaction, if any. `onCompact`: Compact now.
 * Its Stats tab (also the thread menu's Thread stats) has the thread's stats for nerds instead.
 */
function ContextPanel({ panelId, id, version, tab, onTab, onCompact, onClose }: { panelId: string; id: string; version: number; tab: 'context' | 'stats'; onTab: (t: 'context' | 'stats') => void; onCompact?: () => void; onClose: () => void }) {
  const phone = useIsMobile()
  const [info, setInfo] = useState<ContextInfo | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (tab === 'context') getContext(id).then(setInfo, (e: Error) => setError(e.message))
  }, [id, version, tab])
  // Esc closes it (when focus is in this window, or nowhere); on a phone or touch screen a tap anywhere
  // else does too (the ring toggles it itself). Several Agents windows each have their own panel.
  useEffect(() => {
    const panel = () => document.getElementById(panelId)
    const key = (e: KeyboardEvent) => {
      const focus = document.activeElement
      const mine = !focus || focus === document.body || !!panel()?.closest('.agt')?.contains(focus)
      if (e.key === 'Escape' && !e.defaultPrevented && mine && !document.querySelector('.dlg-modal, .ctx-menu')) onClose()
    }
    const touch = phone || window.matchMedia('(pointer: coarse)').matches
    const away = (e: PointerEvent) => {
      const el = e.target as Element | null
      if (!panel()?.contains(el) && el?.closest?.('.agt-ring')?.getAttribute('aria-controls') !== panelId && !el?.closest?.('.dlg-modal, .ctx-menu')) onClose()
    }
    window.addEventListener('keydown', key)
    if (touch) document.addEventListener('pointerdown', away)
    return () => (window.removeEventListener('keydown', key), document.removeEventListener('pointerdown', away))
  }, [phone, onClose, panelId])
  const scale = info ? info.contextLength ?? Math.max(info.estimate, info.measured ?? 0) : 1
  return (
    <div className="agt-ctx-panel" id={panelId} role="region" aria-label={tab === 'stats' ? 'Thread stats' : 'Context window'}>
      <div className="agt-ctx-head">
        <span className="seg seg-small agt-ctx-tabs" role="tablist" aria-label="Context or stats">
          <button type="button" role="tab" aria-selected={tab === 'context'} className={tab === 'context' ? 'is-active' : ''} onClick={() => onTab('context')}>
            Context
          </button>
          <button type="button" role="tab" aria-selected={tab === 'stats'} className={tab === 'stats' ? 'is-active' : ''} onClick={() => onTab('stats')}>
            Stats
          </button>
        </span>
        <span className="agt-ctx-title muted">
          {tab === 'context' && info && (
            <>
              {info.model}
              {info.contextLength ? ` · ${tokenCount(info.contextLength)} tokens` : ''}
            </>
          )}
        </span>
        <button type="button" className="agt-icon agt-ctx-close" onClick={onClose} aria-label={tab === 'stats' ? 'Close thread stats' : 'Close context window'} title="Close (Esc)">
          <Icon name="close" size={14} />
        </button>
      </div>
      {tab === 'stats' ? (
        <StatsView id={id} version={version} />
      ) : error ? (
        <p className="t-red copyable agt-ctx-note">{error}</p>
      ) : !info ? (
        <p className="muted agt-ctx-note">Adding it up…</p>
      ) : (
        <>
          <div className="agt-ctx-bar" aria-hidden>
            {info.parts.map((p, i) => (
              <span key={p.label} style={{ width: `${(p.tokens / scale) * 100}%`, background: p.label.startsWith('Summary') ? 'var(--accent)' : PART_COLORS[i % PART_COLORS.length] }} />
            ))}
            {info.autoCompact !== null && info.contextLength && <i className="agt-ctx-mark" style={{ left: `${info.autoCompact}%` }} />}
          </div>
          <ul className="agt-ctx-parts">
            {info.parts.map((p, i) => (
              <li key={p.label}>
                <span className="agt-ctx-swatch" style={{ background: p.label.startsWith('Summary') ? 'var(--accent)' : PART_COLORS[i % PART_COLORS.length] }} />
                <span>{p.label}</span>
                <span className="muted">≈ {tokenCount(p.tokens)}</span>
              </li>
            ))}
          </ul>
          <p className="muted agt-ctx-note">
            {info.measured !== null ? `Ollama counted ${info.measured.toLocaleString()} tokens after the last reply. ` : ''}
            The parts are estimates (about 4 characters a token) of what the next message sends: ≈ {tokenCount(info.estimate)} in all.
          </p>
          <p className="muted agt-ctx-note agt-ctx-compact">
            {info.compaction
              ? `Compacted ${info.compaction.times === 1 ? 'once' : `${info.compaction.times} times`}, last ${info.compaction.auto ? 'by itself' : 'on request'} at ${new Date(info.compaction.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}: the summary stands in for ${info.compaction.hidden} earlier messages${info.compaction.kept ? `, and ${info.compaction.kept} stayed word for word` : ''}. `
              : ''}
            {info.cleared ? `Old tool output cleared at ${new Date(info.cleared.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}: ${info.cleared.results} ${info.cleared.results === 1 ? 'result' : 'results'}, ${tokenCount(info.cleared.before)} → ${tokenCount(info.cleared.after)} tokens. ` : ''}
            {info.autoCompact !== null ? `It compacts by itself at ${info.autoCompact}% of the window (the mark on the bar).` : `Compacting by itself is off (${settingsWhere('New threads')}).`}
            {onCompact && (
              <>
                {' '}
                <button type="button" className="btn btn-small" onClick={onCompact}>
                  Compact now…
                </button>
              </>
            )}
          </p>
        </>
      )}
    </div>
  )
}

/**
 * The thread's stats for nerds: model and tool time, time to the first token and speed, the prompt
 * cache's hits (where the provider reports them), tokens and calls; then each turn, which opens to
 * its model calls and tool calls. Numbers in monospace; what was not measured shows "—".
 */
function StatsView({ id, version }: { id: string; version: number }) {
  const [stats, setStats] = useState<ThreadStats | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    getThreadStats(id).then((s) => (setStats(s), setError(null)), (e: Error) => setError(e.message))
  }, [id, version])
  if (error) return <p className="t-red copyable agt-ctx-note">{error}</p>
  if (!stats) return <p className="muted agt-ctx-note">Adding it up…</p>
  const all = threadSummary(stats)
  if (!all.calls && !all.toolCalls) return <p className="muted agt-ctx-note">No model calls yet: stats show once the agent has answered.</p>
  return (
    <div className="agt-stats">
      <dl className="agt-stats-sum">
        {summaryLines(all, stats.subagents).map(([k, v]) => (
          <div key={k}>
            <dt className="muted">{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      {stats.voice && <CallStatsView voice={stats.voice} />}
      <ol className="agt-stats-turns">
        {stats.turns.map((t, i) => {
          const s = summarize(t.calls, t.tools)
          return (
            <li key={t.id}>
              <details>
                <summary>
                  <span className="agt-stats-turn">
                    <span className="muted">{i + 1}.</span> {t.text || (t.calls.some((c) => c.kind === 'compact') ? 'Compaction' : 'Turn')}
                  </span>
                  <span className="agt-stats-num muted">
                    {duration(s.llmMs)} · {s.calls} {s.calls === 1 ? 'call' : 'calls'}
                    {s.toolCalls ? ` · ${s.toolCalls} ${s.toolCalls === 1 ? 'tool' : 'tools'}` : ''}
                    {s.cacheHit !== null ? ` · ${percent(s.cacheHit)} cached` : ''}
                    {costShort(t.calls) ? ` · ${costShort(t.calls)}` : ''}
                  </span>
                </summary>
                <ul className="agt-stats-calls">
                  {t.calls.map((c, k) => (
                    <li key={`c${k}`}>
                      <span className="muted">{c.stats?.model ?? 'not measured'}</span> <span className="agt-stats-num">{callLine(c)}</span>
                    </li>
                  ))}
                  {t.tools.map((x, k) => (
                    <li key={`t${k}`}>
                      <span className="muted">{x.name || 'tool'}</span> <span className="agt-stats-num">{duration(x.ms)}{x.waited ? ` (${duration(x.waited)} waiting for you)` : ''}</span>
                    </li>
                  ))}
                </ul>
              </details>
            </li>
          )
        })}
      </ol>
      <p className="muted agt-ctx-note agt-stats-note">
        Measured on the server, per model call: TTFT from sending the request to the first streamed text, thinking or tool call; speed is output tokens over the time spent writing them. Tool time includes waiting for you to allow a change.
      </p>
      {(all.cost.priced > 0 || all.cost.unknown > 0 || !!stats.subagents?.calls.some((c) => c.stats?.cost !== undefined)) && (
        <p className="muted agt-ctx-note agt-stats-note">
          Cost is tokens × the list price when the call was made (≈: from before that was kept, at today's price); your provider's invoice is what counts. Titles, suggested replies, checks, and calls that were stopped or failed are only in the provider's total (Settings → Agents → Providers).
        </p>
      )}
    </div>
  )
}

// --- settings ---------------------------------------------------------------------------------

/** The app's settings (the same as Settings → Agents), with the window's own back button. */
function SettingsPane({ onBack, onSection }: { onBack: () => void; onSection?: (id: SectionId) => void }) {
  return (
    <>
      <div className="nb-toolbar agt-toolbar">
        <button className="btn btn-small agt-back" onClick={onBack} aria-label="Back to threads">
          ‹
        </button>
        <span className="agt-title">Agents settings</span>
      </div>
      <div className="agt-settings-host">
        <AgentsSettings layout="sidebar" onSection={onSection} />
      </div>
    </>
  )
}

// --- forms the agent asks (ask_user) ----------------------------------------------------------

type FieldProps = { q: Question; value: unknown; set: (v: unknown) => void; submitWith: (v: unknown) => void; alone: boolean }

const OTHER = '\u0000other'

/** One renderer per question type; a type not listed here gets a text field. Add a type: add a renderer. */
const FIELDS: Record<string, (p: FieldProps) => ReactNode> = {
  choice: ({ q, value, set, submitWith, alone }) => {
    const known = q.options?.some((o) => o.value === value)
    const other = q.allowOther && typeof value === 'string' && !known ? value : null
    return (
      <div className="agt-q-options" role="radiogroup" aria-label={q.label}>
        {q.options?.map((o) => (
          <button type="button" key={o.value} role="radio" aria-checked={value === o.value} className={`agt-q-opt ${value === o.value ? 'is-on' : ''}`} onClick={() => (alone && !q.allowOther ? submitWith(o.value) : set(o.value))}>
            <span className="agt-q-mark" aria-hidden>
              {value === o.value ? '●' : '○'}
            </span>
            <span className="agt-q-opt-text">
              {o.label}
              {o.hint && <small>{o.hint}</small>}
            </span>
          </button>
        ))}
        {q.allowOther && (
          <label className={`agt-q-opt agt-q-other ${other !== null ? 'is-on' : ''}`}>
            <span className="agt-q-mark" aria-hidden>
              {other !== null ? '●' : '○'}
            </span>
            <input value={other === OTHER ? '' : (other ?? '')} placeholder="Something else…" onFocus={() => other === null && set(OTHER)} onChange={(e) => set(e.target.value || OTHER)} />
          </label>
        )}
      </div>
    )
  },
  multi: ({ q, value, set }) => {
    const list = Array.isArray(value) ? (value as string[]) : []
    const known = list.filter((v) => q.options?.some((o) => o.value === v))
    const other = list.find((v) => !q.options?.some((o) => o.value === v)) ?? null
    const toggle = (v: string) => set(list.includes(v) ? list.filter((x) => x !== v) : [...list, v])
    return (
      <div className="agt-q-options" role="group" aria-label={q.label}>
        {q.options?.map((o) => (
          <button type="button" key={o.value} role="checkbox" aria-checked={list.includes(o.value)} className={`agt-q-opt ${list.includes(o.value) ? 'is-on' : ''}`} onClick={() => toggle(o.value)}>
            <span className="agt-q-mark is-box" aria-hidden>
              {list.includes(o.value) ? '✓' : ''}
            </span>
            <span className="agt-q-opt-text">
              {o.label}
              {o.hint && <small>{o.hint}</small>}
            </span>
          </button>
        ))}
        {q.allowOther && (
          <label className={`agt-q-opt agt-q-other ${other ? 'is-on' : ''}`}>
            <span className="agt-q-mark is-box" aria-hidden>
              {other ? '✓' : ''}
            </span>
            <input value={other ?? ''} placeholder="Something else…" onChange={(e) => set([...known, ...(e.target.value ? [e.target.value] : [])])} />
          </label>
        )}
        {(q.min !== undefined || q.max !== undefined) && <small className="muted">{q.min !== undefined && q.max !== undefined ? `Pick ${q.min} to ${q.max}` : q.min !== undefined ? `Pick at least ${q.min}` : `Pick up to ${q.max}`}</small>}
      </div>
    )
  },
  confirm: ({ value, set, submitWith, alone }) => (
    <div className="agt-q-yesno">
      {[true, false].map((v) => (
        <button type="button" key={String(v)} className={`btn btn-small ${value === v ? 'btn-primary' : ''}`} onClick={() => (alone ? submitWith(v) : set(v))}>
          {v ? 'Yes' : 'No'}
        </button>
      ))}
    </div>
  ),
  text: ({ q, value, set }) =>
    q.multiline ? (
      <textarea className="agt-q-input" rows={3} value={String(value ?? '')} placeholder={q.placeholder} onChange={(e) => set(e.target.value)} aria-label={q.label} />
    ) : (
      <input className="agt-q-input" value={String(value ?? '')} placeholder={q.placeholder} onChange={(e) => set(e.target.value)} aria-label={q.label} />
    ),
  number: ({ q, value, set }) => (
    <span className="agt-q-number">
      <input className="agt-q-input" type="number" value={value === undefined || value === null ? '' : String(value)} min={q.min} max={q.max} step={q.step} placeholder={q.placeholder} onChange={(e) => set(e.target.value === '' ? null : Number(e.target.value))} aria-label={q.label} />
      {q.unit && <span className="muted">{q.unit}</span>}
    </span>
  ),
  scale: ({ q, value, set }) => {
    const min = q.min ?? 1
    const max = q.max ?? 5
    const steps = Array.from({ length: Math.min(11, max - min + 1) }, (_, i) => min + i)
    return (
      <div className="agt-q-scale">
        {q.minLabel && <span className="muted">{q.minLabel}</span>}
        <span className="agt-q-scale-row" role="radiogroup" aria-label={q.label}>
          {steps.map((n) => (
            <button type="button" key={n} role="radio" aria-checked={value === n} className={value === n ? 'is-on' : ''} onClick={() => set(n)}>
              {n}
            </button>
          ))}
        </span>
        {q.maxLabel && <span className="muted">{q.maxLabel}</span>}
      </div>
    )
  },
  date: ({ q, value, set }) => <input className="agt-q-input agt-q-date" type="date" value={String(value ?? '')} onChange={(e) => set(e.target.value)} aria-label={q.label} />,
  info: () => null,
}

const answered = (q: Question, v: unknown) => {
  if (q.type === 'info') return true
  if (Array.isArray(v)) return v.length >= Math.max(1, q.min ?? 1)
  return v !== undefined && v !== null && v !== '' && v !== OTHER
}

/** A form the agent is waiting on: answer it, or say "Not now". */
function QuestionForm({ form, onAnswer }: { form: Form; onAnswer: (answers: Record<string, unknown> | null) => void }) {
  const [values, setValues] = useState<Record<string, unknown>>(() => Object.fromEntries(form.questions.filter((q) => q.default !== undefined).map((q) => [q.id, q.default])))
  const asked = form.questions.filter((q) => q.type !== 'info')
  const alone = asked.length === 1 && (asked[0].type === 'confirm' || (asked[0].type === 'choice' && !asked[0].allowOther))
  const missing = asked.filter((q) => q.required !== false && !answered(q, values[q.id]))
  const clean = (v: Record<string, unknown>) => Object.fromEntries(Object.entries(v).map(([k, x]) => [k, x === OTHER ? '' : x]))
  const submit = (extra: Record<string, unknown> = {}) => onAnswer(clean({ ...values, ...extra }))
  return (
    <form
      className="agt-tool agt-form"
      onSubmit={(e) => {
        e.preventDefault()
        if (!missing.length) submit()
      }}
    >
      <p className="agt-form-title">
        <span className="agt-tool-icon" aria-hidden>
          ?
        </span>
        <strong>{form.title}</strong>
      </p>
      {form.intro && (
        <div className="zed-preview agt-form-intro">
          <MarkdownPreview text={form.intro} />
        </div>
      )}
      {form.questions.map((q) => {
        const render = FIELDS[q.type] ?? FIELDS.text
        return (
          <div key={q.id} className={`agt-q is-${q.type}`}>
            {q.type === 'info' ? (
              <div className="zed-preview agt-form-intro">
                <MarkdownPreview text={q.label} />
              </div>
            ) : (
              <p className="agt-q-label">
                {q.label}
                {q.required === false && <span className="muted"> (optional)</span>}
              </p>
            )}
            {q.hint && <p className="agt-q-hint muted">{q.hint}</p>}
            {render({ q, value: values[q.id], set: (v) => setValues((all) => ({ ...all, [q.id]: v })), submitWith: (v) => submit({ [q.id]: v }), alone })}
          </div>
        )
      })}
      <div className="agt-form-actions">
        {!alone && (
          <button className="btn btn-small btn-primary" disabled={missing.length > 0} title={missing.length ? `Still to answer: ${missing.map((q) => q.label).join('; ')}` : undefined}>
            {form.submit || 'Send answers'}
          </button>
        )}
        <button type="button" className="btn btn-small" onClick={() => onAnswer(null)}>
          Not now
        </button>
      </div>
    </form>
  )
}

/** A form that was answered: the questions with what was chosen, folded into one line. */
function AnsweredForm({ tag, call, result }: { tag: string; call: ToolCall; result: string }) {
  let summary = ''
  let skipped = false
  let error = ''
  let said = ''
  try {
    const r = JSON.parse(result) as { summary?: string; skipped?: boolean; error?: string; said?: string }
    summary = r.summary ?? ''
    skipped = !!r.skipped
    said = r.said ?? ''
    error = r.error ?? ''
  } catch {
    summary = result
  }
  return (
    <details className={`agt-tool ${error ? 'is-failed' : ''}`} data-tool={tag}>
      <summary>
        <span className="agt-tool-icon" aria-hidden>
          {error ? '✕' : skipped ? '–' : '✓'}
        </span>
        <span className="agt-tool-label">{toolLabel(call)}</span>
        <span className="muted"> · {error || (said ? `you wrote instead: ${said}` : skipped ? 'not answered' : 'answered')}</span>
      </summary>
      {summary && (
        <dl className="agt-answers">
          {summary.split('\n').map((line, i) => {
            const at = line.indexOf(': ')
            return (
              <div key={i}>
                <dt>{at > 0 ? line.slice(0, at) : line}</dt>
                <dd>{at > 0 ? line.slice(at + 2) : ''}</dd>
              </div>
            )
          })}
        </dl>
      )}
    </details>
  )
}
