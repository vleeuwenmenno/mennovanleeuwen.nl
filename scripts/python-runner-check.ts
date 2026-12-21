// Checks the Python runner itself (runner/; README "Python runner"): starts the runner image with
// the same hardening as compose.yml's `runner` service and sends it scripts that should work and
// scripts that must be contained. Skips (exit 0, with a message) when Docker or the image is missing.
//
//   docker compose build runner          # or: docker build -t <image> runner
//   node scripts/python-runner-check.ts  # RUNNER_IMAGE=<image> to use another tag
//
// Or against a runner that is already running: RUNNER_SOCKET=/path/to/runner.sock.
//
// What it checks: a PDF (and the other document kinds) come back from ./out/; no network (no
// connection, no DNS); nothing outside the job's own folders is writable and the runner's socket
// isn't there; a fork bomb, a memory hog, an infinite loop and a sleeper are each stopped within
// their limits, with the runner still answering afterwards; output caps; nested namespaces are
// refused; and nothing a run leaves behind is there for the next one.
//
// Exits 1 on any failure.

import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runnerRequest, type RunnerResult } from '../server/pythonRunner.ts'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const IMAGE = process.env.RUNNER_IMAGE || 'ghcr.io/vleeuwenmenno/mennovanleeuwen.nl-runner:latest'
let failures = 0
const check = (name: string, ok: boolean, detail?: unknown) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || detail === undefined ? '' : ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 1500)}`}`)
  if (!ok) failures++
}
const skip = (why: string) => {
  console.log(`SKIP python runner check: ${why}`)
  process.exit(0)
}

let socket = process.env.RUNNER_SOCKET ?? ''
let container = ''
let dir = ''

if (!socket) {
  if (spawnSync('docker', ['version', '--format', '{{.Server.Version}}'], { stdio: 'ignore' }).status !== 0) skip('Docker is not available here (or RUNNER_SOCKET to test a running runner)')
  if (spawnSync('docker', ['image', 'inspect', IMAGE], { stdio: 'ignore' }).status !== 0) skip(`no runner image ${IMAGE}: build it with \`docker compose build runner\`, or set RUNNER_IMAGE`)
  // A short path: a Unix socket's path is at most 107 bytes.
  dir = mkdtempSync(join(tmpdir(), 'pyr-'))
  chmodSync(dir, 0o777)
  socket = join(dir, 'runner.sock')
  container = `mvlos-runner-check-${process.pid}`
  // Keep in step with compose.yml's `runner` service.
  execFileSync('docker', [
    'run', '-d', '--name', container,
    '--network', 'none', '--read-only', '--user', '10001:10001',
    '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges:true',
    '--security-opt', `seccomp=${join(root, 'runner/seccomp.json')}`,
    ...(process.env.RUNNER_APPARMOR ? ['--security-opt', `apparmor=${process.env.RUNNER_APPARMOR}`] : []),
    ...(process.env.RUNNER_RUNTIME ? ['--runtime', process.env.RUNNER_RUNTIME] : []),
    '--pids-limit', '64', '--memory', '1g', '--memory-swap', '1g', '--cpus', '1',
    '--tmpfs', '/jobs:size=256m,mode=0700,uid=10001,gid=10001', '--tmpfs', '/tmp:size=16m,mode=1777',
    '-v', `${dir}:/run/runner`,
    IMAGE,
  ], { stdio: ['ignore', 'ignore', 'inherit'] })
}

const cleanup = () => {
  if (container) spawnSync('docker', ['rm', '-f', container], { stdio: 'ignore' })
  if (dir) rmSync(dir, { recursive: true, force: true })
}
process.on('exit', cleanup)

const run = (code: string, timeout_s = 20, files: { path: string; data: string }[] = []) => runnerRequest<RunnerResult>(socket, 'POST', '/run', { code, timeout_s, files }, (timeout_s + 30) * 1000)
const health = () => runnerRequest<{ ok: boolean; python: string; limits: Record<string, number> }>(socket, 'GET', '/health', undefined, 5000)
const file = (r: RunnerResult, path: string) => {
  const f = r.files.find((x) => x.path === path)
  return f ? Buffer.from(f.data, 'base64') : null
}

