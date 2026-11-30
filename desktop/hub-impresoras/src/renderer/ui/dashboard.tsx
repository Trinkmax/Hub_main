/**
 * La pantalla de todos los días: las comanderas dibujadas (cada una con el último tique saliendo por la
 * ranura), si está todo bien, y lo último que salió para reimprimir lo que haga falta.
 */
import {
  Check,
  Clock,
  Download,
  Eye,
  KeyRound,
  LoaderCircle,
  Plus,
  Printer,
  RotateCcw,
  Search,
  TriangleAlert,
  X,
} from 'lucide-react'
import { useMemo, useState } from 'react'
import type { PrinterView, TicketView, UiState } from '../../shared/api'
import { addressOf, ago, hub, kindLabel, plural, stationsOf, timeOf, useNow } from '../hub'
import { AddSheet } from './add-sheet'
import { Button, Dialog, StationChip, useToast } from './kit'
import { PrinterArt, TicketFrame, useTicketHtml } from './printer-art'
import { PrinterSheet } from './printer-sheet'
import { SettingsSheet } from './settings-sheet'
import { TopBar } from './topbar'

// ─── Arriba: cómo está todo ──────────────────────────────────────────────────

function heroOf(state: UiState, now: number) {
  const problems = state.printers.filter((printer) => printer.state === 'error')
  const printing = state.printers.some((printer) => printer.state === 'printing')
  const last = state.recent.find((ticket) => ticket.status === 'ok' && ticket.kind !== 'numero')
  const lastLine = last
    ? `Último: ${last.title} en ${last.printerName}, ${ago(last.doneAt ?? last.at, now)}.`
    : 'Todavía no salió ningún pedido desde que se abrió.'
  if (state.printers.length === 0) {
    return {
      tone: 'idle',
      title: 'Faltan las comanderas',
      text: 'Las busco en la red de esta compu: tarda unos segundos. Después elegís qué imprime cada una.',
    } as const
  }
  if (state.connection === 'auth') {
    return {
      tone: 'bad',
      title: 'Hay que entrar de nuevo',
      text: 'La cuenta de la cocina se desconectó y no estoy leyendo los pedidos.',
    } as const
  }
  if (state.connection === 'offline') {
    return {
      tone: 'bad',
      title: 'Sin internet',
      text: 'No llegan los pedidos. Apenas vuelva internet, sale todo lo que entró mientras tanto.',
    } as const
  }
  if (problems.length > 0) {
    const names = problems.map((printer) => printer.name).join(' y ')
    return {
      tone: 'bad',
      title: `${names} ${problems.length === 1 ? 'no responde' : 'no responden'}`,
      text: '¿Está prendida, con papel y en el mismo WiFi? Lo que entre sale solo apenas vuelva.',
    } as const
  }
  if (printing) return { tone: 'busy', title: 'Imprimiendo', text: lastLine } as const
  if (state.connection === 'connecting') {
    return { tone: 'idle', title: 'Conectando con HUB', text: lastLine } as const
  }
  return { tone: 'ok', title: 'Todo listo', text: lastLine } as const
}

function Hero({
  state,
  onAdd,
  onLogin,
}: {
  state: UiState
  onAdd: () => void
  onLogin: () => void
}) {
  const now = useNow()
  const hero = heroOf(state, now)
  return (
    <section className={`hero hero-${hero.tone}`} aria-live="polite">
      <div className="hero-text">
        <h1 className="hero-title">
          <span className="hero-dot" aria-hidden />
          {hero.title}
        </h1>
        <p className="hero-sub">{hero.text}</p>
        {state.printers.length === 0 ? (
          <div className="actions hero-actions">
            <Button variant="primary" icon={<Search aria-hidden />} onClick={onAdd} data-autofocus>
              Buscar comanderas
            </Button>
          </div>
        ) : state.connection === 'auth' ? (
          <div className="actions hero-actions">
            <Button variant="primary" icon={<KeyRound aria-hidden />} onClick={onLogin}>
              Entrar de nuevo
            </Button>
          </div>
        ) : null}
      </div>
      <div className="hero-count">
        <span className="hero-number">{state.todayCount.toLocaleString('es-AR')}</span>
        <span className="hero-unit">{state.todayCount === 1 ? 'tique hoy' : 'tiques hoy'}</span>
      </div>
    </section>
  )
}

