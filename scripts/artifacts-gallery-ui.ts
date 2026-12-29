// The Artifacts gallery's cards (README "Artifacts"): their badges, and their menu by mouse, keyboard
// and touch, at desktop and phone size, with copying, hiding and showing public links. In the
// repository's muted headless Chromium against the built site with a scratch DATA_DIR:
//
//   pnpm build && pnpm check:artifacts-gallery-ui     (ARTIFACTS_GALLERY_PORT=5277 by default)
//
// ARTIFACTS_GALLERY_SHOTS=<folder outside the repo> saves screenshots, in dark and light.

import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const WT = resolve(import.meta.dirname, '..')
const PORT = Number(process.env.ARTIFACTS_GALLERY_PORT ?? 5277)
if (PORT < 5170 || PORT > 5299) throw new Error('Use a port in 5170–5299')
if (!existsSync(join(WT, 'dist/index.html'))) throw new Error('Run pnpm build first')
const SHOTS = process.env.ARTIFACTS_GALLERY_SHOTS
const data = mkdtempSync(join(tmpdir(), 'mvlos-art-gallery-'))
Object.assign(process.env, { DATA_DIR: data, SESSION_SECRET: 'artifacts-gallery-check', ADMIN_GITHUB_IDS: '1', ARTIFACTS_ORIGIN: '' })
const { database, encrypt, sha256 } = await import('../server/db.ts')
const { addVersion, createArtifact, deleteArtifact, getArtifact, listArtifacts } = await import('../server/artifactStore.ts')
const { createShare, hideShares, listShares } = await import('../server/artifactShares.ts')
const { launch, newPage, sleep } = await import('./perf/cdp.ts')
const { GitHost } = await import('./git-host-fixture.ts')

let failed = 0
const check = (what: string, ok: boolean, extra?: unknown) => {
  console.log(ok ? 'PASS' : 'FAIL', what, ok || extra === undefined ? '' : JSON.stringify(extra)?.slice(0, 600))
  if (!ok) failed++
}

