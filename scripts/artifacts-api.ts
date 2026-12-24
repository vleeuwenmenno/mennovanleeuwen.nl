// Checks the artifacts HTTP API (server/artifactApi.ts): `node scripts/artifacts-api.ts`.
// Runs an in-process server against a temporary DATA_DIR. Exits 1 on any failure.

import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { User } from '../server/auth.ts'

const dir = mkdtempSync(join(tmpdir(), 'artifacts-api-'))
process.env.DATA_DIR = dir
process.env.SESSION_SECRET = 'test-secret'

const { handleArtifactsApi } = await import('../server/artifactApi.ts')
const { HttpError } = await import('../server/http.ts')

const fakeUser = (id: number) =>
  ({ id, githubId: null, login: `u${id}`, name: null, avatar: null, githubToken: '', githubScopes: [], admin: id === 1 }) as unknown as User

const server = createServer((req, res) => {
  void (async () => {
    try {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`)
      const id = Number(req.headers['x-test-user'] ?? 1)
      if (!(await handleArtifactsApi(req, res, url, req.method!, fakeUser(id)))) {
        res.writeHead(404, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'Not found' }))
      }
    } catch (e) {
      if (e instanceof HttpError) {
        res.writeHead(e.status, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: e.message }))
      } else {
        res.writeHead(500, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: e instanceof Error ? e.message : String(e) }))
      }
    }
  })()
})

try {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const base = `http://127.0.0.1:${address.port}`

  async function call(method: string, path: string, body?: unknown, user: 1 | 2 = 1) {
    const headers: Record<string, string> = { 'x-test-user': String(user) }
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    const res = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
    const bytes = Buffer.from(await res.arrayBuffer())
    const type = res.headers.get('content-type') ?? ''
    const parsed = type.startsWith('application/json') ? JSON.parse(bytes.toString('utf8')) : null
    return { status: res.status, headers: res.headers, bytes, body: parsed }
  }

  // Create, list, get, rename.
  const created = await call('POST', '/api/artifacts', {
    title: 'My page',
    icon: '🌟',
    note: 'first',
    files: [
      { path: 'index.html', text: '<h1>Hello</h1>' },
      { path: 'app.js', text: 'console.log(1)' },
      { path: 'old.txt', text: 'bye' },
    ],
  })
  assert.equal(created.status, 200, JSON.stringify(created.body))
  const id = created.body.id as string
  assert.match(id, /^[0-9a-f]{16}$/)
  assert.equal(created.body.title, 'My page')
  assert.equal(created.body.icon, '🌟')
  assert.equal(created.body.currentVersion, 1)
  assert.equal(created.body.versions, 1)
  assert.equal(created.body.network, false)
  assert.equal(created.body.versionList.length, 1)
  assert.equal(created.body.versionList[0].author, 'user')
  assert.ok(created.body.bytes > 0)
  console.log('create: id, version 1, author user')

  const listed = await call('GET', '/api/artifacts')
  assert.equal(listed.status, 200)
  assert.equal(listed.body.artifacts.length, 1)
  assert.equal(listed.body.artifacts[0].id, id)
  assert.equal(listed.body.usage.artifacts, 1)
  assert.equal(listed.body.usage.limit, 2048 * 1024 * 1024)
  assert.ok(listed.body.usage.bytes > 0)
  console.log('list: artifact and usage')

  const got = await call('GET', `/api/artifacts/${id}`)
  assert.equal(got.status, 200)
  assert.equal(got.body.id, id)
  assert.equal(got.body.versionList[0].version, 1)
  console.log('get: detail')

  const renamed = await call('PATCH', `/api/artifacts/${id}`, { title: 'Renamed', icon: null })
  assert.equal(renamed.status, 200)
  assert.equal(renamed.body.title, 'Renamed')
  assert.equal(renamed.body.icon, null)
  console.log('rename: PATCH title and icon')

  // Kind and icon over HTTP, and the icon picture: the owner only, sandboxed.
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
  const g = await call('POST', '/api/artifacts', { title: 'G', kind: 'game', icon: 'icon.svg', files: [{ path: 'index.html', text: 'x' }, { path: 'icon.svg', text: svg }] })
  assert.equal(g.status, 200, JSON.stringify(g.body))
  assert.equal(g.body.kind, 'game')
  const picture = await call('GET', g.body.iconUrl)
  assert.equal(picture.status, 200)
  assert.equal(picture.headers.get('content-type'), 'image/svg+xml')
  assert.match(picture.headers.get('content-security-policy')!, /^sandbox; default-src 'none'/)
  assert.equal(picture.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(picture.bytes.toString(), svg)
  assert.equal((await call('GET', g.body.iconUrl, undefined, 2)).status, 404)
  for (const bad of [{ icon: 'nope.svg' }, { icon: 'words' }, { kind: 'toy' }]) assert.equal((await call('PATCH', `/api/artifacts/${g.body.id}`, bad)).status, 400, JSON.stringify(bad))
  assert.equal((await call('PATCH', `/api/artifacts/${g.body.id}`, { kind: 'normal' }, 2)).status, 404)
  const plain = await call('PATCH', `/api/artifacts/${g.body.id}`, { kind: 'normal', icon: '🎲' })
  assert.deepEqual([plain.body.kind, plain.body.iconUrl, plain.body.versions], ['normal', null, 1])
  assert.equal((await call('GET', `/api/artifacts/${g.body.id}/icon`)).status, 404)
  assert.equal((await call('DELETE', `/api/artifacts/${g.body.id}`)).status, 200)
  console.log('kind and icon: PATCH, owner-only sandboxed picture, bad values refused')

  // New version over the base, with one file removed; then pin version 1.
  const v2 = await call('POST', `/api/artifacts/${id}/versions`, {
    files: [
      { path: 'index.html', text: '<h1>V2</h1>' },
      { path: 'style.css', text: 'body{}' },
      { path: 'icon.bin', base64: 'AAEC/w==' },
    ],
    remove: ['old.txt'],
    note: 'v2',
  })
  assert.equal(v2.status, 200, JSON.stringify(v2.body))
  assert.equal(v2.body.currentVersion, 2)
  assert.equal(v2.body.versions, 2)
  assert.deepEqual(
    v2.body.versionList.map((v: { version: number }) => v.version),
    [2, 1],
  )
  assert.equal(v2.body.versionList[1].author, 'user')
  console.log('new version: files over base, remove, newest first')

  const pinned = await call('PATCH', `/api/artifacts/${id}/versions/1`, { pinned: true })
  assert.equal(pinned.status, 200)
  assert.equal(pinned.body.versionList.find((v: { version: number }) => v.version === 1).pinned, true)
  console.log('pin: version 1 pinned')

  const files = await call('GET', `/api/artifacts/${id}/versions/2/files`)
  assert.equal(files.status, 200)
  assert.deepEqual(
    files.body.files.map((f: { path: string }) => f.path),
    ['app.js', 'icon.bin', 'index.html', 'style.css'],
  )
  for (const f of files.body.files as { size: number; hash: string }[]) {
    assert.equal(typeof f.size, 'number')
    assert.match(f.hash, /^[0-9a-f]{64}$/)
  }
  console.log('files: sorted, old.txt removed')

  // Raw file bytes and headers.
  const raw = await call('GET', `/api/artifacts/${id}/versions/2/raw?path=index.html`)
  assert.equal(raw.status, 200)
  assert.equal(raw.bytes.toString('utf8'), '<h1>V2</h1>')
  assert.equal(raw.headers.get('content-type'), 'application/octet-stream')
  assert.equal(raw.headers.get('content-disposition'), 'attachment')
  assert.equal(raw.headers.get('cache-control'), 'no-store')
  assert.equal(raw.headers.get('content-length'), String(raw.bytes.length))
  assert.match(raw.headers.get('content-security-policy') ?? '', /sandbox/)
  const rawBin = await call('GET', `/api/artifacts/${id}/versions/2/raw?path=icon.bin`)
  assert.equal(rawBin.status, 200)
  assert.deepEqual(rawBin.bytes, Buffer.from([0, 1, 2, 255]))
  assert.equal((await call('GET', `/api/artifacts/${id}/versions/2/raw`)).status, 400)
  assert.equal((await call('GET', `/api/artifacts/${id}/versions/2/raw?path=nope.txt`)).status, 404)
  console.log('raw: bytes, headers, base64, missing path 400, unknown file 404')

  // Render URLs and rotation.
  const r2 = await call('POST', `/api/artifacts/${id}/render`, {})
  assert.equal(r2.status, 200)
  assert.equal(r2.body.version, 2)
  assert.match(r2.body.url, new RegExp(`^/a/r/${id}\\.2\\.[0-9a-f]{32}/$`))
  const r1 = await call('POST', `/api/artifacts/${id}/render`, { version: 1 })
  assert.equal(r1.status, 200)
  assert.equal(r1.body.version, 1)
  assert.match(r1.body.url, new RegExp(`^/a/r/${id}\\.1\\.[0-9a-f]{32}/$`))
  console.log('render: URL for current and chosen version')

  const rotated = await call('POST', `/api/artifacts/${id}/rotate`)
  assert.equal(rotated.status, 200)
  assert.deepEqual(rotated.body, { ok: true })
  const r2b = await call('POST', `/api/artifacts/${id}/render`, { version: 2 })
  assert.equal(r2b.status, 200)
  assert.equal(r2b.body.version, 2)
  assert.notEqual(r2b.body.url, r2.body.url)
  assert.match(r2b.body.url, new RegExp(`^/a/r/${id}\\.2\\.[0-9a-f]{32}/$`))
  console.log('rotate: same version gets a different URL')

  // Wrong field types answer 400 Bad request.
  const badBodies: [string, string, unknown][] = [
    ['POST', '/api/artifacts', { title: 5, files: [] }],
    ['POST', '/api/artifacts', { title: 'x', files: 'no' }],
    ['POST', '/api/artifacts', { title: 'x', files: [null] }],
    ['POST', '/api/artifacts', { title: 'x', files: [{ path: 'index.html' }] }],
    ['POST', '/api/artifacts', { title: 'x', icon: 5, files: [] }],
    ['POST', '/api/artifacts', { title: 'x', note: 5, files: [] }],
    ['POST', '/api/artifacts', []],
    ['PATCH', `/api/artifacts/${id}`, { title: 5 }],
    ['PATCH', `/api/artifacts/${id}`, { icon: 5 }],
    ['PATCH', `/api/artifacts/${id}`, { network: 'yes' }],
    ['PATCH', `/api/artifacts/${id}`, { currentVersion: 1.5 }],
    ['POST', `/api/artifacts/${id}/versions`, { base: 'x' }],
    ['POST', `/api/artifacts/${id}/versions`, { remove: [1] }],
    ['POST', `/api/artifacts/${id}/versions`, { note: 5 }],
    ['POST', `/api/artifacts/${id}/versions`, { files: 'no' }],
    ['PATCH', `/api/artifacts/${id}/versions/2`, { pinned: 'yes' }],
    ['POST', `/api/artifacts/${id}/render`, { version: 'x' }],
    ['POST', `/api/artifacts/${id}/shares`, { expiresIn: 0 }],
    ['POST', `/api/artifacts/${id}/shares`, { expiresIn: -5 }],
    ['POST', `/api/artifacts/${id}/shares`, { expiresIn: 'x' }],
    ['POST', `/api/artifacts/${id}/shares`, { version: 'x', expiresIn: null }],
  ]
  for (const [method, path, body] of badBodies) {
    const r = await call(method, path, body)
    assert.equal(r.status, 400, `${method} ${path} ${JSON.stringify(body)}`)
    assert.equal(r.body.error, 'Bad request', `${method} ${path}`)
  }
  console.log(`bad types: ${badBodies.length} cases answer 400 Bad request`)

  // Unknown subpaths and bad version numbers answer 404.
  const missing: [string, string][] = [
    ['GET', `/api/artifacts/${id}/nope`],
    ['GET', '/api/artifacts/not-an-id'],
    ['GET', '/api/artifacts/0123456789abcdef0'],
    ['GET', `/api/artifacts/${id}/versions/0/files`],
    ['GET', `/api/artifacts/${id}/versions/01/files`],
    ['PATCH', `/api/artifacts/${id}/versions/0`],
    ['POST', `/api/artifacts/${id}/versions/01`],
    ['GET', `/api/artifacts/${id}/versions/2/raw/extra`],
  ]
  for (const [method, path] of missing) {
    assert.equal((await call(method, path)).status, 404, `${method} ${path}`)
  }
  assert.equal((await call('POST', `/api/artifacts/${id}/render`, { version: 99 })).status, 404)
  console.log(`unknown paths: ${missing.length} cases and unknown version answer 404`)

  // Wrong methods on known paths answer 405.
  const wrong: [string, string][] = [
    ['PUT', '/api/artifacts'],
    ['DELETE', '/api/artifacts'],
    ['POST', `/api/artifacts/${id}`],
    ['GET', `/api/artifacts/${id}/versions`],
    ['POST', `/api/artifacts/${id}/versions/2`],
    ['POST', `/api/artifacts/${id}/versions/2/files`],
    ['POST', `/api/artifacts/${id}/versions/2/raw?path=index.html`],
    ['GET', `/api/artifacts/${id}/render`],
    ['GET', `/api/artifacts/${id}/rotate`],
    ['DELETE', `/api/artifacts/${id}/shares`],
    ['PUT', `/api/artifacts/${id}/shares/token123`],
  ]
  for (const [method, path] of wrong) {
    const r = await call(method, path)
    assert.equal(r.status, 405, `${method} ${path}`)
    assert.equal(r.body.error, 'Method not allowed', `${method} ${path}`)
  }
  console.log(`wrong method: ${wrong.length} cases answer 405 Method not allowed`)

  // Another user gets 404 on every route, and sees none of user 1's artifacts.
  const other: [string, string, unknown?][] = [
    ['GET', `/api/artifacts/${id}`],
    ['PATCH', `/api/artifacts/${id}`, { title: 'hijack' }],
    ['DELETE', `/api/artifacts/${id}`],
    ['POST', `/api/artifacts/${id}/versions`, { files: [{ path: 'index.html', text: 'x' }] }],
    ['PATCH', `/api/artifacts/${id}/versions/2`, { pinned: true }],
    ['GET', `/api/artifacts/${id}/versions/2/files`],
    ['GET', `/api/artifacts/${id}/versions/2/raw?path=index.html`],
    ['POST', `/api/artifacts/${id}/render`, {}],
    ['POST', `/api/artifacts/${id}/rotate`],
    ['GET', `/api/artifacts/${id}/shares`],
    ['POST', `/api/artifacts/${id}/shares`, { expiresIn: null }],
    ['DELETE', `/api/artifacts/${id}/shares/token123`],
  ]
  for (const [method, path, body] of other) {
    assert.equal((await call(method, path, body, 2)).status, 404, `${method} ${path}`)
  }
  const list2 = await call('GET', '/api/artifacts', undefined, 2)
  assert.equal(list2.status, 200)
  assert.equal(list2.body.artifacts.length, 0)
  console.log(`other user: ${other.length} routes answer 404, list empty`)

  // Shares: skipped while server/artifactShares.ts is still a stub.
  const shares = await call('GET', `/api/artifacts/${id}/shares`)
  if (shares.status === 500 && /not implemented/.test(String(shares.body?.error ?? ''))) {
    console.log('shares: skipped (stub)')
  } else {
    assert.equal(shares.status, 200)
    assert.ok(Array.isArray(shares.body.shares))
    const made = await call('POST', `/api/artifacts/${id}/shares`, { version: 1, expiresIn: null })
    if (made.status === 500 && /not implemented/.test(String(made.body?.error ?? ''))) {
      console.log('shares: skipped (stub)')
    } else {
      assert.equal(made.status, 200, JSON.stringify(made.body))
      assert.equal(typeof made.body.token, 'string')
      const after = await call('GET', `/api/artifacts/${id}/shares`)
      assert.ok(after.body.shares.some((s: { token: string }) => s.token === made.body.token))
      const one = `/api/artifacts/${id}/shares/${made.body.token}`
      for (const kind of ['latest', 'choose']) {
        const to = await call('PATCH', one, { kind })
        assert.deepEqual([to.status, to.body.kind, to.body.url], [200, kind, made.body.url])
      }
      for (const bad of [{}, { kind: 'all' }, { kind: true }, { kind: 'version' }, { kind: 'version', version: '1' }, { kind: 'latest', version: 1 }]) assert.equal((await call('PATCH', one, bad)).status, 400, JSON.stringify(bad))
      for (const bad of [{ kind: 'all' }, { kind: 1 }, { kind: 'latest', version: 1 }]) assert.equal((await call('POST', `/api/artifacts/${id}/shares`, { ...bad, expiresIn: null })).status, 400, JSON.stringify(bad))
      assert.equal((await call('PATCH', one, { kind: 'latest' }, 2)).status, 404)
      assert.deepEqual((await call('PATCH', one, { kind: 'version', version: 1 })).body.kind, 'version')
      const gone = await call('DELETE', one)
      assert.equal(gone.status, 200)
      assert.deepEqual(gone.body, { ok: true })
      console.log('shares: create, list, change kind, delete')
    }
  }

  // Delete, then 404 and an empty list.
  const removed = await call('DELETE', `/api/artifacts/${id}`)
  assert.equal(removed.status, 200)
  assert.deepEqual(removed.body, { ok: true })
  assert.equal((await call('GET', `/api/artifacts/${id}`)).status, 404)
  const afterList = await call('GET', '/api/artifacts')
  assert.equal(afterList.body.artifacts.length, 0)
  assert.equal(afterList.body.usage.artifacts, 0)
  console.log('delete: gone, 404 afterwards, list empty')
} finally {
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
  rmSync(dir, { recursive: true, force: true })
}
