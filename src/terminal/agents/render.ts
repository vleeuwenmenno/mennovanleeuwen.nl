import { shortModelName } from '../../data/agentModelNames'
import { agentMasks, generatedImage } from '../../data/agentImages'
import { calendarTime, clearedText, compactionText, keptText, toolLabel, toolNow, type AgentMessage, type Todo, type ToolCall } from '../../data/agents'
import { IMAGE_REVIEW_LABEL, isImageReview, modelDetailsLabel, qualityNote } from '../../data/imageToolLabel'
import { pythonAnswer, pythonDetail, pythonFailure, pythonStatus, plainLine, waitingFor } from '../../data/agentSteps'
import { visibleText, type ArtifactGitDiffFile } from '../../data/artifactGit'
import { aboutText, valueText, type AboutRow, type AboutValue, type PluginAbout } from '../../data/toolCard'
import { diffCounts, diffLines } from './diff'
import { markdown } from './markdown'
import { clipLine, count, seg, width, wrap, type Line } from './text'

// How the agents TUI shows a conversation: your messages after >, replies after ●, each tool call
// as a line with what came of it under ⎿, edits as diffs, like a coding agent's CLI.

const s = (call: ToolCall, k: string) => (typeof call.arguments?.[k] === 'string' ? (call.arguments[k] as string) : '')
const oneLine = (t: string, n = 80) => {
  const l = t.replace(/\s+/g, ' ').trim()
  return l.length > n ? `${l.slice(0, n - 1)}…` : l
}

export function userLines(text: string, w: number): Line[] {
  return wrap([seg(text)], w, [seg('> ', 'muted')], [seg('  ')])
}

/** A rule across the screen with a few words in it. */
function ruleLine(text: string, w: number): Line {
  const head: Line = [seg('── ', 'muted'), seg(text, 'muted'), seg(' ')]
  return clipLine([...head, seg('─'.repeat(Math.max(0, w - width(head) - 2)), 'muted')], w)
}

/** Where the answering model changes, from the old one (when known) to the new; `pending`: nothing of the new one is in yet. */
export function modelLines(from: string | null, to: string, w: number, pending = false): Line[] {
  return [ruleLine(`⇄ ${pending ? 'Model switch pending' : 'Switched model'}  ${from ? `${shortModelName(from)} → ` : ''}${shortModelName(to)}`, w)]
}

export function assistantLines(content: string, w: number): Line[] {
  const md = markdown(content.trim(), w - 2)
  return md.map((l, i) => [seg(i === 0 ? '● ' : '  ', i === 0 ? 'bold' : undefined), ...l])
}

export function thinkingLines(thinking: string, verbose: boolean, w: number): Line[] {
  if (!thinking.trim()) return []
  if (verbose) return wrap([seg(thinking.trim(), 'muted')], w, [seg('✻ ', 'muted')], [seg('  ')])
  return [clipLine([seg('✻ ', 'muted'), seg(`Thought: ${oneLine(thinking, 200)}`, 'muted')], w)]
}

/**
 * Where the thread was compacted: a rule across the screen saying how, then the summary itself
 * (verbose, or /summary) or a line saying where to find it. The messages above stay on screen.
 */
export function compactLines(m: AgentMessage, w: number, full: boolean): Line[] {
  const c = m.compact
  if (c?.fresh) return [ruleLine(c.moved ? 'Started fresh: the earlier conversation, with bank data, is in Archived' : 'Started fresh: what is above is no longer in mind', w)]
  const head: Line = [seg('── ', 'accent'), seg(`✻ ${compactionText(c)}`, 'accent'), ...(c?.instructions ? [seg(` · ${oneLine(c.instructions, 60)}`, 'muted')] : []), seg(' ')]
  // The rule stops a little short: a line as wide as the screen wraps when ✻ is drawn two cells wide.
  const out: Line[] = [clipLine([...head, seg('─'.repeat(Math.max(0, w - width(head) - 2)), 'accent')], w)]
  const was = c ? `${c.messages} ${c.messages === 1 ? 'message' : 'messages'}, about ${count(c.before)} tokens, now ${count(c.after)}` : ''
  const kept = keptText(c)
  if (full) out.push(...markdown(m.content.trim(), w - 2).map((l) => [seg('  '), ...l]))
  else out.push(...wrap([seg(`The agent works from a summary of what is above${was ? ` (${was})` : ''}.${kept ? ` It kept ${kept}.` : ''} /summary shows it.`, 'muted')], w, [seg('  ⎿  ', 'muted')], [seg('     ')]))
  return out
}

