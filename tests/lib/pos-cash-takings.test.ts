import { describe, expect, it } from 'vitest'
import { methodWords, shiftTakings, takingsNote } from '@/lib/pos/cash/takings'
import type { MethodTotal, ShiftSummary } from '@/lib/pos/cash/types'
import { sampleNightClosed } from './pos-cashbox-samples'

/**
 * Lo cobrado por cada medio de pago, para el ticket del cierre (28/12/2026).
 */

const row = (over: Partial<MethodTotal>): MethodTotal => ({
  method: 'cash',
  count: 1,
  amount_cents: 0,
  surcharge_cents: 0,
  tip_cents: 0,
  total_cents: 0,
  ...over,
})
const money = (cents: number) => `$ ${cents / 100}`

describe('lo cobrado por cada medio de pago', () => {
  it('cada medio va con todo lo que entró por ahí (consumo, recargo y propina), como lo dice el posnet', () => {
    const takings = shiftTakings({
      by_method: [
        row({ method: 'cash', count: 2, amount_cents: 1000, tip_cents: 200, total_cents: 1200 }),
        row({
          method: 'credit',
          count: 1,
          amount_cents: 2000,
          surcharge_cents: 300,
          total_cents: 2300,
        }),
      ],
      tip_cents: 200,
      surcharge_cents: 300,
    })
    expect(takings).toEqual({
      methods: [
        { method: 'cash', count: 2, cents: 1200 },
        { method: 'credit', count: 1, cents: 2300 },
      ],
      totalCents: 3500,
      tipCents: 200,
      surchargeCents: 300,
    })
  })

  it('el total es la suma de los renglones, y es lo que entró en el turno', () => {
    const summary = sampleNightClosed().shift?.summary as ShiftSummary
    const takings = shiftTakings(summary)
    expect(takings?.methods.reduce((total, each) => total + each.cents, 0)).toBe(
      takings?.totalCents,
    )
    expect(takings?.totalCents).toBe(summary.collected_cents)
    expect(takings?.methods.reduce((total, each) => total + each.count, 0)).toBe(
      summary.payments_count,
    )
  })

  it('sin la foto del turno no hay nada que decir; sin cobros, el total es cero', () => {
    expect(shiftTakings(null)).toBeNull()
    expect(shiftTakings(undefined)).toBeNull()
    expect(shiftTakings({})).toBeNull()
    expect(shiftTakings({ by_method: [] })).toEqual({
      methods: [],
      totalCents: 0,
      tipCents: 0,
      surchargeCents: 0,
    })
  })

  it('un medio que no se conoce no se inventa', () => {
    const takings = shiftTakings({
      by_method: [
        row({ method: 'cripto' as MethodTotal['method'], total_cents: 900 }),
        row({ total_cents: 100 }),
      ],
    })
    expect(takings?.methods.map((each) => each.method)).toEqual(['cash'])
    expect(takings?.totalCents).toBe(100)
  })
})

describe('las palabras', () => {
  it('el medio y cuántos cobros', () => {
    expect(methodWords({ method: 'transfer', count: 1, cents: 0 })).toEqual({
      label: 'Transferencia',
      count: '1 cobro',
    })
    expect(methodWords({ method: 'qr', count: 21, cents: 0 })).toEqual({
      label: 'QR',
      count: '21 cobros',
    })
  })

  it('aclara la propina y el recargo solo si hubo', () => {
    expect(takingsNote({ tipCents: 0, surchargeCents: 0 }, money)).toBeNull()
    expect(takingsNote({ tipCents: 300_000, surchargeCents: 0 }, money)).toBe(
      'Incluye $ 3000 de propinas.',
    )
    expect(takingsNote({ tipCents: 0, surchargeCents: 450_000 }, money)).toBe(
      'Incluye $ 4500 de recargo de crédito.',
    )
    expect(takingsNote({ tipCents: 300_000, surchargeCents: 450_000 }, money)).toBe(
      'Incluye $ 3000 de propinas y $ 4500 de recargo de crédito.',
    )
  })
})
