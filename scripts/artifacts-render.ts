// Checks the render route (server/artifactRender.ts): file serving, sandbox headers on every
// response, tokens, path safety, ranges, conditional and HEAD requests, and method handling.
//
//   node scripts/artifacts-render.ts
//
// Exits 1 on any failure.

import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, request as httpRequest } from 'node:http'
import type { IncomingHttpHeaders } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const scratch = mkdtempSync(join(tmpdir(), 'artifacts-render-'))
process.env.DATA_DIR = scratch
process.env.SESSION_SECRET = 'test-secret'
delete process.env.PUBLIC_URL

const { checkArtifactsConfig, handleArtifactHost, handleArtifactRender, onArtifactsHost } = await import('../server/artifactRender.ts')
const { artifactsOrigin } = await import('../server/artifactHeaders.ts')
const { createArtifact, renderInfo, rotateEpoch } = await import('../server/artifactStore.ts')
const { renderToken } = await import('../server/artifactTokens.ts')

const server = createServer((req, res) => {
  const path = new URL(req.url!, 'http://x').pathname
  void (async () => {
    if (await handleArtifactHost(req, res, path)) return
    if (await handleArtifactRender(req, res, path)) return
    res.writeHead(418).end()
  })().catch((err) => {
    res.writeHead(500).end(String(err))
  })
})

