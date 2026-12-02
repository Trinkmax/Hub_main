'use client'

import { LoaderCircle, Printer } from 'lucide-react'
import { useState } from 'react'
import { useLast } from '@/components/pos/order/use-last'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetGrabber,
  SheetTitle,
} from '@/components/ui/sheet'
import { computeBill, percentToBp } from '@/lib/pos/cash/bill'
import {
  type Bill,
  type BillDiscount,
  type BillLine,
  METHOD_LABEL,
  type Payment,
  type PaymentEdit,
} from '@/lib/pos/cash/types'
import { posFont } from '@/lib/pos/font'
import { clockAt } from '@/lib/pos/order/clock'
import { isVoidPayload } from '@/lib/pos/pay/approvals'
import { bpLabel } from '@/lib/pos/pay/charge'
import { discountsAfter, planDiscount } from '@/lib/pos/pay/discount-rule'
import { groupLines, type LineGroup } from '@/lib/pos/pay/lines'
import { freeText, twoForOne } from '@/lib/pos/pay/two-for-one'
import { discountWindow } from '@/lib/pos/pay/typed'
import {
  COMP_REASONS,
  compReasonText,
  MADE_MARK,
  MADE_REASONS,
  NOT_MADE_REASONS,
  voidReasonText,
} from '@/lib/pos/unsold/reasons'
import { cn } from '@/lib/utils'
import { MoneyField, typedSettled } from './money-field'
import { minus, money } from './pay-types'

/**
 * Las hojas de la cuenta: pedir un descuento, dar de baja un renglón, mirar (y anular) un cobro.
 *
 * Todo lo que mueve plata fuera de un cobro lleva motivo. Donde no hay vuelta (dar de baja, anular),
 * elegir el motivo es la confirmación; el descuento se elige, se ve cómo queda la cuenta y recién
 * ahí se aplica o se pide.
 */

/** Lo que devuelve una acción lanzada desde una hoja: `null` salió bien; si no, el mensaje. */
export type SheetResult = Promise<string | null>

const DISCOUNT_REASONS = ['Cortesía de la casa', 'Demora', 'Reclamo', 'Promo', 'Personal del bar']
/**
 * Los motivos de una baja, en dos grupos (los mismos que en la comanda): lo que no llegó a hacerse no
 * se pierde; lo que ya estaba hecho, sí, y queda anotado así (`lib/pos/unsold/reasons.ts`).
 */
const VOID_GROUPS = [
  {
    made: false,
    title: 'No llegó a hacerse',
    hint: 'No se pierde nada.',
    reasons: NOT_MADE_REASONS,
  },
  { made: true, title: 'Ya estaba hecho', hint: 'Se pierde el producto.', reasons: MADE_REASONS },
] as const
const PAYMENT_VOID_REASONS = [
  'Medio equivocado',
  'Monto equivocado',
  'No pagó',
  'Se cobró dos veces',
]
const PERCENTS = [10, 15, 20, 50]
const MAX_REASON = 200

function sheetClass(): string {
  return cn('pos pos-sheet pay-sheet', posFont.variable)
}

function SheetError({ message }: { message: string | null }) {
  if (!message) return null
  return (
    <p className="pay-alert" role="alert">
      <span>{message}</span>
    </p>
  )
}

/** Motivos para tocar: el toque ES la confirmación. El texto libre es la última opción. */
function ReasonButtons({
  reasons,
  busy,
  submitLabel,
  onPick,
  name = 'pay',
}: {
  reasons: ReadonlyArray<string>
  /** El motivo que está viajando. */
  busy: string | null
  submitLabel: string
  onPick: (reason: string) => void
  /** Para distinguir dos listas en la misma hoja (el campo de «Otro motivo» y las pruebas). */
  name?: string
}) {
  const [other, setOther] = useState<string | null>(null)
  const typed = (other ?? '').trim()
  return (
    <>
      <div className="pay-reasons">
        {reasons.map((reason, i) => (
          <button
            key={reason}
            type="button"
            className="pay-opt"
            onClick={() => onPick(reason)}
            data-testid={`${name}-reason-${i}`}
          >
            {busy === reason ? <LoaderCircle className="pay-spin" aria-hidden /> : null}
            {reason}
          </button>
        ))}
        {other === null ? (
          <button type="button" className="pay-opt" onClick={() => setOther('')}>
            Otro motivo
          </button>
        ) : null}
      </div>
      {other !== null ? (
        <form
          className="pay-rows"
          onSubmit={(event) => {
            event.preventDefault()
            if (typed) onPick(typed)
          }}
        >
          <label className="sr-only" htmlFor={`${name}-other-reason`}>
            Otro motivo
          </label>
          <input
            id={`${name}-other-reason`}
            className="pay-text"
            type="text"
            value={other}
            maxLength={MAX_REASON}
            onChange={(event) => setOther(event.target.value)}
            placeholder="Contá qué pasó"
            autoComplete="off"
            enterKeyHint="done"
            // biome-ignore lint/a11y/noAutofocus: aparece porque acaban de tocar «Otro motivo»
            autoFocus
          />
          <button type="submit" className="pay-go" disabled={!typed || busy !== null}>
            {busy !== null && busy === typed ? (
              <LoaderCircle className="pay-spin" aria-hidden />
            ) : null}
            {typed ? submitLabel : 'Escribí el motivo'}
          </button>
        </form>
      ) : null}
    </>
  )
}