function Banner({
  tone,
  children,
  action,
}: {
  tone: 'info' | 'warn'
  children: React.ReactNode
  action?: React.ReactNode
}) {
  return (
    <div className={`banner banner-${tone}`} role="status">
      <span className="banner-text">{children}</span>
      {action}
    </div>
  )
}

// ─── Las comanderas ──────────────────────────────────────────────────────────

function statusLine(printer: PrinterView, now: number): string {
  if (printer.state === 'error') {
    const since = printer.errorSince ? ago(printer.errorSince, now) : 'recién'
    if (since === 'recién') return 'No responde'
    return `No responde desde ${since.replace(/^a las /, 'las ')}`
  }
  if (printer.state === 'printing') {
    return printer.queue > 1 ? `Imprimiendo · ${printer.queue} en la fila` : 'Imprimiendo'
  }
  if (printer.lastOkAt) return `Último tique ${ago(printer.lastOkAt, now)}`
  if (printer.state === 'ready') return 'Lista, esperando pedidos'
  return 'Sin probar todavía'
}

function PrinterCard({
  printer,
  state,
  onOpen,
}: {
  printer: PrinterView
  state: UiState
  onOpen: () => void
}) {
  const now = useNow()
  const stations = stationsOf(state.stations, printer.stations)
  return (
    <article className={`pcard pcard-${printer.state}`}>
      <PrinterArt
        state={printer.state}
        ticketId={printer.lastTicketId}
        feeding={printer.state === 'printing'}
      />
      <div className="pcard-info">
        <div className="pcard-head">
          <h3 className="pcard-name">{printer.name}</h3>
          {printer.bills ? (
            <span className="tag" title="Imprime las cuentas y las facturas">
              Cuentas
            </span>
          ) : null}
        </div>
        <div className="pcard-chips">
          {stations.map((station) => (
            <StationChip key={station.id} station={station} size="sm" />
          ))}
          {printer.split && stations.length > 1 ? (
            <span className="pcard-split">un tique por estación</span>
          ) : null}
        </div>
        <p className="pcard-meta">
          <span className={`pcard-status is-${printer.state}`}>{statusLine(printer, now)}</span>
          <span className="mono">{addressOf(printer.host, printer.port)}</span>
        </p>
      </div>
      <button
        type="button"
        className="pcard-hit"
        onClick={onOpen}
        aria-label={`Abrir ${printer.name}`}
      />
    </article>
  )
}

function AddCard({ onAdd }: { onAdd: () => void }) {
  return (
    <button type="button" className="pcard pcard-add" onClick={onAdd}>
      <span className="pcard-add-icon" aria-hidden>
        <Plus />
      </span>
      <span className="pcard-add-title">Agregar comandera</span>
      <span className="pcard-add-text">Busco en la red de esta compu</span>
    </button>
  )
}

// ─── Lo último que salió ─────────────────────────────────────────────────────

function StatusIcon({ ticket }: { ticket: TicketView }) {
  if (ticket.status === 'ok') return <Check className="feed-ok" aria-label="Salió" />
  if (ticket.status === 'printing')
    return <LoaderCircle className="spin feed-busy" aria-label="Imprimiendo" />
  if (ticket.status === 'queued') return <Clock className="feed-wait" aria-label="En la fila" />
  return <TriangleAlert className="feed-bad" aria-label="No salió" />
}

