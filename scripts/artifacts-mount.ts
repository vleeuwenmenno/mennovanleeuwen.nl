// Checks ~/Artifacts (src/data/artifactfs.ts, mounted by src/data/mounts.ts, served by
// src/terminal/fs.ts) without a browser: `node scripts/artifacts-mount.ts`.
//
// Against a stand-in artifacts API (the routes of src/data/artifacts.ts, versions kept the way
// server/artifactStore.ts keeps them: each new one is the base's files with the changes on top):
//   - the mount is on ~/Artifacts for a signed-in account, each artifact a folder named after its title
//     (numbered when two share one), its files those of its current version;
//   - cat, grep -r and find read them; `<title>@v<N>` shows version N and refuses writes;
//   - every write is one new version and never changes an old one: echo >, >>, touch, rm, mv
//     (a rename is one version), cp into an artifact, mkdir (an empty folder lives until a file
//     goes in it);
//   - commitArtifact puts several files in one version (Xed's save), on a given base too;
//   - Xed's Run (src/apps/xedRun.ts): unsaved changes saved first as one version that then runs, a
//     refused save runs nothing, an older version runs as itself, one window per artifact;
//   - a new artifact (noteNewArtifact, Xed's "New artifact…") is in the mount at once, by id: a twin
//     title gets its own folder, a list asked for before it was made doesn't lose it, and a mount
//     that can't be read answers no folder;
//   - a write that breaks the artifact's rules (no index.html) is refused and changes nothing;
//   - Files' side (src/data/fileOps.ts): what may change and why not, New text file, an editor
//     save, deleting several files as one version, rename, pictures read typed;
//   - `sudo umount ~/Artifacts` and `sudo mount ~/Artifacts`;
//   - agents' terminal calls do not reach the mount.
//
// Exits 1 on any failure.

import { createServer } from 'vite'

let failures = 0
const check = (ok: boolean, what: string, detail = '') => {
  if (ok) console.log('PASS', what)
  else {
    failures++
    console.log('FAIL', what, detail)
  }
}
const eq = (got: unknown, want: unknown, what: string) => check(JSON.stringify(got) === JSON.stringify(want), what, `\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`)

// The modules touch the browser at load; this is as much of one as they need.
const store = new Map<string, string>()
const g = globalThis as Record<string, unknown>
const fakeStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k), clear: () => store.clear(), key: () => null, length: 0 }
g.localStorage = fakeStorage
g.sessionStorage = fakeStorage
g.window = Object.assign(globalThis, { location: new URL('http://localhost/'), addEventListener() {}, removeEventListener() {}, dispatchEvent() {}, matchMedia: () => ({ matches: false, addEventListener() {} }) })
g.document = { addEventListener() {}, documentElement: { dataset: {}, style: {} }, createElement: () => ({ style: {} }), cookie: 'mvlos_uid=7; mvlos_login=menno' }
Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'node', language: 'en', clipboard: {} }, configurable: true })

// --- the stand-in API --------------------------------------------------------------------------------

type Version = { version: number; note: string; files: Map<string, string> }
type Art = { id: string; title: string; current: number; versions: Version[]; createdAt: number }
const arts: Art[] = [
  { id: 'a'.repeat(16), title: 'Solar system', current: 2, createdAt: 1, versions: [
    { version: 1, note: '', files: new Map([['index.html', '<h1>Planets</h1>\n'], ['js/app.js', 'const sun = 1\n']]) },
    { version: 2, note: 'moons', files: new Map([['index.html', '<h1>Planets and moons</h1>\n'], ['js/app.js', 'const sun = 1\nconst moon = 2\n'], ['img/logo.png', '\u0089PNG']]) },
  ] },
  { id: 'b'.repeat(16), title: 'Solar system', current: 1, createdAt: 2, versions: [{ version: 1, note: '', files: new Map([['index.html', 'twin\n']]) }] },
  { id: 'c'.repeat(16), title: 'a/b', current: 1, createdAt: 3, versions: [{ version: 1, note: '', files: new Map([['index.html', 'slash\n']]) }] },
]
const posts: { id: string; body: { base?: number; files?: { path: string; text?: string; base64?: string }[]; remove?: string[]; note?: string } }[] = []
const hash = (s: string) => {
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0
  return h.toString(16).padStart(64, '0')
}
const summary = (a: Art) => {
  const v = a.versions.find((x) => x.version === a.current)!
  return { id: a.id, title: a.title, icon: null, currentVersion: a.current, versions: a.versions.length, bytes: [...v.files.values()].join('').length, network: false, createdAt: a.createdAt, updatedAt: a.createdAt }
}
const detail = (a: Art) => ({ ...summary(a), versionList: a.versions.map((v) => ({ version: v.version, createdAt: 0, note: v.note, author: 'user', files: v.files.size, bytes: 0, pinned: false })) })
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

