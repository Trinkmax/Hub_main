/**
 * En qué está cada venta del mostrador — PURO y testeado (`tests/lib/pos-counter.test.ts`).
 *
 * La pantalla muestra solo lo que pide algo de alguien: entregar lo que está listo, o cobrar. Una bebida ya cobrada
 * no está acá (la base no la manda): se entrega en el momento.
 */

import { minutesSince } from '@/lib/pos/order/clock'
import { countedName } from '@/lib/pos/order/tickets'
import type { CounterOrder } from './types'

/**
 * - `ready`   hay algo listo para entregar
 * - `unpaid`  está armada y espera que paguen: todavía no salió a cocina
 * - `owing`   se la llevaron y falta cobrarla
 * - `kitchen` la están preparando
 */
export type CounterStage = 'ready' | 'unpaid' | 'owing' | 'kitchen'

export type CounterState = {
  stage: CounterStage
  /** Falta cobrarla (entera o una parte), en centavos. */
  owesCents: number
  /** Hace cuánto está así. */
  minutes: number | null
}

export function counterState(order: CounterOrder, nowMs: number): CounterState {
  const owesCents = order.status === 'open' ? (order.bill?.remaining_cents ?? 0) : 0
  if (order.items.some((item) => item.sent && item.prep_status === 'ready')) {
    return { stage: 'ready', owesCents, minutes: minutesSince(order.ready_since, nowMs) }
  }
  if (!order.sent) {
    return { stage: 'unpaid', owesCents, minutes: minutesSince(order.opened_at, nowMs) }
  }
  if (owesCents > 0 && order.items.every((item) => item.prep_status === 'served')) {
    return { stage: 'owing', owesCents, minutes: minutesSince(order.opened_at, nowMs) }
  }
  return { stage: 'kitchen', owesCents, minutes: minutesSince(order.waiting_since, nowMs) }
}

const RANK: Record<CounterStage, number> = { ready: 0, unpaid: 1, owing: 1, kitchen: 2 }

/** Lo listo primero (lo que más espera adelante), después lo que falta cobrar, y al final lo que se está haciendo. */
export function sortCounter(orders: readonly CounterOrder[], nowMs: number): CounterOrder[] {
  return [...orders].sort((a, b) => {
    const left = counterState(a, nowMs)
    const right = counterState(b, nowMs)
    return (
      RANK[left.stage] - RANK[right.stage] ||
      (right.minutes ?? 0) - (left.minutes ?? 0) ||
      (a.number ?? 0) - (b.number ?? 0)
    )
  })
}

/** Cuántas piden algo ahora (para el botón del mapa): hay que entregarlas o cobrarlas. */
export function counterAttention(orders: readonly CounterOrder[] | undefined, nowMs: number) {
  let ready = 0
  let owing = 0
  for (const order of orders ?? []) {
    const state = counterState(order, nowMs)
    if (state.stage === 'ready') ready += 1
    else if (state.owesCents > 0) owing += 1
  }
  return { ready, owing, total: ready + owing }
}

/** «2 Fernet · 1 Lomo completo». */
export function counterItemsLine(
  items: readonly { name: string; quantity: number }[],
  max = 3,
): string {
  const byName = new Map<string, number>()
  for (const item of items) byName.set(item.name, (byName.get(item.name) ?? 0) + item.quantity)
  const all = [...byName.entries()]
  const shown = all.slice(0, max).map(([name, quantity]) => countedName(quantity, name))
  const rest = all.slice(max).reduce((sum, [, quantity]) => sum + quantity, 0)
  return rest > 0 ? `${shown.join(' · ')} · y ${rest} más` : shown.join(' · ')
}

/** Cómo se dice el estado en el tiquecito del mostrador. */
export function counterWord(state: CounterState): string {
  if (state.stage === 'ready') return 'Listo'
  // Sin nada por cobrar y todavía abierta: tiene un cobro de más o se le dio de baja lo que llevaba.
  if (state.stage === 'unpaid') return state.owesCents > 0 ? 'Sin cobrar' : 'Para revisar'
  if (state.stage === 'owing') return 'Entregado'
  return 'En preparación'
}

/** Lo que más sale por el mostrador va primero; si falta para llenar, lo que más sale a esta hora. */
export function counterPicks(popular: readonly string[], popularNow: readonly string[]): string[] {
  return [...new Set([...popular, ...popularNow])]
}

/**
 * Las ventas que quedaron armadas y nunca salieron a preparar ni se cobraron: no es plata que alguien deba, así que no
 * cuentan en «En vivo» (la caja tampoco las cuenta). Solas se descartan.
 */
export function neverSent(
  tickets: readonly { sessionId: string; counter: boolean; fired: boolean }[],
  paidCents: ReadonlyMap<string, number>,
): Set<string> {
  const armed = new Set(
    tickets.filter((ticket) => ticket.counter).map((ticket) => ticket.sessionId),
  )
  for (const ticket of tickets) if (ticket.fired) armed.delete(ticket.sessionId)
  for (const [sessionId, cents] of paidCents) if (cents > 0) armed.delete(sessionId)
  return armed
}
