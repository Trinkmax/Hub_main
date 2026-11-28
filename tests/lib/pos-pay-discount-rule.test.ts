import { describe, expect, it } from 'vitest'
import { computeBill } from '@/lib/pos/cash/bill'
import { discountsAfter, planDiscount } from '@/lib/pos/pay/discount-rule'

const pct = (value: number) => ({ kind: 'percent' as const, value })
const amount = (value: number) => ({ kind: 'amount' as const, value })

describe('un solo descuento por mesa', () => {
  it('sin descuento, se agrega', () => {
    expect(planDiscount([], pct(2000), 10_000_00)).toEqual({ kind: 'add' })
  })

  it('el mismo 20 % otra vez no se suma: ya lo tiene', () => {
    expect(planDiscount([pct(2000)], pct(2000), 8_000_00)).toEqual({ kind: 'same' })
  })

  it('otro descuento reemplaza al que tenía', () => {
    expect(planDiscount([pct(2000)], pct(1000), 8_000_00)).toEqual({ kind: 'replace', replaced: 1 })
    expect(planDiscount([pct(2000)], amount(500_00), 8_000_00)).toEqual({
      kind: 'replace',
      replaced: 1,
    })
  })

  it('las mesas que quedaron con dos de antes también se arreglan: el nuevo reemplaza a los dos', () => {
    expect(planDiscount([pct(2000), pct(2000)], pct(2000), 6_000_00)).toEqual({
      kind: 'replace',
      replaced: 2,
    })
  })

  it('«No se cobra» (lo que falta, entero) va encima y deja la mesa en cero', () => {
    expect(planDiscount([pct(2000)], amount(8_000_00), 8_000_00)).toEqual({ kind: 'closes' })
    const after = discountsAfter([pct(2000)], amount(8_000_00), 8_000_00)
    const bill = computeBill({
      subtotalCents: 10_000_00,
      discounts: after,
      depositAvailableCents: 0,
      payments: [],
    })
    expect(bill.remaining_cents).toBe(0)
  })

  it('el caso de la noche del 27/11: 20 %, paga uno su parte, y al otro le ponen 20 % otra vez', () => {
    // $ 100.000 entre dos; con 20 % la mesa debe $ 80.000 y el primero paga su mitad: $ 40.000.
    const first = computeBill({
      subtotalCents: 100_000_00,
      discounts: [pct(2000)],
      depositAvailableCents: 0,
      payments: [{ amount_cents: 40_000_00, surcharge_cents: 0, tip_cents: 0, status: 'ok' }],
    })
    expect(first.remaining_cents).toBe(40_000_00)
    // Antes se sumaba: 40 % sobre todo, y al segundo le quedaba $ 20.000 por $ 50.000 consumidos (60 %).
    // Ahora el segundo 20 % es el mismo: el segundo paga $ 40.000, su 20 %.
    const after = discountsAfter([pct(2000)], pct(2000), first.remaining_cents)
    const second = computeBill({
      subtotalCents: 100_000_00,
      discounts: after,
      depositAvailableCents: 0,
      payments: [{ amount_cents: 40_000_00, surcharge_cents: 0, tip_cents: 0, status: 'ok' }],
    })
    expect(second.remaining_cents).toBe(40_000_00)
  })
})
