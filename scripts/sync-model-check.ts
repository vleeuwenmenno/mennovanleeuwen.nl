// Model check of synced state (src/os/synced.ts with server/state.ts): runs the real client, one
// instance per page, against the real writeState/readState on a scratch database, over random and
// exhaustive interleavings of edits, saves arriving late, lost or out of order, answers lost,
// pages closed, reloaded or kept in the back/forward cache, two tabs, two devices, storage events
// delayed or dropped, accounts switched and signed out. Time, timers and the network are simulated,
// so a seed always gives the same run.
//
// Every schedule runs twice: as it is, and as a baseline without the closing save's `after` (the
// server before it ignored that field). Then:
//   - every save must get the same answer in both (accepted or refused, and the version number),
//     but for a closing save that takes the place of its page's own one instead of being refused;
//   - whenever the baseline ends with the user's last edit, so must the other;
//   - a save only ever replaces a version in place that its own page made;
//   - the open pages end up showing what the server has, and no account sees another's values.
// Edits are unique values, except in one part where a setting has only two (the order of edits then
// shows less, but an older value can come back). An edit undone before it was sent doesn't count, and
// neither does one the baseline lost while an older edit happened to leave the same value: those are
// counted apart. So are, for the two-valued setting, runs where a tap changed nothing in the baseline.
//
//   node scripts/sync-model-check.ts
//
//   RUNS=20000 SEED=1   random runs, and the first seed
//   DEPTH=5             length of the exhaustive part's schedules
//   BASE=<dir>          a checkout of another version (with node_modules) as the baseline instead
//   MIX=old-client      pages run BASE's client or this one at random, on this server
//   MIX=old-server      this client on BASE's server
//   SHOW="seed 12"      prints what happened in that run (a schedule's name, as failures list it)
//
// Exits 1 on any failure.

import { mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'vite'
import { check, finish } from './empires-harness.ts'
import { widgetStorageFixture } from './widget-storage-fixture.ts'

const HERE = fileURLToPath(new URL('..', import.meta.url))
const BASE = process.env.BASE ? resolve(process.env.BASE) : null
const MIX = process.env.MIX ?? ''
const RUNS = Number(process.env.RUNS ?? 3000)
const SEED = Number(process.env.SEED ?? 1)
const DEPTH = Number(process.env.DEPTH ?? 4)
const SHOW = process.env.SHOW
if (MIX && !BASE) throw new Error('MIX needs BASE')

// --- the real client, as a function that makes a new page's copy ----------------------------------

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any
const GLOBALS = ['window', 'document', 'localStorage', 'location', 'navigator', 'fetch', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'indexedDB', 'crypto', 'Event']
async function client(root: string): Promise<(globals: Record<string, unknown>) => Any> {
  const ENTRY = 'sync-entry.js'
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    root,
    build: { write: false, minify: false, target: 'esnext', lib: { entry: ENTRY, formats: ['iife'], name: 'Client', fileName: 'client' } },
    plugins: [
      {
        name: 'sync-entry',
        enforce: 'pre',
        resolveId: (id) => (id.endsWith(ENTRY) ? `\0${ENTRY}` : id === 'react' ? '\0react' : id.endsWith('/notify') ? '\0empty' : null),
        load(id) {
          if (id === '\0react') return 'export const useSyncExternalStore = (_, get) => get()'
          if (id === '\0empty') return 'export {}'
          if (id !== `\0${ENTRY}`) return null
          return `export { synced, startSync, pullAll } from ${JSON.stringify(join(root, 'src/os/synced.ts'))}\nexport { loadAccount, signOut } from ${JSON.stringify(join(root, 'src/os/account.ts'))}`
        },
      },
    ],
  })) as Any
  const code = [out].flat()[0].output[0].code as string
  const make = new Function(...GLOBALS, `${code}\nreturn Client`)
  return (globals) => make(...GLOBALS.map((n) => globals[n]))
}