// ─── Descuento a la mesa ─────────────────────────────────────────────────────

export type DiscountChoice =
  | { kind: 'percent'; percent: number; reason: string }
  | { kind: 'amount'; amountCents: number; reason: string }

/**
 * «No se cobra»: la mesa de un socio, una invitación, el personal (pedido de los socios, 16/11/2026:
 * «lo de los socios se descuenta de stock y no cuenta la plata como ingreso»). Bonifica lo que falta
 * con su motivo y cierra la mesa: no entra plata, no cuenta como venta y queda en «Salió sin
 * venderse» con sus productos. Quien no puede dar el OK, lo pide, como cualquier descuento.
 */
export function CompSheet({
  open,
  bill,
  onClose,
  onSubmit,
}: {
  open: boolean
  bill: Bill
  onClose: () => void
  onSubmit: (reason: string) => SheetResult
}) {
  const [draft, setDraft] = useState<CompDraft>({ open: false, ...EMPTY_COMP })
  if (open !== draft.open) setDraft({ open, ...EMPTY_COMP })
  const patch = (change: Partial<CompDraft>) => setDraft((d) => ({ ...d, error: null, ...change }))

  const direct = bill.can.discount_direct
  const partial = bill.bill.paid_cents > 0 || bill.bill.deposit_cents > 0
  const base = (draft.other !== null ? draft.other : draft.reason).trim()
  const reason = base === '' ? '' : compReasonText(base, draft.who)
  const ready = reason !== ''

  const submit = async () => {
    if (!ready || draft.busy) return
    patch({ busy: true })
    const error = await onSubmit(reason)
    if (error) patch({ busy: false, error })
    else onClose()
  }

  return (
    <Sheet open={open} onOpenChange={(next) => !next && !draft.busy && onClose()}>
      <SheetContent
        side="bottom"
        showClose={false}
        className={sheetClass()}
        data-testid="comp-sheet"
      >
        <SheetGrabber />
        <div className="pos-sheet-body pay-sheet-body">
          <div className="pay-sheet-head">
            <SheetTitle className="pos-sheet-title pay-sheet-title">
              {direct ? 'No se cobra' : 'Pedir que no se cobre'}
            </SheetTitle>
            <SheetDescription className="pay-sheet-sub is-ink">
              {partial ? 'Lo que falta' : 'La mesa'} ({money(bill.bill.remaining_cents)}) no se
              cobra: no entra plata ni cuenta como venta. Queda anotado qué salió y por qué.
            </SheetDescription>
          </div>

          <fieldset className="pay-group" disabled={draft.busy}>
            <legend>
              <span className="pos-sheet-q">¿Por qué?</span>
            </legend>
            <div className="pay-opts">
              {COMP_REASONS.map((text, i) => (
                <button
                  key={text}
                  type="button"
                  className="pay-opt"
                  aria-pressed={draft.other === null && draft.reason === text}
                  onClick={() => patch({ reason: text, other: null })}
                  data-testid={`comp-reason-${i}`}
                >
                  {text}
                </button>
              ))}
              <button
                type="button"
                className="pay-opt"
                aria-pressed={draft.other !== null}
                onClick={() => patch({ other: draft.other ?? '' })}
              >
                Otro motivo
              </button>
            </div>
            {draft.other !== null ? (
              <>
                <label className="sr-only" htmlFor="pay-comp-reason">
                  Otro motivo
                </label>
                <input
                  id="pay-comp-reason"
                  className="pay-text"
                  type="text"
                  value={draft.other}
                  maxLength={80}
                  onChange={(event) => patch({ other: event.target.value })}
                  placeholder="Contá por qué"
                  autoComplete="off"
                  enterKeyHint="next"
                />
              </>
            ) : null}
          </fieldset>

          <fieldset className="pay-group" disabled={draft.busy}>
            <legend>
              <label className="pos-sheet-q" htmlFor="pay-comp-who">
                ¿Para quién?
              </label>
              <small>Si querés: el socio o el invitado.</small>
            </legend>
            <input
              id="pay-comp-who"
              className="pay-text"
              type="text"
              value={draft.who}
              maxLength={60}
              onChange={(event) => patch({ who: event.target.value })}
              placeholder="Nombre"
              autoComplete="off"
              enterKeyHint="done"
              data-testid="comp-who"
            />
          </fieldset>

          <SheetError message={draft.error} />

          <div className="pay-sheet-foot">
            <button
              type="button"
              className="pos-btn pos-btn-quiet"
              onClick={onClose}
              disabled={draft.busy}
            >
              Cancelar
            </button>
            <button
              type="button"
              className="pos-btn pos-btn-primary"
              onClick={() => void submit()}
              disabled={!ready || draft.busy}
              data-testid="comp-submit"
            >
              {draft.busy ? <LoaderCircle className="pay-spin size-5" aria-hidden /> : null}
              {!ready ? 'Elegí el motivo' : direct ? 'No cobrar y cerrar' : 'Pedir el OK'}
            </button>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  )
}

