// Bank accounts (server/bank.ts, server/agentBank.ts): what the browser and the server must agree on.
// No DOM or Node APIs here.

/** The agents' bank tools: they only read. There is no tool, route or request here that pays anything. */
export const BANK_TOOLS: ReadonlySet<string> = new Set(['bank_accounts', 'bank_transactions', 'bank_refresh'])

/**
 * What may run without asking in a thread (or a task's run) that has read bank data: tools that only
 * look at the account's own things here or on its own linked servers, or that never leave the app.
 * Everything else asks first, in every permission mode, so nothing that came from the bank goes to
 * a web site, a search provider, a file, a note, another thread or a picture model unseen. A new
 * tool is not in this list, so it asks until someone decides otherwise. (web_fetch is here because
 * addresses the thread was given may be read; an address the agent built itself asks, server/agents.ts.)
 */
export const BANK_FREE: ReadonlySet<string> = new Set([
  ...BANK_TOOLS,
  'web_fetch',
  'search_threads', 'read_thread', 'list_threads', 'list_projects', 'list_tasks',
  'search_notes', 'notes_for_event', 'events_for_note',
  'calendar_list_calendars', 'calendar_list_events',
  'mail_list_accounts', 'mail_search', 'mail_read',
  'seafile_list', 'seafile_search', 'seafile_read',
  'photos_search', 'photos_view',
  'read_file', 'list_dir', 'glob', 'grep',
  'artifact_list', 'artifact_read', 'artifact_console', 'artifact_git_status',
  'use_skill', 'read_skill_file',
  'list_icons', 'list_generated_images', 'list_image_attachments', 'list_image_masks', 'view_generated_image', 'read_image_learnings',
  'ask_user', 'update_todos', 'view_attachment', 'recall', 'exit_plan_mode', 'task_report',
  // Subagents are marked like their parent, so the same rules (and the same models) hold for them.
  'spawn_agent', 'message_agent', 'stop_agent', 'list_agents', 'agent_status',
])

export const BANK_ASK = 'This thread has bank data in it, so anything that could take some of it elsewhere asks you first.'

/** Which models may see bank data: every one on the account's own custom endpoints (`own`), and the ones named. */
export type BankModels = { own: boolean; models: string[] }
export const DEFAULT_BANK_MODELS: BankModels = { own: true, models: [] }
export const bankModelOk = (allowed: BankModels, model: string) => (model.startsWith('custom/') && allowed.own) || allowed.models.includes(model)

/** How long transactions are kept, in days, as Settings offers it. */
export const BANK_RETENTION = [30, 90, 180, 365, 730]
export const BANK_RETENTION_DEFAULT = 90

/** Said before a consent runs out, this many days ahead. */
export const CONSENT_SOON_DAYS = 7