/** Where old tool output was cleared: one quiet line. The messages above stay on screen. */
export const clearedLines = (m: AgentMessage, w: number): Line[] => wrap([seg(`${clearedText(m)} · all of it is still above, and the agent can look it up again`, 'muted')], w, [seg('  ⎿  ', 'muted')], [seg('     ')])

/** A tool call's name and argument, as its header line shows it. */
export function toolTitle(call: ToolCall): [string, string] {
  switch (call.name) {
    case 'recall': return s(call, 'find') ? ['Look back', `"${s(call, 'find')}"`] : ['Look back', `#${String(call.arguments?.id ?? '')}${call.arguments?.offset ? `, from ${String(call.arguments.offset)}` : ''}`]
    case 'read_image_learnings': return ['Image learnings', s(call, 'task')]
    case 'save_image_learning': return ['Save image observation', s(call, 'task')]
    case 'save_image_profile': return ['Save style profile', s(call, 'name')]
    case 'make_image_mask': return ['Make mask', `${s(call, 'target')}${s(call, 'exclude') ? `, keeping ${s(call, 'exclude')}` : ''}`]
    case 'list_image_masks': return ['Image masks', 'This thread']
    case 'plan_video': return ['Plan video', s(call, 'title') || 'Video Studio']
    case 'render_video': return ['Render video', s(call, 'project_id')]
    case 'generate_image':
      return call.arguments?.operation === 'remove' ? ['Remove masked area', 'LaMa'] : call.arguments?.operation === 'inpaint' ? ['Inpaint image', s(call, 'prompt')] : call.arguments?.operation === 'refine' ? ['Refine image', s(call, 'prompt') || 'Inherited prompt'] : call.arguments?.operation === 'upscale' ? ['Upscale image', s(call, 'upscale_model')] : [call.arguments?.source_image_id ? 'Edit image' : 'Generate image', s(call, 'prompt')]
    case 'view_generated_image':
      return ['Inspect image', String(call.arguments?.image_id ?? 'latest in this thread')]
    case 'list_image_attachments': return ['Image attachments', 'Source images']
    case 'list_image_models':
      return ['Image models', 'ComfyUI']
    case 'list_image_hosts':
      return ['ComfyUI hosts', s(call, 'query') || 'All hosts']
    case 'model_details':
      return ['Model details', s(call, 'name') || `${s(call, 'kind')}: ${s(call, 'query')}`]
    case 'read_file':
      return ['Read', s(call, 'path')]
    case 'write_file':
      return ['Write', s(call, 'path')]
    case 'edit_file':
    case 'multi_edit':
      return ['Update', s(call, 'path')]
    case 'list_dir':
      return ['List', s(call, 'path') || '.']
    case 'glob':
      return ['Search', `pattern: "${s(call, 'pattern')}"${s(call, 'path') ? `, path: ${s(call, 'path')}` : ''}`]
    case 'grep':
      return ['Search', `"${s(call, 'pattern')}"${s(call, 'path') ? ` in ${s(call, 'path')}` : ''}${s(call, 'glob') ? ` (${s(call, 'glob')})` : ''}`]
    case 'make_dir':
      return ['MakeDir', s(call, 'path')]
    case 'move_path':
      return ['Move', `${s(call, 'from')} → ${s(call, 'to')}`]
    case 'delete_path':
      return ['Delete', s(call, 'path')]
    case 'terminal':
      return ['Terminal', plainLine(s(call, 'description')) || oneLine(s(call, 'command'), 120)]
    case 'terminal_capabilities':
      return ['Capabilities', s(call, 'command') || 'terminal']
    case 'web_search':
      return ['Web Search', `"${s(call, 'query')}"`]
    case 'web_fetch':
      return ['Fetch', s(call, 'url')]
    case 'find_image':
      return ['Find Image', `"${s(call, 'query')}"`]
    case 'update_todos':
      return ['Update Todos', '']
    case 'ask_user':
      return ['Ask', s(call, 'title') || 'a question']
    case 'use_skill':
      return ['Skill', s(call, 'name')]
    case 'read_skill_file':
      return ['Skill', `${s(call, 'name')}/${s(call, 'path')}`]
    case 'exit_plan_mode':
      return ['Plan', '']
    case 'calendar_list_calendars':
      return ['Calendars', '']
    case 'calendar_list_events':
      return ['Calendar', [s(call, 'query') ? `"${s(call, 'query')}"` : '', s(call, 'from') || s(call, 'to') ? `${s(call, 'from') ? calendarTime(s(call, 'from')) : 'now'} → ${s(call, 'to') ? calendarTime(s(call, 'to')) : 'later'}` : ''].filter(Boolean).join(', ')]
    case 'calendar_create_event':
      return ['Add Event', `${s(call, 'title')}${s(call, 'start') ? `, ${calendarTime(s(call, 'start'))}` : ''}`]
    case 'calendar_update_event':
      return ['Change Event', s(call, 'title')]
    case 'calendar_delete_event':
      return ['Delete Event', '']
    case 'notes_for_event':
      return ['Event Notes', '']
    case 'events_for_note':
      return ['Note Events', '']
    case 'link_note_to_event':
      return ['Link Note', '']
    case 'unlink_note_from_event':
      return ['Unlink Note', '']
    case 'make_meeting_note':
      return ['Meeting Note', '']
    default:
      return [toolLabel(call), '']
  }
}

