import { inCloudApp, inNativeApp } from './nativeApp'
import { notify } from './notify'

/** A new release installed and waiting (src/os/alerts.ts shows it in Settings and the notification center). */
let waiting: ServiceWorker | null = null
const updateListeners = new Set<() => void>()
export const pendingUpdate = () => waiting
export const subscribeUpdate = (l: () => void) => {
  updateListeners.add(l)
  return () => updateListeners.delete(l)
}
/** Restarts into the waiting release. */
export const restartIntoUpdate = () => waiting?.postMessage('skip-waiting')

/**
 * A real restart (Reboot, or starting again after Shut down): reloads the page, first asking for a
 * new release so the restart comes up on it. A release found (or already waiting) takes over and
 * the page reloads when it does (the controllerchange listener below); otherwise it reloads as it is.
 */
export async function reloadIntoLatest() {
  const reload = () => location.reload()
  try {
    const reg = await navigator.serviceWorker?.getRegistration()
    if (reg) {
      // Not forever: a slow network must not leave the machine stuck at the reboot screen.
      await Promise.race([reg.update().catch(() => {}), new Promise((r) => setTimeout(r, 3000))])
      const next = reg.waiting ?? (await installed(reg))
      if (next && navigator.serviceWorker.controller) {
        next.postMessage('skip-waiting')
        setTimeout(reload, 4000)
        return
      }
    }
  } catch {
    /* no service worker here (development, private mode): a plain reload */
  }
  reload()
}

/** The share waiting for the Agents page (pwa/sw.js receiveShare): kept by a cache clear. */
const SHARE_CACHE = 'mvlos-share'

/**
 * For when the app seems stuck on an old or broken copy: removes the service worker and the files
 * it cached (not a share waiting for the Agents page), then reloads from the network. The sign-in,
 * this browser's settings and files and everything synced stay. The next load installs the worker
 * again and caches the files anew.
 */
export async function clearCacheAndReload() {
  try {
    const regs = (await navigator.serviceWorker?.getRegistrations()) ?? []
    // Not forever: an unregister waits behind the worker's update check, which a stalled network
    // can hold up. It still goes through later; the page reloads without the caches either way.
    await Promise.race([Promise.all(regs.map((r) => r.unregister())), new Promise((r) => setTimeout(r, 3000))])
  } catch {
    /* no service worker here */
  }
  try {
    const keys = await caches.keys()
    await Promise.all(keys.filter((k) => k !== SHARE_CACHE).map((k) => caches.delete(k)))
  } catch {
    /* no Cache Storage (private mode, blocked) */
  }
  location.reload()
}

/** A release still installing after the update check, once it is ready (or null if it isn't soon). */
function installed(reg: ServiceWorkerRegistration): Promise<ServiceWorker | null> {
  const worker = reg.installing
  if (!worker) return Promise.resolve(null)
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(null), 5000)
    worker.addEventListener('statechange', () => {
      if (worker.state === 'installed') clearTimeout(t), resolve(worker)
      else if (worker.state === 'redundant') clearTimeout(t), resolve(null)
    })
  })
}

// Installable app and offline boot (see pwa/sw.js). Production builds only: in development the
// worker would cache files Vite is still changing.

/** `after`: held back until then (a game's own page, while the game downloads). */
export function registerServiceWorker(after?: Promise<unknown>) {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return
  // The Android app's on-device desktop (src/os/nativeApp.ts) ships its files in the APK: a worker
  // there would keep serving the previous APK's files after an update. Earlier builds registered
  // one, so it is removed.
  if (inNativeApp()) {
    void navigator.serviceWorker.getRegistrations().then((regs) => Promise.all(regs.map((r) => r.unregister())), () => {})
    return
  }
  // A page from the cache (the apps, a slow network) can belong to a release the server no longer
  // runs: an app it hasn't cached yet then fails to load, because that release's file is gone. Start
  // again on the latest release instead, at most once a minute so an offline page doesn't loop.
  window.addEventListener('vite:preloadError', (event) => {
    const KEY = 'mvlos.chunkReload'
    try {
      if (Date.now() - Number(sessionStorage.getItem(KEY) ?? 0) < 60_000) return
      sessionStorage.setItem(KEY, String(Date.now()))
    } catch {
      return // no session storage: no way to tell a loop, so leave the error as it is
    }
    event.preventDefault()
    void reloadIntoLatest()
  })
  const register = async () => {
    let reg: ServiceWorkerRegistration
    try {
      // In the native apps the worker starts the app from its cache without waiting for the
      // network (pwa/sw.js). It is told by its address: the WebView's user agent doesn't always reach it.
      reg = await navigator.serviceWorker.register(inCloudApp() ? '/sw.js?app=1' : '/sw.js', { updateViaCache: 'none' })
    } catch {
      return // private mode, or blocked: the site works the same without it
    }
    // A new release installed in the background: offer to switch, rather than swapping under the visitor.
    const offer = (worker: ServiceWorker) => {
      waiting = worker
      updateListeners.forEach((l) => l())
      notify({
        title: 'MvL OS has an update',
        body: 'Click to restart into the new version',
        sticky: true,
        // Restarts into the worker waiting now: stale after a reload, so not kept.
        source: 'system.update',
        transient: true,
        onClick: () => worker.postMessage('skip-waiting'),
      })
    }
    if (reg.waiting && navigator.serviceWorker.controller) offer(reg.waiting)
    reg.addEventListener('updatefound', () => {
      const worker = reg.installing
      worker?.addEventListener('statechange', () => {
        if (worker.state === 'installed' && navigator.serviceWorker.controller) offer(worker)
      })
    })
    // The first worker of a first visit takes over a page that is already this release: nothing to
    // start again for (it would throw a player out of the game they just opened).
    let first = !navigator.serviceWorker.controller
    let reloading = false
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (first) return void (first = false)
      if (reloading) return
      reloading = true
      location.reload()
    })
    // Long-open tabs (installed apps stay open for days) still hear about releases.
    setInterval(() => reg.update().catch(() => {}), 30 * 60 * 1000)
  }
  void (after ?? new Promise((resolve) => (document.readyState === 'complete' ? resolve(null) : window.addEventListener('load', resolve)))).then(register)
}
