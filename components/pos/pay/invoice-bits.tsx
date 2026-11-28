'use client'

import {
  Building2,
  Check,
  Clock3,
  FileCheck,
  FileX,
  IdCard,
  LoaderCircle,
  Printer,
  ReceiptText,
  RotateCcw,
  TriangleAlert,
  UserRound,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetGrabber,
  SheetTitle,
} from '@/components/ui/sheet'
import { formatCuit, isValidCuit, normalizeCuit } from '@/lib/fiscal'
import { posFont } from '@/lib/pos/font'
import {
  FINAL_CONSUMER,
  type InvoiceReceiver,
  type InvoiceView,
  invoiceView,
  isAnonymous,
  type PosInvoice,
  receiverConditionText,
  receiverDocText,
  receiverLetter,
  receiverName,
} from '@/lib/pos/invoice/model'
import { cn } from '@/lib/utils'
import './invoice.css'

/**
 * La factura en la cuenta (facturación del salón con ARCA, migración `pos_facturacion`).
 *
 *   · `InvoiceToggle`: en el talón, en vez de «Con factura / Sin factura» cuando la sucursal factura sola.
 *     Dice qué va a salir («Factura B · Consumidor final») y deja elegir a nombre de quién.
 *   · `ReceiverSheet`: «¿A nombre de quién?»: consumidor final, una CUIT (se busca sola en ARCA: nombre y
 *     condición) o un DNI. Dice qué letra va a salir antes de confirmar.
 *   · `InvoiceCard`: cómo va la factura de un cobro (haciéndose, emitida y si salió por la barra, ARCA no
 *     contestó, rechazada) con lo que se puede hacer: reimprimir, reintentar, cambiar a nombre de quién.
 *   · `InvoiceChip`: lo mismo en una palabra, para el renglón del cobro en la cuenta.
 *
 * Quien cobra nunca tiene que hacer nada con ARCA: la factura se pide sola y, si ARCA no contesta, se
 * reintenta sola. Las pantallas solo cuentan cómo va.
 */

// ─── El talón ────────────────────────────────────────────────────────────────

export function InvoiceToggle({
  on,
  receiver,
  onToggle,
  onWho,
}: {
  on: boolean
  receiver: InvoiceReceiver
  onToggle: () => void
  onWho: () => void
}) {
  const letter = receiverLetter(receiver)
  return (
    <div className="inv-toggle-row" data-testid="pay-invoice-row">
      <button
        type="button"
        className="pay-toggle inv-toggle"
        aria-pressed={on}
        onClick={onToggle}
        data-testid="pay-invoice"
      >
        {on ? <FileCheck aria-hidden strokeWidth={2.2} /> : <FileX aria-hidden strokeWidth={2.2} />}
        <span className="inv-toggle-text">
          <b>{on ? `Factura ${letter}` : 'Sin factura'}</b>
          {on ? <small>{receiverName(receiver)}</small> : null}
        </span>
      </button>
      {on ? (
        <button
          type="button"
          className="pay-toggle inv-who"
          onClick={onWho}
          data-testid="pay-invoice-who"
        >
          {isAnonymous(receiver) ? (
            <>
              <Building2 aria-hidden strokeWidth={2.2} />
              ¿Factura A?
            </>
          ) : (
            <>
              <UserRound aria-hidden strokeWidth={2.2} />
              Cambiar
            </>
          )}
        </button>
      ) : null}
    </div>
  )
}

// ─── ¿A nombre de quién? ─────────────────────────────────────────────────────

/** Lo que contesta la búsqueda de una CUIT en ARCA (la acción `lookupInvoiceCuit`). */
export type CuitLookup =
  | {
      ok: true
      cuit: string
      name: string
      condicion: number | null
      address: string | null
      active: boolean
      testData: boolean
    }
  | { ok: false; code: string; message: string }

type Mode = 'cf' | 'cuit' | 'dni'

