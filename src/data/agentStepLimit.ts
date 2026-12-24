// How far one message of the user's may take the agent: the rounds of tools (a round is one model
// call and the tools it asks for) and the time, before it has to answer with what it has. Settings →
// Agents → New threads → Step limit picks a level; the server applies it (server/agents.ts turn).
// Shared by the server and the Agents app. No DOM or Node APIs here.

/** Times the shortest limits, as Settings offers them. */
export const STEP_LEVELS = [1, 2, 4, 8]
export const STEP_LEVEL_DEFAULT = 4

export const stepLevelOf = (v: unknown): number => (typeof v === 'number' && STEP_LEVELS.includes(v) ? v : STEP_LEVEL_DEFAULT)

/** `folder`: with a work folder, in either mode. `todos`: while the todo list has open items. */
export type StepLimits = { quick: number; deep: number; folder: number; todos: number; hours: number }

export function stepLimits(level: number): StepLimits {
  // The time stops at 4 hours: a turn that loops should not run through the night.
  return { quick: 6 * level, deep: 24 * level, folder: 60 * level, todos: 150 * level, hours: Math.min(level, 4) }
}

export const stepsFor = (l: StepLimits, mode: 'quick' | 'deep', workdir: boolean, openTodos: number): number =>
  openTodos ? l.todos : workdir ? Math.max(l.folder, l[mode]) : l[mode]
