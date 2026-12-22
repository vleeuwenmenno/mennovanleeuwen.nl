// Runs in the main frame of the app's window before the page (src/main.rs), on the configured
// server's /agents only. The page shows its notifications itself while it is in view, and the
// server uses Web Push for the rest, which WebKit has no push service for in an app. So this
// listens along on the page's own notification stream (src/os/notifyStream.ts) and shows a system
// notification when the window is hidden or not in front.
;(() => {
  if (location.origin !== __ORIGIN__ || !/^\/agents(\/|$)/.test(location.pathname)) return
  const Stream = window.EventSource
  // macOS has no Notification in an app's web view: the app's one command (src/notify.rs) there.
  const invoke = window.__TAURI_INTERNALS__?.invoke
  const show = (title, body, onclick) => {
    if ('Notification' in window) {
      new Notification(title, { body }).onclick = onclick
    } else {
      invoke?.('notify', { title, body }).catch(() => {})
    }
  }
  window.EventSource = class EventSource extends Stream {
    constructor(url, init) {
      super(url, init)
      if (new URL(url, location.href).pathname !== '/api/notifications/stream') return
      this.addEventListener('notice', (e) => {
        if (document.visibilityState === 'visible' && document.hasFocus()) return
        try {
          const { entry, popup } = JSON.parse(e.data)
          if (!popup || typeof entry?.title !== 'string') return
          const thread = entry.action?.app === 'agents' ? entry.action.props?.thread : undefined
          show(entry.title, typeof entry.body === 'string' ? entry.body : '', () => {
            // As the page does for a push notification (src/os/agentWatch.ts).
            if (typeof thread === 'string') window.dispatchEvent(new CustomEvent('mvlos:open', { detail: { app: 'agents', props: { thread, t: String(Date.now()) } } }))
          })
        } catch {
          /* not a notice we know */
        }
      })
    }
  }
})()
