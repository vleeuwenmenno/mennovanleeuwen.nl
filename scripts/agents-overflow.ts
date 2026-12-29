// The Agents conversation never scrolls or runs off sideways, whatever is in it: end to end in the
// repository's muted headless Chromium against its own Vite dev server, with a scratch DATA_DIR, a
// test account (no GitHub) and made-up threads holding every kind of content, each with text that
// has no place to break (addresses, paths, long words):
//
//   pnpm check:agents-overflow          (AGENTS_OVERFLOW_PORT=5284 by default)
//
// AGENTS_OVERFLOW_SHOTS=<folder outside the repo> saves screenshots of the phone page.
//
// On phones (320, 390 and 430 px, touch) it opens the Agents page's chat, a reply being written, the
// assistant, a subagent's panel and the task pages; on a desktop the Agents window, narrow and with
// the artifact panel beside the chat. On each: nothing reaches past the conversation's edges, it has
// no sideways scroll room, focus, swipes and scripts leave it at 0, and what needs width (code,
// tables, visuals) still scrolls inside itself.

import { randomBytes, randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const WT = process.cwd()
const PORT = Number(process.env.AGENTS_OVERFLOW_PORT ?? 5284)
if (PORT < 5170 || PORT > 5299) throw new Error('Use a port in 5170–5299')
const SHOTS = process.env.AGENTS_OVERFLOW_SHOTS
const data = mkdtempSync(join(tmpdir(), 'mvlos-agt-overflow-'))
process.env.DATA_DIR = data
const { database, encrypt, sha256 } = await import(`${WT}/server/db.ts`)
const { launch, newPage, sleep } = await import(`${WT}/scripts/perf/cdp.ts`)
const { defaultPolicy, DEFAULT_CAPS, DEFAULT_OPTIONS, DEFAULT_REPORT } = await import(`${WT}/src/data/agentTaskPolicy.ts`)

let failed = 0
const check = (what: string, ok: boolean, extra?: unknown) => {
  console.log(ok ? 'PASS' : 'FAIL', what, ok || extra === undefined ? '' : JSON.stringify(extra))
  if (!ok) failed++
}

// --- made-up content ---------------------------------------------------------------------------

type J = Record<string, unknown>
const now = Date.now()
/** One long word, an address, a path and a host name: none has a place to break. */
const WORD = `Unbreakable${'0123456789abcdef'.repeat(8)}`
const PATH = `made_up_folder/${'a_long_path_segment_'.repeat(6)}file.md`
const ADDRESS = `https://raw.example.com/made-up-owner/made-up-repository/main/${PATH}`
const SITE = `${'averylongmadeupsubdomain'.repeat(2)}.${'anotherlongmadeuplabel'.repeat(2)}.example.com`
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

const VISUALS: J[] = [
  { type: 'flow', direction: 'right', title: WORD, nodes: [{ id: 'a', label: WORD }, { id: 'b', label: 'OK?', shape: 'diamond' }, { id: 'c', label: 'Third' }, { id: 'd', label: 'Fourth' }], edges: ['a -> b', { from: 'b', to: 'c', label: WORD }, 'c -> d'] },
  { type: 'grid', title: WORD, pattern: ['PP', 'PP'], key: { P: `🍞 ${WORD}` }, via: WORD, result: `🍞 ${WORD}` },
  { type: 'tree', root: { label: WORD, children: ['Cats', { label: WORD, children: [WORD] }] } },
  { type: 'timeline', events: [{ when: '1969', label: WORD, note: ADDRESS }, 'Later'] },
  { type: 'chart', chart: 'bar', title: WORD, data: [{ label: WORD, value: 3 }, { label: 'Tue', value: 5 }] },
  { type: 'chart', chart: 'line', labels: ['Q1', 'Q2', 'Q3'], series: [{ name: WORD, values: [1, 2, 3] }, { name: 'B', values: [3, 1, 2] }] },
  { type: 'chart', chart: 'pie', data: [{ label: WORD, value: 3 }, { label: 'Tue', value: 5 }] },
  { type: 'cards', cards: [{ title: WORD, text: ADDRESS, fields: { [WORD]: WORD } }, { title: 'Short', text: 'Short' }] },
  { type: 'list', items: [{ title: WORD, text: ADDRESS, fields: { Quantity: WORD }, checked: false }] },
  { type: 'table', columns: ['One', 'Two', 'Three', 'Four', 'Five'], rows: [[WORD, WORD, 'c', 'd', 'e']] },
  { type: 'scene', title: WORD, caption: ADDRESS, svg: `<svg viewBox='0 0 360 90'><rect x='20' y='10' width='300' height='40' fill='panel' stroke='blue'/><text x='45' y='80'>Made up</text></svg>` },
  { type: 'progress', unit: '€', items: [{ label: WORD, value: 82, max: 125 }] },
  { type: 'stats', stats: [{ label: WORD, value: '€192', change: '+12%', note: ADDRESS }, { label: 'B', value: '3' }] },
  { type: 'compare', items: [{ label: WORD, a: 312, b: 380 }] },
  { type: 'compare', unit: '€', columns: Array.from({ length: 8 }, (_, i) => `Month ${i}`), items: [{ label: WORD, values: Array.from({ length: 8 }, (_, i) => 12345.67 + i) }] },
  { type: 'waterfall', unit: '€', start: 400, items: [{ label: WORD, value: 12345.67, note: ADDRESS }, { label: 'Bills', value: -13000 }] },
  { type: 'breakdown', unit: '€', total: 30000, items: [{ label: WORD, value: 12345.67, note: ADDRESS }] },
  { type: 'calendar', month: '2026-12', days: { 3: { value: 42 }, 15: { mark: '✓', note: WORD } } },
  { type: 'heatmap', rows: [WORD], columns: Array.from({ length: 14 }, (_, i) => `Col ${i}`), values: [Array.from({ length: 14 }, (_, i) => i)] },
  { type: 'status', items: [{ label: WORD, state: 'down', note: ADDRESS }] },
  { type: 'matrix', options: [WORD, 'B', 'C', 'D'], criteria: [WORD, 'Weight'], scores: [[4, 3], [2, 1], [3, 3], [1, 5]] },
]
const FENCE = '```'
const MARKDOWN = [
  `# ${WORD}`,
  `Plain words, then ${WORD} and ${ADDRESS} in one paragraph, **${WORD}**, \`${PATH}\` as inline code, and [${WORD}](${ADDRESS}).`,
  `- ${WORD}\n- [ ] \`${WORD}\`\n  - ${ADDRESS}\n\n1. ${WORD}`,
  `> ${WORD}\n>\n> > \`${PATH}\``,
  `${FENCE}ts\nconst made = '${WORD}' + '${WORD}' // ${'a long line of code '.repeat(8)}\n${FENCE}`,
  `| ${Array.from({ length: 8 }, (_, i) => `Column number ${i}`).join(' | ')} |\n|${'---|'.repeat(8)}\n| ${WORD} | ${Array.from({ length: 7 }, () => 'a cell').join(' | ')} |`,
  // Math is not drawn: it has to behave as the text it is.
  `$$\\sum_{i=0}^{n}x_i^{2}=\\frac{${'a+b+c+d+'.repeat(12)}e}{f}$$`,
  `![${WORD}](https://pictures.example.com/${WORD}.png)`,
  `It cost €12,345,678.90 in all.`,
].join('\n\n')
const VISUAL_TEXT = VISUALS.map((v) => `${FENCE}visual\n${JSON.stringify(v)}\n${FENCE}`).join('\n\n')
const file = (name: string, kind: 'text' | 'image', extra: J = {}) => ({ name, source: 'This computer', kind, mime: kind === 'image' ? 'image/png' : 'text/plain', size: 1234, ...extra })
const FILES = [file(`${WORD}.txt`, 'text'), file(`${WORD}.png`, 'image'), file('second.png', 'image'), file('third.png', 'image'), file('fourth.png', 'image'), file(`${WORD}.pdf`, 'text', { mime: 'application/pdf', pdf: { pages: 12, pictured: [1, 2, 3], transcribed: 2, failed: 1 } })]

let next = 1
const messages: J[] = []
const pending: J[] = []
const say = (role: string, content: string, extra: J = {}) => messages.push({ id: next, role, content, createdAt: now - 86400_000 + next++ * 1000, ...extra })
/** A finished step, and what came back. */
const step = (name: string, args: J, result: unknown, extra: J = {}) => {
  say('assistant', '', { toolCalls: [{ name, arguments: args }] })
  say('tool', JSON.stringify(result), { toolName: name, ...extra })
}
/** A step that waits for the user. */
const waits = (name: string, args: J, extra: J = {}) => {
  pending.push({ callId: randomUUID(), messageId: next, index: 0, kind: 'approval', call: { name, arguments: args }, ...extra })
  say('assistant', '', { toolCalls: [{ name, arguments: args }] })
}

say('user', `Look at ${ADDRESS} and ${WORD} please.\n\n\`${PATH}\`\n\n${FENCE}\n${WORD}${WORD}\n${FENCE}`, { attachments: FILES })
step('web_fetch', { url: ADDRESS }, { title: WORD, text: ADDRESS })
step('web_fetch', { url: ADDRESS }, { title: WORD, text: ADDRESS }, { checked: `Allowed: ${SITE} is one of your allowed sites` })
step('web_fetch', { url: ADDRESS }, { error: `Could not read ${ADDRESS}` })
say('assistant', MARKDOWN, { thinking: `Thinking about ${WORD}\n${ADDRESS}`, answeredBy: { model: `made-up-${WORD}` } })
say('assistant', VISUAL_TEXT)
step('web_search', { query: WORD }, [{ title: WORD, url: ADDRESS, snippet: WORD }, { title: 'Short', url: `${ADDRESS}?2`, snippet: '' }])
step('find_image', { query: WORD }, { images: [{ reference: `image:w${'0a'.repeat(12)}`, title: WORD, site: SITE, page: ADDRESS }] })
step('read_file', { path: PATH }, { text: WORD })
step('grep', { pattern: WORD, path: PATH }, { error: `No such file: ${PATH}` })
step('seafile_move', { path: `/${PATH}`, library: WORD, to_folder: `/${PATH}` }, { ok: true })
step('terminal', { command: `cat ${PATH} | wc -l && echo ${WORD}` }, { exit_code: 0, stdout: `${WORD}${WORD}\n`, stderr: WORD, duration_ms: 40 })
step('terminal', { command: `cat ${PATH}`, description: `Read ${PATH}` }, { exit_code: 1, stdout: '', stderr: WORD, duration_ms: 40, terminated: 'timeout' })
const python = (extra: J) => ({ exit_code: 0, signal: null, timed_out: false, duration_ms: 1640, stdout: WORD, stderr: '', files: [], ...extra })
step('python_run', { code: `print("${WORD}")`, purpose: `Hash ${WORD}` }, python({ files: [{ path: `${WORD}.pdf`, size: 12 }, { path: PATH, size: 99 }], artifact: { id: '0123456789abcdef', version: 1, title: WORD } }))
step('python_run', { code: `open("${PATH}")`, purpose: `Open ${PATH}` }, python({ exit_code: 1, stdout: '', stderr: `FileNotFoundError: ${PATH}`, error: `Not saved: ${PATH}`, skipped: [PATH] }))
step(`a_made_up_plugin_${'with_a_long_name_'.repeat(3)}__a_tool_${'with_a_long_name_'.repeat(4)}`, { target: WORD }, { ok: WORD })
step(`plugin__${WORD}`, { target: WORD }, { error: WORD })
step('mail_search', { query: WORD }, { results: [{ account: 'a', conversations: [{ message_id: '1', subject: WORD, from: `someone@${SITE}`, date: 'today' }] }] })
step('ask_user', { title: WORD }, { summary: `${WORD}: ${WORD}\nShort: ${ADDRESS}` })
step('generate_image', { prompt: WORD }, { image: { id: '00000000-0000-4000-8000-000000000000', url: '/api/agents/images/00000000-0000-4000-8000-000000000000', name: `${WORD}.png`, size: 10, width: 800, height: 600 } })
step('artifact_create', { title: WORD }, { id: 'ARTIFACT_ID', version: 1, title: WORD })
say('compact', `Summary: ${WORD}`, { compact: { auto: false, instructions: WORD, messages: 9, before: 90_000, after: 900, model: 'fixture' } })
say('report', `## ${WORD}\n\n${ADDRESS}`)
say('report', MARKDOWN, { meta: { kind: 'taskRun', task: 'task-1', run: 'run-1', title: WORD, number: 3, trigger: 'schedule', status: 'succeeded', reported: true, runThread: 'child-1', model: 'fixture' } })
say('report', '', { meta: { kind: 'taskQuiet', task: 'task-1', run: 'run-1', title: WORD, count: 4, since: now, last: now } })
say('subagent', MARKDOWN, { meta: { kind: 'subagent', id: 'child-1', name: WORD, status: 'idle', ms: 9000, tokens: 1200, toolCalls: 3, tools: { [WORD]: 3 } } })
say('agent', `Do this: ${WORD} \`${PATH}\``)
say('report', '', {
  meta: {
    kind: 'checkin',
    greeting: `Good morning ${WORD}`,
    points: [
      { title: WORD, text: ADDRESS, source: { kind: 'chat', id: 'x', title: WORD }, card: { kind: 'event', state: 'open', verb: 'Add', title: WORD, rows: [[WORD, ADDRESS]], body: WORD } },
      { title: WORD, text: ADDRESS },
    ],
  },
})
say('assistant', `Done with ${WORD}.`, { answeredBy: { model: 'fixture-two' } })
say('user', WORD)

waits('web_fetch', { url: `https://${SITE}/${PATH}` }, { check: `The check would not clear ${ADDRESS}` })
waits('plugin__tool', { target: WORD }, { summary: { title: `Send to ${WORD}`, rows: [[WORD, ADDRESS], ['Short', WORD]], body: WORD, plugin: { server: WORD, tool: WORD, destructive: false }, trust: WORD }, check: WORD })
waits('multi_edit', { path: PATH, edits: [{ old_string: WORD, new_string: `${WORD}x` }] })
waits('write_file', { path: PATH, content: `${WORD}\n${WORD}` })
waits('terminal', { command: `cat ${PATH} ${WORD}`, description: `Reads ${PATH}` })
waits('exit_plan_mode', { plan: MARKDOWN })
waits('mail_send', { subject: WORD }, { summary: { title: `Send an email: “${WORD}”`, rows: [['To', `${WORD}@${SITE}`]], body: ADDRESS } })
waits('ask_user', { title: WORD }, {
  kind: 'question',
  form: {
    title: WORD,
    intro: MARKDOWN,
    submit: WORD,
    questions: [
      { id: 'a', type: 'choice', label: WORD, hint: ADDRESS, options: [{ value: 'x', label: WORD, hint: ADDRESS }, { value: 'y', label: 'Short' }], allowOther: true },
      { id: 'b', type: 'multi', label: ADDRESS, options: [{ value: 'x', label: WORD, hint: WORD }], allowOther: true, min: 1 },
      { id: 'c', type: 'text', label: WORD, placeholder: WORD, default: WORD },
      { id: 'd', type: 'text', multiline: true, label: WORD, default: WORD },
      { id: 'e', type: 'number', label: 'How many', unit: WORD },
      { id: 'f', type: 'scale', label: 'How sure', min: 0, max: 10, minLabel: WORD, maxLabel: WORD },
      { id: 'g', type: 'date', label: 'When' },
      { id: 'h', type: 'confirm', label: WORD },
      { id: 'i', type: 'info', label: MARKDOWN },
    ],
  },
})
waits('generate_image', { prompt: WORD }, { kind: 'image', width: 1024, height: 768 })
const childCard = { callId: randomUUID(), messageId: 9999, index: 0, kind: 'approval', child: { id: 'child-1', name: WORD }, call: { name: 'web_fetch', arguments: { url: ADDRESS } }, summary: { title: `Read ${ADDRESS}`, rows: [[WORD, ADDRESS]] }, check: ADDRESS }

const subagent = { id: 'child-1', parent: '', name: WORD, status: 'idle', instruction: WORD, model: `made-up-${WORD}`, permission: 'default', tools: ['web', WORD], writeFiles: true, createdAt: now, startedAt: now, endedAt: now, activeMs: 9000, tokensIn: 900, tokensOut: 300, toolCalls: 3, by: 'agent', dismissed: false, doing: null, runMs: 0, lastOutput: WORD, error: WORD }
const run = {
  id: 'run-1', taskId: 'task-1', status: 'waiting', trigger: 'schedule', dry: false, quiet: false, reported: true, reportReason: WORD, summary: MARKDOWN, verdict: null, policyVersion: 1, queuedAt: now, startedAt: now, endedAt: null, tokensIn: 1, tokensOut: 1, toolCalls: 2, threadId: 'child-1', error: `Failed on ${ADDRESS}`,
  fallback: { from: WORD, fromName: WORD, to: WORD, toName: WORD }, mail: null, deadline: now + 3600_000, delivered: [WORD], model: WORD, number: 3, originThread: null, originMessage: null,
  asks: [{ index: 0, name: 'web_fetch', arguments: { url: ADDRESS, long: WORD }, summary: { title: `Read ${ADDRESS}`, rows: [[WORD, ADDRESS]], body: WORD }, reason: WORD }],
}
const task = {
  id: 'task-1', title: WORD, instruction: `${WORD}\n${ADDRESS}`, condition: WORD, doneWhen: WORD, schedule: { kind: 'daily', time: '08:00' }, timezone: 'Europe/Amsterdam', policy: { ...defaultPolicy(), sites: [SITE], trustedSites: [SITE], seafile: [{ library: WORD, path: `/${PATH}`, write: true }] },
  report: DEFAULT_REPORT, caps: DEFAULT_CAPS, model: `made-up-${WORD}`, backup: null, workdir: { repo: 'r', path: `/${PATH}`, label: WORD }, options: DEFAULT_OPTIONS, expiresAt: null, status: 'active', stateNote: WORD, policyVersion: 1, nextRunAt: now + 3600_000, lastRunAt: now, failures: 0, createdFromThread: null, createdAt: now, updatedAt: now,
  lastRun: { ...run, status: 'failed' }, active: 0, endedReason: null, endedAt: null, mailPending: 0, mailAccountGone: false,
}

// --- the server ----------------------------------------------------------------------------------

const ollama = createServer((req, res) => {
  const path = new URL(req.url ?? '/', 'http://x').pathname
  const json = (body: unknown) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))
  if (path === '/api/tags') return json({ models: [{ name: 'fixture' }] })
  if (path === '/api/show') return json({ capabilities: ['completion', 'tools'], model_info: { 'x.context_length': 100000 } })
  return json({ ok: true })
})
await new Promise<void>((r) => ollama.listen(0, '127.0.0.1', r))