/** Holds the next list answer (taken before anything made meanwhile) until released; `failList` refuses lists. */
let holdList: Promise<void> | null = null
let failList = false
const make = (title: string, text: string): Art => {
  const a: Art = { id: (arts.length + 1).toString(16).padStart(16, '0'), title, current: 1, createdAt: arts.length + 10, versions: [{ version: 1, note: '', files: new Map([['index.html', text]]) }] }
  arts.push(a)
  return a
}

g.fetch = async (input: RequestInfo | URL, init: RequestInit = {}) => {
  const url = new URL(String(input), 'http://localhost')
  const method = init.method ?? 'GET'
  const body = typeof init.body === 'string' ? JSON.parse(init.body) : null
  if (url.pathname === '/api/me') return json({ authEnabled: true, user: { id: 7, login: 'menno', name: null, avatar: null, admin: false, githubScopes: [] }, forges: [] })
  if (url.pathname === '/api/artifacts' && method === 'GET') {
    if (failList) return json({ error: 'No connection' }, 503)
    const answer = json({ artifacts: arts.map(summary), usage: { bytes: 0, used: 0, limit: null, artifacts: arts.length, maxArtifacts: null } })
    if (holdList) await holdList
    return answer
  }
  const m = /^\/api\/artifacts\/([0-9a-f]{16})(\/.*)?$/.exec(url.pathname)
  const a = m && arts.find((x) => x.id === m[1])
  if (!a) return json({ error: 'Artifact not found' }, 404)
  const rest = m![2] ?? ''
  if (rest === '/versions' && method === 'POST') {
    posts.push({ id: a.id, body })
    const base = a.versions.find((v) => v.version === (body.base ?? a.current))
    if (!base) return json({ error: 'Version not found' }, 404)
    const files = new Map(base.files)
    for (const p of body.remove ?? []) files.delete(p)
    for (const f of body.files ?? []) files.set(f.path, f.text ?? Buffer.from(f.base64, 'base64').toString('latin1'))
    if (!files.has('index.html')) return json({ error: 'missing index.html at the root' }, 400)
    const version = Math.max(...a.versions.map((v) => v.version)) + 1
    a.versions.push({ version, note: body.note ?? '', files })
    a.current = version
    return json(detail(a))
  }
  const fv = /^\/versions\/(\d+)\/(files|raw)$/.exec(rest)
  const v = fv && a.versions.find((x) => x.version === Number(fv[1]))
  if (!v) return json({ error: 'Version not found' }, 404)
  if (fv![2] === 'files') return json({ files: [...v.files].map(([path, text]) => ({ path, size: text.length, hash: hash(text) })) })
  const text = v.files.get(url.searchParams.get('path')!)
  return text === undefined ? json({ error: 'File not found' }, 404) : new Response(Buffer.from(text, 'latin1'))
}

