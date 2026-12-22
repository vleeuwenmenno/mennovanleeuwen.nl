import { ARTIFACT_SAVE_LIMITS, isSaveKey, utf8Bytes, type ArtifactSaves, type PutSaveRequest, type PutSaveResponse, type SaveStamps } from './artifacts.ts'

// The browser side of an artifact's saves, without the browser: what one account's page holds of one
// artifact's saved data, the messages its sandboxed frame sends, and the writes to the server
// (server/artifactSaves.ts). src/apps/ArtifactFrame.tsx wires it to the window, scripts/artifacts-storage.ts
// drives it directly.
//
// Nothing is answered from data that was never loaded: the frame only gets its address once open()
// has succeeded, so a page can't take "not loaded" for "no save" and write over the real one.
// Writes go to memory at once and to the server one at a time, the newest value of each key, at
// most once per MIN_GAP_MS per key.
//
// A page that was away (a phone suspends an installed app for days) holds old progress. Once it has
// been hidden for STALE_MS, nothing is sent until the server has said whether someone else saved
// since; if so the player chooses which one stays.

const DEBOUNCE_MS = 300
const MIN_GAP_MS = 2000
const REFUSED_WAIT_MS = 30_000
const LOAD_TIMEOUT_MS = 8000
const LOAD_RETRY_MS = [1000, 3000]
const STALE_MS = 5000
/** A keepalive request's bodies may only be 64 KB together. */
const KEEPALIVE_BYTES = 60 * 1024

/** `status` is the HTTP status; 0 when the server was not reached. */
export class SaveError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export type SaveTransport = {
  load: (signal: AbortSignal) => Promise<ArtifactSaves>
  /** Without it, a page that was away just carries on. */
  stamps?: (signal: AbortSignal) => Promise<{ stamps: SaveStamps }>
  put: (req: PutSaveRequest, keepalive: boolean) => Promise<PutSaveResponse>
  clear: () => Promise<void>
}

export function httpSaves(artifactId: string, request: (url: string, init: RequestInit) => Promise<Response>): SaveTransport {
  const url = `/api/artifacts/${encodeURIComponent(artifactId)}/saves`
  async function call<T>(init: RequestInit, query = ''): Promise<T> {
    let res: Response
    try {
      res = await request(url + query, init)
    } catch (e) {
      throw new SaveError(0, e instanceof Error ? e.message : 'Not reached')
    }
    const body = (await res.json().catch(() => null)) as (T & { error?: string }) | null
    if (!res.ok || !body) throw new SaveError(res.ok ? 0 : res.status, body?.error ?? `Request failed (${res.status})`)
    return body
  }
  return {
    load: (signal) => call<ArtifactSaves>({ signal }),
    stamps: (signal) => call<{ stamps: SaveStamps }>({ signal }, '?stamps'),
    put: (req, keepalive) => call<PutSaveResponse>({ method: 'PUT', keepalive, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(req) }),
    clear: async () => void (await call({ method: 'DELETE' })),
  }
}

/** Where unsent writes survive the page: browser storage of this account only; it may be blocked. */
export type SaveStash = {
  list: () => [key: string, value: string, at: number][]
  set: (key: string, value: string, at: number) => void
  /** Removes the key's stashed write unless it is newer than `upTo`. */
  remove: (key: string, upTo: number) => void
}

export type SaveStoreOptions = {
  transport: SaveTransport
  stash?: SaveStash
  /** A save could not be stored (too big, too many, storage full). Said once per store. */
  onRefused?: (message: string) => void
  /** A value reached the server (null: everything was cleared), for the browser's other tabs. */
  announce?: (change: [string, string] | null) => void
  loadTimeoutMs?: number
  loadRetryMs?: number[]
  minGapMs?: number
  /** Hidden at least this long counts as having been away. */
  staleMs?: number
  /** Someone else saved while this page was away. 'load': theirs; 'keep': this page's; 'pass': nothing is
   * running on the data any more, so just carry on. */
  onNewer?: () => Promise<'load' | 'keep' | 'pass'>
  /** 'load' was chosen: what runs on the old data has to start again. */
  onReload?: () => void
}

type Entry = {
  /** null: nothing stored (a write that was refused and had nothing before it) */
  value: string
  bytes: number
  /** When the page set it (0: it came from the server) */
  at: number
  seq: number
  dirty: boolean
  /** Not to be sent before */
  due: number
  sentAt: number
}

export type SaveStore = ReturnType<typeof createSaveStore>

