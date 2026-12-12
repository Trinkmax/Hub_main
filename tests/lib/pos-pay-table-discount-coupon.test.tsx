import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { TableDiscountCoupon } from '@/components/pos/pay/table-discount-bar'
import type { Payment } from '@/lib/pos/cash/types'
import { NO_DEPOSIT } from '@/lib/pos/pay/deposit'
import { groupLines } from '@/lib/pos/pay/lines'
import { portionOf } from '@/lib/pos/pay/split'
import { type TableOffPick, tableOffState } from '@/lib/pos/pay/table-discount'
import { discount, line, makeBill, payment, pesos } from './pos-pay-fixtures'

/** El vale del descuento de la mesa, como lo ve quien cobra por producto (HUB, 12/12/2026). */
const textOf = (html: string): string =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\s+\./g, '.')
    .trim()

/** Diez pizzas de $ 15.000 con $ 30.000 de descuento a toda la mesa. */
function coupon(units: number, pick: TableOffPick, payments: Payment[] = [], percent = false) {
  const paid = payments.reduce((sum, each) => sum + each.item_ids.length, 0)
  const lines = [line('Pizza', 10, 15_000, { id: 'pizza', paid_units: paid })]
  const bill = makeBill({
    lines,
    payments,
    discounts: [
      percent ? discount('percent', 1000) : discount('amount', pesos(30_000), { reason: 'Promo' }),
    ],
  })
  const groups = groupLines(lines, bill.discounts)
  const key = groups[0]?.key ?? ''
  const portion = portionOf(
    { kind: 'items', chosen: { [key]: units } },
    bill,
    groups,
    NO_DEPOSIT,
    pick,
  )
  return renderToStaticMarkup(
    <TableDiscountCoupon
      state={tableOffState(bill)}
      portion={portion}
      pick={pick}
      onPick={() => {}}
    />,
  )
}

describe('el vale del descuento de la mesa', () => {
  it('pregunta, y de fábrica no lo descuenta', () => {
    const html = coupon(2, 'none')
    expect(textOf(html)).toBe(
      '¿Lleva el descuento? $ 30.000 · Promo El descuento de la mesa en este cobro No Su parte − $ 6.000',
    )
    expect(html).toMatch(/aria-pressed="true"[^>]*data-testid="pay-off-none"/)
    expect(html).toMatch(/aria-pressed="false"[^>]*data-testid="pay-off-share"/)
  })

  it('puesto, dice cuánto se le descuenta', () => {
    const html = coupon(2, 'share')
    expect(textOf(html)).toContain('Descuento − $ 6.000')
    expect(html).toMatch(/aria-pressed="true"[^>]*data-testid="pay-off-share"/)
  })

  it('cuando alguien ya se llevó su parte, dice cuánto queda', () => {
    const html = coupon(1, 'none', [
      payment('cash', 24_000, { item_ids: ['pizza', 'pizza'], discount_cents: pesos(6_000) }),
    ])
    expect(textOf(html)).toContain('quedan $ 24.000 · Promo')
  })

  it('en el último cobro no pregunta: se lleva lo que quedaba', () => {
    const paid = payment('cash', 115_000, {
      item_ids: Array.from({ length: 8 }, () => 'pizza'),
      discount_cents: pesos(5_000),
    })
    const closing = coupon(2, 'none', [paid])
    expect(textOf(closing)).toBe('Descuento − $ 25.000 el que quedaba')
    expect(closing).not.toContain('<button')
  })

  it('ofrece llevárselo entero si entra en lo que paga', () => {
    const html = coupon(3, 'none')
    expect(textOf(html)).toContain('No Su parte − $ 9.000 Todo − $ 30.000')
    expect(textOf(coupon(3, 'all'))).toContain('Descuento − $ 30.000')
    // Eligió «Todo» y después sacó una pizza: ya no entra, y vuelve a «No».
    const less = coupon(2, 'all')
    expect(less).toMatch(/aria-pressed="true"[^>]*data-testid="pay-off-none"/)
    expect(less).not.toContain('pay-off-all')
  })

  it('si lo que queda cubre a los demás, sigue dejando elegir', () => {
    // Quedan dos pizzas (30.000) y 25.000 de descuento: con una sola, en «No», la mesa ya queda paga.
    const paid = payment('cash', 115_000, {
      item_ids: Array.from({ length: 8 }, () => 'pizza'),
      discount_cents: pesos(5_000),
    })
    const html = coupon(1, 'none', [paid])
    expect(textOf(html)).toContain('quedan $ 25.000 · Promo')
    expect(html).toContain('data-testid="pay-off-share"')
  })

  it('cuando ya no queda, no aparece', () => {
    const all = payment('cash', 15_000, {
      item_ids: ['pizza', 'pizza', 'pizza'],
      discount_cents: pesos(30_000),
    })
    expect(coupon(1, 'none', [all])).toBe('')
  })

  it('con un porcentaje a toda la mesa no aparece', () => {
    expect(coupon(2, 'none', [], true)).toBe('')
  })
})