type CompDraft = {
  open: boolean
  reason: string
  other: string | null
  who: string
  busy: boolean
  error: string | null
}

const EMPTY_COMP: Omit<CompDraft, 'open'> = {
  reason: '',
  other: null,
  who: '',
  busy: false,
  error: null,
}

type DiscountDraft = {
  mode: 'percent' | 'other' | 'amount' | '2x1' | null
  percent: number | null
  otherText: string
  cents: number | null
  kept: number | null
  /** Los productos del 2x1 (`LineGroup.key`). */
  picked: string[]
  reason: string
  otherReason: string | null
  busy: boolean
  error: string | null
}

const EMPTY_DISCOUNT: DiscountDraft = {
  mode: null,
  percent: null,
  otherText: '',
  cents: null,
  kept: null,
  picked: [],
  reason: '',
  otherReason: null,
  busy: false,
  error: null,
}

/** «12,5» → 12.5. Hasta dos decimales, entre 0 y 100. */
function parsePercent(text: string): number | null {
  const clean = text.trim().replace(',', '.')
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(clean)) return null
  const value = Number(clean)
  return value > 0 && value <= 100 ? value : null
}

export function DiscountSheet({
  open,
  bill,
  twoForOneFrom = null,
  onClose,
  onSubmit,
}: {
  open: boolean
  bill: Bill
  /** Se abrió desde un producto de la cuenta («2x1 en …»): arranca en el 2x1 con ese producto. */
  twoForOneFrom?: string | null
  onClose: () => void
  onSubmit: (choice: DiscountChoice) => SheetResult
}) {
  const [draft, setDraft] = useState<DiscountDraft & { open: boolean }>({
    open: false,
    ...EMPTY_DISCOUNT,
  })
  if (open !== draft.open) {
    setDraft({
      open,
      ...EMPTY_DISCOUNT,
      ...(open && twoForOneFrom ? { mode: '2x1' as const, picked: [twoForOneFrom] } : {}),
    })
  }
  const patch = (change: Partial<DiscountDraft>) =>
    setDraft((d) => ({ ...d, error: null, ...change }))

  const direct = bill.can.discount_direct
  // Un descuento por mesa: si ya tiene, el nuevo lo reemplaza. Lo que se puede descontar en pesos llega
  // hasta lo que faltaría sin el que está.
  const current = bill.discounts
  const currentOff = current.reduce((sum, item) => sum + item.amount_cents, 0)
  const range = discountWindow(
    bill.bill.subtotal_cents,
    bill.bill.remaining_cents + (current.length > 0 ? currentOff : 0),
  )
  const percent =
    draft.mode === 'percent'
      ? draft.percent
      : draft.mode === 'other'
        ? parsePercent(draft.otherText)
        : null
  const cents =
    draft.mode === 'amount' && typedSettled(draft.cents, range, draft.kept) ? draft.cents : null
  // El 2x1: lo elegido de la cuenta, en cada par la más barata gratis (`lib/pos/pay/two-for-one.ts`).
  const groups = groupLines(bill.lines)
  const promo =
    draft.mode === '2x1'
      ? twoForOne(groups.filter((group) => draft.picked.includes(group.key)))
      : null
  const chosen =
    percent !== null
      ? ({ kind: 'percent', value: percentToBp(percent) } as const)
      : cents !== null
        ? ({ kind: 'amount', value: cents } as const)
        : promo !== null && promo.cents > 0
          ? ({ kind: 'amount', value: promo.cents } as const)
          : null
  const reason =
    promo !== null
      ? promo.reason
      : (draft.otherReason !== null ? draft.otherReason : draft.reason).trim()
  const togglePick = (key: string) =>
    patch({
      picked: draft.picked.includes(key)
        ? draft.picked.filter((picked) => picked !== key)
        : [...draft.picked, key],
    })
  const plan = chosen ? planDiscount(current, chosen, bill.bill.remaining_cents) : null

  const after = chosen
    ? computeBill({
        subtotalCents: bill.bill.subtotal_cents,
        discounts: discountsAfter(current, chosen, bill.bill.remaining_cents),
        // La seña que ya se está usando es todo lo que hay disponible para esta mesa: si la cuenta
        // baja, se usa menos; nunca más.
        depositAvailableCents: bill.bill.deposit_cents,
        payments: bill.payments,
      })
    : null
  const tooMuch = after !== null && after.overpaid_cents > 0
  const same = plan?.kind === 'same'
  const ready = chosen !== null && reason !== '' && !tooMuch && !same
  const replacing = current.length > 0 && plan?.kind !== 'closes'

  const submit = async () => {
    if (!ready || draft.busy || chosen === null) return
    patch({ busy: true })
    const error = await onSubmit(
      chosen.kind === 'percent' && percent !== null
        ? { kind: 'percent', percent, reason }
        : { kind: 'amount', amountCents: chosen.value, reason },
    )
    if (error) patch({ busy: false, error })
    else onClose()
  }

  return (
    <Sheet open={open} onOpenChange={(next) => !next && !draft.busy && onClose()}>
      <SheetContent
        side="bottom"
        showClose={false}
        className={sheetClass()}
        data-testid="discount-sheet"
      >
        <SheetGrabber />
        <div className="pos-sheet-body pay-sheet-body">
          <div className="pay-sheet-head">
            <SheetTitle className="pos-sheet-title pay-sheet-title">
              {current.length > 0
                ? direct
                  ? 'Cambiar el descuento'
                  : 'Pedir cambiar el descuento'
                : direct
                  ? 'Descuento a la mesa'
                  : 'Pedir un descuento'}
            </SheetTitle>
            <SheetDescription className="pay-sheet-sub is-ink">
              {direct
                ? 'Se aplica ahora. Queda anotado quién fue.'
                : 'El encargado da el OK desde su celular. Hasta entonces el total no cambia.'}
            </SheetDescription>
          </div>

          {current.length > 0 ? (
            <div className="pay-current" data-testid="discount-current">
              <p className="pay-current-head">
                <b>
                  La mesa ya tiene{' '}
                  {current
                    .map((item) =>
                      item.kind === 'percent' ? bpLabel(item.value) : money(item.amount_cents),
                    )
                    .join(' + ')}{' '}
                  de descuento
                </b>
                <span>
                  {current.map((item) => item.reason).join(' · ')} · se aplica a toda la cuenta,
                  también a lo que paga cada uno.
                </span>
              </p>
              <p className="pay-current-rule">
                Los descuentos no se suman: el que elijas reemplaza al que está.
              </p>
            </div>
          ) : null}

          <fieldset className="pay-group" disabled={draft.busy}>
            <legend>
              <span className="pos-sheet-q">¿Cuánto?</span>
            </legend>
            <div className="pay-opts">
              <button
                type="button"
                className="pay-opt"
                aria-pressed={draft.mode === '2x1'}
                onClick={() => patch({ mode: '2x1' })}
                data-testid="discount-2x1"
              >
                2x1
              </button>
              {PERCENTS.map((value) => (
                <button
                  key={value}
                  type="button"
                  className="pay-opt"
                  aria-pressed={draft.mode === 'percent' && draft.percent === value}
                  onClick={() => patch({ mode: 'percent', percent: value })}
                  data-testid={`discount-${value}`}
                >
                  {value} %
                </button>
              ))}
              <button
                type="button"
                className="pay-opt"
                aria-pressed={draft.mode === 'other'}
                onClick={() => patch({ mode: 'other' })}
              >
                Otro %
              </button>
              <button
                type="button"
                className="pay-opt"
                aria-pressed={draft.mode === 'amount'}
                onClick={() => patch({ mode: 'amount', kept: null })}
                data-testid="discount-amount"
              >
                En pesos
              </button>
            </div>
            {draft.mode === 'other' ? (
              <div className="pay-money-field">
                <label className="sr-only" htmlFor="pay-discount-percent">
                  Porcentaje de descuento
                </label>
                <div className="pay-money">
                  <input
                    id="pay-discount-percent"
                    type="text"
                    inputMode="decimal"
                    autoComplete="off"
                    enterKeyHint="done"
                    placeholder="12,5"
                    value={draft.otherText}
                    onChange={(event) =>
                      patch({ otherText: event.target.value.replace(/[^\d.,]/g, '').slice(0, 6) })
                    }
                    // biome-ignore lint/a11y/noAutofocus: aparece porque acaban de tocar «Otro %»
                    autoFocus
                  />
                  <span aria-hidden>%</span>
                </div>
              </div>
            ) : null}
            {draft.mode === 'amount' ? (
              <MoneyField
                id="pay-discount-amount"
                label="Descuento en pesos"
                hideLabel
                value={draft.cents}
                onChange={(value) => patch({ cents: value })}
                range={range}
                kept={draft.kept}
                onKeep={(value) => patch({ kept: value })}
                tooHigh={`No puede ser más de lo que falta: ${money(bill.bill.remaining_cents)}.`}
                autoFocus
                testId="discount-amount-input"
              />
            ) : null}
          </fieldset>

          {draft.mode === '2x1' ? (
            <fieldset className="pay-group" disabled={draft.busy} data-testid="discount-2x1-pick">
              <legend>
                <span className="pos-sheet-q">¿En qué?</span>
                <small>En cada par va gratis la más barata.</small>
              </legend>
              <div className="pay-opts">
                {groups.map((group, index) => (
                  <button
                    key={group.key}
                    type="button"
                    className="pay-opt"
                    aria-pressed={draft.picked.includes(group.key)}
                    onClick={() => togglePick(group.key)}
                    data-testid={`discount-2x1-line-${index}`}
                  >
                    {group.quantity} × {group.name}
                    <small>{money(group.unitCents)} c/u</small>
                  </button>
                ))}
              </div>
              {promo !== null && promo.units > 0 ? (
                <p className="pay-sheet-sub is-ink" data-testid="discount-2x1-free">
                  {promo.cents > 0
                    ? `${promo.free.reduce((sum, item) => sum + item.quantity, 0) === 1 ? 'Va' : 'Van'} gratis ${freeText(promo.free)}: ${money(promo.cents)}.`
                    : 'Con una sola no hay 2x1: elegí otra más.'}
                </p>
              ) : null}
            </fieldset>
          ) : null}

          {draft.mode === '2x1' ? null : (
            <fieldset className="pay-group" disabled={draft.busy}>
              <legend>
                <span className="pos-sheet-q">¿Por qué?</span>
                <small>Queda anotado.</small>
              </legend>
              <div className="pay-opts">
                {DISCOUNT_REASONS.map((text, i) => (
                  <button
                    key={text}
                    type="button"
                    className="pay-opt"
                    aria-pressed={draft.otherReason === null && draft.reason === text}
                    onClick={() => patch({ reason: text, otherReason: null })}
                    data-testid={`discount-reason-${i}`}
                  >
                    {text}
                  </button>
                ))}
                <button
                  type="button"
                  className="pay-opt"
                  aria-pressed={draft.otherReason !== null}
                  onClick={() => patch({ otherReason: draft.otherReason ?? '' })}
                >
                  Otro motivo
                </button>
              </div>
              {draft.otherReason !== null ? (
                <>
                  <label className="sr-only" htmlFor="pay-discount-reason">
                    Otro motivo
                  </label>
                  <input
                    id="pay-discount-reason"
                    className="pay-text"
                    type="text"
                    value={draft.otherReason}
                    maxLength={MAX_REASON}
                    onChange={(event) => patch({ otherReason: event.target.value })}
                    placeholder="Contá por qué"
                    autoComplete="off"
                    enterKeyHint="done"
                  />
                </>
              ) : null}
            </fieldset>
          )}

          {after ? (
            same ? (
              <p className="pay-sheet-sub" data-testid="discount-same">
                La mesa ya tiene ese descuento: no hace falta ponerlo otra vez.
              </p>
            ) : tooMuch ? (
              <SheetError message="Con ese descuento quedaría cobrado de más." />
            ) : (
              <p className="pay-sheet-sub" data-testid="discount-preview">
                La cuenta queda en {money(after.due_cents)}
                {after.paid_cents > 0 ? `: faltarían ${money(after.remaining_cents)}` : ''}. Hoy
                está en {money(bill.bill.due_cents)}.
              </p>
            )
          ) : null}
          <SheetError message={draft.error} />

          <div className="pay-sheet-foot">
            <button
              type="button"
              className="pos-btn pos-btn-quiet"
              onClick={onClose}
              disabled={draft.busy}
            >
              Cancelar
            </button>
            <button
              type="button"
              className="pos-btn pos-btn-primary"
              onClick={() => void submit()}
              disabled={!ready || draft.busy}
              data-testid="discount-submit"
            >
              {draft.busy ? <LoaderCircle className="pay-spin size-5" aria-hidden /> : null}
              {chosen === null
                ? draft.mode === '2x1'
                  ? 'Elegí qué va en 2x1'
                  : 'Elegí cuánto'
                : same
                  ? 'Ya lo tiene'
                  : reason === ''
                    ? 'Elegí el motivo'
                    : !direct
                      ? 'Pedir el OK'
                      : replacing
                        ? 'Cambiar el descuento'
                        : 'Aplicar el descuento'}
            </button>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  )
}

