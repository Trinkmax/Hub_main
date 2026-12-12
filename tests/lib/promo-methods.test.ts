import { describe, expect, it } from 'vitest'
import type { BillDiscount, BillNumbers, PayMethod, Payment } from '@/lib/pos/cash/types'
import { methodPrices, quoteMethod } from '@/lib/promos/methods'
import parity from '../fixtures/promo-methods-parity.json'

type Case = {
  bill: {
    subtotal_cents: number
    due_cents: number
    remaining_cents: number
    deposit_cents?: number
  }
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
  /** El medio, la plata, si vive, y de los vales de la mesa: cuánta seña y cuánto descuento se llevó. */
  payments: [PayMethod, number, 'ok' | 'voided', number?, number?][]
  method: PayMethod
  cover: number
  deposit?: number
  discount?: number
  items: string[]
  even: boolean
  extra: number
  lost: [string, number][]
}

type Paid = Pick<Payment, 'method' | 'amount_cents' | 'status' | 'deposit_cents' | 'discount_cents'>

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
    payments: input.payments.map(
      ([method, amount_cents, status, deposit_cents, discount_cents]): Paid => ({
        method,
        amount_cents,
        status,
        deposit_cents,
        discount_cents,
      }),
    ),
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
    expect(quoteMethod(bill, 'debit', 2_000_000, { itemIds: ['otra'] }).extraCents).toBe(0)
    expect(quoteMethod(bill, 'debit', 2_700_000, { itemIds: ['lomo', 'fernet'] }).extraCents).toBe(
      600_000,
    )
  })

  /** El lomito ($ 33.000 o $ 27.000) y dos hamburguesas en 2x1 ($ 33.000 o $ 17.500): $ 66.000 en la carta, $ 44.500 en efectivo. */
  function twoPromos() {
    const bill = lomito()
    bill.bill = {
      subtotal_cents: 6_600_000,
      due_cents: 4_450_000,
      remaining_cents: 4_450_000,
    } as BillNumbers
    bill.lines.push(
      { id: 'bacon', quantity: 1, line_total_cents: 1_750_000 },
      { id: 'clasica', quantity: 1, line_total_cents: 1_550_000 },
    )
    bill.discounts.push({
      ...(bill.discounts[0] as BillDiscount),
      id: 'burgers',
      item_ids: ['bacon', 'clasica'],
      methods: ['cash'],
      value: 1_550_000,
      amount_cents: 1_550_000,
      rule_cents: 1_550_000,
    })
    return bill
  }
  /** Cobrar una parte: la cuenta como la devuelve la base después. */
  function pay(
    bill: ReturnType<typeof twoPromos>,
    method: PayMethod,
    cover: number,
    even: boolean,
  ) {
    const quote = quoteMethod(bill, method, cover, { even })
    for (const { d, c } of quote.lost) {
      const discount = bill.discounts.find((each) => each.id === d)
      if (!discount) throw new Error(d)
      discount.lost_cents = (discount.lost_cents ?? 0) + c
      discount.amount_cents -= c
    }
    bill.bill.due_cents += quote.extraCents
    bill.bill.remaining_cents -= cover
    bill.payments.push({ method, amount_cents: cover + quote.extraCents, status: 'ok' })
    return cover + quote.extraCents
  }

  it('con dos promos en la mesa, pagar la mitad con débito cuesta la mitad de las dos', () => {
    // La mitad de los $ 66.000 de la carta. Si una promo pusiera antes que la otra, saldría más que la mitad.
    expect(2_225_000 + quoteMethod(twoPromos(), 'debit', 2_225_000).extraCents).toBe(3_300_000)
    // Con QR, el lomito conserva la suya: solo pierde el 2x1, y solo lo que el lomito no alcanza a cubrir.
    expect(quoteMethod(twoPromos(), 'qr', 2_225_000)).toEqual({ extraCents: 0, lost: [] })
  })

  it('en partes iguales, cada parte sale lo mismo con cada medio, pague quien pague primero', () => {
    const half = 2_225_000
    for (const order of [
      ['debit', 'cash'],
      ['cash', 'debit'],
      ['credit', 'debit'],
    ] as PayMethod[][]) {
      const bill = twoPromos()
      const paid = order.map((method) => pay(bill, method, half, true))
      expect(paid).toEqual(order.map((method) => (method === 'cash' ? 2_225_000 : 3_300_000)))
      expect(bill.bill.remaining_cents).toBe(0)
      expect(bill.payments.reduce((sum, payment) => sum + payment.amount_cents, 0)).toBe(
        bill.bill.due_cents,
      )
    }
  })

  it('sin promos atadas a un medio no hay nada que calcular', () => {
    const bill = lomito()
    bill.discounts = []
    expect(methodPrices(bill, 2_700_000)).toBeNull()
    expect(quoteMethod(bill, 'debit', 2_700_000)).toEqual({ extraCents: 0, lost: [] })
  })

  it('da exactamente lo mismo que la base (`private.pos_promo_loss`)', () => {
    // 96 cuentas de las 28.800 con las que se ensayó `descuento_por_cobro` (12/12/2026) contra la función de la base: cobros
    // mezclados con su seña y su descuento, por producto y en partes iguales, un porcentaje o un monto fijo a toda la mesa,
    // descuentos que achicaron o sacaron después de usarlos, y promos que ya se habían perdido en parte.
    for (const item of parity as unknown as Case[]) {
      const quote = quoteMethod(billOf(item), item.method, item.cover, {
        itemIds: item.items,
        even: item.even,
        depositCents: item.deposit,
        discountCents: item.discount,
      })
      expect(quote).toEqual({
        extraCents: item.extra,
        lost: item.lost.map(([d, c]) => ({ d, c })),
      })
    }
  })
})
