import { useEffect, useRef, useSyncExternalStore } from 'react'
import { followArtifact } from '../data/artifactApps'
import { artifactFsRevision, artifactList, loadArtifactList, subscribeArtifactFs } from '../data/artifactfs'
import type { ArtifactSummary } from '../data/artifacts'
import { getLaunchers, launchersAreFiles, updateLauncher, useLaunchers, type Launcher } from '../data/launchers'
import { useAccount } from './account'

const patches = (launchers: readonly Launcher[], list: readonly ArtifactSummary[]) =>
  launchers.flatMap((l) => {
    // A launcher file shown from the cache, before its folder is there, is left for later.
    if (l.app !== 'artifacts' || (l.file && !launchersAreFiles())) return []
    const a = list.find((x) => x.id === l.props?.installed)
    const patch = a && followArtifact(l, a)
    return patch ? [{ id: l.id, patch }] : []
  })

/**
 * Installed artifacts follow their artifact's name, icon and kind (data/artifactApps.ts), wherever
 * it changed: the list is asked again now and then and when the tab comes back.
 */
export function useArtifactApps() {
  const account = useAccount()
  const launchers = useLaunchers()
  const revision = useSyncExternalStore(subscribeArtifactFs, artifactFsRevision)
  const any = account.status === 'user' && launchers.some((l) => l.app === 'artifacts')
  useEffect(() => {
    if (!any) return
    const again = () => void (document.visibilityState === 'visible' && loadArtifactList(true).catch(() => {}))
    again()
    window.addEventListener('focus', again)
    document.addEventListener('visibilitychange', again)
    const timer = setInterval(again, 60_000)
    return () => {
      window.removeEventListener('focus', again)
      document.removeEventListener('visibilitychange', again)
      clearInterval(timer)
    }
  }, [any])

  const busy = useRef(false)
  // Each launcher's last change, so one that could not be written is not tried over and over.
  const tried = useRef(new Map<string, string>())
  useEffect(() => {
    if (!any || busy.current) return
    const known = artifactList()
    if (!known || !patches(launchers, known).some((p) => tried.current.get(p.id) !== JSON.stringify(p.patch))) return
    busy.current = true
    // Asked fresh first: an old list must not put back what another device has just changed.
    loadArtifactList(true)
      .then((fresh) => {
        for (const p of patches(getLaunchers(), fresh)) {
          const key = JSON.stringify(p.patch)
          if (tried.current.get(p.id) === key) continue
          tried.current.set(p.id, key)
          updateLauncher(p.id, p.patch)
        }
      })
      .catch(() => {})
      .finally(() => (busy.current = false))
  }, [any, launchers, revision])
}
