import React from 'react'
import ReactDOM from 'react-dom/client'
import { App } from './App'
import { isDesktopShell } from './lib/shell'
import { TooltipProvider } from './components/ui/tooltip'
import { initTheme } from './lib/theme'
import { initLocale } from './lib/i18n'
import { installTranslateGuard } from './lib/translateGuard'
import './styles.css'

installTranslateGuard()
if (isDesktopShell()) void import('./lib/desktop').then((m) => m.initDesktopShell())
initTheme()

/* Mount immediately with the stored or fallback locale; fetch /api/locale-config
   in the background so first paint / LCP never stalls on a network round-trip. */
void initLocale()
ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <TooltipProvider>
      <App />
    </TooltipProvider>
  </React.StrictMode>,
)
