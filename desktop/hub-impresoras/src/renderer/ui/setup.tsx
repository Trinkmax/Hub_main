/**
 * La primera vez: entrar con la cuenta de la cocina, elegir la sucursal (y después, las comanderas). Y si
 * está el programa de antes (la ventana negra), pasarse a la app sin configurar nada de nuevo.
 */
import { ArrowRight, Eye, EyeOff, FileSearch, KeyRound, Store } from 'lucide-react'
import { type FormEvent, type ReactNode, useEffect, useState } from 'react'
import type { PlaceOption, UiState } from '../../shared/api'
import { hub } from '../hub'
import { Button, Field, Spinner, useToast } from './kit'
import { PrinterArt, useSampleHtml } from './printer-art'
import { TopBar } from './topbar'

function Steps({ current }: { current: 1 | 2 | 3 }) {
  const names = ['Cuenta', 'Sucursal', 'Comanderas']
  return (
    <ol className="steps" aria-label="Pasos">
      {names.map((name, index) => {
        const step = index + 1
        return (
          <li
            key={name}
            className={step === current ? 'is-current' : step < current ? 'is-done' : ''}
            aria-current={step === current ? 'step' : undefined}
          >
            <span className="steps-n">{step}</span>
            {name}
          </li>
        )
      })}
    </ol>
  )
}

function SetupFrame({
  state,
  children,
  art,
}: {
  state: UiState
  children: ReactNode
  art?: ReactNode
}) {
  const sample = useSampleHtml()
  return (
    <div className="screen">
      <TopBar state={state} minimal />
      <div className="setup">
        <main className="setup-main">{children}</main>
        <aside className="setup-art" aria-hidden>
          {art ?? (
            <div className="setup-art-inner">
              <PrinterArt state="printing" html={sample} size="lg" label="Imprimiendo" feeding />
              <p className="setup-art-caption">
                Cada pedido sale solo, en la comandera de su estación.
              </p>
            </div>
          )}
        </aside>
      </div>
    </div>
  )
}

// ─── El programa de antes ────────────────────────────────────────────────────

function LegacySummary({ found }: { found: NonNullable<UiState['legacy']>['found'] }) {
  if (!found) return null
  return (
    <div className="legacy-card">
      <p className="legacy-place">
        <Store aria-hidden /> {found.bar} · {found.branch}
      </p>
      <ul className="legacy-printers">
        {found.printers.map((printer) => (
          <li key={`${printer.host}-${printer.name}`}>
            <span className="legacy-name">{printer.name}</span>
            <span className="mono">{printer.host}</span>
          </li>
        ))}
      </ul>
      <p className="legacy-path" title={found.path}>
        {found.path}
      </p>
    </div>
  )
}

export function LegacyScreen({ state }: { state: UiState }) {
  const toast = useToast()
  const [busy, setBusy] = useState<'migrate' | 'fresh' | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const legacy = state.legacy
  const run = async (which: 'migrate' | 'fresh') => {
    setBusy(which)
    setProblem(null)
    const result = which === 'migrate' ? await hub.legacyMigrate() : await hub.legacyFresh()
    setBusy(null)
    if (!result.ok) setProblem(result.message)
    else
      toast.ok(which === 'migrate' ? 'Listo: todo pasó a esta app.' : 'Cerré el programa de antes.')
  }
  return (
    <SetupFrame state={state}>
      <p className="eyebrow">Antes de empezar</p>
      <h1 className="display">El programa de antes está abierto</h1>
      <p className="lead">
        Es la ventana negra que imprime las comandas hoy. Esta app lo reemplaza: lo cierro, traigo
        su configuración y las comanderas siguen imprimiendo igual, sin configurar nada de nuevo.
      </p>
      {legacy?.found ? (
        <LegacySummary found={legacy.found} />
      ) : (
        <p className="note">Su configuración la busco apenas lo cierre.</p>
      )}
      {problem ? (
        <p className="problem" role="alert">
          {problem}
        </p>
      ) : null}
      <div className="actions">
        <Button
          variant="primary"
          size="lg"
          busy={busy === 'migrate'}
          disabled={busy !== null}
          onClick={() => void run('migrate')}
          icon={<ArrowRight aria-hidden />}
        >
          {problem ? 'Reintentar' : 'Cerrarlo y pasar todo a esta app'}
        </Button>
        <Button
          variant="ghost"
          busy={busy === 'fresh'}
          disabled={busy !== null}
          onClick={() => void run('fresh')}
        >
          Cerrarlo y configurar de cero
        </Button>
      </div>
      <p className="fine">
        Mientras los dos estén abiertos no imprimo nada: si no, cada tique saldría dos veces.
      </p>
    </SetupFrame>
  )
}