// --- the real server ------------------------------------------------------------------------------

type Entry = { value: unknown; updatedAt: number; conflict?: boolean; amended?: boolean }
type StateServer = {
  read: (user: number) => Record<string, Entry>
  write: (user: number, key: string, body: Any) => Entry
  begin: () => void
  end: () => void
}
let clock = 0
const realNow = Date.now
const scratch: string[] = []
async function stateServer(root: string, strip = false): Promise<StateServer> {
  const data = mkdtempSync('/tmp/mvlos-sync-model-')
  scratch.push(data)
  process.env.DATA_DIR = data
  const { database } = await import(pathToFileURL(join(root, 'server/db.ts')).href)
  const { readState, writeState } = await import(pathToFileURL(join(root, 'server/state.ts')).href)
  const db = database()
  for (const id of [1, 2]) db.prepare('INSERT OR IGNORE INTO users (id, github_id, login, github_token, created_at, updated_at) VALUES (?, ?, ?, ?, 0, 0)').run(id, id, `u${id}`, 'x')
  const timed = <T>(f: () => T) => {
    Date.now = () => clock
    try {
      return f()
    } finally {
      Date.now = realNow
    }
  }
  return {
    read: (id) => readState({ id, admin: true }),
    write: (id, key, { after, writeId, ...body }) => timed(() => writeState({ id, admin: true }, key, strip ? body : { ...body, after, writeId })),
    // Nothing of a run stays: rolled back, which is also much faster than committing each save.
    begin: () => db.exec('BEGIN'),
    end: () => db.exec('ROLLBACK'),
  }
}

// --- one simulated world --------------------------------------------------------------------------

