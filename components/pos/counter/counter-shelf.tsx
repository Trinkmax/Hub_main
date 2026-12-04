'use client'

import { BellRing, ChevronRight, Flame, HandCoins } from 'lucide-react'
import Link from 'next/link'
import { formatCentsShort } from '@/lib/money/format'
import { METHOD_LABEL } from '@/lib/pos/cash/types'
import {
  type CounterStage,
  counterItemsLine,
  counterState,
  counterWord,
  sortCounter,
} from '@/lib/pos/counter/board'
import type { CounterOrder, CounterRecent } from '@/lib/pos/counter/types'
import { clockAt } from '@/lib/pos/order/clock'
import { formatMinutesTight } from '@/lib/pos/table-state'
import { cn } from '@/lib/utils'

/**
 * Lo que hay apoyado en el mostrador: un tiquecito por venta que pide algo, en una fila que no se mueve de arriba. Lo
 * listo para entregar adelante y en verde; lo que falta cobrar, con su plata. Tocarlo abre lo que se puede hacer.
 */

const STAGE_ICON: Record<CounterStage, typeof BellRing> = {
  ready: BellRing,
  unpaid: HandCoins,
  owing: HandCoins,
  kitchen: Flame,
}

export function CounterShelf({
  orders,
  nowMs,
  activeId,
  onOpen,
  className,
}: {
  orders: readonly CounterOrder[]
  nowMs: number
  /** La que se está armando o cobrando: no se ofrece abrirla de nuevo. */
  activeId: string | null
  onOpen: (order: CounterOrder) => void
  className?: string
}) {
  const shown = sortCounter(orders, nowMs).filter((order) => order.id !== activeId)
  if (shown.length === 0) return null
  return (
    <section className={cn('ctr-shelf', className)} aria-label="En el mostrador">
      <ul className="ctr-slips">
        {shown.map((order) => {
          const state = counterState(order, nowMs)
          const Icon = STAGE_ICON[state.stage]
          const owes = state.owesCents > 0
          return (
            <li key={order.id}>
              <button
                type="button"
                className={cn('ctr-slip', `is-${state.stage}`)}
                onClick={() => onOpen(order)}
                data-testid={`counter-slip-${order.number ?? order.id}`}
              >
                <span className="ctr-slip-head">
                  <b>{order.number ?? '—'}</b>
                  <span className="ctr-slip-who">{order.alias?.trim() || null}</span>
                  {order.is_practice ? <i>Prueba</i> : null}
                </span>
                <span className="ctr-slip-state">
                  <Icon aria-hidden strokeWidth={2.5} />
                  <span>{counterWord(state)}</span>
                  {/* Lo que falta cobrar manda sobre el reloj: es plata que está en la calle. */}
                  {owes ? (
                    <em className="is-owes">{formatCentsShort(state.owesCents)}</em>
                  ) : state.minutes !== null && state.minutes > 0 ? (
                    <em>{formatMinutesTight(state.minutes)}</em>
                  ) : null}
                </span>
                <span className="sr-only">{counterItemsLine(order.items)}</span>
              </button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

/** Lo último que se cobró: para reimprimir, ver la factura o decir qué llevaba. */
export function CounterRecents({
  recent,
  slug,
  timeZone,
}: {
  recent: readonly CounterRecent[]
  slug: string
  timeZone: string
}) {
  if (recent.length === 0) return null
  return (
    <section className="ctr-recents" aria-label="Últimas cobradas">
      <h2 className="ctr-h">Últimas cobradas</h2>
      <ul>
        {recent.map((sale) => (
          <li key={sale.id}>
            <Link
              href={`/${slug}/salon/mesa/${sale.id}/cuenta`}
              className="ctr-recent"
              data-testid={`counter-recent-${sale.number ?? sale.id}`}
            >
              <b>{sale.number ?? '—'}</b>
              <span className="ctr-recent-what">
                {[sale.alias?.trim(), counterItemsLine(sale.items)].filter(Boolean).join(' · ')}
              </span>
              <span className="ctr-recent-how">
                {sale.methods.map((method) => METHOD_LABEL[method]).join(' + ') || 'Sin cobrar'}
              </span>
              <span className="ctr-recent-cents">{formatCentsShort(sale.paid_cents)}</span>
              <time dateTime={sale.paid_at}>{clockAt(sale.paid_at, timeZone)}</time>
              <ChevronRight aria-hidden strokeWidth={2.4} />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  )
}
