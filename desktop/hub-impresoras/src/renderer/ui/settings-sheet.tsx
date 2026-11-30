/**
 * Ajustes: la cuenta, la sucursal, las tildes, arrancar con la compu, la versión. Y salir del todo.
 */
import { Download, FolderOpen, LogOut, Power, Printer, RefreshCw } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { PlaceOption, UiState } from '../../shared/api'
import { hub } from '../hub'
import { Button, Dialog, Sheet, Spinner, Switch, useToast } from './kit'

function updateText(state: UiState): string {
  const update = state.update
  switch (update.state) {
    case 'checking':
      return 'Buscando si hay una versión nueva…'
    case 'downloading':
      return `Bajando la versión ${update.version ?? 'nueva'}… ${update.percent} %`
    case 'ready':
      return `Lista la versión ${update.version}: se instala sola a la mañana.`
    case 'none':
      return 'Es la última versión.'
    case 'error':
      return update.message
    case 'unsupported':
      return 'Se actualiza sola (en la versión instalada de Windows).'
    default:
      return 'Se actualiza sola cuando hay una versión nueva.'
  }
}

function BranchPicker({ state, onDone }: { state: UiState; onDone: () => void }) {
  const toast = useToast()
  const [places, setPlaces] = useState<PlaceOption[] | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: se cargan una vez, al abrir
  useEffect(() => {
    let alive = true
    void hub.listPlaces().then((result) => {
      if (!alive) return
      if (result.ok) setPlaces(result.data)
      else {
        toast.bad(result.message)
        onDone()
      }
    })
    return () => {
      alive = false
    }
  }, [])
  if (!places) return <Spinner label="Buscando las sucursales…" />
  return (
    // biome-ignore lint/a11y/useSemanticElements: un grupo de botones, no un fieldset de formulario
    <div className="branch-grid is-compact" role="group" aria-label="Sucursal">
      {places.flatMap((place) =>
        place.branches.map((branch) => {
          const on = state.place?.branchId === branch.id
          return (
            <button
              key={branch.id}
              type="button"
              aria-pressed={on}
              className={['branch-card', on ? 'is-on' : ''].join(' ')}
              disabled={busy !== null}
              onClick={async () => {
                if (on) return onDone()
                setBusy(branch.id)
                const result = await hub.choosePlace({ tenantId: place.id, branchId: branch.id })
                setBusy(null)
                if (result.ok) {
                  toast.ok(`Ahora imprime los pedidos de ${branch.name}.`)
                  onDone()
                } else toast.bad(result.message)
              }}
            >
              <span className="branch-bar">{place.name}</span>
              <span className="branch-name">{busy === branch.id ? 'Cambiando…' : branch.name}</span>
            </button>
          )
        }),
      )}
    </div>
  )
}

