import { useEffect, useRef, useState } from 'react'
import { ARTIFACT_SANDBOX } from '../data/artifacts'
import { consoleUrl, type ConsoleLog } from '../data/artifactConsole'
import { createSaveStore, frameMessage, httpSaves, type SaveStore } from '../data/artifactSaves'
import { accountGuard, accountStorage, TAB_ACCOUNT, TAB_UID } from '../os/accountSpace'
import { choose } from '../os/Dialogs'
import { notify } from '../os/notify'

// The one sandboxed frame of an artifact (the Artifacts viewer, an installed app's or Xed's Run
// window, and the preview in an Agents card), with its saved data: the page asks for it with
// postMessage (src/data/artifactSaves.ts). Its own full page (/app/<id>, src/appPage.tsx) is this
// frame too. Public share pages and the raw /a/r/ file have no saves.

/** One store per artifact in this tab (the tab only ever belongs to one account). */
const stores = new Map<string, SaveStore>()
const cleared = new Map<string, Set<() => void>>()
const titles = new Map<string, string>()
let channel: BroadcastChannel | null = null

function request(url: string, init: RequestInit) {
  if (!accountGuard()) return Promise.reject(new Error('Signed in as another account'))
  return fetch(url, { ...init, credentials: 'same-origin', headers: { ...init.headers, 'X-MvL-Account': TAB_ACCOUNT } })
}

const stashKey = (id: string) => `mvlos.artifactSave.${id}.`

function stash(id: string) {
  const prefix = stashKey(id)
  const read = (key: string) => {
    try {
      return JSON.parse(accountStorage.get(prefix + encodeURIComponent(key)) ?? 'null') as [string, number] | null
    } catch {
      return null
    }
  }
  return {
    list: () =>
      accountStorage.keys(prefix).flatMap((name): [string, string, number][] => {
        try {
          const key = decodeURIComponent(name.slice(prefix.length))
          const kept = read(key)
          return kept ? [[key, kept[0], kept[1]]] : []
        } catch {
          return []
        }
      }),
    set: (key: string, value: string, at: number) => void accountStorage.set(prefix + encodeURIComponent(key), JSON.stringify([value, at])),
    remove: (key: string, upTo: number) => {
      const kept = read(key)
      if (kept && kept[1] <= upTo) accountStorage.remove(prefix + encodeURIComponent(key))
    },
  }
}

function start() {
  try {
    channel = new BroadcastChannel(`mvlos.artifact-saves.${TAB_UID}`)
    channel.onmessage = ({ data }: MessageEvent<{ id: string; change: [string, string] | null }>) => {
      const store = stores.get(data.id)
      if (!store) return
      if (data.change) return store.heard(...data.change)
      store.wiped()
      cleared.get(data.id)?.forEach((f) => f())
    }
  } catch {
    /* other tabs see it when they next open the artifact */
  }
  document.addEventListener('visibilitychange', () => {
    stores.forEach((s) => (document.visibilityState === 'hidden' ? s.hide() : s.show()))
  })
  window.addEventListener('pagehide', () => stores.forEach((s) => s.leave()))
  window.addEventListener('pageshow', (e) => e.persisted && stores.forEach((s) => s.show()))
  window.addEventListener('online', () => document.visibilityState === 'visible' && stores.forEach((s) => s.holding() && s.show()))
  window.addEventListener('mvlos:account-changed', () => {
    stores.forEach((s) => s.dispose())
    stores.clear()
  })
}