// ─── Bienvenida ──────────────────────────────────────────────────────────────

function Welcome({ state, onStart }: { state: UiState; onStart: () => void }) {
  const toast = useToast()
  const [busy, setBusy] = useState<'migrate' | 'pick' | null>(null)
  const found = state.legacy?.found ?? null
  const missing = state.legacy !== null && found === null
  const migrate = async () => {
    setBusy('migrate')
    const result = await hub.legacyMigrate()
    setBusy(null)
    if (result.ok) toast.ok('Listo: traje la configuración de antes.')
    else toast.bad(result.message)
  }
  const pick = async () => {
    setBusy('pick')
    const result = await hub.legacyPick()
    setBusy(null)
    if (result.ok) toast.ok('Listo: traje la configuración de antes.')
    else if (result.message !== 'No elegiste ningún archivo.') toast.bad(result.message)
  }
  return (
    <SetupFrame state={state}>
      <p className="eyebrow">HUB Impresoras</p>
      <h1 className="display">Las comandas, en papel. Solas.</h1>
      <p className="lead">
        Manda cada pedido a la comandera de su estación apenas sale de la mesa: la cocina, la barra,
        la pizzería. Se configura una vez y sigue andando al lado del reloj, aunque cierres esta
        ventana.
      </p>
      {found ? (
        <>
          <p className="section-label">Encontré la configuración del programa de antes</p>
          <LegacySummary found={found} />
          <div className="actions">
            <Button
              variant="primary"
              size="lg"
              busy={busy === 'migrate'}
              disabled={busy !== null}
              onClick={() => void migrate()}
              icon={<ArrowRight aria-hidden />}
            >
              Usar esta configuración
            </Button>
            <Button variant="ghost" disabled={busy !== null} onClick={onStart}>
              Configurar de cero
            </Button>
          </div>
        </>
      ) : (
        <>
          {missing ? (
            <p className="note">
              Cerré el programa de antes, pero no encontré su configuración (el archivo{' '}
              <span className="mono">hub-impresoras.json</span>, al lado del programa).
            </p>
          ) : null}
          <div className="actions">
            <Button
              variant="primary"
              size="lg"
              onClick={onStart}
              icon={<ArrowRight aria-hidden />}
              data-autofocus
            >
              Empezar
            </Button>
            {missing ? (
              <Button
                variant="ghost"
                busy={busy === 'pick'}
                onClick={() => void pick()}
                icon={<FileSearch aria-hidden />}
              >
                Buscar el archivo
              </Button>
            ) : null}
          </div>
        </>
      )}
      <p className="fine">Versión {state.version}</p>
    </SetupFrame>
  )
}

// ─── La cuenta ───────────────────────────────────────────────────────────────

function Login({ state, onBack }: { state: UiState; onBack: (() => void) | null }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [show, setShow] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const again = state.place !== null
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setError(null)
    const result = await hub.login({ email, password })
    setBusy(false)
    if (!result.ok) setError(result.message)
  }
  return (
    <SetupFrame state={state}>
      {again ? null : <Steps current={1} />}
      <h1 className="display">
        {again ? 'Entrá de nuevo para seguir imprimiendo' : 'Entrá con la cuenta de la cocina'}
      </h1>
      <p className="lead">
        {again
          ? `La cuenta de ${state.place?.tenantName ?? 'la cocina'} se desconectó (¿le cambiaron la contraseña?). Mientras tanto no salen las comandas.`
          : 'La misma de la pantalla de cocina. La contraseña no se guarda: queda la sesión, cifrada en esta compu.'}
      </p>
      <form className="form" onSubmit={(event) => void submit(event)}>
        <Field label="Mail">
          {(id) => (
            <input
              id={id}
              className="input"
              type="email"
              autoComplete="username"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              required
              data-autofocus
            />
          )}
        </Field>
        <Field label="Contraseña" error={error}>
          {(id) => (
            <div className="input-wrap">
              <input
                id={id}
                className="input"
                type={show ? 'text' : 'password'}
                autoComplete="current-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                required
              />
              <button
                type="button"
                className="input-eye"
                onClick={() => setShow((value) => !value)}
                aria-label={show ? 'Ocultar la contraseña' : 'Mostrar la contraseña'}
              >
                {show ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
              </button>
            </div>
          )}
        </Field>
        <div className="actions">
          <Button
            type="submit"
            variant="primary"
            size="lg"
            busy={busy}
            icon={<KeyRound aria-hidden />}
          >
            Entrar
          </Button>
          {onBack ? (
            <Button variant="ghost" onClick={onBack} disabled={busy}>
              Volver
            </Button>
          ) : null}
        </div>
      </form>
    </SetupFrame>
  )
}

