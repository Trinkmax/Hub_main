/**
 * La única barra de arriba: la marca, la sucursal, si está en vivo y las dos acciones. Es también la
 * barra de la ventana (se arrastra desde acá; en Windows los botones de cerrar quedan a la derecha).
 */
import { MapPin, Plus, Settings } from 'lucide-react'
import hubLogo from '../../../assets/hub-wordmark.png'
import type { ConnectionState, UiState } from '../../shared/api'
import { Button, IconButton } from './kit'

const CONNECTION: Record<ConnectionState, { label: string; tone: 'ok' | 'warn' | 'bad' | 'idle' }> =
  {
    live: { label: 'En vivo', tone: 'ok' },
    polling: { label: 'Mirando cada 4 s', tone: 'warn' },
    connecting: { label: 'Conectando…', tone: 'idle' },
    offline: { label: 'Sin internet', tone: 'bad' },
    auth: { label: 'Hay que entrar de nuevo', tone: 'bad' },
  }

export function ConnectionPill({ connection }: { connection: ConnectionState }) {
  const info = CONNECTION[connection]
  return (
    <span className={`conn conn-${info.tone}`} role="status" title="La conexión con HUB">
      <span className="conn-dot" aria-hidden />
      {info.label}
    </span>
  )
}

export function TopBar({
  state,
  minimal = false,
  onAdd,
  onSettings,
}: {
  state: UiState
  minimal?: boolean
  onAdd?: () => void
  onSettings?: () => void
}) {
  return (
    <header className="topbar">
      <div className="brand">
        <img className="brand-logo" src={hubLogo} alt="HUB!" draggable={false} />
        <span className="brand-name">Impresoras</span>
      </div>
      {!minimal && state.place ? (
        <span className="place" title={`${state.place.tenantName} · ${state.place.branchName}`}>
          <MapPin aria-hidden />
          {state.place.branchName}
        </span>
      ) : null}
      <span className="topbar-fill" />
      {!minimal ? <ConnectionPill connection={state.connection} /> : null}
      {!minimal && onAdd ? (
        <Button variant="primary" size="sm" icon={<Plus aria-hidden />} onClick={onAdd}>
          Agregar comandera
        </Button>
      ) : null}
      {!minimal && onSettings ? (
        <IconButton label="Ajustes" onClick={onSettings}>
          <Settings aria-hidden />
        </IconButton>
      ) : null}
    </header>
  )
}
