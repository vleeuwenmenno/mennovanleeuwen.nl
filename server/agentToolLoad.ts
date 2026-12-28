// Deferred tools (README → Agents → "Tools loaded on demand"): rarely used or heavy tools are not
// sent with their full JSON schema every round. The system prompt lists them by name with a
// one-line summary, and the model loads the ones it needs with load_tools; from the next round on
// they are sent whole and callable. The loaded set is kept per thread (agent_threads.loaded_tools).
//
// Deferring changes only *when* a tool's schema is sent, never *whether* the thread may use it:
// everything here works on the list toolsFor already filtered (groups, plan mode, settings).

type ToolDef = { type: 'function'; function: { name: string; description: string; parameters: { type: 'object'; properties: Record<string, unknown>; required?: string[] } } }

/**
 * The built-in tools that wait for load_tools, with the heading they are listed under. Every
 * plugin (MCP) tool is deferred too (isDeferred). Everyday tools (threads search, web, notes,
 * memory, files, terminal, ask_user, update_todos, subagents, generate_image…) are not here.
 */
export const DEFERRED_TOOLS: Record<string, string> = {
  plan_video: 'Video',
  render_video: 'Video',
  make_image_mask: 'Image masks, profiles and learnings',
  list_image_masks: 'Image masks, profiles and learnings',
  save_image_learning: 'Image masks, profiles and learnings',
  read_image_learnings: 'Image masks, profiles and learnings',
  save_image_profile: 'Image masks, profiles and learnings',
  model_details: 'Image masks, profiles and learnings',
  save_generated_image: 'Seafile',
  seafile_mkdir: 'Seafile',
  seafile_rename: 'Seafile',
  seafile_move: 'Seafile',
  seafile_delete: 'Seafile',
  create_task: 'Background tasks',
  update_task: 'Background tasks',
  cancel_task: 'Background tasks',
  run_task_now: 'Background tasks',
  create_thread: 'Managing threads and projects',
  rename_thread: 'Managing threads and projects',
  archive_thread: 'Managing threads and projects',
  pin_thread: 'Managing threads and projects',
  stop_thread: 'Managing threads and projects',
  delete_thread: 'Managing threads and projects',
  move_thread: 'Managing threads and projects',
  create_project: 'Managing threads and projects',
  rename_project: 'Managing threads and projects',
  link_note_to_event: 'Notes and calendar events',
  unlink_note_from_event: 'Notes and calendar events',
  events_for_note: 'Notes and calendar events',
  notes_for_event: 'Notes and calendar events',
  make_meeting_note: 'Notes and calendar events',
  add_vocabulary_term: 'Dictation',
  artifact_git_status: 'Artifacts linked to Git',
  artifact_git_sync: 'Artifacts linked to Git',
  artifact_git_commit: 'Artifacts linked to Git',
}

export const LOAD_TOOLS = 'load_tools'
const PLUGIN_SEP = '__'

/** Plugin tools are named <server>__<tool> (server/agentPlugins.ts); no built-in has "__". */
export const isDeferred = (name: string) => name in DEFERRED_TOOLS || name.includes(PLUGIN_SEP)
const headingOf = (name: string) => DEFERRED_TOOLS[name] ?? (name.includes(PLUGIN_SEP) ? `Plugin ${name.split(PLUGIN_SEP)[0]}` : 'Other')

/** The first sentence of a description, at most about 100 characters. */
export function summaryOf(description: string): string {
  const flat = description.replace(/\s+/g, ' ').trim()
  const first = /^(.+?[.!?])(\s|$)/.exec(flat)?.[1] ?? flat
  return first.length > 100 ? `${first.slice(0, 97).replace(/\s+\S*$/, '')}…` : first
}

/** The tool that loads deferred tools. Always sent while any tool is deferred. */
export function loadToolsTool(): ToolDef {
  return {
    type: 'function',
    function: {
      name: LOAD_TOOLS,
      description: 'Load deferred tools (listed under "Tools to load" in the system prompt) by exact name, or find them by keyword with query. Answers each tool\'s full description and parameters; from your next reply on they are offered and callable. Load only what the task needs.',
      parameters: {
        type: 'object',
        properties: {
          names: { type: 'array', items: { type: 'string' }, maxItems: 20, description: 'Exact tool names from the list' },
          query: { type: 'string', maxLength: 100, description: 'Optional keywords matched against the deferred tools\' names and descriptions; up to 5 best matches are loaded' },
        },
        required: [],
      },
    },
  }
}

