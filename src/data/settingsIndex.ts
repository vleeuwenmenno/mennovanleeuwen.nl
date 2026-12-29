// Every single setting there is, for the search in Settings and in the Agents settings
// (src/apps/SettingsSearch.tsx). It loads only when somebody searches, and names no component, so
// it keeps the panes themselves out of what loads.
//
// ADDING A SETTING: add it here, under its place and heading, with its title as it is on screen, a
// short description, its choices, and the other words people would type for it (`words`). A renamed
// setting is renamed here too. `pnpm check:settings-search` opens every pane and section, and fails
// on a setting that isn't here or an entry that leads nowhere.

import { DOCK_MODES } from '../os/dockPrefs'
import { THEMES } from '../os/omarchyThemes'
import { ACCENTS, DARK_THEMES, LIGHT_THEMES, themeLabel } from '../os/theme'
import { START_WINDOWS } from '../os/startup'
import { DRAG_KEYS } from '../os/modDrag'
import { VIEWS } from '../apps/calendar/time'
import { AMP_PRESETS, FILES_SORTS, FILES_VIEWS } from './appPrefs'
import { COMPACT_AT, SIDEBAR_STYLES, TASK_KEEP, TITLE_EVERY, TOOL_GROUPS } from './agents'
import { SURFACES } from './agentSkillRules'
import { KEEP_LEVELS } from './compactKeep'
import { HOME_CURRENCIES } from './currency'
import { FURIGANA_MODES, FURIGANA_SIZES } from './furigana'
import { IMAGE_PRESETS } from './imageModels'
import { LIMITS } from './limits'
import { NOTEBOOK_OPEN } from './notebookPrefs'
import { ACTIVITY_WINDOWS, CALENDAR_LEADS, KEEP, NOTIFY_SOURCES } from './notifySources'
import { ENGINES } from './searchEngine'
import { CALL_PAUSES, CALL_VOICES } from './callPrefs'
import { ANSWERS_KEEP, CATEGORIES, CTRL_SPACE, RECENT_COUNTS, START_SECTIONS } from './spotlightPrefs'
import { FAMILY_LABEL } from './videoModels'
import { PROVIDERS as SEARCH_PROVIDERS } from './websearch'
import type { Setting } from './settingsSearch'

type Extra = Omit<Setting, 'id' | 'pane' | 'sub' | 'section' | 'group' | 'name' | 'text'> & { /** The row it is folded under */ under?: string }
type One = { name: string; text?: string; in?: One[] } & Extra
type Place = { pane: string; sub?: string; section?: string; needs?: Setting['needs'] }

/** One setting. */
const s = (name: string, text?: string, extra: Extra = {}): One => ({ name, text, ...extra })
/** A heading, which is found itself, and the settings under it. */
const g = (name: string, text: string, inside: One[], extra: Extra = {}): One => ({ name, text, heading: true, ...extra, in: inside })

const slug = (v: string) => v.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '')
function at(place: Place, list: One[]): Setting[] {
  const { needs = [], ...where } = place
  const base = [place.pane, place.section ?? place.sub].filter(Boolean).join('/')
  const flat = ({ in: _, under, ...one }: One, heading?: string): Setting => {
    const group = under ?? heading
    return {
      ...where,
      ...one,
      ...(group ? { group } : {}),
      id: `${base}/${group ? `${slug(group)}/` : ''}${slug(one.name)}${one.heading ? '/' : ''}`,
      needs: [...needs, ...(one.needs ?? [])],
    }
  }
  // A heading over a setting by the same name is found as that setting.
  return list.flatMap((one) => [...(one.in?.some((x) => x.name === one.name) ? [] : [flat(one)]), ...(one.in ?? []).map((x) => flat({ ...x, needs: [...(one.needs ?? []), ...(x.needs ?? [])] }, one.name))])
}
const labels = (list: readonly (readonly [unknown, string, ...unknown[]])[]) => list.map((x) => x[1])

// --- shared by several places --------------------------------------------------------------------

/** One app's notifications: its row, and its kinds behind Choose…. */
const notifySource = (app: string): One[] => {
  const src = NOTIFY_SOURCES.find((x) => x.app === app)!
  // The Minecraft server and activity only notify on the CV page (src/os/notifyPrefs.ts).
  const needs: Setting['needs'] = src.account ? ['user'] : app === 'minecraft' || app === 'activity' ? ['cv'] : []
  const row = s(src.label, src.kinds.length === 1 ? src.kinds[0].hint : `Notifications of ${src.label}: ${src.kinds.map((k) => k.label.toLowerCase()).join(', ')}`, { needs, words: 'notifications notify alerts pop-ups push mute silence' })
  const kinds = src.kinds.length === 1 ? [] : src.kinds.map((k) => s(k.label, `${src.label}: ${k.hint}`, { needs, under: src.label, via: [src.label], on: src.label, words: `${src.label} notifications notify alerts push` }))
  return [row, ...kinds]
}
const push = s('Push notifications on this device', 'Answers, questions and reminders reach this device, also with MvL OS closed. On an iPhone or iPad, add it to the Home Screen first.', { words: 'push phone mobile lock screen test turn on alerts notify background', needs: ['user'] })

const appRows: One[] = [
  s('Check for update & reload', 'Loads the newest version, if there is one.', { words: 'update upgrade refresh restart version stuck old', needs: ['cloudApp'] }),
  s('Clear cache & reload', 'If the app shows an old or broken page. You stay signed in.', { words: 'reset storage broken stuck old offline', needs: ['cloudApp'] }),
]

/** OpenAI-compatible endpoints: in Agents → Providers and in Integrations. */
const customApi: One[] = [
  s('Custom API', 'Strata API, vLLM, llama.cpp, LM Studio, LiteLLM, OpenRouter or any OpenAI-compatible server: add, test, change or remove one.', { many: true, on: 'Add endpoint', words: 'own local model server endpoint ollama self-hosted openrouter lm studio netbird base url add' }),
  s('Name', 'What a custom API is called in the model picker.', { via: ['Add endpoint'], words: 'custom api endpoint label' }),
  s('Base URL', 'The address of an OpenAI-compatible server. /v1 is added when missing.', { via: ['Add endpoint'], words: 'custom api endpoint address host server v1 link' }),
  s('API key (optional)', 'The key a custom API asks for, stored encrypted; leave it blank when none is needed.', { via: ['Add endpoint'], words: 'custom endpoint token secret password bearer' }),
  s('Models (optional)', 'Models of a custom API that its own list leaves out: the model id, a label, the context window, whether it sees images and thinks, and its thinking efforts.', { via: ['Add endpoint'], words: 'custom api endpoint add model context length vision thinking effort' }),
]

const image: One[] = [
  g('ComfyUI hosts', 'One or more ComfyUI servers. The default is tried first; each host keeps its own models, LoRAs and observations.', [
    s('Name', 'What a ComfyUI host is called.', { words: 'comfyui host label' }),
    s('ComfyUI URL', 'The address of your ComfyUI server.', { words: 'host address server link connect gpu stable diffusion' }),
    s('Bearer token', 'Optional: sent to a ComfyUI host that asks for one, stored encrypted.', { words: 'comfyui password secret authorization key' }),
    s('Default', 'The ComfyUI host that is tried first.', { words: 'comfyui host preferred' }),
    s('Add host', 'Another ComfyUI server.', { words: 'comfyui second gpu server connect' }),
    s('Save & discover models', 'Saves the hosts and reads which models they have.', { words: 'comfyui connect refresh models list' }),
    s('Disconnect all', 'Forgets every ComfyUI host and its token.', { words: 'comfyui remove unlink reset' }),
  ], { words: 'comfy ui connection server gpu image generation stable diffusion' }),
  g('Defaults', 'What a new picture is made with, and when agents ask first.', [
    s('Ask before generating images', 'Off: agents generate images straight away in every mode except Plan. On: each image waits for your approval, showing its settings.', { words: 'approve confirm permission pictures' }),
    s('Save image observations', 'A short, cautious note after an image or your feedback, kept with your account under Memory → Images/Learnings and read for later pictures.', { words: 'learn learnings notes memory feedback pictures' }),
    s('Ask before saving an observation', 'Off: observations save without asking. On: each write waits for approval, except in Bypass.', { words: 'approve confirm learnings notes memory' }),
    s('Observations', 'Every saved observation with its picture, source and settings: search, filter and delete them.', { words: 'learnings notes delete browse overview' }),
    s('Workflow', 'The kind of model pictures are made with, and the settings that go with it.', { options: IMAGE_PRESETS.map((p) => p.title), words: 'preset stable diffusion sdxl flux krea sampler steps cfg' }),
    s('Checkpoint', 'The model file pictures are made with, or Auto.', { find: ['Checkpoint', 'Diffusion model'], options: ['Auto', 'Manual'], words: 'diffusion model image model default' }),
    s('Text encoder', 'The text encoder a diffusion model runs with, or Auto.', { find: /^text encoder/, on: 'Workflow', options: ['Auto', 'Manual'], words: 'clip t5 qwen' }),
    s('VAE', 'The VAE a diffusion model runs with, or Auto.', { on: 'Workflow', options: ['Auto', 'Manual'], words: 'decoder' }),
    s('Use recommended assets', 'Back to the model, text encoder and VAE picked for you.', { words: 'automatic reset default' }),
    s('Save defaults', 'Keeps the workflow and models chosen here.', { words: 'image model' }),
  ], { words: 'image model preset default' }),
  g('Model details and quality', 'Checks on what was made, and details about the models.', [
    s('Check images and retry once if clearly broken', 'After each generation the server checks the picture: black, white, flat or pure noise, and a short look by a model that sees pictures. A clearly broken one gets one retry.', { words: 'quality check vision repair retry' }),
    s('Look up model details on Civitai', 'Before using a model, the agent reads its Civitai page: base model, trained words and settings. Sends the model’s id or hash, never your prompts or pictures.', { words: 'trigger words lora privacy' }),
    s('Civitai API key', 'Optional, stored encrypted and sent only to civitai.com. Without one Civitai hides some example pictures.', { words: 'token secret nsfw' }),
  ]),
  g('Style profiles', 'Remembered style preferences for pictures. Pin one per thread from its Images dialog.', [s('New profile', 'Make a style profile of your own.', { words: 'add style create preferences' })], { many: true, words: 'image style preferences look pinned' }),
]