export function SettingsSheet({
  open,
  state,
  onClose,
}: {
  open: boolean
  state: UiState
  onClose: () => void
}) {
  const toast = useToast()
  const [picking, setPicking] = useState(false)
  const [quitting, setQuitting] = useState(false)
  const [testing, setTesting] = useState(false)
  const set = async (input: Parameters<typeof hub.setSettings>[0]) => {
    const result = await hub.setSettings(input)
    if (!result.ok) toast.bad(result.message)
  }
  const billValue = state.printers.find((printer) => printer.bills)?.id ?? ''
  return (
    <>
      <Sheet open={open} onClose={onClose} title="Ajustes" width={480}>
        <section className="settings-group">
          <h3 className="settings-title">Dónde imprime</h3>
          <div className="settings-row">
            <div>
              <p className="settings-main">
                {state.place
                  ? `${state.place.tenantName} · ${state.place.branchName}`
                  : 'Sin sucursal'}
              </p>
              <p className="settings-hint">Imprime los pedidos de esta sucursal.</p>
            </div>
            {!picking ? (
              <Button size="sm" onClick={() => setPicking(true)}>
                Cambiar
              </Button>
            ) : null}
          </div>
          {picking ? <BranchPicker state={state} onDone={() => setPicking(false)} /> : null}
          <div className="settings-row">
            <div>
              <p className="settings-main">{state.account ?? 'Sin cuenta'}</p>
              <p className="settings-hint">La cuenta de la cocina con la que lee los pedidos.</p>
            </div>
            <Button
              size="sm"
              variant="ghost"
              icon={<LogOut aria-hidden />}
              onClick={() => void hub.logout()}
            >
              Cambiar de cuenta
            </Button>
          </div>
        </section>

        <section className="settings-group">
          <h3 className="settings-title">Los tiques</h3>
          <Switch
            checked={state.codepage === 'cp850'}
            onChange={(on) => void set({ codepage: on ? 'cp850' : 'ascii', accentsChecked: true })}
            label="Imprimir con tildes"
            hint="Si en el papel salen símbolos raros en vez de á, é o ñ, apagalo."
          />
          {state.printers.length > 1 ? (
            <label className="settings-row select-row">
              <span>
                <span className="settings-main">Las cuentas y las facturas salen por</span>
                <span className="settings-hint">Lo que se pide desde la pantalla de cobro.</span>
              </span>
              <span className="select-wrap">
                <select
                  value={billValue}
                  onChange={(event) => void set({ billPrinterId: event.target.value || null })}
                >
                  {state.printers.map((printer) => (
                    <option key={printer.id} value={printer.id}>
                      {printer.name}
                    </option>
                  ))}
                </select>
              </span>
            </label>
          ) : null}
          {state.logoProblem ? <p className="note">{state.logoProblem}</p> : null}
          <div className="settings-row">
            <div>
              <p className="settings-main">Una prueba en cada comandera</p>
              <p className="settings-hint">Para ver que todas imprimen y cortan bien.</p>
            </div>
            <Button
              size="sm"
              icon={<Printer aria-hidden />}
              busy={testing}
              disabled={state.printers.length === 0}
              onClick={async () => {
                setTesting(true)
                const result = await hub.testAll()
                setTesting(false)
                if (result.ok) toast.ok('Salió la prueba en todas.')
                else toast.bad(result.message)
              }}
            >
              Imprimir
            </Button>
          </div>
        </section>

        <section className="settings-group">
          <h3 className="settings-title">Esta compu</h3>
          <Switch
            checked={state.autostart}
            onChange={(autostart) => void set({ autostart })}
            label="Arrancar sola al prender la compu"
            hint="Queda al lado del reloj, sin abrir la ventana."
          />
          <Switch
            checked={state.keepAwake}
            onChange={(keepAwake) => void set({ keepAwake })}
            label="Que la compu no se duerma"
            hint="Dormida no imprime. La pantalla sí puede apagarse."
          />
        </section>

        <section className="settings-group">
          <h3 className="settings-title">Versión {state.version}</h3>
          <div className="settings-row">
            <p className="settings-hint">{updateText(state)}</p>
            {state.update.state === 'ready' ? (
              <Button
                size="sm"
                variant="primary"
                icon={<Download aria-hidden />}
                onClick={() => void hub.installUpdate()}
              >
                Actualizar ahora
              </Button>
            ) : state.update.state !== 'unsupported' ? (
              <Button
                size="sm"
                variant="ghost"
                icon={<RefreshCw aria-hidden />}
                disabled={state.update.state === 'checking' || state.update.state === 'downloading'}
                onClick={() => void hub.checkUpdate()}
              >
                Buscar
              </Button>
            ) : null}
          </div>
          <div className="settings-row">
            <p className="settings-hint">Lo que va pasando queda anotado, por si algo falla.</p>
            <Button
              size="sm"
              variant="ghost"
              icon={<FolderOpen aria-hidden />}
              onClick={() => void hub.openLogs()}
            >
              Abrir el registro
            </Button>
          </div>
        </section>

        <section className="settings-group">
          <Button variant="danger" icon={<Power aria-hidden />} onClick={() => setQuitting(true)}>
            Salir de HUB Impresoras
          </Button>
        </section>
      </Sheet>
      <Dialog
        open={quitting}
        tone="danger"
        onClose={() => setQuitting(false)}
        title="¿Salir de HUB Impresoras?"
        actions={
          <>
            <Button variant="ghost" onClick={() => setQuitting(false)} data-autofocus>
              Seguir imprimiendo
            </Button>
            <Button variant="danger" onClick={() => void hub.quit()}>
              Salir igual
            </Button>
          </>
        }
      >
        <p>
          Si salís, las comandas dejan de imprimirse. Vuelve a arrancar sola al prender la compu, o
          abriéndola desde el menú Inicio.
        </p>
      </Dialog>
    </>
  )
}