try {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert(address && typeof address === 'object')
  const port = address.port
  const base = `http://127.0.0.1:${port}`

  const artifactA = await createArtifact(1, {
    title: 'A',
    author: 'user',
    files: [
      { path: 'index.html', text: '<!doctype html><title>A</title><p>hello A</p>' },
      { path: 'js/app.js', text: 'console.log("a")\n' },
      { path: 'sub/index.html', text: '<p>sub index</p>' },
      { path: 'a b.txt', text: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ' },
    ],
  })
  const artifactB = await createArtifact(1, {
    title: 'B',
    author: 'user',
    files: [
      { path: 'index.html', text: '<p>hello B</p>' },
      { path: 'only-b.txt', text: 'only in B' },
    ],
  })
  const versionA = artifactA.currentVersion
  const tokenA = renderToken(artifactA.id, versionA, renderInfo(artifactA.id)!.epoch)
  const tokenB = renderToken(artifactB.id, artifactB.currentVersion, renderInfo(artifactB.id)!.epoch)

  const checkHeaders = (headers: Headers | IncomingHttpHeaders, label: string) => {
    const csp = typeof headers === 'object' && 'get' in headers ? headers.get('content-security-policy') : headers['content-security-policy']
    assert.ok((csp ?? '').startsWith('sandbox '), `CSP missing on ${label}: ${csp}`)
    const cookie = typeof headers === 'object' && 'get' in headers ? headers.get('set-cookie') : headers['set-cookie']
    assert.equal(cookie ?? null, null, `Set-Cookie on ${label}`)
  }

  const get = async (path: string, init: RequestInit = {}) => {
    const res = await fetch(base + path, { redirect: 'manual', ...init })
    checkHeaders(res.headers, `${init.method ?? 'GET'} ${path}`)
    return res
  }

  const rawRequest = (path: string, method = 'GET', headers: Record<string, string> = {}) =>
    new Promise<{ status: number; headers: IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
      const req = httpRequest({ host: '127.0.0.1', port, path, method, headers }, (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk) => chunks.push(chunk))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }))
      })
      req.on('error', reject)
      req.end()
    })

  // Normal files and content types
  {
    const res = await get(`/a/r/${tokenA}/`)
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('content-type'), 'text/html; charset=utf-8')
    assert.match(await res.text(), /hello A/)
    console.log('index: 200 text/html with body')
  }
  {
    const res = await get(`/a/r/${tokenA}/js/app.js`)
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('content-type'), 'text/javascript; charset=utf-8')
    assert.equal(await res.text(), 'console.log("a")\n')
    console.log('nested js: JS content type')
  }
  {
    const res = await get(`/a/r/${tokenA}/sub/`)
    assert.equal(res.status, 200)
    assert.equal(await res.text(), '<p>sub index</p>')
    console.log('folder slash: serves sub/index.html')
  }
  {
    const res = await get(`/a/r/${tokenA}/a%20b.txt`)
    assert.equal(res.status, 200)
    assert.equal(await res.text(), 'ABCDEFGHIJKLMNOPQRSTUVWXYZ')
    console.log('encoded space: serves a b.txt')
  }

  // Missing file and token checks
  {
    const res = await get(`/a/r/${tokenA}/missing.txt`)
    assert.equal(res.status, 404)
    assert.equal(await res.text(), 'Not found\n')
    const bad = await get('/a/r/not-a-token/index.html')
    assert.equal(bad.status, 404)
    const [id, version, mac] = tokenA.split('.')
    const tampered = `${id}.${version}.${(mac[0] === '0' ? '1' : '0') + mac.slice(1)}`
    const tamperedRes = await get(`/a/r/${tampered}/index.html`)
    assert.equal(tamperedRes.status, 404)
    console.log('missing/bad/tampered: 404')
  }

  // Tokens are scoped to their own artifact
  {
    const cross = await get(`/a/r/${tokenA}/only-b.txt`)
    assert.equal(cross.status, 404)
    const own = await get(`/a/r/${tokenB}/only-b.txt`)
    assert.equal(own.status, 200)
    assert.equal(await own.text(), 'only in B')
    console.log('artifact scoping: ok')
  }

  // Share addresses: only the two forms, and nothing for a share that isn't there
  {
    const token = 'x'.repeat(32)
    for (const bad of [`s-${token}`, `s-${token}.20000.${'0'.repeat(32)}`, `s-${token}.1.${'0'.repeat(32)}`, `s-${token}.20000`, `s-${token}.${'0'.repeat(32)}`, `s-${token}.20000.${'0'.repeat(32)}.1`]) assert.equal((await get(`/a/r/${bad}/index.html`)).status, 404, bad)
    console.log('share addresses: unknown and malformed 404')
  }

  // Epoch rotation invalidates old tokens
  let tokenA2: string
  {
    rotateEpoch(1, artifactA.id)
    const old = await get(`/a/r/${tokenA}/index.html`)
    assert.equal(old.status, 404)
    tokenA2 = renderToken(artifactA.id, versionA, renderInfo(artifactA.id)!.epoch)
    assert.notEqual(tokenA2, tokenA)
    console.log('rotateEpoch: old token 404')
  }

  // Missing trailing slash redirects
  {
    const res = await get(`/a/r/${tokenA2}`)
    assert.equal(res.status, 301)
    assert.equal(res.headers.get('location'), `/a/r/${tokenA2}/`)
    console.log('/a/r/<t>: 301 to trailing slash')
  }

  // Unsafe paths
  for (const badPath of ['%2e%2e/x', '..%2Fx', 'a%2Fb', '%ZZ']) {
    const res = await rawRequest(`/a/r/${tokenA2}/${badPath}`)
    checkHeaders(res.headers, badPath)
    assert.equal(res.status, 404, badPath)
  }
  console.log('unsafe paths: all 404')

  // Ranges, ETag and HEAD
  const dataPath = `/a/r/${tokenA2}/a%20b.txt`
  let etag: string
  {
    const res = await get(dataPath, { headers: { Range: 'bytes=0-3' } })
    assert.equal(res.status, 206)
    assert.equal(res.headers.get('content-range'), 'bytes 0-3/26')
    assert.equal(res.headers.get('content-length'), '4')
    assert.equal(await res.text(), 'ABCD')

    const open = await get(dataPath, { headers: { Range: 'bytes=24-' } })
    assert.equal(open.status, 206)
    assert.equal(open.headers.get('content-range'), 'bytes 24-25/26')
    assert.equal(await open.text(), 'YZ')

    const suffix = await get(dataPath, { headers: { Range: 'bytes=-4' } })
    assert.equal(suffix.status, 206)
    assert.equal(suffix.headers.get('content-range'), 'bytes 22-25/26')
    assert.equal(await suffix.text(), 'WXYZ')

    const unsatisfiable = await get(dataPath, { headers: { Range: 'bytes=100000-' } })
    assert.equal(unsatisfiable.status, 416)
    assert.equal(unsatisfiable.headers.get('content-range'), 'bytes */26')

    const multi = await get(dataPath, { headers: { Range: 'bytes=0-1,4-5' } })
    assert.equal(multi.status, 200)
    assert.equal(await multi.text(), 'ABCDEFGHIJKLMNOPQRSTUVWXYZ')

    const full = await get(dataPath)
    assert.equal(full.status, 200)
    etag = full.headers.get('etag') ?? ''
    assert.match(etag, /^"[0-9a-f]{64}"$/)

    const notModified = await get(dataPath, { headers: { 'If-None-Match': etag } })
    assert.equal(notModified.status, 304)
    assert.equal(await notModified.text(), '')
    console.log('ranges, ETag and 304: ok')
  }
  {
    const res = await get(dataPath, { method: 'HEAD' })
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('content-length'), '26')
    assert.equal(await res.text(), '')
    console.log('HEAD: headers only')
  }
  {
    const res = await get(dataPath, { method: 'POST' })
    assert.equal(res.status, 405)
    assert.equal(res.headers.get('allow'), 'GET, HEAD')
    console.log('POST: 405 with Allow')
  }

  // A bad Host header that renderHeaders refuses gets the minimal sandboxed 400
  {
    const res = await rawRequest(`/a/r/${tokenA2}/index.html`, 'GET', { Host: 'evil;host' })
    assert.equal(res.status, 400)
    assert.equal(res.body.toString(), 'Bad request\n')
    assert.equal(res.headers['content-type'], 'text/plain')
    assert.equal(res.headers['content-security-policy'], "sandbox; default-src 'none'")
    assert.equal(res.headers['x-content-type-options'], 'nosniff')
    assert.equal(res.headers['set-cookie'], undefined)
    assert.equal(res.headers['permissions-policy'], undefined)
    console.log('bad Host: 400 minimal sandbox CSP')
  }

  // Paths outside /a/r/ are not handled
  {
    const res = await fetch(`${base}/elsewhere`, { redirect: 'manual' })
    assert.equal(res.status, 418)
    console.log('other path: handler returns false')
  }

  // A separate artifacts host: only /a/r/… is served there, nothing on the main host, and the
  // frame may be embedded only by the main site (PUBLIC_URL).
  {
    process.env.ARTIFACTS_ORIGIN = 'http://art.test'
    process.env.PUBLIC_URL = 'http://main.test'
    const minimalCsp = "sandbox; default-src 'none'"

    const art = await rawRequest(`/a/r/${tokenA2}/`, 'GET', { Host: 'art.test' })
    assert.equal(art.status, 200)
    assert.match(art.body.toString(), /hello A/)
    const artCsp = String(art.headers['content-security-policy'])
    assert.ok(artCsp.startsWith('sandbox '), artCsp)
    assert.ok(artCsp.includes(`http://art.test/a/r/${tokenA2}/`), artCsp)
    assert.ok(artCsp.includes(`frame-ancestors http://main.test`), artCsp)
    assert.equal(art.headers['set-cookie'], undefined)

    const upper = await rawRequest(`/a/r/${tokenA2}/`, 'GET', { Host: 'ART.TEST' })
    assert.equal(upper.status, 200)
    assert.ok(String(upper.headers['content-security-policy']).includes(`frame-ancestors http://main.test`))

    for (const path of ['/api/me', '/', '/a/s/x']) {
      const res = await rawRequest(path, 'GET', { Host: 'art.test' })
      assert.equal(res.status, 404, path)
      assert.equal(res.body.toString(), 'Not found\n', path)
      assert.equal(res.headers['content-type'], 'text/plain', path)
      assert.equal(res.headers['content-security-policy'], minimalCsp, path)
      assert.equal(res.headers['x-content-type-options'], 'nosniff', path)
      assert.equal(res.headers['cache-control'], 'no-store', path)
      assert.equal(res.headers['set-cookie'], undefined, path)
    }

    // On the main host: handleArtifactHost declines and the render route answers 404 with the sandbox CSP.
    const declined = await handleArtifactHost(
      { headers: { host: 'main.test' } } as never,
      {} as never,
      `/a/r/${tokenA2}/`,
    )
    assert.equal(declined, false)
    const mainRes = await rawRequest(`/a/r/${tokenA2}/`, 'GET', { Host: 'main.test' })
    assert.equal(mainRes.status, 404)
    assert.equal(mainRes.body.toString(), 'Not found\n')
    assert.ok(String(mainRes.headers['content-security-policy']).startsWith('sandbox '))
    assert.equal(mainRes.headers['set-cookie'], undefined)
    console.log('artifacts host: /a/r/ 200 with main-site frame-ancestors, everything else 404; main host 404')

    // Any Host but the main site's is the artifacts host: other spellings never reach the app.
    for (const host of ['art.test.', 'art.test:80', 'other.test', '']) {
      const res = await rawRequest('/api/me', 'GET', { Host: host })
      assert.equal(res.status, 404, host)
      assert.equal(res.headers['content-security-policy'], minimalCsp, host)
    }
    for (const host of ['main.test', 'MAIN.test.', 'main.test:80']) assert.equal(onArtifactsHost({ headers: { host } } as never), false, host)
    assert.equal(onArtifactsHost({ headers: { host: 'art.test' } } as never), true)
    assert.equal(await handleArtifactHost({ headers: { host: '127.0.0.1:8080' } } as never, {} as never, '/healthz'), false)
    console.log('artifacts host: other Host spellings get the artifacts treatment, the main host in any spelling does not')

    assert.doesNotThrow(() => checkArtifactsConfig())
    delete process.env.PUBLIC_URL
    assert.throws(() => checkArtifactsConfig(), /PUBLIC_URL/)
    process.env.PUBLIC_URL = 'http://art.test'
    assert.throws(() => checkArtifactsConfig(), /another host/)
    process.env.PUBLIC_URL = 'http://main.test'
    console.log('checkArtifactsConfig: needs PUBLIC_URL on another host')

    for (const bad of ['ftp://x', 'https://x/path', 'https://user:pw@x', 'https://x?a=1', 'https://x#f']) {
      process.env.ARTIFACTS_ORIGIN = bad
      assert.throws(() => artifactsOrigin(), Error, bad)
    }

    delete process.env.ARTIFACTS_ORIGIN
    delete process.env.PUBLIC_URL
    assert.equal(artifactsOrigin(), null)
    const back = await fetch(`${base}/a/r/${tokenA2}/`, { redirect: 'manual' })
    assert.equal(back.status, 200)
    assert.ok(String(back.headers.get('content-security-policy')).includes(`frame-ancestors 'self'`))
    assert.ok(String(back.headers.get('content-security-policy')).includes(`127.0.0.1:${port}/a/r/${tokenA2}/`))
    console.log('ARTIFACTS_ORIGIN unset: old behaviour restored')
  }

  console.log('all artifact render checks passed')
} finally {
  await new Promise<void>((resolve) => server.close(() => resolve()))
  rmSync(scratch, { recursive: true, force: true })
}