// ─── La sucursal ─────────────────────────────────────────────────────────────

function Place({ state }: { state: UiState }) {
  const toast = useToast()
  const [places, setPlaces] = useState<PlaceOption[] | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [tenantId, setTenantId] = useState<string | null>(null)
  const [branchId, setBranchId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const load = async () => {
    setProblem(null)
    setPlaces(null)
    const result = await hub.listPlaces()
    if (!result.ok) {
      setProblem(result.message)
      setPlaces([])
      return
    }
    setPlaces(result.data)
    const first = result.data[0]
    if (first) {
      setTenantId(first.id)
      setBranchId(first.branches.length === 1 ? (first.branches[0]?.id ?? null) : null)
    }
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: se carga una vez, al entrar
  useEffect(() => {
    void load()
  }, [])
  const tenant = places?.find((place) => place.id === tenantId) ?? null
  const choose = async () => {
    if (!tenantId || !branchId) return
    setBusy(true)
    const result = await hub.choosePlace({ tenantId, branchId })
    setBusy(false)
    if (!result.ok) toast.bad(result.message)
  }
  return (
    <SetupFrame state={state}>
      <Steps current={2} />
      <h1 className="display">¿Dónde están estas comanderas?</h1>
      <p className="lead">
        Elegí la sucursal donde está esta compu. Imprime los pedidos de esa sucursal.
      </p>
      {places === null ? (
        <Spinner label="Buscando los bares de la cuenta…" />
      ) : problem ? (
        <>
          <p className="problem" role="alert">
            {problem}
          </p>
          <div className="actions">
            <Button onClick={() => void load()}>Reintentar</Button>
            <Button variant="ghost" onClick={() => void hub.logout()}>
              Entrar con otra cuenta
            </Button>
          </div>
        </>
      ) : (
        <>
          {places.length > 1 ? (
            // biome-ignore lint/a11y/useSemanticElements: un grupo de botones, no un fieldset de formulario
            <div className="bar-tabs" role="group" aria-label="Bar">
              {places.map((place) => (
                <button
                  key={place.id}
                  type="button"
                  aria-pressed={place.id === tenantId}
                  className={place.id === tenantId ? 'is-on' : ''}
                  onClick={() => {
                    setTenantId(place.id)
                    setBranchId(
                      place.branches.length === 1 ? (place.branches[0]?.id ?? null) : null,
                    )
                  }}
                >
                  {place.name}
                </button>
              ))}
            </div>
          ) : null}
          {/* biome-ignore lint/a11y/useSemanticElements: un grupo de botones, no un fieldset */}
          <div className="branch-grid" role="group" aria-label="Sucursal">
            {(tenant?.branches ?? []).map((branch) => (
              <button
                key={branch.id}
                type="button"
                aria-pressed={branch.id === branchId}
                className={['branch-card', branch.id === branchId ? 'is-on' : ''].join(' ')}
                onClick={() => setBranchId(branch.id)}
              >
                <span className="branch-bar">{tenant?.name}</span>
                <span className="branch-name">{branch.name}</span>
              </button>
            ))}
          </div>
          {tenant && tenant.branches.length === 0 ? (
            <p className="problem">Ese bar no tiene sucursales cargadas.</p>
          ) : null}
          <div className="actions">
            <Button
              variant="primary"
              size="lg"
              disabled={!branchId}
              busy={busy}
              onClick={() => void choose()}
              icon={<ArrowRight aria-hidden />}
            >
              Seguir
            </Button>
            <Button variant="ghost" onClick={() => void hub.logout()} disabled={busy}>
              Entrar con otra cuenta
            </Button>
          </div>
          <p className="fine">Entraste como {state.account}.</p>
        </>
      )}
    </SetupFrame>
  )
}

export function Setup({ state }: { state: UiState }) {
  const [started, setStarted] = useState(false)
  if (!state.account) {
    if (state.place) return <Login state={state} onBack={null} />
    if (!started) return <Welcome state={state} onStart={() => setStarted(true)} />
    return <Login state={state} onBack={() => setStarted(false)} />
  }
  return <Place state={state} />
}