/** Condiciones para elegir a mano (si ARCA no contesta o no la deja clara). */
const CONDITIONS: ReadonlyArray<{ id: number; label: string; letter: 'A' | 'B' }> = [
  { id: 1, label: 'Responsable inscripto', letter: 'A' },
  { id: 6, label: 'Monotributo', letter: 'A' },
  { id: 4, label: 'Exento', letter: 'B' },
  { id: 5, label: 'Consumidor final', letter: 'B' },
]

function cuitDisplay(digits: string): string {
  const d = digits.slice(0, 11)
  if (d.length <= 2) return d
  if (d.length <= 10) return `${d.slice(0, 2)}-${d.slice(2)}`
  return `${d.slice(0, 2)}-${d.slice(2, 10)}-${d.slice(10)}`
}

export function ReceiverSheet({
  open,
  initial,
  title = '¿A nombre de quién va la factura?',
  note,
  onClose,
  onConfirm,
  onLookup,
}: {
  open: boolean
  initial: InvoiceReceiver
  title?: string
  /** Una línea debajo del título (p. ej. «La B que ya salió se anula sola con una nota de crédito»). */
  note?: string | null
  onClose: () => void
  /** Devuelve `null` si salió bien; si no, el mensaje. */
  onConfirm: (receiver: InvoiceReceiver) => Promise<string | null> | string | null
  onLookup: (cuit: string) => Promise<CuitLookup>
}) {
  const [mode, setMode] = useState<Mode>('cf')
  const [cuit, setCuit] = useState('')
  const [dni, setDni] = useState('')
  const [name, setName] = useState('')
  const [condicion, setCondicion] = useState<number | null>(null)
  const [found, setFound] = useState<CuitLookup | null>(null)
  const [searching, setSearching] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const asked = useRef<string | null>(null)

  // Al abrir, arranca con lo que ya estaba elegido.
  useEffect(() => {
    if (!open) return
    setError(null)
    setBusy(false)
    if (isAnonymous(initial)) {
      setMode('cf')
      setCuit('')
      setDni('')
      setName('')
      setCondicion(null)
      setFound(null)
      asked.current = null
      return
    }
    if (initial.doc_tipo === 96) {
      setMode('dni')
      setDni(initial.doc_nro ?? '')
      setName(initial.name ?? '')
      return
    }
    setMode('cuit')
    setCuit(initial.doc_nro ?? '')
    setName(initial.name ?? '')
    setCondicion(initial.condicion ?? null)
    setFound(
      initial.name
        ? {
            ok: true,
            cuit: initial.doc_nro ?? '',
            name: initial.name,
            condicion: initial.condicion ?? null,
            address: initial.address ?? null,
            active: true,
            testData: false,
          }
        : null,
    )
    asked.current = initial.doc_nro ?? null
  }, [open, initial])

  const digits = normalizeCuit(cuit)
  const cuitOk = digits.length === 11 && isValidCuit(digits)
  const cuitBad = digits.length === 11 && !cuitOk

  // Con los 11 números bien, se busca sola en ARCA (una vez por CUIT).
  useEffect(() => {
    if (!open || mode !== 'cuit' || !cuitOk || asked.current === digits) return
    asked.current = digits
    setSearching(true)
    setFound(null)
    let alive = true
    void onLookup(digits)
      .then((result) => {
        if (!alive) return
        setFound(result)
        if (result.ok) {
          setName(result.name)
          setCondicion(result.condicion)
        }
      })
      .catch(() => {
        if (alive)
          setFound({
            ok: false,
            code: 'error',
            message: 'No se pudo buscar. Elegí la condición a mano.',
          })
      })
      .finally(() => {
        if (alive) setSearching(false)
      })
    return () => {
      alive = false
    }
  }, [open, mode, cuitOk, digits, onLookup])

  const chosen: InvoiceReceiver | null =
    mode === 'cf'
      ? FINAL_CONSUMER
      : mode === 'dni'
        ? /^\d{7,8}$/.test(dni)
          ? {
              doc_tipo: 96,
              doc_nro: dni,
              condicion: 5,
              ...(name.trim() ? { name: name.trim() } : {}),
            }
          : null
        : cuitOk && condicion !== null && name.trim()
          ? {
              doc_tipo: 80,
              doc_nro: digits,
              condicion,
              name: name.trim(),
              ...(found?.ok && found.address ? { address: found.address } : {}),
            }
          : null
  const letter = chosen ? receiverLetter(chosen) : null
  const needsCondition =
    mode === 'cuit' && cuitOk && !searching && (!found?.ok || found.condicion === null)

  const confirm = async () => {
    if (!chosen || busy) return
    setBusy(true)
    setError(null)
    const result = await onConfirm(chosen)
    setBusy(false)
    if (result) setError(result)
  }

  return (
    <Sheet open={open} onOpenChange={(next) => !next && !busy && onClose()}>
      <SheetContent
        side="bottom"
        showClose={false}
        className={cn('pos pos-sheet pay-sheet inv-sheet', posFont.variable)}
        data-testid="invoice-receiver-sheet"
      >
        <SheetGrabber />
        <div className="pos-sheet-body pay-sheet-body">
          <div className="pay-sheet-head">
            <SheetTitle className="pos-sheet-title pay-sheet-title">{title}</SheetTitle>
            <SheetDescription className="pay-sheet-sub">
              {note ?? 'La factura se hace sola al cobrar. Elegí solo si te piden otra cosa.'}
            </SheetDescription>
          </div>

          <fieldset className="inv-modes">
            <legend className="sr-only">A nombre de quién</legend>
            {(
              [
                { id: 'cf', icon: ReceiptText, label: 'Consumidor final', sub: 'Factura B' },
                { id: 'cuit', icon: Building2, label: 'Con CUIT', sub: 'Factura A o B' },
                { id: 'dni', icon: IdCard, label: 'Con DNI', sub: 'Factura B' },
              ] as const
            ).map(({ id, icon: Icon, label, sub }) => (
              <button
                key={id}
                type="button"
                aria-pressed={mode === id}
                className="inv-mode"
                onClick={() => {
                  setMode(id)
                  setError(null)
                }}
                data-testid={`invoice-mode-${id}`}
              >
                <Icon aria-hidden strokeWidth={2.1} />
                <b>{label}</b>
                <small>{sub}</small>
              </button>
            ))}
          </fieldset>

          {mode === 'cuit' ? (
            <div className="inv-field">
              <label htmlFor="inv-cuit">CUIT</label>
              <input
                id="inv-cuit"
                inputMode="numeric"
                autoComplete="off"
                placeholder="30-71234567-1"
                value={cuitDisplay(digits)}
                onChange={(event) => {
                  setCuit(normalizeCuit(event.target.value).slice(0, 11))
                  setError(null)
                }}
                aria-invalid={cuitBad}
                data-testid="invoice-cuit"
              />
              {cuitBad ? (
                <p className="inv-hint is-bad">Esa CUIT no da: revisá el último número.</p>
              ) : !cuitOk ? (
                <p className="inv-hint">Son 11 números. La buscamos en ARCA sola.</p>
              ) : null}

              {searching ? (
                <p className="inv-found is-searching" role="status">
                  <LoaderCircle className="inv-spin" aria-hidden strokeWidth={2.4} />
                  Buscando en ARCA…
                </p>
              ) : found?.ok ? (
                <div className="inv-found" data-testid="invoice-found">
                  <span className="inv-letter" aria-hidden>
                    {letter ?? '·'}
                  </span>
                  <span className="inv-found-text">
                    <b>{found.name}</b>
                    <small>
                      CUIT {formatCuit(found.cuit)}
                      {found.condicion !== null
                        ? ` · ${receiverConditionText({ doc_tipo: 80, doc_nro: found.cuit, condicion: found.condicion })}`
                        : ''}
                    </small>
                    {found.address ? <small>{found.address}</small> : null}
                    {!found.active ? (
                      <small className="is-bad">ARCA dice que esta CUIT está inactiva.</small>
                    ) : null}
                  </span>
                </div>
              ) : found && !found.ok ? (
                <p className="inv-hint is-warn" role="status">
                  {found.message}
                </p>
              ) : null}

              {needsCondition ? (
                <>
                  <p className="inv-q">¿Qué es frente al IVA?</p>
                  <div className="inv-conds">
                    {CONDITIONS.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        className="pay-opt"
                        aria-pressed={condicion === c.id}
                        onClick={() => setCondicion(c.id)}
                      >
                        {c.label}
                        <small>Factura {c.letter}</small>
                      </button>
                    ))}
                  </div>
                  {!found?.ok ? (
                    <>
                      <label htmlFor="inv-name">Nombre o razón social</label>
                      <input
                        id="inv-name"
                        autoComplete="off"
                        value={name}
                        maxLength={120}
                        onChange={(event) => setName(event.target.value)}
                        data-testid="invoice-name"
                      />
                    </>
                  ) : null}
                </>
              ) : null}
            </div>
          ) : mode === 'dni' ? (
            <div className="inv-field">
              <label htmlFor="inv-dni">DNI</label>
              <input
                id="inv-dni"
                inputMode="numeric"
                autoComplete="off"
                placeholder="30123456"
                value={dni}
                onChange={(event) => setDni(event.target.value.replace(/\D/g, '').slice(0, 8))}
                data-testid="invoice-dni"
              />
              <label htmlFor="inv-dni-name">Nombre (opcional)</label>
              <input
                id="inv-dni-name"
                autoComplete="off"
                value={name}
                maxLength={120}
                onChange={(event) => setName(event.target.value)}
              />
            </div>
          ) : (
            <p className="inv-cf">
              <ReceiptText aria-hidden strokeWidth={2} />
              Factura B a consumidor final, sin datos. Es la de siempre.
            </p>
          )}

          {error ? (
            <p className="pay-alert" role="alert">
              <span>{error}</span>
            </p>
          ) : null}

          <div className="pay-sheet-foot">
            <button
              type="button"
              className="pos-btn pos-btn-quiet"
              onClick={onClose}
              disabled={busy}
            >
              Cancelar
            </button>
            <button
              type="button"
              className="pos-btn pos-btn-primary"
              onClick={() => void confirm()}
              disabled={!chosen || busy || searching}
              data-testid="invoice-receiver-ok"
            >
              {busy ? <LoaderCircle className="inv-spin" aria-hidden strokeWidth={2.6} /> : null}
              {letter ? `Hacer Factura ${letter}` : 'Elegí a quién'}
            </button>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  )
}