function Activity({ state, onOpen }: { state: UiState; onOpen: (ticket: TicketView) => void }) {
  const toast = useToast()
  const now = useNow()
  const [filter, setFilter] = useState<string>('all')
  const [more, setMore] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const list = useMemo(
    () =>
      state.recent.filter(
        (ticket) => ticket.kind !== 'numero' && (filter === 'all' || ticket.printerId === filter),
      ),
    [state.recent, filter],
  )
  const shown = more ? list : list.slice(0, 30)
  const reprint = async (ticket: TicketView) => {
    setBusy(ticket.id)
    const result = await hub.reprint({ ticketId: ticket.id })
    setBusy(null)
    if (result.ok) toast.ok(`Salió de nuevo: ${ticket.title} en ${ticket.printerName}.`)
    else toast.bad(result.message)
  }
  return (
    <section className="activity" aria-labelledby="activity-title">
      <header className="activity-head">
        <h2 id="activity-title" className="section-title">
          Lo último que salió
        </h2>
        {state.printers.length > 1 ? (
          // biome-ignore lint/a11y/useSemanticElements: un grupo de botones, no un fieldset de formulario
          <div className="filter" role="group" aria-label="Comandera">
            <button
              type="button"
              aria-pressed={filter === 'all'}
              className={filter === 'all' ? 'is-on' : ''}
              onClick={() => setFilter('all')}
            >
              Todas
            </button>
            {state.printers.map((printer) => (
              <button
                key={printer.id}
                type="button"
                aria-pressed={filter === printer.id}
                className={filter === printer.id ? 'is-on' : ''}
                onClick={() => setFilter(printer.id)}
              >
                {printer.name}
              </button>
            ))}
          </div>
        ) : null}
      </header>
      {shown.length === 0 ? (
        <div className="feed-empty">
          <Printer aria-hidden />
          <p>
            Cuando entre un pedido, lo vas a ver acá. Si se corta el papel, desde acá se reimprime.
          </p>
        </div>
      ) : (
        <ol className="feed">
          {shown.map((ticket) => (
            <li key={ticket.id} className={`feed-row is-${ticket.status}`}>
              <span className="feed-time">{timeOf(ticket.at)}</span>
              <span className="feed-icon">
                <StatusIcon ticket={ticket} />
              </span>
              <span className="feed-main">
                <span className="feed-title">
                  {ticket.title}
                  {ticket.station ? (
                    <span className="feed-station"> · {ticket.station}</span>
                  ) : null}
                  {ticket.kind !== 'comanda' ? (
                    <span className="feed-kind">{kindLabel(ticket.kind)}</span>
                  ) : null}
                </span>
                <span className="feed-sub">
                  {ticket.status === 'error'
                    ? `No salió en ${ticket.printerName}: ${ticket.error ?? 'no contesta'}`
                    : ticket.status === 'queued'
                      ? `Esperando a ${ticket.printerName}`
                      : `${ticket.printerName}${ticket.doneAt ? ` · ${ago(ticket.doneAt, now)}` : ''}`}
                </span>
              </span>
              <span className="feed-actions">
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<Eye aria-hidden />}
                  onClick={() => onOpen(ticket)}
                >
                  Ver
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<RotateCcw aria-hidden />}
                  busy={busy === ticket.id}
                  onClick={() => void reprint(ticket)}
                >
                  Reimprimir
                </Button>
              </span>
            </li>
          ))}
        </ol>
      )}
      {!more && list.length > 30 ? (
        <div className="feed-more">
          <Button variant="ghost" onClick={() => setMore(true)}>
            Ver {plural(list.length - 30, 'más', 'más')}
          </Button>
        </div>
      ) : null}
    </section>
  )
}

// ─── El tique, para verlo y reimprimirlo ─────────────────────────────────────

