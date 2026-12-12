'use client'

import { Tag } from 'lucide-react'
import type { Portion } from '@/lib/pos/pay/split'
import type { TableOffPick, TableOffState } from '@/lib/pos/pay/table-discount'
import { cn } from '@/lib/utils'
import { money } from './pay-types'

/**
 * El descuento fijo de la mesa, en el talón de cobro (HUB, 12/12/2026: «que podamos elegir en dónde aplicar y dónde no»).
 *
 * Cobrando por producto, cada cosa vale lo que dice la cuenta. Si el descuento es de esta persona se lo lleva entero, o su
 * parte, con un toque; si no, sigue ahí y se lo lleva el último que pague. Es el mismo vale que la seña, en un solo renglón y
 * sin ícono: abajo puede venir ella, y las teclas de cómo paga no se pueden ir de la pantalla de la caja.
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
  if (state.leftCents <= 0) return null

  // Se lleva todo lo que quedaba de la mesa, también el descuento: se dice, y nada más.
  if (portion.closes && !portion.coversRest) {
    return (
      <p className="pay-sena is-auto" data-testid="pay-off">
        <span className="pay-sena-stub" aria-hidden>
          <Tag strokeWidth={2.2} />
        </span>
        <span className="pay-sena-auto">
          <b>Descuento − {money(portion.tableOffCents)}</b>
          <span>el que quedaba</span>
        </span>
      </p>
    )
  }

  const share = portion.tableOffShareCents
  const all = portion.tableOffAllCents
  if (share <= 0) return null
  // Lo elegido que ya no entra (cambió lo que paga) vuelve a «No».
  const chosen: TableOffPick = pick === 'all' && all <= 0 ? 'none' : pick
  const applied = chosen === 'share' ? share : chosen === 'all' ? all : 0
  const left =
    state.leftCents < state.totalCents
      ? `quedan ${money(state.leftCents)}`
      : money(state.totalCents)
  const options: { pick: TableOffPick; label: string; cents: number }[] = [
    { pick: 'none', label: 'No', cents: 0 },
    { pick: 'share', label: 'Su parte', cents: share },
    // Si su parte ya es todo el que queda, es el mismo botón.
    ...(all > share ? [{ pick: 'all' as const, label: 'Todo', cents: all }] : []),
  ]
  return (
    <section
      className={cn('pay-sena is-row', applied > 0 && 'is-on')}
      aria-label="Descuento de la mesa"
      data-testid="pay-off"
    >
      <div className="pay-sena-head">
        <p>
          <b>{applied > 0 ? `Descuento − ${money(applied)}` : '¿Lleva el descuento?'}</b>
          <span title={state.reason ?? undefined}>
            {state.reason ? `${left} · ${state.reason}` : left}
          </span>
        </p>
      </div>
      <fieldset className="pay-sena-chips">
        <legend className="sr-only">El descuento de la mesa en este cobro</legend>
        {options.map((option) => (
          <button
            key={option.pick}
            type="button"
            className="pay-opt"
            aria-pressed={chosen === option.pick}
            onClick={() => onPick(option.pick)}
            data-testid={`pay-off-${option.pick}`}
          >
            {option.label}
            {option.cents > 0 ? <small>− {money(option.cents)}</small> : null}
          </button>
        ))}
      </fieldset>
    </section>
  )
}
