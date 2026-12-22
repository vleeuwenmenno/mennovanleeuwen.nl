// Checks an artifact's saved data: `node scripts/artifacts-storage.ts` (check:artifacts-storage).
// The routes (server/artifactSaves.ts through server/artifactApi.ts) against an in-process server
// with a temporary DATA_DIR, and the frame's messages and writes (src/data/artifactSaves.ts) against
// that server, with its speed and failures under the script's control. Exits 1 on any failure.

import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { User } from '../server/auth.ts'
import { createSaveStore, frameMessage, httpSaves, type SaveStash, type SaveStore, type SaveStoreOptions } from '../src/data/artifactSaves.ts'

const dir = mkdtempSync(join(tmpdir(), 'artifacts-storage-'))
process.env.DATA_DIR = dir
process.env.SESSION_SECRET = 'test-secret'

const { handleArtifactsApi } = await import('../server/artifactApi.ts')
const { handleArtifactShare, createShare } = await import('../server/artifactShares.ts')
const { deleteUserArtifacts, usage } = await import('../server/artifactStore.ts')
const { storageReport } = await import('../server/quota.ts')
const { database } = await import('../server/db.ts')
const { HttpError } = await import('../server/http.ts')

const fakeUser = (id: number) => ({ id, githubId: null, login: `u${id}`, name: null, avatar: null, githubToken: '', githubScopes: [], admin: id === 1 }) as unknown as User
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

/** What the server does to the next requests: 'ok', 'down' (503), or a delay in ms. */
let mood: 'ok' | 'down' | number = 'ok'
const log: { method: string; path: string; body: string }[] = []