const rng = (seed: number) => {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

type Op = { op: string; r: number; q: number }
type Edit = { key: string; value: unknown; page: number; /** Requests made before it. */ at: number }
type Variant = { clients: ((g: Record<string, unknown>) => Any)[]; server: StateServer }
type Request = { page: Page; n: number; user: number | null; path: string; body?: Any; arrived: boolean; answer?: { status: number; body: Any }; done: boolean; settle: (r: Any) => void; fail: (e: Error) => void }
type Browser = { storage: Map<string, string>; uid: number | null; login: string | null }

const MERGE = 'games:m'
const PLAIN = 'k'
const drain = () => new Promise<void>((r) => setImmediate(r))

class Page {
  world: World
  id: number
  browser: Browser
  uid: number | null
  /** `cached`: in the back/forward cache. */
  state: 'live' | 'cached' | 'gone' = 'live'
  listeners = new Map<string, ((e: Any) => void)[]>()
  timers = new Map<number, { at: number; every: number; f: () => void }>()
  events: { key: string; newValue: string | null }[] = []
  requests = 0
  reload = false
  failed: Request[] = []
  mod: Any
  stores = new Map<string, Any>()
  /** The last edit made here, and what it replaced (for undo). */
  last: { edit: Edit; before: unknown } | null = null

  constructor(world: World, id: number, browser: Browser) {
    this.world = world
    this.id = id
    this.browser = browser
    this.uid = browser.uid
    let timer = 0
    let uuid = 0
    const on = (type: string, l: (e: Any) => void) => void this.listeners.set(type, [...(this.listeners.get(type) ?? []), l])
    const off = (type: string, l: (e: Any) => void) => void this.listeners.set(type, (this.listeners.get(type) ?? []).filter((x) => x !== l))
    const { storage } = browser
    const announce = (key: string, newValue: string | null) => {
      for (const p of world.pages) if (p !== this && p.browser === browser && p.state === 'live') p.events.push({ key, newValue })
    }
    const set = (key: string, value: string) => {
      if (storage.get(key) === value) return
      storage.set(key, value)
      announce(key, value)
    }
    const remove = (key: string) => void (storage.delete(key) && announce(key, null))
    const localStorage = new Proxy({} as Any, {
      get: (_, k) =>
        k === 'getItem' ? (key: string) => storage.get(key) ?? null : k === 'setItem' ? (key: string, v: string) => set(key, String(v)) : k === 'removeItem' ? remove : k === 'key' ? (i: number) => [...storage.keys()][i] ?? null : k === 'length' ? storage.size : undefined,
      ownKeys: () => [...storage.keys()],
      getOwnPropertyDescriptor: (_, k) => (storage.has(String(k)) ? { enumerable: true, configurable: true, value: storage.get(String(k)) } : undefined),
    })
    const addTimer = (f: () => void, ms: number, every: number) => (this.timers.set(++timer, { at: clock + (ms || 0), every, f }), timer)
    const clear = (n: number) => void this.timers.delete(n)
    const window: Any = { addEventListener: on, removeEventListener: off, dispatchEvent: (e: Any) => (this.fire(e.type, e), true), innerWidth: 1400, innerHeight: 900 }
    const document = {
      visibilityState: 'visible',
      title: '',
      addEventListener: on,
      removeEventListener: off,
      get cookie() {
        return [browser.login ? `mvlos_login=${browser.login}` : '', browser.uid ? `mvlos_uid=${browser.uid}` : ''].filter(Boolean).join('; ')
      },
      set cookie(c: string) {
        const m = /^mvlos_login=([^;]*)/.exec(c)
        if (m) browser.login = m[1] && !/max-age=0/i.test(c) ? decodeURIComponent(m[1]) : null
      },
    }
    class SimDate extends Date {
      static now() {
        return clock
      }
    }
    const make = world.variant.clients[Math.floor(world.pick(id) * world.variant.clients.length)]
    this.mod = make({
      window,
      document,
      localStorage,
      location: { pathname: '/', search: '', hash: '', href: 'http://x/', protocol: 'http:', origin: 'http://x', reload: () => (this.reload = true), assign() {} },
      navigator: {},
      fetch: (path: string, init: Any = {}) => world.fetch(this, path, init),
      setTimeout: (f: () => void, ms: number) => addTimer(f, ms, 0),
      clearTimeout: clear,
      setInterval: (f: () => void, ms: number) => addTimer(f, ms, ms),
      clearInterval: clear,
      Date: SimDate,
      indexedDB: widgetStorageFixture(() => (f) => f()),
      crypto: { randomUUID: () => `page-${id}-${++uuid}` },
      Event,
    })
    // One store that takes the server's copy on a conflict, and one that merges (a set of edits).
    this.stores.set(PLAIN, this.mod.synced(PLAIN, null))
    this.stores.set(MERGE, this.mod.synced(MERGE, [], { merge: (a: string[], b: string[]) => [...new Set([...a, ...b])].sort() }))
    this.mod.startSync()
    void this.mod.loadAccount()
  }
  fire(type: string, e: Any) {
    for (const l of this.listeners.get(type) ?? []) l(e)
  }
}

class World {
  pages: Page[] = []
  requests: Request[] = []
  browsers: Browser[] = [0, 1].map(() => ({ storage: new Map(), uid: 1, login: 'u1' }))
  /** The answer to every request, without values. */
  trace: string[] = []
  /** What happened, to read (SHOW). */
  log: string[] = []
  note(what: string) {
    if (SHOW) this.log.push(`${clock} ${what}`)
  }
  edits: Edit[] = []
  problems: string[] = []
  /** Open pages that ended up showing something else than the server has. */
  stale: string[] = []
  amends = 0
  /** Which page made each stored version (by user, key), as answered. */
  authors = new Map<string, number>()
  counter = 0
  variant: Variant
  /** Same answers for the same page in every variant. */
  pick: (page: number) => number
  toggles: boolean
  constructor(variant: Variant, pick: (page: number) => number, toggles: boolean) {
    this.variant = variant
    this.pick = pick
    this.toggles = toggles
  }

  open(b: number) {
    this.note(`p${this.pages.length} opens in browser ${b}`)
    this.pages.push(new Page(this, this.pages.length, this.browsers[b]))
  }
  get live() {
    return this.pages.filter((p) => p.state === 'live')
  }

  fetch(page: Page, path: string, init: Any): Promise<Any> {
    const uid = page.browser.uid
    if (path === '/api/me') return Promise.resolve({ ok: true, status: 200, json: async () => ({ authEnabled: true, user: uid ? { id: uid, login: `u${uid}`, name: null, avatar: null, admin: false, githubScopes: [] } : null, forges: [] }) })
    if (path === '/api/auth/logout') {
      page.browser.uid = null
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) })
    }
    if (init.headers['X-MvL-Account'] !== String(uid ?? 'visitor')) throw new Error('A page sent another account’s state')
    return new Promise((settle, fail) => {
      this.note(`p${page.id}#${page.requests + 1} sent ${init.body ?? path}`)
      this.requests.push({ page, n: ++page.requests, user: uid, path, body: init.body ? JSON.parse(init.body) : undefined, arrived: false, done: false, settle, fail })
    })
  }
  arrive(r: Request) {
    r.arrived = true
    const name = `p${r.page.id}#${r.n}`
    if (!r.user) return void (r.answer = { status: 401, body: { error: 'Sign in first' } })
    if (!r.body) {
      this.trace.push(`${name} read`)
      r.answer = { status: 200, body: this.variant.server.read(r.user) }
      return
    }
    const key = decodeURIComponent(r.path.replace('/api/state/', ''))
    this.note(`${name} arrives`)
    const slot = `${r.user} ${key}`
    const was = this.variant.server.read(r.user)[key]
    const got = this.variant.server.write(r.user, key, r.body)
    const inPlace = !got.conflict && was?.updatedAt === got.updatedAt
    // A save put in the place of its page's own one counts as refused: no other save may notice.
    this.trace.push(`${name} ${key} on ${r.body.base}: ${got.conflict || inPlace ? 'refused' : 'saved'} ${got.updatedAt}`)
    if (!got.conflict) {
      if (inPlace) {
        this.amends++
        if (this.authors.get(slot) !== r.page.id) this.problems.push(`${name} replaced a version page ${this.authors.get(slot)} made`)
      }
      this.authors.set(slot, r.page.id)
    }
    if (JSON.stringify(r.body.value ?? '').includes(`u${3 - r.user}:`)) this.problems.push(`${name}: a value of another account`)
    r.answer = { status: 200, body: got }
  }
  answer(r: Request) {
    r.done = true
    if (r.page.state !== 'live') return
    this.note(`p${r.page.id}#${r.n} answered ${JSON.stringify(r.answer!.body)}`)
    const { status, body } = structuredClone(r.answer!)
    r.settle({ ok: status < 400, status, json: async () => body })
  }

  async advance(ms: number) {
    const until = clock + ms
    for (;;) {
      let next: { page: Page; id: number; at: number } | null = null
      for (const page of this.live) for (const [id, t] of page.timers) if (t.at <= until && (!next || t.at < next.at)) next = { page, id, at: t.at }
      if (!next) break
      clock = Math.max(clock, next.at)
      const t = next.page.timers.get(next.id)!
      if (t.every) t.at = clock + t.every
      else next.page.timers.delete(next.id)
      t.f()
      await drain()
    }
    clock = until
  }

  edit(p: Page, key: string, r: number) {
    if (!p.uid || p.browser.uid !== p.uid) return
    const store = p.stores.get(key)
    const before = store.get()
    const value = `u${p.uid}:${this.toggles && key === PLAIN ? Math.floor(r * 2) : `e${++this.counter}`}`
    if (key === PLAIN && value === before) {
      // No change here, but it is what the user wants last (another variant may show the other value).
      this.edits.push({ key: `${p.uid} ${key}`, value, page: p.id, at: this.requests.length })
      p.last = null
      return
    }
    if (key === PLAIN && p.last && value === p.last.before) return this.undo(p)
    const edit = { key: `${p.uid} ${key}`, value, page: p.id, at: this.requests.length }
    this.edits.push(edit)
    p.last = { edit, before }
    this.note(`p${p.id} edits ${key}: ${JSON.stringify(before)} to ${value}`)
    store.set(key === MERGE ? [...before, value].sort() : value)
  }
  undo(p: Page) {
    const was = p.last
    p.last = null
    if (!was || !p.uid || was.edit.key !== `${p.uid} ${PLAIN}`) return
    const store = p.stores.get(PLAIN)
    // Already back at the value it replaced (its save was refused): nothing to do, but it is what the user wants last.
    if (store.get() === was.before) return void this.edits.push({ key: was.edit.key, value: was.before, page: p.id, at: this.requests.length })
    if (store.get() !== was.edit.value) return
    // Undone before anything of it was sent: as if it never happened. Otherwise an edit of its own.
    const sent = this.requests.slice(was.edit.at).some((r) => r.path.endsWith(`/${PLAIN}`) && r.body?.value === was.edit.value)
    const i = this.edits.indexOf(was.edit)
    if (!sent && i >= 0) this.edits.splice(i, 1)
    else this.edits.push({ key: was.edit.key, value: was.before, page: p.id, at: this.requests.length })
    this.note(`p${p.id} undoes ${was.edit.value}: ${JSON.stringify(was.before)}`)
    store.set(was.before)
  }

  async step({ op, r, q }: Op) {
    clock += 1
    const of = <T>(list: T[], x = r): T | undefined => list[Math.floor(x * list.length)]
    const waiting = () => this.requests.filter((x) => !x.arrived && !x.done)
    const p = of(this.live)
    if (op === 'edit' && p) this.edit(p, PLAIN, q)
    else if (op === 'editMerge' && p) this.edit(p, MERGE, q)
    else if (op === 'undo' && p) this.undo(p)
    else if (op === 'arrive') {
      const x = of(waiting())
      if (x) this.arrive(x)
    } else if (op === 'answer') {
      const x = of(this.requests.filter((x) => x.arrived && !x.done && x.page.state !== 'cached'))
      if (x) this.answer(x)
    } else if (op === 'lose') {
      // Never reaches the server.
      const x = of(waiting())
      if (x) {
        x.done = true
        this.note(`p${x.page.id}#${x.n} is lost`)
        // A page in the back/forward cache hears of it when it comes back.
        if (x.page.state === 'live') x.fail(new Error('offline'))
        else x.page.failed.push(x)
      }
    } else if (op === 'timeout') {
      // The page gives up on it, but it may still arrive (or already did).
      const x = of(this.requests.filter((x) => !x.done && x.page.state === 'live'))
      if (x) {
        this.note(`p${x.page.id}#${x.n} times out`)
        x.fail(new Error('timeout'))
        x.settle = x.fail = () => {}
        if (x.arrived) x.done = true
      }
    } else if (op === 'event') {
      const e = p?.events.shift()
      if (p && e) {
        this.note(`p${p.id} hears of ${e.key}: ${e.newValue}`)
        p.fire('storage', e)
      }
    } else if (op === 'dropEvent') {
      if (p?.events.shift()) this.note(`p${p.id} misses a storage event`)
    }
    else if (op === 'tick') await this.advance(q < 0.3 ? 300 : q < 0.8 ? 900 : 2500)
    else if (op === 'wait') await this.advance(30_000)
    else if (op === 'pull') void p?.mod.pullAll()
    else if (op === 'close' && p) this.close(p)
    else if (op === 'reload' && p) {
      this.close(p)
      this.open(this.browsers.indexOf(p.browser))
    } else if (op === 'cache' && p) {
      this.note(`p${p.id} goes into the back/forward cache`)
      p.fire('pagehide', { type: 'pagehide', persisted: true })
      p.state = 'cached'
      p.events = []
    } else if (op === 'back') {
      const c = of(this.pages.filter((x) => x.state === 'cached'))
      if (c) {
        c.state = 'live'
        this.note(`p${c.id} comes back`)
        for (const x of c.failed.splice(0)) x.fail(new Error('offline'))
        c.fire('pageshow', { type: 'pageshow', persisted: true })
        c.fire('visibilitychange', { type: 'visibilitychange' })
      }
    } else if (op === 'open' && this.live.length < 4) this.open(q < 0.65 ? 0 : 1)
    else if (op === 'switch') {
      const b = this.browsers[q < 0.7 ? 0 : 1]
      b.uid = b.uid === 1 ? 2 : 1
      b.login = `u${b.uid}`
    } else if (op === 'signOut' && p?.uid && p.browser.uid === p.uid) void p.mod.signOut()
    await this.settled()
  }
  close(p: Page) {
    this.note(`p${p.id} closes`)
    p.fire('pagehide', { type: 'pagehide', persisted: false })
    p.state = 'gone'
  }
  async settled() {
    await drain()
    for (let i = 0; i < 6; i++) {
      const again = this.live.filter((p) => p.reload)
      if (!again.length) return
      for (const p of again) {
        this.close(p)
        this.open(this.browsers.indexOf(p.browser))
      }
      await drain()
    }
  }

  /** Everything still out arrives (in an order of its own), and every browser opens the site again. */
  async end(random: () => number) {
    this.note('the end')
    for (const p of this.pages) if (p.state === 'cached') p.state = 'gone'
    for (const b of this.browsers) {
      b.uid = 1
      b.login = 'u1'
    }
    await this.settled()
    for (let i = 0; i < 14; i++) {
      if (i === 1) for (const [n, b] of this.browsers.entries()) if (!this.live.some((p) => p.browser === b)) this.open(n)
      for (let guard = 0; guard < 200; guard++) {
        const out = this.requests.filter((r) => !r.done)
        if (!out.length) break
        const r = out[Math.floor(random() * out.length)]
        if (r.arrived) this.answer(r)
        else this.arrive(r)
        await drain()
      }
      for (const p of this.live) while (p.events.length) p.fire('storage', p.events.shift())
      await this.advance(i < 6 ? 1000 : 31_000)
      await this.settled()
    }
    const server = this.variant.server.read(1)
    for (const p of this.live.filter((p) => p.uid === 1))
      for (const [key, store] of p.stores)
        if (server[key] && JSON.stringify(store.get()) !== JSON.stringify(server[key].value)) this.stale.push(`page ${p.id} shows ${JSON.stringify(store.get())}, the server has ${JSON.stringify(server[key].value)}`)
    for (const id of [1, 2]) if (JSON.stringify(this.variant.server.read(id)).includes(`u${3 - id}:`)) this.problems.push(`account ${id} has a value of the other`)
    // Whether each store ended with its last edit, and the merging one with which edits.
    const lastOf = (key: string) => this.edits.filter((e) => e.key === `1 ${key}`).at(-1)
    const last = lastOf(PLAIN)
    const kept = last ? JSON.stringify(server[PLAIN]?.value ?? null) === JSON.stringify(last.value) : null
    // Lost, but the server happens to hold the same value from an older edit (undone, switched back).
    const luck = !!kept && !this.requests.slice(last!.at).some((r) => r.path.endsWith(`/${PLAIN}`) && r.body?.value === last!.value && r.answer?.status === 200 && !r.answer.body.conflict)
    return { kept, luck, value: server[PLAIN]?.value, last: last?.value, merged: JSON.stringify(server[MERGE]?.value ?? null) }
  }
}

