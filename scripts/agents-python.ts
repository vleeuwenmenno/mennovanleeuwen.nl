// Checks the Python runner's site side (server/agentPython.ts, its wiring in server/agents.ts and
// the admin switch in server/admin.ts), with no Docker: a stand-in runner on a Unix socket answers
// like runner/server.py does.
//
// 1. python_run is offered only with RUNNER_SOCKET set, the account switched on by an admin and the
//    thread's Python group on; never in Plan mode, where decide() refuses a stale call too.
// 2. A call is checked again on the server: an account without the switch gets an error and the
//    runner is never asked.
// 3. Inputs (inline, an artifact's file, an attachment) reach the runner; bad paths are refused.
// 4. The run's files become an artifact (with a generated index.html), or a new version of one.
// 5. The hourly limit (env default, tier, account, Unlimited, waits) and one run at a time.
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
  const files = String(body.code).includes('NOFILES')
    ? []
    : [
        { path: 'report.pdf', size: 8, data: Buffer.from('%PDF-1.4').toString('base64') },
        { path: 'chart.png', size: 4, data: Buffer.from('\x89PNG').toString('base64') },
        { path: '../evil.txt', size: 1, data: Buffer.from('x').toString('base64') },
      ]
  res.writeHead(200, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify({ exit_code: 0, signal: null, timed_out: false, duration_ms: 12, stdout: 'done\n', stderr: '', files, skipped: [] }))
})
await new Promise<void>((r) => runner.listen(socket, r))

try {
  const { database, encrypt } = await import('../server/db.ts')
  const now = Date.now()
  for (const [id, login] of [[1, 'py-off'], [2, 'py-on']] as const) database().prepare('INSERT INTO users (id, github_id, login, github_token, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, id, login, encrypt('none'), now, now)
  const base = { avatar: null, githubToken: 'none', githubScopes: [], admin: false, name: null }
  const off = { ...base, id: 1, githubId: 1, login: 'py-off' } as User
  const on = { ...base, id: 2, githubId: 2, login: 'py-on' } as User

  const { TOOL_GROUPS, decide, offeredToolNames } = await import('../server/agents.ts')
  const { pythonEnabled, pythonAllowed, runPythonTool, outputIndex } = await import('../server/agentPython.ts')
  const { setPythonRunner, adminUser } = await import('../server/admin.ts')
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
  check('A path outside out/ is not kept', (first.skipped ?? []).some((s: string) => s.startsWith('../evil.txt')), first.skipped)
  const made = getArtifact(2, first.artifact.id)!
  const paths = listFiles(2, made.id, made.currentVersion).map((f) => f.path).sort()
  check('The artifact holds the files and a page', JSON.stringify(paths) === JSON.stringify(['chart.png', 'index.html', 'report.pdf']), paths)
  check('The PDF is byte for byte', (await readFile(2, made.id, made.currentVersion, 'report.pdf'))?.toString() === '%PDF-1.4')
  const page = (await readFile(2, made.id, made.currentVersion, 'index.html'))!.toString()
  check('The page links each file', page.includes('href="report.pdf"') && page.includes('<img src="chart.png"'))
  check('The page escapes what the script named', !outputIndex('<b>', [{ path: 'a<script>.txt', bytes: Buffer.from('<script>') }]).includes('<script>'))
  check('The page uses no fixed colours', !/#[0-9a-f]{3,6}\b|rgb\(/i.test(page))

  const second = await call(on, { code: 'print(2)', artifact_id: made.id })
  check('artifact_id makes a new version of the same artifact', second.artifact?.id === made.id && second.artifact.version === made.currentVersion + 1, second)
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
  const { setLimitDefaults, setUserLimits, effectiveLimits } = await import('../server/limits.ts')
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
