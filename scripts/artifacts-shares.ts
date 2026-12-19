// Checks public artifact shares (server/artifactShares.ts): create/list/delete and the /a/s/
// page on an in-process HTTP server. `node scripts/artifacts-shares.ts`. Exits 1 on any failure.

import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'artifacts-shares-'))
process.env.DATA_DIR = dir
process.env.SESSION_SECRET = 'test-secret'

const CSP =
  "default-src 'none'; style-src 'unsafe-inline'; frame-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

let server: Server | null = null

try {
  const { ARTIFACT_SANDBOX } = await import('../src/data/artifacts.ts')
  const { HttpError } = await import('../server/http.ts')
  const { database } = await import('../server/db.ts')
  const store = await import('../server/artifactStore.ts')
  const shares = await import('../server/artifactShares.ts')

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
    if (!(await shares.handleArtifactShare(req, res, path))) res.writeHead(404).end('unhandled')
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
} finally {
  if (server) await new Promise<void>((resolve) => server!.close(() => resolve()))
  rmSync(dir, { recursive: true, force: true })
}
