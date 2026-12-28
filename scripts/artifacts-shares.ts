// Checks public artifact shares (server/artifactShares.ts): create/list/delete and the /a/s/
// page on an in-process HTTP server. `node scripts/artifacts-shares.ts`. Exits 1 on any failure.

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const dir = mkdtempSync(join(tmpdir(), 'artifacts-shares-'))
process.env.DATA_DIR = dir
process.env.SESSION_SECRET = 'test-secret'
process.env.ADMIN_GITHUB_IDS = '101,102'

// A database from before shares had a kind, with a share in it.
const OLD = { id: '00000000000000aa', token: 'o'.repeat(32), v1: '<h1>old one</h1>', v2: '<h1>old two</h1>' }
{
  const old = new DatabaseSync(join(dir, 'mvlos.db'))
  old.exec(`
    CREATE TABLE artifacts (id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, title TEXT NOT NULL, icon TEXT, current_version INTEGER NOT NULL, epoch INTEGER NOT NULL DEFAULT 0, network INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
    CREATE TABLE artifact_versions (artifact_id TEXT NOT NULL, version INTEGER NOT NULL, note TEXT NOT NULL, author TEXT NOT NULL, pinned INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, PRIMARY KEY (artifact_id, version));
    CREATE TABLE artifact_files (artifact_id TEXT NOT NULL, version INTEGER NOT NULL, path TEXT NOT NULL, hash TEXT NOT NULL, size INTEGER NOT NULL, PRIMARY KEY (artifact_id, version, path));
    CREATE TABLE artifact_shares (token TEXT PRIMARY KEY, artifact_id TEXT NOT NULL, version INTEGER NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER);
    INSERT INTO artifacts VALUES ('${OLD.id}', 1, 'Old', NULL, 2, 0, 0, 1, 1);
    INSERT INTO artifact_versions VALUES ('${OLD.id}', 1, '', 'user', 0, 1), ('${OLD.id}', 2, '', 'user', 0, 2);
    INSERT INTO artifact_shares VALUES ('${OLD.token}', '${OLD.id}', 1, 1, NULL);
  `)
  for (const [version, text] of [[1, OLD.v1], [2, OLD.v2]] as const) old.prepare('INSERT INTO artifact_files VALUES (?, ?, ?, ?, ?)').run(OLD.id, version, 'index.html', createHash('sha256').update(text).digest('hex'), text.length)
  old.close()
}

const CSP =
  "default-src 'none'; style-src 'unsafe-inline'; frame-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

let server: Server | null = null