function header(call: ToolCall, color: string, w: number, running = false): Line {
  const [title, arg] = toolTitle(call)
  const name = running && !arg && title === toolLabel(call) ? toolNow(call) : title
  return clipLine([seg('● ', color), seg(name, 'bold'), ...(arg ? [seg(`(${arg})`)] : [])], w)
}

const under = (text: string, color = 'muted'): Line => [seg('  ⎿  ', 'muted'), seg(text, color)]
const more = (n: number, verbose: boolean): Line[] => (n > 0 ? [[seg(`     … +${n} lines${verbose ? '' : ' (ctrl+o to expand)'}`, 'muted')]] : [])

/** Diff lines under a tool call, numbered. */
function diffBlock(before: string, after: string, w: number, max: number): { lines: Line[]; added: number; removed: number } {
  const d = diffLines(before, after)
  const { added, removed } = diffCounts(d)
  const numW = String(Math.max(...d.map((l) => l.new ?? l.old ?? 0), 1)).length
  const out = d.map((l): Line => {
    const num = l.text === '…' && l.kind === ' ' && l.old === undefined ? ' '.repeat(numW) : String((l.kind === '-' ? l.old : l.new) ?? '').padStart(numW)
    const color = l.kind === '-' ? 'red' : l.kind === '+' ? 'green' : 'muted'
    return clipLine([seg('     '), seg(num, 'muted'), seg(` ${l.kind} `, color), seg(l.text, l.kind === ' ' ? undefined : color)], w)
  })
  return { lines: out.slice(0, max).concat(more(out.length - max, false)), added, removed }
}

/** What an edit changes, as diff lines (for the approval preview and the result). */
export function editPreview(call: ToolCall, w: number, max = 40): { lines: Line[]; added: number; removed: number } {
  const edits = call.name === 'multi_edit' && Array.isArray(call.arguments?.edits) ? (call.arguments.edits as Record<string, unknown>[]) : [call.arguments ?? {}]
  const all: Line[] = []
  let added = 0
  let removed = 0
  edits.forEach((e, k) => {
    const b = diffBlock(String(e.old_string ?? ''), String(e.new_string ?? ''), w, max)
    if (k > 0) all.push([seg('     ⋯', 'muted')])
    all.push(...b.lines)
    added += b.added
    removed += b.removed
  })
  return { lines: all, added, removed }
}

/** The changes on an artifact_git_commit card, whole lines (long ones broken, not cut). A diff that is not all there says how much is missing. */
export function commitLines(files: ArtifactGitDiffFile[], w: number): Line[] {
  const room = Math.max(20, w - 2)
  return files.flatMap((f): Line[] => {
    const head: Line = [seg(f.kind === 'added' ? '+ ' : f.kind === 'deleted' ? '− ' : '~ ', f.kind === 'added' ? 'green' : f.kind === 'deleted' ? 'red' : 'yellow'), seg(visibleText(f.path), 'bold'), seg(f.patch === null ? `  binary, ${f.oldSize === null ? '' : `${f.oldSize} bytes before, `}${f.newSize ?? 0} bytes now` : `  +${f.additions} −${f.deletions}`, 'muted')]
    const body = f.patch
      ? f.patch.split('\n').flatMap((l): Line[] => {
          const text = [...visibleText(l).replace(/\t/g, '    ')]
          const color = l.startsWith('+') ? 'green' : l.startsWith('-') ? 'red' : l.startsWith('@@') ? 'cyan' : undefined
          return Array.from({ length: Math.max(1, Math.ceil(text.length / room)) }, (_, i) => clipLine([seg('  '), seg(text.slice(i * room, (i + 1) * room).join(''), color)], w * 2))
        })
      : []
    return [head, ...body, ...(f.cut ? [[seg(`  Cut: ${f.cut.lines} more lines (${f.cut.chars} characters) of this diff are not here.`, 'yellow')]] : []), []]
  })
}