const bank: One[] = [
  s('Connect your bank', 'See your own bank accounts, read only, in the Bank app, and let your agents look up payments.', { find: ['Connect your bank', 'Connect another bank…', 'Connect another bank', 'Steps', 'Make an account at Enable Banking', 'Give the id and key to MvL OS'], words: 'enable banking add link account iban psd2 open banking money payments balance setup' }),
  s('Country', 'Where your bank is, for the list of banks.', { on: 'Connect your bank', via: ['Connect another bank…'], words: 'bank list' }),
  s('Find your bank', 'Search the list of banks to connect.', { on: 'Connect your bank', via: ['Connect another bank…'], words: 'connect add' }),
  s('Your bank accounts', 'Every connected bank and account: refresh, rename or renew one, disconnect it, and whether agents may see it.', { many: true, on: 'Connect your bank', needs: ['bank'], words: 'agents may see renew disconnect rename refresh balance transactions approval consent' }),
  s('Application id', 'The id of your own application at Enable Banking.', { via: ['I have the id and key', 'Your Enable Banking application'], words: 'enable banking app id key setup' }),
  s('Private key', 'The .pem file Enable Banking gave you. Stored encrypted and never shown again.', { via: ['I have the id and key', 'Your Enable Banking application'], words: 'enable banking pem secret certificate file' }),
  g('Models that may see bank data', 'Which models may read your bank accounts.', [
    s('Models on my own endpoints', 'Every model of the OpenAI-compatible APIs you added yourself.', { words: 'custom local bank privacy' }),
    s('Allow another model', 'Lets one more model see bank data. What it reads goes to the company that runs it.', { find: ['Allow another model to see bank data', 'Allow another model'], words: 'add model permission bank privacy' }),
  ], { needs: ['bank'], many: true, words: 'permission privacy allow agents' }),
  g('Kept on this server', 'What is stored of your bank accounts, encrypted.', [
    s('Keep transactions for', 'Older ones are deleted; a longer time reads them again if the bank still gives them.', { options: ['90 days', 'A year', 'Two years'], words: 'retention history delete bank payments storage how long' }),
    s('Your Enable Banking application', 'Replace the application id and private key your banks are read with.', { words: 'key pem replace change fingerprint' }),
  ], { needs: ['bank'], words: 'retention privacy storage' }),
  s('About Enable Banking, and ending access', 'What Enable Banking is, what it sees, and how to end an approval.', { needs: ['bank'], words: 'privacy consent revoke security' }),
  s('Disconnect everything…', 'Deletes the key, every bank, its accounts and everything read of them here, and ends the approvals.', { needs: ['bank'], words: 'remove delete unlink bank revoke' }),
]

const PERMISSION = 'ask approve allow always'

// --- the Agents settings -------------------------------------------------------------------------

const agents = (section: string, list: One[]) => at({ pane: 'agents', section, needs: ['user'] }, list)

