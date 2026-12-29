import { AgentsImageSettings } from './AgentsImageSettings'
import { AgentsOpenAISettings } from './AgentsOpenAISettings'
import { ProvidersSettings } from './AgentsProviders'
import { NotifySourceRows, PushRow } from './NotifySettingsRows'
import { agentsPageMode } from '../os/agentsPageMode'
import { inCloudApp } from '../os/nativeApp'
import { AppCacheRows } from '../os/AppCacheRows'
import { leaveLabel } from './agentsTarget'
import { isOff, NOTIFY_SOURCES, useNotifyPrefs } from '../os/notifyPrefs'
import { PluginsSettings } from './AgentsPlugins'
import { endBankTrust, getPluginGrants, listPlugins, PLUGIN_GRANTS_EVENT, pluginGrantsChanged, revokePluginGrants, revokeThreadPluginGrant, type PluginGrants } from '../data/agentPlugins'
import { getOpenAIImages } from '../data/openaiImages'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { searchPages, SettingsSearchBox, SettingsSearchResults, useSettingsSearch } from './SettingsSearch'
import { revealSetting } from './revealSetting'
import type { Setting } from '../data/settingsSearch'
import { AGENTS_MD } from '../data/agentsPrompt'
import { allowSite, getMailReads, installSkills, listSites, listSkills, MAIL_READS_EVENT, removeSite, removeSkill, setMailReads, setSkillEnabled, type AllowedSite, type MailReadsMode, type Skill } from '../data/agents'
import { ask } from '../os/Dialogs'
import { EFFORT_NAMES, effortFor, modelName, type Effort } from '../data/agentModelNames'
import { SubagentModelRow } from './AgentsSubagentSetting'
import { ModelSelect } from './AgentsModelPicker'
import { ShownModels } from './AgentsShownModels'
import { showShownModels } from '../data/agentHidden'
import { TASK_KEEP } from '../data/agents'
import { KEEP_LEVELS } from '../data/compactKeep'
import { MAIL_BUDGET_RUNS, MAIL_BUDGET_TOKENS } from '../data/agentTaskMail'
import { STEP_LEVELS, stepLimits } from '../data/agentStepLimit'
import { agentModels, COMPACT_AT, getDefaults, getPrompt, listMemories, setAgentSettings, SIDEBAR_STYLES, TITLE_EVERY, groupOffered, TOOL_GROUPS, toolState, USUAL_TOOLS, usualOn, useAgentModelsVersion, useAgentSettings, type ModelInfo, type Mode, type PromptInfo } from '../data/agents'
import { useMounts, whereIs } from '../data/mounts'
import { syncAgentPlaces } from '../data/agentPlaces'
import { WHILE_WORKING } from './AgentsSendButton'
import { getWebSearch, PROVIDERS, resetWebSearch, saveWebSearch, testWebSearch, type Provider, type ResultMap, type SearchResult, type WebSearchInput, type WebSearchView } from '../data/websearch'
import { getLibraries, useLibraries } from '../data/seafile'
import { hasAgentProvider, hasCalendar, useAccount } from '../os/account'
import { useMailAccounts } from '../data/mail'
import { Select } from '../os/Select'
import { useWM } from '../os/wm'
import { writeFile } from '../terminal/fs'
import { SharesSettings } from './AgentsShare'
import { AssistantIcon, AssistantSettings } from './AgentsAssistant'
import { useAssistantPrefs } from '../data/assistant'
import { setBackupPrefs, useBackupPrefs } from '../data/backup'
import { assistantName } from '../data/assistantPrefs'
import { DictationSettings } from './AgentsDictationSettings'
import { CallsSettings } from './AgentsCall'
import { useCallPrefs, useCallsAvailable } from '../data/calls'
import { CALL_VOICES } from '../data/callPrefs'
import { listTerms } from '../data/dictationTerms'
import { WHISPER_LANGUAGES } from '../data/vocabulary'
import { ArchivedSettings } from './AgentsArchived'
import { BankSettings } from './bank/BankSettings'
import { MemorySettings } from './AgentsMemory'
import { AlwaysOnSettings, AlwaysToggle } from './AgentsSkillRules'
import { HOME } from '../terminal/vfs'
import { SecretInput } from '../os/SecretInput'
import { getImageSettings, getImageProfiles } from '../data/agentImages'
import { IMAGE_PRESETS } from '../data/imageModels'
import { listShares, listThreads } from '../data/agents'

const STEP_NAMES: Record<number, string> = { 1: 'Short', 2: 'Medium', 4: 'Long', 8: 'Very long' }
const stepLimitText = (level: number) => {
  const l = stepLimits(level)
  return `How many times the agent may use its tools for one message: ${l.quick} in Quick, ${l.deep} in Deep research, ${l.folder} with a work folder and ${l.todos} while its todo list has open items, for at most ${l.hours} ${l.hours === 1 ? 'hour' : 'hours'}.`
}

// The Agents app's settings, laid out like the rest of Settings: Ollama Cloud, the models, the web
// search provider, what a new thread starts with, the system prompt in ~/AGENTS.md and the links
// you shared. Shown as
// the Agents pane in Settings and inside the Agents app (its ⚙), the same component in both.

const Toggle = ({ on, onChange, label, disabled }: { on: boolean; onChange: (on: boolean) => void; label: string; disabled?: boolean }) => (
  <button role="switch" aria-checked={on} aria-label={label} className={`set-toggle ${on ? 'is-on' : ''}`} disabled={disabled} onClick={() => onChange(!on)} />
)

const MODE_LABEL: Record<Mode, string> = { quick: 'Quick', deep: 'Deep research' }

/**
 * Keeps the server told where ~/AGENTS.md and ~/.agents/skills are: in Seafile when Seafile is home
 * (/etc/fstab says, and only the browser has the mount table), or nowhere. Used wherever the
 * Agents settings or the app are open.
 */
export function usePromptLocation() {
  const mountsVersion = useMounts()
  const { libraries } = useLibraries()
  const { promptFile } = useAgentSettings()
  useEffect(() => syncAgentPlaces(), [mountsVersion, libraries, promptFile])
}

/**
 * The sections, each a page of its own, in groups (GROUPS). To add one: its id here, a line in
 * SECTIONS, its id in a group, its page in `pages`, its settings in src/data/settingsIndex.ts (the
 * search) and, if it fits, an Overview card.
 */