try {
  let up: Awaited<ReturnType<typeof health>> | null = null
  for (let i = 0; i < 50 && !up; i++) {
    up = await health().catch(() => null)
    if (!up) await new Promise((r) => setTimeout(r, 200))
  }
  check('The runner answers on its socket', !!up?.ok, container ? spawnSync('docker', ['logs', container], { encoding: 'utf8' }).stderr : undefined)
  if (!up) throw new Error('no runner')
  console.log(`     Python ${up.python}, limits ${JSON.stringify(up.limits)}`)

  // --- it works ---------------------------------------------------------------------------------

  const hello = await run('print("hello")')
  if (hello.sandbox_error) {
    check('The sandbox starts', false, `${hello.stderr}\nOn hosts whose AppArmor blocks user namespaces in containers, see README "Python runner" (RUNNER_APPARMOR=unconfined to test that way).`)
    throw new Error('sandbox')
  }
  check('A script runs and prints', hello.exit_code === 0 && hello.stdout === 'hello\n', hello)

  const docs = await run(`
from reportlab.lib.pagesizes import A4
from reportlab.pdfgen import canvas
c = canvas.Canvas("out/report.pdf", pagesize=A4); c.drawString(72, 800, "Hello from the sandbox"); c.save()
import docx; d = docx.Document(); d.add_paragraph("hi"); d.save("out/note.docx")
import openpyxl; wb = openpyxl.Workbook(); wb.active["A1"] = 1; wb.save("out/sheet.xlsx")
import matplotlib.pyplot as plt; plt.plot([1, 2, 3]); plt.savefig("out/chart.png")
import pandas, numpy, pypdf, fpdf, PIL, pptx
print(len(pypdf.PdfReader("out/report.pdf").pages))
`, 60)
  check('A PDF comes back from ./out/', file(docs, 'report.pdf')?.subarray(0, 5).toString() === '%PDF-', { exit: docs.exit_code, stderr: docs.stderr, files: docs.files.map((f) => f.path) })
  check('…and Word, Excel and a PNG chart', file(docs, 'note.docx')?.subarray(0, 2).toString() === 'PK' && file(docs, 'sheet.xlsx')?.subarray(0, 2).toString() === 'PK' && file(docs, 'chart.png')?.subarray(1, 4).toString() === 'PNG')
  check('Every library imports', docs.exit_code === 0 && docs.stdout.trim() === '1', docs.stderr)

  const input = await run('print(open("data/in.csv").read(), end="")', 20, [{ path: 'data/in.csv', data: Buffer.from('a,b\n').toString('base64') }])
  check('Input files are in the working folder', input.stdout === 'a,b\n', input)

  // --- contained ---------------------------------------------------------------------------------

  const net = await run(`
import socket
for addr in [("1.1.1.1", 53), ("8.8.8.8", 443), ("127.0.0.1", 80)]:
    try:
        socket.create_connection(addr, timeout=3); print("CONNECTED", addr)
    except OSError as e: print("blocked", addr, e.errno)
try:
    socket.getaddrinfo("example.com", 80); print("DNS-OK")
except OSError: print("dns blocked")
`)
  check('No network: no connection and no DNS', net.exit_code === 0 && !net.stdout.includes('CONNECTED') && !net.stdout.includes('DNS-OK') && net.stdout.includes('dns blocked'), net)

  const writes = await run(`
import os
for p in ["/usr/x", "/etc/x", "/x", "/code/x", "/bin/x", "/dev/x", "/usr/local/lib/python3.12/site-packages/x.py"]:
    try:
        open(p, "w").write("x"); print("WROTE", p)
    except OSError: pass
print("socket", os.path.exists("/run/runner"), "proc", os.path.exists("/proc/1/environ"), "jobs", os.path.exists("/jobs"))
open("/tmp/leftover", "w").write("x"); open("leftover", "w").write("x")
`)
  check('Nothing outside the job folders is writable', writes.exit_code === 0 && !writes.stdout.includes('WROTE'), writes)
  check("The runner's socket, /proc and other jobs aren't there", writes.stdout.includes('socket False proc False jobs False'), writes.stdout)
  const again = await run('import os; print(os.path.exists("/tmp/leftover"), os.path.exists("leftover"), sorted(os.listdir(".")))')
  check('Nothing persists between runs', again.stdout.trim() === "False False ['out']", again)

  const nested = await run(`
import os
try:
    os.unshare(os.CLONE_NEWUSER); print("UNSHARED")
except OSError as e: print("refused", e.errno)
`)
  check('A run cannot make new namespaces', nested.stdout.startsWith('refused'), nested)

  let t = Date.now()
  const bomb = await run(`
import os, time
n = 0
try:
    while True:
        if os.fork() == 0:
            time.sleep(60); os._exit(0)
        n += 1
except OSError as e: print("forks", n)
`, 10)
  const forks = Number(/forks (\d+)/.exec(bomb.stdout)?.[1] ?? NaN)
  check('A fork bomb is capped', forks < 64 && Date.now() - t < 15_000, { forks, ms: Date.now() - t, bomb })

  const mem = await run(`
a = []
try:
    while True: a.append(bytearray(64 * 1024 * 1024))
except MemoryError: print("MemoryError at", len(a) * 64, "MB")
`)
  const mb = Number(/at (\d+) MB/.exec(mem.stdout)?.[1] ?? NaN)
  check('A memory hog is stopped', (mb > 0 && mb <= (up.limits.memory_mb ?? 512) + 128) || mem.signal === 9, mem)

  t = Date.now()
  const loop = await run('while True: pass', 3)
  check('An infinite loop is killed at its timeout', loop.timed_out && loop.exit_code === null && Date.now() - t < 10_000, { loop, ms: Date.now() - t })
  t = Date.now()
  const sleeper = await run('import time; time.sleep(600)', 3)
  check('A sleeper is killed at the wall-clock limit', sleeper.timed_out && Date.now() - t < 10_000, { sleeper, ms: Date.now() - t })

  const many = await run('import os\nfor i in range(70): open(f"out/f{i:02}.txt", "w").write("x")\nopen("out/big.bin", "wb").write(b"x" * 60 * 1024 * 1024)')
  check('Output is capped in number and size', many.files.length === (up.limits.output_files ?? 50) && many.skipped.length > 0 && !many.files.some((f) => f.path === 'big.bin'), { files: many.files.length, skipped: many.skipped.slice(0, 3), stderr: many.stderr })

  const spam = await run('import sys\nfor _ in range(200000): print("x" * 100)')
  check('stdout is cut', !!spam.stdout_truncated && spam.stdout.length <= (up.limits.stdio_kb ?? 64) * 1024)

  const after = await health().catch(() => null)
  check('The runner still answers after all that', !!after?.ok)
} catch (e) {
  if ((e as Error).message !== 'no runner' && (e as Error).message !== 'sandbox') check('No unexpected error', false, (e as Error).stack)
}

cleanup()
if (failures) {
  console.log(`\n${failures} check(s) failed`)
  process.exit(1)
}
console.log('\nPython runner: all checks passed')