// ─── Un descuento ya puesto ──────────────────────────────────────────────────

export function DiscountInfoSheet({
  discount,
  onClose,
  onRemove,
}: {
  discount: BillDiscount | null
  onClose: () => void
  onRemove: (discount: BillDiscount) => SheetResult
}) {
  const shown = useLast(discount)
  const [state, setState] = useState<{
    source: BillDiscount | null
    busy: boolean
    error: string | null
  }>({ source: null, busy: false, error: null })
  if (discount !== null && state.source !== discount) {
    setState({ source: discount, busy: false, error: null })
  }

  const remove = async () => {
    if (!discount || state.busy) return
    setState((s) => ({ ...s, busy: true, error: null }))
    const error = await onRemove(discount)
    if (error) setState((s) => ({ ...s, busy: false, error }))
    else onClose()
  }

  return (
    <Sheet open={discount !== null} onOpenChange={(next) => !next && !state.busy && onClose()}>
      <SheetContent
        side="bottom"
        showClose={false}
        className={sheetClass()}
        data-testid="discount-info-sheet"
      >
        <SheetGrabber />
        {shown ? (
          <div className="pos-sheet-body pay-sheet-body">
            <div className="pay-sheet-head">
              <SheetTitle className="pos-sheet-title pay-sheet-title">
                Descuento{shown.kind === 'percent' ? ` ${bpLabel(shown.value)}` : ''} ·{' '}
                {minus(shown.amount_cents)}
              </SheetTitle>
              <SheetDescription className="pay-sheet-sub">
                {shown.reason} · lo puso {shown.by_name}
                {shown.approved_by_name ? ` · OK de ${shown.approved_by_name}` : ''}
              </SheetDescription>
            </div>
            <SheetError message={state.error} />
            <div className="pay-sheet-foot">
              <button
                type="button"
                className="pos-btn pos-btn-quiet pay-danger"
                onClick={() => void remove()}
                disabled={state.busy}
                data-testid="discount-remove"
              >
                {state.busy ? <LoaderCircle className="pay-spin size-5" aria-hidden /> : null}
                Quitar el descuento
              </button>
              <button
                type="button"
                className="pos-btn pos-btn-primary"
                onClick={onClose}
                disabled={state.busy}
              >
                Dejarlo
              </button>
            </div>
          </div>
        ) : null}
      </SheetContent>
    </Sheet>
  )
}

