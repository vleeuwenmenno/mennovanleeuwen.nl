import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { AppPage } from './apps/AppPage'
import { loadAccount } from './os/account'
import { installApiGuard } from './os/accountSpace'
import { initTheme } from './os/theme'
import './styles.css'

// An artifact's own page (/app/<id>, app.html): the theme and the account, and nothing of the desktop.
initTheme()
installApiGuard()
void loadAccount()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppPage />
  </StrictMode>,
)
