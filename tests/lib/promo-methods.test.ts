import { describe, expect, it } from 'vitest'
import type { BillDiscount, BillNumbers, PayMethod } from '@/lib/pos/cash/types'
import { methodPrices, quoteMethod } from '@/lib/promos/methods'
import parity from '../fixtures/promo-methods-parity.json'

type Case = {
  bill: { subtotal_cents: number; due_cents: number; remaining_cents: number }
  lines: [string, number, number][]
  discounts: [
    string,
    string,
    'percent' | 'amount',
    number,
    number,
    string[] | null,
    PayMethod[] | null,
    number | null,
    number | null,
  ][]
  payments: [PayMethod, number, 'ok' | 'voided'][]
  method: PayMethod
  cover: number
  items: string[]
  extra: number
  lost: [string, number][]
}

function billOf(input: Pick<Case, 'bill' | 'lines' | 'discounts' | 'payments'>) {
  return {
    bill: input.bill as BillNumbers,
    lines: input.lines.map(([id, quantity, line_total_cents]) => ({
      id,
      quantity,
      line_total_cents,
    })),
    discounts: input.discounts.map(
      ([id, at, kind, value, amount_cents, item_ids, methods, rule_cents, lost_cents]) =>
        ({
          id,
          at,
          kind,
          value,
          amount_cents,
          item_ids,
          methods,
          rule_cents,
          lost_cents,
          promo_rule: rule_cents === null ? null : { kind: 'combo' },
        }) as BillDiscount,
    ),
    payments: input.payments.map(([method, amount_cents, status]) => ({
      method,
      amount_cents,
      status,
    })),
  }
}

/** Lomito + fernet libre: $ 33.000, o $ 27.000 en efectivo o QR. Al lado, lo que se pida sin promo. */
function lomito(extraCents = 0) {
  return billOf({
    bill: {
      subtotal_cents: 3_300_000 + extraCents,
      due_cents: 2_700_000 + extraCents,
      remaining_cents: 2_700_000 + extraCents,
    },
    lines: [
      ['lomo', 1, 2_100_000],
      ['fernet', 1, 1_200_000],
      ...(extraCents > 0 ? ([['otra', 1, extraCents]] as Case['lines']) : []),
    ],
    discounts: [
      [
        'promo',
        '2026-12-03T21:00:00+00:00',
        'amount',
        600_000,
        600_000,
        ['lomo', 'fernet'],
        ['cash', 'qr'],
        600_000,
        0,
      ],
    ],
    payments: [],
  })
}

describe('quoteMethod — con qué se paga una promo', () => {
  it('con los medios de la promo sale su precio; con otro, el de siempre', () => {
    expect(methodPrices(lomito(), 2_700_000)).toEqual({
      cash: 2_700_000,
      qr: 2_700_000,
      transfer: 3_300_000,
      debit: 3_300_000,
      credit: 3_300_000,
      other: 3_300_000,
    })
  })

  it('lo que no es de la promo se paga con cualquier medio sin perderla', () => {
    const bill = lomito(2_000_000)
    // Justo lo que no es de la promo: no se pierde nada.
    expect(quoteMethod(bill, 'debit', 2_000_000)).toEqual({ extraCents: 0, lost: [] })
    // Un poco más: solo lo que sobra se cobra a precio normal (33/27).
    expect(quoteMethod(bill, 'debit', 2_270_000)).toEqual({
      extraCents: 60_000,
      lost: [{ d: 'promo', c: 60_000 }],
    })
    // Toda la cuenta con débito: se pierde entera.
    expect(quoteMethod(bill, 'debit', 4_700_000)).toEqual({
      extraCents: 600_000,
      lost: [{ d: 'promo', c: 600_000 }],
    })
  })

  it('si el efectivo ya cubrió la promo, el resto va con lo que sea', () => {
    const bill = lomito(2_000_000)
    bill.payments = [{ method: 'cash', amount_cents: 2_700_000, status: 'ok' }]
    expect(quoteMethod(bill, 'credit', 2_000_000).extraCents).toBe(0)
    // Un cobro anulado no cuenta.
    bill.payments = [{ method: 'cash', amount_cents: 2_700_000, status: 'voided' }]
    expect(quoteMethod(bill, 'credit', 4_700_000).extraCents).toBe(600_000)
  })

  it('por producto: pierde la promo quien paga lo de la promo, no el que pagó otra cosa', () => {
    const bill = lomito(2_000_000)
    expect(quoteMethod(bill, 'debit', 2_000_000, ['otra']).extraCents).toBe(0)
    expect(quoteMethod(bill, 'debit', 2_700_000, ['lomo', 'fernet']).extraCents).toBe(600_000)
  })

  it('sin promos atadas a un medio no hay nada que calcular', () => {
    const bill = lomito()
    bill.discounts = []
    expect(methodPrices(bill, 2_700_000)).toBeNull()
    expect(quoteMethod(bill, 'debit', 2_700_000)).toEqual({ extraCents: 0, lost: [] })
  })

  it('da exactamente lo mismo que la base (`private.pos_promo_loss`)', () => {
    // 40 mesas sorteadas de las 400 con las que se ensayó la migración: cobros mezclados, divisiones por producto, un
    // porcentaje a la mesa y promos que ya se habían perdido en parte.
    for (const item of parity as unknown as Case[]) {
      const quote = quoteMethod(billOf(item), item.method, item.cover, item.items)
      expect(quote).toEqual({
        extraCents: item.extra,
        lost: item.lost.map(([d, c]) => ({ d, c })),
      })
    }
  })
})
