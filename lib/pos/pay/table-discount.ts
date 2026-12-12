/**
 * El descuento fijo de la mesa, cobro por cobro — PURO y testeado (`tests/lib/pos-pay-table-discount.test.ts`).
 *
 * HUB, Cerro, noche del 11/12/2026: «estamos cobrando por producto y le descuenta la seña % a cada uno de ellos.
 * Necesitamos que haya un botón que podamos elegir en dónde aplicar la seña y dónde no». No era la seña: era un descuento de
 * $ 36.000 puesto a toda la mesa, que se repartía entre todos los productos (dos pizzas de $ 15.000 pedían $ 28.729).
 *
 * Un monto fijo es un vale, como la seña (`lib/pos/pay/deposit.ts`): lo elegido vale lo que vale, a quien le toca se le
 * descuenta su parte, y lo que nadie usó se lo lleva el último cobro. Un porcentaje («10 % a toda la mesa») sigue bajando
 * parejo lo de cada uno.
 *
 * La base no cambia: lo que falta cobrar ya tiene el descuento restado, y ella controla que ningún cobro se pase.
 */
import { isItemDiscount, pickedValue, roundToPeso, tableDiscountCents } from '@/lib/pos/cash/bill'
import type { Bill } from '@/lib/pos/cash/types'
import { depositState } from './deposit'

/** Qué hace este cobro con el descuento fijo de la mesa: nada (de fábrica), o llevarse su parte. */
export type TableOffPick = 'none' | 'share'

export type TableOffState = {
  /** El descuento fijo de toda la mesa. `0` = no hay (o es un porcentaje). */
  totalCents: number
  /** Lo que todavía no se le descontó a nadie: se lo lleva el último cobro. */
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
  const { base, percentCents, fixedCents } = tableDiscountCents(bill.lines, bill.bill, discounts)
  if (base <= 0 || fixedCents <= 0) return NOTHING

  // Lo que sigue sin cobrar, a su precio, contra lo que la cuenta dice que falta: la diferencia es el descuento que nadie usó.
  const keep = (base - percentCents) / base
  const unpaid = roundToPeso(pickedValue(bill.lines, [], discounts).unpaid * keep)
  // Lo que se pagó sin decir qué productos (un monto suelto) también cubrió consumo, aunque los renglones sigan sin marcar.
  let loose = 0
  for (const payment of bill.payments) {
    if (payment.status !== 'ok' || payment.item_ids.length > 0) continue
    const lost = (payment.promo_lost ?? []).reduce((sum, each) => sum + each.c, 0)
    loose +=
      payment.amount_cents - roundToPeso(lost * keep) + Math.max(0, payment.deposit_cents ?? 0)
  }
  const owed = Math.max(0, bill.bill.remaining_cents) + depositState(bill).leftCents
  return {
    totalCents: fixedCents,
    leftCents: Math.min(fixedCents, Math.max(0, unpaid - loose - owed)),
    reason: fixed.length === 1 ? (fixed[0]?.reason ?? null) : null,
  }
}