// --- comparing ------------------------------------------------------------------------------------

type Result = Awaited<ReturnType<World['end']>> & { trace: string[]; log: string[]; problems: string[]; stale: string[]; amends: number }
async function run(variant: Variant, schedule: Op[], seed: number, toggles: boolean): Promise<Result> {
  clock = 1_000_000
  variant.server.begin()
  try {
    const picks = rng(seed ^ 0x5bd1e995)
    const pages = Array.from({ length: 200 }, picks)
    const w = new World(variant, (page) => pages[page % 200], toggles)
    w.open(0)
    await w.settled()
    for (const op of schedule) await w.step(op)
    const end = await w.end(rng(seed ^ 0x9e3779b9))
    return { ...end, trace: w.trace, log: w.log, problems: w.problems, stale: w.stale, amends: w.amends }
  } finally {
    variant.server.end()
  }
}

const here = await client(HERE)
const base = BASE ? await client(BASE) : here
const server = await stateServer(HERE)
const baseServer = BASE ? await stateServer(BASE) : { ...server, write: (u: number, k: string, { after: _, writeId: __, ...body }: Any) => server.write(u, k, body) }
const BEFORE: Variant = { clients: [base], server: baseServer }
const AFTER: Variant = { clients: MIX === 'old-client' ? [base, here] : [here], server: MIX === 'old-server' ? baseServer : server }

