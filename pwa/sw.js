// MvL OS service worker. Generated at build time: VERSION, PRECACHE and BUILT are filled in by the
// Vite plugin in vite.config.ts, so every release ships a different worker and visitors are
// offered the update.
//
// - What booting the desktop and the Agents page needs (the page, the entry script and the scripts
//   and CSS it loads up front, the OS's fonts, icons) is cached up front, so they boot offline.
//   The rest of the build (games, big apps) is cached the first time it is used.
// - Pages: from the network, but the cached page after 2.5 s without an answer, or offline. Inside
//   the native apps (Android and iOS, `IN_APP` below) the cached page at once, and the worker checks
//   for a release in the background: a slow phone network never holds up the start. A new release
//   is offered as an update either way (src/os/pwa.ts).
// - Hashed /assets/: cache first (they never change under the same name). A release reuses the
//   ones already cached and downloads only those that changed.
// - Data snapshots (*.json): network first.
// - /api/*, Agents shared links (/s/*), artifacts (/a/*), an artifact's own page (/app/*) and other
//   sites: always the network, never cached (a link that was revoked must stop showing, offline too;
//   an artifact's page carries its private title).
// - A share to the installed Agents app (POST /agents/share, the share_target in
//   public/agents.webmanifest) is kept here for the page, which opens a new chat with it.

const VERSION = '__VERSION__'
const PRECACHE = __PRECACHE__
// Every hashed file of this build (/assets/…): what the runtime cache may keep (see activate).
const BUILT = new Set(__BUILT__)
const SHELL = `mvlos-shell-${VERSION}`
const RUNTIME = 'mvlos-runtime'
// The native apps (src/os/nativeApp.ts) register the worker as /sw.js?app=1 (src/os/pwa.ts): their
// WebView's own user agent does not always reach a worker. The user agent counts too where it does.
const IN_APP = new URL(self.location.href).searchParams.has('app') || / MvL(?:OS|Agents)App\/[\w.-]+$/.test(self.navigator.userAgent)
// How long a page waits for the network before the cached one is used (outside the apps).
const PAGE_TIMEOUT = 2500
// The server sends Vary: Accept-Encoding with its compressed files. A cached body is already
// decoded, so the encoding a request would accept must not stop it from matching.
const MATCH = { ignoreVary: true }

// A hashed file (/assets/name-<hash>.js) never changes under its name, so one kept from an earlier
// release (its shell cache, or the runtime cache) is reused rather than downloaded again: a release
// only downloads what changed. Like cache.addAll, all or nothing: every file is in hand before any is
// stored, and a failure fails the install, so the release that is running stays as it was.
//
// A cache that already existed under this name is left as it is when the install fails. It can only
// come from an install of this same worker: VERSION covers the worker's code and the file list, and
// the browser doesn't install a byte-identical worker again. Either that install finished (and this
// one only rewrites the same files) or it failed (and never took over). Only an install that
// succeeds, after every file is stored, can lead to activation, so a half-filled shell is never used.
async function precache() {
  const existed = await caches.has(SHELL)
  const cache = await caches.open(SHELL)
  try {
    const got = await Promise.all(
      PRECACHE.map(async (url) => {
        if (url.startsWith('/assets/')) {
          const kept = await caches.match(url, MATCH)
          if (kept && kept.ok && kept.type === 'basic') return [url, kept]
        }
        const res = await fetch(url)
        if (!res.ok) throw new TypeError(`precache: ${url} answered ${res.status}`)
        return [url, res]
      }),
    )
    await Promise.all(got.map(([url, res]) => cache.put(url, res)))
  } catch (err) {
    // Half a shell is no use: the next attempt starts clean. Only one this install made itself.
    if (!existed) await caches.delete(SHELL)
    throw err
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(precache())
})

// The release takes over: earlier releases' shells go. Their hashed files that this build still has
// (a game that didn't change, cached on first use) move to the runtime cache first, so they aren't
// downloaded again; files of the runtime cache that this build no longer has are dropped, so it
// doesn't grow with every release.
async function tidy() {
  const runtime = await caches.open(RUNTIME)
  for (const key of await caches.keys()) {
    if (!key.startsWith('mvlos-shell-') || key === SHELL) continue
    const old = await caches.open(key)
    for (const req of await old.keys()) {
      const path = decodeURI(new URL(req.url).pathname)
      if (!BUILT.has(path) || (await caches.match(req, { ...MATCH, cacheName: SHELL }))) continue
      const res = await old.match(req, MATCH)
      if (res) await runtime.put(req, res)
    }
    await caches.delete(key)
  }
  for (const req of await runtime.keys()) {
    const path = decodeURI(new URL(req.url).pathname)
    if (path.startsWith('/assets/') && !BUILT.has(path)) await runtime.delete(req)
  }
}

