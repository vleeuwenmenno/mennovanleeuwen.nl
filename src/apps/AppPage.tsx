import { useEffect, useState, useSyncExternalStore } from 'react'
import type { ArtifactDetail } from '../data/artifacts'
import { appIcon } from '../data/artifactAppIcon'
import { getArtifact, renderUrl } from '../data/artifactsClient'
import { useAccount } from '../os/account'
import { TAB_UID } from '../os/accountSpace'
import { appPageId } from '../os/appPageMode'
import { Dialogs, tell } from '../os/Dialogs'
import { Notifications } from '../os/Notifications'
import { REFUSED } from '../os/refused'
import { SignInButtons } from '../os/SignInButtons'
import { ArtifactFrame } from './ArtifactFrame'
import './Artifacts.css'
import './AppPage.css'

// One artifact on a page of its own (/app/<id>, src/os/appPageMode.ts): the sandboxed frame of
// ArtifactFrame.tsx edge to edge and nothing else, so it installs to a home screen as an app.
// ?v=<n> shows an older version; ?install explains how to install it.

/** Set as the account under the page changes (it reloads at once, sometimes twice), to say why afterwards. */
const CHANGED = `mvlos.app.accountChanged:${location.pathname}`
/** The account this page was, when it changed under it. */
let was: string | null = null
try {
  was = sessionStorage.getItem(CHANGED)
} catch {
  /* no storage: the page just doesn't say */
}
window.addEventListener('mvlos:account-changed', () => {
  try {
    if (TAB_UID) sessionStorage.setItem(CHANGED, TAB_UID)
  } catch {
    /* as above */
  }
})

// The browser's own install prompt (Chrome, Edge, Android). It can fire before React is up.
type InstallPrompt = Event & { prompt: () => Promise<unknown> }
let prompt: InstallPrompt | null = null
const listeners = new Set<() => void>()
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault()
  prompt = e as InstallPrompt
  listeners.forEach((l) => l())
})
const useInstallPrompt = () =>
  useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => prompt,
  )

const standalone = () => window.matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true
const isIos = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)

function Install({ title }: { title: string }) {
  const [shown, setShown] = useState(() => new URLSearchParams(location.search).has('install') && !standalone())
  const install = useInstallPrompt()
  if (!shown) return null
  const close = () => {
    const query = new URLSearchParams(location.search)
    query.delete('install')
    history.replaceState(null, '', location.pathname + (query.size ? `?${query}` : ''))
    setShown(false)
  }
  return (
    <aside className="apppage-install" aria-label="Add to home screen">
      <p>
        <strong>Add “{title}” to your home screen</strong>
      </p>
      <p>
        {install
          ? 'It opens as an app of its own.'
          : isIos()
            ? 'Tap the Share button, then “Add to Home Screen”. No Share button? Open this page in Safari.'
            : 'Open the browser’s menu and choose “Install app” or “Add to Home screen”.'}
      </p>
      <div className="art-row">
        <button type="button" className="btn btn-small" onClick={close}>
          Close
        </button>
        {install && (
          <button
            type="button"
            className="btn btn-small btn-primary"
            onClick={() => {
              prompt = null
              void install.prompt().then(close)
            }}
          >
            Install
          </button>
        )}
      </div>
    </aside>
  )
}

/** The artifact's name and icon in the head, as the server writes them for its owner (server/artifactApp.ts). */
function head(id: string, title: string, k: string) {
  const link = (rel: string) => document.querySelector<HTMLLinkElement>(`link[rel="${rel}"]`) ?? document.head.appendChild(Object.assign(document.createElement('link'), { rel }))
  link('apple-touch-icon').href = `/app/${id}/icon-180.png?k=${k}`
  link('icon').href = `/app/${id}/icon-192.png?k=${k}`
  link('icon').type = 'image/png'
  const manifest = link('manifest')
  manifest.crossOrigin = 'use-credentials'
  manifest.href = `/app/${id}/manifest.webmanifest?k=${k}`
  document.querySelector('meta[name="apple-mobile-web-app-title"]')?.setAttribute('content', title)
}

