/**
 * La ventana de HUB Impresoras: qué pantalla mostrar según en qué anda el programa.
 */

import { useHubState } from './hub'
import { Dashboard } from './ui/dashboard'
import { ToastProvider } from './ui/kit'
import { LegacyScreen, Setup } from './ui/setup'
import { TopBar } from './ui/topbar'

export function App() {
  const state = useHubState()
  return (
    <ToastProvider>
      <div className={`app platform-${state?.platform ?? 'unknown'}`}>
        {!state || state.phase === 'loading' ? (
          <div className="screen">
            {state ? <TopBar state={state} minimal /> : <div className="topbar" />}
            <div className="boot" role="status">
              <span className="boot-mark" aria-hidden />
              <span>Abriendo HUB Impresoras…</span>
            </div>
          </div>
        ) : state.phase === 'legacy' ? (
          <LegacyScreen state={state} />
        ) : state.phase === 'setup' ? (
          <Setup state={state} />
        ) : (
          <Dashboard state={state} />
        )}
      </div>
    </ToastProvider>
  )
}