const server = createServer((req, res) => {
  void (async () => {
    try {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`)
      if (url.pathname.startsWith('/a/s/')) return void (await handleArtifactShare(req, res, url.pathname))
      if (typeof mood === 'number') await sleep(mood)
      if (mood === 'down') return void res.writeHead(503, { 'Content-Type': 'application/json' }).end('{"error":"down"}')
      if (!(await handleArtifactsApi(req, res, url, req.method!, fakeUser(Number(req.headers['x-test-user'] ?? 1))))) res.writeHead(404).end('{}')
    } catch (e) {
      res.writeHead(e instanceof HttpError ? e.status : 500, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: e instanceof Error ? e.message : String(e) }))
    }
  })()
})

const stores: SaveStore[] = []
let failed: unknown
try {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  const call = async (method: string, path: string, body?: unknown, user = 1) => {
    const res = await fetch(base + path, { method, headers: { 'x-test-user': String(user), 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
    const text = await res.text()
    return { status: res.status, text, body: (res.headers.get('content-type') ?? '').startsWith('application/json') ? JSON.parse(text) : null }
  }
  const make = async (title: string, user = 1) => (await call('POST', '/api/artifacts', { title, files: [{ path: 'index.html', text: `<h1>${title}</h1>` }] }, user)).body.id as string
  let n = 0
  const put = (id: string, key: unknown, value: unknown, user = 1, more: Record<string, unknown> = {}) => call('PUT', `/api/artifacts/${id}/saves`, { key, value, writer: 'test', seq: ++n, age: 0, ...more }, user)
  const saves = async (id: string, user = 1) => Object.fromEntries((await call('GET', `/api/artifacts/${id}/saves`, undefined, user)).body.saves as [string, string][])

  // ---- Routes ----
  const id = await make('Game')
  assert.equal((await put(id, 'best', '42')).status, 200)
  const odd = 'a\u0000b\nü🎮'
  await put(id, '__proto__', odd)
  assert.deepEqual(Object.entries(await saves(id)).sort(), [['__proto__', odd], ['best', '42']])
  console.log('routes: set and read back, __proto__ and NUL included')

  assert.equal((await call('GET', `/api/artifacts/${id}/saves`, undefined, 2)).status, 404)
  assert.equal((await put(id, 'best', 'mine now', 2)).status, 404)
  assert.equal((await call('DELETE', `/api/artifacts/${id}/saves`, undefined, 2)).status, 404)
  assert.equal((await saves(id)).best, '42')
  console.log('routes: another account gets 404 and changes nothing')

  const share = createShare(1, true, id, { expiresIn: null })
  for (const path of [`/api/artifacts/${share.token}/saves`, `/api/artifacts/s-${share.token}/saves`]) assert.equal((await call('GET', path, undefined, 2)).status, 404)
  const page = await call('GET', share.url)
  assert.equal(page.status, 200)
  assert.ok(!/<script|addEventListener|saves/i.test(page.text), 'the share page has no script of its own')
  console.log('share: the token opens no saves, the public page listens for nothing')

  assert.equal((await put(id, '', 'x')).status, 400)
  assert.equal((await put(id, 'k'.repeat(129), 'x')).status, 400)
  assert.equal((await put(id, 'a\nb', 'x')).status, 400)
  assert.equal((await put(id, '\ud800', 'x')).status, 400)
  assert.equal((await put(id, 7, 'x')).status, 400)
  assert.equal((await put(id, 'k', { a: 1 })).status, 400)
  assert.equal((await put(id, 'k', 'x', 1, { age: -1 })).status, 400)
  assert.equal((await put(id, 'k'.repeat(128), 'x')).status, 200)
  assert.equal((await put(id, 'big', 'x'.repeat(256 * 1024))).status, 200)
  assert.equal((await put(id, 'big', 'x'.repeat(256 * 1024 + 1))).status, 413)
  assert.equal((await put(id, 'big', 'é'.repeat(128 * 1024 + 1))).status, 413, 'bytes, not characters')
  console.log('routes: strings only, key rules, 256 KB of UTF-8 per value')

  const many = await make('Many')
  for (let i = 0; i < 100; i++) assert.equal((await put(many, `k${i}`, '1')).status, 200)
  assert.equal((await put(many, 'k100', '1')).status, 413)
  assert.equal((await put(many, 'k5', '2')).status, 200)
  const full = await make('Full')
  for (let i = 0; i < 8; i++) assert.equal((await put(full, `k${i}`, 'x'.repeat(256 * 1024 - 8))).status, 200)
  assert.equal((await put(full, 'more', 'x'.repeat(200))).status, 413)
  assert.equal((await put(full, 'k0', 'small')).status, 200)
  console.log('routes: 100 keys and 2 MB per artifact; existing keys can still be written')

  const before = storageReport(1).parts.find((p) => p.id === 'artifacts')!.bytes!
  const usedBefore = usage(1).bytes
  await put(id, 'quota', 'q'.repeat(1000))
  assert.equal(storageReport(1).parts.find((p) => p.id === 'artifacts')!.bytes, before + 1005)
  assert.equal(usage(1).bytes, usedBefore + 1005)
  assert.equal((await call('GET', `/api/artifacts/${many}`)).body.savedBytes, [...Array(100).keys()].reduce((s, i) => s + `k${i}`.length + 1, 0))
  console.log('quota: saves count in the account storage, the artifacts usage and the detail')

  const theirs = await make('Theirs', 2)
  process.env.USER_STORAGE_MB = '1'
  assert.equal((await put(theirs, 'a', 'x'.repeat(200_000), 2)).status, 200)
  for (const k of ['b', 'c', 'd', 'e']) assert.equal((await put(theirs, k, 'x'.repeat(200_000), 2)).status, 200)
  const over = await put(theirs, 'f', 'x'.repeat(100_000), 2)
  assert.equal(over.status, 413)
  assert.match(over.body.error, /storage is full/i)
  assert.equal((await put(theirs, 'a', 'shorter', 2)).status, 200)
  delete process.env.USER_STORAGE_MB
  console.log('quota: a full account is refused, but can still shrink a save')

  await call('POST', `/api/artifacts/${id}/versions`, { files: [{ path: 'index.html', text: '<h1>v2</h1>' }] })
  assert.equal((await saves(id)).best, '42')
  console.log('versions: a new version keeps the saves')

  // Order between pages: a late retry never replaces something newer; one page's writes go by seq.
  await put(id, 'o', 'new', 1, { writer: 'b', seq: 1, age: 0 })
  const late = await put(id, 'o', 'old', 1, { writer: 'a', seq: 9, age: 60_000 })
  assert.deepEqual(late.body, { ok: true, stale: true, value: 'new' })
  await put(id, 'o', 'newer', 1, { writer: 'b', seq: 3 })
  assert.equal((await put(id, 'o', 'in flight', 1, { writer: 'b', seq: 2 })).body.stale, true)
  assert.equal((await saves(id)).o, 'newer')
  await sleep(5)
  await call('DELETE', `/api/artifacts/${id}/saves`)
  assert.deepEqual(await saves(id), {})
  assert.equal((await put(id, 'o', 'from before', 1, { writer: 'c', age: 1000 })).body.stale, true)
  assert.deepEqual(await saves(id), {})
  console.log('order: stale and cleared-away writes are ignored')

  await put(many, 'x', 'y')
  await call('DELETE', `/api/artifacts/${many}`)
  const rows = (where: string, v: string | number) => Number((database().prepare(`SELECT COUNT(*) AS n FROM artifact_saves WHERE ${where} = ?`).get(v) as { n: number }).n)
  assert.equal(rows('artifact_id', many), 0)
  await deleteUserArtifacts(2)
  assert.equal(rows('user_id', 2), 0)
  console.log('deletion: an artifact and an account take their saves with them')

  // ---- The frame's messages ----
  const transport = (artifact: string, user = 1) => httpSaves(artifact, (url, init) => fetch(base + url, { ...init, headers: { ...init.headers, 'x-test-user': String(user) } }))
  const refused: string[] = []
  const stashMap = new Map<string, [string, number]>()
  const stash: SaveStash = {
    list: () => [...stashMap].map(([k, [v, at]]): [string, string, number] => [k, v, at]),
    set: (k, v, at) => void stashMap.set(k, [v, at]),
    remove: (k, upTo) => void ((stashMap.get(k)?.[1] ?? Infinity) <= upTo && stashMap.delete(k)),
  }
  const store = (artifact: string, more: Partial<SaveStoreOptions> = {}, user = 1) => {
    const s = createSaveStore({ transport: transport(artifact, user), onRefused: (m) => refused.push(m), minGapMs: 100, loadTimeoutMs: 300, loadRetryMs: [20], ...more })
    stores.push(s)
    return s
  }
  const frame = {}
  const send = (s: SaveStore | null, data: unknown, source: unknown = frame) => {
    const replies: Record<string, unknown>[] = []
    frameMessage({ source, data }, frame, s, (m) => replies.push(m))
    return replies
  }
  const get = (s: SaveStore | null, key: string) => send(s, { mvl: 'storage', op: 'get', key })
  const set = (s: SaveStore, key: string, value: string) => send(s, { mvl: 'storage', op: 'set', key, value })
  const until = async (what: string, ok: () => boolean | Promise<boolean>, ms = 4000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) if (await ok()) return
    throw new Error(`Timed out: ${what}`)
  }

  const game = await make('Messages')
  const other = await make('Other')
  const s = store(game)
  assert.deepEqual(get(s, 'level'), [], 'nothing is answered before the load')
  assert.equal(await s.open(), true)
  assert.deepEqual(get(s, 'level'), [{ mvl: 'storage', key: 'level', value: null }])
  assert.deepEqual(send(s, { mvl: 'storage', op: 'get', key: 'level' }, {}), [], 'wrong source')
  send(s, { mvl: 'storage', op: 'set', key: 'level', value: 'x' }, {})
  assert.deepEqual(send(s, { mvl: 'nope', op: 'get', key: 'level' }), [])
  for (const junk of [null, 1, 'storage', [], { mvl: 'storage' }, { mvl: 'storage', op: 'get' }, { mvl: 'storage', op: 'get', key: 5 }, { mvl: 'storage', op: 'set', key: 'level', value: 5 }, { mvl: 'storage', op: 'set', key: 'a\nb', value: 'x' }, { mvl: 'storage', op: 'drop', key: 'level' }])
    assert.deepEqual(send(s, junk), [])
  const trap = Object.defineProperty({}, 'mvl', { get: () => { throw new Error('getter') } })
  assert.deepEqual(send(s, trap), [])
  assert.deepEqual(get(s, 'k'.repeat(1000)), [{ mvl: 'storage', key: 'k'.repeat(1000), value: null }])
  assert.deepEqual(get(s, '__proto__'), [{ mvl: 'storage', key: '__proto__', value: null }])
  assert.equal(get(s, 'level')[0].value, null)
  console.log('messages: only this frame and mvl "storage"; junk is ignored; a bad key reads null')

  assert.deepEqual(send(s, { mvl: 'storage', op: 'set', key: 'level', value: '3', artifactId: other, id: other }), [])
  assert.equal(get(s, 'level')[0].value, '3')
  await until('the write', async () => (await saves(game)).level === '3')
  assert.deepEqual(await saves(other), {})
  console.log('messages: set then get at once; an artifact id in the message means nothing')

  // Coalescing and order: a frame saving every tick, with a slow server.
  log.length = 0
  let puts = 0
  const counted = transport(game)
  const fast = store(game, { transport: { ...counted, put: async (req, keepalive) => (puts++, await sleep(Math.random() * 60), counted.put(req, keepalive)) } })
  await fast.open()
  for (let i = 1; i <= 200; i++) {
    set(fast, 'tick', String(i))
    if (i % 4 === 0) await sleep(10)
  }
  assert.equal(get(fast, 'tick')[0].value, '200')
  await until('the last value', async () => (await saves(game)).tick === '200')
  await sleep(400)
  assert.equal((await saves(game)).tick, '200')
  assert.ok(puts < 10, `${puts} requests for 200 saves`)
  console.log(`writes: 200 saves in ${puts} requests, the last one wins`)

  // A slow and a failing server, after the load: still answered at once, and nothing is lost.
  for (const bad of [2000, 'down'] as const) {
    mood = bad
    const t0 = performance.now()
    set(s, 'level', `during ${bad}`)
    assert.equal(get(s, 'level')[0].value, `during ${bad}`)
    assert.ok(performance.now() - t0 < 600)
    await sleep(500)
    mood = 'ok'
    await s.flush()
    await until('sent after the trouble', async () => (await saves(game)).level === `during ${bad}`)
  }
  console.log('server trouble: get answers from memory, the save arrives afterwards')

  // Never from unknown data.
  for (const bad of ['down', 2000] as const) {
    mood = bad
    const unknown = store(game)
    assert.equal(await unknown.open(), false)
    assert.deepEqual(get(unknown, 'level'), [], 'no null for what is unknown')
    assert.deepEqual(set(unknown, 'level', '1'), [])
    mood = 'ok'
    await sleep(2100)
    assert.equal((await saves(game)).level, 'during down')
  }
  console.log('failed load: nothing is answered and nothing is written')

  // Another device saved; a store reopening sees it, and an idle one writes nothing back.
  await put(game, 'level', 'from the phone', 1, { writer: 'phone' })
  await s.flush()
  assert.equal((await saves(game)).level, 'from the phone')
  await s.open()
  assert.equal(get(s, 'level')[0].value, 'from the phone')
  console.log('two devices: an idle window writes nothing back and sees the other at next open')

  // Offline when the page goes: kept in browser storage, sent next time, unless overtaken.
  const gone = store(game, { stash })
  await gone.open()
  mood = 'down'
  set(gone, 'level', 'offline')
  set(gone, 'mine', 'kept')
  gone.leave()
  gone.dispose()
  assert.equal(stashMap.size, 2)
  await sleep(5)
  mood = 'ok'
  await put(game, 'level', 'later, elsewhere', 1, { writer: 'phone' })
  const back = store(game, { stash })
  assert.equal(await back.open(), true)
  assert.equal(get(back, 'mine')[0].value, 'kept')
  assert.equal(get(back, 'level')[0].value, 'later, elsewhere')
  assert.equal(stashMap.size, 0)
  console.log('offline: unsent saves arrive at the next open, but never over a newer one')

  // Hidden, then ended by the phone without a word: kept at once, and dropped again once it is sent.
  const hidden = store(game, { stash })
  await hidden.open()
  set(hidden, 'mine', 'just before hiding')
  hidden.hide()
  assert.equal(stashMap.size, 1)
  await hidden.flush()
  assert.equal(stashMap.size, 0)
  assert.equal((await saves(game)).mine, 'just before hiding')
  hidden.dispose()
  console.log('hidden: what is unsent is kept in the browser until the server has it')

  // Account switch: a disposed store sends nothing; another account's store sees none of it.
  const mineStore = store(game, { minGapMs: 100 })
  await mineStore.open()
  set(mineStore, 'secret', 'account one')
  mineStore.dispose()
  assert.deepEqual(get(mineStore, 'secret'), [])
  await sleep(600)
  assert.equal((await saves(game)).secret, undefined)
  const wrong = store(game, {}, 2)
  assert.equal(await wrong.open(), false)
  assert.deepEqual(get(wrong, 'level'), [])
  console.log('account switch: nothing is sent after it, and another account reads nothing')

  refused.length = 0
  const big = store(game)
  await big.open()
  const reply = set(big, 'huge', 'x'.repeat(256 * 1024 + 1))
  assert.equal(reply[0].mvl, 'storage-error')
  set(big, 'huge', 'y'.repeat(256 * 1024 + 1))
  assert.equal(refused.length, 1, 'told once')
  assert.equal(get(big, 'huge')[0].value, null)
  console.log('too big: not stored, said once, and the page is told apart from a value')

  // ---- Away for a while (a suspended phone), then back ----
  {
    const art = await make('Away')
    const asked: number[] = []
    let choice: 'load' | 'keep' | 'pass' = 'load'
    let decide: (() => void) | null = null
    let reloads = 0
    let sent = 0
    const real = transport(art)
    const away = (more: Partial<SaveStoreOptions> = {}) =>
      store(art, {
        stash,
        staleMs: 50,
        transport: { ...real, put: (req, keepalive) => (sent++, real.put(req, keepalive)) },
        onNewer: async () => {
          asked.push(sent)
          if (decide === null) return choice
          await new Promise<void>((r) => (decide = r))
          return choice
        },
        onReload: () => reloads++,
        ...more,
      })
    const phone = (key: string, value: string) => put(art, key, value, 1, { writer: 'phone' })
    const settled = async () => {
      await until('not holding', () => !page.holding())
      await page.flush()
    }
    stashMap.clear()
    await put(art, 'level', '1', 1, { writer: 'earlier' })
    let page = away()
    await page.open()

    // A short absence: nothing is asked, writes go as ever.
    page.hide()
    page.show()
    set(page, 'level', '2')
    await settled()
    assert.equal((await saves(art)).level, '2')

    // Nothing newer: asked the server, not the player.
    page.hide()
    await sleep(80)
    set(page, 'level', '3')
    assert.equal(page.holding(), true)
    await sleep(500)
    assert.equal((await saves(art)).level, '2', 'held until the server has been asked')
    page.show()
    await settled()
    assert.deepEqual([asked.length, (await saves(art)).level], [0, '3'])
    console.log('away: writes wait; with nothing newer they go on without a question')

    // Newer elsewhere, and "Load it": undecided, nothing is sent; then theirs, and the old write is gone.
    page.hide()
    await sleep(80)
    await phone('level', '9')
    set(page, 'level', 'old progress')
    set(page, 'extra', 'also old')
    decide = () => {}
    choice = 'load'
    sent = 0
    page.show()
    await until('the question', () => asked.length === 1)
    set(page, 'level', 'still playing')
    await page.flush()
    await sleep(300)
    assert.deepEqual([sent, (await saves(art)).level], [0, '9'], 'nothing is sent while undecided')
    decide!()
    decide = null
    await until('reload', () => reloads === 1)
    assert.equal(page.loaded(), false)
    await page.open()
    assert.equal(get(page, 'level')[0].value, '9')
    assert.equal(get(page, 'extra')[0].value, null)
    assert.equal(stashMap.size, 0)
    await sleep(400)
    assert.deepEqual(await saves(art), { level: '9' })
    console.log('away: newer progress is loaded, and this page’s older writes are dropped')

    // "Keep this one": this page's progress goes over the other's, the unchanged key included.
    set(page, 'level', '10')
    await settled()
    page.hide()
    await sleep(80)
    await phone('level', '20')
    choice = 'keep'
    asked.length = 0
    page.show()
    await settled()
    await until('kept', async () => (await saves(art)).level === '10')
    assert.equal(asked.length, 1)
    page.hide()
    await sleep(80)
    page.show()
    await settled()
    assert.equal(asked.length, 1, 'not asked again about what was decided')
    console.log('away: "keep this one" puts this page’s progress back, once')

    // Cleared elsewhere counts as newer too.
    await call('DELETE', `/api/artifacts/${art}/saves`)
    choice = 'pass'
    page.hide()
    await sleep(80)
    page.show()
    await settled()
    assert.equal(asked.length, 2)

    // Offline on the way back: held and retried, nothing lost, then sent.
    page.hide()
    await sleep(80)
    set(page, 'level', 'on the train')
    mood = 'down'
    page.show()
    await sleep(300)
    assert.equal(page.holding(), true)
    assert.equal(get(page, 'level')[0].value, 'on the train')
    mood = 'ok'
    await until('the retry', async () => (await saves(art)).level === 'on the train')
    console.log('away: an unanswered check holds and tries again')

    // Closed while undecided: the next visit must not put the old progress over the newer one.
    await settled()
    page.hide()
    await sleep(80)
    await phone('level', 'newest')
    await sleep(5)
    set(page, 'level', 'stale autosave')
    mood = 'down'
    page.show()
    page.leave()
    page.dispose()
    mood = 'ok'
    assert.equal(stashMap.get('level')?.[0], 'stale autosave')
    page = away()
    await page.open()
    assert.equal(get(page, 'level')[0].value, 'newest')
    assert.equal((await saves(art)).level, 'newest')
    assert.equal(stashMap.size, 0)
    console.log('away: a write made after coming back, never sent, does not beat newer data later')

    // A tab that kept saving while hidden and is closed there: the same.
    page.dispose()
    page = away({ staleMs: 1500 })
    await page.open()
    page.hide()
    set(page, 'level', 'saved on hiding')
    assert.equal(stashMap.get('level')?.[0], 'saved on hiding', 'kept at once')
    await until('sent', async () => (await saves(art)).level === 'saved on hiding')
    await sleep(1600)
    await phone('level', 'newer still')
    await sleep(5)
    set(page, 'level', 'autosave in the background')
    page.leave()
    page.dispose()
    await sleep(100)
    assert.equal((await saves(art)).level, 'newer still')
    page = away()
    await page.open()
    assert.equal(get(page, 'level')[0].value, 'newer still')
    console.log('away: a hidden tab that keeps saving does not beat newer data when it closes')
  }

  const cleared = store(game, { stash })
  await cleared.open()
  set(cleared, 'level', 'about to go')
  await cleared.clear()
  await sleep(500)
  assert.deepEqual(await saves(game), {})
  assert.equal(get(cleared, 'level')[0].value, null)
  console.log('clear: nothing pending brings the data back')
} catch (e) {
  failed = e
} finally {
  for (const s of stores) s.dispose()
  server.closeAllConnections()
  server.close()
  rmSync(dir, { recursive: true, force: true })
}
if (failed) {
  console.error(failed)
  process.exit(1)
}
console.log('artifacts-storage: ok')
