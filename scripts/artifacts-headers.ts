// Checks the render route's response headers and content types (server/artifactHeaders.ts):
// `node scripts/artifacts-headers.ts`. Exits 1 on any failure.

import assert from 'node:assert/strict'
import { LIBRARY_HOSTS, SANDBOX_FLAGS, contentTypeFor, renderHeaders } from '../server/artifactHeaders.ts'
import { SECURITY } from '../server/http.ts'

const types: [ext: string, want: string][] = [
  ['html', 'text/html; charset=utf-8'],
  ['htm', 'text/html; charset=utf-8'],
  ['css', 'text/css; charset=utf-8'],
  ['js', 'text/javascript; charset=utf-8'],
  ['mjs', 'text/javascript; charset=utf-8'],
  ['json', 'application/json; charset=utf-8'],
  ['map', 'application/json; charset=utf-8'],
  ['gltf', 'model/gltf+json'],
  ['txt', 'text/plain; charset=utf-8'],
  ['md', 'text/plain; charset=utf-8'],
  ['glsl', 'text/plain; charset=utf-8'],
  ['vert', 'text/plain; charset=utf-8'],
  ['frag', 'text/plain; charset=utf-8'],
  ['obj', 'text/plain; charset=utf-8'],
  ['csv', 'text/csv; charset=utf-8'],
  ['svg', 'image/svg+xml'],
  ['png', 'image/png'],
  ['jpg', 'image/jpeg'],
  ['jpeg', 'image/jpeg'],
  ['gif', 'image/gif'],
  ['webp', 'image/webp'],
  ['avif', 'image/avif'],
  ['ico', 'image/x-icon'],
  ['bmp', 'image/bmp'],
  ['woff', 'font/woff'],
  ['woff2', 'font/woff2'],
  ['ttf', 'font/ttf'],
  ['otf', 'font/otf'],
  ['mp3', 'audio/mpeg'],
  ['ogg', 'audio/ogg'],
  ['wav', 'audio/wav'],
  ['m4a', 'audio/mp4'],
  ['mp4', 'video/mp4'],
  ['webm', 'video/webm'],
  ['wasm', 'application/wasm'],
  ['glb', 'model/gltf-binary'],
  ['bin', 'application/octet-stream'],
]
for (const [ext, want] of types) {
  assert.equal(contentTypeFor(`index.${ext}`), want, ext)
  assert.equal(contentTypeFor(`dir/sub/file.${ext.toUpperCase()}`), want, `upper ${ext}`)
}
for (const path of ['', 'Makefile', 'x.exe', 'x.php', 'a.tar.gz', 'dir.html/file', 'file.']) {
  assert.equal(contentTypeFor(path), null, path)
}
console.log(`headers: content types (${types.length} allowed, 7 refused)`)