// ─── Dar de baja un renglón ──────────────────────────────────────────────────

function lineDetail(line: BillLine): string {
  return [...line.modifiers.map((m) => m.label), line.notes ? `«${line.notes}»` : null]
    .filter(Boolean)
    .join(' · ')
}

export function BillLineSheet({
  target,
  bill,
  onClose,
  onRequest,
  onTwoForOne,
}: {
  target: LineGroup | null
  bill: Bill
  onClose: () => void
  onRequest: (line: BillLine, reason: string) => SheetResult
  /** Ponerle el 2x1 a este producto (abre el descuento con el 2x1 elegido). Sin esto, no se ofrece. */
  onTwoForOne?: (group: LineGroup) => void
}) {
  const shown = useLast(target)
  const [state, setState] = useState<{
    source: LineGroup | null
    lineId: string | null
    busy: string | null
    error: string | null
  }>({ source: null, lineId: null, busy: null, error: null })
  if (target !== null && state.source !== target) {
    setState({
      source: target,
      lineId: target.lines.length === 1 ? (target.lines[0]?.id ?? null) : null,
      busy: null,
      error: null,
    })
  }

  const direct = bill.can.void_direct
  const line = shown?.lines.find((l) => l.id === state.lineId) ?? null
  const pending = line
    ? bill.pending_approvals.some(
        (approval) => isVoidPayload(approval.payload) && approval.payload.item_id === line.id,
      )
    : false
  const paid = line ? line.paid_units > 0 : false

  const request = async (reason: string) => {
    if (!line || state.busy) return
    setState((s) => ({ ...s, busy: reason, error: null }))
    const error = await onRequest(line, reason)
    if (error) setState((s) => ({ ...s, busy: null, error }))
    else onClose()
  }

  return (
    <Sheet open={target !== null} onOpenChange={(next) => !next && !state.busy && onClose()}>
      <SheetContent
        side="bottom"
        showClose={false}
        className={sheetClass()}
        data-testid="bill-line-sheet"
      >
        <SheetGrabber />
        {shown ? (
          <div className="pos-sheet-body pay-sheet-body">
            <div className="pay-sheet-head">
              <SheetTitle className="pos-sheet-title pay-sheet-title">
                {line ? line.quantity : shown.quantity} × {shown.name}
              </SheetTitle>
              <SheetDescription className="pay-sheet-sub">
                {money(line ? line.line_total_cents : shown.totalCents)} en la cuenta
              </SheetDescription>
            </div>

            {onTwoForOne ? (
              <fieldset className="pay-group" disabled={state.busy !== null}>
                <legend>
                  <span className="pos-sheet-q">¿Es por una promo?</span>
                  <small>No hace falta darlo de baja: queda en la cuenta con su descuento.</small>
                </legend>
                <div className="pay-opts">
                  <button
                    type="button"
                    className="pay-opt"
                    onClick={() => onTwoForOne(shown)}
                    data-testid="bill-line-2x1"
                  >
                    2x1
                    <small>{shown.name}</small>
                  </button>
                </div>
              </fieldset>
            ) : null}

            {shown.lines.length > 1 ? (
              <fieldset className="pay-group" disabled={state.busy !== null}>
                <legend>
                  <span className="pos-sheet-q">¿Cuál?</span>
                  <small>Se pidió más de una vez.</small>
                </legend>
                <div className="pay-opts">
                  {shown.lines.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className="pay-opt"
                      aria-pressed={state.lineId === item.id}
                      onClick={() => setState((s) => ({ ...s, lineId: item.id, error: null }))}
                    >
                      {item.quantity} × {money(item.line_total_cents)}
                      {lineDetail(item) ? <small>{lineDetail(item)}</small> : null}
                    </button>
                  ))}
                </div>
              </fieldset>
            ) : null}

            <SheetError message={state.error} />

            {line === null ? null : paid ? (
              <p className="pay-note">Ya está cobrado: no se puede dar de baja.</p>
            ) : pending ? (
              <p className="pay-note">
                Ya hay una baja pedida para este renglón: está esperando el OK.
              </p>
            ) : (
              <fieldset className="pay-group" disabled={state.busy !== null}>
                <legend>
                  <span className="pos-sheet-q">
                    {direct ? '¿Por qué se da de baja?' : '¿Por qué pedís la baja?'}
                  </span>
                  <small>
                    {direct
                      ? 'No tiene vuelta. Queda anotado quién fue.'
                      : 'El encargado da el OK desde su celular.'}
                  </small>
                </legend>
                {VOID_GROUPS.map((group) => (
                  <div key={group.title} className="pay-reason-group">
                    <p className="pay-reason-title">
                      <b>{group.title}</b> {group.hint}
                    </p>
                    <ReasonButtons
                      name={group.made ? 'void-made' : 'void-not-made'}
                      reasons={group.reasons}
                      // El que viaja lleva la marca de «ya estaba hecho»: se compara sin ella.
                      busy={
                        state.busy === null || state.busy.endsWith(MADE_MARK) !== group.made
                          ? null
                          : state.busy.replace(MADE_MARK, '')
                      }
                      submitLabel={direct ? 'Dar de baja' : 'Pedir la baja'}
                      onPick={(reason) => void request(voidReasonText(reason, group.made))}
                    />
                  </div>
                ))}
              </fieldset>
            )}

            <div className="pay-sheet-foot">
              <button
                type="button"
                className="pos-btn pos-btn-quiet"
                onClick={onClose}
                disabled={state.busy !== null}
              >
                {line && !paid && !pending ? 'No dar de baja' : 'Cerrar'}
              </button>
            </div>
          </div>
        ) : null}
      </SheetContent>
    </Sheet>
  )
}