const now = Date.now()
const db = database()
// No GitHub token: nothing here may ask the real one.
const sids = [1, 2].map((id) => {
  const sid = randomBytes(24).toString('hex')
  db.prepare('INSERT INTO users (id, github_id, login, github_token, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, id, `gallery-${id}`, encrypt(''), now, now)
  db.prepare('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(sha256(sid), id, now, now + 86400_000)
  return sid
})
const make = async (user: number, title: string, icon: string, kind: 'normal' | 'game' = 'normal') =>
  (await createArtifact(user, { title, icon: 'icon.svg', kind, files: [{ path: 'icon.svg', text: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">${icon}</svg>` }, { path: 'index.html', text: `<!doctype html><title>${title}</title><h1>${title}</h1>` }], author: 'user' })).id
// Repositories for From Git…, on a stand-in for a Gitea.
const git = new GitHost()
await git.start()
db.prepare('INSERT INTO forges (id, user_id, label, base_url, username, token, created_at) VALUES (1, 1, ?, ?, ?, ?, ?)').run('My Forge', git.origin, 'octo', encrypt('none'), now)
const one = git.repo('octo', 'moon-farm')
git.commit(one, 'main', 'Farm', { 'AGENTS.md': 'x', 'HANDOFF.md': 'x', 'stamp.mjs': 'x', 'docs/plan.md': 'x', 'tests/run.mjs': 'x', 'game/index.html': '<h1>Farm</h1>' })
git.commit(one, 'next', 'Next', { 'site/index.html': '<h1>Next</h1>' })
git.commit(one, 'source', 'Source', { 'index.html': '<script type="module" src="/src/main.ts"></script>', 'src/main.ts': 'x' })
const several = git.repo('octo', 'tool-box')
git.commit(several, 'main', 'Tools', { 'web/index.html': '<link rel="stylesheet" href="../shared/base.css"><h1>Web</h1>', 'dist/index.html': '<h1>Dist</h1>', 'docs/index.html': 'x', 'shared/base.css': 'x', 'index.html': '<script type="module" src="/src/main.tsx"></script>' })
git.commit(git.repo('octo', 'only-notes'), 'main', 'Notes', { 'notes.md': 'x' })

/** The gallery as it starts: one of everything. */
async function fill() {
  for (const a of listArtifacts(1)) await deleteArtifact(1, a.id)
  const ids = {
    plain: await make(1, 'Reading list', '<path fill="#c97b3d" d="M4 4h5v16H4z"/><path fill="#5b8def" d="M10 6h4v14h-4z"/><path fill="#6aa84f" d="M15 3h5v17h-5z"/>'),
    hidden: await make(1, 'Solar system', '<circle cx="12" cy="12" r="6" fill="#e0a030"/><ellipse cx="12" cy="12" rx="11" ry="3" fill="none" stroke="#9a86c8" stroke-width="1.5"/>'),
    many: await make(1, 'Garden planner with quite a long title that does not fit', '<path fill="#6aa84f" d="M11 21v-8C5 13 3 9 3 5c5 0 8 2 9 6 1-3 4-5 9-5 0 5-3 8-8 8v7z"/>'),
    live: await make(1, 'Marble Run', '<circle cx="8" cy="15" r="5" fill="#d9534f"/><circle cx="17" cy="8" r="4" fill="#5b8def"/>', 'game'),
  }
  createShare(1, true, ids.live, { version: 1, expiresIn: 604800 })
  createShare(1, true, ids.hidden, { kind: 'latest', expiresIn: null })
  hideShares(1, true, ids.hidden, true)
  createShare(1, true, ids.many, { version: 1, expiresIn: null })
  createShare(1, true, ids.many, { kind: 'choose', expiresIn: 86400 })
  return ids
}
const other = await make(2, 'Not an admin', '<rect x="5" y="10" width="14" height="10" fill="#888"/>')
createShare(2, true, other, { version: 1, expiresIn: null })

const origin = `http://127.0.0.1:${PORT}`
const server = spawn(process.execPath, ['server/index.ts'], { cwd: WT, env: { ...process.env, PORT: String(PORT), GITHUB_CLIENT_ID: 'x', GITHUB_CLIENT_SECRET: 'x', MC_WATCH: 'off' }, stdio: ['ignore', 'pipe', 'pipe'] })
let log = ''
server.stdout.on('data', (d) => (log += d))
server.stderr.on('data', (d) => (log += d))
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(sig, () => (server.kill(), process.exit(1)))
process.on('exit', () => server.kill())
for (let i = 0; i < 100 && !log.includes('MvL OS on') && server.exitCode === null; i++) await sleep(100)
if (!log.includes('MvL OS on')) throw new Error(`The server did not start:\n${log}`)

let browser: Awaited<ReturnType<typeof launch>> | null = null
try {
  browser = await launch(1280, 800)
  type Page = Awaited<ReturnType<typeof newPage>>
  const start = async (phone: boolean, light: boolean, user = 1): Promise<Page> => {
    const page = await newPage(
      browser!,
      phone ? 390 : 1280,
      phone ? 844 : 800,
      `window.__copied = []
       const put = (t) => (window.__copied.push(t), Promise.resolve())
       Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: put, write: async (items) => put(await (await items[0].getType('text/plain')).text()) } })
       window.__slow = {}
       const fetch_ = window.fetch
       window.fetch = async (u, o) => { const r = await fetch_(u, o && { ...o, signal: undefined }); const b = /git\\/entries.*branch=([^&]*)/.exec(String(u))?.[1]; if (b && window.__slow[b]) await new Promise((d) => setTimeout(d, window.__slow[b])); if (b && window.__slow[b] < 0) throw new Error('no'); return r }
       document.addEventListener('DOMContentLoaded', () => { const s = document.createElement('style'); s.textContent = '.sticky-note{display:none!important}'; document.head.append(s) })`,
    )
    if (phone) {
      await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
      await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    }
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: light ? 'light' : 'dark' }, { name: 'prefers-reduced-motion', value: 'reduce' }] })
    for (const [name, value, httpOnly] of [['mvlos_sid', sids[user - 1], true], ['mvlos_uid', String(user), false], ['mvlos_login', `gallery-${user}`, false]] as const) await page.send('Network.setCookie', { name, value, httpOnly, url: origin })
    await page.send('Page.navigate', { url: `${origin}/?open=artifacts` })
    await page.waitFor(`document.readyState === 'complete' && !!document.querySelector('#root > *')`, 60_000)
    for (let i = 0; i < 40 && (await page.eval(`!!document.querySelector('.boot')`)); i++) {
      for (const type of ['keyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
      await sleep(250)
    }
    await page.waitFor(`document.querySelectorAll('.art-cell').length > 0`, 30_000)
    await sleep(500)
    return page
  }
  const cell = (title: string) => `[...document.querySelectorAll('.art-cell')].find((c) => c.textContent.includes(${JSON.stringify(title)}))`
  const at = (page: Page, expr: string) => page.eval<{ x: number; y: number }>(`(() => { const e = ${expr}; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`)
  const items = (page: Page) => page.eval<string[]>(`[...document.querySelectorAll('.ctx-menu .ctx-item')].map((b) => (b.querySelector('.ctx-label') ?? b).firstChild.textContent.trim())`)
  const badges = (page: Page, title: string) => page.eval<string>(`[...(${cell(title)}?.querySelectorAll('.art-badge') ?? [])].map((b) => b.textContent).join()`)
  const menuThere = (page: Page, there = true) => page.waitFor(`!!document.querySelector('.ctx-menu') === ${there}`, 5000).then(() => true, () => false)
  const gallery = (page: Page) => page.eval<boolean>(`!!document.querySelector('.art-gallery')`)
  const key = async (page: Page, k: string, code: number, modifiers = 0) => {
    for (const type of ['rawKeyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', { type, key: k, code: k, windowsVirtualKeyCode: code, modifiers })
  }
  const pick = (page: Page, label: string) => page.eval(`[...document.querySelectorAll('.ctx-menu .ctx-item')].find((b) => b.textContent.trim().startsWith(${JSON.stringify(label)})).click()`)
  const press = async (page: Page, sel: string, label: string) => {
    await page.waitFor(`[...document.querySelectorAll(${JSON.stringify(sel)})].some((b) => b.textContent.trim().startsWith(${JSON.stringify(label)}))`, 5000)
    await page.eval(`[...document.querySelectorAll(${JSON.stringify(sel)})].find((b) => b.textContent.trim().startsWith(${JSON.stringify(label)})).click()`)
  }
  const touch = async (page: Page, p: { x: number; y: number }, ms: number) => {
    await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [p] })
    await sleep(ms)
    await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  }
  const shot = async (page: Page, name: string) => {
    if (!SHOTS) return
    mkdirSync(SHOTS, { recursive: true })
    await sleep(300)
    writeFileSync(join(SHOTS, `${name}.png`), Buffer.from((await page.send('Page.captureScreenshot', {})).data, 'base64'))
  }
  const toast = (page: Page, text: string) => page.waitFor(`document.body.textContent.includes(${JSON.stringify(text)})`, 5000).then(() => true, () => false)

  for (const phone of [false, true]) {
    for (const light of [false, true]) {
      const name = `${phone ? 'phone' : 'desktop'}, ${light ? 'light' : 'dark'}`
      const file = `${phone ? 'phone' : 'desktop'}-${light ? 'light' : 'dark'}`
      const it = (what: string, ok: boolean, extra?: unknown) => check(`${name}: ${what}`, ok, extra)
      const ids = await fill()
      const page = await start(phone, light)
      it('the theme is the one asked for', (await page.eval<string>(`document.documentElement.dataset.mode`)) === (light ? 'light' : 'dark'))
      it('badges: Game and Public, Hidden, none', (await badges(page, 'Marble Run')) === 'Game,Public' && (await badges(page, 'Solar system')) === 'Hidden' && (await badges(page, 'Reading list')) === '' && (await badges(page, 'Garden planner')) === 'Public')
      it('no button in a button, and nothing wider than the window', await page.eval<boolean>(`!document.querySelector('button button') && document.querySelector('.art-body').scrollWidth <= document.querySelector('.art-body').clientWidth`))
      const target = await page.eval<number[]>(`(() => { const r = document.querySelector('.art-card-menu').getBoundingClientRect(); return [r.width, r.height] })()`)
      it('the ≡ is big enough to hit', target.every((n) => n >= (phone ? 44 : 32)), target)
      await shot(page, `gallery-${file}`)

      // The menu, every way there is.
      if (phone) {
        await touch(page, await at(page, `${cell('Marble Run')}.querySelector('.art-card-title')`), 750)
        it('holding a card opens its menu, not the card', (await menuThere(page)) && (await gallery(page)))
        await sleep(600)
        it('…also after letting go', (await menuThere(page)) && (await gallery(page)))
      } else {
        const p = await at(page, `${cell('Marble Run')}.querySelector('.art-card-title')`)
        for (const type of ['mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', { type, ...p, button: 'right', buttons: type === 'mousePressed' ? 2 : 0, clickCount: 1 })
        it('right-click opens the menu, not the card', (await menuThere(page)) && (await gallery(page)))
      }
      const list = await items(page)
      it('Open comes first, then what the viewer’s menu has', list[0] === 'Open' && ['Open in Xed', 'Copy share link', 'Share…', 'Unpublish', 'Rename…', 'Delete…'].every((x) => list.includes(x)) && !list.some((x) => x.startsWith('Publish')), list)
      it('the menu is on the screen', await page.eval<boolean>(`(() => { const r = document.querySelector('.ctx-menu').getBoundingClientRect(); return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight })()`))
      await shot(page, `menu-${file}`)
      await key(page, 'Escape', 27)
      it('Escape closes it', await menuThere(page, false))
      if (!phone) {
        for (const [what, k, code, mod] of [['the Menu key', 'ContextMenu', 93, 0], ['Shift+F10', 'F10', 121, 8]] as const) {
          await page.eval(`${cell('Marble Run')}.querySelector('.art-card').focus()`)
          await key(page, k, code, mod)
          const open = await menuThere(page)
          await sleep(150)
          it(`${what} opens it with the first item ready`, open && (await page.eval<string>(`document.activeElement.textContent`)).startsWith('Open'))
          await key(page, 'ArrowDown', 40)
          await key(page, 'Escape', 27)
          await menuThere(page, false)
          it('…and the card has the focus back', await page.eval<boolean>(`document.activeElement === ${cell('Marble Run')}.querySelector('.art-card')`))
        }
      }
      const burger = `${cell('Garden planner')}.querySelector('.art-card-menu')`
      if (phone) await touch(page, await at(page, burger), 40)
      else await page.click((await at(page, burger)).x, (await at(page, burger)).y)
      it('the ≡ opens it too', (await menuThere(page)) && (await gallery(page)))

      // Copying: one link at once, several to pick from.
      await pick(page, 'Copy share link')
      await page.waitFor(`document.querySelectorAll('.art-pick button').length === 2`, 5000)
      it('several links: a choice, saying what each shows and until when', /Only v1until removed/.test((await page.eval<string>(`document.querySelector('.art-pick').textContent`)).replace(/ · …\S{6}/g, '')), await page.eval(`document.querySelector('.art-pick').textContent`))
      await shot(page, `pick-link-${file}`)
      await press(page, '.art-pick button', 'Only v1')
      const wanted = listShares(1, ids.many).find((s) => s.kind === 'version')!
      it('…the picked one is copied whole', (await toast(page, 'Link copied')) && (await page.eval<string[]>('__copied')).at(-1) === `${origin}${wanted.url}`, await page.eval('__copied'))
      const menuOf = async (title: string) => {
        await page.eval(`${cell(title)}.querySelector('.art-card-menu').click()`)
        await menuThere(page)
      }
      await menuOf('Marble Run')
      await pick(page, 'Copy share link')
      await page.waitFor(`__copied.length === 2`, 5000)
      it('one link: copied at once', (await page.eval<string[]>('__copied'))[1] === `${origin}${listShares(1, ids.live)[0].url}`)

      // Unpublish and Publish.
      const url = `${origin}${listShares(1, ids.live)[0].url}`
      await menuOf('Marble Run')
      await pick(page, 'Unpublish')
      await page.waitFor(`${cell('Marble Run')}.textContent.includes('Hidden')`, 5000)
      it('Unpublish: the badge follows and the page is gone', (await badges(page, 'Marble Run')) === 'Game,Hidden' && (await fetch(url)).status === 404)
      await menuOf('Marble Run')
      const hiddenList = await items(page)
      it('…then there is Publish, and nothing to copy', hiddenList.includes('Publish') && !hiddenList.includes('Copy share link') && !hiddenList.includes('Unpublish'), hiddenList)
      await pick(page, 'Publish')
      await page.waitFor(`${cell('Marble Run')}.textContent.includes('Public')`, 5000)
      it('Publish: the same address works again', (await fetch(url)).status === 200)
      await menuOf('Solar system')
      await pick(page, 'Publish')
      await page.waitFor(`!!document.querySelector('.dlg')`, 5000)
      it('a link that follows the versions says first what becomes public', (await page.eval<string>(`document.querySelector('.dlg').textContent`)).includes('Every new version becomes public at once') && listShares(1, ids.hidden)[0].hidden)
      await shot(page, `publish-${file}`)
      await press(page, '.dlg .btn', 'Publish')
      await page.waitFor(`${cell('Solar system')}.textContent.includes('Public')`, 5000)
      it('…and then shows it', !listShares(1, ids.hidden)[0].hidden)
      await menuOf('Reading list')
      await pick(page, 'Publish…')
      await page.waitFor(`document.querySelector('.dlg')?.textContent.includes('Share publicly')`, 5000)
      it('without any link, Publish… is the share dialog, and makes none by itself', listShares(1, ids.plain).length === 0)
      await press(page, '.dlg .btn', 'Done')
      await page.waitFor(`!document.querySelector('.dlg')`, 5000)

      // Hiding one in the share dialog.
      await menuOf('Garden planner')
      await pick(page, 'Share…')
      await page.waitFor(`document.querySelectorAll('.art-share-link').length === 2`, 5000)
      await page.eval(`document.querySelector('.art-share-link .art-share-more').click()`)
      await menuThere(page)
      await pick(page, 'Hide')
      await page.waitFor(`document.querySelectorAll('.art-share-link .art-badge.is-hidden').length === 1`, 5000)
      it('the share dialog hides one link and says so', listShares(1, ids.many).filter((s) => s.hidden).length === 1)
      await page.eval(`document.querySelector('.art-share-link:has(.is-hidden)').scrollIntoView({ block: 'center' })`)
      await shot(page, `share-hidden-${file}`)
      await page.eval(`document.querySelector('.art-share-link:has(.is-hidden) .art-share-more').click()`)
      await menuThere(page)
      await pick(page, 'Show again')
      await page.waitFor(`[...document.querySelectorAll('.art-share-link .btn')].some((b) => b.textContent.trim() === 'Show')`, 5000)
      it('…a link that follows the versions asks before it shows again', listShares(1, ids.many).some((s) => s.hidden))
      await press(page, '.art-share-link .btn', 'Show')
      await page.waitFor(`!document.querySelector('.art-share-link .is-hidden')`, 5000)
      it('…and does', !listShares(1, ids.many).some((s) => s.hidden))
      await press(page, '.dlg .btn', 'Done')
      await page.waitFor(`!document.querySelector('.dlg')`, 5000)

      // The gallery follows what its menus do, and what happened elsewhere.
      await menuOf('Reading list')
      await pick(page, 'Rename…')
      await page.waitFor(`!!document.querySelector('.dlg input')`, 5000)
      await page.eval(`document.querySelector('.dlg input').select()`)
      await page.send('Input.insertText', { text: 'Books to read' })
      await press(page, '.dlg .btn', 'Rename')
      it('renamed in the gallery', await page.waitFor(`!!${cell('Books to read')}`, 5000).then(() => true, () => false))
      await deleteArtifact(1, ids.hidden)
      await menuOf('Solar system')
      it('one deleted meanwhile goes from the gallery', await page.waitFor(`!${cell('Solar system')}`, 5000).then(() => true, () => false))
      await pick(page, 'Mark as game')
      it('…and an action on it says why nothing happened', await toast(page, 'Deleted meanwhile'))
      await press(page, '.dlg .btn', 'OK')
      await addVersion(1, ids.live, { files: [{ path: 'x.txt', text: 'x' }], author: 'agent' })
      await menuOf('Marble Run')
      it('a newer version shows once its menu opens', await page.waitFor(`${cell('Marble Run')}.textContent.includes('v2')`, 5000).then(() => true, () => false))
      await pick(page, 'Delete…')
      await press(page, '.dlg .btn', 'Delete')
      it('deleted from the gallery', (await page.waitFor(`!${cell('Marble Run')}`, 5000).then(() => true, () => false)) && !getArtifact(1, ids.live) && (await fetch(url)).status === 404)
      // Pop-ups lie over the first card on a phone, for a few seconds.
      const title = await at(page, `${cell('Books to read')}.querySelector('.art-card-title')`)
      await page.waitFor(`!!document.elementFromPoint(${title.x}, ${title.y})?.closest('.art-card')`, 20_000)
      if (phone) await touch(page, await at(page, `${cell('Books to read')}.querySelector('.art-card-title')`), 40)
      else await page.click((await at(page, `${cell('Books to read')}.querySelector('.art-card-title')`)).x, (await at(page, `${cell('Books to read')}.querySelector('.art-card-title')`)).y)
      it('a plain click or tap opens the card', await page.waitFor(`!!document.querySelector('.art-viewer')`, 5000).then(() => true, () => false))
      it('no page errors', page.errors.length === 0, page.errors)
      await page.send('Page.close').catch(() => {})
    }
  }

  // From Git…: the folder with the app is found and filled in, and never put over the user's own.
  for (const phone of [false, true]) {
    const it = (what: string, ok: boolean, extra?: unknown) => check(`from Git, ${phone ? 'phone' : 'desktop'}: ${what}`, ok, extra)
    await fill()
    const page = await start(phone, false)
    const field = `document.querySelector('.art-git-form input[placeholder^="empty"]')`
    const value = () => page.eval<string>(`${field}.value`)
    const said = () => page.eval<string>(`document.querySelector('.art-git-found').textContent`)
    const settled = (text: string) => page.waitFor(`document.querySelector('.art-git-found')?.textContent.includes(${JSON.stringify(text)})`, 8000).then(() => true, () => false)
    const repo = async (name: string) => {
      await page.eval(`[...document.querySelectorAll('.art-git-picked .btn')].forEach((b) => b.click())`)
      await press(page, '.art-git-repos button', name)
    }
    const branch = async (name: string) => {
      await page.waitFor(`!document.querySelector('[aria-label="Branch"]').disabled`, 5000)
      await page.eval(`document.querySelector('[aria-label="Branch"]').click()`)
      await menuThere(page)
      await pick(page, name)
    }
    const type = async (text: string) => {
      await page.eval(`(${field}.focus(), ${field}.select())`)
      await page.send('Input.insertText', { text })
    }
    const slow = (ms: Record<string, number>) => page.eval(`window.__slow = ${JSON.stringify(ms)}`)
    const file = phone ? 'phone' : 'desktop'
    await press(page, '.art-btn', 'From Git…')

    await slow({ main: 1200 })
    await repo('octo/moon-farm')
    await page.waitFor(`!!document.querySelector('.art-git-found')`, 5000)
    it('says that it looks, and waits with making anything', (await settled('Looking')) && (await page.eval<boolean>(`document.querySelector('.art-git-form [type=submit]').disabled`)))
    it('one match is filled in, and said', (await settled('Found index.html in game.')) && (await value()) === 'game' && !(await page.eval<boolean>(`!!document.querySelector('.art-git-folders') || document.querySelector('.art-git-form [type=submit]').disabled`)), await said())
    it('…to a screen reader too, and nothing is made yet', (await page.eval<boolean>(`document.querySelector('.art-git-found').getAttribute('role') === 'status' && ${field}.getAttribute('aria-describedby') === document.querySelector('.art-git-found').id`)) && listArtifacts(1).length === 4)
    await shot(page, `git-one-${file}`)

    await slow({ next: 1500 })
    await branch('next')
    await page.waitFor(`${field}.value === ''`, 3000)
    await type('mine/own')
    it('another branch starts over; typed meanwhile: it can go ahead', !(await page.eval<boolean>(`document.querySelector('.art-git-form [type=submit]').disabled`)))
    it('…and what was found later doesn’t replace it', (await settled('Found index.html in site.')) && (await value()) === 'mine/own', await value())

    await slow({ main: 2500 })
    await branch('main')
    await sleep(300)
    await branch('source')
    it('a page that needs a build is said to', await settled('needs a build first'), await said())
    await shot(page, `git-build-${file}`)
    await sleep(3000)
    it('a late answer for the branch before is ignored', (await value()) === '' && (await said()).includes('needs a build first') && !(await said()).includes('game'), await said())

    await slow({})
    await repo('octo/tool-box')
    it('several: the best is filled in', (await settled('Found index.html in 4 folders. Taking dist.')) && (await value()) === 'dist', await said())
    const list = `[...document.querySelectorAll('.art-git-folders button')]`
    it('…with all of them to pick from', (await page.eval<string>(`${list}.map((b) => b.textContent + (b.getAttribute('aria-pressed') === 'true' ? '*' : '')).join()`)) === 'dist*,web,docs,The top folderneeds a build', await page.eval(`${list}.map((b) => b.textContent)`))
    await shot(page, `git-several-${file}`)
    await page.eval(`${list}[1].click()`)
    it('…picking fills it in, with what won’t come along', (await settled('../shared/base.css')) && (await value()) === 'web', await said())
    it('fits the dialog', await page.eval<boolean>(`(() => { const b = document.querySelector('.dlg-body'); return b.scrollWidth <= b.clientWidth && ${list}.every((x) => x.offsetHeight >= ${phone ? 40 : 24}) })()`))
    await shot(page, `git-outside-${file}`)

    await repo('octo/only-notes')
    it('none: says so', await settled('There is no index.html on this branch'), await said())
    await slow({ main: -1 })
    await repo('octo/moon-farm')
    it('the look fails: the form works as before', (await settled('Could not look through')) && !(await page.eval<boolean>(`document.querySelector('.art-git-form [type=submit]').disabled`)))
    await press(page, '.art-git-form [type=submit]', 'Make the artifact')
    it('…and the server names the folder', await page.waitFor(`document.querySelector('.art-git-form').textContent.includes('There is an index.html in game')`, 8000).then(() => true, () => false))
    await type('game')
    await press(page, '.art-git-form [type=submit]', 'Make the artifact')
    await page.waitFor(`!!document.querySelector('.art-viewer') && !document.querySelector('.dlg')`, 10_000)
    it('made from that folder', listArtifacts(1).some((a) => a.title === 'moon-farm' && a.git === 'octo/moon-farm@main'))

    // The same form, for an artifact that is there.
    await page.eval(`document.querySelector('.art-viewer .art-bar [aria-label="Back"]').click()`)
    await page.waitFor(`!!${cell('Reading list')}`, 5000)
    await slow({})
    await page.eval(`${cell('Reading list')}.querySelector('.art-card-menu').click()`)
    await menuThere(page)
    await pick(page, 'Link to Git…')
    await repo('octo/moon-farm')
    it('linking one that exists finds it as well', (await settled('Found index.html in game.')) && (await value()) === 'game')
    it('no page errors', page.errors.length === 0, page.errors)
    await page.send('Page.close').catch(() => {})
  }

  // An owner who is no admin: takes links down, puts none up.
  const page = await start(false, false, 2)
  await page.eval(`${cell('Not an admin')}.querySelector('.art-card-menu').click()`)
  await menuThere(page)
  const theirs = await items(page)
  check('not an admin: Unpublish, and no Share, Copy or Publish', theirs.includes('Unpublish') && !theirs.some((x) => /^(Share|Copy|Publish)/.test(x)), theirs)
  await pick(page, 'Unpublish')
  await page.waitFor(`${cell('Not an admin')}.textContent.includes('Hidden')`, 5000)
  await page.eval(`${cell('Not an admin')}.querySelector('.art-card-menu').click()`)
  await menuThere(page)
  check('…and once hidden, none of them', !(await items(page)).some((x) => /^(Share|Copy|Publish|Unpublish)/.test(x)))
} finally {
  await browser?.close()
  server.kill()
  git.stop()
  await sleep(300)
  rmSync(data, { recursive: true, force: true })
}
console.log(failed ? `${failed} failed` : 'artifacts-gallery-ui: ok')
process.exit(failed ? 1 : 0)
