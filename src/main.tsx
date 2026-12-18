import { StrictMode } from 'react'
import { PerformanceOverlay } from './os/PerformanceOverlay'
import { createRoot } from 'react-dom/client'
import { APP_META } from './os/apps'
import { loadAccount } from './os/account'
import { installContextMenuFallback, installTouchContextMenu } from './os/ContextMenu'
import { playMode } from './os/playMode'
import { PlayPage } from './apps/games/Play'
import { agentsHead, agentsPageMode } from './os/agentsPageMode'
import { AgentsPage } from './apps/agentsPage/AgentsPage'
import { initialLayout, placement, Shell, winTitle } from './os/Shell'
import { applyDockReserve } from './os/dockPrefs'
import { startNoteEventLinks } from './os/noteEventLinks'
import { startPimLinks } from './os/pimLinks'
import { registerServiceWorker } from './os/pwa'
import { installSelectionRules } from './os/selection'
import { stopIosFocusZoom, trackVisualViewport } from './os/viewport'
import { startSync } from './os/synced'
import { startBrowserFiles } from './data/browserfs'
import { initTheme } from './os/theme'
import { initUiScale, installUiScaleKeys } from './os/uiScale'
import { initFurigana } from './data/furigana'
import { initHomeCurrency } from './data/currency'
import { WindowManagerProvider } from './os/wm'
import { widgetDef } from './widgets/registry'
import './styles.css'
import './home.css'
import './mobile.css'
import { installApiGuard } from './os/accountSpace'

// A game's direct link (/play/<game>, src/os/playMode.ts) is the game alone: the theme, the
// installed app, menus and long presses, and the account and syncing (high scores and saves follow
// a signed-in player), but no desktop, dock or browser files.
const play = playMode()
// The Agents page (/agents, src/os/agentsPageMode.ts) is the Agents app alone, like a chat website:
// the theme, the account and syncing, and the browser's files (an agent's terminal works on them),
// but no desktop, dock or the desktop's links between apps.
const agentsPage = !play && agentsPageMode()
const solo = play || agentsPage
if (agentsPage) agentsHead()
// The page's own type and phone scale reach what it puts in portals too (sheets, menus, dialogs): agentsPage/page.css.
if (agentsPage) document.documentElement.classList.add('is-agents-page')

initTheme()
// Settings → Appearance → UI scale, and Ctrl + / − / 0 for it (src/os/uiScale.ts). Not on a
// game's own page or the Agents page: there the browser's zoom is the one to use.
if (!solo) initUiScale()
if (!solo) installUiScaleKeys()
initFurigana()
initHomeCurrency()
if (!solo) applyDockReserve()
registerServiceWorker()
stopIosFocusZoom()
trackVisualViewport()
startSync()
if (!play) startBrowserFiles()
// Mail, Contacts, Calendar and Tasks plugged into each other (src/os/pimLinks.tsx).
if (!solo) startPimLinks()
// Notes linked to calendar events: meeting notes (src/os/noteEventLinks.tsx).
if (!solo) startNoteEventLinks()
installContextMenuFallback()
installTouchContextMenu()
// Only text meant to be read can be selected; Ctrl+A and dragged pictures follow (src/os/selection.ts).
installSelectionRules()
// Every request to the site's API checks the browser is still this tab's account, and says so
// (src/os/accountSpace.ts).
installApiGuard()
void loadAccount()

// Saved windows of apps that no longer exist are dropped. (The CV apps' windows from /cv are kept
// aside on the plain desktop by the window manager: see WinState.anywhere in src/os/wm.tsx.)
const isApp = (app: string) => app in APP_META && app !== 'trash'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <PerformanceOverlay />
    {play ? (
      <PlayPage />
    ) : agentsPage ? (
      <AgentsPage />
    ) : (
      <WindowManagerProvider initial={initialLayout} placement={placement} isApp={isApp} nameOf={winTitle} knownWidget={(kind) => !!widgetDef(kind)}>
        <Shell />
      </WindowManagerProvider>
    )}
  </StrictMode>,
)