const AGENTS: Setting[] = [
  ...agents('overview', [g('App', 'The app’s own reload and cache.', appRows, { needs: ['cloudApp', 'page'] })]),

  ...agents('providers', [
    s('Ollama Cloud', 'The Ollama API key: models, web search and reading pages. Add, test, change or remove it, and see the plan’s usage.', { find: ['Ollama Cloud', 'Ollama API key'], words: 'api key token secret provider connect integration usage limits' }),
    s('OpenAI API key', 'GPT models and pictures, billed to your OpenAI account.', { words: 'gpt chatgpt provider token secret connect billing' }),
    s('ChatGPT sign-in', 'Unofficial: uses your ChatGPT plan through the Codex sign-in; OpenAI could restrict the account.', { words: 'openai codex plus pro subscription login account link sign in with chatgpt' }),
    s('Claude (Anthropic) API key', 'Claude models, billed to your Anthropic account.', { words: 'opus sonnet haiku provider token secret connect billing' }),
    s('Set purchased credit', 'What is left of the credit you bought, counted down from the balance you enter, with a warning when it runs low.', { find: [/^(set|update) (purchased )?credit/, 'Claude (Anthropic) API key'], words: 'money cost costs spend spending balance billing budget price warn low dollars' }),
    s('Monthly credit from my Claude plan', 'The API credit a Claude plan includes each month: how much, the day it renews, and what was used.', { find: [/^(monthly credit from my claude plan|edit monthly credit)/, 'Claude plan', 'Claude (Anthropic) API key'], options: ['Max', 'Ultra'], words: 'anthropic subscription cost spend usage renew budget' }),
    ...(
      [
        ['Credit a month, in dollars', 'What your Claude plan includes each month.'],
        ['Day of the month it renews', 'When the monthly credit of your Claude plan starts again.'],
        ['Already used this period, in dollars (optional)', 'What was used of the monthly credit elsewhere.'],
      ] as const
    ).map(([name, text]) => s(name, text, { via: ['Monthly credit from my Claude plan…'], on: 'Claude (Anthropic) API key', words: 'claude anthropic plan subscription spend budget' })),
    g('OpenAI-compatible APIs', 'Your own model servers: any that speaks OpenAI’s API.', customApi, { words: 'custom endpoint local self-hosted vllm llama.cpp litellm' }),
  ]),

  ...agents('models', [
    s('Quick', 'The model and thinking effort of a new Quick thread: fast answers from a small, quick model.', { words: 'default model fast thinking reasoning effort' }),
    s('Deep research', 'The model and thinking effort of a new Deep thread: many rounds of searching and reading.', { words: 'default model deep thinking reasoning effort strong' }),
    s('Thread titles', 'The model that names new threads, suggests names when renaming, and suggests replies.', { words: 'title model naming thinking effort' }),
    s('Safety check', 'The model that, in Auto, looks at web addresses the agent built itself and says whether they are safe to read.', { words: 'check model security url auto mode thinking effort' }),
    s('Subagents', 'The model helpers run on: they work on a task of their own beside a chat.', { options: ['The chat’s model'], words: 'helper agents parallel subagent model' }),
    g('If a model can’t be reached', 'What happens when a model does not answer.', [s('Backup model', 'Background tasks and the morning check-in run on it when their own model can’t be reached. In a chat you are asked first.', { options: ['None'], words: 'fallback offline down unreachable error alternative thinking effort' })], { words: 'offline down unreachable fallback error' }),
    g('Shown models', 'Which models the pickers list, here and on your other devices. New models are shown.', [s('Find a model to show or hide', 'Search every model of your providers, and show or hide it in the pickers.', { on: 'Shown models', words: 'hide model picker search' })], { many: true, words: 'hide hidden model picker list manage models show all hide all visible' }),
    g('Thread titles', 'How the names of threads are kept up to date.', [
      s('Keep thread titles up to date', 'Now and then the title model checks whether a thread’s title still fits, and renames it. Titles you set yourself stay.', { words: 'rename automatic name refresh' }),
      s('Check every', 'How often titles are checked, in your messages in a thread.', { options: TITLE_EVERY.map((n) => `${n} messages`), words: 'title interval how often' }),
    ], { words: 'rename name' }),
  ]),

  ...agents('assistant', [
    s('Show the assistant', 'One conversation that stays, above your threads, in Spotlight and as a place for task reports. Switched off it is hidden everywhere; nothing is deleted.', { words: 'personal assistant hide pinned turn off enable' }),
    s('Name', 'What the assistant is called in the lists, in notifications and to itself.', { words: 'rename assistant call' }),
    s('Model', 'What the assistant starts with, and goes back to on Start fresh.', { words: 'assistant thinking effort' }),
    s('When Agents opens', 'What the window and the Agents page show first.', { options: ['Where I left off', 'Open the assistant'], words: 'start startup default page last thread' }),
    s('History', 'Delete every message in the assistant’s conversation for good.', { words: 'delete clear erase messages start fresh reset' }),
    g('Morning check-in', 'At night it notes what is still open; in the morning the assistant tells you, only when something is worth it.', [
      s('Morning check-in', 'Whether the assistant checks in with you in the morning.', { words: 'checkin daily briefing dreaming night reminder proactive good morning' }),
      s('How often', 'Most mornings stay quiet. When messages go unanswered it says less.', { options: ['Only when it matters', 'A bit more often'], words: 'check-in pace frequency quiet' }),
      s('Time', 'When the morning message comes, in your account’s time zone.', { words: 'check-in hour clock when schedule timezone' }),
      s('Days', 'The days it may send a message.', { options: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], words: 'check-in weekend weekdays monday tuesday wednesday thursday friday saturday sunday schedule' }),
      s('Notification', 'A notification when a morning message is sent. Never for a quiet morning.', { words: 'check-in notify push alert' }),
    ], { words: 'checkin daily briefing dreaming night loose ends proactive' }),
    g('What it may read', 'What the morning check-in looks at. Mail is never read.', [
      s('Chats', 'What you and the agent wrote since last time. Not tool results, memories, or threads with bank data.', { words: 'check-in threads privacy' }),
      s('Calendar', 'Events from yesterday to a week ahead.', { words: 'check-in agenda events privacy' }),
      s('To-dos and tasks', 'Open to-dos, and your background tasks by name.', { words: 'check-in todo privacy' }),
      s('Night model', 'The model that keeps the list of loose ends at night.', { words: 'check-in dreaming' }),
      s('Morning model', 'The model that decides whether to say anything, and writes it.', { words: 'check-in' }),
      s('Do it now', 'Run the morning check-in now: it reads what is new and says what it made of it.', { words: 'check-in run test start' }),
    ], { words: 'check-in privacy sources access' }),
    g('Loose ends', 'The list the night run keeps: things you meant to do, answers still missing and dates coming up.', [s('Forget all', 'Forgets the list of loose ends, and what was already said.', { on: 'Loose ends', words: 'delete clear loose ends' })], { many: true, words: 'check-in open follow up reminders todo' }),
  ]),

  ...agents('threads', [
    s('Mode', 'What a new thread starts in.', { options: ['Quick', 'Deep research'], words: 'default mode new chat' }),
    ...TOOL_GROUPS.map((t) => s(t.name, t.detail, { needs: [...(t.python ? ['python' as const] : []), ...(t.bank ? ['bank' as const] : [])], words: 'tool tools default new threads enable disable' })),
    g('Long jobs', 'How long the agent may go on for one message.', [
      s('Step limit', 'How many times the agent may use its tools for one message, and for how many hours. Then it answers with what it has, and your next message carries on.', { options: ['Short', 'Medium', 'Long', 'Very long'], words: 'steps rounds tool budget max maximum turns stops early hours' }),
    ], { words: 'steps rounds tool budget' }),
    g('Long threads', 'How a long thread makes room in the model’s context window.', [
      s('Compact by itself', 'When a thread nearly fills the model’s context window, the model summarises the conversation so far and carries on from the summary.', { words: 'compaction auto compact summary summarise summarize context window full tokens' }),
      s('Compact at', 'How full the context window gets before a thread is compacted.', { options: COMPACT_AT.map((n) => `${n}% full`), words: 'compaction threshold percent context window tokens' }),
      s('Keep after compacting', 'How much of the conversation stays in front of the agent, also after /compact. Keeping more costs more with every step it takes.', { options: KEEP_LEVELS.map((l) => l.label), words: 'compaction compact retain remember forget recent context window tokens cost cheap' }),
    ], { words: 'compaction context window tokens' }),
    g('Replies', 'What sending does, and suggested answers.', [
      s('While it works', 'What sending does while the agent works: Queue waits until it is done, Steer is read at its next step.', { options: ['Queue', 'Steer'], words: 'interrupt send now enter message box' }),
      s('Suggest a reply', 'When the agent’s last message asks you something, the empty message box shows a suggested answer to fill in with Tab.', { words: 'suggestion suggested replies autocomplete tab complete composer' }),
    ]),
  ]),

  ...agents('sidebar', [s('Sidebar style', 'How the thread list looks, in the Agents window and on the Agents page.', { options: SIDEBAR_STYLES.map((x) => x.label), words: 'thread list layout look density dense rows compact view appearance chips unread' })]),

  ...agents('prompt', [
    s('System prompt', 'The instructions every thread starts with, from ~/AGENTS.md: create it, or open it in Xed.', { find: ['Your own', 'Built in'], words: 'agents.md instructions personality custom tone personalize edit' }),
    s('Show the prompt', 'The whole prompt as the agent gets it.', { words: 'system view read agents.md text' }),
  ]),

  ...agents('memory', [
    s('Whose memory', 'What the agent remembers about you, or for one project.', { words: 'project user scope' }),
    s('Add', 'Add something the agent should remember.', { find: ['Add', '+ Add'], words: 'new memory remember fact' }),
    s('Search memory', 'Find something the agent remembers, to edit or forget it.', { words: 'find delete forget edit memories remembered facts' }),
  ]),

  ...agents('archived', [s('Archived threads', 'Open an archived thread, move it back to the threads, or delete it for good.', { many: true, find: 'Search archived threads', words: 'restore unarchive delete old deleted hidden' })]),

  ...agents('plugins', [
    g('MCP servers', 'The servers you connected: switch one on or off, sign in, change its header, see its tools and recent calls, or remove it.', [
      s('Add server', 'Connect an MCP server by its address.', { words: 'mcp plugin new connect install model context protocol' }),
      s('Address', 'The web address of an MCP server.', { via: ['Add server'], words: 'mcp url link plugin server' }),
      s('Name (optional)', 'What an MCP server is called here.', { via: ['Add server'], words: 'mcp plugin label' }),
      s('Header (optional)', 'A header an MCP server asks for, such as Authorization.', { via: ['Add server'], words: 'mcp plugin auth authorization' }),
      s('Header value', 'The value of that header: a bearer token or an API key, stored encrypted.', { via: ['Add server'], words: 'mcp plugin token secret api key bearer password' }),
      s('Kind', 'A web address, or a local process on the server.', { via: ['Add server'], on: 'Add server', needs: ['admin'], options: ['Web address (HTTP)', 'Local process (stdio)'], words: 'mcp stdio command arguments environment' }),
      s('Trust with bank data', 'On a server’s page: the tools you pick run without asking in a thread that has read your bank data.', { on: 'MCP servers', needs: ['bank'], words: 'plugin mcp permission approve' }),
      s('Learn names for dictation', 'On a server’s page: names in a tool’s answers join your dictation vocabulary.', { on: 'MCP servers', words: 'plugin mcp vocabulary words' }),
    ], { many: true, words: 'mcp plugin plugins connectors tools model context protocol oauth' }),
  ]),

  ...agents('images', [
    g('OpenAI pictures and icons', 'For the GPT images tool: a picture when you ask for one, and small icons for diagrams and recipes.', [
      s('Pictures from', 'Where OpenAI’s pictures come from, or off.', { options: ['Off', 'OpenAI API key', 'Sign in with ChatGPT'], words: 'gpt-image dall-e provider generate' }),
      s('Model', 'The gpt-image model for pictures.', { words: 'gpt-image openai picture quality' }),
    ], { words: 'gpt-image dall-e' }),
    g('Icon library', 'Icons the agent drew for diagrams, by name: redraw or delete one.', [], { many: true, words: 'gpt-image icons redraw delete' }),
    ...image,
  ]),

  ...agents('search', [
    s('Provider', 'Where the agent searches the web.', { options: SEARCH_PROVIDERS.map((p) => p.label), words: 'web search engine google internet' }),
    s('Instance URL', 'Your SearXNG instance, with JSON output on.', { on: 'Provider', words: 'searxng address web search' }),
    s('Authorization', 'Sent to your SearXNG instance as the Authorization header.', { on: 'Provider', words: 'searxng token password header web search' }),
    s('API key', 'The key of Brave Search, Kagi or Tavily.', { on: 'Provider', words: 'web search token secret brave kagi tavily' }),
    s('URL template', 'A search API of your own: the address, with {query} and {count}.', { on: 'Provider', words: 'custom web search api address' }),
    s('Method', 'How a search API of your own is asked.', { on: 'Provider', options: ['GET', 'POST'], words: 'custom web search api http' }),
    s('Body template', 'What a POST to your own search API holds.', { on: 'Provider', words: 'custom web search api json' }),
    s('Headers', 'Headers for your own search API, stored encrypted.', { on: 'Provider', words: 'custom web search api token key authorization' }),
    s('Results at', 'Where the results are in the answer of your own search API.', { on: 'Provider', words: 'custom web search api json path' }),
    s('Each result', 'Where the title, address and snippet are in each result of your own search API.', { on: 'Provider', words: 'custom web search api json path title url snippet' }),
    s('Test search', 'Try a search with these settings.', { words: 'web try check' }),
  ]),

  ...agents('skills', [
    s('Your skills', 'Every skill there is: use it or not, keep it always on, or remove it.', { many: true, words: 'skill.md caveman adhd enable disable turn off built in slash command' }),
    g('Always on', 'A skill that is always on is followed in every reply, not just when a task calls for it.', [s('Applies to', 'Where the always-on skills count.', { options: SURFACES.map((x) => x.label), words: 'skill scope threads spotlight terminal' })], { words: 'skill permanent caveman adhd every reply' }),
    g('Per project', 'Turn skills on or off for the threads in one project.', [s('Project', 'Which project to set skills for.', { on: 'Per project', words: 'skills folder' })], { many: true, words: 'skill project' }),
    g('Rules', 'When a thread matches, a rule turns a skill on or adds an instruction of yours.', [s('Add a rule', 'A new rule: when a thread matches, turn a skill on or add an instruction.', { words: 'hook automatic instruction condition language answer in dutch' })], { many: true, words: 'hooks automatic instructions conditions' }),
    g('Install from GitHub', 'Get more skills from a repository.', [s('Repository', 'owner/repo, owner/repo/path/to/skill, or a github.com address.', { words: 'add skill download git' })], { words: 'add skill download' }),
  ]),

  ...agents('bank', bank),

  ...agents('dictation', [
    s('Language', 'The language you dictate in: detected, unless you pick one.', { options: ['Detect', 'English', 'Dutch', 'German', 'French', 'Spanish', 'Japanese'], words: 'speech voice microphone transcribe nederlands' }),
    s('Written down by', 'What turns your speech into text: this server, your browser or OpenAI.', { words: 'speech to text stt whisper transcription microphone voice' }),
    g('Vocabulary', 'Names and words dictation should get right, with how they tend to be misheard.', [
      s('New word', 'Add a name or word to your vocabulary.', { words: 'add term glossary spelling dictionary' }),
      s('How it is misheard', 'What dictation tends to make of the word.', { words: 'heard as variants mistakes' }),
      s('Search the vocabulary', 'Find a word to edit or delete it.', { on: 'Vocabulary', words: 'words terms' }),
    ], { many: true, words: 'words terms names glossary dictionary spelling misheard' }),
  ]),

  ...agents('calls', [
    s('Voice', 'Whose voice answers in a call, in Dutch and English. Japanese has a voice of its own.', { needs: ['admin'], options: CALL_VOICES.map((v) => v.name), words: 'call phone talk speak speech text to speech tts read aloud woman man' }),
    s('Listen to the voice', 'A few words in Dutch, English and Japanese.', { needs: ['admin'], options: ['Dutch', 'English', 'Japanese'], words: 'sample try preview call voice' }),
    s('Pause before it answers', 'How long you are silent before it takes its turn in a call.', { needs: ['admin'], options: CALL_PAUSES.map((p) => p.label), words: 'silence wait turn interrupt speed call' }),
    s('Answer in the chat’s language', 'Off: in the language you speak in the call. On: in the language of the chat so far.', { needs: ['admin'], words: 'dutch english japanese voice call' }),
  ]),

  ...agents('tasks', [
    s('Task model', 'What background tasks run on unless a task names its own model.', { words: 'scheduled automation cheap' }),
    s('Runs kept per task', 'Older runs and their transcripts are deleted; a task can keep a number of its own.', { options: TASK_KEEP.map((n) => `${n} runs`), words: 'history retention delete transcripts' }),
    g('Tasks started by new mail', 'A budget for the tasks that start when mail comes in.', [
      s('Runs an hour, all together', 'Across every task that starts on new mail. Over it, new mail waits and you get one notification.', { words: 'mail budget limit per hour trigger email' }),
      s('Tokens a day, all together', 'What the runs started by new mail may use in 24 hours.', { words: 'mail budget limit cost usage per day email' }),
    ], { words: 'mail trigger budget limit email' }),
    g('Reports of a new task', 'Where a new background task’s reports go.', [
      s('Tell me', 'When a run reports.', { options: ['When the condition is met', 'Every run', 'Only on failure or needs you'], words: 'task report when always failure' }),
      s('In a thread', 'The thread a task’s reports land in.', { options: ['Continue in the thread it was made in', 'Reports in the thread it was made in', 'A new thread each run', 'No thread'], words: 'task report chat assistant' }),
      s('Notification', 'Tell you about task reports through the notification center and push.', { words: 'task report notify push alert' }),
      s('Email to yourself', 'From your own mail account to yourself, always or only when the notification was not read within 15 minutes.', { options: ['No email', 'Always', 'When not seen'], words: 'task report mail' }),
    ], { words: 'background task output' }),
  ]),

  ...agents('permissions', [
    g('Mail', 'What the agent may do with your mail without asking.', [s('Mail searches and reads', 'Whether searching and reading your mail asks you each time.', { options: ['Ask (default)', 'Always allow'], words: `email ${PERMISSION} permission` })], { words: `email ${PERMISSION}` }),
    g('Plugin tools', 'The plugin tools allowed to run without asking, and taking that back.', [s('Revoke all', 'Everything in the list asks you again before it runs.', { on: 'Plugin tools', words: 'mcp permission allowed remove reset' })], { many: true, words: `mcp ${PERMISSION} revoke permission` }),
    g('Allowed web sites', 'Sites the agent reads without asking, in every thread and every mode.', [s('Add an allowed site', 'A site the agent may read without asking.', { words: 'web address domain whitelist permission url' })], { many: true, words: `whitelist domain url remove ${PERMISSION} permission` }),
  ]),

  ...agents('shares', [s('Shared links', 'Threads and answers you shared: copy or open a link, or stop sharing it.', { many: true, words: 'public link stop sharing revoke unshare expire' })]),

  ...agents('notifications', [
    ...notifySource('agents'),
    ...notifySource('agenttasks'),
    push,
    s('All notification settings…', 'Pop-ups, do not disturb and the notification center, in Settings → Notifications.', { needs: ['desktop'], words: 'dnd bell' }),
  ]),
]

