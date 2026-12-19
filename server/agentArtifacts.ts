import type { User } from './auth.ts'

// The agent's artifact tools (the "artifacts" tool group in server/agents.ts): list, read,
// create and change the user's artifacts through server/artifactStore.ts. Writes make a new
// version (author 'agent'), so nothing an agent does overwrites what was there. Plan mode refuses
// the writes (server/agents.ts decides that, not this module).

type ToolDef = { type: 'function'; function: { name: string; description: string; parameters: { type: 'object'; properties: Record<string, unknown>; required?: string[] } } }

/** Tools that change something: refused in Plan mode. */
export const ARTIFACT_WRITES = new Set(['artifact_create', 'artifact_update'])
export const ARTIFACT_TOOLS = new Set(['artifact_list', 'artifact_read', ...ARTIFACT_WRITES])

/** The tool definitions, in the same shape as server/agentCalendar.ts calendarTools(). */
export function artifactTools(): ToolDef[] {
  throw new Error('not implemented')
}

/** One paragraph for the system prompt while the group is on: when and how to make artifacts. */
export function artifactPrompt(): string {
  throw new Error('not implemented')
}

/**
 * Runs one artifact tool for the user and returns its result as a JSON string for the model.
 * Errors from the store (HttpError) are returned as { error: message }, never thrown; an unknown
 * tool name throws.
 */
export async function runArtifactTool(user: User, name: string, args: Record<string, unknown>): Promise<string> {
  void user, name, args
  throw new Error('not implemented')
}