function TicketDialog({
  ticket,
  state,
  onClose,
}: {
  ticket: TicketView | null
  state: UiState
  onClose: () => void
}) {
  const toast = useToast()
  const html = useTicketHtml(ticket?.id ?? null)
  const [target, setTarget] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  if (!ticket) return null
  const printerId =
    target ??
    (state.printers.some((p) => p.id === ticket.printerId)
      ? ticket.printerId
      : (state.printers[0]?.id ?? null))
  const reprint = async () => {
    if (!printerId) return
    setBusy(true)
    const result = await hub.reprint({ ticketId: ticket.id, printerId })
    setBusy(false)
    if (result.ok) {
      toast.ok('Salió de nuevo.')
      onClose()
    } else toast.bad(result.message)
  }
  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title={
        <>
          {ticket.title}
          {ticket.station ? <span className="muted"> · {ticket.station}</span> : null}
        </>
      }
      actions={
        <>
          {state.printers.length > 1 ? (
            <label className="select-wrap">
              <span className="sr-only">Comandera</span>
              <select value={printerId ?? ''} onChange={(event) => setTarget(event.target.value)}>
                {state.printers.map((printer) => (
                  <option key={printer.id} value={printer.id}>
                    {printer.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <Button variant="ghost" onClick={onClose} icon={<X aria-hidden />}>
            Cerrar
          </Button>
          <Button
            variant="primary"
            busy={busy}
            disabled={!printerId}
            icon={<RotateCcw aria-hidden />}
            onClick={() => void reprint()}
            data-autofocus
          >
            Reimprimir
          </Button>
        </>
      }
    >
      <p className="muted">
        {kindLabel(ticket.kind)} · entró a las {timeOf(ticket.at)} ·{' '}
        {ticket.status === 'ok'
          ? `salió en ${ticket.printerName}`
          : ticket.status === 'error'
            ? `no salió (${ticket.error ?? 'no contesta'})`
            : 'esperando'}
      </p>
      <div className="ticket-sheet">{html ? <TicketFrame html={html} width={300} /> : null}</div>
    </Dialog>
  )
}

// ─── ¿Se leen bien las tildes? ───────────────────────────────────────────────

function AccentsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const toast = useToast()
  const answer = async (good: boolean) => {
    await hub.setSettings(
      good ? { accentsChecked: true } : { codepage: 'ascii', accentsChecked: true },
    )
    onClose()
    if (!good) {
      toast.info('Listo: imprimo sin tildes. Va otra prueba.')
      await hub.testAll()
    }
  }
  return (
    <Dialog
      open={open}
      onClose={() => void answer(true)}
      title="¿Se leen bien las tildes?"
      actions={
        <>
          <Button variant="ghost" onClick={() => void answer(false)}>
            No, salen símbolos raros
          </Button>
          <Button variant="primary" onClick={() => void answer(true)} data-autofocus>
            Sí, se leen bien
          </Button>
        </>
      }
    >
      <p>
        Mirá la última línea de la prueba: <strong className="accents">á é í ó ú ñ ¿ ¡</strong>.
        Algunas comanderas no tienen tildes; si es así, imprimo sin tildes («Clásica» sale
        «Clasica»).
      </p>
    </Dialog>
  )
}

// ─── La pantalla ─────────────────────────────────────────────────────────────

export function Dashboard({ state }: { state: UiState }) {
  const toast = useToast()
  const [adding, setAdding] = useState(state.printers.length === 0)
  const [settings, setSettings] = useState(false)
  const [openId, setOpenId] = useState<string | null>(null)
  const [ticket, setTicket] = useState<TicketView | null>(null)
  const [accents, setAccents] = useState(false)
  const open = state.printers.find((printer) => printer.id === openId) ?? null
  const afterTest = () => {
    if (!state.accentsChecked) setTimeout(() => setAccents(true), 1500)
  }
  const update = state.update
  return (
    <div className="screen">
      <TopBar state={state} onAdd={() => setAdding(true)} onSettings={() => setSettings(true)} />
      <main className="dash">
        <Hero state={state} onAdd={() => setAdding(true)} onLogin={() => void hub.logout()} />
        {update.state === 'ready' ? (
          <Banner
            tone="info"
            action={
              <Button
                size="sm"
                variant="primary"
                icon={<Download aria-hidden />}
                onClick={() => {
                  void hub.installUpdate().then((result) => {
                    if (!result.ok) toast.bad(result.message)
                  })
                }}
              >
                Actualizar ahora
              </Button>
            }
          >
            Está lista la versión {update.version}. Se instala sola a la mañana, cuando no hay
            pedidos (tarda unos segundos).
          </Banner>
        ) : null}
        {state.legacyStartup ? (
          <Banner
            tone="warn"
            action={
              <Button size="sm" onClick={() => void hub.legacyRemoveStartup()}>
                Sacarlo
              </Button>
            }
          >
            El programa de antes sigue programado para arrancar con la compu.
          </Banner>
        ) : null}
        <section className="printers" aria-label="Comanderas">
          {state.printers.map((printer) => (
            <PrinterCard
              key={printer.id}
              printer={printer}
              state={state}
              onOpen={() => setOpenId(printer.id)}
            />
          ))}
          <AddCard onAdd={() => setAdding(true)} />
        </section>
        <Activity state={state} onOpen={setTicket} />
      </main>
      <AddSheet open={adding} state={state} onClose={() => setAdding(false)} onTested={afterTest} />
      <PrinterSheet
        printer={open}
        state={state}
        onClose={() => setOpenId(null)}
        onTested={afterTest}
      />
      <SettingsSheet open={settings} state={state} onClose={() => setSettings(false)} />
      <TicketDialog ticket={ticket} state={state} onClose={() => setTicket(null)} />
      <AccentsDialog open={accents} onClose={() => setAccents(false)} />
    </div>
  )
}