// --- the Settings app ----------------------------------------------------------------------------

const integration = (sub: string, list: One[]) => at({ pane: 'integrations', sub, needs: ['user'] }, list)

const OS: Setting[] = [
  ...at({ pane: 'account' }, [
    g('Sign-in', 'The ways into this account. Link another one to sign in with either.', [
      s('GitHub', 'Sign in to this account with GitHub.', { on: 'Sign-in', words: 'link login identity' }),
      s('Google', 'Sign in to this account with Google.', { on: 'Sign-in', words: 'link login identity' }),
    ], { needs: ['user'], on: 'Connected', words: 'login github google link' }),
    s('Connected', 'What this account is linked to.', { needs: ['user'], words: 'linked accounts services github google' }),
    s('Sync', 'Whether your things are saved to your account.', { needs: ['user'], words: 'devices status saved' }),
    s('Sign out', 'This browser keeps nothing of yours afterwards.', { needs: ['user'], words: 'log out logout leave' }),
    s('Files in this browser', 'What is kept only in this browser, and deleting it.', { needs: ['user'], words: 'local storage delete clear offline' }),
    s('Android app', 'Switch to the desktop on this device, or to another server.', { needs: ['user', 'cloudApp'], on: 'Connected', words: 'choose mode server offline' }),
    s('Delete account', 'Removes everything this server keeps for you, and disconnects GitHub, Google and Seafile.', { needs: ['user'], words: 'remove erase close privacy gdpr' }),
  ]),

  ...at({ pane: 'appearance' }, [
    s('Mode', 'Auto follows your device’s light or dark setting.', { options: ['Auto', 'Light', 'Dark'], words: 'dark mode light mode night theme' }),
    s('UI scale', 'Everything in MvL OS bigger or smaller, like the browser’s zoom. Saved on this device only.', { words: 'zoom font size text size bigger smaller magnify percent accessibility large' }),
    g('Desktop widgets', 'How widgets share the desktop.', [s('Keep widgets from overlapping', 'Fit widgets and notes into free grid space, with scrollable overflow.', { words: 'grid overlap layout notes' })]),
    s('Accent color', 'The color of buttons, links and what is selected.', { options: ['Theme', ...Object.keys(ACCENTS)], words: 'accent colour highlight orange' }),
    s('Light theme', 'The colors used in light mode.', { options: LIGHT_THEMES.filter((t) => t in THEMES).map(themeLabel), words: 'omarchy palette colour scheme' }),
    s('Dark theme', 'The colors used in dark mode.', { options: DARK_THEMES.filter((t) => t in THEMES).map(themeLabel), words: 'omarchy palette colour scheme night black' }),
    g('Motion', 'What moves while you drag it.', [
      s('Desktop icons wiggle while you drag them', undefined, { words: 'animation swing motion' }),
      s('Notes and widgets wiggle while you drag them', undefined, { words: 'animation swing motion' }),
    ], { words: 'animation reduce wiggle swing' }),
    g('Performance', 'How smoothly it runs.', [s('Show FPS and frame time', 'Page animation timing across the desktop, apps and games, including fullscreen.', { words: 'frames per second overlay counter performance' })]),
  ]),

  ...at({ pane: 'dock' }, [
    s('Show the dock', 'When the dock is on screen.', { options: labels(DOCK_MODES), words: 'hide autohide auto-hide taskbar' }),
    g('Snapped windows', 'How snapped windows and the dock share the screen.', [s('Reserve dock space for snapped windows', 'Off: windows snapped left, right or to a corner use the height under the dock.', { words: 'tile tiling half height' })]),
    g('Phone dock', 'The dock on a phone-sized screen.', [s('Apps shown in the dock', 'This many apps show in the dock on a phone; the rest are under More.', { words: 'mobile how many number slots' })]),
    g('In the dock', 'What is pinned to the dock: reorder it, take things off or add them.', [], { many: true, needs: ['user'], words: 'pin unpin apps order add remove icons' }),
    s('Restore default dock', 'Back to the apps the dock starts with.', { needs: ['user'], words: 'reset' }),
  ]),

  ...at({ pane: 'launchers' }, [
    s('Your launchers', 'Links on the desktop, in All apps and in Spotlight: reorder, edit or remove them.', { many: true, on: 'Add a launcher', words: 'bookmarks shortcuts edit remove order' }),
    s('Add a launcher', 'A link with an emoji or its site’s own icon.', { find: ['URL', 'Name', 'Emoji (optional)'], words: 'new bookmark shortcut link url emoji name' }),
  ]),

  ...at({ pane: 'search' }, [
    s('Ctrl+Space opens', 'Which one Ctrl+Space opens; Ctrl+K opens the other.', { options: labels(CTRL_SPACE), words: 'shortcut keyboard hotkey launchpad' }),
    g('When Spotlight opens, show', 'What an empty Spotlight lists.', START_SECTIONS.map(([id, label, hint]) => s(label, hint, { needs: id === 'answers' ? ['provider'] : [], words: 'spotlight start empty' }))),
    s('Recent items of each kind', 'How many recent answers, websites, and repositories and issues an empty Spotlight lists.', { options: RECENT_COUNTS.map(String), words: 'spotlight how many number' }),
    g('Keep quick answers for', 'How long the questions you ask Agents from Spotlight stay listed.', [s('Forget all quick answers', 'Answers you continued in Agents stay there.', { find: ['Forget all quick answers', 'Forgotten'], words: 'delete clear history spotlight' })], { needs: ['provider'], options: labels(ANSWERS_KEEP), words: 'spotlight history retention' }),
    g('Favourites', 'What you starred in Spotlight: reorder or remove it.', [], { many: true, words: 'favorites starred spotlight order' }),
    g('While you type, include', 'The kinds of results Spotlight searches.', CATEGORIES.map(([id, label]) => s(label, `Whether Spotlight finds this while you type.`, { needs: id === 'answers' ? ['provider'] : id === 'contacts' || id === 'mail' ? ['user'] : [], words: 'spotlight results categories' }))),
    s('When nothing of yours matches, Enter', 'What Enter does then.', { find: ['When nothing of yours matches, Enter', 'When nothing matches'], options: ['Searches the web', 'Runs it in a terminal'], words: 'spotlight fallback web search terminal' }),
    g('Preview', 'A look at the highlighted result.', [s('Show a preview of the highlighted result', undefined, { words: 'spotlight quick look' })]),
    g('History', 'What Spotlight remembers of what you opened.', [
      s('Remember websites I open from MvL OS', 'Spotlight, launchers, the terminal and links in apps.', { words: 'spotlight history privacy visited' }),
      s('Websites', 'Clear the websites Spotlight remembers.', { words: 'clear history delete visited privacy' }),
      s('Repositories and issues', 'Clear the repositories and issues Spotlight remembers.', { words: 'clear history delete' }),
    ], { words: 'clear privacy visited' }),
    g('Web search', 'The search engine Spotlight uses.', [
      s('Search engine', 'Where a web search from Spotlight goes.', { options: Object.values(ENGINES).map((e) => e.label), words: 'default bing browser' }),
      s('Show suggestions in Spotlight', 'What the search engine suggests while you type. It gets what you type through this site’s server.', { find: /^show .* suggestions in spotlight$/, words: 'autocomplete search privacy' }),
    ]),
  ]),

  ...at({ pane: 'windows' }, [
    s('When MvL OS opens', 'What the desktop shows for a new tab, a reload and the installed app starting again.', { options: labels(START_WINDOWS), words: 'startup start restore session reopen last windows boot' }),
    g('Workspaces', 'Workspaces and the tabs of this browser.', [
      s('One workspace per tab', 'Every open tab of MvL OS gets a workspace of its own.', { words: 'browser tabs desktops virtual' }),
      s('Adopt left-behind workspaces', 'A new tab takes over the windows a closed tab left.', { words: 'browser tabs closed restore' }),
      s('…also as the new tab page', 'Off: the new tab page starts on an empty workspace.', { words: 'newtab browser adopt workspace' }),
    ], { words: 'tabs virtual desktops' }),
    g('Touch screens', 'Windows on a touch screen.', [s('Open new windows maximized', 'Every app window opened from now on fills the screen.', { words: 'fullscreen full screen maximise phone mobile' })], { needs: ['touch'] }),
    s('Drag windows with a key', 'Hold it and drag anywhere on a window to move it, or with the right button to resize it.', { options: labels(DRAG_KEYS), words: 'move resize modifier hyprland alt ctrl super' }),
    g('Right now', 'What is on the desktop now.', [
      s('Notes and widgets', 'Put them away, so the desktop shows itself.', { words: 'hide show stickies sticky notes' }),
      s('Start over', 'Close every window and open the welcome windows.', { words: 'reset close all windows' }),
    ]),
  ]),

  ...at({ pane: 'links' }, [
    s('Open links in', 'Where web links open. Ctrl-click still opens a new tab.', { options: ['A new tab', 'This tab'], words: 'browser target' }),
    s('As the browser’s new tab page, always open links in this tab', undefined, { words: 'newtab home page' }),
    s('As the browser’s new tab page, start with Spotlight open', undefined, { words: 'newtab home page search' }),
  ]),

  ...at({ pane: 'language' }, [
    g('Furigana', 'Readings above Japanese characters.', [s('Reading size', 'How big the readings are.', { on: 'Furigana', find: ['Reading size', 'Furigana reading size'], options: labels(FURIGANA_SIZES), words: 'furigana ruby japanese' })], { options: labels(FURIGANA_MODES), words: 'ruby kanji hiragana japanese readings' }),
    g('Emoji shortcodes', 'Emoji by their name.', [s('Turn :name: into an emoji while typing', 'In the Agents message box and the Notebook.', { words: 'smiley slack discord autocomplete replace' })], { words: 'smiley' }),
    g('Region', 'Where you are.', [s('Home currency', 'What amounts in Agents and Spotlight convert to.', { options: labels(HOME_CURRENCIES), words: 'money exchange rate euro dollar yen eur usd gbp jpy' }),
      s('Time zone', 'The zone your account runs on: reminders, the morning check-in and new agent tasks. The desktop shows each device’s own time.', { needs: ['user'], words: 'timezone travel abroad clock hours utc gmt city country region device' }),
      s('Ask when a device is in another time zone', 'A small notice offers to switch the account’s zone when you use a device somewhere else.', { needs: ['user'], words: 'timezone travel abroad prompt notice question holiday trip' }),
    ]),
  ]),

  ...at({ pane: 'notifications' }, [
    g('Pop-ups', 'Notifications as they come in.', [s('Show pop-ups', 'Off is do not disturb: they still collect behind the bell.', { words: 'dnd do not disturb quiet mute silence banner toast' }), push], { words: 'dnd do not disturb' }),
    g('Notification center', 'What the bell in the top bar keeps.', [
      s('Keep notifications for', 'How long the bell keeps a notification.', { options: labels(KEEP), words: 'bell history retention delete' }),
      s('Remove once opened', 'Opening one also takes it off the list.', { words: 'bell clear read' }),
      s('Clear all', 'Clears every notification kept now.', { find: /kept now$/, words: 'bell delete empty unread' }),
    ], { words: 'bell history' }),
    g('Apps', 'Which apps may notify, and about what.', NOTIFY_SOURCES.flatMap((src) => notifySource(src.app)).concat([
      s('Remind me', 'How long before an event its reminder comes.', { under: 'Calendar', via: ['Calendar'], on: 'Calendar', needs: ['user'], options: CALENDAR_LEADS.map((m) => (m ? `${m} min before` : 'When it starts')), words: 'calendar event minutes lead' }),
      s('How recent', 'Older activity stays quiet when MvL OS opens.', { needs: ['cv'], under: 'Activity', via: ['Activity'], on: 'Activity', find: ['How recent', 'Notify about activity from the last'], options: labels(ACTIVITY_WINDOWS), words: 'activity github old' }),
    ])),
  ]),

  ...at({ pane: 'golinks' }, [s('Search URL', 'The golinks account that go <alias> follows, in Spotlight and the terminal.', { words: 'golinks mvl.sh token alias account remove' })]),

  ...at({ pane: 'instances', needs: ['user'] }, [
    s('GitHub', 'Whether Spotlight and the Git app may use your private repositories.', { options: ['Public only', 'Allow private'], words: 'private repositories repos access permission scope link' }),
    s('Link an instance…', 'A Gitea or Forgejo instance, with a personal access token.', { many: true, words: 'gitea forgejo codeberg git host add unlink token' }),
    g('GitHub organisations', 'The organisations you are in, and whether this site may read their repositories.', [
      s('Check again', 'Asks GitHub again.', { find: ['Check again', 'Checking…'], words: 'refresh organisations' }),
    ], { many: true, needs: ['code'], words: 'organizations org team company sso saml grant access' }),
  ]),

  ...at({ pane: 'integrations', needs: ['user'] }, [
    s('updown.io', 'Uptime checks, for the Status widget.', { words: 'monitoring api key' }),
    s('Ollama Cloud', 'Models and web search, for the Agents app.', { words: 'api key ai models' }),
    s('OpenAI-compatible APIs', 'Strata API, vLLM, llama.cpp, LiteLLM and other OpenAI-compatible servers.', { words: 'custom endpoint local models' }),
    s('Seafile', 'Your libraries in Files and on the desktop.', { words: 'cloud storage files link sync' }),
    s('OnlyOffice', 'Edit Word, Excel and PowerPoint files in a window.', { words: 'office documents docx xlsx pptx' }),
    s('Mail', 'Fastmail or another JMAP server, for the Mail app.', { words: 'email account link jmap' }),
    s('Immich', 'Your photo library, in the Photos app.', { words: 'photos pictures' }),
    s('Calendars (Google, CalDAV)', 'Google Calendar, Fastmail, Nextcloud and iCloud, for Calendar and Tasks.', { words: 'agenda account link' }),
    s('Contacts (CardDAV)', 'Fastmail, iCloud, Nextcloud and other address books.', { words: 'address book people account link' }),
    s('Bank accounts', 'See your balances and payments, read only, in the Bank app and Agents.', { words: 'enable banking money' }),
  ]),
  ...integration('updown', [s('Read-only API key', 'The key of updown.io, for the Status widget. Stored encrypted on this server.', { find: ['Read-only API key', 'Remove key'], words: 'updown uptime monitoring token secret' })]),
  ...integration('ollama', [s('API key', 'The key of Ollama Cloud, for Agents. Stored encrypted on this server.', { find: ['API key', 'Remove key'], words: 'ollama token secret ai models' })]),
  ...integration('customOpenAI', customApi),
  ...integration('seafile', [
    s('Server URL', 'The address of your Seafile server, to link it.', { needs: ['noSeafile'], words: 'seafile link connect login host address' }),
    s('Email or username', 'Who you are on your Seafile server.', { needs: ['noSeafile'], words: 'seafile login account' }),
    s('Password', 'Used once to sign in to Seafile, and not kept.', { needs: ['noSeafile'], words: 'seafile login 2fa code' }),
    s('Unlink', 'Stops showing Seafile here. Nothing in Seafile is deleted.', { needs: ['seafile'], many: true, words: 'seafile disconnect remove account' }),
    s('Primary library', 'Home in Files: its Desktop, Documents, Downloads, Music, Pictures and Videos folders.', { needs: ['seafile'], words: 'seafile home folder' }),
    s('Use as home', 'Files and the desktop use the primary library as home.', { needs: ['seafile'], words: 'seafile home folder desktop' }),
    s('Mounts', 'The Seafile lines in /etc/fstab, which Files and the terminal both follow.', { needs: ['seafile'], words: 'fstab mount findmnt' }),
    s('Site icons on the desktop', 'The site’s own icons next to the Desktop folder’s files.', { needs: ['seafile'], words: 'seafile hide icons' }),
    s('Seafile’s trash in Files', 'Trash shows what was deleted in your libraries, to restore or empty.', { needs: ['seafile'], words: 'bin deleted restore' }),
    s('Encrypted libraries', 'When the password is asked for again.', { needs: ['seafile'], options: ['5 minutes', '15 minutes', '30 minutes', '55 minutes'], words: 'lock timeout password security' }),
  ]),
  ...integration('onlyoffice', [
    s('OnlyOffice URL', 'The document server Seafile opens Office files with.', { needs: ['seafile'], find: ['OnlyOffice URL', 'On the desktop'], words: 'office address connect documents' }),
    s('JWT secret', 'The secret of that document server, stored encrypted.', { needs: ['seafile'], on: 'On the desktop', words: 'onlyoffice token key password' }),
    s('New Document', 'New Document on the dock.', { needs: ['office'], words: 'word docx office dock' }),
    s('New Spreadsheet', 'New Spreadsheet on the dock.', { needs: ['office'], words: 'excel xlsx office dock' }),
    s('New Presentation', 'New Presentation on the dock.', { needs: ['office'], words: 'powerpoint pptx slides office dock' }),
    s('On the desktop', 'New Document, New Spreadsheet and New Presentation as desktop icons.', { needs: ['office'], words: 'office icons' }),
    s('New files go to', 'The folder new Office files are made in.', { needs: ['office'], words: 'office documents folder location' }),
  ]),
  ...integration('mail', [
    s('Mail accounts', 'The mail accounts you linked: unlink one, or add another.', { needs: ['mail'], find: 'Add another account', words: 'email remove unlink jmap fastmail' }),
    s('Server', 'The JMAP server of a mail account; empty for Fastmail.', { words: 'mail email jmap fastmail address host account add' }),
    s('API token', 'The token of a mail account, stored encrypted on this server.', { words: 'mail email fastmail password key secret' }),
    s('Name', 'What a mail account is called here.', { words: 'mail email label' }),
  ]),
  ...integration('immich', [
    s('Server URL', 'The address of your Immich server.', { find: ['Server URL', 'Unlink'], words: 'immich photos address host link' }),
    s('API key', 'A key made in Immich, stored encrypted on this server.', { find: ['API key', 'Unlink'], words: 'immich photos token secret' }),
  ]),
  ...integration('calendars', [
    g('Google Calendar', 'Your Google calendars, shared ones included, to see and change events.', [], { words: 'connect disconnect allow editing agenda' }),
    g('CalDAV (Fastmail, Nextcloud, iCloud…)', 'Calendars and tasks from any CalDAV server.', [
      s('CalDAV provider', 'Which service the account is at.', { options: ['Fastmail', 'Other CalDAV'], words: 'nextcloud icloud calendar account' }),
      s('Username', 'The username of a CalDAV account.', { words: 'calendar login email' }),
      s('App password', 'An app password of a CalDAV account, stored encrypted.', { words: 'calendar login secret' }),
    ], { many: true, words: 'calendar account add remove apple' }),
  ]),
  ...integration('contacts', [
    g('Address books', 'The address book on this site, and your CardDAV accounts.', [
      s('On this site', 'Contacts kept in this server’s database, for your account only.', { words: 'local address book' }),
      s('CardDAV provider', 'Which service the address book is at.', { options: ['Fastmail', 'iCloud', 'Nextcloud', 'Other'], words: 'contacts account add apple' }),
      s('Username', 'The username of a CardDAV account.', { words: 'contacts login email' }),
      s('App password', 'An app password of a CardDAV account, stored encrypted.', { words: 'contacts login secret' }),
    ], { many: true, words: 'contacts carddav account people remove' }),
  ]),
  ...integration('bank', bank),

  ...at({ pane: 'calendar', needs: ['user'] }, [
    g('Show in MvL OS', 'Calendars you hide here are left out everywhere: the Calendar, pickers, widgets and Spotlight.', [], { many: true, on: 'Opens in', words: 'hide hidden duplicate calendars account birthdays' }),
    g('Your calendars', 'Which calendars show in the Calendar app, the clock and every Agenda widget.', [], { many: true, on: 'Opens in', words: 'show hide colour google caldav' }),
    g('Calendar app', 'How the Calendar app opens.', [
      s('Opens in', 'The view the Calendar app starts with.', { options: VIEWS.map((v) => v.label), words: 'default view' }),
      s('New events go in', 'The calendar a new event starts in.', { on: 'Opens in', words: 'default calendar add' }),
    ]),
  ]),

  ...at({ pane: 'contacts', needs: ['user'] }, [s('Add new contacts to', 'Which address book new contacts go in, once there is more than one.', { find: ['Add new contacts to', 'Address book for new contacts', 'New contacts', 'Go to Integrations', 'Open Integrations'], words: 'default address book new contact' })]),

  ...at({ pane: 'files' }, [
    s('View', 'How Files shows a folder.', { options: labels(FILES_VIEWS), words: 'layout default folder' }),
    s('Icon size', 'How big icons are in Files.', { words: 'zoom bigger smaller' }),
    s('Sort by', 'The order of files. Folders always come first.', { options: labels(FILES_SORTS), words: 'order sorting name date size' }),
    s('Show hidden files', 'Names starting with a dot. Ctrl+H in Files.', { words: 'dotfiles invisible' }),
    s('Sidebar', 'Places, libraries and bookmarks, in a wide window.', { words: 'files panel hide' }),
    s('Video thumbnails', 'A frame from each video, in Files, on the desktop and in Photos.', { words: 'preview frame picture' }),
    g('Preview', 'A look at the selected file.', [
      s('Preview pane', 'A button at the right of the toolbar shows the selected file: pictures, video, audio, Markdown, code, PDFs and archives.', { words: 'quick look side' }),
      s('Show the preview pane in new windows', 'Files windows opened from now on start with it shown.', { on: 'Preview pane', words: 'default' }),
      s('Remember when I show or hide it', 'Showing or hiding the preview pane in a window also sets it for new ones.', { on: 'Preview pane', words: 'preview' }),
    ]),
  ]),

  ...at({ pane: 'games' }, [
    g('Pool', 'How Pool plays and sounds.', [
      s('Helpers', 'The aim line and the power meter.', { words: 'pool aim guide billiards' }),
      s('Sensitivity', 'How far you pull for full power.', { options: ['Low', 'Medium', 'High'], words: 'pool power mouse' }),
      s('Computer', 'How well the computer plays.', { find: ['Computer', 'Computer difficulty'], words: 'pool difficulty ai opponent level easy hard' }),
      s('Sound', 'Pool’s sound and volume.', { words: 'mute volume audio' }),
    ], { words: 'game billiards' }),
    g('Gladiator', 'How Gladiator sounds.', [
      s('Sound', 'Gladiator’s sound and volume.', { words: 'mute volume audio' }),
      s('Music', 'War drums in the arena, a lyre in town.', { words: 'mute audio' }),
    ], { words: 'game' }),
    g('Empires At War', 'How Empires At War plays and sounds.', [
      s('Sound', 'Empires At War’s sound and volume.', { words: 'mute volume audio' }),
      s('Music', 'Empires At War’s music.', { words: 'mute audio' }),
      s('Day ends sound', 'A soft tick each day in Galactic conquest.', { words: 'tick audio' }),
      s('Sound mix', 'Battle, unit responses, interface, ambience and music each have their own volume.', { words: 'volume audio voices effects' }),
      s('Multiplayer name', 'The name you join multiplayer with.', { words: 'online nickname player' }),
      s('Health bars', 'Which ships show a health bar.', { options: ['Damaged', 'Always', 'Selected only'], words: 'hp life' }),
      s('Team rings under ships', undefined, { words: 'circle colour selection' }),
      s('Show weapon ranges on hover', 'Rings for each gun’s reach and the sensors round the ship or station under the pointer.', { words: 'range circle guns' }),
      s('Screen shake and flash', 'The view shakes and flashes when a big ship or a station blows up.', { words: 'explosion motion epilepsy camera' }),
      s('Snap windows to dock points', 'Dragging a window in the game snaps it onto the anchor it is dropped near.', { words: 'panels hud layout' }),
      s('Fog of war grid', 'Where sight ends, cell by cell.', { words: 'vision' }),
      s('Messages', 'Builds, captures and research, or only what goes wrong.', { options: ['All', 'Alerts only'], words: 'toasts notifications' }),
      s('Ships the station isn’t upgraded for', 'Whether the shipyard shows them.', { find: ['Ships the station isn’t upgraded for', 'Locked ships'], options: ['Hide', 'Show greyed out'], words: 'locked shipyard' }),
      s('Camera scroll speed', 'How fast the camera moves with a mouse.', { words: 'pan sensitivity' }),
      s('Camera glide', 'The view eases in and out and glides on after a drag.', { words: 'inertia smooth motion' }),
      s('Edge scrolling', 'Moving the mouse to the edge of the screen moves the view.', { options: ['Off', 'Fullscreen only', 'Always'], words: 'camera pan border' }),
      s('Key bindings', 'The keys of Empires At War, changed in the game.', { words: 'keybinds shortcuts hotkeys controls keyboard wasd' }),
    ], { words: 'game rts' }),
  ]),

  ...at({ pane: 'studio', needs: ['user'] }, [
    ...image,
    g('Video', 'Which files each video model runs with, from what ComfyUI has installed.', [], { words: 'video studio minimax ltx' }),
    ...Object.entries(FAMILY_LABEL).map(([id, family]) =>
      g(
        family,
        'The files this video model runs with.',
        [
          ['Video model', 'checkpoint diffusion'],
          ['Text encoder', 'clip'],
          ['Video VAE', 'decoder'],
          ['Audio VAE', 'sound decoder'],
          id === 'minimax_h3' ? ['Turbo LoRA (optional)', 'fast distilled'] : ['Latent upscaler', 'upscale resolution'],
        ].map(([name, words]) => s(name, `For ${family}. Automatic takes an installed file whose name says the model.`, { on: 'Video', options: ['Automatic'], words: `video studio comfyui ${words}` })),
        { on: 'Video', words: 'video studio comfyui' },
      ),
    ),
    s('Check ComfyUI again', 'Reads what ComfyUI has installed once more.', { on: 'Video', words: 'refresh video models' }),
  ]),

  ...at({ pane: 'mail', needs: ['user'] }, [
    g('Reading', 'How Mail shows a message.', [
      s('Mark as read', 'When opening a conversation marks it as read.', { options: ['When opened', 'After a delay', 'Never'], words: 'unread seen' }),
      s('Delay', 'How long a conversation is open before it counts as read.', { on: 'Mark as read', find: ['Delay', 'Seconds before it is marked as read'], words: 'mark as read seconds' }),
      s('Remote content', 'Images and styles that live on the sender’s server, in HTML mail.', { options: ['Ask', 'Allowed senders', 'Always load'], words: 'load images tracking pixels privacy block pictures' }),
      s('Quoted text', 'The earlier messages under a reply.', { options: ['Collapsed', 'Expanded'], words: 'reply history' }),
    ]),
    g('Allowed senders', 'Senders and domains whose remote content loads without asking.', [
      s('Add sender or domain…', 'An address or a whole domain.', { words: 'whitelist images remote content allow' }),
    ], { many: true, words: 'whitelist images remote content clear' }),
    g('Writing', 'How Mail answers and sends.', [
      s('Reply key', 'What R does in Mail. A is always reply all.', { find: ['Reply key', 'What R does'], options: ['Reply', 'Reply all'], words: 'shortcut keyboard' }),
      s('Ctrl+Enter sends', 'While writing a message. The Send button always does.', { words: 'shortcut keyboard send' }),
      s('Opens on', 'The account Mail shows first.', { needs: ['mail'], on: 'Writing', words: 'default account' }),
      s('New messages are from', 'The address a new message starts with.', { find: /^new messages (are )?from/, needs: ['mail'], on: 'Writing', words: 'identity default address alias sender' }),
    ]),
    g('Signature', 'The text under your messages.', [
      s('In new messages', 'Signature in new messages.', { words: 'sign' }),
      s('In replies', 'Signature above the quoted message.', { words: 'sign' }),
      s('In forwards', 'Signature above the forwarded message.', { words: 'sign' }),
      s('Signature text', 'A plain-text signature for each of your addresses.', { find: /^signature for/, needs: ['mail'], on: 'In new messages', many: true, words: 'write edit identity footer' }),
    ], { words: 'sign footer' }),
    g('Notifications', 'Mail’s notifications.', [s('New mail', 'Unread mail arriving in an Inbox is switched on or off with the other notifications.', { words: 'notify alert push' })]),
  ]),

  ...at({ pane: 'notebook' }, [s('Open notes in', 'Whether a note opens to read or to edit.', { options: labels(NOTEBOOK_OPEN), words: 'markdown default view' })]),

  ...at({ pane: 'amp' }, [
    g('Playback', 'How Omamp goes through your music.', [
      s('Shuffle', 'Plays in a random order.', { words: 'random music' }),
      s('Repeat', 'What happens at the end.', { options: ['Off', 'The folder', 'One track'], words: 'loop music' }),
    ]),
    g('Equalizer', 'The sound of Omamp.', [
      s('Equalizer on', undefined, { words: 'eq bass treble' }),
      s('Preset', 'The equalizer’s bands.', { find: ['Preset', 'Equalizer preset'], options: Object.keys(AMP_PRESETS), words: 'eq bass treble' }),
    ], { words: 'eq bass treble' }),
    g('Display', 'What Omamp shows.', [
      s('Visualizer', undefined, { options: ['Spectrum', 'Oscilloscope', 'Off'], words: 'music bars scope' }),
      s('Time', 'What Omamp’s clock counts.', { options: ['Elapsed', 'Remaining'], words: 'clock music' }),
      s('Equalizer window', undefined, { words: 'show hide eq' }),
      s('Playlist window', undefined, { words: 'show hide' }),
    ]),
  ]),

  ...at({ pane: 'pdf' }, [
    s('Sidebar', 'Page thumbnails and the outline.', { words: 'pdf contents' }),
    s('Night mode', 'Pages dark, with light text.', { words: 'pdf dark invert' }),
  ]),
  ...at({ pane: 'preview' }, [s('Sidebar', 'The other pictures in the folder.', { words: 'preview images thumbnails' })]),

  ...at({ pane: 'terminal' }, [
    g('Text size', 'How big the terminal’s letters are.', [
      s('Desktop', 'The text size on wider screens.', { words: 'terminal font size bigger smaller' }),
      s('Phone', 'The text size on narrow screens.', { words: 'terminal font size mobile bigger smaller' }),
    ], { words: 'terminal font size letters' }),
    g('Zoom', 'Zoom is for one terminal tab at a time, until it closes.', [], { words: 'terminal font size pinch' }),
    g('Tabs', 'The terminal’s tab bar.', [s('Show the tab bar with a single tab too', undefined, { words: 'terminal always' })]),
    g('Startup file', 'What a terminal runs when it opens.', [s('Run ~/.mvshrc when a terminal opens', 'Put aliases, exports and other shell lines in it, like a .bashrc.', { words: 'alias aliases profile rc bashrc msh' })], { words: 'mvshrc bashrc profile alias' }),
    g('Touch screens', 'The terminal on a touch screen.', [s('Extra keys above the keyboard: Esc, Tab, Ctrl, Alt, Shift, arrows', undefined, { words: 'phone mobile touch' })]),
    g('Colours', 'The terminal follows the desktop’s theme and accent.', [s('Open Appearance settings', undefined, { words: 'terminal theme colors' })], { words: 'colors theme' }),
  ]),

  ...at({ pane: 'weather' }, [s('Units', 'How Weather and its widgets show temperature and wind.', { options: ['Celsius, km/h', 'Fahrenheit, mph'], words: 'temperature degrees metric imperial wind' })]),

  ...at({ pane: 'sync', needs: ['user'] }, [
    s('Sync now', 'Whether everything is saved, and syncing now.', { find: 'Status', words: 'refresh status devices upload' }),
    g('Storage', 'How much of your account’s storage is used, and by what.', [s('Your other limits', 'What else your account may keep.', { on: 'Storage', words: 'quota limit artifacts memories tasks' })], { many: true, words: 'quota space full disk usage left' }),
  ]),

  ...at({ pane: 'users', needs: ['user', 'admin'] }, [
    g('Sign-up', 'Who can make an account here.', [
      s('Open for new accounts', 'Whether any GitHub account can sign up.', { words: 'registration register close' }),
      s('Accounts', 'The most accounts there can be.', { words: 'cap maximum users full' }),
    ], { words: 'registration register' }),
    g('Limits', 'What each account may keep, and use in an hour: a default for regular accounts and one for admins.', LIMITS.map((l) => s(l.label, l.help, { words: 'limit quota cap maximum per account override' })), { words: 'quota cap' }),
    g('Speech to text', 'The server that writes down what people dictate.', [
      s('Address', 'The address of the speech to text server.', { words: 'stt whisper speaches url dictation' }),
      s('Model', 'The model it transcribes with.', { words: 'stt whisper speaches dictation' }),
      s('API key', 'Its key, if it asks for one.', { words: 'stt whisper token secret dictation' }),
    ], { words: 'stt whisper speaches dictation transcription' }),
    g('Accounts', 'Every account: pick one for its limits, its access and its page.', [
      s('Search accounts', 'By login or name.', { words: 'find users people' }),
      s('Agents can look at artifacts', 'On an account’s page: whether its agents may look at what they made in a sandboxed browser.', { on: 'Accounts', words: 'browser viewer screenshots access user' }),
      s('Python runner', 'On an account’s page: whether its agents may run Python in a sandbox.', { on: 'Accounts', words: 'code scripts sandbox access user' }),
      s('Sign out everywhere', 'On an account’s page: ends its sessions on every device.', { on: 'Accounts', words: 'log out sessions user' }),
      s('Ban', 'On an account’s page: signs it out and keeps it out, or lets it back in.', { on: 'Accounts', find: ['Ban', 'Unban', 'Banned'], words: 'block unban user' }),
      s('Delete account', 'On an account’s page: everything it stored goes, for good.', { on: 'Accounts', words: 'remove user' }),
      s('About an account', 'On an account’s page: its GitHub, when it joined, what it stores and what it linked.', { on: 'Accounts', find: ['GitHub', 'Joined', 'Stores', 'Linked'], words: 'user details storage' }),
    ], { many: true, words: 'users people list' }),
  ]),

  ...at({ pane: 'about' }, [
    s('Updates', 'Which version this is, and whether a newer one is out.', { words: 'version upgrade release new' }),
    s('Build', 'The commit and when it was built.', { words: 'version commit date' }),
    s('Source', 'The code, on GitHub.', { words: 'repository open source code' }),
    g('App', 'The app’s own reload and cache.', appRows, { needs: ['cloudApp'] }),
  ]),
]

/** Every setting, in the order of the panes and sections they are in. */
export const SETTINGS: Setting[] = [...AGENTS, ...OS]