/** A file's first lines, numbered (write_file previews). */
export function filePreview(content: string, w: number, max: number): Line[] {
  const ls = content.replace(/\n$/, '').split('\n')
  const numW = String(Math.min(ls.length, max)).length
  return ls
    .slice(0, max)
    .map((l, i) => clipLine([seg('     '), seg(String(i + 1).padStart(numW), 'muted'), seg('  '), seg(l)], w))
    .concat(more(ls.length - max, false))
}

export function todoLines(todos: Todo[], w: number): Line[] {
  return todos.map((t) =>
    clipLine(
      t.status === 'done' ? [seg('     ☒ ', 'muted'), seg(t.text, 'muted')] : t.status === 'active' ? [seg('     ◼ ', 'accent'), seg(t.text, 'bold')] : [seg('     ☐ '), seg(t.text)],
      w,
    ),
  )
}

const parse = (result: string): Record<string, unknown> | unknown[] | null => {
  try {
    return JSON.parse(result) as Record<string, unknown>
  } catch {
    return null
  }
}

/** What a plugin call that asks is about: names first, what it sends, then the tool (`rows`). */
export function aboutLines(about: PluginAbout, rows: Line[], w: number, zone: string): Line[] {
  const text = aboutText(about)
  const said = (v: AboutValue) => (v === null || v === '' ? 'nothing' : valueText(v, zone).text)
  const row = (r: AboutRow): Line[] => wrap([...(r.from !== undefined ? [seg(`${said(r.from)} → `, 'muted')] : []), seg(said(r.value)), ...(r.same ? [seg(' (as it is now)', 'muted')] : [])], w, [seg(`  ${r.label}: `, 'muted')], [seg('    ')])
  const few = about.items.length <= 3
  const shown = few ? about.items : about.items.slice(0, 10)
  return [
    ...(text.warn ? wrap([seg(`${text.warn}. Allow it only if you know what it is.`, 'yellow')], w) : []),
    ...(few ? [] : [[seg(`${about.count} items`, 'bold')]]),
    ...shown.flatMap((i): Line[] => [
      ...wrap([...(i.label ? [seg(`${i.label}: `, 'muted')] : []), i.id === undefined ? seg(i.name ?? '', 'bold') : seg(`Unknown (${i.id})`, 'yellow'), ...(few ? [] : (i.details ?? []).slice(0, 3).map((d) => seg(` · ${said(d.value)}`, 'muted')))], w, few ? [] : [seg('  ')], [seg('    ')]),
      ...(few ? (i.details ?? []).flatMap(row) : []),
    ]),
    ...(about.count > shown.length ? [[seg(`  and ${about.count - shown.length} more`, 'muted')]] : []),
    ...(text.source ? wrap([seg(text.source, 'muted')], w) : []),
    ...(about.rows.length ? [[seg('What is sent')], ...about.rows.flatMap(row), ...(text.left ? [[seg(`  ${text.left}`, 'muted')]] : [])] : []),
    ...(text.note ? wrap([seg(text.note)], w) : []),
    [],
    ...rows,
  ]
}

/** A finished step's lines with the names a plugin call was about after its label. */
export function withNames(lines: Line[], meta: AgentMessage['meta'], w: number): Line[] {
  return meta?.kind === 'plugin' && meta.names ? [clipLine([...lines[0], seg(` · ${meta.names}`)], w), ...lines.slice(1)] : lines
}

