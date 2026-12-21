// End-to-end check that the Agents sidebar's "new answer" marks follow the account
// (src/apps/agentsSidebar/unread.ts): a thread read on one device is read on the others. Real
// headless Chromium against a Vite dev server with a scratch DATA_DIR and a test account (no
// GitHub). Two "devices", each its own Chromium and profile, sound muted.
//
//   pnpm check:agents-unread-sync            (PORT=5294 by default)
//
// Covers: the merge rules, each device's old per-browser memory moving over (and merging), a
// thread opened on one device losing its mark on the other, both devices reading at once, reload.

import { randomBytes, randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'

const WT = process.env.WT ?? process.cwd()
const PORT = Number(process.env.PORT ?? 5294)
const data = mkdtempSync('/tmp/mvlos-unread-e2e-')
process.env.DATA_DIR = data
const { database, encrypt, sha256 } = await import(`${WT}/server/db.ts`)
const { launch, newPage, sleep } = await import(`${WT}/scripts/perf/cdp.ts`)

let failed = 0
const check = (what: string, ok: boolean, extra?: unknown) => {
  console.log(ok ? 'PASS' : 'FAIL', what, ok || extra === undefined ? '' : JSON.stringify(extra))
  if (!ok) failed++
}

// --- account, threads ---------------------------------------------------------------------------
const H = 3600_000
const now = Date.now()
const db = database()
const sid = randomBytes(24).toString('hex')
const login = 'unread-check'
db.prepare('INSERT INTO users (id, github_id, login, github_token, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(1, 1, login, encrypt('none'), now, now)
db.prepare('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(sha256(sid), 1, now, now + 86400_000)
db.prepare('INSERT INTO integrations (user_id, name, secret, created_at) VALUES (?, ?, ?, ?)').run(1, 'ollama', encrypt('none'), now)
// Compact marks unread threads on the list row itself.
db.prepare('INSERT INTO state (user_id, key, value, updated_at) VALUES (?, ?, ?, ?)').run(1, 'agents', JSON.stringify({ sidebarStyle: 'compact' }), now)
const TITLES = ['Unread one', 'Unread two', 'Unread three', 'Old and read']
const ids: Record<string, string> = {}
for (const [i, title] of TITLES.entries()) {
  const id = randomUUID()
  ids[title] = id
  const at = title.startsWith('Old') ? now - 48 * H : now - (i + 1) * H
  db.prepare('INSERT INTO agent_threads (id, user_id, title, mode, model, archived, quick, project_id, title_history, created_at, updated_at, pinned, interrupted) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
    id, 1, title, 'quick', 'gpt-oss:120b-cloud', 0, 0, null, '[]', at - H, at, 0, null,
  )
}

// --- dev server ---------------------------------------------------------------------------------
const vite = spawn(`${WT}/node_modules/.bin/vite`, ['--port', String(PORT), '--strictPort'], {
  cwd: WT,
  env: { ...process.env, DATA_DIR: data, GITHUB_CLIENT_ID: 'x', GITHUB_CLIENT_SECRET: 'x', ADMIN_USERS: 'nobody', MC_WATCH: 'off' },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let log = ''
vite.stdout.on('data', (d) => (log += d))
vite.stderr.on('data', (d) => (log += d))
const origin = `http://127.0.0.1:${PORT}`
for (let i = 0; i < 150 && !log.includes('ready'); i++) await sleep(200)
if (!log.includes('ready')) throw new Error(`vite did not start:\n${log}`)

// --- devices ------------------------------------------------------------------------------------
type B = Awaited<ReturnType<typeof launch>>
type P = Awaited<ReturnType<typeof newPage>>
const browsers: B[] = []
/** A device whose browser remembered `legacy` before read state followed the account. */
async function device(legacy: unknown): Promise<P> {
  const b = await launch(1400, 900)
  browsers.push(b)
  const seed = `(() => { try { if (!localStorage.getItem('mvlos.u.1.agents.seen')) localStorage.setItem('mvlos.u.1.agents.seen', ${JSON.stringify(JSON.stringify(legacy))}) } catch {} })()`
  const page = await newPage(b, 1400, 900, seed)
  for (const [name, value] of [['mvlos_sid', sid], ['mvlos_login', login], ['mvlos_uid', '1']]) await page.send('Network.setCookie', { name, value, url: origin })
  await page.send('Page.navigate', { url: `${origin}/?open=agents` })
  await ready(page)
  return page
}
async function ready(page: P) {
  try {
    await page.waitFor(`document.querySelectorAll('.agt-side .agt-item').length >= ${TITLES.length}`, 90_000)
  } catch (e) {
    console.log('page state:', await page.eval(`JSON.stringify({ side: !!document.querySelector('.agt-side'), items: document.querySelectorAll('.agt-item').length, text: document.body.innerText.slice(0, 200) })`), await page.eval(`fetch('/api/me').then(r => r.status + ' ' + r.statusText).catch(e => String(e))`))
    throw e
  }
  await sleep(2500)
}
const MOD = '/src/apps/agentsSidebar/unread.ts'
const pull = (p: P) => p.eval(`import('/src/os/synced.ts').then(m => m.pullAll()).then(() => 1)`)
/** Titles the sidebar marks as a new answer. */
const unread = (p: P) => p.eval<string[]>(`[...document.querySelectorAll('.agt-side .agt-item.is-unread')].map(e => e.querySelector('.agt-item-title')?.textContent?.trim() ?? '').sort()`)
/** Opens a thread by clicking its row. */
const openThread = (p: P, title: string) => p.eval(`(() => { const row = [...document.querySelectorAll('.agt-side .agt-item')].find(e => e.querySelector('.agt-item-title')?.textContent?.trim() === ${JSON.stringify(title)}); row?.click(); return !!row })()`)
async function settle(...pages: P[]) {
  await sleep(3500)
  for (const p of pages) await pull(p)
  await sleep(2000)
  for (const p of pages) await pull(p)
  await sleep(500)
}
const same = (a: string[], b: string[]) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort())

try {
  // Device A once showed "Unread three"; device B remembers nothing per thread. Both started a while ago.
  const A = await device({ since: now - 6 * H, at: { [ids['Unread three']]: now - 3 * H } })

  // --- the merge rules, as the browser runs them ------------------------------------------------
  const unit = await A.eval<Record<string, boolean>>(`import('${MOD}').then(m => {
    const a = { since: 100, at: { x: 5, y: 9 } }
    const b = { since: 50, at: { x: 7, z: 1 } }
    const ab = m.mergeSeen(a, b), ba = m.mergeSeen(b, a)
    return {
      'merge: the later time wins per thread': ab.at.x === 7 && ab.at.y === 9 && ab.at.z === 1,
      'merge: the earlier start wins': ab.since === 50,
      'merge: same result both ways': JSON.stringify(Object.entries(ab.at).sort()) === JSON.stringify(Object.entries(ba.at).sort()) && ab.since === ba.since,
      'merge: an unstarted copy takes the other start': m.mergeSeen({ since: 0, at: {} }, b).since === 50,
      'normalize: junk reads as empty': JSON.stringify(m.normalizeSeen([1])) === '{"since":0,"at":{}}' && JSON.stringify(m.normalizeSeen({ since: 3, at: { ok: 1, bad: 'x' } })) === '{"since":3,"at":{"ok":1}}',
    }
  })`)
  for (const [what, ok] of Object.entries(unit)) check(what, ok)

  check('device A: its old memory moved over', same(await unread(A), ['Unread one', 'Unread two']), await unread(A))
  const B = await device({ since: now - 6 * H, at: {} })
  await settle(A, B)
  check('device B: what A had read is read here too', same(await unread(B), ['Unread one', 'Unread two']), await unread(B))
  const saved = (await (await fetch(`${origin}/api/state`, { headers: { Cookie: `mvlos_sid=${sid}`, Origin: origin, 'X-MvL-Account': '1' } })).json())['agents-seen']
  check('read state saved to the account', !!saved && saved.value.at[ids['Unread three']] === now - 3 * H, saved)

  // 1. Opening a thread on A clears its mark on B (on B's next pull).
  check('opened a thread on A', await openThread(A, 'Unread one'))
  await sleep(2500)
  await pull(B)
  await sleep(500)
  check('a thread read on A is read on B', same(await unread(B), ['Unread two']), await unread(B))

  // 2. Both devices read before either has seen the other's.
  const C = await device({ since: now - 6 * H, at: {} })
  await openThread(A, 'Old and read')
  await openThread(B, 'Unread two')
  await settle(A, B, C)
  check('both read at once: nothing new on A', same(await unread(A), []), await unread(A))
  check('both read at once: nothing new on B', same(await unread(B), []), await unread(B))
  check('a third device: nothing new', same(await unread(C), []), await unread(C))

  // 3. Reload keeps it.
  await B.send('Page.reload', {})
  await ready(B)
  check('nothing new after reload', same(await unread(B), []), await unread(B))
} catch (e) {
  failed++
  console.log('FAIL (threw)', (e as Error).message)
} finally {
  for (const b of browsers) await b.close()
  vite.kill()
  await sleep(300)
  rmSync(data, { recursive: true, force: true })
}
console.log(failed ? `FAILED: ${failed}` : 'all passed')
process.exit(failed ? 1 : 0)
