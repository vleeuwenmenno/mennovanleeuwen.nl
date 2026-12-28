// What a turn's steps are called and what its waiting line says, for the Agents app and the agents
// command: a Python step named after what it does, how a run ended in plain words, and what the
// model is writing, running or waiting for. All of it comes from the model, so it is shown as
// plain text: one line, of a limited length. No browser code here: the checks import it as it is.

import type { AgentMessage, PendingApproval, ToolCall } from './agents'
import { TASK_TOOLS } from './agentTaskPolicy.ts'

const LABEL_CHARS = 100
/** Text from the model as one plain line: no line breaks, control or direction characters, cut at `most`. */
export function plainLine(text: unknown, most = LABEL_CHARS): string {
  if (typeof text !== 'string') return ''
  const line = [...text.slice(0, 4000).replace(/[؜​‎‏‪-‮⁦-⁩﻿]/g, '').replace(/[\s\p{Cc}]+/gu, ' ').trim()]
  return line.length > most ? `${line.slice(0, most - 1).join('').trimEnd()}…` : line.join('')
}

/**
 * What a script says it does: its first comment or docstring line, when that comes before any code
 * (imports aside) and reads like a short sentence rather than like code or a divider.
 */
export function scriptSays(code: unknown): string {
  if (typeof code !== 'string') return ''
  let quote = ''
  for (const raw of code.slice(0, 4000).split('\n').slice(0, 30)) {
    let line = raw.trim()
    if (!line || /^#!|^#.*coding[:=]/.test(line) || (!quote && /^(import|from)\s/.test(line))) continue
    const open = quote ? null : /^[rRuU]?("""|''')(.*)$/.exec(line)
    if (open) {
      quote = open[1]
      line = open[2].trim()
      if (!line) continue
    } else if (!quote && !line.startsWith('#')) return ''
    const said = (quote ? line.split(quote)[0] : line.replace(/^#+/, '')).trim().replace(/[.:…]+$/, '')
    const words = said.split(/\s+/).length
    const sentence = words >= 3 && said.length <= LABEL_CHARS && /^\p{L}/u.test(said) && !/[=;{}<>\\|`]|\w[([]|--/.test(said) && !/^(type|noqa|pylint|pip|todo|fixme|copyright|license|usage)\b/i.test(said)
    return sentence ? plainLine(said) : ''
  }
  return ''
}

const arg = (call: ToolCall, key: string) => plainLine(call.arguments?.[key])

/**
 * A python_run step's name: what the model says it does, else the artifact it is for, else what the
 * script itself says. `python`: whether the name leaves out that it was Python, for a quiet hint.
 */
export function pythonStep(call: ToolCall): { label: string; python: boolean } {
  const said = arg(call, 'description')
  if (said) return { label: said, python: true }
  const title = arg(call, 'title')
  if (title) return { label: `Ran a Python script for “${title}”`, python: false }
  const script = scriptSays(call.arguments?.code)
  return script ? { label: script, python: true } : { label: 'Ran a Python script', python: false }
}

/** What a terminal step does: the model's own words, else the command. */
export const terminalStep = (call: ToolCall) => arg(call, 'description') || `Ran ${plainLine(String(call.arguments?.command ?? '').split('\n')[0], 80)}`

// --- a Python run's result -----------------------------------------------------------------------

/** What python_run returns (server/agentPython.ts runPythonTool). */
export type PythonAnswer = {
  exit_code: number | null
  signal?: number
  timed_out: boolean
  sandbox_error?: boolean
  duration_ms: number
  stdout: string
  stderr: string
  output_cut?: boolean
  /** Without artifact_id every file it made; with one, only what changed. No status in older results */
  files: { path: string; size: number; status?: 'new' | 'changed' }[]
  /** With artifact_id: the files deleted, and how many stayed as they were */
  removed?: string[]
  unchanged?: number
  artifact?: { id: string; version: number; title: string }
  skipped?: string[]
  note?: string
  error?: string
}

/** A python_run result, or null for anything else (an { error } alone, or an older shape). */
export function pythonAnswer(parsed: unknown): PythonAnswer | null {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const r = parsed as Partial<PythonAnswer>
  return typeof r.stdout === 'string' && typeof r.stderr === 'string' && Array.isArray(r.files) ? (r as PythonAnswer) : null
}

const files = (r: PythonAnswer) => [r.files.length ? `${r.files.length} ${r.files.length === 1 ? 'file' : 'files'}` : '', r.removed?.length ? `${r.removed.length} removed` : ''].filter(Boolean).join(' · ')

/** Why a run failed, in plain words; '' for one that went well. */
export function pythonFailure(r: PythonAnswer): string {
  if (r.timed_out) return 'out of time'
  if (r.sandbox_error) return 'the sandbox failed'
  // Killed outright, or Python said so itself in the last line of its traceback.
  if (r.signal === 9 || (r.exit_code !== 0 && /(^|\n)[\w.]*MemoryError\b[^\n]*\s*$/.test(r.stderr))) return 'stopped: too much memory'
  if (r.signal) return 'stopped'
  if (r.exit_code !== 0) return 'failed'
  return r.error ? 'files not saved' : ''
}

/** What else the step's line says: the time once it took a second or more, and the files made. */
export const pythonStatus = (r: PythonAnswer): string => [r.duration_ms >= 1000 ? `${(r.duration_ms / 1000).toFixed(1)} s` : '', files(r)].filter(Boolean).join(' · ')

/** "exit 0 · 164 ms · 3 files": exactly how it ended, for the opened step. */
export function pythonDetail(r: PythonAnswer): string {
  const end = r.timed_out ? 'out of time' : r.sandbox_error ? 'sandbox failed' : r.signal ? `killed (signal ${r.signal})` : `exit ${r.exit_code}`
  return [end, r.duration_ms < 1000 ? `${r.duration_ms} ms` : `${(r.duration_ms / 1000).toFixed(1)} s`, files(r)].filter(Boolean).join(' · ')
}

// --- the waiting line ---------------------------------------------------------------------------

/** The tool call the model is writing now (server/agentCallWriting.ts). */
export type CallWriting = { tool: string; chars: number; lines: number; path?: string; description?: string }

const WRITES: Record<string, string> = {
  terminal: 'Writing a command',
  write_file: 'Writing a file',
  seafile_write: 'Writing a file',
  edit_file: 'Editing a file',
  multi_edit: 'Editing a file',
  artifact_create: 'Writing an artifact',
  artifact_update: 'Changing an artifact',
  artifact_git_commit: 'Writing a commit',
  create_note: 'Writing a note',
  update_note: 'Changing a note',
  mail_draft: 'Writing an email',
  mail_send: 'Writing an email',
  ask_user: 'Writing a question for you',
  exit_plan_mode: 'Writing the plan',
  update_todos: 'Updating the plan',
}

/** A tool in plain words: "Search mail", "github: create issue". */
function plainTool(tool: string): string {
  const label = Object.hasOwn(TASK_TOOLS, tool) ? TASK_TOOLS[tool].label.replace(/ \(.*\)$/, '') : ''
  return label || plainLine(tool.replace('__', ': ').replace(/_/g, ' '), 60)
}

/** "Writing index.html…" and, apart so it can stay in view on a narrow screen, how much there is. */
export function writingText(w: CallWriting): { text: string; amount: string } {
  const name = plainLine(w.path?.split('/').filter(Boolean).pop(), 80)
  const about = plainLine(w.description)
  const what =
    w.tool === 'python_run'
      ? about ? `Writing Python: ${about}` : 'Writing a Python script'
      : w.tool === 'terminal' && about
        ? `Writing a command: ${about}`
        : name
          ? `${w.tool === 'edit_file' || w.tool === 'multi_edit' ? 'Editing' : 'Writing'} ${name}`
          : Object.hasOwn(WRITES, w.tool) ? WRITES[w.tool] : `Preparing: ${plainTool(w.tool)}`
  const amount = w.lines > 1 ? `${w.lines.toLocaleString('en')} lines` : w.chars >= 100 ? `${w.chars.toLocaleString('en')} characters` : ''
  return { text: `${what.replace(/…$/, '')}…`, amount }
}

/** What a turn is waiting for. `id` changes when it is something else; `since` (the server's clock) is when it began. */
export type Wait = { id: string; text: string; amount?: string; timed?: boolean; since?: number }

/**
 * What the turn under way is doing, for the line under the conversation. A running step's card
 * says what runs right above it, so the line only says that it runs, and for how long.
 */
export function waitingFor(o: { messages: AgentMessage[]; approvals: Pick<PendingApproval, 'kind' | 'child'>[]; writing?: CallWriting | null; model?: string | null }): Wait {
  if (o.writing) return { id: 'writing', ...writingText(o.writing) }
  const asks = o.approvals.filter((a) => !a.child)
  if (asks.some((a) => a.kind === 'question')) return { id: 'answer', text: 'Waiting for your answer…' }
  const changes = asks.filter((a) => a.kind === 'approval').length
  if (changes) return { id: 'approval', text: changes > 1 ? `Waiting for you to allow ${changes} steps…` : 'Waiting for you to allow this…' }
  let at = o.messages.length - 1
  while (at >= 0 && o.messages[at].role === 'tool') at--
  const last = at < 0 ? undefined : o.messages[at]
  const open = last?.role === 'assistant' ? (last.toolCalls?.length ?? 0) - (o.messages.length - 1 - at) : 0
  if (open > 0) return { id: `run-${last!.id}`, text: open > 1 ? `Running ${open} steps…` : 'Running…', timed: true, since: last!.createdAt }
  const newest = o.messages.at(-1)
  const model = plainLine(o.model, 60)
  return { id: `model-${newest?.id ?? 0}`, text: model ? `Waiting for ${model}…` : 'Working…', timed: true, since: newest?.createdAt }
}

/** How long a wait has been going, once it is worth saying: "12 s", "2 min 5 s". */
export function waitedText(ms: number): string {
  const s = Math.floor(ms / 1000)
  if (s < 4) return ''
  const min = Math.floor(s / 60)
  return min ? `${min} min ${s % 60} s` : `${s} s`
}

/** What an artifact_read of one file is called. A part of a large file says which lines it holds
 * (server/agentArtifacts.ts puts them before the text); until it is in, where it starts. */
export function artifactReadLabel(path: string, offset: unknown, result?: string): string {
  const part = /^\{"path":"(?:[^"\\]|\\.)*","size":\d+,"version":\d+,"firstLine":(\d+),"lastLine":(\d+)/.exec(result ?? '')
  const lines = part ? (part[1] === part[2] ? `, line ${part[1]}` : `, lines ${part[1]}–${part[2]}`) : typeof offset === 'number' ? `, from line ${offset}` : ''
  return `Read ${path} of an artifact${lines}`
}
