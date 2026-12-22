// Per-account limits (server/limits.ts, Settings → Users) against a scratch server: how a limit is
// resolved (built in, the environment variables, the older storage setting, the tier defaults, an account's
// override), that only admins may read or change them, that a change applies at once where the
// limit is enforced, that storage counts artifacts and the stores added to it (tasks, shared links,
// notifications, background tasks, plugins), that an artifact is refused when the account's storage
// is full, and that a database from before (no user_limits table) still works. Synthetic accounts only.
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { Server } from './empires-harness.ts'

const server = new Server({ GITHUB_CLIENT_ID: 'x', GITHUB_CLIENT_SECRET: 'x', ADMIN_GITHUB_IDS: '1', NOTIFY_WATCH: 'off', USER_STORAGE_MB: '300', RUNNER_RUNS_PER_HOUR: '7', BROWSER_VIEWS_PER_HOUR: '' })
process.env.DATA_DIR = server.data
const { database, encrypt, sha256 } = await import('../server/db.ts')

const ok = (name: string) => console.log(`ok  ${name}`)
const chars = (s: string) => [...s].length
const MB = 1024 * 1024
const db = database(), now = Date.now()
db.exec('PRAGMA busy_timeout = 5000')
// 1: an admin, 2 and 3: regular accounts.
const sid = [0, 1, 2].map(() => randomBytes(32).toString('hex'))
const ADMIN = sid[0], USER = sid[1], OTHER = sid[2]
let passed = 0