self.addEventListener('activate', (event) => {
  // Tidying is housekeeping: a failure must not stop the release from taking over.
  event.waitUntil(tidy().catch(() => {}).then(() => self.clients.claim()))
})

// Web Push from the server (server/webpush.ts): an Agents answer or question while MvL OS is
// closed or in the background. Every push shows a notification: iOS stops delivering to apps that
// don't, and Chrome shows a generic one of its own instead.
const ownPath = (p) => (typeof p === 'string' && p.startsWith('/icons/') ? p : undefined)

self.addEventListener('push', (event) => {
  let msg = {}
  try {
    msg = event.data ? event.data.json() : {}
  } catch {
    msg = { title: 'MvL OS', body: event.data?.text() }
  }
  event.waitUntil(
    self.registration.showNotification(msg.title || 'MvL OS', {
      body: msg.body || '',
      tag: msg.tag,
      // A brand logo (GitHub, Minecraft…) when the server names one (server/notifier.ts). Only
      // this site's own icons: the message comes from the server, but a path is all it needs.
      icon: ownPath(msg.icon) || '/icons/app-192.png',
      badge: ownPath(msg.badge) || '/icons/app-192.png',
      data: { thread: msg.thread, url: msg.url },
    }),
  )
})

// The browser replaced the subscription (it expired, or keys rotated): subscribe again and tell
// the server, with the same server key.
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    (async () => {
      const { publicKey } = await fetch('/api/push/key', { credentials: 'same-origin' }).then((r) => r.json())
      const key = Uint8Array.from(atob(publicKey.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))
      const sub = await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })
      await fetch('/api/push/subscription', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscription: sub.toJSON() }) })
    })().catch(() => {}),
  )
})

// A notification clicked: an Agents thread (src/os/agentWatch.ts, or a push) goes to the open tab,
// which opens it, or a new window on it; anything else opens its address, or just MvL OS.
self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const { thread, url } = event.notification.data || {}
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      const tab = list.find((c) => new URL(c.url).origin === self.location.origin)
      if (typeof thread === 'string') {
        if (tab) return tab.focus().then(() => tab.postMessage({ openThread: thread }))
        return self.clients.openWindow(`/?open=agents&thread=${encodeURIComponent(thread)}`)
      }
      const to = typeof url === 'string' && url.startsWith('/') ? url : '/'
      if (tab) return tab.focus().then(() => tab.postMessage({ openUrl: to }))
      return self.clients.openWindow(to)
    }),
  )
})

// The page asks the waiting worker to take over when the visitor accepts the update.
self.addEventListener('message', (event) => {
  if (event.data === 'skip-waiting') self.skipWaiting()
})

// A share from the phone's share sheet (or the desktop's) to the installed Agents app. It is kept in
// a cache of its own, one share at a time, and the page is opened at /agents?share=1: the page
// (src/apps/agentsPage/share.ts) reads it once, drops it, and fills a new chat's message box with it.
// Nothing is sent and nothing reaches the server here. The worker, not the server, takes the POST
// because the share sheet's POST is cross-site, so the session cookie (SameSite=Lax) would not come
// with it; the page uses the account as for anything else, and the composer's own limits apply.
const SHARE = 'mvlos-share'
// The most the composer attaches, and the largest file it reads (a PDF).
const SHARE_FILES = 10
const SHARE_FILE_SIZE = 40 * 1024 * 1024

async function receiveShare(request) {
  try {
    const form = await request.formData()
    const field = (k) => {
      const v = form.get(k)
      return typeof v === 'string' ? v.slice(0, 100_000) : ''
    }
    const all = form.getAll('files').filter((f) => f && typeof f !== 'string' && f.size > 0)
    const kept = all.filter((f) => f.size <= SHARE_FILE_SIZE).slice(0, SHARE_FILES)
    const left = all.filter((f) => !kept.includes(f)).map((f) => f.name || 'file')
    await caches.delete(SHARE)
    const cache = await caches.open(SHARE)
    await Promise.all(kept.map((f, i) => cache.put(`/__share/${i}`, new Response(f, { headers: { 'Content-Type': f.type || 'application/octet-stream' } }))))
    const meta = { at: Date.now(), title: field('title'), text: field('text'), url: field('url'), files: kept.map((f) => ({ name: f.name || 'file', type: f.type || '' })), left }
    await cache.put('/__share/meta', new Response(JSON.stringify(meta), { headers: { 'Content-Type': 'application/json' } }))
    return Response.redirect('/agents?share=1', 303)
  } catch {
    return Response.redirect('/agents?share=failed', 303)
  }
}

