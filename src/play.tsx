import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { PlayPage } from './apps/games/Play'
import { loadAccount } from './os/account'
import { installApiGuard } from './os/accountSpace'
import { installContextMenuFallback, installTouchContextMenu } from './os/ContextMenu'
import { PerformanceOverlay } from './os/PerformanceOverlay'
import { registerServiceWorker } from './os/pwa'
import { installSelectionRules } from './os/selection'
import { startSync } from './os/synced'
import { initTheme } from './os/theme'
import { stopIosFocusZoom, trackVisualViewport } from './os/viewport'
import './styles.css'
import './home.css'
import './mobile.css'

// A game's direct link (/play/<game>) and the list of them: the page is play.html, which has the
// loading screen. The theme, the installed app, menus and long presses, and the account and syncing
// (high scores and saves follow a signed-in player), but nothing of the desktop: importing anything
// that imports src/os/Shell.tsx or src/os/apps.tsx here brings all of it along (the build refuses
// that, vite.play.ts). src/main.tsx can still show a game too, for a page cached by an earlier release.
initTheme()
// The worker saves the whole desktop for offline use: not while the game itself is downloading.
registerServiceWorker(
  new Promise((resolve) => {
    const wait = setInterval(() => {
      if (document.getElementById('boot') || document.querySelector('.game-loading')) return
      clearInterval(wait)
      setTimeout(resolve, 5000)
    }, 1000)
  }),
)
stopIosFocusZoom()
trackVisualViewport()
startSync()
installContextMenuFallback()
installTouchContextMenu()
installSelectionRules()
installApiGuard()
void loadAccount()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <PerformanceOverlay />
    <PlayPage />
  </StrictMode>,
)