export function createSaveStore(o: SaveStoreOptions) {
  const writer = crypto.randomUUID()
  const entries = new Map<string, Entry>()
  const minGap = o.minGapMs ?? MIN_GAP_MS
  let seq = 0
  let loaded = false
  let disposed = false
  let told = false
  let failures = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let sending: Promise<void> | null = null
  let opening: Promise<boolean> | null = null
  let clearing = false
  /** The server's stamp of each key as of the last load or write of this page. */
  const known = new Map<string, string>()
  const staleMs = o.staleMs ?? STALE_MS
  let hiddenAt: number | null = null
  /** When the page went away, until the server has been asked (and the player, if need be). */
  let held: number | null = null
  let checking = false
  let again = false
  let checks = 0
  let checkTimer: ReturnType<typeof setTimeout> | undefined
  let stashTimer: ReturnType<typeof setTimeout> | undefined

  /** Since when writes must wait, or null when they may go. */
  const away = () => held ?? (o.transport.stamps && loaded && hiddenAt !== null && Date.now() - hiddenAt >= staleMs ? hiddenAt : null)

  /** Keeps what is unsent in browser storage. A held write is dated to when the page went away, so
   * sent by a later visit it never beats what another device saved meanwhile. */
  function stashAll() {
    const since = away()
    for (const [key, e] of entries) if (e.dirty) o.stash?.set(key, e.value, since === null ? e.at : Math.min(e.at, since))
  }

  const entry = (value: string, key: string, at: number, dirty: boolean): Entry => ({ value, bytes: utf8Bytes(key) + utf8Bytes(value), at, seq: ++seq, dirty, due: 0, sentAt: 0 })

  const size = () => {
    let n = 0
    for (const e of entries.values()) n += e.bytes
    return n
  }

  function refuse(message: string) {
    if (told) return
    told = true
    o.onRefused?.(message)
  }

  /** The dirty key to send first. */
  function next(): [string, Entry] | null {
    let best: [string, Entry] | null = null
    for (const [key, e] of entries) if (e.dirty && (!best || e.due < best[1].due)) best = [key, e]
    return best
  }

  function schedule() {
    clearTimeout(timer)
    const n = next()
    if (!n || sending || disposed || clearing || away() !== null) return
    timer = setTimeout(() => void send(), Math.max(0, n[1].due - Date.now()))
  }

  const request = (key: string, e: Entry): PutSaveRequest => ({ key, value: e.value, writer, seq: e.seq, age: Math.max(0, Date.now() - e.at) })

  function send(): Promise<void> {
    if (sending) return sending
    const n = next()
    if (!n || disposed || clearing || away() !== null) return Promise.resolve()
    const [key, e] = n
    const sent = { seq: e.seq, at: e.at, value: e.value }
    e.sentAt = Date.now()
    // Kept before it goes: a session that ends on this very request takes the tab's right to write with it.
    o.stash?.set(key, e.value, e.at)
    sending = o.transport
      .put(request(key, e), false)
      .then(
        (res) => {
          failures = 0
          const now = entries.get(key)
          o.stash?.remove(key, sent.at)
          if (!now || now.seq !== sent.seq) return
          now.dirty = false
          if (!res.stale) known.set(key, `${writer}:${sent.seq}`), o.announce?.([key, sent.value])
          // Something newer was saved elsewhere (or the data was cleared): that is the value now.
          else if (typeof res.value === 'string') entries.set(key, entry(res.value, key, 0, false))
          else entries.delete(key)
        },
        (err: unknown) => {
          const status = err instanceof SaveError ? err.status : 0
          const now = entries.get(key)
          if (status === 413 || status === 400 || status === 404) {
            // Not storable: the page keeps it for this visit; its next change of the key tries again.
            if (status === 413) refuse(err instanceof Error ? err.message : 'Storage is full')
            if (now && now.seq === sent.seq) now.dirty = false
            if (now) now.sentAt = Date.now() + REFUSED_WAIT_MS
            o.stash?.remove(key, sent.at)
            return
          }
          // Offline, a server error or too often: later, all of it.
          const wait = Math.min(60_000, 1000 * 2 ** failures++)
          for (const x of entries.values()) if (x.dirty) x.due = Math.max(x.due, Date.now() + wait)
          stashAll()
        },
      )
      .finally(() => {
        sending = null
        schedule()
      })
    return sending
  }

  /** Sends what is waiting now; stops at the first failure. */
  async function drain() {
    for (const e of entries.values()) if (e.dirty) e.due = 0
    const before = failures
    while (next() && !disposed && !clearing && away() === null && failures <= before) await send()
  }

  async function loadOnce() {
    const abort = new AbortController()
    let timeout: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<never>((_, reject) => {
      timeout = setTimeout(() => {
        abort.abort()
        reject(new SaveError(0, 'The server took too long'))
      }, o.loadTimeoutMs ?? LOAD_TIMEOUT_MS)
    })
    const since = seq
    try {
      const { saves, stamps } = await Promise.race([o.transport.load(abort.signal), late])
      if (away() === null) {
        known.clear()
        for (const [key, stamp] of stamps ?? []) known.set(key, stamp)
      }
      // What this page set meanwhile (or still has to send) stays.
      const keep = (e: Entry | undefined) => !!e && (e.dirty || (e.at > 0 && e.seq > since))
      const found = new Set<string>()
      for (const [key, value] of saves) {
        found.add(key)
        if (!keep(entries.get(key))) entries.set(key, entry(value, key, 0, false))
      }
      for (const [key, e] of entries) if (!found.has(key) && !keep(e)) entries.delete(key)
      loaded = true
    } finally {
      clearTimeout(timeout)
    }
  }

  async function openNow(): Promise<boolean> {
    // Writes an earlier visit could not send go first, so the server decides what is newest.
    for (const [key, value, at] of o.stash?.list() ?? []) if (!entries.get(key)?.dirty && isSaveKey(key)) entries.set(key, entry(value, key, at, true))
    const retries = o.loadRetryMs ?? LOAD_RETRY_MS
    for (let attempt = 0; !disposed; attempt++) {
      try {
        // A write that can't get out doesn't keep the saves from loading.
        await Promise.race([drain(), new Promise((r) => setTimeout(r, o.loadTimeoutMs ?? LOAD_TIMEOUT_MS))])
        await loadOnce()
        schedule()
        return true
      } catch (err) {
        const status = err instanceof SaveError ? err.status : 0
        if (attempt >= retries.length || (status >= 400 && status < 500 && status !== 429)) return false
        await new Promise((r) => setTimeout(r, retries[attempt]))
      }
    }
    return false
  }

  /** Whether another page has written (or cleared) since this one last saw the server. */
  function newer(server: Map<string, string>) {
    for (const [key, stamp] of server) if (!stamp.startsWith(`${writer}:`) && known.get(key) !== stamp) return true
    for (const key of known.keys()) if (!server.has(key)) return true
    return false
  }

  /** "Keep this one": this page's values go over the other's, as writes made now. */
  function keep(server: Map<string, string>) {
    for (const [key, e] of entries) {
      const stamp = server.get(key)
      if (e.dirty || stamp !== known.get(key)) Object.assign(e, { dirty: true, at: Date.now(), seq: ++seq, due: 0 })
    }
    known.clear()
    for (const [key, stamp] of server) known.set(key, stamp)
  }

  /** "Load it": this page's unsent writes go, and nothing counts as loaded until open() has run again. */
  function drop() {
    for (const [key, e] of entries) if (e.dirty) o.stash?.remove(key, Infinity)
    entries.clear()
    known.clear()
    loaded = false
  }

  function release() {
    held = null
    checks = 0
    schedule()
  }

  async function check(): Promise<void> {
    clearTimeout(checkTimer)
    if (checking || disposed || held === null || !o.transport.stamps) return void (again = checking)
    checking = true
    again = false
    let reload = false
    try {
      const abort = new AbortController()
      const late = setTimeout(() => abort.abort(), o.loadTimeoutMs ?? LOAD_TIMEOUT_MS)
      const server = new Map((await o.transport.stamps(abort.signal).finally(() => clearTimeout(late))).stamps)
      const choice = newer(server) ? await (o.onNewer?.() ?? Promise.resolve('pass' as const)) : 'pass'
      if (disposed) return
      if (choice === 'keep') keep(server)
      if (choice === 'load') (reload = true), drop()
      // Away once more while the question was open: ask the server once more before anything goes.
      if (reload || !again) release()
    } catch (err) {
      // Deleted meanwhile: there is nothing to protect. Otherwise hold on, and ask again.
      if (err instanceof SaveError && err.status === 404) release()
      else checkTimer = setTimeout(() => void check(), Math.min(60_000, 1000 * 2 ** checks++))
    } finally {
      checking = false
    }
    if (reload) o.onReload?.()
    else if (again && held !== null) void check()
  }

  return {
    /** Loads (again) from the server. False: unknown, so no page should run on it. */
    open(): Promise<boolean> {
      opening ??= openNow().finally(() => (opening = null))
      return opening
    },
    loaded: () => loaded && !disposed,
    /** Bytes held (null before the first load). */
    bytes: () => (loaded ? size() : null),
    get: (key: string): string | null => entries.get(key)?.value ?? null,
    /** False (and said once) when it can't be kept. */
    set(key: string, value: string): { ok: true } | { ok: false; error: string } {
      const fail = (error: string) => {
        refuse(error)
        return { ok: false as const, error }
      }
      if (!loaded || disposed) return { ok: false, error: 'Not loaded' }
      const old = entries.get(key)
      // A page saving every frame: nothing to do until it changes.
      if (old && old.value === value) return { ok: true }
      if (value.length > ARTIFACT_SAVE_LIMITS.valueBytes) return fail(`A saved value may be at most ${ARTIFACT_SAVE_LIMITS.valueBytes / 1024} KB`)
      const e = entry(value, key, Date.now(), true)
      const vb = e.bytes - utf8Bytes(key)
      if (vb > ARTIFACT_SAVE_LIMITS.valueBytes) return fail(`A saved value may be at most ${ARTIFACT_SAVE_LIMITS.valueBytes / 1024} KB`)
      if (!old && entries.size >= ARTIFACT_SAVE_LIMITS.keys) return fail(`An artifact may save at most ${ARTIFACT_SAVE_LIMITS.keys} keys`)
      if (e.bytes > (old?.bytes ?? 0) && size() - (old?.bytes ?? 0) + e.bytes > ARTIFACT_SAVE_LIMITS.totalBytes) return fail(`An artifact may save at most ${ARTIFACT_SAVE_LIMITS.totalBytes / 1024 / 1024} MB`)
      e.sentAt = old?.sentAt ?? 0
      e.due = old?.dirty ? old.due : Math.max(Date.now() + DEBOUNCE_MS, e.sentAt + minGap)
      entries.set(key, e)
      schedule()
      // Saved as the tab was hidden: a phone may end it before this is sent.
      if (hiddenAt !== null && away() === null) o.stash?.set(key, value, e.at)
      else if (away() !== null)
        stashTimer ??= setTimeout(() => {
          stashTimer = undefined
          stashAll()
        }, 1000)
      return { ok: true }
    },
    /** Another tab saved this. */
    heard(key: string, value: string) {
      if (loaded && !entries.get(key)?.dirty) entries.set(key, entry(value, key, 0, false))
    },
    /** Another tab cleared everything. */
    wiped() {
      for (const key of entries.keys()) o.stash?.remove(key, Infinity)
      entries.clear()
    },
    /** Send what is waiting, now (a frame closed, the tab hidden). */
    flush: () => drain(),
    /** The tab is hidden: a phone may end it without a word, so what is unsent is kept, then sent. */
    hide() {
      if (disposed) return
      stashAll()
      hiddenAt ??= Date.now()
      void drain()
    },
    /** Visible again (or the network is back): after being away, ask before sending anything. */
    show() {
      if (disposed) return
      if (hiddenAt !== null) {
        held = away()
        hiddenAt = null
      }
      if (held !== null) void check()
      else schedule()
    },
    /** Writes are waiting for that answer. */
    holding: () => away() !== null,
    /** The page is going away: keep what is unsent, and send what fits in keepalive requests. */
    leave() {
      if (disposed) return
      stashAll()
      hiddenAt ??= Date.now()
      // Made while away: only the stash has it, for the next visit to send if nothing newer is there.
      if (away() !== null) return
      let room = KEEPALIVE_BYTES
      for (const [key, e] of entries) {
        if (!e.dirty) continue
        const req = request(key, e)
        const n = utf8Bytes(JSON.stringify(req))
        if (n > room) continue
        room -= n
        o.transport.put(req, true).then(
          (res) => {
            if (!res.stale) known.set(key, `${writer}:${req.seq}`)
            o.stash?.remove(key, e.at)
          },
          () => {},
        )
      }
    },
    async clear() {
      clearing = true
      clearTimeout(timer)
      try {
        await sending
        await o.transport.clear()
        for (const [key] of o.stash?.list() ?? []) o.stash?.remove(key, Infinity)
        this.wiped()
        known.clear()
        o.announce?.(null)
      } finally {
        clearing = false
        schedule()
      }
    },
    /** The account changed: nothing more is sent. */
    dispose() {
      disposed = true
      clearTimeout(timer)
      clearTimeout(checkTimer)
      clearTimeout(stashTimer)
      entries.clear()
    },
  }
}

/**
 * One `message` event for a frame: answers it when it is a storage message from that very frame.
 * `store` null: not loaded, so nothing is answered. The artifact is the store's, never the message's.
 */
export function frameMessage(event: { source: unknown; data: unknown }, frame: unknown, store: SaveStore | null, reply: (message: Record<string, unknown>) => void) {
  if (!frame || event.source !== frame || !store?.loaded()) return
  try {
    const data = event.data
    if (!data || typeof data !== 'object') return
    const { mvl, op, key, value } = data as Record<string, unknown>
    if (mvl !== 'storage' || typeof key !== 'string') return
    if (op === 'get') reply({ mvl: 'storage', key, value: isSaveKey(key) ? store.get(key) : null })
    else if (op === 'set' && typeof value === 'string' && isSaveKey(key)) {
      const result = store.set(key, value)
      // Another mvl, so a page waiting for a value does not take it for one.
      if (!result.ok) reply({ mvl: 'storage-error', key, error: result.error })
    }
  } catch {
    /* whatever a page sends, the desktop carries on */
  }
}
