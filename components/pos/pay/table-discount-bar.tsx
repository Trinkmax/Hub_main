'use client'

import { Tag } from 'lucide-react'
import type { Portion } from '@/lib/pos/pay/split'
import type { TableOffPick, TableOffState } from '@/lib/pos/pay/table-discount'
import { cn } from '@/lib/utils'
import { money } from './pay-types'

/**
 * El descuento fijo de la mesa, en el talón de cobro (HUB, 12/12/2026: «que podamos elegir en dónde aplicar y dónde no»).
 *
 * Cobrando por producto, cada cosa vale lo que dice la cuenta. Si a esta persona le toca el descuento se lleva su parte con un
 * toque; si no, sigue ahí y se lo lleva el último que pague. Es el mismo vale que la seña, en un solo renglón: abajo puede venir
 * ella, y las teclas de cómo paga no se pueden ir de la pantalla de la caja.
 */
export function TableDiscountCoupon({
  state,
  portion,
  pick,
  onPick,
}: {
  state: TableOffState
  portion: Portion
  pick: TableOffPick
  onPick: (pick: TableOffPick) => void
}) {
  if (state.totalCents <= 0) return null

  // El último cobro se lleva lo que nadie usó: se dice, y nada más.
  if (portion.closes) {
    if (portion.tableOffCents <= 0) return null
    return (
      <p className="pay-sena is-auto" data-testid="pay-off">
        <span className="pay-sena-stub" aria-hidden>
          <Tag strokeWidth={2.2} />
        </span>
        <span className="pay-sena-auto">
          <b>Descuento − {money(portion.tableOffCents)}</b>
          <span>el que quedaba: es el último cobro</span>
        </span>
      </p>
    )
  }

  const share = portion.tableOffShareCents
  if (share <= 0) return null
  const on = pick === 'share'
  const left =
    state.leftCents < state.totalCents
      ? `quedan ${money(state.leftCents)}`
      : money(state.totalCents)
  return (
    <section
      className={cn('pay-sena is-row', on && 'is-on')}
      aria-label="Descuento de la mesa"
      data-testid="pay-off"
    >
      <div className="pay-sena-head">
        <span className="pay-sena-stub" aria-hidden>
          <Tag strokeWidth={2.2} />
        </span>
        <p>
          <b>{on ? `Descuento − ${money(share)}` : '¿Lleva el descuento?'}</b>
          <span title={state.reason ?? undefined}>
            {state.reason ? `${left} · ${state.reason}` : left}
          </span>
        </p>
      </div>
      <fieldset className="pay-sena-chips">
        <legend className="sr-only">El descuento de la mesa en este cobro</legend>
        <button
          type="button"
          className="pay-opt"
          aria-pressed={!on}
          onClick={() => onPick('none')}
          data-testid="pay-off-none"
        >
          No
        </button>
        <button
          type="button"
          className="pay-opt"
          aria-pressed={on}
          onClick={() => onPick('share')}
          data-testid="pay-off-share"
        >
          Sí
          <small>− {money(share)}</small>
        </button>
      </fieldset>
    </section>
  )
}