type Res = { status: number; body: any }
async function call(method: string, path: string, who: string | null, body?: unknown): Promise<Res> {
  const r = await fetch(server.origin + path, {
    method,
    headers: { ...(who ? { Cookie: `mvlos_sid=${who}`, 'X-MvL-Account': String(sid.indexOf(who) + 1) } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: r.status, body: await r.json().catch(() => null) }
}
const step = (name: string) => (ok(name), passed++)

try {
  await server.start()
  for (const [i, s] of sid.entries()) {
    db.prepare('INSERT INTO users (id, github_id, login, github_token, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(i + 1, i + 1, `limits-${i + 1}`, encrypt('none'), now, now)
    db.prepare('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(sha256(s), i + 1, now, now + 86400_000)
  }

  // --- Only admins
  for (const [method, path, body] of [
    ['GET', '/api/admin/limits', undefined],
    ['PUT', '/api/admin/limits', { user: { memories: 1 } }],
    ['PUT', '/api/admin/users/2/limits', { memories: 99 }],
    ['DELETE', '/api/admin/users/2/limits', undefined],
    ['GET', '/api/admin/users/2', undefined],
  ] as const) {
    assert.equal((await call(method, path, USER, body)).status, 403, `${method} ${path} as a regular account`)
    const out = (await call(method, path, null, body)).status
    assert.ok(out === 401 || out === 409, `${method} ${path} signed out: ${out}`)
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM user_limits').get()!.n, 0)
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM app_settings WHERE key LIKE 'limits_%'").get()!.n, 0)
  step('limit routes: 403 for a regular account, refused signed out, and nothing changed')

  // --- Resolution: built in, USER_STORAGE_MB, the older setting, the tier default, an override
  const defaults = async () => (await call('GET', '/api/admin/limits', ADMIN)).body.defaults
  let d = await defaults()
  assert.deepEqual(d.user.storageMb, { value: 300, source: 'env' })
  assert.deepEqual(d.admin.storageMb, { value: null, source: 'builtin' }, 'admins: Unlimited storage by default')
  assert.deepEqual(d.user.memories, { value: 1000, source: 'builtin' })
  assert.deepEqual(d.admin.artifacts, { value: 200, source: 'builtin' })
  const storage = async (who: string) => (await call('GET', '/api/account/storage', who)).body
  assert.equal((await storage(USER)).limit, 300 * MB)
  const adminStorage = await storage(ADMIN)
  assert.equal(adminStorage.limit, null); assert.equal(adminStorage.remaining, null); assert.equal(adminStorage.over, false)
  db.prepare("INSERT INTO app_settings (key, value) VALUES ('user_storage_mb', '400')").run()
  assert.deepEqual((await defaults()).user.storageMb, { value: 400, source: 'set' }, 'the older Settings → Users storage value still counts')
  assert.equal((await storage(USER)).limit, 400 * MB)
  const legacy = await call('PUT', '/api/admin/settings', ADMIN, { storageMb: 500 })
  assert.equal(legacy.status, 200); assert.equal(legacy.body.storageMb, 500)
  assert.deepEqual((await defaults()).user.storageMb, { value: 500, source: 'set' }, 'the older settings route sets the users default')
  assert.equal((await call('GET', '/api/admin/stats', ADMIN)).body.storageMb, 500)
  step('defaults: built in, then USER_STORAGE_MB, then the older storage setting, then the users default; admins Unlimited')

  // The hourly limits: the environment variable is the default for both tiers; empty is not set.
  d = await defaults()
  for (const tier of ['user', 'admin']) assert.deepEqual(d[tier].pythonRuns, { value: 7, source: 'env' }, tier)
  assert.deepEqual(d.user.artifactViews, { value: 240, source: 'builtin' }); assert.deepEqual(d.admin.artifactViews, { value: 1200, source: 'builtin' })
  const hourly = async (id: string) => (await storage(USER)).limits.find((l: { id: string }) => l.id === id)
  assert.deepEqual(await hourly('pythonRuns'), { id: 'pythonRuns', value: 7, source: 'default', tierDefault: 7, used: 0 })
  await call('PUT', '/api/admin/limits', ADMIN, { user: { pythonRuns: 12 } })
  assert.equal((await hourly('pythonRuns')).value, 12)
  await call('PUT', '/api/admin/users/2/limits', ADMIN, { pythonRuns: null })
  assert.deepEqual(await hourly('pythonRuns'), { id: 'pythonRuns', value: null, source: 'override', tierDefault: 12, used: 0 })
  assert.equal((await call('PUT', '/api/admin/users/2/limits', ADMIN, { artifactViews: 0 })).status, 400)
  await call('DELETE', '/api/admin/users/2/limits', ADMIN)
  await call('PUT', '/api/admin/limits', ADMIN, { user: { pythonRuns: 'default' } })
  assert.equal((await hourly('pythonRuns')).value, 7)
  step('hourly limits: env default on both tiers (empty: built in), tier value, account override, Unlimited')

  // Validation.
  for (const bad of [{ user: { memories: -1 } }, { user: { storageMb: 0 } }, { user: { storageMb: 1.5 } }, { user: { nope: 1 } }, { admin: { memories: 'lots' } }, { user: [1] }, { user: { memories: true } }]) {
    assert.equal((await call('PUT', '/api/admin/limits', ADMIN, bad)).status, 400, JSON.stringify(bad))
  }
  for (const bad of [{ memories: -1 }, { nope: 1 }, { nope: 'default' }, [1]]) assert.equal((await call('PUT', '/api/admin/users/2/limits', ADMIN, bad)).status, 400, JSON.stringify(bad))
  assert.equal((await call('PUT', '/api/admin/users/999/limits', ADMIN, { memories: 1 })).status, 404)
  assert.deepEqual((await defaults()).user.memories, { value: 1000, source: 'builtin' })
  step('bad values, unknown limits and unknown accounts are refused (400/404), nothing stored')

  // --- A change applies at once where it is enforced: memories
  const remember = (who: string, text: string) => call('POST', '/api/agents/memories', who, { text })
  assert.equal((await call('PUT', '/api/admin/limits', ADMIN, { user: { memories: 1 }, admin: { memories: null } })).status, 200)
  assert.equal((await remember(USER, 'one')).status, 200)
  const full = await remember(USER, 'two')
  assert.equal(full.status, 409); assert.match(full.body.error, /Agents memories/); assert.match(full.body.error, /limit is 1 /)
  for (let i = 0; i < 3; i++) assert.equal((await remember(ADMIN, `admin ${i}`)).status, 200, 'admins: Unlimited memories')
  const set = await call('PUT', '/api/admin/users/2/limits', ADMIN, { memories: 3 })
  assert.equal(set.status, 200)
  const mem = set.body.limits.find((l: { id: string }) => l.id === 'memories')
  assert.deepEqual(mem, { id: 'memories', value: 3, source: 'override', tierDefault: 1, used: 1 })
  assert.equal((await remember(USER, 'two')).status, 200)
  assert.equal((await remember(USER, 'three')).status, 200)
  assert.equal((await remember(USER, 'four')).status, 409)
  assert.equal((await remember(OTHER, 'a')).status, 200); assert.equal((await remember(OTHER, 'b')).status, 409, 'the override is for that account only')
  // The account sees its own limits (Settings → Sync).
  const own = (await storage(USER)).limits.find((l: { id: string }) => l.id === 'memories')
  assert.deepEqual(own, { id: 'memories', value: 3, source: 'override', tierDefault: 1, used: 3 })
  // Back to the default: at once over it, so refused.
  const back = await call('PUT', '/api/admin/users/2/limits', ADMIN, { memories: 'default' })
  assert.equal(back.body.limits.find((l: { id: string }) => l.id === 'memories').source, 'default')
  assert.equal((await remember(USER, 'five')).status, 409)
  // Unlimited as an override.
  await call('PUT', '/api/admin/users/2/limits', ADMIN, { memories: null })
  assert.equal((await remember(USER, 'five')).status, 200)
  assert.equal((await call('DELETE', '/api/admin/users/2/limits', ADMIN)).status, 200)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM user_limits WHERE user_id = 2').get()!.n, 0)
  step('memories: tier default, per-account override, Unlimited and back to the default all apply on the next save; the error names the limit')

  // Admins can limit any account, their own too (ban and delete rules are unchanged).
  assert.equal((await call('PUT', '/api/admin/users/1/limits', ADMIN, { artifacts: 0 })).status, 200)
  const page = { title: 'Page', files: [{ path: 'index.html', text: '<h1>hi</h1>' }] }
  const refused = await call('POST', '/api/artifacts', ADMIN, page)
  assert.equal(refused.status, 413); assert.match(refused.body.error, /\(Artifacts\)/)
  assert.equal((await call('DELETE', '/api/admin/users/1/limits', ADMIN)).status, 200)
  assert.equal((await call('POST', '/api/artifacts', ADMIN, page)).status, 200)
  assert.equal((await call('POST', '/api/admin/users/1/ban', ADMIN, {})).status, 400, 'still no banning yourself')
  step('artifacts count: an admin can set an override on their own account; it applies at once')

  // Artifact versions kept follows the account's limit.
  await call('PUT', '/api/admin/users/3/limits', ADMIN, { artifactVersions: 2 })
  const art = (await call('POST', '/api/artifacts', OTHER, { title: 'Versions', files: [{ path: 'index.html', text: 'v1' }] })).body
  for (let v = 2; v <= 5; v++) assert.equal((await call('POST', `/api/artifacts/${art.id}/versions`, OTHER, { files: [{ path: 'index.html', text: `v${v}` }] })).status, 200)
  const kept = (await call('GET', `/api/artifacts/${art.id}`, OTHER)).body.versionList.map((v: { version: number }) => v.version)
  assert.deepEqual(kept.sort(), [4, 5])
  await call('DELETE', '/api/admin/users/3/limits', ADMIN)
  step('artifact versions kept: an account limit of 2 keeps the newest 2')

  // --- Storage counts artifacts and the stores added to it
  const before = await storage(OTHER)
  const part = (r: any, id: string) => r.parts.find((p: { id: string }) => p.id === id)
  const blob = randomBytes(4000).toString('base64')
  const made = await call('POST', '/api/artifacts', OTHER, { title: 'Bytes', files: [{ path: 'index.html', text: 'x' }, { path: 'a.bin', base64: blob }, { path: 'b.bin', base64: blob }] })
  assert.equal(made.status, 200, JSON.stringify(made.body))
  const after = await storage(OTHER)
  assert.equal(part(after, 'artifacts').bytes - part(before, 'artifacts').bytes, 4001, 'the same content twice counts once')
  assert.equal(part(after, 'artifacts').count, 2)
  assert.equal(after.used - before.used, 4001)

  const expect: Record<string, number> = {}
  const list = db.prepare('INSERT INTO task_lists (user_id, name, color, created_at) VALUES (3, ?, ?, ?)').run('Lïst', '#ff0000', now).lastInsertRowid
  const ics = 'BEGIN:VCALENDAR\nSUMMARY:Tâsk\nEND:VCALENDAR'
  db.prepare('INSERT INTO task_items (list_id, uid, ics, etag, updated_at) VALUES (?, ?, ?, 1, ?)').run(list, 'uid-1.ics', ics, now)
  expect.tasks = chars('Lïst') + 7 + chars(ics) + chars('uid-1.ics')
  const thread = randomUUID()
  db.prepare('INSERT INTO agent_threads (id, user_id, title, mode, model, archived, created_at, updated_at) VALUES (?, 3, ?, ?, ?, 0, ?, ?)').run(thread, 'T', 'quick', 'x', now, now)
  const token = 'tok-' + randomBytes(8).toString('hex'), snapshot = JSON.stringify({ messages: ['hé'] })
  db.prepare('INSERT INTO agent_shares (token, user_id, thread_id, kind, title, snapshot, created_at) VALUES (?, 3, ?, ?, ?, ?, ?)').run(token, thread, 'thread', 'Shäred', snapshot, now)
  expect.shares = chars(snapshot) + chars('Shäred') + token.length
  db.prepare('INSERT INTO notifications (id, user_id, source, title, body, icon, action, at) VALUES (?, 3, ?, ?, ?, NULL, NULL, ?)').run('n1', 'agents', 'Dône', 'body ✓', now)
  expect.notifications = 2 + chars('agents') + chars('Dône') + chars('body ✓')
  const task = randomUUID(), run = randomUUID()
  db.prepare(`INSERT INTO agent_tasks (id, user_id, title, instruction, schedule, timezone, policy, report, caps, options, status, created_at, updated_at)
    VALUES (?, 3, 'Watch', 'Check it', '{"kind":"once"}', 'UTC', '{}', 'always', '{}', '{}', 'paused', ?, ?)`).run(task, now, now)
  db.prepare(`INSERT INTO agent_task_runs (id, task_id, user_id, status, trigger, policy_version, policy, queued_at, summary)
    VALUES (?, ?, 3, 'succeeded', 'manual', 1, '{"a":1}', ?, 'All good ✓')`).run(run, task, now)
  db.prepare('INSERT INTO agent_task_mail (task_id, user_id, account_id, email_id, received_at, added_at, meta) VALUES (?, 3, 1, ?, ?, ?, ?)').run(task, 'M1', now, now, '{"subject":"Hi"}')
  expect.background = chars('Watch') + chars('Check it') + chars('{"kind":"once"}') + 2 + 6 + 2 + 2 + 7 + chars('All good ✓') + 2 + chars('{"subject":"Hi"}')
  db.prepare("INSERT INTO agent_plugins (id, user_id, name, url, tools, created_at, updated_at) VALUES ('p1', 3, 'srv', 'https://x.test', '[]', ?, ?)").run(now, now)
  db.prepare("INSERT INTO agent_plugin_calls (user_id, plugin_id, server, tool, args, status, created_at) VALUES (3, 'p1', 'srv', 'look', '{}', 'ok', ?)").run(now)
  expect.plugins = 3 + chars('https://x.test') + 2 + 3 + 4 + 2 + 2
  const counted = await storage(OTHER)
  for (const [id, bytes] of Object.entries(expect)) assert.equal(part(counted, id).bytes, bytes, id)
  assert.equal(counted.used, after.used + Object.values(expect).reduce((a, b) => a + b, 0))
  assert.equal(counted.parts.reduce((n: number, p: { bytes: number }) => n + p.bytes, 0), counted.used, 'the parts add up to the total')
  const detail = (await call('GET', '/api/admin/users/3', ADMIN)).body
  assert.equal(detail.storageBytes, counted.used, 'Settings → Users shows the same total')
  step(`storage: artifacts (each content once), tasks, shared links, notifications, background tasks and plugins are counted (${counted.used} B)`)

  // --- An artifact is refused when the account's storage is full; reads and deletes still work.
  await call('PUT', '/api/admin/users/3/limits', ADMIN, { storageMb: 1 })
  db.prepare('INSERT INTO agent_video_sources (id, user_id, name, mime, body, width, height, created_at) VALUES (?, 3, ?, ?, ?, 1, 1, ?)').run(randomUUID(), 'big.png', 'image/png', randomBytes(MB - counted.used - 100), now)
  const tooBig = await call('POST', '/api/artifacts', OTHER, { title: 'Too big', files: [{ path: 'index.html', base64: randomBytes(200).toString('base64') }] })
  assert.equal(tooBig.status, 413); assert.match(tooBig.body.error, /storage is full \(1 MB, your account's Storage limit\)/)
  const version = await call('POST', `/api/artifacts/${made.body.id}/versions`, OTHER, { files: [{ path: 'c.bin', base64: randomBytes(200).toString('base64') }] })
  assert.equal(version.status, 413, 'a new version too')
  assert.equal((await call('POST', `/api/artifacts/${made.body.id}/versions`, OTHER, { remove: ['b.bin'] })).status, 200, 'a version with nothing new fits')
  assert.equal((await call('GET', '/api/artifacts', OTHER)).status, 200)
  const listed = (await call('GET', '/api/artifacts', OTHER)).body.usage
  assert.equal(listed.limit, MB); assert.equal(listed.used, (await storage(OTHER)).used)
  // Unlimited storage for that account: fits again.
  await call('PUT', '/api/admin/users/3/limits', ADMIN, { storageMb: null })
  assert.equal((await call('POST', '/api/artifacts', OTHER, { title: 'Fits', files: [{ path: 'index.html', base64: randomBytes(200).toString('base64') }] })).status, 200)
  assert.equal((await storage(OTHER)).limit, null)
  step('artifacts: refused (413, naming the Storage limit) when the account storage is full; Unlimited lets it in')

  // --- A database from before limits: no user_limits table, no limit settings.
  await server.stop()
  db.exec("DROP TABLE user_limits; DELETE FROM app_settings WHERE key LIKE 'limits_%' OR key = 'user_storage_mb'; DROP INDEX IF EXISTS task_lists_user; DROP INDEX IF EXISTS agent_task_runs_user; DROP INDEX IF EXISTS agent_task_mail_user")
  await server.start()
  d = await defaults()
  assert.deepEqual(d.user.storageMb, { value: 300, source: 'env' }); assert.deepEqual(d.user.memories, { value: 1000, source: 'builtin' })
  assert.equal((await storage(USER)).limit, 300 * MB)
  assert.equal((await remember(USER, 'after upgrade')).status, 200)
  const indexes = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name IN ('task_lists_user', 'agent_task_runs_user', 'agent_task_mail_user')").all() as { name: string }[]).map((r) => r.name).sort()
  assert.deepEqual(indexes, ['agent_task_mail_user', 'agent_task_runs_user', 'task_lists_user'])
  assert.equal((await call('PUT', '/api/admin/users/2/limits', ADMIN, { memories: 5 })).status, 200)
  step('an older database: the table and indexes are added on start, every account follows the defaults')

  // The sums use the indexes (no full scan of another account's rows).
  for (const sql of ['SELECT COUNT(*) FROM task_lists WHERE user_id = 3', 'SELECT COUNT(*) FROM agent_task_runs WHERE user_id = 3', 'SELECT COUNT(*) FROM agent_task_mail WHERE user_id = 3', 'SELECT COUNT(*) FROM notifications WHERE user_id = 3', 'SELECT COUNT(*) FROM agent_shares WHERE user_id = 3', 'SELECT COUNT(*) FROM agent_plugin_calls WHERE user_id = 3']) {
    const plan = (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as { detail: string }[]).map((r) => r.detail).join(' ')
    assert.match(plan, /USING (COVERING )?INDEX/, sql)
  }
  step('the new storage sums read by index')

  console.log(`\nadmin limits: ${passed} checks passed`)
} catch (e) {
  console.error(server.log.slice(-3000))
  throw e
} finally {
  await server.dispose()
}
