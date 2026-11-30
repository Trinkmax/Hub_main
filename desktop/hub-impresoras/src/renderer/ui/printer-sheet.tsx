/**
 * Una comandera: qué imprime, cómo, dónde está; probarla, reconocerla, sacarla.
 */
import { Hash, Printer, Receipt, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { PrinterView, UiState } from '../../shared/api'
import { addressOf, ago, hub, stationsLabel, useNow } from '../hub'
import { Button, Dialog, Field, Segmented, Sheet, StationChip, Switch, useToast } from './kit'
import { PrinterArt } from './printer-art'

type Form = {
  name: string
  nameTouched: boolean
  stations: string[]
  split: boolean
  paper: 80 | 58
  copies: 1 | 2
  address: string
}

function formOf(printer: PrinterView): Form {
  return {
    name: printer.name,
    nameTouched: true,
    stations: printer.stations,
    split: printer.split,
    paper: printer.paper,
    copies: printer.copies,
    address: addressOf(printer.host, printer.port),
  }
}

function parseAddress(value: string): { host: string; port: number } | null {
  const match = /^\s*([A-Za-z0-9][A-Za-z0-9.-]*?)(?::(\d{1,5}))?\s*$/.exec(value)
  if (!match?.[1]) return null
  const port = match[2] ? Number(match[2]) : 9100
  return port >= 1 && port <= 65535 ? { host: match[1], port } : null
}

export function PrinterSheet({
  printer,
  state,
  onClose,
  onTested,
}: {
  printer: PrinterView | null
  state: UiState
  onClose: () => void
  onTested: () => void
}) {
  const toast = useToast()
  const now = useNow()
  const [form, setForm] = useState<Form | null>(null)
  const [busy, setBusy] = useState<'save' | 'test' | 'number' | 'remove' | 'bills' | null>(null)
  const [confirm, setConfirm] = useState(false)
  const [addressError, setAddressError] = useState<string | null>(null)
  const printerId = printer?.id ?? null

  // biome-ignore lint/correctness/useExhaustiveDependencies: se arma al abrir otra comandera
  useEffect(() => {
    setForm(printer ? formOf(printer) : null)
    setConfirm(false)
    setAddressError(null)
  }, [printerId])

  if (!printer || !form) return null
  const original = formOf(printer)
  const dirty =
    form.name.trim() !== original.name ||
    form.stations.join() !== original.stations.join() ||
    form.split !== original.split ||
    form.paper !== original.paper ||
    form.copies !== original.copies ||
    form.address.trim() !== original.address

  const set = (patch: Partial<Form>) =>
    setForm((current) => {
      if (!current) return current
      const next = { ...current, ...patch }
      if (patch.stations && !next.nameTouched)
        next.name = stationsLabel(state.stations, next.stations)
      return next
    })
  const toggle = (id: string) =>
    set({
      stations: form.stations.includes(id)
        ? form.stations.filter((value) => value !== id)
        : [...form.stations, id],
    })

  const save = async () => {
    const address = parseAddress(form.address)
    if (!address) {
      setAddressError('Escribila como 192.168.0.50')
      return
    }
    if (form.stations.length === 0) {
      toast.bad('Elegí qué imprime (al menos una estación).')
      return
    }
    setBusy('save')
    const result = await hub.savePrinter({
      id: printer.id,
      name: form.name.trim(),
      host: address.host,
      port: address.port,
      stations: form.stations,
      split: form.split,
      copies: form.copies,
      paper: form.paper,
    })
    setBusy(null)
    if (result.ok) {
      toast.ok('Guardado.')
      onClose()
    } else toast.bad(result.message)
  }

  const test = async () => {
    setBusy('test')
    const result = await hub.testPrinter({ id: printer.id })
    setBusy(null)
    if (result.ok) {
      toast.ok(`Salió la prueba en ${printer.name}.`)
      onTested()
    } else toast.bad(result.message)
  }

  const number = async () => {
    setBusy('number')
    const index = state.printers.findIndex((item) => item.id === printer.id) + 1
    const result = await hub.identify({ host: printer.host, port: printer.port, number: index })
    setBusy(null)
    if (result.ok) toast.ok(`Salió «Impresora ${index}».`)
    else toast.bad(result.message)
  }

  const takeBills = async () => {
    setBusy('bills')
    const result = await hub.setSettings({ billPrinterId: printer.id })
    setBusy(null)
    if (result.ok) toast.ok(`Las cuentas y las facturas salen por ${printer.name}.`)
    else toast.bad(result.message)
  }

  const remove = async () => {
    setBusy('remove')
    const result = await hub.removePrinter({ id: printer.id })
    setBusy(null)
    setConfirm(false)
    if (result.ok) {
      toast.ok(`Saqué ${printer.name}.`)
      onClose()
    } else toast.bad(result.message)
  }

  const status =
    printer.state === 'error'
      ? `No responde${printer.lastError ? ` (${printer.lastError})` : ''}`
      : printer.state === 'printing'
        ? 'Imprimiendo'
        : printer.lastOkAt
          ? `Último tique ${ago(printer.lastOkAt, now)}`
          : printer.state === 'ready'
            ? 'Lista'
            : 'Sin probar todavía'

  return (
    <>
      <Sheet
        open
        onClose={onClose}
        width={500}
        title={printer.name}
        subtitle={<span className={`sheet-status is-${printer.state}`}>{status}</span>}
        footer={
          <>
            <Button variant="danger" icon={<Trash2 aria-hidden />} onClick={() => setConfirm(true)}>
              Sacar
            </Button>
            <span className="sheet-foot-fill" />
            <Button variant="ghost" onClick={onClose}>
              {dirty ? 'Cancelar' : 'Cerrar'}
            </Button>
            <Button
              variant="primary"
              disabled={!dirty}
              busy={busy === 'save'}
              onClick={() => void save()}
            >
              Guardar
            </Button>
          </>
        }
      >
        <div className="sheet-art">
          <PrinterArt
            state={printer.state}
            ticketId={printer.lastTicketId}
            feeding={printer.state === 'printing'}
          />
          <div className="sheet-art-actions">
            <Button
              icon={<Printer aria-hidden />}
              busy={busy === 'test'}
              onClick={() => void test()}
            >
              Imprimir una prueba
            </Button>
            <Button
              variant="ghost"
              icon={<Hash aria-hidden />}
              busy={busy === 'number'}
              onClick={() => void number()}
            >
              Imprimir su número
            </Button>
          </div>
        </div>

        <p className="form-label">Qué imprime</p>
        <div className="chips">
          {state.stations.map((station) => (
            <StationChip
              key={station.id}
              station={station}
              on={form.stations.includes(station.id)}
              onToggle={() => toggle(station.id)}
            />
          ))}
        </div>
        {form.stations.length > 1 ? (
          <Switch
            checked={form.split}
            onChange={(split) => set({ split })}
            label="Un tique por estación"
            hint="Para cortarlo y darle a cada sector el suyo."
          />
        ) : null}
        <div className="bills-row">
          <Receipt aria-hidden />
          {printer.bills ? (
            <p>
              <strong>Las cuentas y las facturas salen por esta.</strong> Las que se piden desde la
              pantalla de cobro.
            </p>
          ) : (
            <>
              <p>Las cuentas y las facturas salen por otra comandera.</p>
              <Button size="sm" busy={busy === 'bills'} onClick={() => void takeBills()}>
                Que salgan por esta
              </Button>
            </>
          )}
        </div>

        <Field label="Nombre">
          {(id) => (
            <input
              id={id}
              className="input"
              value={form.name}
              maxLength={60}
              onChange={(event) => set({ name: event.target.value, nameTouched: true })}
            />
          )}
        </Field>

        <div className="opt-row">
          <span className="opt-label">Rollo</span>
          <Segmented
            label="Ancho del rollo"
            value={form.paper}
            onChange={(paper) => set({ paper })}
            options={[
              { value: 80, label: '80 mm' },
              { value: 58, label: '58 mm' },
            ]}
          />
        </div>
        <div className="opt-row">
          <span className="opt-label">Copias de cada comanda</span>
          <Segmented
            label="Copias"
            value={form.copies}
            onChange={(copies) => set({ copies })}
            options={[
              { value: 1, label: 'Una' },
              { value: 2, label: 'Dos' },
            ]}
          />
        </div>

        <Field
          label="Dirección en la red"
          error={addressError}
          hint="Si después de un corte de luz cambió, escribí la nueva (sale en la hoja de autoprueba)."
        >
          {(id) => (
            <input
              id={id}
              className="input mono"
              value={form.address}
              onChange={(event) => {
                set({ address: event.target.value })
                setAddressError(null)
              }}
            />
          )}
        </Field>
        {form.stations.join() !== original.stations.join() || form.split !== original.split ? (
          <p className="note">
            Al cambiar qué imprime, empieza desde ahora: no saca de golpe lo que ya había entrado.
          </p>
        ) : null}
      </Sheet>
      <Dialog
        open={confirm}
        tone="danger"
        onClose={() => setConfirm(false)}
        title={`¿Sacar ${printer.name}?`}
        actions={
          <>
            <Button variant="ghost" onClick={() => setConfirm(false)} data-autofocus>
              No, dejarla
            </Button>
            <Button variant="danger" busy={busy === 'remove'} onClick={() => void remove()}>
              Sí, sacarla
            </Button>
          </>
        }
      >
        <p>
          Deja de imprimir ahí. Lo de{' '}
          {stationsLabel(state.stations, printer.stations) || 'sus estaciones'} sigue saliendo solo
          en otra comandera que también lo tenga elegido.
        </p>
      </Dialog>
    </>
  )
}