type Tally = { runs: number; worse: string[]; answers: string[]; problems: string[]; stale: string[]; staleBefore: number; luck: string[]; chance: number; apart: number; lostBefore: number; lostAfter: number; fixed: number; amended: number }
const tally = (): Tally => ({ runs: 0, worse: [], answers: [], problems: [], stale: [], staleBefore: 0, luck: [], chance: 0, apart: 0, lostBefore: 0, lostAfter: 0, fixed: 0, amended: 0 })
async function compare(t: Tally, name: string, schedule: Op[], seed: number, toggles = false) {
  const a = await run(BEFORE, schedule, seed, toggles)
  const b = await run(AFTER, schedule, seed, toggles)
  t.runs++
  if (b.amends) t.amended++
  if (a.stale.length) t.staleBefore++
  if (a.kept === false) t.lostBefore++
  if (b.kept === false) t.lostAfter++
  if (a.kept === false && b.kept) t.fixed++
  // With two values, undo or a switch turned back can mean the opposite where the page showed the
  // other value: then the user wanted something else in the two runs, and they don't compare.
  if (toggles && a.last !== b.last) t.apart++
  else if (a.luck && b.kept === false) t.luck.push(name)
  // Nor is a tap the same save in both: to a page that shows an older value it can change nothing,
  // where with the right one it is saved, and can then win from a later edit. Counted, not a failure.
  else if (toggles && a.kept && b.kept === false) t.chance++
  else if ((a.kept && b.kept === false) || a.merged !== b.merged) t.worse.push(name)
  if (a.trace.join('\n') !== b.trace.join('\n')) t.answers.push(name)
  if (SHOW === name) for (const [w, { log, trace: _, ...r }] of [['before', a], ['now', b]] as const) console.log(`--- ${name}, ${w}\n${log.join('\n')}\n`, r)
  if (b.problems.length) t.problems.push(`${name}: ${b.problems[0]}`)
  // The baseline has a few of these of its own: a storage event that never came.
  // And a page of an older client may go on showing its value until the next change, as it did.
  if (b.stale.length > a.stale.length && MIX !== 'old-client') t.stale.push(`${name}: ${b.stale[0]}`)
  return { a, b }
}
const none = (what: string, found: string[]) => {
  check(what, found.length === 0)
  for (const f of found.slice(0, 5)) console.log(`    ${f}`)
}
const report = (what: string, t: Tally) => {
  console.log(`  ${what}: ${t.runs} runs; last edit lost in ${t.lostBefore} before, ${t.lostAfter} now (${t.fixed} saved); a closing save replaced its page's own in ${t.amended}${t.luck.length ? `; in ${t.luck.length} the baseline lost it too, but an older edit had the same value (${t.luck.slice(0, 3).join(', ')})` : ''}${t.chance ? `; in ${t.chance} the baseline kept it, a tap having changed nothing there` : ''}${t.apart ? `; ${t.apart} not compared (the last edit itself differs)` : ''}`)
  none(`${what}: never loses a last edit the baseline keeps${t.chance ? ' (but for those)' : ''}`, t.worse)
  none(`${what}: only its own page's version is ever replaced, and accounts stay apart`, t.problems)
  none(`${what}: pages end up showing what the server has (${t.staleBefore} runs of the baseline don't)`, t.stale)
}