const U = { id: 1, login: 'overflow', sid: randomBytes(24).toString('hex') }
const db = database()
db.prepare('INSERT INTO users (id, github_id, login, github_token, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(U.id, U.id, U.login, encrypt('none'), now, now)
db.prepare('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(sha256(U.sid), U.id, now, now + 86400_000)
db.prepare('INSERT INTO integrations (user_id, name, secret, created_at) VALUES (?, ?, ?, ?)').run(U.id, 'ollama', encrypt('fixture-key'), now)
const seed = (title: string, assistant = 0) => {
  const id = randomUUID()
  db.prepare("INSERT INTO agent_threads (id, user_id, title, mode, model, archived, quick, created_at, updated_at, title_source, assistant) VALUES (?, ?, ?, 'quick', 'fixture', 0, 0, ?, ?, 'user', ?)").run(id, U.id, title, now, now, assistant)
  return id
}
const T = { chat: seed(`Made up ${WORD}`), strips: seed('With helpers'), live: seed('Being written'), assistant: seed('Assistant', 1) }

const vite = spawn(`${WT}/node_modules/.bin/vite`, ['--port', String(PORT), '--strictPort'], {
  cwd: WT,
  env: { ...process.env, DATA_DIR: data, GITHUB_CLIENT_ID: 'x', GITHUB_CLIENT_SECRET: 'x', ADMIN_USERS: 'nobody', MC_WATCH: 'off', OLLAMA_URL: `http://127.0.0.1:${(ollama.address() as { port: number }).port}` },
  stdio: ['ignore', 'pipe', 'pipe'],
  detached: true,
})
const stopVite = () => {
  try {
    process.kill(-vite.pid!, 'SIGTERM')
  } catch {
    vite.kill()
  }
}
let log = ''
vite.stdout.on('data', (d) => (log += d))
vite.stderr.on('data', (d) => (log += d))
const origin = `http://127.0.0.1:${PORT}`
for (let i = 0; i < 150 && !log.includes('ready') && vite.exitCode === null; i++) await sleep(200)
if (!log.includes('ready') || vite.exitCode !== null) {
  stopVite()
  throw new Error(`vite did not start:\n${log}`)
}
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(sig, () => (stopVite(), process.exit(1)))

const SCROLLERS = '.agt-scroll, .agt-sub-strip, .agt-sub-now, .agt-sub-transcript, .agt-todo-list, .agt-home, .agt-home .ash-body'
let browser: Awaited<ReturnType<typeof launch>> | null = null
try {
  const made = await fetch(`${origin}/api/artifacts`, { method: 'POST', headers: { Cookie: `mvlos_sid=${U.sid}`, Origin: origin, 'Content-Type': 'application/json', 'X-MvL-Account': String(U.id) }, body: JSON.stringify({ title: WORD.slice(0, 60), files: [{ path: 'index.html', text: '<p>Made up</p>' }] }) })
  const artifact = ((await made.json()) as { id: string }).id
  if (!made.ok || !artifact) throw new Error(`The made-up artifact was not made (${made.status})`)

  // What the threads and tasks hold, answered in the page over the server's own (empty) ones.
  const mock = {
    threads: {
      [T.strips]: {
        thread: {
          subagents: [subagent],
          todos: [{ text: WORD, status: 'done' }, { text: ADDRESS, status: 'active' }, { text: WORD, status: 'pending' }],
          taskRuns: [{ run: 'run-1', task: 'task-1', title: WORD, status: 'waiting', number: 3, asks: 1 }],
        },
        messages,
        pending: [...pending, childCard],
      },
      [T.chat]: {
        thread: {
          queue: [{ id: 'q1', text: `${WORD} \`${PATH}\``, attachments: FILES, createdAt: now, editing: false }],
          interrupted: { reason: 'failed', error: `Failed on ${ADDRESS}`, at: now },
        },
        messages,
        pending,
      },
      [T.live]: { thread: { running: true }, messages: messages.slice(0, 1), pending: [], live: { content: MARKDOWN, thinking: `${WORD} ${ADDRESS}`, writing: null } },
      [T.assistant]: { thread: { assistant: true, interrupted: { reason: 'failed', error: WORD, at: now, unreachable: { model: `made-up-${WORD}`, backup: `made-up-${WORD}` } } }, messages, pending: [] },
      'child-1': { thread: {}, messages: messages.filter((m) => m.role !== 'report' && m.role !== 'subagent'), pending: [] },
    },
    get: {
      '/api/agents/tasks': { tasks: [task, { ...task, id: 'task-2', status: 'completed', endedReason: 'finished', endedAt: now, lastRun: null }], enabled: true },
      '/api/agents/tasks/task-1': task,
      '/api/agents/tasks/task-1/runs': { runs: [run], more: false },
      '/api/agents/task-runs/run-1': { run, task },
    },
  }
  const INJECT = `
try { Object.defineProperty(document, 'cookie', { configurable: true, get: () => 'mvlos_login=${U.login}; mvlos_uid=1', set: () => {} }) } catch {}
document.addEventListener('DOMContentLoaded', () => { const s = document.createElement('style'); s.textContent = '.notices{display:none!important}'; document.head.append(s) })
const MOCK = ${JSON.stringify(mock).replaceAll('ARTIFACT_ID', artifact)}
const real = window.fetch.bind(window)
window.fetch = async (input, init) => {
  const path = new URL(typeof input === 'string' ? input : input.url ?? String(input), location.href).pathname
  if ((init?.method ?? 'GET') !== 'GET') return real(input, init)
  const json = (body) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } })
  if (path in MOCK.get) return json(MOCK.get[path])
  const [, id, rest] = /^\\/api\\/agents\\/threads\\/([^/]+)(\\/.*)?$/.exec(path) ?? []
  const m = id && MOCK.threads[id]
  if (!m) return real(input, init)
  if (rest === '/subagents/watch') return new Response(new ReadableStream({}))
  if (rest && rest !== '/follow') return real(input, init)
  const base = await real('/api/agents/threads/${T.chat}').then((r) => r.json())
  const body = { ...base, ...m, thread: { ...base.thread, id, ...m.thread } }
  if (rest !== '/follow') return json(body)
  const line = JSON.stringify({ type: 'snapshot', ...body }) + '\\n'
  return new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode(line)) }))
}
// What reaches past the edges of a box, not counting what something inside it clips or scrolls.
window.__past = (root) => {
  const box = root.getBoundingClientRect(), k = box.width / root.offsetWidth || 1
  const left = box.left + root.clientLeft * k, right = left + root.clientWidth * k
  const out = new Map(), boxed = new Map([[root, false]])
  const inside = (e) => { let v = boxed.get(e); if (v === undefined) boxed.set(e, (v = inside(e.parentElement) || getComputedStyle(e).overflowX !== 'visible')); return v }
  const add = (e, r, text) => { if (r.width && (r.right > right + 1 || r.left < left - 1)) out.set((e.closest('[class]')?.getAttribute('class') ?? '') + ' > ' + e.tagName.toLowerCase() + (text ? ' (text)' : ''), Math.round(Math.max(r.right - right, left - r.left))) }
  for (const e of root.querySelectorAll('*')) if (!inside(e.parentElement)) add(e, e.getBoundingClientRect())
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  while (walk.nextNode()) {
    const n = walk.currentNode
    if (!n.data.trim() || inside(n.parentElement)) continue
    const range = document.createRange()
    range.selectNodeContents(n)
    for (const r of range.getClientRects()) add(n.parentElement, r, true)
  }
  return [...out].map(([what, by]) => what + ' +' + by)
}
`

  browser = await launch(1440, 900)
  // Every picture loads: one made-up PNG.
  browser!.on((m: { method?: string; params?: { requestId?: string }; sessionId?: string }) => {
    if (m.method === 'Fetch.requestPaused') void browser!.send('Fetch.fulfillRequest', { requestId: m.params!.requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'image/png' }], body: PNG }, m.sessionId).catch(() => {})
  })

  type P = Awaited<ReturnType<typeof newPage>>
  async function open(path: string, width: number, height: number, phone: boolean): Promise<P> {
    const page = await newPage(browser!, width, height, INJECT)
    if (phone) {
      await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: true })
      await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    }
    await page.send('Fetch.enable', { patterns: [{ urlPattern: '*/attachments/*' }, { urlPattern: '*/api/agents/images/*', resourceType: 'Image' }] })
    await page.send('Network.setExtraHTTPHeaders', { headers: { Cookie: `mvlos_sid=${U.sid}; mvlos_login=${U.login}; mvlos_uid=${U.id}; mvlos_cache_purge=2` } })
    await page.send('Page.navigate', { url: `${origin}${path}` })
    await page.waitFor(`document.readyState === 'complete' && !!document.querySelector('.desktop, .phone, #root > *')`, 90_000)
    for (let i = 0; i < 40 && (await page.eval(`!!document.querySelector('.boot')`)); i++) {
      for (const type of ['keyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
      await sleep(250)
    }
    await page.waitFor(`import('/src/os/account.ts').then(m => m.getAccount().status === 'user')`, 30_000)
    return page
  }
  const shot = async (page: P, name: string) => {
    if (!SHOTS) return
    mkdirSync(SHOTS, { recursive: true })
    await sleep(300)
    const { data: png } = await page.send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(png, 'base64'))
  }
  /** Opens everything that folds, and waits for the lazy parts (visuals, a run's transcript). */
  const unfold = async (page: P) => {
    for (let i = 0; i < 3; i++) {
      await page.eval(`document.querySelectorAll('.agt-chat details:not([open]), .agt-scroll details:not([open])').forEach((d) => (d.open = true))`)
      await sleep(400)
    }
    await page.waitFor(`!document.querySelector('.vis-loading')`, 20_000)
    await sleep(300)
  }

  /** Nothing in any conversation box on the page reaches past it, and nothing moves it sideways. */
  async function audit(page: P, where: string) {
    const boxes = await page.eval<{ what: string; room: number; past: string[] }[]>(`[...document.querySelectorAll('${SCROLLERS}')].filter((s) => s.clientWidth).map((s) => ({ what: s.className, room: s.scrollWidth - s.clientWidth, past: window.__past(s) }))`)
    const bad = boxes.filter((b: { past: string[]; room: number }) => b.past.length || b.room > 0)
    check(`${where}: nothing reaches past the edges`, boxes.length > 0 && !bad.length, bad.map((b: { what: string; past: string[]; room: number }) => ({ ...b, past: b.past.slice(0, 40), count: b.past.length })))
    const moved = await page.eval<string[]>(`(() => {
      const out = new Set(), boxes = [...document.querySelectorAll('${SCROLLERS}')]
      const look = (why) => { for (const b of [...boxes, document.scrollingElement]) if (b.scrollLeft) (out.add(b.className + ': ' + why + ' ' + b.scrollLeft), (b.scrollLeft = 0)) }
      for (const b of boxes) for (const e of b.querySelectorAll('button, a, input, textarea, summary, select, [tabindex]')) (e.focus(), look('focus on ' + (e.className || e.tagName)))
      for (const b of boxes) for (const e of b.children) (e.scrollIntoView({ inline: 'end', block: 'nearest' }), look('scrollIntoView'))
      for (const b of boxes) ((b.scrollLeft = 200), look('scrollLeft'))
      document.activeElement?.blur()
      return [...out].slice(0, 10)
    })()`)
    check(`${where}: focus and scripts leave it at 0`, moved.length === 0, moved)
  }
  /** Swiping the conversation: up scrolls it, sideways does nothing. */
  async function swipe(page: P, where: string) {
    const at = await page.eval<{ x: number; y: number }>(`(() => { const s = document.querySelector('.agt-chat .agt-scroll'); s.scrollTop = 0; const r = s.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + 300) } })()`)
    const finger = async (dx: number, dy: number) => {
      await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...at }] })
      for (let i = 1; i <= 10; i++) {
        await page.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: at.x + (dx * i) / 10, y: at.y + (dy * i) / 10 }] })
        await sleep(16)
      }
      await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await sleep(400)
    }
    const read = () => page.eval<{ left: number; top: number }>(`(() => { const s = document.querySelector('.agt-chat .agt-scroll'); return { left: s.scrollLeft, top: s.scrollTop } })()`)
    await finger(-140, 0)
    const side = await read()
    check(`${where}: a sideways swipe does not move it`, side.left === 0, side)
    await finger(0, -200)
    const up = await read()
    check(`${where}: a swipe up still scrolls it`, up.top > 100 && up.left === 0, up)
  }
  /** What needs width scrolls inside itself. */
  async function inner(page: P, where: string) {
    const wide = await page.eval<{ what: string; ok: boolean }[]>(`['.agt-answer > .md-code pre', '.agt-user-text pre', '.agt-answer > .md-table', '.vis-table'].map((what) => {
      const e = [...document.querySelectorAll('.agt-chat .agt-scroll ' + what)].find((e) => e.scrollWidth > e.clientWidth + 4)
      if (!e) return { what, ok: false }
      e.scrollLeft = 40
      const ok = e.scrollLeft > 0 && e.closest('.agt-scroll').scrollLeft === 0
      e.scrollLeft = 0
      return { what, ok }
    })`)
    check(`${where}: code, tables and visuals scroll inside themselves`, wide.every((w: { ok: boolean }) => w.ok), wide.filter((w: { ok: boolean }) => !w.ok))
  }
  /** The safety net: something far too wide in the conversation still does not make it scroll sideways. */
  async function net(page: P, where: string) {
    await page.eval(`(() => { const e = document.createElement('div'); e.id = 'too-wide'; e.style.cssText = 'width:3000px;max-width:none;flex:none;height:600px;background:linear-gradient(90deg,red,blue)'; e.innerHTML = '<button style="margin-left:2800px">Far</button>'; document.querySelector('.agt-chat .agt-scroll').prepend(e) })()`)
    await swipe(page, `${where}, with something 3000 px wide in it`)
    const left = await page.eval<number>(`(async () => { const s = document.querySelector('.agt-chat .agt-scroll'); s.scrollTop = 0; document.querySelector('#too-wide button').focus(); await new Promise((r) => setTimeout(r, 300)); return s.scrollLeft })()`)
    check(`${where}: focus far to the right does not leave it pushed aside`, left === 0, left)
    await page.eval(`document.querySelector('#too-wide').remove()`)
  }
  /** The Spec and Copy buttons of every visual lie over nothing: not the visual, not what is above it. */
  const tools = async (page: P, where: string) => {
    await page.waitFor(`document.querySelectorAll('.agt-chat .vis > .vis-tools').length >= ${VISUALS.length}`, 20_000)
    const r = await page.eval<{ blocks: number; over: string[] }>(`(() => {
      const box = (e) => e.getBoundingClientRect(), over = [], blocks = [...document.querySelectorAll('.agt-chat .vis:has(> .vis-tools)')]
      const hits = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5
      for (const v of blocks) for (const t of v.querySelectorAll('.vis-tools button')) for (const e of [...v.querySelectorAll('.vis-one, .vis-source'), v.previousElementSibling, v.nextElementSibling]) if (e && hits(box(t), box(e))) over.push(t.textContent + ' over ' + e.className)
      return { blocks: blocks.length, over }
    })()`)
    check(`${where}: Spec and Copy cover nothing of ${r.blocks} visuals`, !r.over.length, r)
  }
  const chatReady = (page: P) => page.waitFor(`document.querySelectorAll('.agt-chat .agt-scroll > *').length > 3`, 30_000)
  const openStrips = async (page: P) => {
    await page.eval(`(() => {
      document.querySelectorAll('.agt-task-strip .agt-sub-row[aria-expanded="false"]').forEach((b) => b.click())
      document.querySelector('.agt-todos:not(.is-open) .agt-todo-bar')?.click()
    })()`)
    await page.waitFor(`document.querySelectorAll('.agt-task-strip .agt-sub-transcript .agt-tk-msg').length > 5`, 10_000)
  }
  /** All the thread's subagents (the top bar's button), then one with its whole work. */
  const openHome = async (page: P, where: string) => {
    await page.eval(`document.querySelector('.agt-sub-btn').click()`)
    await page.waitFor(`!!document.querySelector('.agt-home .agt-sub-row')`, 5000)
    await audit(page, `${where}, its subagents`)
    await page.eval(`document.querySelector('.agt-home .agt-sub-row').click()`)
    await page.waitFor(`document.querySelectorAll('.agt-home .agt-tk-msg').length > 5`, 10_000)
    await page.eval(`document.querySelectorAll('.agt-home details:not([open])').forEach((d) => (d.open = true))`)
    await sleep(500)
    await audit(page, `${where}, a subagent`)
  }
  /** The conversation as a phone shows it, pushed sideways as far as it goes (up to 60 px). */
  const shots = async (page: P, theme: string) => {
    for (const [name, sel, block] of [['messages', '.agt-user-wrap', 'start'], ['steps', '.agt-tool-checked', 'center'], ['answer', '.agt-answer', 'start'], ['visual-table', '.vis:has(.vis-kind-table)', 'start'], ['visual-stats', '.vis:has(.vis-kind-stats)', 'start'], ['visual-flow', '.vis:has(.vis-kind-flow)', 'start'], ['cards', '.is-asking', 'start'], ['form', '.agt-form', 'start'], ['questions', '.agt-q.is-choice', 'start'], ['scale', '.agt-q.is-scale', 'center'], ['plan', '.agt-plan-card', 'start']]) {
      await page.eval(`(() => { const s = document.querySelector('.agt-scroll'); s.scrollLeft = 0; s.querySelector('${sel}').scrollIntoView({ block: '${block}', inline: 'nearest' }); s.scrollLeft = 60 })()`)
      await shot(page, `${name}-390-${theme}`)
    }
    await page.eval(`document.querySelector('.agt-scroll').scrollLeft = 0`)
  }

  for (const width of [320, 390, 430]) {
    const where = `phone ${width}`
    const page = await open(`/agents/${T.chat}`, width, 844, true)
    await chatReady(page)
    if (width === 390 && SHOTS) {
      await sleep(1000)
      const toggle = () => page.eval(`import('/src/os/theme.ts').then((m) => m.toggleMode())`)
      await shots(page, 'dark')
      await toggle()
      await sleep(500)
      await shots(page, 'light')
      await toggle()
    }
    await tools(page, where)
    await page.eval(`document.querySelectorAll('.vis-tools button:first-child').forEach((b) => b.click())`)
    await tools(page, `${where}, with the specs open`)
    await unfold(page)
    await audit(page, `${where}, chat`)
    await inner(page, `${where}, chat`)
    await swipe(page, `${where}, chat`)
    await net(page, where)
    // The end first, so its pictures are in, then a way up.
    await page.eval(`(async () => { const s = document.querySelector('.agt-chat .agt-scroll'); s.scrollTop = s.scrollHeight; await new Promise((r) => setTimeout(r, 800)); s.scrollTop -= 2500 })()`)
    await page.waitFor(`!!document.querySelector('.agt-jump-latest')`, 5000)
    const seen = await page.eval<boolean>(`(() => { const s = document.querySelector('.agt-chat .agt-scroll').getBoundingClientRect(), b = document.querySelector('.agt-jump-latest').getBoundingClientRect(); return b.bottom <= s.bottom + 1 && b.top >= s.top && b.left >= s.left && b.right <= s.right })()`)
    await page.eval(`document.querySelector('.agt-jump-latest').click()`)
    await sleep(1500)
    const end = await page.eval<{ left: number; from: number }>(`(() => { const s = document.querySelector('.agt-chat .agt-scroll'); return { left: s.scrollLeft, from: s.scrollHeight - s.clientHeight - s.scrollTop } })()`)
    check(`${where}: Jump to latest sticks in view and goes there`, seen && end.left === 0 && end.from < 60, { seen, end })
    check(`${where}: no page errors`, page.errors.length === 0, page.errors)
    await page.close()

    // The strips over the message box: a subagent's panel, a task's run, the plan.
    const strips = await open(`/agents/${T.strips}`, width, 844, true)
    await chatReady(strips)
    await openStrips(strips)
    await unfold(strips)
    await audit(strips, `${where}, subagents’ card, task run and plan`)
    await openHome(strips, where)
    if (width === 390) await shot(strips, 'subagent-390-dark')
    await strips.close()

    const live = await open(`/agents/${T.live}`, width, 844, true)
    await live.waitFor(`!!document.querySelector('.agt-scroll .md-table')`, 30_000)
    await unfold(live)
    await audit(live, `${where}, a reply being written`)
    await live.close()

    const assistant = await open(`/agents/${T.assistant}`, width, 844, true)
    await chatReady(assistant)
    await unfold(assistant)
    check(`${where}: the assistant shows its days and what went wrong`, await assistant.eval<boolean>(`!!document.querySelector('.agt-daysep') && !!document.querySelector('.agt-unreach')`))
    await audit(assistant, `${where}, assistant`)
    await assistant.close()

    const tasks = await open('/agents/tasks', width, 844, true)
    await tasks.waitFor(`!!document.querySelector('.agt-tk-row')`, 30_000)
    await audit(tasks, `${where}, tasks`)
    if (width === 390) await shot(tasks, 'tasks-390-dark')
    await tasks.eval(`document.querySelector('.agt-tk-main').click()`)
    await tasks.waitFor(`!!document.querySelector('.agt-tk-run')`, 10_000)
    await unfold(tasks)
    await audit(tasks, `${where}, a task`)
    if (width === 390) await shot(tasks, 'task-390-dark')
    await tasks.eval(`document.querySelector('.agt-tk-run').click()`)
    await tasks.waitFor(`document.querySelectorAll('.agt-tk-msg').length > 5`, 10_000)
    await unfold(tasks)
    await audit(tasks, `${where}, a run`)
    if (width === 390) await shot(tasks, 'run-390-dark')
    await tasks.close()
  }

  // --- the window on the desktop ------------------------------------------------------------------
  const desk = await open('/', 1440, 900, false)
  await desk.eval(`window.dispatchEvent(new CustomEvent('mvlos:open', { detail: { app: 'agents', props: { thread: ${JSON.stringify(T.strips)}, t: String(Date.now()) } } }))`)
  await chatReady(desk)
  await unfold(desk)
  await tools(desk, 'window')
  await audit(desk, 'window, chat')
  await inner(desk, 'window, chat')
  await desk.waitFor(`[...document.querySelectorAll('.agt-art-head .btn')].some((b) => b.textContent.includes('Open'))`, 10_000)
  await desk.eval(`[...document.querySelectorAll('.agt-art-head .btn')].find((b) => b.textContent.includes('Open')).click()`)
  await desk.waitFor(`!!document.querySelector('.agt-artpanel:not(.is-cover)')`, 20_000)
  await sleep(500)
  await audit(desk, 'window, artifact panel beside the chat')
  await shot(desk, 'window-panel-dark')
  await desk.eval(`document.querySelector('.agt-artpanel-bar button[aria-label="Close the artifact"]').click()`)
  await sleep(400)
  // As narrow as the window goes.
  const edge = await desk.eval<{ x: number; y: number }>(`(() => { const r = document.querySelector('.window[data-app="agents"] .rz-e').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`)
  const mouse = (type: string, x: number, buttons: number) => desk.send('Input.dispatchMouseEvent', { type, x: Math.max(5, x), y: edge.y, button: 'left', buttons, clickCount: 1 })
  await mouse('mouseMoved', edge.x, 0)
  await mouse('mousePressed', edge.x, 1)
  for (const by of [300, 700, 1000, 1400]) await mouse('mouseMoved', edge.x - by, 1)
  await mouse('mouseReleased', edge.x - 1400, 0)
  await sleep(700)
  const narrow = `narrow window (${await desk.eval<number>(`document.querySelector('.agt-chat .agt-scroll').clientWidth`)} px)`
  await openStrips(desk)
  await unfold(desk)
  await audit(desk, `${narrow}, chat, subagents’ card, task run and plan`)
  await openHome(desk, narrow)
  await desk.eval(`document.querySelector('.agt-home-x').click()`)
  await inner(desk, narrow)
  check('window: no page errors', desk.errors.length === 0, desk.errors)
  await desk.close()
} catch (e) {
  failed++
  console.log('FAIL', (e as Error).message)
} finally {
  await browser?.close()
  stopVite()
  ollama.close()
  rmSync(data, { recursive: true, force: true })
}
if (failed) {
  console.log(`\n${failed} failed`)
  process.exit(1)
}
console.log('\nagents overflow: all passed')
process.exit(0)