// ─── Cómo va ─────────────────────────────────────────────────────────────────

const TONE_ICON: Readonly<Record<InvoiceView['tone'], typeof Check>> = {
  ok: Check,
  busy: LoaderCircle,
  wait: Clock3,
  error: TriangleAlert,
  muted: ReceiptText,
}

export type InvoiceActions = {
  /** Reimprimir por la comandera de la barra. */
  onPrint?: (invoice: PosInvoice) => void
  /** Imprimir en esta compu (si la comandera no anda). */
  onPrintHere?: (invoice: PosInvoice) => void
  onRetry?: (invoice: PosInvoice) => void
  /** Cambiar a nombre de quién (Factura A después de cobrar). */
  onReceiver?: (invoice: PosInvoice) => void
  /** La acción que está viajando (`print`, `retry`…), para mostrar la ruedita. */
  busy?: string | null
}

/** Hace cuánto que la factura está autorizada y no salió: después de esto se ofrece imprimir acá. */
const PRINT_GRACE_MS = 25_000

/** ARCA la rechazó por el documento o la condición del cliente: se arregla cambiando los datos. */
function receiverProblem(invoice: PosInvoice): boolean {
  return (
    invoice.status === 'failed' &&
    (invoice.last_error_key === 'arca_receiver_document' ||
      invoice.last_error_key === 'arca_receiver_condition')
  )
}