const op = (op: string, r = 0, q = 0.5): Op => ({ op, r, q })

// The loss itself: A is out, B is sent on closing, A lands first.
{
  const schedule = [op('arrive'), op('answer'), op('edit'), op('tick'), op('edit'), op('close'), op('arrive'), op('arrive')]
  const { a, b } = await compare(tally(), 'closing', schedule, 1)
  check('closing with a save out: the baseline loses the closing edit', !BASE || a.kept === false, a)
  check(MIX ? 'closing with a save out: ran' : 'closing with a save out: the closing edit is kept', !!MIX || b.kept === true, b)
}

// Every schedule of DEPTH steps after "A is out, B is made", from these.
{
  const steps = [op('arrive', 0), op('arrive', 0.99), op('answer', 0), op('timeout', 0), op('close', 0), op('reload', 0), op('cache', 0), op('back'), op('edit', 0.99), op('open', 0, 0), op('open', 0, 0.9), op('pull', 0.99), op('tick'), op('event', 0.99)]
  const t = tally()
  const start = [op('arrive'), op('answer'), op('edit'), op('tick'), op('edit')]
  for (let i = 0; i < steps.length ** DEPTH; i++) {
    const tail: Op[] = []
    for (let d = 0, n = i; d < DEPTH; d++, n = Math.floor(n / steps.length)) tail.push(steps[n % steps.length])
    await compare(t, tail.map((o) => `${o.op}${o.r ? '+' : ''}${o.op === 'open' ? (o.q ? 'B' : 'A') : ''}`).join(' '), [...start, ...tail], i)
  }
  report(`every schedule of ${DEPTH} steps`, t)
  if (!MIX) none(`every schedule of ${DEPTH} steps: each save is answered as before`, t.answers)
}