// ─── Un cobro ────────────────────────────────────────────────────────────────

const EDIT_FIELD: Readonly<Record<PaymentEdit['field'], string>> = {
  method: 'Medio',
  invoice: 'Factura',
  surcharge_cents: 'Recargo',
}

function editValue(edit: PaymentEdit, value: string): string {
  if (edit.field === 'method') {
    return value in METHOD_LABEL ? METHOD_LABEL[value as keyof typeof METHOD_LABEL] : value
  }
  if (edit.field === 'invoice') return value === 'true' ? 'sí' : 'no'
  return money(Number(value) || 0)
}

export function PaymentSheet({
  payment,
  bill,
  timeZone,
  onClose,
  onVoid,
  onPrint,
  invoiceSlot,
}: {
  payment: Payment | null
  bill: Bill
  timeZone: string
  onClose: () => void
  onVoid: (payment: Payment, reason: string) => SheetResult
  /** Sacar de nuevo el tique de este cobro (solo en la compu que tiene la comandera). */
  onPrint?: (payment: Payment) => void
  /** La factura de este cobro con lo que se puede hacer (si la sucursal factura sola con ARCA). */
  invoiceSlot?: React.ReactNode
}) {
  const shown = useLast(payment)
  const [state, setState] = useState<{
    source: Payment | null
    asking: boolean
    busy: string | null
    error: string | null
  }>({ source: null, asking: false, busy: null, error: null })
  if (payment !== null && state.source !== payment) {
    setState({ source: payment, asking: false, busy: null, error: null })
  }

  const voidIt = async (reason: string) => {
    if (!payment || state.busy) return
    setState((s) => ({ ...s, busy: reason, error: null }))
    const error = await onVoid(payment, reason)
    if (error) setState((s) => ({ ...s, busy: null, error }))
    else onClose()
  }

  const open = bill.session.status === 'open'
  const live = shown?.status === 'ok'
  const canVoid = Boolean(live && open && bill.can.void_payment)

  return (
    <Sheet open={payment !== null} onOpenChange={(next) => !next && !state.busy && onClose()}>
      <SheetContent
        side="bottom"
        showClose={false}
        className={sheetClass()}
        data-testid="payment-sheet"
      >
        <SheetGrabber />
        {shown ? (
          <div className="pos-sheet-body pay-sheet-body">
            <div className="pay-sheet-head">
              <SheetTitle className="pos-sheet-title pay-sheet-title">
                {METHOD_LABEL[shown.method]} · {money(shown.amount_cents)}
              </SheetTitle>
              <SheetDescription className="pay-sheet-sub is-ink">
                {[shown.payer_label, shown.is_practice ? 'de práctica' : null, 'bajó de la cuenta']
                  .filter(Boolean)
                  .join(' · ')}
              </SheetDescription>
              {live ? null : <span className="pay-stamp is-void">Anulado</span>}
            </div>

            <dl className="pay-facts">
              <div>
                <dt>Lo cobró</dt>
                <dd>
                  {shown.created_by_name} · {clockAt(shown.created_at, timeZone)}
                </dd>
              </div>
              {invoiceSlot ? null : (
                <div>
                  <dt>Factura</dt>
                  <dd>{shown.invoice ? 'Sí' : 'No'}</dd>
                </div>
              )}
              {shown.tendered_cents !== null ? (
                <div>
                  <dt>Pagó con</dt>
                  <dd>
                    {money(shown.tendered_cents)} · vuelto {money(shown.change_cents)}
                  </dd>
                </div>
              ) : null}
              {shown.surcharge_cents > 0 ? (
                <div>
                  <dt>Recargo de crédito</dt>
                  <dd>+ {money(shown.surcharge_cents)}</dd>
                </div>
              ) : null}
              {shown.tip_cents > 0 ? (
                <div>
                  <dt>Propina (no es venta)</dt>
                  <dd>+ {money(shown.tip_cents)}</dd>
                </div>
              ) : null}
              {shown.total_cents !== shown.amount_cents ? (
                <div>
                  <dt>Se le cobró en total</dt>
                  <dd>{money(shown.total_cents)}</dd>
                </div>
              ) : null}
              {shown.reference ? (
                <div>
                  <dt>Nota</dt>
                  <dd>{shown.reference}</dd>
                </div>
              ) : null}
              {shown.edits.map((edit) => (
                <div key={`${edit.at}-${edit.field}`}>
                  <dt>
                    {EDIT_FIELD[edit.field]} corregido por {edit.by_name}
                  </dt>
                  <dd>
                    {editValue(edit, edit.old_value)} → {editValue(edit, edit.new_value)}
                  </dd>
                </div>
              ))}
              {live ? null : (
                <div>
                  <dt>Lo anuló {shown.voided_by_name ?? 'alguien'}</dt>
                  <dd>{shown.void_reason ?? 'Sin motivo'}</dd>
                </div>
              )}
            </dl>

            {invoiceSlot}

            <SheetError message={state.error} />

            {state.asking ? (
              <fieldset className="pay-group" disabled={state.busy !== null}>
                <legend>
                  <span className="pos-sheet-q">¿Por qué se anula?</span>
                  <small>No tiene vuelta: después se cobra de nuevo.</small>
                </legend>
                <ReasonButtons
                  reasons={PAYMENT_VOID_REASONS}
                  busy={state.busy}
                  submitLabel="Anular el cobro"
                  onPick={(reason) => void voidIt(reason)}
                />
              </fieldset>
            ) : live ? (
              <p className="pay-note">
                {canVoid
                  ? 'El medio y la factura se corrigen desde Caja, sin anular.'
                  : open
                    ? 'Para anular o corregir un cobro, avisale a la caja.'
                    : 'La mesa ya se cerró: un cobro se corrige desde Caja, no se anula.'}
              </p>
            ) : null}

            <div className="pay-sheet-foot">
              {state.asking ? (
                <button
                  type="button"
                  className="pos-btn pos-btn-quiet"
                  onClick={() => setState((s) => ({ ...s, asking: false, error: null }))}
                  disabled={state.busy !== null}
                >
                  No anular
                </button>
              ) : (
                <>
                  {canVoid ? (
                    <button
                      type="button"
                      className="pos-btn pos-btn-quiet pay-danger"
                      onClick={() => setState((s) => ({ ...s, asking: true }))}
                      data-testid="payment-void"
                    >
                      Anular el cobro
                    </button>
                  ) : null}
                  {onPrint && live ? (
                    <button
                      type="button"
                      className="pos-btn pos-btn-quiet pay-sheet-print"
                      onClick={() => onPrint(shown)}
                      data-testid="payment-print"
                    >
                      <Printer className="size-5" aria-hidden />
                      Imprimir tique
                    </button>
                  ) : null}
                  <button type="button" className="pos-btn pos-btn-primary" onClick={onClose}>
                    Listo
                  </button>
                </>
              )}
            </div>
          </div>
        ) : null}
      </SheetContent>
    </Sheet>
  )
}