export function InvoiceCard({
  invoice,
  credit,
  nowMs,
  compact = false,
  actions = {},
}: {
  invoice: PosInvoice
  credit: PosInvoice | null
  nowMs: number
  compact?: boolean
  actions?: InvoiceActions
}) {
  const view = invoiceView(invoice, credit)
  const Icon = TONE_ICON[view.tone]
  const authorized = invoice.status === 'authorized' && !credit
  const late =
    authorized &&
    invoice.print_wanted &&
    !invoice.printed_at &&
    invoice.authorized_at !== null &&
    nowMs - Date.parse(invoice.authorized_at) > PRINT_GRACE_MS
  const who = isAnonymous(invoice.receiver)
    ? null
    : `${receiverName(invoice.receiver)}${receiverDocText(invoice.receiver) ? ` · ${receiverDocText(invoice.receiver)}` : ''}`
  return (
    <div
      className={cn('inv-card', `is-${view.tone}`, compact && 'is-compact')}
      role="status"
      data-testid="invoice-card"
      data-status={invoice.status}
    >
      <span className="inv-card-icon" aria-hidden>
        <Icon className={view.tone === 'busy' ? 'inv-spin' : undefined} strokeWidth={2.4} />
      </span>
      <span className="inv-card-text">
        <b>{view.title}</b>
        {who ? <small>{who}</small> : null}
        {late ? (
          <small>No salió por la comandera de la barra. ¿Está prendido HUB Impresoras?</small>
        ) : view.detail ? (
          <small>{view.detail}</small>
        ) : null}
      </span>
      {compact ? null : (
        <span className="inv-card-acts">
          {authorized && invoice.printable && actions.onPrint ? (
            <button
              type="button"
              className="inv-act"
              onClick={() => actions.onPrint?.(invoice)}
              disabled={actions.busy === 'print'}
              data-testid="invoice-print"
            >
              {actions.busy === 'print' ? (
                <LoaderCircle className="inv-spin" aria-hidden />
              ) : (
                <Printer aria-hidden strokeWidth={2.2} />
              )}
              {invoice.printed_at ? 'Reimprimir' : 'Imprimir'}
            </button>
          ) : null}
          {late && actions.onPrintHere ? (
            <button
              type="button"
              className="inv-act"
              onClick={() => actions.onPrintHere?.(invoice)}
              data-testid="invoice-print-here"
            >
              <Printer aria-hidden strokeWidth={2.2} />
              Imprimir acá
            </button>
          ) : null}
          {invoice.status === 'failed' && actions.onRetry ? (
            <button
              type="button"
              className="inv-act"
              onClick={() => actions.onRetry?.(invoice)}
              disabled={actions.busy === 'retry'}
              data-testid="invoice-retry"
            >
              {actions.busy === 'retry' ? (
                <LoaderCircle className="inv-spin" aria-hidden />
              ) : (
                <RotateCcw aria-hidden strokeWidth={2.2} />
              )}
              Reintentar
            </button>
          ) : null}
          {invoice.kind === 'invoice' &&
          !credit &&
          (invoice.status === 'authorized' ||
            invoice.status === 'pending' ||
            invoice.status === 'failed') &&
          actions.onReceiver ? (
            <button
              type="button"
              className="inv-act"
              onClick={() => actions.onReceiver?.(invoice)}
              data-testid="invoice-receiver"
            >
              <Building2 aria-hidden strokeWidth={2.2} />
              {/* Si ARCA la rechazó por los datos del cliente, el texto dice «Cambiar datos». */}
              {isAnonymous(invoice.receiver) && !receiverProblem(invoice)
                ? '¿Factura A?'
                : 'Cambiar datos'}
            </button>
          ) : null}
        </span>
      )}
    </div>
  )
}

/** En el renglón del cobro: la letra y el número, o cómo va. */
export function InvoiceChip({
  invoice,
  credit,
}: {
  invoice: PosInvoice
  credit: PosInvoice | null
}) {
  const view = invoiceView(invoice, credit)
  const letter = invoice.cbte_tipo === 1 || invoice.cbte_tipo === 3 ? 'A' : 'B'
  const text =
    invoice.status === 'authorized' && !credit && invoice.number
      ? `F${letter} ${invoice.number}`
      : view.tone === 'busy'
        ? 'Facturando…'
        : view.tone === 'wait'
          ? 'Factura en espera'
          : view.tone === 'error'
            ? 'Factura sin hacer'
            : credit
              ? 'Factura anulada'
              : `Factura ${letter}`
  return (
    <span className={cn('inv-chip', `is-${view.tone}`)} data-testid="invoice-chip">
      {text}
    </span>
  )
}