try {
  const { ARTIFACT_SANDBOX } = await import('../src/data/artifacts.ts')
  const { HttpError } = await import('../server/http.ts')
  const { database } = await import('../server/db.ts')
  const store = await import('../server/artifactStore.ts')
  const shares = await import('../server/artifactShares.ts')

  const { putBlob } = await import('../server/artifactBlobs.ts')
  const { handleArtifactRender } = await import('../server/artifactRender.ts')
  const db = database()
  for (const id of [1, 2]) db.prepare('INSERT INTO users (id, github_id, login, github_token, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1)').run(id, 100 + id, `u${id}`, '')

  const status = (want: number) => (e: unknown) => e instanceof HttpError && e.status === want

  const title = `Hi <script>&"' there`
  const escaped = 'Hi &lt;script&gt;&amp;&quot;&#39; there'
  const artifact = await store.createArtifact(1, {
    title,
    files: [{ path: 'index.html', text: '<h1>hello</h1>' }],
    author: 'user',
  })
  const id = artifact.id

  assert.throws(() => shares.createShare(1, false, id, { expiresIn: null }), status(403))
  console.log('createShare: non-admin 403')

  const share = shares.createShare(1, true, id, { expiresIn: null })
  assert.equal(share.artifactId, id)
  assert.equal(share.version, 1)
  assert.equal(share.expiresAt, null)
  assert.match(share.token, /^[A-Za-z0-9_-]{32}$/)
  assert.equal(share.url, `/a/s/${share.token}`)
  console.log('createShare: admin makes a share with /a/s/<32 chars>')

  for (const bad of [0, 59, 1.5, 'x']) {
    assert.throws(() => shares.createShare(1, true, id, { expiresIn: bad as number }), status(400), String(bad))
  }
  console.log('createShare: bad expiresIn 400 (0, 59, 1.5, x)')

  assert.throws(() => shares.createShare(1, true, id, { version: 99, expiresIn: null }), status(404))
  console.log('createShare: unknown version 404')

  assert.throws(() => shares.listShares(2, id), status(404))
  assert.throws(() => shares.createShare(2, true, id, { expiresIn: null }), status(404))
  assert.throws(() => shares.deleteShare(2, id, share.token), status(404))
  console.log('user 2: 404 for list, create and delete')

  assert.deepEqual(shares.listShares(1, id), [share])
  console.log('listShares: returns the share')

  server = createServer(async (req, res) => {
    const path = new URL(req.url ?? '/', 'http://localhost').pathname
    if (!(await handleArtifactRender(req, res, path)) && !(await shares.handleArtifactShare(req, res, path))) res.writeHead(404).end('unhandled')
  })
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const req = (path: string, method = 'GET') => fetch(base + path, { method, redirect: 'manual' })

  const pageRes = await req(share.url)
  const body = await pageRes.text()
  assert.equal(pageRes.status, 200)
  assert.equal(pageRes.headers.get('content-type'), 'text/html; charset=utf-8')
  assert.equal(pageRes.headers.get('content-length'), String(Buffer.byteLength(body)))
  assert.equal(pageRes.headers.get('cache-control'), 'no-store')
  assert.equal(pageRes.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(pageRes.headers.get('referrer-policy'), 'no-referrer')
  assert.equal(pageRes.headers.get('x-frame-options'), 'DENY')
  assert.equal(pageRes.headers.get('strict-transport-security'), 'max-age=31536000')
  assert.equal(pageRes.headers.get('content-security-policy'), CSP)
  assert.equal(pageRes.headers.get('set-cookie'), null)
  assert.ok(!/<script/i.test(body), 'no script tag in the share page')
  assert.ok(body.includes(escaped), 'title escaped')
  assert.ok(!body.includes(title), 'raw title absent')
  const iframeRe = /<iframe src="([^"]+)" sandbox="([^"]*)" allow="" referrerpolicy="no-referrer" title="([^"]*)"><\/iframe>/
  const iframe = iframeRe.exec(body)
  assert.ok(iframe, 'iframe present')
  const [, firstSrc, sandbox, iframeTitle] = iframe
  // The frame goes through the share itself, never the owner's render token.
  assert.equal(firstSrc, `/a/r/s-${share.token}/`)
  assert.equal(sandbox, ARTIFACT_SANDBOX)
  assert.ok(!sandbox.includes('allow-same-origin'))
  assert.equal(iframeTitle, escaped)
  console.log('share page: 200, headers, no script, escaped title, sandboxed iframe')

  const headRes = await req(share.url, 'HEAD')
  assert.equal(headRes.status, 200)
  assert.equal(await headRes.text(), '')
  assert.equal(headRes.headers.get('content-length'), String(Buffer.byteLength(body)))
  console.log('HEAD: 200 with no body')

  const postRes = await req(share.url, 'POST')
  assert.equal(postRes.status, 405)
  assert.equal(postRes.headers.get('content-type'), 'text/plain; charset=utf-8')
  assert.equal(postRes.headers.get('content-security-policy'), CSP)
  console.log('POST: 405 with security headers')

  for (const path of [`/a/s/${'a'.repeat(31)}`, `/a/s/${'a'.repeat(32)}`, '/a/s/short', `${share.url}/x`]) {
    const bad = await req(path)
    assert.equal(bad.status, 404, path)
    assert.equal(bad.headers.get('content-security-policy'), CSP)
    assert.equal(bad.headers.get('content-type'), 'text/plain; charset=utf-8')
  }
  console.log('bad token and extra path: 404')

  store.rotateEpoch(1, id)
  const rotatedBody = await (await req(share.url)).text()
  assert.equal(iframeRe.exec(rotatedBody)?.[1], firstSrc, 'a share outlives a rotated epoch')
  console.log('rotateEpoch: the share keeps working')

  const expiredToken = 'b'.repeat(32)
  const now = Date.now()
  database()
    .prepare('INSERT INTO artifact_shares (token, artifact_id, version, created_at, expires_at) VALUES (?, ?, ?, ?, ?)')
    .run(expiredToken, id, 1, now - 2000, now - 1000)
  assert.equal((await req(`/a/s/${expiredToken}`)).status, 404)
  assert.ok(!shares.listShares(1, id).some((s) => s.token === expiredToken))
  console.log('expired share: 404 and gone from listShares')

  shares.deleteShare(1, id, share.token)
  assert.equal((await req(share.url)).status, 404)
  assert.throws(() => shares.deleteShare(1, id, share.token), status(404))
  console.log('deleteShare: page 404, second delete 404')

  const many = await store.createArtifact(1, {
    title: 'Many shares',
    files: [{ path: 'index.html', text: 'ok' }],
    author: 'user',
  })
  for (let i = 0; i < 20; i++) shares.createShare(1, true, many.id, { expiresIn: null })
  assert.throws(() => shares.createShare(1, true, many.id, { expiresIn: null }), status(413))
  console.log('21st live share: 413')

  assert.equal(await shares.handleArtifactShare({} as never, {} as never, '/a/r/x'), false)
  console.log('handleArtifactShare: /a/r/x returns false')

  // With ARTIFACTS_ORIGIN set, the iframe src is absolute on that host and frame-src allows it.
  {
    const shared = shares.listShares(1, many.id)[0]
    process.env.ARTIFACTS_ORIGIN = 'http://art.test'
    try {
      const artBody = await (await req(shared.url)).text()
      const artIframe = iframeRe.exec(artBody)
      assert.ok(artIframe, 'iframe present on artifacts host')
      assert.equal(artIframe[1], `http://art.test/a/r/s-${shared.token}/`)
      const headers = await req(shared.url)
      assert.equal(
        headers.headers.get('content-security-policy'),
        "default-src 'none'; style-src 'unsafe-inline'; frame-src 'self' http://art.test; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      )
      console.log('ARTIFACTS_ORIGIN: absolute iframe src, frame-src includes the artifacts origin')
    } finally {
      delete process.env.ARTIFACTS_ORIGIN
    }
    const backBody = await (await req(shared.url)).text()
    assert.equal(iframeRe.exec(backBody)?.[1], `/a/r/s-${shared.token}/`)
  }

  // ---- What a share shows: one version, always the latest, or the visitor's choice ----
  const frameOf = async (url: string) => {
    const res = await req(url)
    const text = await res.text()
    return { status: res.status, text, res, src: iframeRe.exec(text)?.[1] ?? '' }
  }
  const file = async (src: string, path = '') => {
    const res = await req(src + path)
    return res.status === 200 ? await res.text() : res.status
  }
  const shown = async (url: string) => file((await frameOf(url)).src)
  const files = (n: number) => [{ path: 'index.html', text: `page ${n}` }, { path: 'app.js', text: `script ${n}` }]
  const add = (id: string, n: number) => store.addVersion(1, id, { files: files(n), author: 'agent', note: `secret note ${n}` })
  const make = async (title: string) => (await store.createArtifact(1, { title, files: files(1), author: 'user', note: 'secret note 1' })).id

  // From before: still its one version, and it can be changed.
  {
    await putBlob(Buffer.from(OLD.v1))
    await putBlob(Buffer.from(OLD.v2))
    const [s] = shares.listShares(1, OLD.id)
    assert.deepEqual([s.token, s.kind, s.version], [OLD.token, 'version', 1])
    assert.equal(await shown(s.url), OLD.v1)
    shares.updateShare(1, true, OLD.id, OLD.token, { kind: 'latest' })
    assert.equal(await shown(s.url), OLD.v2)
    // An older release on this database: it inserts without a kind, and reads `version`.
    db.prepare('INSERT INTO artifact_shares (token, artifact_id, version, created_at, expires_at) VALUES (?, ?, 1, 1, NULL)').run('p'.repeat(32), OLD.id)
    assert.equal(await shown(`/a/s/${'p'.repeat(32)}`), OLD.v1)
    await add(OLD.id, 3)
    const row = db.prepare('SELECT version FROM artifact_shares WHERE token = ?').get(OLD.token) as { version: number }
    assert.equal(row.version, 3, 'an older release would show the version that was public last')
    // …and one it added a version with, without moving `version`: the latest all the same.
    db.prepare('UPDATE artifact_shares SET version = 1 WHERE token = ?').run(OLD.token)
    assert.equal(await shown(`/a/s/${OLD.token}`), 'page 3')
    // A kind from a later release shows one version only.
    db.prepare("UPDATE artifact_shares SET kind = 'future' WHERE token = ?").run(OLD.token)
    assert.equal(await shown(`/a/s/${OLD.token}`), OLD.v1)
    console.log('migration: old shares stay on their version; older and later releases are safe')
  }

  const id3 = await make('Three kinds')
  await add(id3, 2)
  const pinned = shares.createShare(1, true, id3, { version: 1, expiresIn: null })
  const latest = shares.createShare(1, true, id3, { kind: 'latest', expiresIn: null })
  const choose = shares.createShare(1, true, id3, { kind: 'choose', expiresIn: null })
  assert.deepEqual([pinned, latest, choose].map((s) => [s.kind, s.version]), [['version', 1], ['latest', 2], ['choose', 2]])
  for (const kind of ['latest', 'choose'] as const) {
    assert.throws(() => shares.createShare(1, true, id3, { kind, version: 1, expiresIn: null }), status(400))
    assert.throws(() => shares.createShare(1, false, id3, { kind, expiresIn: null }), status(403))
    assert.throws(() => shares.createShare(2, true, id3, { kind, expiresIn: null }), status(404))
    assert.throws(() => shares.updateShare(1, false, id3, pinned.token, { kind }), status(403))
    assert.throws(() => shares.updateShare(2, true, id3, pinned.token, { kind }), status(404))
    assert.throws(() => shares.updateShare(1, true, OLD.id, pinned.token, { kind }), status(404))
  }
  assert.throws(() => shares.updateShare(1, true, id3, latest.token, { kind: 'version', version: 9 }), status(404))
  console.log('kinds: made and changed by an admin who owns the artifact only')

  // A new version in the middle of a load: the page's files stay one version, on every kind.
  const open2 = { pinned: await frameOf(pinned.url), latest: await frameOf(latest.url), choose: await frameOf(choose.url) }
  assert.equal(await file(open2.latest.src), 'page 2')
  await add(id3, 3)
  assert.deepEqual([await file(open2.pinned.src, 'app.js'), await file(open2.latest.src, 'app.js'), await file(open2.choose.src, 'app.js')], ['script 1', 'script 2', 'script 2'])
  assert.deepEqual([await shown(pinned.url), await shown(latest.url), await shown(choose.url)], ['page 1', 'page 3', 'page 3'])
  assert.deepEqual(shares.listShares(1, id3).map((s) => [s.kind, s.version]), [['choose', 3], ['latest', 3], ['version', 1]])
  console.log('new version: next load shows it, an open page keeps its own files')

  // The first two kinds: the page as it was, `v` ignored, nothing about versions.
  for (const [url, page] of [[pinned.url, 'page 1'], [latest.url, 'page 3']]) {
    const plain = await frameOf(url)
    for (const v of ['1', '2', '99', 'x', '']) assert.equal((await frameOf(`${url}?v=${v}`)).text, plain.text, `${url}?v=${v}`)
    assert.equal(await shown(`${url}?v=2`), page)
    assert.equal(plain.res.headers.get('content-security-policy'), CSP)
    assert.ok(!/<script|<select|v\d|secret|agent|Latest/i.test(plain.text.replaceAll(plain.src, '')), plain.text)
  }
  assert.match((await frameOf(latest.url)).src, new RegExp(`^/a/r/s-${latest.token}\\.\\d+\\.[0-9a-f]{32}/$`))
  console.log('version and latest: ?v= does nothing, the page says nothing about versions')

  // Choose: any kept version by number, the latest for anything else.
  {
    const first = await frameOf(choose.url)
    const options = (text: string) => [...text.matchAll(/<option value="(\d*)"( selected)?>([^<]*)<\/option>/g)].map((m) => `${m[1]}|${m[3]}${m[2] ?? ''}`)
    assert.deepEqual(options(first.text), ['|Latest (v3) selected', '2|v2', '1|v1'])
    assert.ok(first.text.includes('User-made content') && !/secret|agent|created|\d{4}-\d\d/.test(first.text), 'numbers only')
    const script = /<script>([\s\S]*?)<\/script>/.exec(first.text)![1]
    assert.equal(first.text.match(/<script/g)!.length, 1)
    assert.equal(first.res.headers.get('content-security-policy'), CSP.replace('style-src', `script-src 'sha256-${createHash('sha256').update(script).digest('base64')}'; style-src`))
    const second = await frameOf(`${choose.url}?v=2`)
    assert.deepEqual(options(second.text), ['|Latest (v3)', '2|v2 selected', '1|v1'])
    assert.equal(await file(second.src, 'app.js'), 'script 2')
    assert.equal(await shown(`${choose.url}?v=1`), 'page 1')
    assert.equal(await shown(`${choose.url}?v=3`), 'page 3')
    const line = 'That version isn’t available. This is the latest.'
    for (const bad of ['99', '0', '-1', '02', '2.0', '1e0', 'x', '%3Cscript%3Ealert(1)', '9'.repeat(400)]) {
      const page = await frameOf(`${choose.url}?v=${bad}`)
      assert.ok(page.text.includes(line) && !page.text.includes('alert(1)'), bad)
      assert.equal(await file(page.src), 'page 3', bad)
    }
    for (const fine of ['', '?v=', '?v=1', '?w=2']) assert.ok(!(await frameOf(choose.url + fine)).text.includes(line), fine)
    const head2 = await req(`${choose.url}?v=2`, 'HEAD')
    assert.equal(head2.headers.get('content-length'), String(Buffer.byteLength(second.text)))
    console.log('choose: numbers only, ?v= checked, a missing one gives the latest and says so')
  }

  // The frame's own route: no way from a fixed or latest share to another version.
  {
    const one = (await frameOf(`${choose.url}?v=1`)).src
    const [, day, mac] = one.slice('/a/r/'.length, -1).split('.')
    for (const s of [pinned, latest]) assert.equal(await file(`/a/r/s-${s.token}.${day}.${mac}/`), 404)
    assert.equal(await file(`/a/r/s-${latest.token}/`), 404)
    assert.equal(await file(`/a/r/s-${choose.token}/`), 404)
    assert.equal(await file(`/a/r/s-${choose.token}.${Number(day) + 1}.${mac}/`), 404)
    // Once chosen, then no longer offered: closed, whatever the share became.
    shares.updateShare(1, true, id3, choose.token, { kind: 'latest' })
    assert.equal(await file(one), 404)
    assert.equal(await shown(`${choose.url}?v=1`), 'page 3')
    shares.updateShare(1, true, id3, choose.token, { kind: 'version', version: 2 })
    assert.equal(await file(one), 404)
    assert.equal(await shown(choose.url), 'page 2')
    shares.updateShare(1, true, id3, choose.token, { kind: 'choose' })
    assert.equal(await file(one), 'page 1')
    // A page open on the version a share is then fixed to goes on.
    const now3 = (await frameOf(latest.url)).src
    shares.updateShare(1, true, id3, latest.token, { kind: 'version', version: 3 })
    assert.equal(await file(now3, 'app.js'), 'script 3')
    assert.equal(await file(open2.latest.src), 404)
    shares.updateShare(1, true, id3, latest.token, { kind: 'latest' })
    console.log('frame route: other versions stay closed on fixed and latest shares, also after a change of kind')
  }

  // Days later: the version on show still loads, a replaced one of a latest share does not.
  {
    const old = (await frameOf(latest.url)).src
    const realNow = Date.now
    try {
      Date.now = () => realNow() + 5 * 86_400_000
      assert.equal(await file(old), 'page 3')
      await add(id3, 4)
      assert.equal(await file(old), 404)
      Date.now = () => realNow() + 86_400_000
      assert.equal(await file(old), 'page 3')
    } finally {
      Date.now = realNow
    }
    console.log('open pages: the current version always, a replaced one the day after at most')
  }

  // Rotating the epoch ends every address handed out; the links go on.
  {
    const before = (await frameOf(latest.url)).src
    store.rotateEpoch(1, id3)
    assert.equal(await file(before), 404)
    assert.equal(await shown(latest.url), 'page 4')
    console.log('rotateEpoch: open frames stop, the links go on')
  }

  // The current version set back: that is the one the links open at.
  store.updateArtifact(1, id3, { currentVersion: 2 })
  assert.equal(await shown(latest.url), 'page 2')
  assert.ok((await frameOf(choose.url)).text.includes('Latest (v2)'))
  store.updateArtifact(1, id3, { currentVersion: 4 })

  // An owner who is no admin any more publishes nothing new.
  process.env.ADMIN_GITHUB_IDS = '102'
  assert.deepEqual([(await req(latest.url)).status, (await req(choose.url)).status, await shown(pinned.url)], [404, 404, 'page 1'])
  process.env.ADMIN_GITHUB_IDS = '101,102'
  assert.equal(await shown(latest.url), 'page 4')
  console.log('owner no longer admin: latest and choose links stop, a fixed one stays')

  // Pruning keeps what a fixed share shows; the other kinds hold the current version only.
  {
    db.prepare("INSERT INTO user_limits (user_id, limit_id, value) VALUES (1, 'artifactVersions', 2)").run()
    const linked = await frameOf(`${choose.url}?v=2`)
    assert.equal(await file(linked.src), 'page 2')
    await add(id3, 5)
    assert.deepEqual(store.getArtifact(1, id3)!.versionList.map((v) => v.version), [5, 4, 1])
    assert.equal(await file(linked.src), 404, 'never another version’s files')
    const page = await frameOf(`${choose.url}?v=2`)
    assert.ok(page.text.includes('That version isn’t available'))
    assert.deepEqual([await file(page.src), await shown(pinned.url), await shown(latest.url)], ['page 5', 'page 1', 'page 5'])
    db.prepare('DELETE FROM user_limits').run()
    console.log('pruning: a fixed share’s version stays, a removed choice gives the latest')
  }

  // Hiding and showing: a hidden link is a removed one to visitors, and comes back as it was.
  {
    const mine = (await store.createArtifact(1, { title: 'Hide me', files: [{ path: 'index.html', text: 'page 1' }, { path: 'a.txt', text: 'extra' }], author: 'user' })).id
    const [v, l, c] = [shares.createShare(1, true, mine, { version: 1, expiresIn: null }), shares.createShare(1, true, mine, { kind: 'latest', expiresIn: 3600 }), shares.createShare(1, true, mine, { kind: 'choose', expiresIn: null })]
    const all = [v, l, c]
    const links = () => store.listArtifacts(1).find((a) => a.id === mine)!.links
    assert.deepEqual(links(), { live: 3, hidden: 0 })
    const same404 = async (path: string, method = 'GET') => {
      const strip = async (r: Response) => [r.status, Object.fromEntries([...r.headers].filter(([k]) => k !== 'date')), await r.text()].map((x) => JSON.stringify(x).replace(/s-[A-Za-z0-9_-]{32}/g, 's-…'))
      assert.deepEqual(await strip(await req(path, method)), await strip(await req(path.replace(/(\/a\/(?:s\/|r\/s-))[A-Za-z0-9_-]{32}/, `$1${'n'.repeat(32)}`), method)))
    }
    const open = await Promise.all(all.map((s) => frameOf(s.url)))
    // A browser asks about its copies every time: one of a hidden link's is answered 404, not "still the same".
    const tags = await Promise.all(open.map(async (o) => {
      const r = await req(new URL('a.txt', base + o.src).pathname)
      assert.match(r.headers.get('cache-control')!, /no-cache/)
      return r.headers.get('etag')!
    }))
    const again = (i: number) => fetch(new URL('a.txt', base + open[i].src), { headers: { 'If-None-Match': tags[i] } }).then((r) => r.status)
    assert.deepEqual(await Promise.all([0, 1, 2].map(again)), [304, 304, 304])

    // Whose it is, and who may.
    assert.throws(() => shares.hideShares(2, true, mine, true), status(404))
    assert.throws(() => shares.hideShares(1, true, mine, true, OLD.token), status(404))
    assert.deepEqual(links(), { live: 3, hidden: 0 })
    assert.ok(shares.hideShares(1, false, mine, true).every((s) => s.hidden), 'an owner who is no admin may hide')
    for (const [i, s] of all.entries()) {
      for (const method of ['GET', 'HEAD']) await same404(s.url, method)
      await same404(`${s.url}?v=1`)
      await same404(open[i].src)
      assert.equal(await again(i), 404)
      await same404(new URL('a.txt', base + open[i].src).pathname)
    }
    assert.deepEqual(links(), { live: 0, hidden: 3 })
    assert.throws(() => shares.hideShares(1, false, mine, false), status(403))
    assert.throws(() => shares.hideShares(1, false, mine, false, v.token), status(403))
    assert.throws(() => shares.hideShares(2, true, mine, false), status(404))
    console.log('hidden: page and files are the same 404 as for no link at all, open pages too; owners hide, admins show')

    // A new one reveals nothing; one at a time; changing the kind of a hidden one leaves it hidden.
    const extra = shares.createShare(1, true, mine, { version: 1, expiresIn: null })
    assert.equal(await shown(extra.url), 'page 1')
    for (const s of all) assert.equal((await req(s.url)).status, 404)
    assert.deepEqual(links(), { live: 1, hidden: 3 })
    shares.deleteShare(1, mine, extra.token)
    assert.equal(shares.updateShare(1, true, mine, c.token, { kind: 'latest' }).hidden, true)
    assert.equal((await req(c.url)).status, 404)
    shares.updateShare(1, true, mine, c.token, { kind: 'choose' })

    // New versions meanwhile: the fixed one is kept, the others open at the newest.
    db.prepare("INSERT INTO user_limits (user_id, limit_id, value) VALUES (1, 'artifactVersions', 2)").run()
    for (const n of [2, 3, 4]) await add(mine, n)
    db.prepare('DELETE FROM user_limits').run()
    assert.deepEqual(store.getArtifact(1, mine)!.versionList.map((x) => x.version), [4, 3, 1])
    const one = shares.hideShares(1, true, mine, false, v.token)
    assert.deepEqual(one.map((s) => [s.token, s.hidden]).sort(), [[v.token, false], [l.token, true], [c.token, true]].sort())
    assert.deepEqual([await shown(v.url), (await req(l.url)).status], ['page 1', 404])
    const back = shares.hideShares(1, true, mine, false)
    assert.deepEqual(back.map((s) => [s.token, s.kind, s.createdAt, s.expiresAt, s.url]).sort(), all.map((s) => [s.token, s.kind, s.createdAt, s.expiresAt, s.url]).sort())
    assert.deepEqual([await shown(v.url), await shown(l.url), await shown(c.url), await file(open[0].src)], ['page 1', 'page 4', 'page 4', 'page 1'])
    console.log('shown again: the same addresses, kinds and expiry; a hidden fixed link kept its version, a new link revealed none')

    // Time goes on while hidden.
    shares.hideShares(1, true, mine, true)
    db.prepare('UPDATE artifact_hidden_shares SET expires_at = ? WHERE token = ?').run(Date.now() - 1, l.token)
    assert.deepEqual(links(), { live: 0, hidden: 2 })
    assert.throws(() => shares.hideShares(1, true, mine, false, l.token), status(404))
    assert.equal(shares.hideShares(1, true, mine, false).length, 2)
    assert.equal((await req(l.url)).status, 404)
    console.log('expired while hidden: it never comes back')

    // A release from before hiding reads artifact_shares only: hidden links are not in it.
    shares.hideShares(1, true, mine, true)
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM artifact_shares WHERE artifact_id = ?').get(mine) as { n: number }).n, 0)
    // …and may prune the version of one: it can't be shown then, the others can.
    db.prepare('DELETE FROM artifact_versions WHERE artifact_id = ? AND version = 1').run(mine)
    assert.throws(() => shares.hideShares(1, true, mine, false, v.token), status(409))
    assert.deepEqual(shares.hideShares(1, true, mine, false).map((s) => [s.token, s.hidden]).sort(), [[c.token, false], [v.token, true]].sort())
    // The badge doesn't count links that don't work: these follow the versions, and take an admin.
    process.env.ADMIN_GITHUB_IDS = '102'
    assert.deepEqual(links(), { live: 0, hidden: 1 })
    process.env.ADMIN_GITHUB_IDS = '101,102'
    shares.deleteShare(1, mine, v.token)
    assert.deepEqual(links(), { live: 1, hidden: 0 })
    shares.hideShares(1, true, mine, true)
    await store.deleteArtifact(1, mine)
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM artifact_hidden_shares').get() as { n: number }).n, 0)
    // The database from before still has its links, and they show.
    assert.equal((await req(`/a/s/${OLD.token}`)).status, 200)
    console.log('rollback, removal, deletion and the old database')
  }

  // Expiry, removal and deleting the artifact, on every kind.
  {
    for (const s of [pinned, latest, choose]) {
      const { src } = await frameOf(s.url)
      db.prepare('UPDATE artifact_shares SET expires_at = ? WHERE token = ?').run(Date.now() - 1, s.token)
      assert.deepEqual([(await req(s.url)).status, await file(src)], [404, 404])
      assert.throws(() => shares.updateShare(1, true, id3, s.token, { kind: 'latest' }), status(404))
      db.prepare('UPDATE artifact_shares SET expires_at = NULL WHERE token = ?').run(s.token)
      assert.equal(typeof (await file(src)), 'string')
    }
    const { src } = await frameOf(latest.url)
    shares.deleteShare(1, id3, latest.token)
    assert.deepEqual([(await req(latest.url)).status, await file(src)], [404, 404])
    const rest = await Promise.all([pinned, choose].map((s) => frameOf(s.url)))
    await store.deleteArtifact(1, id3)
    for (const [i, s] of [pinned, choose].entries()) assert.deepEqual([(await req(s.url)).status, await file(rest[i].src)], [404, 404])
    console.log('expired, removed, artifact deleted: page and files 404 at once')
  }
} finally {
  if (server) await new Promise<void>((resolve) => server!.close(() => resolve()))
  rmSync(dir, { recursive: true, force: true })
}
