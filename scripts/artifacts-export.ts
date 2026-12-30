// Checks artifact package export/import without the API or a browser (src/data/artifactPackage.ts):
// `node scripts/artifacts-export.ts`. Exits 1 on any failure.

import assert from 'node:assert/strict'
import { MANIFEST, readArtifactZip, slugOf, toBase64, zipFiles } from '../src/data/artifactPackage.ts'
import { readZip, writeZip, type ZipInput } from '../src/data/zip.ts'

async function group(name: string, fn: () => Promise<void> | void) {
  await fn()
  console.log(`${name}: ok`)
}

const enc = new TextEncoder()
const b64 = (text: string) => Buffer.from(text).toString('base64')

async function makeZip(files: { path: string; bytes: Uint8Array }[]): Promise<Blob> {
  const inputs: ZipInput[] = files.map((f) => ({ name: f.path, mtime: 0, open: async () => ({ body: [f.bytes], size: f.bytes.length }) }))
  const chunks: Uint8Array[] = []
  for await (const c of writeZip(inputs, { folders: true })) chunks.push(c)
  return new Blob(chunks as BlobPart[], { type: 'application/zip' })
}

const manifest = { format: 'mvlos-artifact', formatVersion: 1, title: 'My Site', icon: '🚀', kind: 'game', network: true, version: 3 } as const
const binary = new Uint8Array([0, 1, 255])
const html = '<!doctype html><p>héllo</p>'
const js = 'console.log(1)'

function packageEntries(): { path: string; bytes: Uint8Array }[] {
  return [
    { path: MANIFEST, bytes: enc.encode(JSON.stringify(manifest)) },
    { path: 'index.html', bytes: enc.encode(html) },
    { path: 'js/app.js', bytes: enc.encode(js) },
    { path: 'bin.dat', bytes: binary },
    { path: '__MACOSX/x', bytes: enc.encode('junk') },
    { path: '.DS_Store', bytes: enc.encode('junk') },
    { path: 'js/.DS_Store', bytes: enc.encode('junk') },
  ]
}

await group('slugOf', () => {
  assert.equal(slugOf('My Artifact!'), 'my-artifact')
  assert.equal(slugOf('  Hello   World  '), 'hello-world')
  assert.equal(slugOf('---'), 'artifact')
  assert.equal(slugOf(''), 'artifact')
  assert.equal(slugOf('Café ___ v2.0'), 'caf-v2-0')
  assert.equal(slugOf('a'.repeat(100)), 'a'.repeat(60))
  assert.equal(slugOf('foo---'), 'foo')
})

await group('toBase64', () => {
  assert.equal(toBase64(new Uint8Array(0)), '')
  assert.equal(toBase64(binary), Buffer.from(binary).toString('base64'))
  const big = new Uint8Array(10 * 1024 * 1024)
  for (let i = 0; i < big.length; i++) big[i] = (i * 31 + 7) & 255
  assert.equal(toBase64(big), Buffer.from(big).toString('base64'))
})

await group('zip round trip', async () => {
  const got = await readArtifactZip(await makeZip(packageEntries()))
  assert.equal(got.title, 'My Site')
  assert.equal(got.icon, '🚀')
  assert.equal(got.kind, 'game')
  assert.equal(got.network, true)
  assert.deepEqual(
    got.files.map((f) => f.path).sort(),
    ['bin.dat', 'index.html', 'js/app.js'],
  )
  const byPath = new Map(got.files.map((f) => [f.path, 'base64' in f ? f.base64 : '']))
  assert.equal(byPath.get('index.html'), b64(html))
  assert.equal(byPath.get('js/app.js'), b64(js))
  assert.equal(byPath.get('bin.dat'), Buffer.from(binary).toString('base64'))
})

await group('zipFiles and manifest', async () => {
  const blob = await zipFiles(manifest, [
    { path: 'index.html', bytes: enc.encode(html) },
    { path: 'js/app.js', bytes: enc.encode(js) },
  ])
  assert.equal(blob.type, 'application/zip')
  const got = await readArtifactZip(blob)
  assert.equal(got.title, 'My Site')
  assert.equal(got.icon, '🚀')
  assert.equal(got.kind, 'game')
  assert.equal(got.network, true)
  assert.deepEqual(got.files.map((f) => f.path).sort(), ['index.html', 'js/app.js'])
  const text = await got.files.find((f) => f.path === 'index.html')
  assert.equal('base64' in text! ? text.base64 : '', b64(html))
})

await group('one top folder is stripped', async () => {
  const got = await readArtifactZip(
    await makeZip([
      { path: MANIFEST, bytes: enc.encode(JSON.stringify(manifest)) },
      { path: 'top/index.html', bytes: enc.encode(html) },
      { path: 'top/js/app.js', bytes: enc.encode(js) },
      { path: '__MACOSX/x', bytes: enc.encode('junk') },
    ]),
  )
  assert.deepEqual(got.files.map((f) => f.path).sort(), ['index.html', 'js/app.js'])
  const byPath = new Map(got.files.map((f) => [f.path, 'base64' in f ? f.base64 : '']))
  assert.equal(byPath.get('index.html'), b64(html))
})

await group('manifest is optional and checked', async () => {
  const plain = await readArtifactZip(await makeZip([{ path: 'index.html', bytes: enc.encode(html) }]))
  assert.equal(plain.title, null)
  assert.equal(plain.icon, null)
  assert.equal(plain.kind, 'normal')
  assert.equal(plain.network, false)

  for (const bad of ['not json', '{"format":"other"}', 'null', '{"format":"mvlos-artifact","title":5,"icon":true,"network":"yes"}']) {
    const got = await readArtifactZip(
      await makeZip([
        { path: MANIFEST, bytes: enc.encode(bad) },
        { path: 'index.html', bytes: enc.encode(html) },
      ]),
    )
    assert.equal(got.title, null, bad)
    assert.equal(got.icon, null, bad)
    assert.equal(got.network, false, bad)
    assert.equal(got.files.length, 1, bad)
  }
})

await group('a manifest among the files gives way to the package\'s', async () => {
  const zip = await zipFiles(manifest, [{ path: 'index.html', bytes: enc.encode(html) }, { path: MANIFEST, bytes: enc.encode('{"format":"mvlos-artifact","title":"Old"}') }])
  assert.equal((await readZip(zip)).entries.filter((e) => e.path === MANIFEST).length, 1)
  assert.equal((await readArtifactZip(zip)).title, manifest.title)
})

await group('missing index.html', async () => {
  await assert.rejects(readArtifactZip(await makeZip([{ path: 'app.js', bytes: enc.encode(js) }])), /No index\.html in this zip/)
})

await group('bad paths', async () => {
  await assert.rejects(
    readArtifactZip(
      await makeZip([
        { path: 'index.html', bytes: enc.encode(html) },
        { path: '../evil', bytes: enc.encode('x') },
      ]),
    ),
    /\.\.\/evil: /,
  )
})