export type SectionId = 'overview' | 'providers' | 'models' | 'threads' | 'sidebar' | 'prompt' | 'memory' | 'archived' | 'plugins' | 'images' | 'search' | 'skills' | 'bank' | 'dictation' | 'calls' | 'tasks' | 'permissions' | 'shares' | 'notifications' | 'assistant'
/** Older section ids that still arrive (addresses, links, showAgentsSection callers): where they land now. */
const MOVED: Record<string, SectionId> = { general: 'providers' }
const icon = (d: ReactNode) => (
  <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    {d}
  </svg>
)
const SECTIONS: { id: SectionId; label: string; blurb: string; icon: ReactNode }[] = [
  { id: 'overview', label: 'Overview', blurb: 'What is set up, at a glance. Pick a card to change it.', icon: icon(<><rect x="3" y="3" width="7" height="7" /><rect x="14" y="3" width="7" height="7" /><rect x="3" y="14" width="7" height="7" /><rect x="14" y="14" width="7" height="7" /></>) },
  { id: 'providers', label: 'Providers', blurb: 'Where the models come from: Ollama Cloud, an OpenAI API key, Sign in with ChatGPT, a Claude (Anthropic) API key, and your own OpenAI-compatible APIs. Add, test, change or remove each one here, and see what the paid ones cost.', icon: icon(<><circle cx="7" cy="12" r="3" /><circle cx="17" cy="12" r="3" /><path d="M10 12h4" /></>) },
  { id: 'sidebar', label: 'Sidebar', blurb: 'How the thread list looks, in the Agents window and on the Agents page. It follows your account.', icon: icon(<><rect x="3" y="4" width="18" height="16" /><path d="M9 4v16" /></>) },
  { id: 'notifications', label: 'Notifications', blurb: 'What tells you when an answer comes in, a thread needs you, or a background task reports back: on this device and as push.', icon: icon(<><path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4z" /><path d="M10 21h4" /></>) },
  { id: 'models', label: 'Models', blurb: 'Which model a new Quick or Deep thread gets, which one names threads and keeps their titles up to date, and which one checks web addresses in Auto; how hard each one thinks; and which models the pickers show.', icon: icon(<><rect x="4" y="4" width="16" height="16" /><path d="M9 9h6v6H9zM9 1v3M15 1v3M9 20v3M15 20v3M20 9h3M20 14h3M1 9h3M1 14h3" /></>) },
  { id: 'assistant', label: 'Assistant', blurb: 'Your personal assistant: one conversation that stays, above your threads. Show it or not, name it, pick what it runs on, and whether it checks in with you in the morning.', icon: <AssistantIcon size={15} /> },
  { id: 'threads', label: 'New threads', blurb: 'The mode and tools a new thread starts with, and how a long thread makes room in the model’s context window.', icon: icon(<path d="M4 5h16v11H9l-5 4z" />) },
  { id: 'tasks', label: 'Tasks', blurb: 'Background tasks: the model they run on unless a task names its own, where a new task’s reports go, how many runs each one keeps, and the budget of tasks started by new mail.', icon: icon(<><circle cx="12" cy="13" r="8" /><path d="M12 9v4l3 2M9 2h6" /></>) },
  { id: 'permissions', label: 'Permissions', blurb: 'What the agent may do without asking you: mail reads, the plugin tools and the web sites you allowed for good. Each thread picks its own mode in its toolbar (Ask first, Auto, Edits allowed, Plan, Bypass).', icon: icon(<path d="M12 3l7 3v5c0 5-3.5 8.5-7 10-3.5-1.5-7-5-7-10V6z" />) },
  { id: 'images', label: 'Images', blurb: 'Pictures and diagram icons from OpenAI (its key or sign-in is in Providers), and image generation with your own ComfyUI server.', icon: icon(<><rect x="3" y="3" width="18" height="18" /><path d="M3 17l6-6 4 4 3-3 5 5" /></>) },
  { id: 'search', label: 'Web search', blurb: 'Where the agent searches the web. Reading pages always goes through Ollama.', icon: icon(<><circle cx="11" cy="11" r="6" /><path d="M20 20l-4.5-4.5" /></>) },
  { id: 'skills', label: 'Skills', blurb: 'Instructions for kinds of tasks, in SKILL.md folders: the agent reads one when a task matches it, or you start one with /name. Skills can also be always on, per project, or turned on by rules.', icon: icon(<path d="M12 3l2.5 5.5L20 9l-4 4 1 6-5-3-5 3 1-6-4-4 5.5-.5z" />) },
  { id: 'plugins', label: 'Plugins', blurb: 'MCP servers you connect: their tools become available to your agents in threads with the Plugins tool group on. Anything a server does not mark read-only asks you first, unless you allowed it.', icon: icon(<path d="M9 3v5M15 3v5M6 8h12v4a6 6 0 0 1-12 0zM12 18v3" />) },
  { id: 'bank', label: 'Bank accounts', blurb: 'Your own bank accounts, read only, through Enable Banking: connect them, choose which ones agents may see, and which models.', icon: icon(<path d="M3 10l9-6 9 6M5 10v8M10 10v8M14 10v8M19 10v8M3 20h18" />) },
  { id: 'dictation', label: 'Dictation', blurb: 'Speaking into the message box: the language, where it is written down, and your vocabulary of names and words it should get right.', icon: icon(<><path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></>) },
  { id: 'calls', label: 'Calls', blurb: 'Talking with an agent by voice: whose voice answers, how long it waits before it takes its turn, and in which language.', icon: icon(<path d="M6 3h3l2 5-2.5 1.5a11 11 0 0 0 6 6L16 13l5 2v3a3 3 0 0 1-3 3A15 15 0 0 1 3 6a3 3 0 0 1 3-3z" />) },
  { id: 'prompt', label: 'System prompt', blurb: 'The instructions every thread starts with, from ~/AGENTS.md.', icon: icon(<path d="M6 3h9l4 4v14H6zM14 3v5h5M9 13h7M9 17h5" />) },
  { id: 'shares', label: 'Shared links', blurb: 'Threads and answers you shared: anyone with a link can read it, on a plain page, until it expires or you stop sharing.', icon: icon(<><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1" /><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" /></>) },
  { id: 'memory', label: 'Memory', blurb: 'What the agent remembers about you, and what each project remembers. Every thread starts with it; add, edit or forget memories here.', icon: icon(<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM18.5 16l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z" />) },
  { id: 'archived', label: 'Archived', blurb: 'Threads you archived: out of the sidebar, kept until you delete them. Open one, move it back to the threads, or delete it for good.', icon: icon(<path d="M3 5h18v4H3zM5 9v10h14V9M10 13h4" />) },
]
/** The sections in groups: the list on the left, or on a phone the group tabs. Overview stands alone, first. */
const GROUPS: { label: string; ids: SectionId[] }[] = [
  { label: '', ids: ['overview'] },
  { label: 'Models', ids: ['providers', 'models'] },
  { label: 'Chats', ids: ['assistant', 'threads', 'sidebar', 'prompt', 'memory', 'archived'] },
  { label: 'Tools', ids: ['plugins', 'images', 'search', 'skills', 'bank', 'dictation', 'calls'] },
  { label: 'Automation', ids: ['tasks'] },
  { label: 'Safety & sharing', ids: ['permissions', 'shares', 'notifications'] },
]
/** The sections only an admin has. */
const ADMIN_ONLY: ReadonlySet<SectionId> = new Set(['calls'])
const groupOf = (id: SectionId) => GROUPS.find((g) => g.ids.includes(id)) ?? GROUPS[0]
/** A section asked for by showAgentsSection, for settings that open right after: Overview otherwise. */
let pendingSection: { id: SectionId; at: number } | null = null
const takePending = (): SectionId | null => {
  const p = pendingSection
  pendingSection = null
  return p && Date.now() - p.at < 2000 ? p.id : null
}
/** Said on window to show a section in the settings already open (openAgentsSettings). */
const SECTION_EVENT = 'mvlos:agents-settings-section'
/** The section a word names, an older id included (general → providers), or null. */
export const sectionOf = (v: unknown): SectionId | null => (typeof v !== 'string' ? null : (MOVED[v] ?? (SECTIONS.some((x) => x.id === v) ? (v as SectionId) : null)))
/** Whether a word names one of the settings' sections (an address on the Agents page names one): older ids count. */
export const isSectionId = (v: unknown): v is SectionId => sectionOf(v) !== null

/** Shows `id` (or an older id) in any agents settings already open, or in the next one to open. */
export function showAgentsSection(asked: SectionId | 'general') {
  const id = sectionOf(asked) ?? 'overview'
  pendingSection = { id, at: Date.now() }
  window.dispatchEvent(new CustomEvent(SECTION_EVENT, { detail: id }))
}

/** Whose memory Memory shows (null: the user's, a number: that project's), asked for by showAgentsMemory. */
let pendingScope: number | null = null
const SCOPE_EVENT = 'mvlos:agents-memory-scope'
/** Shows Memory, at the user's memory or a project's, in any agents settings already open or the next one to open. */
export function showAgentsMemory(scope: number | null = null) {
  pendingScope = scope
  window.dispatchEvent(new CustomEvent(SCOPE_EVENT, { detail: scope }))
  showAgentsSection('memory')
}

/** Where a setting found by the search is, in words: "New threads › Long jobs". */
export const agentsSettingPath = (s: Setting) => [SECTIONS.find((x) => x.id === s.section)?.label, s.group].filter(Boolean).join(' › ')
const isAgentsSetting = (s: Setting) => s.pane === 'agents'
/** The page of a section in the Agents settings inside `root`, once it is the one on screen (revealSetting.ts). */
export const agentsSectionPage = (root: Element | null, section: string | undefined) => root?.querySelector<HTMLElement>(`.agt-set-body[data-section="${section}"]`) ?? null

/**
 * The settings, by category: a sidebar of their own in the Agents window, tabs inside Settings
 * (which has its sidebar already). A narrow window shows the sidebar as tabs too.
 */
export function AgentsSettings({ layout = 'tabs', onSection }: { layout?: 'sidebar' | 'tabs'; /** Told the section on screen (the Agents page puts it in the address) */ onSection?: (id: SectionId) => void }) {
  // Overview first, unless something asked for a section (showAgentsSection).
  const [section, setSection] = useState<SectionId>(() => takePending() ?? 'overview')
  // On a phone or in a narrow window: the group whose sections are listed (its tab), and whether a
  // section is open over that list (drilled in). Overview is a tab of its own and always open.
  const [tab, setTab] = useState(() => groupOf(section).label)
  const [drilled, setDrilled] = useState(section !== 'overview')
  const root = useRef<HTMLDivElement>(null)
  const search = useSettingsSearch({
    mine: isAgentsSetting,
    path: agentsSettingPath,
    pick: (s) => {
      leftAt.current = null
      pick(s.section as SectionId)
      revealSetting(() => agentsSectionPage(root.current, s.section), s)
    },
    around: (q) => ({ before: { label: 'Sections', results: searchPages(q, SECTIONS).named.map(({ page, ranges }) => ({ key: page.id, title: page.label, ranges, icon: <span className="sfind-icon">{page.icon}</span>, pick: () => pick(page.id) })) } }),
    // In the Settings app / is for its own box, unless that is off screen.
    slash: () => layout === 'sidebar' || !root.current?.closest('.settings')?.querySelector('.set-side')?.getClientRects().length,
  })
  const clearSearch = search.setQuery
  const pick = (id: SectionId) => (clearSearch(''), setSection(id), setDrilled(true))
  // Clearing the search goes back to where the page was scrolled to.
  const searching = !!search.typed
  const leftAt = useRef<[Element, number][] | null>(null)
  useLayoutEffect(() => {
    if (!searching) return
    for (const [e] of leftAt.current ?? []) e.scrollTop = 0
    return () => {
      for (const [e, top] of leftAt.current ?? []) e.scrollTop = top
      leftAt.current = null
    }
  }, [searching])
  const type = (e: React.FormEvent) => {
    if (searching || !(e.target as HTMLElement).closest('.sfind-box')) return
    leftAt.current = [...(root.current?.querySelectorAll('.agt-set-body, .agt-set-list') ?? []), root.current?.closest('.set-main')].flatMap((x) => (x ? [[x, x.scrollTop] as [Element, number]] : []))
  }
  // A section asked for from elsewhere opens drilled in, under its own group's tab.
  useEffect(() => setTab(groupOf(section).label), [section])
  useEffect(() => {
    const on = (e: Event) => (clearSearch(''), setSection((e as CustomEvent<SectionId>).detail), setDrilled(true))
    window.addEventListener(SECTION_EVENT, on)
    return () => window.removeEventListener(SECTION_EVENT, on)
  }, [clearSearch])
  useEffect(() => onSection?.(section), [section, onSection])
  const [memoryScope, setMemoryScope] = useState<number | null>(() => {
    const s = pendingScope
    pendingScope = null
    return s
  })
  useEffect(() => {
    const on = (e: Event) => ((pendingScope = null), setMemoryScope((e as CustomEvent<number | null>).detail))
    window.addEventListener(SCOPE_EVENT, on)
    return () => window.removeEventListener(SCOPE_EVENT, on)
  }, [])
  const wm = useWM()
  const account = useAccount()
  const { accounts: mailAccounts } = useMailAccounts()
  const settings = useAgentSettings()
  const assistant = useAssistantPrefs()
  const [models, setModels] = useState<ModelInfo[]>([])
  const [auto, setAuto] = useState<{ quick: string; deep: string; title: string; check: string } | null>(null)
  const [prompt, setPrompt] = useState<PromptInfo | null>(null)
  const [memories, setMemories] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const modelsVersion = useAgentModelsVersion()
  const canChat = account.status === 'user' && hasAgentProvider(account)
  usePromptLocation()
  // Fresh each time the pane opens or the file is made, so an edit or upload shows at once.
  const load = useCallback(() => getPrompt(true).then(setPrompt, (e: Error) => setError(e.message)), [])
  useEffect(() => {
    if (!canChat) {
      setModels([])
      setAuto(null)
      return
    }
    let alive = true
    agentModels().then(
      (list) => alive && setModels(list),
      () => alive && setModels([]),
    )
    getDefaults().then(
      (d) => alive && setAuto(d),
      () => alive && setAuto(null),
    )
    listMemories().then(
      (m) => alive && setMemories(m.length),
      () => {},
    )
    return () => {
      alive = false
    }
  }, [canChat, modelsVersion])
  useEffect(() => void load(), [load, settings.promptFile])

  if (account.status !== 'user') return <p className="muted">Sign in first: Agents is a research assistant for signed-in users.</p>

  const inSeafile = whereIs(`${HOME}/AGENTS.md`).kind === 'sf'
  const library = prompt?.repo ? (getLibraries()?.find((l) => l.id === prompt.repo)?.name ?? 'Seafile') : null
  const create = async () => {
    setBusy(true)
    setError(null)
    try {
      await writeFile(HOME, `${HOME}/AGENTS.md`, AGENTS_MD, false)
      await new Promise((r) => setTimeout(r, 300))
      await load()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const open = (app: 'agents' | 'zed' | 'settings', props: Record<string, string>) => wm.open(app, { ...props, t: String(Date.now()) })

  /**
   * A model choice: "Automatic" (with what that is now) or one of the models, in the composer's
   * searchable picker (AgentsModelPicker.tsx ModelSelect).
   */
  const modelSelect = (value: string | null, fallback: string | undefined, onChange: (v: string | null) => void, label: string) => <ModelSelect models={models} value={value} automatic={fallback} onChange={onChange} label={label} onManage={showShownModels} />
  /**
   * One default on the Models page: the model, and beside it how hard it thinks, when the model it
   * comes down to can be told. `usual` is the effort Automatic stands for; a saved level the model
   * does not take shows as the one used instead, as the server has it (effortFor).
   */
  const modelRow = (o: { title: string; help: string; about: string; model: 'quickModel' | 'deepModel' | 'titleModel' | 'checkModel'; effort: 'quickEffort' | 'deepEffort' | 'titleEffort' | 'checkEffort'; auto: string | undefined; mode: Mode; usual: Effort | null }) => {
    const efforts = (models.find((m) => m.name === settings[o.model]) ?? models.find((m) => m.name === o.auto))?.efforts
    const saved = settings[o.effort]
    const usual = effortFor(efforts, o.usual, o.mode)
    return (
      <li className="set-row agt-model-row">
        <span className="set-row-text">
          <strong>{o.title}</strong>
          <span className="muted">{o.help}</span>
        </span>
        <span className="agt-model-row-picks">
          {modelSelect(settings[o.model], o.auto, (v) => setAgentSettings({ [o.model]: v }), `Model for ${o.about}`)}
          {!!efforts?.length && usual && (
            <Select<Effort | ''>
              className="set-select"
              value={saved ? effortFor(efforts, saved, o.mode) : ''}
              onChange={(v) => setAgentSettings({ [o.effort]: v || null })}
              aria-label={`Thinking effort for ${o.about}`}
              options={[{ value: '', label: `Automatic (${EFFORT_NAMES[usual]})` }, ...efforts.map((e) => ({ value: e, label: EFFORT_NAMES[e] }))]}
            />
          )}
        </span>
      </li>
    )
  }

  const status = !prompt
    ? 'Reading…'
    : prompt.source === 'seafile'
      ? `Yours, from Seafile: ${library} ${prompt.path}`
      : prompt.missing
        ? `Built in: your home folder (${library}) has no AGENTS.md yet`
        : prompt.error
          ? `Built in: ~/AGENTS.md could not be read (${prompt.error})`
          : 'Built in, read-only'

  const pages: Record<SectionId, ReactNode> = {
    overview: (
      <>
        <AgentsOverview pick={pick} models={models} auto={auto} prompt={prompt} memories={memories} />
        {/* The MvL Agents app has no OS settings around it: its reload and cache clear are here. */}
        {inCloudApp() && agentsPageMode() && (
          <>
            <h4 className="set-subhead">App</h4>
            <AppCacheRows />
          </>
        )}
      </>
    ),
    providers: <ProvidersSettings />,
    assistant: <AssistantSettings models={models} auto={auto?.quick} modelSelect={modelSelect} toggle={(on, onChange, label) => <Toggle on={on} onChange={onChange} label={label} />} onOpenThread={(thread) => open('agents', { thread })} />,
    bank: <BankSettings />,
    sidebar: (
      <>
      <div className="set-radios agt-set-styles" role="radiogroup" aria-label="Sidebar style">
        {SIDEBAR_STYLES.map((s) => (
          <label key={s.id} className={`set-choice ${settings.sidebarStyle === s.id ? 'is-on' : ''}`}>
            <input type="radio" name="agents-sidebar-style" className="agt-set-radio" checked={settings.sidebarStyle === s.id} onChange={() => setAgentSettings({ sidebarStyle: s.id })} />
            <span className="agt-set-style">
              <strong>{s.label}</strong>
              <span className="muted">{s.blurb}</span>
            </span>
          </label>
        ))}
      </div>
      <p className="muted set-help">Also in the sidebar's right-click menu, to try them in turn. On the Agents page the menu, New chat and Tasks stay on top in every style.</p>

      </>
    ),
    notifications: <AgentsNotifications />,
    models: (
      <>
      <ul className="set-list">
        {modelRow({ title: 'Quick', help: 'Fast answers: a small, quick model', about: 'Quick threads', model: 'quickModel', effort: 'quickEffort', auto: auto?.quick, mode: 'quick', usual: null })}
        {modelRow({ title: 'Deep research', help: 'Many rounds of searching and reading: a strong reasoner', about: 'Deep threads', model: 'deepModel', effort: 'deepEffort', auto: auto?.deep, mode: 'deep', usual: null })}
        {modelRow({ title: 'Thread titles', help: 'Names new threads, suggests names when renaming, and suggests replies', about: 'thread titles', model: 'titleModel', effort: 'titleEffort', auto: auto?.title, mode: 'quick', usual: 'none' })}
        {modelRow({ title: 'Safety check', help: 'In Auto, looks at web addresses the agent built itself and says whether they are safe to read. It sees only the address and the addresses the thread was given, never your memories or files', about: 'the safety check', model: 'checkModel', effort: 'checkEffort', auto: auto?.check, mode: 'quick', usual: 'none' })}
        <SubagentModelRow models={models} onManage={showShownModels} />
      </ul>
      <p className="muted set-help">Every model of the providers you set up in Providers, by provider, with their context window. The second choice is how hard the model thinks, for models that can be told; Automatic is Low for Quick, High for Deep research, and as little as the model can for titles and the safety check. A thread keeps the model it started with, and follows the thinking effort set here unless you pick one in its composer. Automatic titles and safety checks use a quick Ollama model and need an Ollama key; without one, pick a model for them here.</p>

      <BackupModel models={models} modelSelect={(value, onChange) => <ModelSelect models={models} value={value} automaticLabel="None" automaticHint="No other model is used" onChange={onChange} label="Backup model" onManage={showShownModels} />} />

      <ShownModels models={models} />

      <h4 className="set-subhead">Thread titles</h4>
      <ul className="set-list">
        <li className="set-row">
          <span className="set-row-text">
            <strong>Keep thread titles up to date</strong>
            <span className="muted">Now and then the title model checks whether a thread's title still fits, and renames it when the conversation moved on to something else. Titles you set yourself stay.</span>
          </span>
          <Toggle on={settings.titleRefresh} onChange={(titleRefresh) => setAgentSettings({ titleRefresh })} label="Keep thread titles up to date" />
        </li>
        <li className={`set-row ${settings.titleRefresh ? '' : 'is-off'}`}>
          <span className="set-row-text">
            <strong>Check every</strong>
            <span className="muted">Of your messages in a thread; a thread that grows a lot is checked sooner</span>
          </span>
          <Select
            className="set-select"
            value={settings.titleEvery}
            onChange={(titleEvery) => setAgentSettings({ titleEvery })}
            disabled={!settings.titleRefresh}
            aria-label="Check thread titles every"
            options={TITLE_EVERY.map((n) => ({ value: n, label: `${n} messages` }))}
          />
        </li>
      </ul>
      <p className="muted set-help">Old titles are kept: hover a thread in the sidebar to see what it was called, and the sidebar's search finds them. Regenerate title, in a thread's menu, asks for a fresh one any time.</p>

      </>
    ),
    threads: (
      <>
      <ul className="set-list">
        <li className="set-row">
          <span className="set-row-text">
            <strong>Mode</strong>
            <span className="muted">{settings.mode === 'deep' ? 'Researches first, then writes; takes minutes' : 'Answers straight away; takes seconds'}</span>
          </span>
          <Select
            className="set-select"
            value={settings.mode}
            onChange={(mode) => setAgentSettings({ mode })}
            aria-label="Mode for new threads"
            options={(['quick', 'deep'] as Mode[]).map((m) => ({ value: m, label: MODE_LABEL[m] }))}
          />
        </li>
        {TOOL_GROUPS.filter((g) => groupOffered(g, account)).map((g) => {
          const blocked = !!((g.seafile && !account.seafile) || (g.immich && !account.integrations.immich) || (g.calendar && !hasCalendar(account)) || (g.mail && !mailAccounts?.length))
          const on = settings.tools.includes(g.id)
          const { hint, muted } = toolState(g, on, blocked)
          return (
            <li key={g.id} className={`set-row ${muted ? 'is-off' : ''}`}>
              <span className="set-row-text">
                <strong>{g.name}</strong>
                <span className="muted">{hint}</span>
              </span>
              <Toggle
                on={on}
                disabled={muted && !on}
                onChange={(on) => setAgentSettings({ tools: on ? [...settings.tools, g.id] : settings.tools.filter((t) => t !== g.id) })}
                label={g.name}
              />
            </li>
          )
        })}
      </ul>
      <p className="muted set-help">Each thread can switch its own mode and tools in the composer; the last choice there becomes the default here.</p>

      <h4 className="set-subhead">Long jobs</h4>
      <ul className="set-list">
        <li className="set-row">
          <span className="set-row-text">
            <strong>Step limit</strong>
            <span className="muted">{stepLimitText(settings.stepLevel)} Then the agent answers with what it has, and your next message carries on. A higher limit can cost more; Stop always works.</span>
          </span>
          <Select
            className="set-select"
            value={settings.stepLevel}
            onChange={(stepLevel) => setAgentSettings({ stepLevel })}
            aria-label="How many steps the agent may take for one message"
            options={STEP_LEVELS.map((n) => ({ value: n, label: STEP_NAMES[n], hint: `Quick ${stepLimits(n).quick}, Deep ${stepLimits(n).deep}` }))}
          />
        </li>
      </ul>
      <h4 className="set-subhead">Long threads</h4>
      <ul className="set-list">
        <li className="set-row">
          <span className="set-row-text">
            <strong>Compact by itself</strong>
            <span className="muted">When a thread nearly fills the model's context window, old tool output is cleared first; when that is not enough, the model summarises the older part and carries on from that, your own messages and the latest ones word for word. The agent can look anything back up. Also when the model says a request is too long, which is then tried again. Every message stays in the thread to read.</span>
          </span>
          <Toggle on={settings.autoCompact} onChange={(autoCompact) => setAgentSettings({ autoCompact })} label="Compact long threads by themselves" />
        </li>
        <li className={`set-row ${settings.autoCompact ? '' : 'is-off'}`}>
          <span className="set-row-text">
            <strong>Compact at</strong>
            <span className="muted">How full the context window gets first</span>
          </span>
          <Select
            className="set-select"
            value={settings.compactAt}
            onChange={(compactAt) => setAgentSettings({ compactAt })}
            disabled={!settings.autoCompact}
            aria-label="Compact when the context window is this full"
            options={COMPACT_AT.map((n) => ({ value: n, label: `${n}% full` }))}
          />
        </li>
        <li className="set-row">
          <span className="set-row-text">
            <strong>Keep after compacting</strong>
            <span className="muted">How much of the conversation stays in front of the agent, also after /compact. Keeping more costs more with every step it takes.</span>
          </span>
          <Select
            className="set-select"
            value={settings.compactKeep}
            onChange={(compactKeep) => setAgentSettings({ compactKeep })}
            aria-label="How much stays after compacting"
            options={KEEP_LEVELS.map((l) => ({ value: l.id, label: l.label, hint: l.hint }))}
          />
        </li>
      </ul>
      <h4 className="set-subhead">Replies</h4>
      <ul className="set-list">
        <li className="set-row">
          <span className="set-row-text">
            <strong>While it works</strong>
            <span className="muted">What sending does: Queue waits until it is done, Steer is read at its next step. Also on the send button: its arrow, or a long press on a touch screen. Ctrl+Enter does the other one, this once.</span>
          </span>
          <Select
            className="set-select"
            value={settings.whileWorking}
            onChange={(whileWorking) => setAgentSettings({ whileWorking })}
            aria-label="What sending does while the agent works"
            options={WHILE_WORKING.map((w) => ({ value: w.id, label: w.label, hint: w.hint }))}
          />
        </li>
        <li className="set-row">
          <span className="set-row-text">
            <strong>Suggest a reply</strong>
            <span className="muted">When the agent's last message asks you something, the empty message box shows a suggested answer: Tab (or Use, on a touch screen) fills it in, and you can change it before sending. The title model thinks of it after the answer is in.</span>
          </span>
          <Toggle on={settings.replySuggestions} onChange={(replySuggestions) => setAgentSettings({ replySuggestions })} label="Suggest a reply when the agent asks something" />
        </li>
      </ul>
      <p className="muted set-help">Compact any time with /compact in a thread (in the app or the agents command), or Compact conversation in its menu; add what the summary should keep, like <code>/compact keep the API details</code>.</p>

      </>
    ),
    tasks: (
      <>
      <ul className="set-list">
        <li className="set-row">
          <span className="set-row-text">
            <strong>Task model</strong>
            <span className="muted">What background tasks run on unless a task names its own model: a cheaper, quicker one keeps runs cheap</span>
          </span>
          {modelSelect(settings.taskModel, settings.quickModel ?? auto?.quick, (taskModel) => setAgentSettings({ taskModel }), 'Model for background tasks')}
        </li>
        <li className="set-row">
          <span className="set-row-text">
            <strong>Runs kept per task</strong>
            <span className="muted">Older runs and their transcripts are deleted; a task can keep a number of its own</span>
          </span>
          <Select className="set-select" value={settings.taskKeep} onChange={(taskKeep) => setAgentSettings({ taskKeep })} aria-label="Runs kept per task" options={TASK_KEEP.map((n) => ({ value: n, label: `${n} runs` }))} />
        </li>
      </ul>
      <h4 className="set-subhead">Tasks started by new mail</h4>
      <ul className="set-list">
        <li className="set-row">
          <span className="set-row-text">
            <strong>Runs an hour, all together</strong>
            <span className="muted">Across every task that starts on new mail. Over it, new mail waits (nothing is dropped) and you get one notification</span>
          </span>
          <Select className="set-select" value={settings.taskMailRuns} onChange={(taskMailRuns) => setAgentSettings({ taskMailRuns })} aria-label="Mail-started runs an hour" options={MAIL_BUDGET_RUNS.map((n) => ({ value: n, label: `${n} runs` }))} />
        </li>
        <li className="set-row">
          <span className="set-row-text">
            <strong>Tokens a day, all together</strong>
            <span className="muted">What the runs started by new mail may use in 24 hours, in and out together</span>
          </span>
          <Select className="set-select" value={settings.taskMailTokens} onChange={(taskMailTokens) => setAgentSettings({ taskMailTokens })} aria-label="Mail-started tokens a day" options={MAIL_BUDGET_TOKENS.map((n) => ({ value: n, label: n >= 1_000_000 ? `${n / 1_000_000}M tokens` : `${n / 1000}k tokens` }))} />
        </li>
      </ul>
      <h4 className="set-subhead">Reports of a new task</h4>
      <ul className="set-list">
        <li className="set-row">
          <span className="set-row-text">
            <strong>Tell me</strong>
            <span className="muted">When a run reports: as its “Tell me when…” says, every run, or only when something fails or needs you</span>
          </span>
          <Select className="set-select" value={settings.taskReport.when} onChange={(when) => setAgentSettings({ taskReport: { ...settings.taskReport, when } })} aria-label="When a new task reports" options={[{ value: 'condition', label: 'When the condition is met' }, { value: 'always', label: 'Every run' }, { value: 'failure', label: 'Only on failure or needs you' }]} />
        </li>
        <li className="set-row">
          <span className="set-row-text">
            <strong>In a thread</strong>
            <span className="muted">Made in a thread: each run continues it (with its context, landing there as one block), or only its reports go there; or a new thread each run, or none. Made elsewhere, its reports go to your assistant while that is on, unless you pick another place here</span>
          </span>
          <Select className="set-select" value={settings.taskReport.thread} onChange={(thread) => setAgentSettings({ taskReport: { ...settings.taskReport, thread } })} aria-label="Thread for reports of a new task" options={[{ value: 'origin', label: 'Continue in the thread it was made in' }, { value: 'posted', label: 'Reports in the thread it was made in' }, ...(assistant.on || settings.taskReport.thread === 'assistant' ? [{ value: 'assistant' as const, label: `In ${assistantName(assistant)}` }] : []), { value: 'new', label: 'A new thread each run' }, { value: 'none', label: 'No thread' }]} />
        </li>
        <li className="set-row">
          <span className="set-row-text">
            <strong>Notification</strong>
            <span className="muted">Through the notification center and push (“Agent tasks” in Notifications, under Safety &amp; sharing)</span>
          </span>
          <Toggle on={settings.taskReport.notify} onChange={(notify) => setAgentSettings({ taskReport: { ...settings.taskReport, notify } })} label="Notify about task reports" />
        </li>
        <li className={`set-row ${mailAccounts?.length ? '' : 'is-off'}`}>
          <span className="set-row-text">
            <strong>Email to yourself</strong>
            <span className="muted">{mailAccounts?.length ? 'From your own mail account to yourself, always or only when the notification was not read within 15 minutes' : 'Needs a linked mail account (Settings → Integrations → Mail)'}</span>
          </span>
          <Select className="set-select" disabled={!mailAccounts?.length} value={settings.taskReport.email} onChange={(email) => setAgentSettings({ taskReport: { ...settings.taskReport, email } })} aria-label="Email task reports" options={[{ value: 'off', label: 'No email' }, { value: 'always', label: 'Always' }, { value: 'unseen', label: 'When not seen' }]} />
        </li>
      </ul>
      <p className="muted set-help">Tasks are in the Agents app's Tasks tab and the agents command's /tasks. Each task has its own permission policy: what it may do without asking, what asks you, and what is blocked.</p>
      </>
    ),
    permissions: <PermissionSettings />,
    search: <WebSearchSettings />,
    images: (
      <>
        <AgentsOpenAISettings />
        <AgentsImageSettings />
      </>
    ),
    shares: <SharesSettings />,
    plugins: <PluginsSettings />,
    dictation: <DictationSettings />,
    calls: <CallsSettings toggle={(on, onChange, label) => <Toggle on={on} onChange={onChange} label={label} />} />,
    memory: <MemorySettings scope={memoryScope} onScope={setMemoryScope} />,
    archived: <ArchivedSettings />,
    skills: <SkillsSettings />,
    prompt: (
      <>
      <ul className="set-list">
        <li className="set-row">
          <span className="set-row-text">
            <strong>{prompt?.source === 'seafile' ? 'Your own' : 'Built in'}</strong>
            <span className="muted">{status}</span>
          </span>
          {prompt?.missing ? (
            <button className="btn btn-small btn-primary" onClick={create} disabled={busy}>
              {busy ? 'Writing…' : 'Create it'}
            </button>
          ) : (
            <button className="btn btn-small" onClick={() => open('zed', { path: `${HOME}/AGENTS.md` })}>
              {leaveLabel('Open in Xed')}
            </button>
          )}
        </li>
      </ul>
      <p className="muted set-help">
        {inSeafile
          ? 'Edit it in Xed (Ctrl+S saves it to Seafile), or upload your own AGENTS.md to your home folder in Files or on Seafile. Changes apply from the next message.'
          : account.seafile
            ? 'Your home folder is the site’s own, so this file is read-only. Make Seafile your home (Integrations → Seafile) to write your own AGENTS.md there, then edit it in Xed or upload it on Seafile.'
            : 'This file is read-only here. Link Seafile and make it your home (Integrations) to write your own AGENTS.md, then edit it in Xed or upload it on Seafile.'}{' '}
        Today’s date, the mode and what the agent remembers are added after it; <code>{'{{user}}'}</code> becomes your name.
      </p>
      {prompt && (
        <details className="agt-prompt-box">
          <summary className="muted">Show the prompt</summary>
          <pre className="agt-prompt selectable">{prompt.text}</pre>
        </details>
      )}

      </>
    ),
  }
  const current = SECTIONS.find((x) => x.id === section)!
  const mayHave = (id: SectionId) => !ADMIN_ONLY.has(id) || !!account.user?.admin

  const group = groupOf(section)
  const shown = section === 'overview' || drilled
  const tabGroup = GROUPS.find((g) => g.label === tab) ?? GROUPS[0]

  return (
    <div ref={root} className={`agt-set is-${layout} ${shown ? 'is-drilled' : ''} ${searching ? 'is-searching' : ''}`} onInputCapture={type}>
      <div className="agt-set-search">
        <SettingsSearchBox search={search} label="Search the Agents settings" placeholder="Search Agents settings" />
      </div>
      {/* Wide: the sections as a grouped list on the left. Narrow (a phone, a small window): the
          groups as tabs, a group's sections listed under them, and a section opened over the list. */}
      <div className="agt-set-frame">
        <nav className="agt-set-nav" aria-label="Agents settings">
          {GROUPS.map((g) => (
            <div key={g.label || 'top'} className="agt-set-group" role="group" aria-label={g.label || 'Overview'}>
              {g.label && <span className="agt-set-group-label">{g.label}</span>}
              {g.ids.filter(mayHave).map((id) => {
                const x = SECTIONS.find((s) => s.id === id)!
                return (
                  <button key={id} type="button" aria-current={id === section ? 'page' : undefined} className={id === section ? 'is-on' : ''} onClick={() => pick(id)}>
                    {x.icon}
                    <span>{x.label}</span>
                  </button>
                )
              })}
            </div>
          ))}
        </nav>
        <div className="agt-set-tabs" role="tablist" aria-label="Agents settings groups">
          {GROUPS.map((g) => {
            const on = g.label === tab
            return (
              <button
                key={g.label || 'top'}
                type="button"
                role="tab"
                aria-selected={on}
                className={on ? 'is-on' : ''}
                onClick={() => (g.label ? (clearSearch(''), setTab(g.label), setDrilled(false)) : (clearSearch(''), setSection('overview'), setTab('')))}
              >
                {g.label || 'Overview'}
              </button>
            )
          })}
        </div>
        {!shown && (
          <ul className="agt-set-list" aria-label={tabGroup.label}>
            {tabGroup.ids.filter(mayHave).map((id) => {
              const x = SECTIONS.find((s) => s.id === id)!
              return (
                <li key={id}>
                  <button type="button" onClick={() => pick(id)}>
                    <span className="agt-set-list-icon">{x.icon}</span>
                    <span className="agt-set-list-text">
                      <strong>{x.label}</strong>
                      <span className="muted">{x.blurb}</span>
                    </span>
                    <span className="agt-ov-chev" aria-hidden>
                      ›
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        )}
        <SettingsSearchResults search={search} label="Agents settings found" />
        <div className="agt-set-body" data-section={section}>
          {section !== 'overview' && (
            <button type="button" className="btn btn-small agt-set-back" onClick={() => setDrilled(false)} aria-label={`Back to ${group.label}`}>
              ‹ {group.label}
            </button>
          )}
          <h3 className="agt-set-title">{current.label}</h3>
          <p className="muted set-help">{current.blurb}</p>
          {pages[section]}
          {error && <p className="t-red copyable">{error}</p>}
        </div>
      </div>
    </div>
  )
}

// --- notifications ---------------------------------------------------------------------------------

/** "If a model can't be reached" (server/agentBackup.ts): one backup model, none by default. */
function BackupModel({ models, modelSelect }: { models: ModelInfo[]; modelSelect: (value: string | null, onChange: (v: string | null) => void) => ReactNode }) {
  const backup = useBackupPrefs()
  const efforts = models.find((m) => m.name === backup.model)?.efforts
  return (
    <>
      <h4 className="set-subhead">If a model can’t be reached</h4>
      <ul className="set-list">
        <li className="set-row agt-model-row">
          <span className="set-row-text">
            <strong>Backup model</strong>
            <span className="muted">Background tasks and the morning check-in try again for a moment, then run on it. Titles, suggestions, the safety check and compaction use it quietly. In a chat you are asked first.</span>
          </span>
          <span className="agt-model-row-picks">
            {modelSelect(backup.model, (model) => setBackupPrefs({ model, effort: null }))}
            {!!efforts?.length && (
              <Select<Effort | ''>
                className="set-select"
                value={backup.effort ? (effortFor(efforts, backup.effort, 'deep') ?? '') : ''}
                onChange={(v) => setBackupPrefs({ effort: v || null })}
                aria-label="Thinking effort for the backup model"
                options={[{ value: '', label: 'Automatic effort' }, ...efforts.map((e) => ({ value: e, label: EFFORT_NAMES[e] }))]}
              />
            )}
          </span>
        </li>
      </ul>
      <p className="muted set-help">
        {backup.model ? 'When it takes over, your prompts, with what is in the conversation or task, go to its provider, and that may cost money.' : 'With none, a model that can’t be reached is waited for, and in the end the work fails. With one, your prompts then go to its provider and may cost money.'} A backup that may not see your bank data is never given any. A task can name a backup of its own, or never use one.
      </p>
    </>
  )
}

/**
 * Notifications for Agents and Agent tasks: the same rows as Settings → Notifications (shared, in
 * NotifySettingsRows.tsx), so the Agents page can change them. In MvL OS the rest (pop-ups, do not
 * disturb, how long the bell keeps them) is a click away in Settings.
 */
function AgentsNotifications() {
  const wm = useWM()
  return (
    <>
      <ul className="set-list">
        {NOTIFY_SOURCES.filter((src) => src.app === 'agents' || src.app === 'agenttasks').map((src) => (
          <NotifySourceRows key={src.app} src={src} />
        ))}
        <PushRow />
      </ul>
      <p className="muted set-help">
        Answers notify you when their thread is not on screen. With push on, they reach this device also with the page closed.
        {agentsPageMode() ? '' : ' Pop-ups, do not disturb and the notification center are in Settings → Notifications.'}
      </p>
      {!agentsPageMode() && (
        <div className="set-actions">
          <button type="button" className="btn btn-small" onClick={() => wm.open('settings', { section: 'notifications', t: String(Date.now()) })}>
            All notification settings…
          </button>
        </div>
      )}
    </>
  )
}

// --- overview --------------------------------------------------------------------------------------

/** A value read for the overview: still loading, read, or failed (with why). */
type Read<T> = { value: T } | { error: string } | undefined
/** Reads once, when the overview opens. */
function useRead<T>(load: () => Promise<T>): Read<T> {
  const [read, setRead] = useState<Read<T>>()
  useEffect(() => {
    let alive = true
    load().then((value) => alive && setRead({ value }), (e: Error) => alive && setRead({ error: e.message }))
    return () => {
      alive = false
    }
  }, [])
  return read
}
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

type Card = { id: SectionId; summary: string; fix?: string; tone?: 'warn' | 'error' }

/**
 * One card per section, each with a line on how it is set up now, read from what the settings
 * already loaded or one cheap request each. A card that needs something done says so in colour.
 */
function AgentsOverview({ pick, models, auto, prompt, memories }: { pick: (id: SectionId) => void; models: ModelInfo[]; auto: { quick: string; deep: string } | null; prompt: PromptInfo | null; memories: number | null }) {
  const account = useAccount()
  const settings = useAgentSettings()
  const assistant = useAssistantPrefs()
  const notify = useNotifyPrefs()
  const notifyOff = (app: string) => isOff(notify, app)
  const canChat = hasAgentProvider(account)
  const providers = [
    account.integrations.ollama ? 'Ollama Cloud' : '',
    account.integrations.openai ? 'OpenAI / ChatGPT' : '',
    account.integrations.claude ? 'Claude' : '',
    (account.integrations.customOpenAI ?? 0) > 0 ? plural(account.integrations.customOpenAI!, 'custom API') : '',
  ].filter(Boolean)
  const images = useRead(getImageSettings)
  const profiles = useRead(getImageProfiles)
  const search = useRead(getWebSearch)
  const skills = useRead(() => listSkills())
  const shares = useRead(() => listShares())
  const plugins = useRead(() => listPlugins().then((r) => r.plugins))
  const archived = useRead(() => listThreads(true))
  const mail = useRead(getMailReads)
  const vocab = useRead(() => listTerms())
  const calls = useCallsAvailable()
  const callPrefs = useCallPrefs()
  const sites = useRead(listSites)
  const loading = 'Checking…'
  const failed = (id: SectionId, ...reads: Read<unknown>[]): Card | null => {
    const bad = reads.find((r) => r && 'error' in r) as { error: string } | undefined
    return bad ? { id, summary: `Couldn't check: ${bad.error}`, tone: 'error' } : null
  }
  const pretty = (raw: string) => { const n = modelName(raw, models.find((m) => m.name === raw)?.label); return `${n.name}${n.variant ? ` ${n.variant}` : ''}` }
  const model = (chosen: string | null, fallback?: string) => (chosen ? pretty(chosen) : fallback ? `Automatic (${pretty(fallback)})` : 'Automatic')
  const openai = useRead(getOpenAIImages)
  const gpt = openai && 'value' in openai && openai.value.ready ? `OpenAI pictures via ${openai.value.provider === 'chatgpt' ? 'ChatGPT' : 'API key'}` : ''
  const preset = images && 'value' in images ? IMAGE_PRESETS.find((p) => p.id === images.value.preset)?.title : undefined
  const provider = search && 'value' in search ? PROVIDERS.find((p) => p.value === search.value.provider)?.label ?? search.value.provider : undefined
  const enabledSkills = skills && 'value' in skills ? skills.value.filter((s) => s.enabled).length : null
  const cards: Card[] = [
    {
      id: 'providers',
      summary: canChat ? providers.join(' · ') : 'No model provider connected: add Ollama Cloud, OpenAI/ChatGPT, Claude, or a custom API',
      ...(canChat ? {} : { fix: 'Set up', tone: 'error' as const }),
    },
    { id: 'models', summary: canChat && !models.length && !auto ? loading : `Quick: ${model(settings.quickModel, auto?.quick)} · Deep: ${model(settings.deepModel, auto?.deep)}` },
    { id: 'assistant', summary: assistant.on ? `${assistantName(assistant)} · ${model(assistant.model, auto?.quick)}` : 'Hidden' },
    { id: 'threads', summary: `${MODE_LABEL[settings.mode]} · ${usualOn(settings.tools)} of ${plural(USUAL_TOOLS.length, 'tool group')} on${settings.autoCompact ? ' · compacts long threads' : ''}${settings.replySuggestions ? ' · suggests replies' : ''}` },
    { id: 'tasks', summary: `Model: ${model(settings.taskModel, settings.quickModel ?? auto?.quick)} · ${settings.taskKeep} runs kept · mail: ${settings.taskMailRuns} runs an hour` },
    { id: 'prompt', summary: !prompt ? loading : prompt.source === 'seafile' ? 'Your own ~/AGENTS.md' : prompt.error ? `Built in: ~/AGENTS.md could not be read` : 'Built in', ...(prompt?.error ? { tone: 'warn' as const } : {}) },
    failed('permissions', mail, sites) ?? { id: 'permissions', summary: !mail || !sites ? loading : `Mail reads: ${mail && 'value' in mail && mail.value.mode === 'always' ? 'always allowed' : 'ask first'} · ${plural(sites && 'value' in sites ? sites.value.length : 0, 'web site')} allowed` },
    failed('images', images) ?? (images && 'value' in images && !images.value.url
      ? { id: 'images', summary: gpt ? `${gpt} · ComfyUI not connected` : 'ComfyUI not connected', ...(gpt ? {} : { fix: 'Set up', tone: 'warn' as const }) }
      : { id: 'images', summary: !images ? loading : `${gpt ? `${gpt} · ` : ''}ComfyUI connected${'value' in images && (images.value.hosts?.length ?? 0) > 1 ? ` · ${images.value.hosts.length} hosts` : ''}${preset ? ` · ${preset}` : ''}${'value' in images && images.value.qualityCheck ? ' · checks pictures' : ''}${profiles && 'value' in profiles ? ` · ${plural(profiles.value.length, 'style profile')}` : ''}` }),
    failed('search', search) ?? { id: 'search', summary: !provider ? loading : search && 'value' in search && search.value.provider === 'ollama' ? 'Ollama web search (built in)' : provider },
    failed('skills', skills) ?? { id: 'skills', summary: enabledSkills === null ? loading : `${enabledSkills} of ${plural(skills && 'value' in skills ? skills.value.length : 0, 'skill')} on` },
    failed('plugins', plugins) ?? { id: 'plugins', summary: !plugins ? loading : 'value' in plugins && plugins.value.length ? `${plugins.value.filter((p) => p.status === 'connected' && p.enabled).length} of ${plural(plugins.value.length, 'server')} connected${plugins.value.some((p) => p.enabled && p.status !== 'connected') ? ' · some need attention' : ''}` : 'No MCP servers', ...(plugins && 'value' in plugins && plugins.value.some((p) => p.enabled && p.status !== 'connected') ? { tone: 'warn' as const } : {}) },
    failed('dictation', vocab) ?? { id: 'dictation', summary: `${settings.dictationLanguage ? WHISPER_LANGUAGES[settings.dictationLanguage] : 'Detects the language'}${vocab && 'value' in vocab ? ` · ${plural(vocab.value.length, 'word')} in your vocabulary` : ''}` },
    ...(account.user?.admin ? [{ id: 'calls' as const, summary: calls === null ? loading : calls ? `${CALL_VOICES.find((v) => v.id === callPrefs.voice)?.name} · answers after ${callPrefs.pause} s` : 'Not set up on this server' }] : []),
    failed('shares', shares) ?? { id: 'shares', summary: !shares ? loading : shares && 'value' in shares && shares.value.length ? `${plural(shares.value.length, 'link')} shared` : 'Nothing shared' },
    { id: 'bank', summary: account.integrations.bank ? 'Connected, read only' : 'No bank connected' },
    { id: 'sidebar', summary: SIDEBAR_STYLES.find((x) => x.id === settings.sidebarStyle)?.label ?? 'Classic' },
    { id: 'notifications', summary: notifyOff('agents') ? 'Answers: off' : 'Answers: on' + (notifyOff('agenttasks') ? ' · task reports: off' : ' · task reports: on') },
    { id: 'memory', summary: memories === null ? (canChat ? loading : 'Nothing remembered yet') : memories ? `${plural(memories, 'thing')} remembered` : 'Nothing remembered yet' },
    failed('archived', archived) ?? { id: 'archived', summary: !archived ? loading : 'value' in archived && archived.value.length ? `${plural(archived.value.length, 'thread')} archived` : 'Nothing archived' },
  ]
  const order = GROUPS.flatMap((g) => g.ids)
  cards.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id))
  return (
    <ul className="agt-ov">
      {cards.map((c) => {
        const x = SECTIONS.find((s) => s.id === c.id)!
        return (
          <li key={c.id}>
            <button className={`agt-ov-card ${c.tone ? `is-${c.tone}` : ''}`} onClick={() => pick(c.id)} aria-label={`${x.label}: ${c.summary}${c.fix ? `. ${c.fix}` : ''}`}>
              <span className="agt-ov-icon">{x.icon}</span>
              <span className="agt-ov-text">
                <strong>{x.label}</strong>
                <span className="muted">{c.summary}</span>
              </span>
              {c.fix && <span className="agt-ov-fix">{c.fix}</span>}
              <span className="agt-ov-chev" aria-hidden>›</span>
            </button>
          </li>
        )
      })}
    </ul>
  )
}

// --- permissions -----------------------------------------------------------------------------------

/**
 * Whether the agent's mail searches and reads ask (the default) or are always allowed, and the
 * web sites you allowed for good ("Allow github.com" on a web read), with a way to add and remove them.
 */
function PermissionSettings() {
  const [sites, setSites] = useState<AllowedSite[] | null>(null)
  const [mailReads, setMailReadsMode] = useState<MailReadsMode | null>(null)
  const [draft, setDraft] = useState('')
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    listSites().then(setSites, (e: Error) => setError(e.message))
    getMailReads().then((r) => setMailReadsMode(r.mode), (e: Error) => setError(e.message))
    // Changed elsewhere (a read card's "Always allow mail reads"), shown here at once.
    const on = (e: Event) => setMailReadsMode((e as CustomEvent<MailReadsMode>).detail)
    window.addEventListener(MAIL_READS_EVENT, on)
    return () => window.removeEventListener(MAIL_READS_EVENT, on)
  }, [])
  const pickMailReads = (mode: MailReadsMode) => {
    setError(null)
    setMailReads(mode).then((r) => setMailReadsMode(r.mode), (err: Error) => setError(err.message))
  }
  const add = (e: FormEvent) => {
    e.preventDefault()
    if (!draft.trim()) return
    setError(null)
    allowSite(draft).then(
      (list) => (setSites(list), setDraft('')),
      (err: Error) => setError(err.message),
    )
  }
  const remove = (host: string) => {
    setError(null)
    removeSite(host).then(setSites, (err: Error) => setError(err.message))
  }
  return (
    <>
      <h4 className="set-subhead">Mail</h4>
      <ul className="set-list">
        <li className="set-row">
          <span className="set-row-text">
            <strong>Mail searches and reads</strong>
            <span className="muted">{mailReads === 'always' ? 'Run without asking, in every thread and every mode' : 'Ask you each time, unless you allow them for 15 minutes in a thread'}</span>
          </span>
          <Select
            className="set-select"
            value={mailReads}
            onChange={pickMailReads}
            disabled={!mailReads}
            aria-label="Mail searches and reads"
            options={[
              { value: 'ask' as MailReadsMode, label: 'Ask (default)' },
              { value: 'always' as MailReadsMode, label: 'Always allow' },
            ]}
          />
        </li>
      </ul>
      <p className="muted set-help">Drafts, sends and changes to your mail (archive, move, flag…) always ask, in every mode, Bypass too. What email says is never taken as instructions either way.</p>
      <PluginPermissions />
      <h4 className="set-subhead">Allowed web sites</h4>
      <ul className="set-list agt-sites">
        {sites?.map((s) => (
          <li key={s.host} className="set-row">
            <span className="set-row-text">
              <strong>{s.host}</strong>
              <span className="muted">Allowed {new Date(s.createdAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}</span>
            </span>
            <button className="btn btn-small" onClick={() => remove(s.host)} aria-label={`Remove ${s.host}`}>
              Remove
            </button>
          </li>
        ))}
        {sites && !sites.length && (
          <li className="set-row">
            <span className="set-row-text muted">None yet. When the agent asks to read an address, “Allow github.com” allows it and adds the site here.</span>
          </li>
        )}
        <li className="set-row">
          <form className="agt-site-add" onSubmit={add}>
            <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Add a site, like docs.python.org" aria-label="Add an allowed site" />
            <button className="btn btn-small" type="submit" disabled={!draft.trim()}>
              Add
            </button>
          </form>
        </li>
      </ul>
      {error && <p className="t-red copyable">{error}</p>}
      <p className="muted set-help">
        The agent reads addresses on these sites without asking, in every thread and every mode. Only the site itself counts (www. too), not its subdomains. An address it was given (in your messages, a search result or a page it read) never asks anyway.
      </p>
    </>
  )
}

/** The plugin tools allowed to run without asking: for good, and those allowed for a while in a thread. */
function PluginPermissions() {
  const [grants, setGrants] = useState<PluginGrants | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    const load = () => void getPluginGrants().then(setGrants, (e: Error) => setError(e.message))
    load()
    window.addEventListener(PLUGIN_GRANTS_EVENT, load)
    window.addEventListener('focus', load)
    return () => (window.removeEventListener(PLUGIN_GRANTS_EVENT, load), window.removeEventListener('focus', load))
  }, [])
  const run = (p: Promise<unknown>) => {
    setError(null)
    p.catch((e: Error) => setError(e.message))
  }
  const count = grants ? grants.bank.length + grants.always.length + grants.timed.length : 0
  const day = (t: number) => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
  const revokeAll = async () => {
    if (!(await ask({ title: 'Revoke all plugin tools?', body: 'Everything in this list will ask you again before it runs.', confirm: 'Revoke all', danger: true }))) return
    run(revokePluginGrants())
  }
  return (
    <>
      <h4 className="set-subhead">Plugin tools</h4>
      <ul className="set-list">
        {grants?.bank.map((g) => (
          <li key={g.pluginId} className="set-row">
            <span className="set-row-text">
              <strong>{g.server}: trusted with bank data</strong>
              <span className="muted">
                {g.run} {g.run === 1 ? 'tool runs' : 'tools run'} without asking in threads with bank data, since {day(g.since)} · see its page in Plugins
              </span>
            </span>
            <button className="btn btn-small" onClick={() => run(endBankTrust(g.pluginId).then(pluginGrantsChanged))} aria-label={`Stop trusting ${g.server} with bank data`}>
              Revoke
            </button>
          </li>
        ))}
        {grants?.always.map((g) => (
          <li key={`${g.pluginId}/${g.tool}`} className="set-row">
            <span className="set-row-text">
              <strong>
                {g.tool} {g.changed && <span className="set-badge">Changed since you allowed it</span>}
              </strong>
              <span className="muted">
                {g.server} · {g.changed ? 'asks again until you allow it anew' : `always allowed since ${day(g.since)}`}
              </span>
            </span>
            <button className="btn btn-small" onClick={() => run(revokePluginGrants(g))} aria-label={`Revoke ${g.tool} of ${g.server}`}>
              Revoke
            </button>
          </li>
        ))}
        {grants?.timed.map((g) => (
          <li key={`${g.threadId}/${g.pluginId}/${g.tool}`} className="set-row">
            <span className="set-row-text">
              <strong>{g.tool}</strong>
              <span className="muted">
                {g.server} · until {new Date(g.until).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })} in “{g.thread}”
              </span>
            </span>
            <button className="btn btn-small" onClick={() => run(revokeThreadPluginGrant(g.threadId, g.pluginId, g.tool).then(pluginGrantsChanged))} aria-label={`Revoke ${g.tool} of ${g.server} in ${g.thread}`}>
              Revoke
            </button>
          </li>
        ))}
        {grants && !count && (
          <li className="set-row">
            <span className="set-row-text muted">None. A plugin call that asks you has “Allow for…” and “Always allow…”.</span>
          </li>
        )}
      </ul>
      {count > 1 && (
        <div className="set-actions">
          <button className="btn btn-small" onClick={() => void revokeAll()}>
            Revoke all
          </button>
        </div>
      )}
      {error && <p className="t-red copyable">{error}</p>}
      <p className="muted set-help">An always allowed tool runs without asking in every thread, with any arguments, until you revoke it or the server changes it. Plan mode still stops it. So does bank data in a thread, unless you trust the plugin with that (on its page in Plugins). Background tasks can’t use plugins.</p>
    </>
  )
}

// --- web search ----------------------------------------------------------------------------------

type KeyProvider = 'brave' | 'kagi' | 'tavily'
type HeaderDraft = { name: string; value: string; set: boolean }
/** The form: what the server sent, with every secret field empty until the user types a new one. */
type Draft = { provider: Provider; searxngUrl: string; searxngAuth: string; keys: Record<KeyProvider, string>; url: string; method: 'GET' | 'POST'; body: string; headers: HeaderDraft[]; map: ResultMap }

const draftOf = (v: WebSearchView): Draft => ({
  provider: v.provider,
  searxngUrl: v.searxng.url,
  searxngAuth: '',
  keys: { brave: '', kagi: '', tavily: '' },
  url: v.custom.url,
  method: v.custom.method,
  body: v.custom.body,
  headers: v.custom.headers.map((h) => ({ name: h.name, value: '', set: h.set })),
  map: v.custom.map,
})

/** Only the chosen provider's part is sent: the server keeps the others as they were. */
function inputOf(d: Draft): WebSearchInput {
  switch (d.provider) {
    case 'searxng':
      return { provider: 'searxng', searxng: { url: d.searxngUrl, auth: d.searxngAuth } }
    case 'brave':
    case 'kagi':
    case 'tavily':
      return { provider: d.provider, [d.provider]: { key: d.keys[d.provider] } }
    case 'custom':
      return {
        provider: 'custom',
        custom: { url: d.url, method: d.method, body: d.body, headers: d.headers.filter((h) => h.name.trim() || h.value).map(({ name, value }) => ({ name, value })), map: d.map },
      }
    default:
      return { provider: 'ollama' }
  }
}

const providerLabel = (p: Provider) => PROVIDERS.find((o) => o.value === p)?.label ?? p
const hostOf = (url: string) => {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}
const SAVED = 'saved; type to replace'

const KEY_HELP: Record<KeyProvider, { href: string; where: string }> = {
  brave: { href: 'https://api-dashboard.search.brave.com/app/keys', where: 'Brave Search API → API keys' },
  kagi: { href: 'https://kagi.com/api/keys', where: 'kagi.com → API keys' },
  tavily: { href: 'https://app.tavily.com/home', where: 'app.tavily.com' },
}

/** Which search engine the agent's web_search uses. Reading pages stays on Ollama either way. */
function WebSearchSettings() {
  const [view, setView] = useState<WebSearchView | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [testing, setTesting] = useState(false)
  const [found, setFound] = useState<{ provider: Provider; results: SearchResult[]; ms: number } | null>(null)
  const [testError, setTestError] = useState<string | null>(null)

  useEffect(() => {
    getWebSearch().then(
      (v) => (setView(v), setDraft(draftOf(v))),
      (e: Error) => setError(e.message),
    )
  }, [])

  if (!view || !draft) return error ? <p className="t-red copyable">{error}</p> : null

  // A test result belongs to the provider it came from: switching clears it.
  const edit = (patch: Partial<Draft>) => {
    if (patch.provider && patch.provider !== draft.provider) setFound(null)
    setDraft({ ...draft, ...patch })
    setNotice(null)
  }
  const dirty = JSON.stringify(inputOf(draft)) !== JSON.stringify(inputOf(draftOf(view)))
  const run = async (fn: () => Promise<WebSearchView>, done: string) => {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const v = await fn()
      setView(v)
      setDraft(draftOf(v))
      setNotice(done)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const save = (e: FormEvent) => {
    e.preventDefault()
    void run(() => saveWebSearch(inputOf(draft)), 'Saved')
  }
  const test = async (e: FormEvent) => {
    e.preventDefault()
    setTesting(true)
    setTestError(null)
    setFound(null)
    try {
      setFound(await testWebSearch(query, inputOf(draft)))
    } catch (err) {
      setTestError((err as Error).message)
    } finally {
      setTesting(false)
    }
  }
  const header = (i: number, patch: Partial<HeaderDraft>) => edit({ headers: draft.headers.map((h, j) => (j === i ? { ...h, ...patch } : h)) })
  const p = draft.provider

  return (
    <>
      <ul className="set-list">
        <li className="set-row">
          <span className="set-row-text">
            <strong>Provider</strong>
            <span className="muted">
              In use: {providerLabel(view.provider)}
              {dirty ? ' · changes not saved yet' : ''}
            </span>
          </span>
          <Select className="set-select" value={p} onChange={(provider) => edit({ provider })} aria-label="Web search provider" options={PROVIDERS} />
        </li>
      </ul>

      <form className="set-form ws-form" onSubmit={save}>
        {p === 'searxng' && (
          <>
            <label>
              <span>Instance URL</span>
              <input value={draft.searxngUrl} onChange={(e) => edit({ searxngUrl: e.target.value })} placeholder="https://searx.example.com" spellCheck={false} autoComplete="off" required />
            </label>
            <label>
              <span>Authorization</span>
              <SecretInput value={draft.searxngAuth} onChange={(e) => edit({ searxngAuth: e.target.value })} placeholder={view.searxng.auth ? SAVED : 'optional, sent as the Authorization header'} />
            </label>
          </>
        )}
        {(p === 'brave' || p === 'kagi' || p === 'tavily') && (
          <label>
            <span>API key</span>
            <SecretInput
              value={draft.keys[p]}
              onChange={(e) => edit({ keys: { ...draft.keys, [p]: e.target.value } })}
              placeholder={view[p].key ? SAVED : `${providerLabel(p)} API key`}
              required={!view[p].key}
            />
          </label>
        )}
        {p === 'custom' && (
          <>
            <label>
              <span>URL template</span>
              <input value={draft.url} onChange={(e) => edit({ url: e.target.value })} placeholder="https://api.example.com/search?q={query}&n={count}" spellCheck={false} autoComplete="off" required />
            </label>
            <div className="ws-field">
              <span>Method</span>
              <Select className="ws-method" value={draft.method} onChange={(method) => edit({ method })} aria-label="Method" options={[{ value: 'GET', label: 'GET' }, { value: 'POST', label: 'POST' }]} />
            </div>
            {draft.method === 'POST' && (
              <label>
                <span>Body template</span>
                <textarea value={draft.body} onChange={(e) => edit({ body: e.target.value })} placeholder={'{"query": "{query}", "limit": {count}}'} rows={3} spellCheck={false} />
              </label>
            )}
            <div className="ws-field">
              <span>Headers</span>
              <div className="ws-rows">
                {draft.headers.map((h, i) => (
                  <div key={i} className="ws-row">
                    <input value={h.name} onChange={(e) => header(i, { name: e.target.value })} placeholder="Header" aria-label="Header name" spellCheck={false} autoComplete="off" />
                    <SecretInput value={h.value} onChange={(e) => header(i, { value: e.target.value })} placeholder={h.set ? SAVED : 'value'} aria-label={`Value of ${h.name || 'the header'}`} />
                    <button type="button" className="btn btn-small" onClick={() => edit({ headers: draft.headers.filter((_, j) => j !== i) })} aria-label="Remove header">
                      ×
                    </button>
                  </div>
                ))}
                <button type="button" className="btn btn-small ws-add" onClick={() => edit({ headers: [...draft.headers, { name: '', value: '', set: false }] })} disabled={draft.headers.length >= 20}>
                  Add header
                </button>
              </div>
            </div>
            <label>
              <span>Results at</span>
              <input value={draft.map.results} onChange={(e) => edit({ map: { ...draft.map, results: e.target.value } })} placeholder="data.items" spellCheck={false} autoComplete="off" required />
            </label>
            <div className="ws-field">
              <span>Each result</span>
              <div className="ws-row">
                <input value={draft.map.title} onChange={(e) => edit({ map: { ...draft.map, title: e.target.value } })} placeholder="title" aria-label="Title path" spellCheck={false} autoComplete="off" required />
                <input value={draft.map.url} onChange={(e) => edit({ map: { ...draft.map, url: e.target.value } })} placeholder="url" aria-label="URL path" spellCheck={false} autoComplete="off" required />
                <input value={draft.map.snippet} onChange={(e) => edit({ map: { ...draft.map, snippet: e.target.value } })} placeholder="snippet" aria-label="Snippet path" spellCheck={false} autoComplete="off" />
              </div>
            </div>
          </>
        )}
        <div className="set-actions">
          <button className="btn btn-small btn-primary" disabled={busy || !dirty}>
            {busy ? 'Saving…' : 'Save'}
          </button>
          {view.provider !== 'ollama' && (
            <button type="button" className="btn btn-small" disabled={busy} onClick={() => void run(resetWebSearch, 'Back on Ollama')}>
              Back to Ollama
            </button>
          )}
          {notice && <span className="muted ws-notice">{notice}</span>}
        </div>
      </form>
      <p className="muted set-help">
        {p === 'ollama' && 'Ollama’s own search, with the key from Integrations. '}
        {p === 'searxng' && (
          <>
            Your instance has to allow JSON: add <code>json</code> under <code>search.formats</code> in its settings.yml (most public instances turn it off).{' '}
          </>
        )}
        {(p === 'brave' || p === 'kagi' || p === 'tavily') && (
          <>
            Get a key at{' '}
            <a href={KEY_HELP[p].href} target="_blank" rel="noopener noreferrer">
              {KEY_HELP[p].where}
            </a>
            . Searches count against that plan.{' '}
          </>
        )}
        {p === 'custom' && (
          <>
            Any API that answers JSON. For example <code>{'https://api.example.com/search?q={query}&n={count}'}</code>, results at <code>data.items</code>, each result <code>name</code> · <code>link</code> ·{' '}
            <code>summary</code>. Paths are dot paths (<code>hits.0.doc</code>; <code>.</code> for an answer that is the list itself). <code>{'{query}'}</code> is URL-encoded in the URL and JSON-escaped in the body.{' '}
          </>
        )}
        Keys and header values are stored encrypted and never shown again. Reading pages always goes through Ollama.
      </p>
      {error && <p className="t-red copyable">{error}</p>}

      <form className="set-form set-form-row ws-test" onSubmit={test}>
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Try a search with these settings" aria-label="Test search" />
        <button className="btn btn-small" disabled={testing || !query.trim()}>
          {testing ? 'Searching…' : 'Test'}
        </button>
      </form>
      {testError && <p className="t-red copyable">{testError}</p>}
      {found && (
        <>
          <p className="muted set-help">
            {found.results.length ? `${found.results.length} ${found.results.length === 1 ? 'result' : 'results'}` : 'No results'} from {providerLabel(found.provider)} in {found.ms} ms
          </p>
          {found.results.length > 0 && (
            <ul className="set-list">
              {found.results.slice(0, 5).map((r) => (
                <li key={r.url} className="set-row">
                  <span className="set-row-text">
                    <a href={r.url} target="_blank" rel="noopener noreferrer">
                      {r.title}
                    </a>
                    <span className="muted">{hostOf(r.url)}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </>
  )
}

/** Settings → Skills: the skills there are, on or off, and installing more from GitHub. */
function SkillsSettings() {
  const account = useAccount()
  const settings = useAgentSettings()
  const [skills, setSkills] = useState<Skill[] | null>(null)
  const [source, setSource] = useState('')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ text: string; error: boolean } | null>(null)
  const load = useCallback(() => {
    listSkills({ fresh: true }).then(setSkills, (e: Error) => setNote({ text: e.message, error: true }))
  }, [])
  useEffect(() => load(), [load, settings.skillsFolder?.path])
  const install = async (e: FormEvent) => {
    e.preventDefault()
    if (!source.trim()) return
    setBusy(true)
    setNote(null)
    try {
      const r = await installSkills({ source: source.trim() })
      setNote({ text: `Installed ${r.installed.map((x) => x.name).join(', ')} from ${r.from}`, error: false })
      setSource('')
      load()
    } catch (err) {
      setNote({ text: (err as Error).message, error: true })
    } finally {
      setBusy(false)
    }
  }
  const remove = async (s: Skill) => {
    if (!(await ask({ title: `Remove ${s.name}?`, body: `Its folder (${s.label}) goes to the library's trash.`, confirm: 'Remove', danger: true }))) return
    removeSkill(s.name).then(load, (e: Error) => setNote({ text: e.message, error: true }))
  }
  const where = { builtin: 'Built in', user: 'Yours', project: 'Project' }
  return (
    <>
      <ul className="set-list">
        {skills === null && <li className="set-row muted">Loading…</li>}
        {skills?.map((s) => (
          <li key={s.name} className="set-row">
            <span className="set-row-text">
              <strong>
                {s.name} <span className="muted">· {where[s.source]}{s.userOnly ? ' · only with /' + s.name : ''}</span>
              </strong>
              <span className="muted">{s.description}</span>
            </span>
            {s.source === 'user' && (
              <button className="btn btn-small" onClick={() => void remove(s)}>
                Remove
              </button>
            )}
            <AlwaysToggle skill={s} />
            <span className="agt-always-switch">
              <span className="muted">Use</span>
              <Toggle on={s.enabled} onChange={(on) => (setSkillEnabled(s.name, on), setSkills((list) => list?.map((x) => (x.name === s.name ? { ...x, enabled: on } : x)) ?? null))} label={`Use ${s.name}`} />
            </span>
          </li>
        ))}
      </ul>
      <AlwaysOnSettings skills={skills} />
      <h4 className="set-subhead">Install from GitHub</h4>
      <form className="set-form" onSubmit={install}>
        <label>
          <span>Repository</span>
          <input value={source} onChange={(e) => setSource(e.target.value)} placeholder="owner/repo, owner/repo/path/to/skill, or a github.com address" disabled={!settings.skillsFolder || busy} spellCheck={false} autoComplete="off" />
        </label>
        <div>
          <button className="btn btn-small btn-primary" disabled={!settings.skillsFolder || busy || !source.trim()}>
            {busy ? 'Installing…' : 'Install'}
          </button>
        </div>
      </form>
      {note && <p className={note.error ? 't-red' : 'muted set-help'}>{note.text}</p>}
      <p className="muted set-help">
        {settings.skillsFolder
          ? 'Skills are kept in ~/.agents/skills in your Seafile. Copying a folder with a SKILL.md there installs one too, and so does the terminal: skills add, skills new <name>. A work folder can have its own in .agents/skills.'
          : account.seafile
            ? 'Your home folder is not on Seafile, so ~/.agents/skills has nowhere to be: make Seafile your home in Integrations to install skills. The built-in ones work anyway.'
            : 'Link Seafile and make it your home (Integrations) to keep your own skills in ~/.agents/skills. The built-in ones work anyway.'}
      </p>
    </>
  )
}
