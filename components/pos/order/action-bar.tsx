'use client'

import { BellRing, Check, ChevronUp, Pause, Play, Plus, Receipt, Send } from 'lucide-react'
import type { DraftGoes } from '@/lib/pos/order/cart'
import type { BarPrimary } from '@/lib/pos/order/tickets'
import { cn } from '@/lib/utils'

/**
 * La barra de abajo. Cuenta y Agregar están siempre, en el mismo lugar; lo que cambia es el botón
 * que manda, uno solo por vez:
 *   hay algo sin enviar → «Enviar a cocina» (y «Después» al lado). Un evento por persona no va a cocina: «Cargar a la
 *                         cuenta», y no hay nada que dejar para después.
 *   hay comida lista    → «Servido» (y arriba, qué es lo que hay que llevar)
 *   hay una tanda esperando y cocina libre → «Marchar tanda N»
 *   nada pendiente      → «Agregar» pasa a ser el botón grande
 */

const SEND_WORDS: Record<DraftGoes, string> = {
  kitchen: 'Enviar a cocina',
  bill: 'Cargar a la cuenta',
  both: 'Enviar',
}

export function SendRow({
  units,
  goes,
  blocked,
  onSend,
  onHold,
}: {
  units: number
  goes: DraftGoes
  /** Hay algo en el borrador que el servidor va a rebotar (un agotado). */
  blocked: boolean
  onSend: () => void
  onHold: () => void
}) {
  return (
    <div className="cmd-bar-row">
      {goes === 'bill' ? null : (
        <button
          type="button"
          className="cmd-go is-quiet"
          onClick={onHold}
          disabled={blocked}
          aria-label="Después: dejar la tanda cargada en espera"
          data-testid="order-hold"
        >
          <Pause aria-hidden strokeWidth={2.6} />
          Después
        </button>
      )}
      <button
        type="button"
        className="cmd-go"
        onClick={onSend}
        disabled={blocked}
        data-testid="order-send"
      >
        {goes === 'bill' ? (
          <Receipt aria-hidden strokeWidth={2.4} />
        ) : (
          <Send aria-hidden strokeWidth={2.4} />
        )}
        {SEND_WORDS[goes]} · {units}
      </button>
    </div>
  )
}

/** Por qué no se puede enviar. `by`: lo que falta elegir en una promo; si no, hay algo agotado. */
export function BlockedNote({ by = null }: { by?: string | null }) {
  if (by) {
    return (
      <p className="cmd-bar-note" role="status">
        {by}
      </p>
    )
  }
  return (
    <p className="cmd-bar-note" role="status">
      Hay un producto <b>agotado</b> en el pedido. Sacalo y lo podés enviar.
    </p>
  )
}

export function ActionBar({
  primary,
  goes,
  fireNumber,
  readyLabel,
  blocked,
  blockedBy = null,
  billOn,
  billBusy,
  billLabel,
  addRef,
  onAdd,
  onBill,
  onSend,
  onHold,
  onServe,
  onShowReady,
  onFire,
}: {
  primary: BarPrimary
  /** A dónde va lo que está sin enviar. */
  goes: DraftGoes
  /** El número de la tanda que se marcharía. */
  fireNumber: number | null
  /** «2 Mojito · 1 Lomo»: lo que está para retirar, listo para que lo lleven a la mesa. */
  readyLabel: string
  blocked: boolean
  blockedBy?: string | null
  billOn: boolean
  billBusy: boolean
  /** Cómo se llama ir a la cuenta. En el mostrador es «Cobrar». */
  billLabel?: string
  addRef: React.Ref<HTMLButtonElement>
  onAdd: () => void
  onBill: () => void
  onSend: () => void
  onHold: () => void
  onServe: () => void
  /** Ir a la tanda que tiene lo listo (puede haber quedado arriba, fuera de la vista). */
  onShowReady: () => void
  onFire: () => void
}) {
  const addIsMain = primary.kind === 'add'
  return (
    <div className="cmd-bar" data-primary={primary.kind}>
      {primary.kind === 'send' && blocked ? <BlockedNote by={blockedBy} /> : null}

      {primary.kind === 'serve' && readyLabel ? (
        <button
          type="button"
          className="cmd-bar-ready"
          onClick={onShowReady}
          aria-label={`Para retirar: ${readyLabel}. Ver en la comanda`}
          data-testid="order-ready"
        >
          <BellRing aria-hidden strokeWidth={2.5} />
          <span>
            <b>Para retirar:</b> {readyLabel}
          </span>
          <ChevronUp aria-hidden />
        </button>
      ) : null}

      <div className="cmd-bar-row">
        {/* Un toque: pide la cuenta (la mesa cambia de estado en el mapa) y la abre para cobrar. */}
        <button
          type="button"
          className="cmd-util"
          aria-pressed={billOn}
          aria-label={
            billLabel ?? (billOn ? 'Ver la cuenta: ya la pidieron' : 'Pedir la cuenta y abrirla')
          }
          onClick={onBill}
          disabled={billBusy}
          data-testid="order-bill"
        >
          <Receipt aria-hidden strokeWidth={2.2} />
          {billLabel ?? (billOn ? 'Ver cuenta' : 'Cuenta')}
        </button>
        <button
          ref={addRef}
          type="button"
          className={cn(addIsMain ? 'cmd-go' : 'cmd-util')}
          onClick={onAdd}
          data-testid="order-add"
        >
          <Plus aria-hidden strokeWidth={addIsMain ? 2.8 : 2.4} />
          Agregar
        </button>

        {primary.kind === 'serve' ? (
          <button
            type="button"
            className="cmd-go is-ready"
            onClick={onServe}
            data-testid="order-serve"
          >
            <Check aria-hidden strokeWidth={3} />
            Servido · {primary.units}
          </button>
        ) : null}

        {primary.kind === 'fire' ? (
          <button type="button" className="cmd-go" onClick={onFire} data-testid="order-fire">
            <Play aria-hidden strokeWidth={2.6} />
            Marchar tanda{fireNumber ? ` ${fireNumber}` : ''}
          </button>
        ) : null}
      </div>

      {primary.kind === 'send' ? (
        <SendRow
          units={primary.units}
          goes={goes}
          blocked={blocked}
          onSend={onSend}
          onHold={onHold}
        />
      ) : null}
    </div>
  )
}