async function networkFirst(request, cacheName) {
  try {
    const res = await fetch(request)
    if (res.ok) (await caches.open(cacheName)).put(request, res.clone())
    return res
  } catch (err) {
    const hit = await caches.match(request, MATCH)
    if (hit) return hit
    throw err
  }
}

/** A check for a new release, in the background: found, it installs and is offered as an update. */
const checkForRelease = () => self.registration.update().catch(() => {})

/**
 * A page of the app (/, /agents/…, /play/…, /cv). Only the page this worker installed with is ever
 * served from the cache ('/', '/agents' or '/play'): its scripts are this release's, which this worker has
 * or can still fetch. A page from the network is never stored over it, since the server may already
 * run a newer release whose scripts aren't cached; that release reaches the cache through its own
 * worker (checkForRelease), as a whole.
 */
async function page(event, shellKey) {
  const shell = () => caches.match(shellKey, { ...MATCH, cacheName: SHELL })
  if (IN_APP) {
    const hit = await shell()
    if (hit) {
      event.waitUntil(checkForRelease())
      return hit
    }
  }
  const net = fetch(event.request)
  // The network answered with the page (or a 4xx, which is the server's to say): that one. A 5xx
  // (the server restarting, a proxy in front of it) gets the cached page when there is one.
  const usable = (res) => res.status < 500
  let timer
  const slow = new Promise((resolve) => (timer = setTimeout(resolve, PAGE_TIMEOUT, 'slow')))
  try {
    const first = await Promise.race([net, slow])
    if (first !== 'slow' && usable(first)) return first
    const hit = await shell()
    if (hit) {
      // Too slow: the cached page now. Once the network does answer, check for a release, which
      // brings a newer page (with its scripts) into the cache.
      if (first === 'slow') event.waitUntil(net.then(checkForRelease, () => {}))
      return hit
    }
    return first === 'slow' ? await net : first
  } catch (err) {
    const hit = await shell()
    if (hit) return hit
    throw err
  } finally {
    clearTimeout(timer)
  }
}

async function cacheFirst(request) {
  const hit = await caches.match(request, MATCH)
  if (hit) return hit
  const res = await fetch(request)
  if (res.ok) (await caches.open(RUNTIME)).put(request, res.clone())
  return res
}

async function staleWhileRevalidate(request) {
  const cache = await caches.open(RUNTIME)
  // The precached copy counts too (the icons, the manifests).
  const hit = await caches.match(request, MATCH)
  const fresh = fetch(request)
    .then((res) => {
      if (res.ok) cache.put(request, res.clone())
      return res
    })
    .catch(() => hit)
  return hit ?? fresh
}

self.addEventListener('fetch', (event) => {
  const { request } = event
  const url = new URL(request.url)
  if (request.method === 'POST' && url.origin === self.location.origin && /^\/agents\/share\/?$/.test(url.pathname)) return event.respondWith(receiveShare(request))
  if (request.method !== 'GET') return

  if (url.origin === self.location.origin) {
    if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/s/') || url.pathname.startsWith('/a/') || url.pathname.startsWith('/app/') || url.pathname === '/healthz') return
    // The app's pages have no file extension (the server answers those with the page). The Agents
    // page (and the installed Agents app's start) uses its own, which links its own manifest, and
    // the games' pages theirs (play.html); everything else the desktop's.
    if (request.mode === 'navigate' && !/\.[^/]*$/.test(url.pathname)) return event.respondWith(page(event, /^\/agents(\/|$)/.test(url.pathname) ? '/agents' : /^\/play(\/|$)/.test(url.pathname) ? '/play' : '/'))
    if (request.mode === 'navigate') return event.respondWith(networkFirst(request, RUNTIME))
    if (url.pathname.startsWith('/assets/')) return event.respondWith(cacheFirst(request))
    if (url.pathname.endsWith('.json')) return event.respondWith(networkFirst(request, RUNTIME))
    return event.respondWith(staleWhileRevalidate(request))
  }
})