/**
 * What a round sends: the always-loaded tools in their own order, then load_tools, then the
 * loaded deferred ones in the order they were loaded (appended, so earlier rounds' prefix stays).
 * `deferred` is what the system prompt lists (all allowed deferred tools, loaded or not), so the
 * list stays the same when something is loaded.
 */
export function splitTools(all: ToolDef[], loaded: readonly string[]): { sent: ToolDef[]; deferred: ToolDef[] } {
  const deferred = all.filter((t) => isDeferred(t.function.name))
  if (!deferred.length) return { sent: all, deferred }
  const byName = new Map(deferred.map((t) => [t.function.name, t]))
  const extra = [...new Set(loaded)].map((n) => byName.get(n)).filter((t): t is ToolDef => !!t)
  return { sent: [...all.filter((t) => !isDeferred(t.function.name)), loadToolsTool(), ...extra], deferred }
}

/** The compact list for the system prompt: one line a tool, under a heading per kind or plugin. */
export function deferredPrompt(deferred: ToolDef[]): string {
  if (!deferred.length) return ''
  const groups = new Map<string, string[]>()
  for (const t of deferred) {
    const h = headingOf(t.function.name)
    groups.set(h, [...(groups.get(h) ?? []), `- ${t.function.name}: ${summaryOf(t.function.description)}`])
  }
  return [
    'Tools to load: these are available in this thread, but their parameters are not sent until you need them. Call load_tools with their names (or a query) first; they are callable from your next reply on and stay loaded in this thread.',
    ...[...groups].map(([h, lines]) => `${h}:\n${lines.join('\n')}`),
  ].join('\n')
}

const words = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1)

/**
 * A load_tools call: the tools it names (or finds), whole, and the thread's loaded set after it.
 * Only tools in `deferred` (what this thread may use) can be loaded.
 */
export function loadTools(args: Record<string, unknown>, deferred: ToolDef[], loaded: readonly string[]): { output: string; loaded: string[] } {
  const byName = new Map(deferred.map((t) => [t.function.name, t]))
  const asked = Array.isArray(args.names) ? args.names.filter((n): n is string => typeof n === 'string').map((n) => n.trim()).filter(Boolean).slice(0, 20) : []
  const found = asked.filter((n) => byName.has(n))
  const unknown = asked.filter((n) => !byName.has(n))
  const query = typeof args.query === 'string' ? words(args.query.slice(0, 100)) : []
  if (query.length) {
    const scored = deferred
      .map((t) => {
        const name = words(t.function.name.replaceAll('_', ' '))
        const desc = words(t.function.description)
        return { n: t.function.name, s: query.reduce((s, q) => s + (name.some((w) => w.includes(q)) ? 3 : 0) + (desc.includes(q) ? 1 : 0), 0) }
      })
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s)
      .slice(0, 5)
    for (const x of scored) if (!found.includes(x.n)) found.push(x.n)
  }
  if (!found.length)
    return { output: JSON.stringify({ error: `${unknown.length ? `Not deferred tools of this thread: ${unknown.join(', ')}. ` : ''}${query.length ? 'Nothing matched the query. ' : ''}Give exact names from "Tools to load", or a query.` }), loaded: [...loaded] }
  const next = [...new Set([...loaded, ...found])]
  const tools = found.map((n) => ({ name: n, description: byName.get(n)!.function.description, parameters: byName.get(n)!.function.parameters }))
  return { output: JSON.stringify({ loaded: tools, ...(unknown.length ? { unknown } : {}), note: 'Loaded: call them from your next reply on.' }), loaded: next }
}

/**
 * A call to a deferred tool the thread may use but has not loaded: it is not run (its arguments
 * were written without the schema), it is loaded now, and the answer carries the schema so the
 * next reply can call it properly.
 */
export function unloadedCall(name: string, deferred: ToolDef[], loaded: readonly string[]): { output: string; loaded: string[] } | null {
  const t = deferred.find((d) => d.function.name === name)
  if (!t) return null
  return {
    output: JSON.stringify({ error: `${name} was not loaded, so it did not run. It is loaded now: check its parameters below and call it again in your next reply.`, tool: { name, description: t.function.description, parameters: t.function.parameters } }),
    loaded: [...new Set([...loaded, name])],
  }
}

/** The loaded set as stored (agent_threads.loaded_tools, JSON list); null or junk is none. */
export function parseLoaded(raw: string | null | undefined): string[] {
  if (!raw) return []
  try {
    const v = JSON.parse(raw)
    return Array.isArray(v) ? v.filter((n): n is string => typeof n === 'string').slice(0, 500) : []
  } catch {
    return []
  }
}
