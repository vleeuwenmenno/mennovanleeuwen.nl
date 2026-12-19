// Checks the artifact path rules (src/data/artifactPaths.ts):
// `node scripts/artifacts-paths.ts`.

import assert from 'node:assert/strict'
import { checkArtifactPath, checkFileSet } from '../src/data/artifactPaths.ts'
import { ARTIFACT_LIMITS } from '../src/data/artifacts.ts'

function group(name: string, fn: () => void) {
  fn()
  console.log(`${name}: ok`)
}

group('good paths', () => {
  const good: [string, string][] = [
    ['index.html', 'index.html'],
    ['js/app.js', 'js/app.js'],
    ['assets/img 1.png', 'assets/img 1.png'],
    ['.nojekyll', '.nojekyll'],
    ['a%20b.txt', 'a%20b.txt'],
    ['cafe\u0301.css', 'caf\u00e9.css'],
    ['a'.repeat(100), 'a'.repeat(100)],
    [`${'a'.repeat(100)}/${'c'.repeat(99)}`, `${'a'.repeat(100)}/${'c'.repeat(99)}`],
  ]
  for (const [raw, want] of good) {
    const res = checkArtifactPath(raw)
    assert.equal(res.ok, true, `refused ${JSON.stringify(raw)}`)
    if (res.ok) assert.equal(res.path, want, `canonical form of ${JSON.stringify(raw)}`)
  }
})

group('refused paths', () => {
  const bad = [
    '',
    '/index.html',
    'a\\b',
    'a/../b',
    '..',
    './a',
    'a/./b',
    'a//b',
    'a/',
    'a\u0000b',
    'a\u001fb',
    'a\u007fb',
    '%2e%2e/x',
    'a%2Fb',
    'A%5cB',
    'x%00',
    'con.',
    'file ',
    'a:b',
    'a*b',
    'a?b',
    'a"b',
    'a<b',
    'a>b',
    'a|b',
    'a'.repeat(ARTIFACT_LIMITS.pathChars + 1),
    'a'.repeat(101),
  ]
  for (const raw of bad) {
    const res = checkArtifactPath(raw)
    assert.equal(res.ok, false, `accepted ${JSON.stringify(raw)}`)
    if (!res.ok) assert.ok(res.reason.length > 0, `empty reason for ${JSON.stringify(raw)}`)
  }
})

group('accepted file sets', () => {
  assert.equal(checkFileSet(['index.html', 'js/app.js', 'assets/img 1.png']), null)
  const max = ['index.html', ...Array.from({ length: ARTIFACT_LIMITS.files - 1 }, (_, i) => `f${i}.txt`)]
  assert.equal(checkFileSet(max), null)
})

group('refused file sets', () => {
  assert.notEqual(checkFileSet(['app.js']), null, 'no index.html')
  assert.notEqual(checkFileSet(['Index.html']), null, 'Index.html only')
  assert.notEqual(checkFileSet(['index.html', 'a.js', 'A.js']), null, 'case duplicate')
  assert.notEqual(checkFileSet(['index.html', 'lib', 'lib/x.js']), null, 'folder of another')
  assert.notEqual(checkFileSet(['index.html', 'Lib/x.js', 'lib']), null, 'folder of another, case')
  const tooMany = ['index.html', ...Array.from({ length: ARTIFACT_LIMITS.files }, (_, i) => `f${i}.txt`)]
  assert.notEqual(checkFileSet(tooMany), null, 'too many files')
})