const vite = await createServer({ configFile: false, root: new URL('..', import.meta.url).pathname, logLevel: 'silent', server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom', define: { __APP_VERSION__: '"0.0.0"', __APP_COMMIT__: '"test"', __BUILD_TIME__: '"2026-01-01T00:00:00.000Z"' }, optimizeDeps: { noDiscovery: true, include: [] } })
try {
  await ((await vite.ssrLoadModule('/src/os/account.ts')) as typeof import('../src/os/account.ts')).loadAccount()
  // No IndexedDB here: the browser's own files are simply off.
  ;((await vite.ssrLoadModule('/src/data/browserfs.ts')) as typeof import('../src/data/browserfs.ts')).startBrowserFiles()
  const cmds = (await vite.ssrLoadModule('/src/terminal/commands.ts')) as typeof import('../src/terminal/commands.ts')
  const afs = (await vite.ssrLoadModule('/src/data/artifactfs.ts')) as typeof import('../src/data/artifactfs.ts')
  const mounts = (await vite.ssrLoadModule('/src/data/mounts.ts')) as typeof import('../src/data/mounts.ts')
  const fsm = (await vite.ssrLoadModule('/src/terminal/fs.ts')) as typeof import('../src/terminal/fs.ts')
  const { HOME } = (await vite.ssrLoadModule('/src/terminal/vfs.ts')) as typeof import('../src/terminal/vfs.ts')
  let at = HOME
  const sh = async (text: string, root = false) => {
    const base = { args: [], stdin: null, cwd: at, setCwd: (p: string) => void (at = p), env: { HOME, USER: 'menno' }, history: [], windows: [], openApp() {}, openNewApp() {}, root, closeWindow() {}, clear() {}, exit() {}, setAccent: () => true, print() {}, tty: false, live() {}, size: { cols: 80, rows: 24 }, signal: new AbortController().signal, onKey() {} }
    const results = await cmds.runLine(text, base as never)
    return { out: cmds.strip(results.map((r) => r.output).join('\n')), ok: results.every((r) => r.ok) }
  }
  const sol = arts[0]
  const latest = () => sol.versions.find((v) => v.version === sol.current)!

  eq(HOME, '/home/menno', 'home is /home/<login>')
  check(mounts.mounts().some((m) => m.target === '/home/menno/Artifacts' && m.type === 'artifacts'), 'signed in: ~/Artifacts is mounted')
  check((await sh('ls ~')).out.includes('Artifacts'), 'ls ~ shows Artifacts')
  await afs.loadArtifactList()
  const w = mounts.whereIs('/home/menno/Artifacts/Solar system')
  check(w.kind === 'artifact', 'the mount covers ~/Artifacts whatever is mounted on ~ (the longest mount wins)', JSON.stringify(w))
  eq((await sh('find /home/menno/Artifacts -mindepth 1 -maxdepth 1')).out.split('\n').map((l) => l.slice('/home/menno/Artifacts/'.length)).sort(), ['Solar system', 'Solar system (2)', 'a-b'].sort(), 'one folder per artifact, by title: numbered twins, no slashes')
  eq((await sh("cat '/home/menno/Artifacts/Solar system/index.html'")).out, '<h1>Planets and moons</h1>', 'cat reads the current version')
  eq((await sh("cat '/home/menno/Artifacts/Solar system (2)/index.html'")).out, 'twin', 'the twin is the other artifact')
  eq((await sh("cat '/home/menno/Artifacts/Solar system@v1/index.html'")).out, '<h1>Planets</h1>', '<title>@v1 reads version 1')
  check(!(await sh('ls /home/menno/Artifacts')).out.includes('@v'), 'pinned versions are not listed')
  const grep = await sh("grep -rn moon '/home/menno/Artifacts/Solar system'")
  check(grep.ok && grep.out.includes('js/app.js:2:const moon = 2') && grep.out.includes('index.html:1:'), 'grep -r searches the files', grep.out)
  const find = await sh("find '/home/menno/Artifacts/Solar system' -type f")
  eq(find.out.split('\n').map((l) => l.replace('/home/menno/Artifacts/Solar system/', '')).sort(), ['img/logo.png', 'index.html', 'js/app.js'], 'find lists every file, folders from the paths')

  // Writes.
  let n = posts.length
  await sh("echo 'body {}' > '/home/menno/Artifacts/Solar system/style.css'")
  check(posts.length === n + 1 && sol.current === 3 && latest().files.get('style.css') === 'body {}\n', 'echo > a new file: one new version with it', JSON.stringify(posts.slice(n)))
  eq(sol.versions.find((v) => v.version === 2)!.files.has('style.css'), false, 'the version before is unchanged')
  await sh("echo 'p {}' >> '/home/menno/Artifacts/Solar system/style.css'")
  eq(latest().files.get('style.css'), 'body {}\np {}\n', '>> appends, as another version')
  eq((await sh("cat '/home/menno/Artifacts/Solar system/style.css'")).out, 'body {}\np {}', 'the mount shows the new version at once')
  const pinned = await sh("echo x > '/home/menno/Artifacts/Solar system@v1/index.html'")
  check(!pinned.ok && /Read-only file system/.test(pinned.out) && sol.versions.length === 4, 'an older version refuses writes', pinned.out)
  const top = await sh('touch /home/menno/Artifacts/new.txt')
  check(!top.ok && /Read-only/.test(top.out), '/home/menno/Artifacts itself takes no files', top.out)
  n = posts.length
  await sh("mkdir '/home/menno/Artifacts/Solar system/css'")
  check(posts.length === n && (await sh("ls -d '/home/menno/Artifacts/Solar system/css'")).ok, 'mkdir: an empty folder, no version yet')
  await sh("mv '/home/menno/Artifacts/Solar system/style.css' '/home/menno/Artifacts/Solar system/css/'")
  check(posts.length === n + 1 && latest().files.get('css/style.css') === 'body {}\np {}\n' && !latest().files.has('style.css'), 'mv into it: one version, the file under its new name', JSON.stringify(posts.slice(n).map((p) => p.body)))
  n = posts.length
  await sh("mv '/home/menno/Artifacts/Solar system/js' '/home/menno/Artifacts/Solar system/scripts'")
  check(posts.length === n + 1 && latest().files.has('scripts/app.js') && !latest().files.has('js/app.js'), 'renaming a folder: one version')
  check(latest().files.get('img/logo.png') === '\u0089PNG', 'files not touched are kept')
  n = posts.length
  await sh("cp /tmp/../etc/hostname '/home/menno/Artifacts/Solar system/host.txt'")
  check(posts.length === n + 1 && latest().files.has('host.txt'), 'cp into an artifact: one version')
  await sh("rm '/home/menno/Artifacts/Solar system/host.txt'")
  check(!latest().files.has('host.txt') && sol.versions.some((v) => v.files.has('host.txt')), 'rm: a new version without it, the older one keeps it')
  const noIndex = await sh("rm '/home/menno/Artifacts/Solar system/index.html'")
  check(!noIndex.ok && /index\.html/.test(noIndex.out) && latest().files.has('index.html'), 'a version without index.html is refused and nothing changes', noIndex.out)
  const busy = await sh("rm -r '/home/menno/Artifacts/Solar system'")
  check(!busy.ok && /busy/.test(busy.out) && arts.includes(sol), 'rm -r on an artifact folder: busy (artifacts are deleted in Artifacts)', busy.out)

  // Xed's save: several files, one version; and on top of an older version.
  n = posts.length
  const before = sol.current
  await afs.commitArtifact(sol.id, { files: [{ path: 'index.html', text: 'A' }, { path: 'scripts/app.js', text: 'B' }], note: 'Edited in Xed: index.html, scripts/app.js' })
  check(posts.length === n + 1 && sol.current === before + 1 && latest().files.get('index.html') === 'A' && latest().files.get('scripts/app.js') === 'B', 'commitArtifact: two files, one version')
  await Promise.all([afs.commitArtifact(sol.id, { files: [{ path: 'a.txt', text: '1' }], note: 'one' }), afs.commitArtifact(sol.id, { files: [{ path: 'b.txt', text: '2' }], note: 'two' })])
  check(latest().files.get('a.txt') === '1' && latest().files.get('b.txt') === '2', 'two saves at once take turns: neither loses the other')
  await afs.commitArtifact(sol.id, { base: 1, files: [{ path: 'index.html', text: 'from one' }], note: 'from v1' })
  check(latest().files.get('index.html') === 'from one' && !latest().files.has('a.txt') && latest().files.get('js/app.js') === 'const sun = 1\n', 'a save from an older version is a new version on top of that one')
  eq((await sh("cat '/home/menno/Artifacts/Solar system/index.html'")).out, 'from one', 'and the mount follows it')

  // A new version made elsewhere (an agent): the list is reloaded and the folder shows it.
  sol.versions.push({ version: 99, note: 'agent', files: new Map([['index.html', 'agent was here\n']]) })
  sol.current = 99
  const changes: number[] = []
  const off = afs.onArtifactChange((c) => void (c.id === sol.id && changes.push(c.version)))
  await afs.loadArtifactList(true)
  off()
  eq(changes, [99], 'a reload tells listeners of the new version')
  eq((await fsm.readFileText('/home/menno/Artifacts/Solar system/index.html'))?.text, 'agent was here\n', 'readFileText (Xed) reads the new version')

  // Files' side (src/data/fileOps.ts): what may change, and each change as one version.
  const ops = (await vite.ssrLoadModule('/src/data/fileOps.ts')) as typeof import('../src/data/fileOps.ts')
  const S = '/home/menno/Artifacts/Solar system'
  await afs.commitArtifact(sol.id, { files: [{ path: 'a.txt', text: '1' }, { path: 'b.txt', text: '2' }, { path: 'img/logo.png', base64: Buffer.from('\u0089PNG', 'latin1').toString('base64') }], note: 'setup' })
  await sh(`ls '${S}'`)
  eq(ops.artifactRefusal('/home/menno/Artifacts', true), 'Artifacts are made, renamed and deleted in the Artifacts app', 'Files: nothing is made in ~/Artifacts itself, with the reason')
  check(!ops.canChange(S) && /renamed and deleted in the Artifacts app/.test(ops.artifactRefusal(S) ?? ''), 'Files: an artifact folder is not renamed or deleted, with the reason')
  check(ops.canWriteFolder(S) && ops.canChange(`${S}/index.html`), 'Files: inside the current version things can be made and changed')
  check(!ops.canWriteFolder(`${S}@v1`) && /older version/.test(ops.artifactRefusal(`${S}@v1/index.html`) ?? ''), 'Files: an older version is read-only, with the reason')
  n = posts.length
  const made = await ops.makeFile(`${S}/index.html`)
  check(made === `${S}/index 2.html` && posts.length === n + 1 && latest().files.get('index 2.html') === '', 'Files: New text file takes a free name, one version', made)
  await ops.saveText(`${S}/index 2.html`, 'typed')
  eq(latest().files.get('index 2.html'), 'typed', 'Files: an editor save is a new version with the text')
  n = posts.length
  await ops.removePaths([`${S}/index 2.html`, `${S}/a.txt`])
  check(posts.length === n + 1 && !latest().files.has('index 2.html') && !latest().files.has('a.txt'), 'Files: deleting two files is one version', JSON.stringify(posts.slice(n).map((p) => p.body)))
  check(!(await ops.deleteNoteFor([`${S}/b.txt`])).final, 'Files: the delete dialog says earlier versions keep it')
  n = posts.length
  await ops.renamePath(`${S}/b.txt`, 'c.txt', false)
  check(posts.length === n + 1 && latest().files.get('c.txt') === '2' && !latest().files.has('b.txt'), 'Files: rename is one version')
  const blob = await ops.readBytes(`${S}/img/logo.png`)
  eq(blob.type, 'image/png', 'an artifact file reads typed by its name (pictures show)')
  const refusedDelete = await ops.removePaths([S]).then(() => null, (e: Error) => e.message)
  check(!!refusedDelete && arts.includes(sol), 'Files: deleting an artifact folder is refused', String(refusedDelete))

  // Xed's Run (src/apps/xedRun.ts): save first when there are changes, then the version that made.
  const run = (await vite.ssrLoadModule('/src/apps/xedRun.ts')) as typeof import('../src/apps/xedRun.ts')
  n = posts.length
  const ran = await run.runVersion({ dirty: 2, pinned: null, current: sol.current, save: async () => (await afs.commitArtifact(sol.id, { files: [{ path: 'index.html', text: 'run me' }, { path: 'c.txt', text: '3' }], note: 'Edited in Xed: index.html, c.txt' })).currentVersion })
  check(posts.length === n + 1 && ran === sol.current && latest().files.get('index.html') === 'run me', 'Run with changes: saved as one version, and that version runs', String(ran))
  eq(run.runWindowProps({ id: sol.id, title: 'Solar system', version: ran!, current: afs.artifactById(sol.id)!.currentVersion, xed: 4, now: 1 }), { installed: sol.id, title: 'Solar system', run: '1', version: '', xed: '4', t: '1' }, 'Run: the artifact\'s own window, at the current version (no pin), back to Xed window 4')
  n = posts.length
  const failed = await run.runVersion({ dirty: 1, pinned: null, current: sol.current, save: () => afs.commitArtifact(sol.id, { remove: ['index.html'], note: 'x' }).then((d) => d.currentVersion, () => null) })
  check(failed === null && posts.length === n + 1 && latest().files.has('index.html'), 'Run whose save is refused: nothing runs')
  n = posts.length
  eq(await run.runVersion({ dirty: 0, pinned: 1, current: sol.current, save: async () => 0 }), 1, 'Run of an older version without changes: that version, nothing saved')
  eq(await run.runVersion({ dirty: 0, pinned: null, current: sol.current, save: async () => 0 }), sol.current, 'Run without changes: the current version')
  check(posts.length === n, 'and neither makes a version')
  eq(run.runWindowProps({ id: sol.id, title: 'Solar system', version: 1, current: sol.current, now: 2 }).version, '1', 'Run of an older version pins it in the window')
  const wins = [{ pid: 3, app: 'artifacts', props: { installed: 'b'.repeat(16) } }, { pid: 5, app: 'artifacts', props: {} }, { pid: 6, app: 'artifacts', props: { installed: sol.id, run: '1' } }] as never[]
  eq(run.artifactWindow(wins, sol.id)?.pid, 6, 'the run window is found by its artifact (one per artifact)')
  eq(run.artifactWindow(wins, 'c'.repeat(16)), null, 'and none for an artifact without one')

  // A new artifact (Xed's "New artifact…"): in the mount at once, found by id.
  const first = make('Fresh', 'first\n')
  eq(await afs.noteNewArtifact(detail(first) as never), '/home/menno/Artifacts/Fresh', 'a new artifact has its folder straight away')
  eq(fsm.lookup('/home/menno/Artifacts/Fresh/index.html')?.type, 'file', 'and its index.html is there to open')
  const twin = make('Fresh', 'second\n')
  eq(await afs.noteNewArtifact(detail(twin) as never), '/home/menno/Artifacts/Fresh (2)', 'a twin title: its own numbered folder')
  eq((await sh("cat '/home/menno/Artifacts/Fresh (2)/index.html'")).out, 'second', 'with its own page')
  let release = () => {}
  holdList = new Promise<void>((r) => (release = r))
  const stale = afs.loadArtifactList(true)
  await new Promise((r) => setTimeout(r, 20))
  const raced = make('Fresh', 'third\n')
  const racedFolder = afs.noteNewArtifact(detail(raced) as never)
  release()
  holdList = null
  await stale
  eq(await racedFolder, '/home/menno/Artifacts/Fresh (3)', 'made while an older list is on its way: that list does not lose it')
  check(!!afs.artifactById(raced.id) && !!afs.artifactById(sol.id), 'and the others are all still there')
  afs.resetArtifactFs()
  const cold = make('Fresh', 'fourth\n')
  eq(await afs.noteNewArtifact(detail(cold) as never), '/home/menno/Artifacts/Fresh (4)', 'made before the list was ever read: numbered right')
  afs.resetArtifactFs()
  failList = true
  const unread = await afs.noteNewArtifact(detail(cold) as never).then(() => null, (e: Error) => e.message)
  check(!!unread && afs.artifactList() === null, 'the list cannot be read: no folder and no half list', String(unread))
  failList = false
  await afs.loadArtifactList(true)

  // umount shows what is under it for the session; mount puts the artifacts back.
  await sh('umount /home/menno/Artifacts', true)
  check(!mounts.mounts().some((m) => m.type === 'artifacts') && mounts.whereIs('/home/menno/Artifacts/x').kind !== 'artifact', 'sudo umount ~/Artifacts: the mount is gone')
  await sh('mount /home/menno/Artifacts', true)
  check(mounts.mounts().some((m) => m.type === 'artifacts'), 'sudo mount ~/Artifacts: back again')

  // Agents' terminal calls: not through the mount.
  const policyActor = { root: false, policy: { read: () => null, write: () => null, tree: () => null, command: () => null, grant: { root: '/tmp' } } as never, budget: { step: () => false, stop() {}, stopped: null } as never }
  const refused = await fsm.writeFile('/', '/home/menno/Artifacts/Solar system/x.txt', 'x', false, policyActor).then(() => null, (e: Error) => e.message)
  check(!!refused && /unavailable to agents/.test(refused) && !latest().files.has('x.txt'), 'an agent call cannot write an artifact through the mount', String(refused))
} finally {
  await vite.close()
}
if (failures) {
  console.log(`\n${failures} failed`)
  process.exit(1)
}
console.log('\nartifacts mount: all passed')
// The modules keep timers of their own (sync, polling); nothing is left to wait for.
process.exit(0)
