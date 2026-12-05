'use client'

import { LoaderCircle } from 'lucide-react'
import { useState } from 'react'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetGrabber,
  SheetTitle,
} from '@/components/ui/sheet'
import { type Bill, isPayMethod, METHOD_LABEL, type PayMethod } from '@/lib/pos/cash/types'
import { posFont } from '@/lib/pos/font'
import { depositState } from '@/lib/pos/pay/deposit'
import { judgeTyped, type TypedWindow } from '@/lib/pos/pay/typed'
import { cn } from '@/lib/utils'
import { MoneyField } from './money-field'
import { money } from './pay-types'

/** Con qué dejaron la seña. Casi siempre, por transferencia. */
const METHODS: readonly PayMethod[] = ['transfer', 'cash', 'qr', 'other']

type Draft = {
  open: boolean
  cents: number | null
  kept: number | null
  method: PayMethod
  busy: boolean
  error: string | null
}

/**
 * La seña de una mesa cuya reserva no se anotó (Nacho, audios del 04/12/2026): «hay muchas mesas que señaron 4.000 pesos y no
 * me figuran en las reservas». Se escribe cuánto dejaron y baja de la cuenta. No es un descuento: es plata que ya entró, y en
 * la caja figura como seña. Si la mesa tiene reserva con seña, esa ya está descontada y esta se suma.
 */
export function DepositSheet({
  open,
  bill,
  onClose,
  onSubmit,
}: {
  open: boolean
  bill: Bill
  onClose: () => void
  /** Con 0 se saca la que estaba. Devuelve qué salió mal, o `null`. */
  onSubmit: (cents: number, method: PayMethod | null) => Promise<string | null>
}) {
  const current = bill.session.manual_deposit_cents ?? 0
  const fresh = (): Omit<Draft, 'open'> => ({
    cents: current > 0 ? current : null,
    kept: null,
    method: isPayMethod(bill.session.manual_deposit_method)
      ? bill.session.manual_deposit_method
      : 'transfer',
    busy: false,
    error: null,
  })
  const [draft, setDraft] = useState<Draft>(() => ({ open, ...fresh() }))
  if (open !== draft.open) setDraft({ open, ...fresh() })
  const patch = (change: Partial<Draft>) => setDraft((d) => ({ ...d, error: null, ...change }))

  // Lo que falta cobrar sin contar la seña que ya estaba cargada: la nueva la reemplaza.
  const top = bill.bill.remaining_cents + current
  // Una seña de menos de $ 1.000 casi seguro está escrita sin los ceros.
  const range: TypedWindow = { lo: Math.min(100_000, top), hi: top, min: 100, max: top }
  const verdict = judgeTyped(draft.cents, range)
  const ready =
    draft.cents !== null &&
    (verdict.kind === 'ok' ||
      (verdict.kind === 'ask' && verdict.canKeep && draft.kept === draft.cents))
  const reserved = (bill.reservation?.deposit_cents ?? 0) > 0
  // Lo que ya se le descontó a alguien al cobrar (05/12/2026): la seña no puede quedar por debajo de eso.
  const deposits = depositState(bill)

  const send = async (cents: number) => {
    if (draft.busy) return
    patch({ busy: true })
    const error = await onSubmit(cents, cents > 0 ? draft.method : null)
    if (error) patch({ busy: false, error })
    else onClose()
  }

  return (
    <Sheet open={open} onOpenChange={(next) => !next && !draft.busy && onClose()}>
      <SheetContent
        side="bottom"
        showClose={false}
        className={cn('pos pos-sheet pay-sheet', posFont.variable)}
        data-testid="deposit-sheet"
      >
        <SheetGrabber />
        <div className="pos-sheet-body pay-sheet-body">
          <div className="pay-sheet-head">
            <SheetTitle className="pos-sheet-title pay-sheet-title">
              {current > 0 ? 'La seña de esta mesa' : 'Cargar una seña'}
            </SheetTitle>
            <SheetDescription className="pay-sheet-sub is-ink">
              {reserved
                ? `La de la reserva (${money(bill.reservation?.deposit_cents ?? 0)}) ya está en la mesa: esta se suma.`
                : 'Para los que señaron y no figuran en ninguna reserva. En la caja figura como seña, no como descuento.'}{' '}
              {deposits.usedCents > 0
                ? `Ya se descontaron ${money(deposits.usedCents)} al cobrar; quedan ${money(deposits.leftCents)}.`
                : 'A cada uno se le descuenta lo suyo al cobrarle.'}
            </SheetDescription>
          </div>

          <fieldset className="pay-group" disabled={draft.busy}>
            <legend>
              <span className="pos-sheet-q">¿Cuánto dejaron?</span>
            </legend>
            <MoneyField
              id="pay-deposit"
              label="Seña en pesos"
              hideLabel
              value={draft.cents}
              onChange={(cents) => patch({ cents })}
              range={range}
              kept={draft.kept}
              onKeep={(kept) => patch({ kept })}
              tooHigh={`No puede ser más de lo que falta: ${money(top)}.`}
              autoFocus
              testId="deposit-input"
            />
          </fieldset>

          <fieldset className="pay-group" disabled={draft.busy}>
            <legend>
              <span className="pos-sheet-q">¿Cómo la pagaron?</span>
            </legend>
            <div className="pay-opts">
              {METHODS.map((method) => (
                <button
                  key={method}
                  type="button"
                  className="pay-opt"
                  aria-pressed={draft.method === method}
                  onClick={() => patch({ method })}
                >
                  {METHOD_LABEL[method]}
                </button>
              ))}
            </div>
          </fieldset>

          {draft.error ? (
            <p className="pay-alert" role="alert">
              <span>{draft.error}</span>
            </p>
          ) : ready && draft.cents !== null ? (
            <p className="pay-sheet-sub" data-testid="deposit-preview">
              Quedan por cobrar {money(top - draft.cents)}.
            </p>
          ) : null}

          <div className="pay-sheet-foot">
            {current > 0 ? (
              <button
                type="button"
                className="pos-btn pos-btn-quiet"
                onClick={() => void send(0)}
                disabled={draft.busy}
                data-testid="deposit-remove"
              >
                Sacar la seña
              </button>
            ) : (
              <button
                type="button"
                className="pos-btn pos-btn-quiet"
                onClick={onClose}
                disabled={draft.busy}
              >
                Cancelar
              </button>
            )}
            <button
              type="button"
              className="pos-btn pos-btn-primary"
              onClick={() => draft.cents !== null && void send(draft.cents)}
              disabled={!ready || draft.busy}
              data-testid="deposit-submit"
            >
              {draft.busy ? <LoaderCircle className="pay-spin size-5" aria-hidden /> : null}
              {ready && draft.cents !== null ? `Descontar ${money(draft.cents)}` : 'Escribí cuánto'}
            </button>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  )
}
