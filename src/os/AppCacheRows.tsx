import { useState } from 'react'
import { ask } from './Dialogs'
import { clearCacheAndReload, reloadIntoLatest } from './pwa'

/**
 * In the native apps (src/os/nativeApp.ts `inCloudApp`): reloading into the latest release, and
 * clearing what the app cached, for when it seems stuck on an old or broken copy. Settings → About
 * on the cloud desktop, the Agents settings' Overview in the Agents app. The apps' own settings
 * screens have the same two, for when this page doesn't load at all.
 */
export function AppCacheRows() {
  const [busy, setBusy] = useState<'update' | 'clear' | null>(null)
  const update = () => {
    setBusy('update')
    void reloadIntoLatest()
  }
  const clear = async () => {
    const ok = await ask({
      title: 'Clear the cache and reload?',
      body: 'The app forgets the copy of this site it keeps for starting fast and offline, and loads it again from the server. You stay signed in, and your settings and files stay. The next start may take a little longer.',
      confirm: 'Clear & reload',
    })
    if (!ok) return
    setBusy('clear')
    await clearCacheAndReload()
  }
  return (
    <ul className="set-list">
      <li className="set-row">
        <span className="set-row-text">
          <strong>Check for update & reload</strong>
          <span className="muted">Loads the newest version, if there is one.</span>
        </span>
        <button type="button" className="btn btn-small" disabled={busy !== null} onClick={update}>
          {busy === 'update' ? 'Reloading…' : 'Reload'}
        </button>
      </li>
      <li className="set-row">
        <span className="set-row-text">
          <strong>Clear cache & reload</strong>
          <span className="muted">If the app shows an old or broken page. You stay signed in.</span>
        </span>
        <button type="button" className="btn btn-small" disabled={busy !== null} onClick={() => void clear()}>
          {busy === 'clear' ? 'Clearing…' : 'Clear'}
        </button>
      </li>
    </ul>
  )
}
