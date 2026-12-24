import { claimClientCall, sendClientResult, type ToolCall } from '../data/agents'
import { readConsole } from '../data/artifactConsole'

// The agent's artifact_console (server/agentArtifactConsole.ts): this tab answers when it has the
// artifact open, from what its viewer's console holds. It only reads: nothing goes to the page.

/** This tab, so the server knows when every window has said it doesn't have the artifact open. */
const TAB = Math.random().toString(36).slice(2)

export const isConsoleCall = (call: ToolCall) => call.name === 'artifact_console'

export async function answerConsoleCall(thread: string, callId: string, call: ToolCall) {
  const read = () => readConsole(String(call.arguments?.id ?? ''), thread)
  try {
    if (!read()) return void (await sendClientResult(thread, callId, '', 1, { result: { without: TAB } }))
    // Another window can have it open too: the first to claim the call answers it.
    if (await claimClientCall(thread, callId)) await sendClientResult(thread, callId, '', 0, { result: read() })
  } catch {
    /* answered already, or the turn stopped */
  }
}
