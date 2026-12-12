/**
 * El descuento fijo de la mesa, cobro por cobro — PURO y testeado (`tests/lib/pos-pay-table-discount.test.ts`).
 *
 * HUB, Cerro, noche del 11/12/2026: «estamos cobrando por producto y le descuenta la seña % a cada uno de ellos.
 * Necesitamos que haya un botón que podamos elegir en dónde aplicar la seña y dónde no». No era la seña: era un descuento de
 * $ 36.000 puesto a toda la mesa, que se repartía entre todos los productos (dos pizzas de $ 15.000 pedían $ 28.729).
 *
 * Un monto fijo es un vale, como la seña (`lib/pos/pay/deposit.ts`): lo elegido vale lo que vale, el descuento se lo lleva el
 * cobro que se elija (su parte, o todo) y lo que nadie usó, el último. Un porcentaje («10 % a toda la mesa») sigue bajando
 * parejo lo de cada uno.
 *
 * Cada cobro dice cuánto se llevó (`pos_payments.discount_cents`, migración `descuento_por_cobro`). Lo que falta cobrar no
 * cambia: ya tiene el descuento restado.
 */
import { isItemDiscount, tableDiscountCents } from '@/lib/pos/cash/bill'
import type { Bill } from '@/lib/pos/cash/types'
import { depositState } from './deposit'

/** Qué hace este cobro con el descuento fijo de la mesa: nada (de fábrica), llevarse su parte o llevarse todo el que queda. */
export type TableOffPick = 'none' | 'share' | 'all'

export type TableOffState = {
  /** El descuento fijo de toda la mesa. `0` = no hay (o es un porcentaje). */
  totalCents: number
  /** Lo que todavía no se llevó ningún cobro: si nadie lo elige, se lo lleva el último. */
  leftCents: number
  /** «Promo», «Demora»: el motivo, si el descuento es uno solo. */
  reason: string | null
}

type TableOffBill = Pick<Bill, 'bill' | 'payments' | 'lines'> & {
  discounts?: Bill['discounts']
} & Partial<Pick<Bill, 'reservation' | 'session'>>

const NOTHING: TableOffState = { totalCents: 0, leftCents: 0, reason: null }

/** El descuento fijo de la mesa: cuánto es y cuánto queda sin usar. */
export function tableOffState(bill: TableOffBill): TableOffState {
  const discounts = bill.discounts ?? []
  const fixed = discounts.filter(
    (discount) => discount.kind === 'amount' && !isItemDiscount(discount),
  )
  if (fixed.length === 0) return NOTHING
  const totalCents = tableDiscountCents(bill.lines, bill.bill, discounts).fixedCents
  if (totalCents <= 0) return NOTHING
  const used = bill.payments.reduce(
    (sum, payment) =>
      payment.status === 'ok' ? sum + Math.max(0, payment.discount_cents ?? 0) : sum,
    0,
  )
  return {
    totalCents,
    leftCents: Math.max(0, totalCents - used),
    reason: fixed.length === 1 ? (fixed[0]?.reason ?? null) : null,
  }
}

/** Los dos vales que quedan en la mesa, para saber cuánto sale todo lo que falta con cada medio (`methodPrices`). */
export function vouchersLeft(bill: TableOffBill): { depositCents: number; discountCents: number } {
  return {
    depositCents: depositState(bill).leftCents,
    discountCents: tableOffState(bill).leftCents,
  }
}