const bases = ['https://host/a/r/abc/', 'http://host:8080/a/r/abc/']
for (const base of bases) {
  for (const network of [false, true]) {
    const h = renderHeaders({ base, network })
    const directives = h['Content-Security-Policy'].split('; ')
    const names = directives.map((d) => d.split(' ')[0])
    const expected = [
      'sandbox',
      'default-src',
      'script-src',
      'style-src',
      'font-src',
      'img-src',
      'media-src',
      'connect-src',
      'worker-src',
      'frame-src',
      'form-action',
      'base-uri',
      'frame-ancestors',
    ]
    assert.deepEqual([...names].sort(), [...expected].sort(), 'directive set')
    for (const name of expected) assert.equal(names.filter((n) => n === name).length, 1, `once: ${name}`)
    assert.equal(directives[0], `sandbox ${SANDBOX_FLAGS}`)
    for (const forbidden of ['allow-same-origin', 'allow-modals', 'allow-top-navigation', 'allow-popups-to-escape-sandbox']) {
      assert.ok(!SANDBOX_FLAGS.split(' ').includes(forbidden), forbidden)
      assert.ok(!h['Content-Security-Policy'].includes(forbidden), forbidden)
    }
    const srcs = (name: string) => directives.find((d) => d.startsWith(`${name} `))!.split(' ').slice(1)
    const networkDirs = ['script-src', 'style-src', 'font-src', 'img-src', 'media-src', 'connect-src']
    for (const name of networkDirs) {
      assert.equal(srcs(name).includes('https:'), network, `${name} https:`)
    }
    for (const name of ['worker-src', 'frame-src', 'form-action', 'base-uri', 'frame-ancestors']) {
      assert.ok(!srcs(name).includes('https:'), `${name} no https:`)
    }
    for (const host of LIBRARY_HOSTS) {
      assert.ok(srcs('script-src').includes(host), `script ${host}`)
      assert.ok(srcs('style-src').includes(host), `style ${host}`)
      assert.ok(srcs('font-src').includes(host), `font ${host}`)
      assert.ok(srcs('connect-src').includes(host), `connect ${host}`)
    }
    assert.ok(srcs('script-src').includes(base) && srcs('style-src').includes(base) && srcs('font-src').includes(base))
    assert.ok(srcs('img-src').includes(base) && srcs('media-src').includes(base) && srcs('connect-src').includes(base))
    assert.ok(srcs('worker-src').includes(base))
    assert.deepEqual(srcs('script-src').filter((s) => s === 'https:'), network ? ['https:'] : [])
  }
}
console.log('headers: CSP directives, sandbox flags, network switch')

for (const base of ['http://h/a', 'ftp://h/', 'https://h/a b/', "https://h/a';/", 'https://h/?x/', 'javascript:alert(1)//', 'https://h/#/']) {
  assert.throws(() => renderHeaders({ base, network: false }), Error, base)
}
console.log('headers: bad bases throw (7 cases)')

// frame-ancestors: default 'self', or a validated origin for a separate artifacts host.
{
  const base = 'https://art.test/a/r/abc/'
  const def = renderHeaders({ base, network: false })
  assert.ok(def['Content-Security-Policy'].includes(`frame-ancestors 'self'`))
  const custom = renderHeaders({ base, network: false, ancestors: 'https://main.test' })
  assert.ok(custom['Content-Security-Policy'].includes(`frame-ancestors https://main.test`))
  const selfAncestor = renderHeaders({ base, network: false, ancestors: "'self'" })
  assert.ok(selfAncestor['Content-Security-Policy'].includes(`frame-ancestors 'self'`))
  for (const bad of ['https://h/a', 'ftp://h', 'https://h/a b/', "https://h';/", 'https://h,http://x', 'https://u:p@h']) {
    assert.throws(() => renderHeaders({ base, network: false, ancestors: bad }), Error, bad)
  }
  console.log('headers: ancestors (default self, origin, bad values throw)')
}

const h = renderHeaders({ base: 'https://host/a/r/abc/', network: false })
assert.equal(h['Permissions-Policy'], 'camera=(), microphone=(), geolocation=(), display-capture=(), usb=(), serial=(), hid=(), bluetooth=(), payment=(), publickey-credentials-get=(), clipboard-read=()')
assert.equal(h['X-Content-Type-Options'], 'nosniff')
assert.equal(h['Referrer-Policy'], 'no-referrer')
assert.equal(h['Cross-Origin-Resource-Policy'], 'cross-origin')
assert.equal(h['Access-Control-Allow-Origin'], '*')
assert.equal(h['Cache-Control'], 'private, no-cache')
assert.equal(h['Strict-Transport-Security'], 'max-age=31536000')
assert.ok(!('X-Frame-Options' in h), 'no X-Frame-Options')
assert.notEqual(h['Content-Security-Policy'], SECURITY['Content-Security-Policy'])
assert.notEqual(h['Referrer-Policy'], SECURITY['Referrer-Policy'])
console.log(`headers: exact header set (${Object.keys(h).length} headers), no SECURITY leakage`)