/** A finished tool call: its header and what came of it. */
export function toolLines(call: ToolCall, result: string, w: number, verbose: boolean): Line[] {
  const json = parse(result)
  const obj = json && !Array.isArray(json) ? json : null
  if (obj && typeof obj.error === 'string') {
    const msg = obj.error
    const declined = /declined|did not allow|Plan mode|switched off/.test(msg)
    return [header(call, declined ? 'yellow' : 'red', w), ...wrap([seg(declined ? msg : `Error: ${msg}`, declined ? 'yellow' : 'red')], w, [seg('  ⎿  ', 'muted')], [seg('     ')])]
  }
  const ok = (body: Line[]) => [header(call, 'green', w), ...body]
  const max = verbose ? 200 : 6
  // A PDF or a picture in Seafile (server/agentSeafileFile.ts); a text shows like any other result.
  const pdf = call.name === 'seafile_read' ? (obj?.pdf as { pages?: unknown; read?: unknown; pictures?: unknown[] } | undefined) : undefined
  if (pdf) return ok([under(`Read ${String(pdf.read)} of ${String(pdf.pages)} ${pdf.pages === 1 ? 'page' : 'pages'}${pdf.pictures?.length ? ` · ${pdf.pictures.length} with a picture (see the Agents app)` : ''}`)])
  if (call.name === 'seafile_read' && obj?.picture) return ok([under(`A picture, ${String((obj.picture as { type?: unknown }).type)} (see the Agents app)`)])
  switch (call.name) {
    case 'artifact_view': {
      // The screenshots are pictures: the Agents app shows them, the terminal says what was found.
      const page = (obj?.page ?? {}) as { console?: unknown[]; exceptions?: unknown[]; failed_requests?: unknown[] }
      const shots = Array.isArray(obj?.screenshots) ? (obj.screenshots as { size?: unknown; overflows?: unknown }[]) : []
      const found = [...(page.exceptions ?? []), ...(page.console ?? []), ...(page.failed_requests ?? [])].map((x) => (typeof x === 'string' ? x : JSON.stringify(x)))
      const head = `${shots.length} ${shots.length === 1 ? 'screenshot' : 'screenshots'} (see the Agents app) · ${found.length} console and request ${found.length === 1 ? 'message' : 'messages'}`
      const sizes = shots.map((s) => `${String(s.size)}${s.overflows && s.overflows !== 'no' ? ` · overflows ${String(s.overflows)}` : ''}`)
      return ok([under(head), ...[...sizes, ...found.slice(0, max)].flatMap((l) => wrap([seg(`     ${oneLine(l)}`, 'muted')], w))])
    }
    case 'artifact_console': {
      const found = Array.isArray(obj?.console) ? (obj.console as { level?: unknown; text?: unknown; at?: unknown; count?: unknown }[]) : []
      const lines = found.map((e) => `${String(e.level)}: ${String(e.text)}${e.count ? ` (×${String(e.count)})` : ''}${e.at ? ` · ${String(e.at)}` : ''}`)
      return ok([under(toolLabel(call, result)), ...lines.slice(-max).flatMap((l) => wrap([seg(`     ${oneLine(l)}`, 'muted')], w))])
    }
    case 'photos_search': {
      const found = Array.isArray(obj?.photos) ? (obj.photos as { name?: unknown; taken?: unknown; place?: unknown }[]) : []
      return ok([under(`Found ${found.length} ${found.length === 1 ? 'photo' : 'photos'}`), ...found.slice(0, max).map((p) => clipLine([seg(`     ${oneLine([p.name, p.taken, p.place].filter(Boolean).join(' · '))}`, 'muted')], w)), ...(!found.length && typeof obj?.note === 'string' ? wrap([seg(`     ${obj.note}`, 'muted')], w) : []), ...more(found.length - max, verbose)])
    }
    case 'photos_view':
      // The picture itself shows in the Agents app.
      return ok([under(oneLine([obj?.taken, obj?.place, obj?.dimensions, call.arguments?.metadata_only === true ? '' : 'see the picture in the Agents app'].filter(Boolean).join(' · '), 160))])
    case 'generate_image': {
      // Learning evidence shown instead of a job: one plain line, not the raw evidence.
      if (isImageReview(result)) return [header(call, 'yellow', w), under(IMAGE_REVIEW_LABEL)]
      const image = generatedImage(result)
      if (image) {
        const url = new URL(image.url, location.origin).href
        if (image.settings?.operation === 'upscale') {
          const settings = image.settings
          return ok([under(`Upscaled image · ${image.width} × ${image.height}`), ...wrap([seg(`  Model: ${settings.upscale_model}\n  Source: ${settings.source.name} (${settings.source.width} × ${settings.source.height})\n  Model input: ${settings.input_width} × ${settings.input_height}\n  Settings: ${new URL(image.url + '/metadata', location.origin).href}`)], w), ...wrap([{ t: url, link: url }], w)])
        }
        if (image.settings?.operation === 'remove') {
          const settings = image.settings
          return ok([under(`Removed with LaMa · ${image.width} × ${image.height}`), ...wrap([seg(`  Source: ${settings.source.name}\n  Mask: ${new URL(settings.mask.url, location.origin).href}`)], w), ...wrap([{ t: url, link: url }], w)])
        }
        const label = image.settings?.operation === 'inpaint' ? 'Inpainted image' : image.settings?.operation === 'refine' ? 'Refined image' : image.settings?.hires ? 'Generated image with hires refinement' : 'Generated image'
        const hires = image.settings?.hires
        const stages = hires ? `\n  Hires: ${hires.base_width} × ${hires.base_height} to ${hires.width} × ${hires.height} · strength ${hires.denoise} · ${hires.steps} steps · CFG ${hires.cfg} · ${hires.sampler}/${hires.scheduler} · seed ${hires.seed}${hires.upscale_model ? ` · ${hires.upscale_model}` : ''}` : ''
        return ok([under(`${label} · ${image.width} × ${image.height}${image.seed === undefined ? '' : ` · seed ${image.seed}`}${qualityNote(result)}`), ...(image.settings ? wrap([seg(`  ${image.settings.preset} · ${image.settings.steps} steps · CFG ${image.settings.cfg} · ${image.settings.sampler}/${image.settings.scheduler} · denoise ${image.settings.denoise}${image.settings.source ? `\n  Source: ${image.settings.source.name} (${new URL(image.settings.source.url, location.origin).href})` : ''}${image.settings.mask ? `\n  Mask: ${image.settings.mask.id} · white edits, black preserves working source` : ''}\n  Model: ${image.settings.model}${image.settings.host ? ` · host ${image.settings.host.name}` : ''}\n  Encoder: ${image.settings.clip || 'checkpoint'} · VAE: ${image.settings.vae || 'checkpoint'}${image.settings.upscale_model ? `\n  Upscaler: ${image.settings.upscale_model}` : ''}${stages}\n  Settings: ${new URL(image.url + '/metadata', location.origin).href}`)], w) : []), ...wrap([{ t: url, link: url }], w, [seg('  ⎿  ', 'muted')], [seg('     ')])])
      }
      return ok([under(oneLine(result))])
    }
    case 'model_details':
      return ok([under(modelDetailsLabel(call.arguments ?? {}, result).replace(/^(Model|LoRA) details: /, '').replace(/^Searched models: /, 'Search: '))])
    case 'make_image_mask':
    case 'list_image_masks': {
      // One line a mask: what it selected, how much, how it ended, and its private link.
      const masks = agentMasks(result)
      if (!masks.length) return ok([under(call.name === 'list_image_masks' ? 'No masks in this thread' : oneLine(result))])
      return ok(masks.slice(0, verbose ? 20 : 6).flatMap((m) => {
        const link = new URL(m.mask_url, location.origin).href
        const facts = [m.target ? `“${m.target}”` : m.made_by === 'user' ? 'painted by you' : 'mask', m.exclude ? `keeping “${m.exclude}”` : '', m.coverage_percent !== undefined ? `${m.coverage_percent}%` : '', m.status ?? '', m.warning ?? ''].filter(Boolean).join(' · ')
        return [...wrap([seg(`  ${facts}  `), { t: link, link }], w)]
      }))
    }
    case 'read_file': {
      const n = result.split('\n').filter((l) => /^\s+\d+\t/.test(l)).length
      return ok([under(n ? `Read ${n} line${n === 1 ? '' : 's'}` : oneLine(result))])
    }
    case 'write_file': {
      const content = s(call, 'content')
      const n = content.replace(/\n$/, '').split('\n').length
      return ok([under(`${obj?.created ? 'Created' : 'Wrote'} ${n} line${n === 1 ? '' : 's'} to ${s(call, 'path')}`), ...filePreview(content, w, verbose ? 60 : 8)])
    }
    case 'edit_file':
    case 'multi_edit': {
      const p = editPreview(call, w, verbose ? 200 : 24)
      return ok([under(`Updated ${s(call, 'path')} with ${p.added} addition${p.added === 1 ? '' : 's'} and ${p.removed} removal${p.removed === 1 ? '' : 's'}`), ...p.lines])
    }
    case 'list_dir': {
      const n = Math.max(0, result.split('\n').length - 1)
      return ok([under(`Listed ${n} path${n === 1 ? '' : 's'}`)])
    }
    case 'glob': {
      const n = result.startsWith('No files') ? 0 : result.split('\n').filter((l) => l && !l.startsWith('[')).length
      return ok([under(`Found ${n} file${n === 1 ? '' : 's'}`), ...(verbose ? result.split('\n').slice(0, 50).map((l) => clipLine([seg('     '), seg(l, 'muted')], w)) : [])])
    }
    case 'grep': {
      const n = result.startsWith('No matches') ? 0 : result.split('\n').filter((l) => l && !l.startsWith('[') && l !== '--').length
      return ok([under(`Found ${n} ${call.arguments?.files_only === true ? 'file' : 'line'}${n === 1 ? '' : 's'}`), ...(verbose ? result.split('\n').slice(0, 50).map((l) => clipLine([seg('     '), seg(l, 'muted')], w)) : [])])
    }
    case 'terminal': {
      const out = typeof obj?.stdout === 'string' ? obj.stdout : typeof obj?.output === 'string' ? obj.output : result
      const err = typeof obj?.stderr === 'string' ? obj.stderr : ''
      const code = typeof obj?.exit_code === 'number' ? obj.exit_code : 0
      const stopped = typeof obj?.terminated === 'string' ? obj.terminated : null
      const ls = out.replace(/\n$/, '').split('\n')
      const errs = err ? err.replace(/\n$/, '').split('\n') : []
      const shown = out.trim() ? ls.slice(0, max).map((l, i) => clipLine([seg(i === 0 ? '  ⎿  ' : '     ', 'muted'), seg(l)], w)) : errs.length ? [] : [under('(no output)')]
      // Named after what it does: the command itself is a ctrl+o away.
      const ran = verbose && s(call, 'description').trim() ? wrap([seg(`$ ${s(call, 'command')}`, 'muted')], w, [seg('     ')], [seg('     ')]) : []
      return [header(call, code === 0 ? 'green' : 'red', w), ...ran, ...shown, ...more(out.trim() ? ls.length - max : 0, verbose), ...errs.slice(0, max).map((l) => clipLine([seg('     '), seg(l, 'red')], w)), ...(stopped ? [[seg(`     stopped: ${stopped}`, 'red')]] : []), ...(code !== 0 ? [[seg(`     exit code ${code}`, 'red')]] : [])]
    }
    case 'python_run': {
      const r = pythonAnswer(obj)
      if (!r) return ok([under(oneLine(result))])
      const failed = pythonFailure(r)
      const block = (text: string, color?: string) => (text.trim() ? text.replace(/\n$/, '').split('\n') : []).slice(failed && !verbose ? -max : 0).slice(0, max).map((l) => clipLine([seg('     '), seg(l, color)], w))
      const end = verbose ? pythonDetail(r) : pythonStatus(r)
      return [header(call, failed ? 'red' : 'green', w), under([failed, end].filter(Boolean).join(' · ') || 'Done', failed ? 'red' : 'muted'), ...block(r.stdout), ...block(r.stderr, failed ? 'red' : 'muted'), ...(r.error ? wrap([seg(r.error, 'red')], w, [seg('     ')], [seg('     ')]) : [])]
    }
    case 'recall':
      // Its first line says what it is; the rest is what was there (ctrl+o).
      return ok([under(oneLine(result.split('\n', 1)[0].replace(/^\[|\]$/g, ''), verbose ? 400 : Math.max(20, w - 8))), ...(verbose ? result.split('\n').slice(2, 52).map((l) => clipLine([seg('     '), seg(l, 'muted')], w)) : [])])
    case 'web_search': {
      const list = Array.isArray(json) ? (json as { title?: string; url?: string }[]) : []
      return ok([under(`${list.length} result${list.length === 1 ? '' : 's'}`), ...(verbose ? list.map((r) => clipLine([seg('     '), seg(r.title ?? '', 'bold'), seg(`  ${r.url ?? ''}`, 'muted')], w)) : [])])
    }
    case 'find_image': {
      const list = Array.isArray(obj?.images) ? (obj.images as { site?: string; title?: string }[]) : []
      return ok([under(`${list.length} picture${list.length === 1 ? '' : 's'}`), ...(verbose ? list.map((r) => clipLine([seg('     '), seg(r.title ?? '', 'bold'), seg(`  ${r.site ?? ''}`, 'muted')], w)) : [])])
    }
    case 'web_fetch': {
      const text = typeof obj?.content === 'string' ? obj.content : result
      return ok([under(`Read ${Math.max(1, Math.round(text.length / 1024))} KB${typeof obj?.title === 'string' ? `: ${oneLine(obj.title, 60)}` : ''}`)])
    }
    case 'update_todos': {
      const items = Array.isArray(call.arguments?.items) ? (call.arguments.items as Todo[]) : []
      return ok(items.length ? todoLines(items, w).map((l, i) => (i === 0 ? [seg('  ⎿  ', 'muted'), ...l.slice(1)] : l)) : [under('Cleared the plan')])
    }
    case 'ask_user': {
      const summary = typeof obj?.summary === 'string' ? obj.summary : typeof obj?.said === 'string' ? `You wrote instead: ${obj.said}` : obj?.skipped ? 'You closed the form' : ''
      return ok(summary ? summary.split('\n').map((l, i) => clipLine([seg(i === 0 ? '  ⎿  ' : '     ', 'muted'), seg(l)], w)) : [under('Answered')])
    }
    case 'exit_plan_mode':
      return obj?.approved ? [header(call, 'green', w), under(`You approved the plan${obj.permission === 'acceptEdits' ? ' (edits allowed)' : ''}`, 'green')] : [header(call, 'yellow', w), under(`You asked for changes: ${String(obj?.feedback ?? '')}`, 'yellow')]
    case 'calendar_list_calendars': {
      const list = Array.isArray(obj?.calendars) ? (obj.calendars as { name?: string; account?: string; writable?: boolean; default?: boolean }[]) : []
      return ok([
        under(`${list.length} calendar${list.length === 1 ? '' : 's'}`),
        ...(verbose ? list.map((c) => clipLine([seg('     '), seg(c.name ?? '', 'bold'), seg(`  ${c.account ?? ''}${c.writable ? '' : ', read only'}${c.default ? ', default' : ''}`, 'muted')], w)) : []),
      ])
    }
    case 'calendar_list_events': {
      const list = Array.isArray(obj?.events) ? (obj.events as { title?: string; when?: string; calendar?: string }[]) : []
      const total = list.length + (typeof obj?.more === 'number' ? obj.more : 0)
      return ok([
        under(`${total} event${total === 1 ? '' : 's'}`),
        ...list.slice(0, max).map((e) => clipLine([seg('     '), seg(e.when ?? '', 'muted'), seg(`  ${e.title ?? ''}`), seg(`  ${e.calendar ?? ''}`, 'muted')], w)),
        ...more(list.length - max, verbose),
      ])
    }
    case 'calendar_create_event':
    case 'calendar_update_event':
    case 'calendar_delete_event': {
      const done = (obj?.created ?? obj?.updated ?? obj?.deleted) as { title?: string; when?: string; calendar?: string } | undefined
      const verb = obj?.created ? 'Added' : obj?.updated ? 'Changed' : 'Deleted'
      return ok([under(done ? `${verb} ${done.title ?? ''}, ${done.when ?? ''} (${done.calendar ?? ''})${typeof obj?.applied_to === 'string' ? `, ${obj.applied_to}` : ''}` : 'Done')])
    }
    case 'notes_for_event': {
      const list = Array.isArray(obj?.notes) ? (obj.notes as { title?: string }[]) : []
      return ok([under(`${list.length} note${list.length === 1 ? '' : 's'} on ${String((obj?.event as { title?: string } | undefined)?.title ?? 'the event')}`), ...list.slice(0, max).map((n) => clipLine([seg('     '), seg(n.title ?? '')], w)), ...more(list.length - max, verbose)])
    }
    case 'events_for_note': {
      const list = Array.isArray(obj?.events) ? (obj.events as { title?: string; when?: string; deleted?: boolean }[]) : []
      return ok([under(`${list.length} event${list.length === 1 ? '' : 's'}`), ...list.slice(0, max).map((e) => clipLine([seg('     '), seg(e.when ?? '', 'muted'), seg(`  ${e.title ?? ''}`), ...(e.deleted ? [seg('  deleted', 'red')] : [])], w)), ...more(list.length - max, verbose)])
    }
    case 'link_note_to_event':
    case 'unlink_note_from_event':
    case 'make_meeting_note': {
      const done = (obj?.linked ?? obj?.unlinked ?? obj?.linked_to) as { note?: string; event?: string; title?: string; when?: string } | undefined
      const made = obj?.note && typeof obj.note === 'object' ? (obj.note as { title?: string }).title : null
      const text = call.name === 'make_meeting_note' ? `Made “${made ?? 'a note'}” for ${done?.title ?? 'the event'}, ${done?.when ?? ''}` : `${call.name === 'link_note_to_event' ? 'Linked' : 'Unlinked'} “${done?.note ?? ''}” ${call.name === 'link_note_to_event' ? 'to' : 'from'} ${done?.event ?? ''}, ${done?.when ?? ''}`
      return ok([under(text)])
    }
    case 'use_skill':
      return ok([under(`Read the skill${/Files: (.*)/.exec(result)?.[1] ? ` (${/Files: (.*)/.exec(result)![1]})` : ''}`)])
    default: {
      const first = obj ? Object.entries(obj).map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`).join(', ') : result.split('\n')[0]
      return ok([under(oneLine(first || 'Done', Math.max(20, w - 8)))])
    }
  }
}

/** A tool call still under way. */
/** `detail`: what a running call reports about itself (an image job's step and percentage), instead of "Running…". */
export function runningLines(call: ToolCall, state: 'running' | 'approval' | 'question' | 'client', w: number, blink: boolean, detail?: string): Line[] {
  const text = state === 'approval' ? 'Waiting for you to allow it…' : state === 'question' ? 'Waiting for your answers…' : state === 'client' ? 'Running in this terminal…' : detail ?? 'Running…'
  return [header(call, blink ? 'muted' : 'bold', w, true), under(text)]
}

/** The status line's words while nothing is thought or written yet: the call being written, a step running, or the model waited for. */
export function waitingWords(o: Parameters<typeof waitingFor>[0]): string {
  const wait = waitingFor(o)
  return `${wait.text}${wait.amount ? ` ${wait.amount}` : ''}`
}