type State = { d: ArtifactDetail; src: string } | 'loading' | 'missing' | { error: string }

function Owned({ id }: { id: string }) {
  const [state, setState] = useState<State>('loading')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let alive = true
    setState('loading')
    const asked = Number(new URLSearchParams(location.search).get('v')) || undefined
    // The frame's address is asked for on every load, so this is always the current version.
    Promise.all([getArtifact(id), renderUrl(id, asked)]).then(
      ([d, r]) => {
        if (!alive) return
        document.title = d.title
        setState({ d, src: r.url })
        // The icon can follow: the artifact doesn't wait for it.
        appIcon(d).then(
          (k) => head(id, d.title, k),
          () => {},
        )
      },
      (e: unknown) => {
        const error = e instanceof Error ? e.message : 'Something went wrong'
        if (alive) setState(error === 'Not found' ? 'missing' : { error })
      },
    )
    return () => {
      alive = false
    }
  }, [id, attempt])

  if (state === 'loading') return <div className="apppage-state muted">Loading…</div>
  if (state === 'missing') return <Missing />
  if ('error' in state)
    return (
      <div className="apppage-state">
        <p role="alert">{state.error}</p>
        <button type="button" className="btn" onClick={() => setAttempt((n) => n + 1)}>
          Retry
        </button>
      </div>
    )
  return (
    <>
      <ArtifactFrame artifactId={id} src={state.src} title={state.d.title} className="apppage-frame" stateClass="apppage-state" />
      <Install title={state.d.title} />
    </>
  )
}

const Missing = () => (
  <div className="apppage-state">
    <p>Not found.</p>
    <a className="btn" href="/">
      Open MvL OS
    </a>
  </div>
)

export function AppPage() {
  const account = useAccount()
  const id = appPageId()
  const signedIn = account.status === 'user'
  const switched = was !== null && signedIn && String(account.user?.id) !== was

  // Said once: signed in again, the next load has nothing to explain.
  useEffect(() => {
    if (!signedIn) return
    try {
      sessionStorage.removeItem(CHANGED)
    } catch {
      /* nothing kept */
    }
  }, [signedIn])

  // Back from a sign-in that was refused (?auth=…).
  useEffect(() => {
    const query = new URLSearchParams(location.search)
    const auth = query.get('auth')
    if (auth === null) return
    const refused = REFUSED[auth]
    setTimeout(() => (refused ? void tell(refused(query.get('reason'))) : auth === 'error' && void tell({ title: 'Sign-in failed', body: 'Try again.' })), 300)
    query.delete('auth')
    query.delete('reason')
    history.replaceState(null, '', location.pathname + (query.size ? `?${query}` : ''))
  }, [])

  let page
  if (account.status === 'loading') page = <div className="apppage-state muted">Loading…</div>
  else if (account.status === 'anon')
    page = (
      <div className="apppage-state">
        {was !== null && <p role="status">You were signed out. What was not saved yet is kept on this device and sent after you sign in again.</p>}
        <p>Sign in to MvL OS to open this.</p>
        <SignInButtons />
      </div>
    )
  else if (account.status !== 'user')
    page = (
      <div className="apppage-state">
        <p>{account.resolved ? 'Sign-in is not set up on this server.' : 'The server could not be reached.'}</p>
        <button type="button" className="btn" onClick={() => location.reload()}>
          Retry
        </button>
      </div>
    )
  else
    page = (
      <>
        {switched && (
          <p className="apppage-note" role="status">
            The browser is now signed in as another account.
          </p>
        )}
        {id ? <Owned id={id} /> : <Missing />}
      </>
    )

  return (
    <main className="apppage">
      {page}
      <Notifications />
      <Dialogs />
    </main>
  )
}
