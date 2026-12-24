// Checks the Python runner's site side (server/agentPython.ts, its wiring in server/agents.ts and
// the admin switch in server/admin.ts), with no Docker: a stand-in runner on a Unix socket answers
// like runner/server.py does.
//
// 1. python_run is offered only with RUNNER_SOCKET set, the account switched on by an admin and the
//    thread's Python group on; never in Plan mode, where decide() refuses a stale call too.
// 2. A call is checked again on the server: an account without the switch gets an error and the
//    runner is never asked.
// 3. Inputs (inline, an artifact's file, an attachment) reach the runner; bad paths are refused.
// 4. The run's files become an artifact (with a generated index.html), or go into one: only what
//    changed, with files deleted by `remove`, over an edit made meanwhile, as a whole over a generated
//    list; never a broken version (a failed run, files missing). A whole artifact as input.
// 5. The hourly limit (env default, tier, account, Unlimited, waits) and one run at a time.
// 6. What the step is called (its description, title, or the script's own first words), how a run
//    ended in plain words, and the waiting line's texts (src/data/agentSteps.ts).
//
//   node scripts/agents-python.ts
//
// Exits 1 on any failure.

import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer as httpServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { User } from '../server/auth.ts'

type J = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

let failures = 0
const check = (name: string, ok: boolean, detail?: unknown) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || detail === undefined ? '' : ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`)
  if (!ok) failures++
}

const scratch = mkdtempSync(join(tmpdir(), 'agents-python-'))
process.env.DATA_DIR = scratch
process.env.SESSION_SECRET ||= randomBytes(32).toString('hex')
process.env.RUNNER_RUNS_PER_HOUR = '4'
const socket = join(scratch, 'runner.sock')

// --- the stand-in runner -------------------------------------------------------------------------

const seen: J[] = []
let hold: Promise<void> | null = null
const runner = httpServer(async (req: IncomingMessage, res: ServerResponse) => {
  const chunks: Buffer[] = []
  for await (const c of req) chunks.push(c as Buffer)
  const body = JSON.parse(Buffer.concat(chunks).toString() || '{}') as J
  seen.push(body)
  if (hold) await hold
  // A script that starts with REPLY says itself how it ends and what it leaves (a number: a file of that size).
  const own = String(body.code).startsWith('REPLY ') ? (JSON.parse(String(body.code).slice(6)) as J) : null
  const files = own ? Object.entries((own.out ?? {}) as Record<string, string | number>).map(([path, w]) => [path, typeof w === 'number' ? 'x'.repeat(w) : w] as const).map(([path, text]) => ({ path, size: text.length, data: Buffer.from(text).toString('base64') })) : String(body.code).includes('NOFILES')
    ? []
    : [
        { path: 'report.pdf', size: 8, data: Buffer.from('%PDF-1.4').toString('base64') },
        { path: 'chart.png', size: 4, data: Buffer.from('\x89PNG').toString('base64') },
        { path: '../evil.txt', size: 1, data: Buffer.from('x').toString('base64') },
      ]
  res.writeHead(200, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify({ exit_code: 0, signal: null, timed_out: false, duration_ms: 12, stdout: 'done\n', stderr: '', skipped: [], ...own, files }))
})
await new Promise<void>((r) => runner.listen(socket, r))

try {
  const { database, encrypt } = await import('../server/db.ts')
  const now = Date.now()
  for (const [id, login] of [[1, 'py-off'], [2, 'py-on'], [3, 'py-guard']] as const) database().prepare('INSERT INTO users (id, github_id, login, github_token, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, id, login, encrypt('none'), now, now)
  const base = { avatar: null, githubToken: 'none', githubScopes: [], admin: false, name: null }
  const off = { ...base, id: 1, githubId: 1, login: 'py-off' } as User
  const on = { ...base, id: 2, githubId: 2, login: 'py-on' } as User

  const { TOOL_GROUPS, decide, offeredToolNames } = await import('../server/agents.ts')
  const { pythonEnabled, pythonAllowed, runPythonTool, outputIndex, isOutputIndex } = await import('../server/agentPython.ts')
  const { setPythonRunner, adminUser } = await import('../server/admin.ts')
  const { setLimitDefaults, setUserLimits, effectiveLimits } = await import('../server/limits.ts')
  const { getArtifact, listFiles, readFile, createArtifact } = await import('../server/artifactStore.ts')

  // --- 1. offered or not --------------------------------------------------------------------------

  check('New accounts start without the runner', !pythonEnabled(1) && !pythonEnabled(2) && adminUser('2').python === false)
  check('The admin switch turns it on (and reports it)', setPythonRunner('2', { on: true }).python === true && pythonEnabled(2))
  let threw = false
  try {
    setPythonRunner('2', { on: 'yes' })
  } catch {
    threw = true
  }
  check('The admin switch wants a boolean', threw)

  const all = [...TOOL_GROUPS]
  process.env.RUNNER_SOCKET = socket
  check('Offered to the switched-on account', offeredToolNames(on, all, 'default').includes('python_run'))
  check('Not offered to an account without the switch', !offeredToolNames(off, all, 'default').includes('python_run'))
  check('Not offered in Plan mode', !offeredToolNames(on, all, 'plan').includes('python_run'))
  check('Not offered with the Python group off', !offeredToolNames(on, all.filter((g) => g !== 'python'), 'default').includes('python_run'))
  check('Offered in Bypass and with edits accepted', offeredToolNames(on, all, 'bypass').includes('python_run') && offeredToolNames(on, all, 'acceptEdits').includes('python_run'))
  process.env.RUNNER_SOCKET = ''
  check('Not offered to anyone without RUNNER_SOCKET', !offeredToolNames(on, all, 'default').includes('python_run') && !pythonAllowed(on))
  process.env.RUNNER_SOCKET = socket
  check('Plan refuses a stale call', decide('t', 'plan', { name: 'python_run', arguments: { code: 'print(1)' } }) === 'refuse')
  check('Other modes run it without a card', (['default', 'auto', 'acceptEdits', 'bypass'] as const).every((m) => decide('t', m, { name: 'python_run', arguments: {} }) === 'run'))

  // --- 6. what the step and the waiting line say ----------------------------------------------------

  const { pythonTools } = await import('../server/agentPython.ts')
  const tool = pythonTools()[0].function
  check('The tool asks for a description, first, and it stays optional', Object.keys(tool.parameters.properties)[0] === 'description' && !tool.parameters.required!.includes('description') && tool.description.includes('`description`'))
  const steps = await import('../src/data/agentSteps.ts')
  const named = (args: J) => steps.pythonStep({ name: 'python_run', arguments: args })
  const same = (name: string, got: unknown, want: unknown) => check(name, JSON.stringify(got) === JSON.stringify(want), got)
  same('A step is called what its description says', named({ description: ' Find where\nbelts\u202e are placed ', title: 'T', code: '# Read the whole map' }), { label: 'Find where belts are placed', python: true })
  same('A long description is cut', named({ description: 'a'.repeat(500) }).label, `${'a'.repeat(99)}…`)
  same('Without one: its title', named({ title: 'Quarterly report', code: '# Read the whole map' }), { label: 'Ran a Python script for “Quarterly report”', python: false })
  same('Then the first comment', named({ code: '#!/usr/bin/env python\nimport re\n\n# Find where belts are placed.\nx = 1' }), { label: 'Find where belts are placed', python: true })
  same('…or docstring line', named({ code: '\"\"\"\nCount the belts per map.\nMore.\n\"\"\"\nx = 1' }).label, 'Count the belts per map')
  for (const code of ['x = 1\n# Find where belts are placed', '# x = foo(1)', '# --- the config ---', '# type: ignore this line', '#imports', 'print(1)', '', undefined, 5]) same(`${JSON.stringify(code)} says nothing: today's words`, named({ code }), { label: 'Ran a Python script', python: false })
  same('A description that is not text is passed over', named({ description: { a: 1 }, code: 'x' }).label, 'Ran a Python script')
  same('A terminal step: its description, else its command', [{ description: 'List\n  the maps', command: 'ls' }, { command: 'ls -la\npwd' }].map((a) => steps.terminalStep({ name: 'terminal', arguments: a })), ['List the maps', 'Ran ls -la'])

  const ended = (r: J) => {
    const a = steps.pythonAnswer({ exit_code: 0, timed_out: false, duration_ms: 164, stdout: '', stderr: '', files: [], ...r })!
    return [steps.pythonFailure(a), steps.pythonStatus(a), steps.pythonDetail(a)]
  }
  same('A quick good run says nothing more in its line', ended({}), ['', '', 'exit 0 · 164 ms'])
  same('A slower one says its time and files', ended({ duration_ms: 1250, files: [{ path: 'a', size: 1 }] }), ['', '1.3 s · 1 file', 'exit 0 · 1.3 s · 1 file'])
  same('A failed one says so; the exit code is inside', ended({ exit_code: 2 }), ['failed', '', 'exit 2 · 164 ms'])
  same('Out of time', ended({ exit_code: null, signal: 9, timed_out: true, duration_ms: 60_000 }), ['out of time', '60.0 s', 'out of time · 60.0 s'])
  same('Too much memory: killed, or by Python’s own word', [ended({ exit_code: null, signal: 9 })[0], ended({ exit_code: 1, stderr: 'Traceback\nnumpy._ArrayMemoryError: Unable to allocate\n' })[0]], ['stopped: too much memory', 'stopped: too much memory'])

  const writes = (w: J) => Object.values(steps.writingText({ chars: 0, lines: 0, ...w } as Parameters<typeof steps.writingText>[0])).join(' ')
  same('A script being written', writes({ tool: 'python_run', lines: 120, chars: 4000 }), 'Writing a Python script… 120 lines')
  same('…with what it is for', writes({ tool: 'python_run', lines: 120, description: 'Find where belts are placed' }), 'Writing Python: Find where belts are placed… 120 lines')
  same('A file, an edit, another tool, a plugin’s', [writes({ tool: 'artifact_create', path: 'js/index.html' }), writes({ tool: 'edit_file', path: 'sim.ts', chars: 340 }), writes({ tool: 'mail_search' }), writes({ tool: 'github__create_issue' }), writes({ tool: 'constructor' })], ['Writing index.html… ', 'Editing sim.ts… 340 characters', 'Preparing: Search mail… ', 'Preparing: github: create issue… ', 'Preparing: constructor… '])

  const msg = (id: number, role: string, extra: J = {}) => ({ id, role, content: '', createdAt: id * 1000, ...extra }) as never
  const waits = (messages: never[], more: J = {}) => steps.waitingFor({ messages, approvals: [], model: 'Claude Sonnet 5', ...more }).text
  const two = msg(2, 'assistant', { toolCalls: [{ name: 'a', arguments: {} }, { name: 'b', arguments: {} }] })
  same('Nothing yet: the model is waited for', [waits([msg(1, 'user')]), waits([msg(1, 'user')], { model: null })], ['Waiting for Claude Sonnet 5…', 'Working…'])
  same('Steps running, one left, none left', [waits([two]), waits([two, msg(3, 'tool')]), waits([two, msg(3, 'tool'), msg(4, 'tool')])], ['Running 2 steps…', 'Running…', 'Waiting for Claude Sonnet 5…'])
  same('The user is waited for; a subagent’s card is not this turn’s', [waits([two], { approvals: [{ kind: 'approval' }] }), waits([two], { approvals: [{ kind: 'question' }] }), waits([two], { approvals: [{ kind: 'approval', child: { id: 'x', name: 'y' } }] })], ['Waiting for you to allow this…', 'Waiting for your answer…', 'Running 2 steps…'])
  same('Seconds only after a few', [3999, 12_400, 125_000].map(steps.waitedText), ['', '12 s', '2 min 5 s'])

  // --- 2. checked again on the call ---------------------------------------------------------------

  const thread = randomUUID()
  database().prepare("INSERT INTO agent_threads (id, user_id, title, mode, model, created_at, updated_at) VALUES (?, 2, 't', 'quick', 'm', ?, ?)").run(thread, now, now)
  const call = async (user: User, args: J): Promise<J> => JSON.parse(await runPythonTool(user, thread, args))
  const before = seen.length
  const refused = await call(off, { code: 'print(1)' })
  check('An account without the switch gets an error', typeof refused.error === 'string' && /not available/.test(refused.error), refused)
  check('…and the runner is never asked', seen.length === before)
  process.env.RUNNER_SOCKET = ''
  check('Without RUNNER_SOCKET the call is refused too', /not available/.test((await call(on, { code: 'print(1)' })).error ?? ''))
  process.env.RUNNER_SOCKET = socket

  // --- 3. inputs ----------------------------------------------------------------------------------

  const art = await createArtifact(2, { title: 'Data', files: [{ path: 'index.html', text: '<p>x' }, { path: 'data.csv', text: 'a,b\n1,2\n' }], author: 'user' })
  database().prepare("INSERT INTO agent_messages (thread_id, role, content, attachments, created_at) VALUES (?, 'user', 'here', ?, ?)").run(thread, JSON.stringify([{ name: 'notes.txt', source: '', kind: 'text', mime: 'text/plain', size: 5, text: 'hello' }]), now)
  const first = await call(on, {
    code: 'print("hi")',
    title: 'Quarterly report',
    files: [
      { path: 'in/a.txt', content: 'inline' },
      { artifact_id: art.id, artifact_path: 'data.csv' },
      { attachment: 'notes.txt' },
    ],
  })
  const sent = seen.at(-1)!
  const inputs = new Map((sent.files as J[]).map((f) => [f.path, Buffer.from(f.data, 'base64').toString()]))
  check('Inline, artifact and attachment inputs reach the runner', inputs.get('in/a.txt') === 'inline' && inputs.get('data.csv') === 'a,b\n1,2\n' && inputs.get('notes.txt') === 'hello', [...inputs.keys()])
  check('The default timeout is sent', sent.timeout_s === 60)
  for (const path of ['../x', '/etc/passwd', 'out/x', 'a//b', '']) {
    const r = await call(on, { code: 'print(1)', files: [{ path, content: 'x' }] })
    check(`Input path ${JSON.stringify(path)} is refused`, typeof r.error === 'string', r)
  }
  check('Someone else\'s artifact is not found', /no artifact/i.test((await call(on, { code: 'x', files: [{ artifact_id: '0123456789abcdef', artifact_path: 'a' }] })).error ?? ''))

  // --- 4. outputs ---------------------------------------------------------------------------------

  check('The run succeeded', first.exit_code === 0 && first.stdout === 'done\n', first)
  check('Its files became an artifact', typeof first.artifact?.id === 'string' && first.artifact.title === 'Quarterly report' && first.files.length === 2, first)
  check('…each new', first.files.every((f: J) => f.status === 'new') && first.unchanged === undefined, first)
  check('A path outside out/ is not kept', (first.skipped ?? []).some((s: string) => s.startsWith('../evil.txt')), first.skipped)
  const made = getArtifact(2, first.artifact.id)!
  const paths = listFiles(2, made.id, made.currentVersion).map((f) => f.path).sort()
  check('The artifact holds the files and a page', JSON.stringify(paths) === JSON.stringify(['chart.png', 'index.html', 'report.pdf']), paths)
  check('The PDF is byte for byte', (await readFile(2, made.id, made.currentVersion, 'report.pdf'))?.toString() === '%PDF-1.4')
  const page = (await readFile(2, made.id, made.currentVersion, 'index.html'))!.toString()
  check('The page links each file', page.includes('href="report.pdf"') && page.includes('<img src="chart.png"'))
  check('The page escapes what the script named', !outputIndex('<b>', [{ path: 'a<script>.txt', bytes: Buffer.from('<script>') }]).includes('<script>'))
  check('The page uses no fixed colours', !/#[0-9a-f]{3,6}\b|rgb\(/i.test(page))

  const reply = (r: J) => `REPLY ${JSON.stringify(r)}`
  const second = await call(on, { code: reply({ out: { 'report.pdf': '%PDF-1.4' } }), artifact_id: made.id })
  check('artifact_id makes a new version of the same artifact', second.artifact?.id === made.id && second.artifact.version === made.currentVersion + 1, second)

  // A working artifact is not replaced by a broken version. An account of its own, without a limit,
  // so the runs counted below stay as they are.
  const guard = { ...base, id: 3, githubId: 3, login: 'py-guard' } as User
  setPythonRunner('3', { on: true })
  setUserLimits('3', { pythonRuns: null })
  const list = (await call(guard, { code: 'print(1)' })).artifact.id as string
  const game = await createArtifact(3, { title: 'Game', files: [{ path: 'index.html', text: '<h1>Game</h1>' }, { path: 'js/a.js', text: '1' }], author: 'user' })
  const whole = { 'index.html': '<h1>New</h1>', 'js/a.js': '2' }
  const at = (id: string) => getArtifact(3, id)!.currentVersion
  const keeps = async (name: string, r: J, why: RegExp, failure: string, id = game.id) => {
    const was = at(id)
    const got = await call(guard, { code: reply({ stdout: 'so far\n', ...r }), artifact_id: id })
    const shown = steps.pythonAnswer(got)
    check(`${name}: no new version, and the result says why`, at(id) === was && !got.artifact && got.files.length === 0 && got.error?.startsWith(`No new version was saved, the artifact is still at version ${was}: `) && why.test(got.error) && got.stdout === 'so far\n' && got.exit_code === (r.exit_code === undefined ? 0 : r.exit_code), got)
    check(`…and its step says “${failure}”`, !!shown && steps.pythonFailure(shown) === failure && !/file/.test(steps.pythonDetail(shown)), shown)
  }
  await keeps('A failed script', { exit_code: 1, stderr: 'AssertionError', out: whole }, /the script failed/, 'failed')
  await keeps('A failed script that wrote nothing', { exit_code: 1 }, /the script failed/, 'failed')
  await keeps('A killed one', { exit_code: null, signal: 9, out: whole }, /the script failed/, 'stopped: too much memory')
  await keeps('One out of time', { exit_code: null, signal: 9, timed_out: true, out: whole }, /out of time/, 'out of time')
  await keeps('A sandbox that failed', { exit_code: 255, sandbox_error: true, out: whole }, /the sandbox failed/, 'the sandbox failed')
  await keeps('A file the runner skipped', { out: whole, skipped: ['b.bin: over the 25 MB of output'] }, /would miss files/, 'files not saved')
  await keeps('A path the store refuses', { out: { ...whole, '../evil.txt': 'x' } }, /would miss files/, 'files not saved')
  await keeps('A file over the store’s limit', { out: { ...whole, 'big.bin': 10 * 1024 * 1024 + 1 } }, /would miss files/, 'files not saved')
  // A file the script didn't find: the model is told what was there.
  const lost = async (path: string, files: J[], more: J = { artifact_id: game.id }) => (await call(guard, { code: reply({ exit_code: 1, stderr: `Traceback (most recent call last):\n  File "/code/main.py", line 5, in <module>\nFileNotFoundError: [Errno 2] No such file or directory: '${path}'\n` }), files, ...more })).hint as string | undefined
  const bare = await lost('a.js', [])
  check('A missing file without inputs: says so, and how to pass the artifact', !!bare && /^a\.js was not in/.test(bare) && /no input files/.test(bare) && bare.includes('has js/a.js') && bare.includes(`[{"artifact_id": "${game.id}"}]`), bare)
  const flat = await lost('./a.js', [{ artifact_id: game.id }])
  check('…without its folder: the inputs, and the right path', !!flat && /were: index\.html, js\/a\.js\./.test(flat) && /Did you mean js\/a\.js\?/.test(flat), flat)
  const partly = await lost('js/a.js', [{ artifact_id: game.id, artifact_path: 'index.html' }])
  check('…one that was not passed', !!partly && /were: index\.html\./.test(partly) && /The artifact has js\/a\.js: pass/.test(partly), partly)
  const folder = await lost('out/js/a.js', [{ artifact_id: game.id }])
  check('…a folder in out/ that was not made', !!folder && /os\.makedirs/.test(folder) && !/input files/.test(folder), folder)
  const unknown = await lost('zz.csv', [], {})
  check('…a file nobody has', !!unknown && /Pass the files the script needs/.test(unknown), unknown)
  check('Another failure has no hint', (await call(guard, { code: reply({ exit_code: 1, stderr: "KeyError: 'a.js'" }) })).hint === undefined)
  check('Nor has a good run that handled a missing file', (await call(guard, { code: reply({ stderr: "FileNotFoundError: [Errno 2] No such file or directory: 'a.js'\n" }) })).hint === undefined)
  await keeps('A failed script on an earlier output', { exit_code: 1, out: { 'a.txt': 'x' } }, /the script failed/, 'failed', list)

  // Into a page of its own a run only writes what it changes.
  const text = async (id: string, path: string) => (await readFile(3, id, at(id), path))?.toString()
  const names = (id: string) => listFiles(3, id, at(id)).map((f) => f.path)
  const into = (id: string, r: J, more: J = {}) => call(guard, { code: reply(r), artifact_id: id, ...more })
  const fix = await into(game.id, { out: { 'js/a.js': '2' } })
  same('One changed file: the rest stays, and only it is in the result', [fix.artifact, fix.files, fix.removed, fix.unchanged, fix.note, fix.error], [{ id: game.id, version: 2, title: 'Game' }, [{ path: 'js/a.js', size: 1, status: 'changed' }], undefined, 1, undefined, undefined])
  same('…and in the artifact', [await text(game.id, 'index.html'), await text(game.id, 'js/a.js')], ['<h1>Game</h1>', '2'])
  const copied = await into(game.id, { out: { 'index.html': '<h1>Game</h1>', 'js/a.js': '2', 'js/b.js': '1' } })
  same('Files copied along as they were count as unchanged', [copied.artifact?.version, copied.files, copied.unchanged], [3, [{ path: 'js/b.js', size: 1, status: 'new' }], 2])
  const same3 = await into(game.id, { out: { 'js/a.js': '2' } })
  same('Nothing changed: no new version, and it says so', [at(game.id), same3.artifact, same3.files, same3.unchanged, same3.error, /Nothing changed.*still at version 3/.test(same3.note)], [3, undefined, [], 3, undefined, true])
  const quiet = await into(game.id, {})
  check('A good run that writes nothing: a note, no error, as before', at(game.id) === 3 && !quiet.error && /No files/.test(quiet.note ?? ''), quiet)
  const gone = await into(game.id, { out: { 'js/c.js': '3' } }, { remove: ['js/b.js', 'js/b.js'] })
  same('remove deletes', [gone.artifact?.version, gone.files[0].status, gone.removed, gone.unchanged, names(game.id)], [4, 'new', ['js/b.js'], 2, ['index.html', 'js/a.js', 'js/c.js']])
  const only = await into(game.id, {}, { remove: ['js/c.js'] })
  same('…also on its own', [only.artifact?.version, only.files, only.removed, only.note, names(game.id)], [5, [], ['js/c.js'], undefined, ['index.html', 'js/a.js']])
  const shownOnly = steps.pythonAnswer(only)!
  check('…and the step says it', steps.pythonStatus(shownOnly) === '1 removed', steps.pythonStatus(shownOnly))
  const asked = seen.length
  for (const [name, more, why] of [
    ['of index.html', { remove: ['index.html'] }, /needs its index\.html/],
    ['of a file that is not there', { remove: ['js/zz.js'] }, /no file js\/zz\.js in version 5/],
    ['of a path outside', { remove: ['../x'] }, /'\.\.'/],
    ['that is not a list', { remove: 'js/a.js' }, /list of paths/],
    ['without artifact_id', { remove: ['js/a.js'], artifact_id: undefined }, /needs artifact_id/],
  ] as const) check(`A remove ${name} is refused`, why.test((await into(game.id, { out: { x: '1' } }, more)).error ?? ''))
  check('…before the script runs', seen.length === asked && at(game.id) === 5)
  const refuses = async (name: string, r: J, why: RegExp, more: J = {}) => {
    const was = at(game.id)
    const got = await into(game.id, r, more)
    check(`${name}: refused, nothing saved`, at(game.id) === was && !got.artifact && !got.files.length && why.test(got.error ?? '') && got.error.startsWith('No new version was saved'), got)
  }
  await refuses('A file both written and removed', { out: { 'js/a.js': '9' } }, /js\/a\.js/, { remove: ['js/a.js'] })
  await refuses('A file where a folder is', { out: { js: '9' } }, /folder/)
  await refuses('A failed run with remove', { exit_code: 1 }, /the script failed/, { remove: ['js/a.js'] })

  // The user edits the artifact while the script runs.
  const { addVersion } = await import('../server/artifactStore.ts')
  const during = async (id: string, edit: J, r: J, more: J = {}) => {
    let go!: () => void
    hold = new Promise<void>((done) => (go = done))
    const n = seen.length
    const run = into(id, r, more)
    while (seen.length === n) await new Promise((done) => setTimeout(done, 5))
    await addVersion(3, id, { ...edit, author: 'user' })
    go()
    hold = null
    return await run
  }
  const merged = await during(game.id, { files: [{ path: 'index.html', text: '<h1>Edited</h1>' }] }, { out: { 'js/a.js': '3', 'index.html': '<h1>Game</h1>' } })
  same('An edit to another file is kept, also over an untouched copy of the old one', [merged.artifact?.version, merged.files.length, /version 6 during the run/.test(merged.note), await text(game.id, 'index.html'), await text(game.id, 'js/a.js')], [7, 1, true, '<h1>Edited</h1>', '3'])
  const clash = await during(game.id, { files: [{ path: 'js/a.js', text: 'user' }] }, { out: { 'js/a.js': '4', 'js/d.js': '1' } })
  check('An edit to the same file: nothing is saved, and it says which', /still at version 8: js\/a\.js was changed during the run too/.test(clash.error ?? '') && !clash.artifact && (await text(game.id, 'js/a.js')) === 'user' && !names(game.id).includes('js/d.js'), clash)
  const clashGone = await during(game.id, { files: [{ path: 'js/a.js', text: 'user 2' }] }, {}, { remove: ['js/a.js'] })
  check('…or to one it removes', /js\/a\.js was changed/.test(clashGone.error ?? '') && (await text(game.id, 'js/a.js')) === 'user 2', clashGone)
  let refusedOld = ''
  await addVersion(3, game.id, { expect: at(game.id) - 1, files: [{ path: 'js/a.js', text: 'x' }], author: 'agent' }).catch((e: Error) => (refusedOld = e.message))
  check('The store itself refuses a version made over an older one', /another current version/.test(refusedOld), refusedOld)

  // Over the list of files an earlier run got, the files replace the set.
  const refreshed = await into(list, { out: { 'report.pdf': 'new' } })
  same('An earlier output is replaced as a whole, with a new list', [refreshed.artifact?.version, refreshed.files, refreshed.removed, refreshed.unchanged, names(list), isOutputIndex((await text(list, 'index.html'))!), (await text(list, 'index.html'))!.includes('chart.png')], [2, [{ path: 'report.pdf', size: 3, status: 'changed' }], ['chart.png'], 0, ['index.html', 'report.pdf'], true, false])
  const again = await into(list, { out: { 'report.pdf': 'new' } })
  check('…the same files again: no new version', at(list) === 2 && /Nothing changed/.test(again.note ?? ''), again)
  const stale = await into(list, { out: { 'report.pdf': 'new', 'b.txt': 'b', 'index.html': (await text(list, 'index.html'))! } })
  check('…and an old list copied along is made anew', stale.artifact?.version === 3 && (await text(list, 'index.html'))!.includes('b.txt') && stale.files.length === 1, stale)
  const fewer = await into(list, {}, { remove: ['b.txt'] })
  same('remove alone leaves the rest, with a new list', [fewer.removed, fewer.unchanged, names(list), (await text(list, 'index.html'))!.includes('b.txt')], [['b.txt'], 1, ['index.html', 'report.pdf'], false])
  const clashList = await during(list, { files: [{ path: 'mine.txt', text: 'mine' }] }, { out: { 'report.pdf': 'newer' } })
  check('…and an edit during the run is not thrown away', /changed during the run/.test(clashList.error ?? '') && names(list).includes('mine.txt'), clashList)
  const own = await into(list, { out: { 'index.html': '<h1>Mine</h1>' } })
  check('An earlier output may get a page of its own', own.artifact?.version === 6 && (await text(list, 'index.html')) === '<h1>Mine</h1>', own)
  await into(list, { out: { 'a.txt': 'x' } })
  same('…which then keeps what a run doesn’t write', names(list), ['a.txt', 'index.html'])

  // A whole artifact as input.
  const inputsOf = () => (seen.at(-1)!.files as J[]).map((f) => `${f.path}=${Buffer.from(f.data, 'base64')}`)
  await call(guard, { code: reply({}), files: [{ artifact_id: game.id }, { path: 'more.txt', content: 'x' }] })
  same('artifact_id alone: all its files at their own paths', inputsOf(), ['index.html=<h1>Edited</h1>', 'js/a.js=user 2', 'more.txt=x'])
  await call(guard, { code: reply({}), files: [{ artifact_id: game.id, version: 1 }] })
  same('…of an older version', inputsOf(), ['index.html=<h1>Game</h1>', 'js/a.js=1'])
  const make = async (files: J[]) => (await createArtifact(3, { title: 'Big', files: [{ path: 'index.html', text: 'x' }, ...files] as never, author: 'user' })).id
  const many = await make(Array.from({ length: 50 }, (_, i) => ({ path: `f/${i}.txt`, text: 'x' })))
  const heavy = await make([1, 2, 3].map((i) => ({ path: `${i}.bin`, text: 'x'.repeat(7 * 1024 * 1024) })))
  const outer = await make([{ path: 'out/x.txt', text: 'x' }])
  const before4 = seen.length
  for (const [name, files, why] of [
    ['Too many files', [{ artifact_id: many }], /51 files, .* at most 50 input files/],
    ['Too much together', [{ artifact_id: heavy }], /4 files, 21\.0 MB.* 20 MB/],
    ['Too many with another input', [{ artifact_id: many, artifact_path: 'f/1.txt' }, { artifact_id: many }], /51 files/],
    ['A file in out/', [{ artifact_id: outer }], /out\/x\.txt.*artifact_path/],
    ['A file given twice', [{ artifact_id: game.id }, { path: 'js/a.js', content: 'x' }], /two input files at js\/a\.js/],
    ['A path without artifact_path', [{ artifact_id: game.id, path: 'in' }], /artifact_path is needed/],
  ] as const) {
    const r = await call(guard, { code: reply({}), files })
    check(`${name}: a clear error`, why.test(r.error ?? ''), r)
  }
  check('…and none of those ran', seen.length === before4)
  const partial = await call(guard, { code: reply({ exit_code: 1, out: { 'a.txt': 'x' }, skipped: ['b: could not be read'] }) })
  check('Without artifact_id a failed run’s files are still kept', partial.artifact?.version === 1 && partial.files.length === 1 && !partial.error && partial.exit_code === 1, partial)

  // Which pages count as generated: the ones released versions made (word for word), whatever they
  // list, and not one somebody changed.
  const odd = outputIndex('A & "B" <c>\'$1', [{ path: 'x "y" & <z>.txt', bytes: Buffer.from('<b>&amp;</b>\r\n</pre>\n') }, { path: 'dir/p.png', bytes: Buffer.alloc(3000) }, { path: 'big.csv', bytes: Buffer.alloc(30_000, 'a') }, { path: 'd.docx', bytes: Buffer.alloc(2_000_000) }])
  const RELEASED = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Python output</title><style>
:root{color-scheme:light dark;font:15px/1.5 system-ui,sans-serif}body{margin:0 auto;padding:16px;max-width:900px;background:Canvas;color:CanvasText}
ul{list-style:none;padding:0}li{margin:0 0 20px}span{color:GrayText;font-size:13px;margin-left:6px}
img{display:block;max-width:100%;margin-top:8px;border:1px solid GrayText}pre{overflow:auto;max-height:320px;padding:8px;border:1px solid GrayText;font-size:12px}
</style></head><body><h1>Python output</h1><p><span>Made by a Python script in Agents. Each file can be downloaded from the Artifacts app.</span></p><ul>
<li><a href="a.txt" download>a.txt</a> <span>2 B</span><pre>hi</pre></li>
</ul></body></html>`
  check('Generated pages are known, old ones too', isOutputIndex(page) && isOutputIndex(odd) && isOutputIndex(RELEASED))
  check('A changed one, or a page that quotes it, is not', ![odd.replace('</ul>', '</ul><script>1</script>'), odd.replace('<h1>', '<h1>My '), `<p>${RELEASED}`, RELEASED.replace('</pre>', '</pre><button>x</button>'), '<h1>Game</h1>', ''].some(isOutputIndex))

  const none = await call(on, { code: 'NOFILES' })
  check('No files: no artifact, and a note', !none.artifact && /No files/.test(none.note ?? ''), none)

  // --- 5. budget and one at a time ------------------------------------------------------------------

  // Four runs an hour here (RUNNER_RUNS_PER_HOUR=4): three were made above.
  let release!: () => void
  hold = new Promise<void>((r) => (release = r))
  const slow = call(on, { code: 'print("slow")' })
  await new Promise((r) => setTimeout(r, 50))
  const parallel = await call(on, { code: 'print("again")' })
  check('A second run while one is under way is refused', /already under way/.test(parallel.error ?? ''), parallel)
  release()
  hold = null
  await slow
  const over = await call(on, { code: 'print("five")' })
  check('Past the hourly budget a run is refused', /this hour's 4 Python runs.*in about 60 minutes.*Don't retry/.test(over.error ?? '') && !/Settings/.test(over.error ?? ''), over)

  // The limit is the account's (server/limits.ts): read on every call, no restart.
  const run = async () => (await call(on, { code: 'NOFILES' })).error as string | undefined
  const used = () => effectiveLimits(on, null).find((l) => l.id === 'pythonRuns')!
  check('Settings hears how many ran in the past hour', used().used === 4 && used().value === 4, used())
  setLimitDefaults({ user: { pythonRuns: 5 } })
  check('A tier value applies at once', (await run()) === undefined && /this hour's 5 /.test((await run()) ?? ''))
  setUserLimits('2', { pythonRuns: 6 })
  check('An account override wins', (await run()) === undefined && /this hour's 6 /.test((await run()) ?? ''))
  setUserLimits('2', { pythonRuns: null })
  check('Unlimited runs on', (await run()) === undefined && (await run()) === undefined && used().value === null && used().used === 8, used())
  setUserLimits('2', { pythonRuns: 1 })
  check('One run is named in the singular', /this hour's 1 Python run:/.test((await run()) ?? ''))

  // Waits, with a clock of our own: starts at minutes 0, 10, 20 and 30.
  const { takeHourly } = await import('../server/hourlyBudget.ts')
  const who = { id: 99, admin: true }
  const minute = 60_000
  const take = (limit: number, n: number, at: number) => {
    try {
      takeHourly('pythonRuns', who, limit, n, 'stop', at * minute)
      return ''
    } catch (e) {
      return (e as Error).message
    }
  }
  for (const at of [0, 10, 20, 30]) take(Infinity, 1, at)
  check('At the limit: the wait is for the oldest start', /in about 20 minutes/.test(take(4, 1, 40)))
  check('Lowered below what is used: the wait is until enough have expired', /in about 40 minutes/.test(take(2, 1, 40)) && /in about 50 minutes/.test(take(1, 1, 40)))
  check('Several at once wait for room for all', /needs 3 .* 1 is left.*in about 30 minutes/.test(take(5, 3, 40)))
  check('More than the whole limit: no wait is promised', /needs 3 .* more than this hour's limit of 2/.test(take(2, 3, 40)) && !/minute/.test(take(2, 3, 40)))
  check('An admin is told where the limit is', /Settings → Users → Limits/.test(take(4, 1, 40)))
  check('A refusal counts nothing, and room returns after the wait', take(4, 1, 60) === '')
} finally {
  runner.close()
  rmSync(scratch, { recursive: true, force: true })
}

if (failures) {
  console.log(`\n${failures} check(s) failed`)
  process.exit(1)
}
console.log('\nPython runner (site side): all checks passed')
process.exit(0)
