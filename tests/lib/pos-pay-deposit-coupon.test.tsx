import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { DepositCoupon } from '@/components/pos/pay/deposit-bar'
import type { Bill, Payment } from '@/lib/pos/cash/types'
import { depositState, NO_DEPOSIT } from '@/lib/pos/pay/deposit'
import { groupLines } from '@/lib/pos/pay/lines'
import { portionOf } from '@/lib/pos/pay/split'
import { line, makeBill, payment, pesos } from './pos-pay-fixtures'

/**
 * El vale de la seña cuando la de la mesa ya se usó toda (HUB, Cerro, audio del 05/12/2026): «viene una mesa que son 20 y la
 * seña le cobramos 5.000 pesos cada uno […] empiezan a pagar uno por uno, y cada uno pagó los 5.000 pesos ya». Si nadie la
 * cargó, el encargado la descuenta al cobrar, persona por persona: después del primero, la de la mesa ya está toda usada y
 * el segundo también tiene que poder.
 */

/** El texto de la pantalla, sin etiquetas y con los espacios de la plata como espacios comunes. */
const textOf = (html: string): string =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

/** La primera persona pagó su hamburguesa con su seña de 5.000, cargada al cobrar. */
const firstWithSena = (extra: Partial<Payment> = {}): Payment =>
  payment('cash', 12_500, {
    deposit_cents: pesos(5_000),
    deposit_new_cents: pesos(5_000),
    ...extra,
  })

/**
 * Dos hamburguesas de dos personas que señaron 5.000 cada una y no figuran; la primera ya pagó la suya. La base suma la seña
 * cargada al cobrar a la de la mesa mientras ese cobro siga vivo (`private.pos_bill`).
 */
function secondToPay(payments: Payment[]) {
  const ok = payments.filter((p) => p.status === 'ok')
  const lines = [line('Bacon burger TRIPLE', 2, 17_500, { paid_units: ok.length })]
  const base = makeBill({ lines, payments })
  const deposit = ok.reduce((sum, p) => sum + (p.deposit_new_cents ?? 0), 0)
  const paid = ok.reduce((sum, p) => sum + p.amount_cents, 0)
  const due = base.bill.subtotal_cents - base.bill.discount_cents - deposit
  const bill: Bill = {
    ...base,
    bill: { ...base.bill, deposit_cents: deposit, due_cents: due, remaining_cents: due - paid },
  }
  const groups = groupLines(lines)
  const bacon = groups[0]
  if (!bacon) throw new Error('falta la hamburguesa')
  return { bill, groups, chosen: { [bacon.key]: 1 } }
}

/** El vale tal como lo ve quien le cobra a la segunda persona, que eligió su hamburguesa. */
function couponFor(table: ReturnType<typeof secondToPay>, canAddNew: boolean): string {
  const portion = portionOf({ kind: 'items', chosen: table.chosen }, table.bill, table.groups)
  return renderToStaticMarkup(
    <DepositCoupon
      state={depositState(table.bill)}
      portion={portion}
      pick={NO_DEPOSIT}
      payments={table.bill.payments}
      canAddNew={canAddNew}
      onPick={() => {}}
    />,
  )
}

describe('el vale de la seña, con la de la mesa ya usada toda', () => {
  it('el segundo que señó y no figura también puede descontar la suya', () => {
    const table = secondToPay([firstWithSena()])
    expect(depositState(table.bill)).toMatchObject({
      totalCents: pesos(5_000),
      usedCents: pesos(5_000),
      leftCents: 0,
    })
    const html = couponFor(table, true)
    expect(html).toContain('data-testid="pay-sena-add"')
    // Dice cuánta se descontó, para no cargar dos veces la misma.
    expect(textOf(html)).toBe(
      'Ya se descontaron los $ 5.000 de seña de la mesa. ¿Señó y no figura? Descontar seña',
    )
  })

  it('su seña se cobra igual que la del primero y cierra la mesa justo', () => {
    const table = secondToPay([firstWithSena()])
    expect(table.bill.bill.remaining_cents).toBe(pesos(17_500))
    const portion = portionOf({ kind: 'items', chosen: table.chosen }, table.bill, table.groups, {
      kind: 'new',
      cents: pesos(5_000),
      method: 'transfer',
    })
    expect(portion).toMatchObject({
      valueCents: pesos(17_500),
      amountCents: pesos(12_500),
      depositCents: pesos(5_000),
      depositNewCents: pesos(5_000),
      depositMethod: 'transfer',
      blocked: null,
      closes: true,
    })
  })

  it('el mozo no carga señas: no ve el botón', () => {
    expect(couponFor(secondToPay([firstWithSena()]), false)).toBe('')
  })

  it('sin ninguna seña en la mesa, la pregunta de siempre', () => {
    const table = secondToPay([payment('cash', 17_500)])
    expect(depositState(table.bill).totalCents).toBe(0)
    const html = couponFor(table, true)
    expect(textOf(html)).toBe('¿Señó y no figura? Descontar seña')
    expect(html).not.toContain('pay-sena-used')
  })

  it('anulado el cobro de la primera, su seña se va con él y vuelve la pregunta de siempre', () => {
    const table = secondToPay([firstWithSena({ status: 'voided' })])
    expect(depositState(table.bill).totalCents).toBe(0)
    expect(textOf(couponFor(table, true))).toBe('¿Señó y no figura? Descontar seña')
  })
})