let started = false
function savesFor(id: string): SaveStore {
  if (!started) {
    started = true
    start()
  }
  let store = stores.get(id)
  if (!store) {
    store = createSaveStore({
      transport: httpSaves(id, request),
      stash: stash(id),
      onRefused: (message) => notify({ title: 'Could not save', body: `An artifact’s data was not saved. ${message}.`, sticky: true }),
      announce: (change) => channel?.postMessage({ id, change }),
      onNewer: async () => {
        // No frame runs on the old data: the next one loads afresh, and older writes lose by their age.
        if (!cleared.get(id)?.size) return 'pass'
        let choice: string | null = null
        // Escape or a tap outside decides nothing, and nothing is sent until something is decided.
        while (choice === null)
          choice = await choose({
            title: 'Newer progress was saved elsewhere',
            body: `“${titles.get(id)}” was saved on another device or in another tab while this one was away.`,
            buttons: [
              { id: 'keep', label: 'Keep this one' },
              { id: 'load', label: 'Load it', primary: true },
            ],
          })
        return choice === 'load' ? 'load' : 'keep'
      },
      onReload: () => cleared.get(id)?.forEach((f) => f()),
    })
    stores.set(id, store)
  }
  return store
}

/** Bytes this tab knows the artifact has saved; null when it has not loaded them. */
export const knownSavedBytes = (id: string) => stores.get(id)?.bytes() ?? null

/** Removes the artifact's saved data, and starts its open frames again so they don't write it back. */
export async function clearSavedData(id: string) {
  await savesFor(id).clear()
  cleared.get(id)?.forEach((f) => f())
}

/** A frame that keeps nothing: for "Open without saving". */
const throwaway = () => createSaveStore({ transport: { load: async () => ({ saves: [] }), put: async () => ({ ok: true }), clear: async () => {} } })

type Props = {
  /** Whose saves: from the app, never from the page */
  artifactId: string
  src: string
  title: string
  className?: string
  /** The class of what stands in for the frame while its data loads */
  stateClass: string
  loading?: 'lazy'
  /** Hears the page's console (ArtifactConsole.tsx): the same one for as long as the frame is there */
  log?: ConsoleLog
  /** The version on show, for `log` */
  version?: number
}

export function ArtifactFrame({ artifactId, src, title, className, stateClass, loading, log, version = 0 }: Props) {
  const frame = useRef<HTMLIFrameElement>(null)
  const store = useRef<SaveStore | null>(null)
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading')
  // Both start over: a new attempt (and a new page) after Retry, or after the data was cleared.
  const [round, setRound] = useState(0)
  const [unsaved, setUnsaved] = useState(false)

  useEffect(() => {
    titles.set(artifactId, title)
  }, [artifactId, title])

  useEffect(() => {
    let alive = true
    const saves = unsaved ? throwaway() : savesFor(artifactId)
    store.current = null
    setState('loading')
    void saves.open().then((ok) => {
      if (!alive) return
      if (ok) store.current = saves
      setState(ok ? 'ready' : 'failed')
    })
    const restart = () => {
      store.current = null
      setState('loading')
      setRound((n) => n + 1)
    }
    const onMessage = (e: MessageEvent) => {
      frameMessage(e, frame.current?.contentWindow, store.current, (message) => (e.source as Window).postMessage(message, '*'))
      log?.message(e, frame.current?.contentWindow)
    }
    window.addEventListener('message', onMessage)
    log?.connect({ version, send: (message) => frame.current?.contentWindow?.postMessage(message, '*') })
    if (!cleared.has(artifactId)) cleared.set(artifactId, new Set())
    cleared.get(artifactId)!.add(restart)
    return () => {
      alive = false
      window.removeEventListener('message', onMessage)
      log?.connect(null)
      cleared.get(artifactId)?.delete(restart)
      void saves.flush()
    }
  }, [artifactId, round, unsaved, log, version])

  if (state === 'ready')
    return <iframe key={round} ref={frame} className={className} src={log ? consoleUrl(src) : src} sandbox={ARTIFACT_SANDBOX} allow="" referrerPolicy="no-referrer" title={title} loading={loading} />
  if (state === 'loading') return <div className={stateClass}>Loading saved data…</div>
  return (
    <div className={stateClass}>
      <p role="alert">The saved data couldn’t be loaded, so the artifact was not started: it could have written over it.</p>
      <div className="art-row">
        <button type="button" className="art-btn" onClick={() => setRound((n) => n + 1)}>
          Retry
        </button>
        <button type="button" className="art-btn" onClick={() => setUnsaved(true)}>
          Open without saving
        </button>
      </div>
    </div>
  )
}