const WEIGHTS: [string, number][] = [['edit', 9], ['editMerge', 3], ['undo', 2], ['arrive', 12], ['answer', 9], ['lose', 1.5], ['timeout', 1.5], ['event', 6], ['dropEvent', 0.7], ['tick', 9], ['wait', 1], ['pull', 3], ['close', 2.5], ['reload', 2.5], ['cache', 2], ['back', 2.5], ['open', 3]]
const ACCOUNTS: [string, number][] = [['switch', 1.2], ['signOut', 0.7]]
const random = (seed: number, weights: [string, number][]) => {
  const next = rng(seed)
  const total = weights.reduce((n, [, w]) => n + w, 0)
  return Array.from({ length: 10 + Math.floor(next() * 45) }, () => {
    let x = next() * total
    return { op: weights.find(([, w]) => (x -= w) < 0)![0], r: next(), q: next() }
  })
}
for (const [what, weights, toggles, share] of [
  ['random', WEIGHTS, false, 0.6],
  ['random, with accounts switching', [...WEIGHTS, ...ACCOUNTS], false, 0.2],
  ['random, with a two-valued setting', WEIGHTS, true, 0.2],
] as [string, [string, number][], boolean, number][]) {
  const t = tally()
  const n = Math.ceil(RUNS * share)
  for (let seed = SEED; seed < SEED + n; seed++) await compare(t, `seed ${seed}`, random(seed, weights), seed, toggles)
  report(`${what}, seeds ${SEED} to ${SEED + n - 1}`, t)
  if (!toggles && !MIX) none(`${what}: each save is answered as before`, t.answers)
}

for (const dir of scratch) rmSync(dir, { recursive: true, force: true })
finish()
