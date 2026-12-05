import { describe, expect, it } from 'vitest'
import { computeBill } from '@/lib/pos/cash/bill'
import type { Bill, BillDiscount, BillLine, PayMethod, Payment } from '@/lib/pos/cash/types'
import { composeCharge } from '@/lib/pos/pay/charge'
import { groupLines } from '@/lib/pos/pay/lines'
import { portionOf, type Split, shareOf } from '@/lib/pos/pay/split'
import { quoteMethod } from '@/lib/promos/methods'
import { promoRuleCents } from '@/lib/promos/rule'
import type { PromoRule } from '@/lib/promos/types'

/**
 * Cobrar una mesa entera con promos, cobro por cobro, con las mismas piezas que la pantalla: lo que cada uno paga no depende de
 * con qué pagaron los demás ni de en qué orden. Salió de la revisión del 03/12/2026: por producto, al que pagaba después de uno
 * con débito se le cobraba otro precio; y con seña, al segundo con débito se le cobraba de más.
 */

type Table = { lines: BillLine[]; discounts: Partial<BillDiscount>[]; deposit: number }

let serial = 0
const uid = (prefix: string) => `${prefix}${String(++serial).padStart(5, '0')}`

/** Precios en pesos. */
const line = (name: string, unit: number, quantity = 1, over: Partial<BillLine> = {}) =>
  ({
    id: uid('l'),
    ticket_id: 't',
    menu_item_id: name,
    name,
    quantity,
    unit_price_cents: unit * 100,
    line_total_cents: unit * 100 * quantity,
    notes: null,
    modifiers: [],
    paid_units: 0,
    category: null,
    ...over,
  }) as unknown as BillLine

const promo = (
  name: string,
  lines: BillLine[],
  promo_rule: PromoRule,
  methods: PayMethod[] | null,
): Partial<BillDiscount> => ({
  id: uid('d'),
  reason: name,
  value: 100_000_000_000,
  item_ids: lines.map((each) => each.id),
  promo_id: name,
  promo_rule,
  methods,
})

/** «Lomito + fernet libre»: $ 27.000 en efectivo o QR, $ 33.000 con otro medio. */
const combo = (table: Table, quantity = 1) => {
  const use = uid('u')
  const part = (index: number) =>
    ({
      promo_use: use,
      promo_id: 'lomito',
      promo_name: 'Lomito + fernet libre',
      promo_part: index,
      promo_refill: false,
      promo_broken: false,
    }) as Partial<BillLine>
  const lines = [line('Lomo', 21_000, quantity, part(0)), line('Fernet', 12_000, quantity, part(1))]
  table.lines.push(...lines)
  table.discounts.push(
    promo(
      'Lomito + fernet libre',
      lines,
      { kind: 'combo', lines: 2, off_cents: 600_000 * quantity },
      ['cash', 'qr'],
    ),
  )
}
const burgers = (table: Table, prices: number[]) => {
  const lines = prices.map((price, index) => line(`Hamburguesa ${index} ${price}`, price))
  table.lines.push(...lines)
  table.discounts.push(
    promo('2x1', lines, { kind: 'nxm', take: 2, bp: 10_000, pays: 'highest' }, ['cash']),
  )
}

/** La cuenta como la devuelve la base después de esos cobros. */
function billOf(table: Table, payments: Payment[]): Bill {
  const lost = (id: string | undefined) =>
    payments
      .flatMap((payment) => payment.promo_lost ?? [])
      .reduce((sum, each) => (each.d === id ? sum + each.c : sum), 0)
  const lines = table.lines.map((each) => ({
    ...each,
    paid_units: payments.flatMap((payment) => payment.item_ids).filter((id) => id === each.id)
      .length,
  }))
  const discounts = table.discounts.map((discount) => {
    const base = {
      kind: 'amount',
      mine: false,
      by_name: 'Promo',
      approved_by_name: null,
      at: '2026-12-03T22:00:00Z',
      item_ids: null,
      item_bp: null,
      ...discount,
    } as BillDiscount
    const rule = discount.promo_rule as PromoRule | undefined
    if (!rule) return base
    const scope = lines.filter((each) => discount.item_ids?.includes(each.id))
    const cents = rule.kind === 'combo' ? (rule.off_cents ?? 0) : promoRuleCents(scope, rule)
    const gone = discount.methods ? lost(discount.id) : null
    return {
      ...base,
      rule_cents: cents,
      lost_cents: gone,
      amount_cents: Math.max(0, cents - (gone ?? 0)),
    }
  })
  return {
    session: { status: 'open' },
    bill: computeBill({
      subtotalCents: lines.reduce((sum, each) => sum + each.line_total_cents, 0),
      discounts,
      lines,
      depositAvailableCents: table.deposit * 100,
      payments,
    }),
    lines,
    discounts,
    payments,
    settings: { credit_surcharge_bp: 0, invoice_by_method: null },
  } as unknown as Bill
}

function quote(table: Table, payments: Payment[], split: (bill: Bill) => Split, method: PayMethod) {
  const bill = billOf(table, payments)
  const portion = portionOf(split(bill), bill, groupLines(bill.lines))
  const loss = quoteMethod(bill, method, portion.amountCents, shareOf(portion))
  const charge = composeCharge({
    method,
    portion,
    tip: { kind: 'none' },
    tender: { kind: 'exact' },
    invoice: null,
    settings: bill.settings,
    remainingCents: bill.bill.remaining_cents,
    quote: loss,
  })
  return { portion, loss, charge }
}

function pay(table: Table, payments: Payment[], split: (bill: Bill) => Split, method: PayMethod) {
  const { portion, loss, charge } = quote(table, payments, split, method)
  payments.push({
    id: uid('p'),
    status: 'ok',
    method,
    amount_cents: charge.amountCents,
    payer_label: portion.label,
    item_ids: portion.itemIds,
    // La seña que se le descontó (05/12/2026): la base la anota igual.
    deposit_cents: portion.depositCents,
    created_at: `2026-12-03T23:${String(10 + payments.length)}:00Z`,
    promo_lost: loss.lost,
  } as unknown as Payment)
  return charge.amountCents / 100
}

/** Lo primero que se puede cobrar por producto, una unidad. */
const oneUnit = (bill: Bill): Split => {
  const group = groupLines(bill.lines).find((each) => each.freeUnits > 0)
  if (!group) throw new Error('no queda nada')
  return { kind: 'items', chosen: { [group.key]: 1 } }
}
const parts = (count: number) => (): Split => ({ kind: 'equal', parts: count })
const empty = (deposit = 0): Table => ({ lines: [], discounts: [], deposit })
const run = (table: Table, split: (bill: Bill) => Split, methods: PayMethod[]) => {
  const payments: Payment[] = []
  const paid = methods.map((method) => pay(table, payments, split, method))
  expect(billOf(table, payments).bill.remaining_cents).toBe(0)
  return paid
}

describe('por producto: cada uno paga lo suyo, sin importar con qué pagó el anterior', () => {
  it.each([
    [
      ['cash', 'cash', 'cash'],
      [27_000, 27_000, 27_000],
    ],
    [
      ['debit', 'cash', 'cash'],
      [33_000, 27_000, 27_000],
    ],
    [
      ['debit', 'debit', 'cash'],
      [33_000, 33_000, 27_000],
    ],
    [
      ['cash', 'debit', 'qr'],
      [27_000, 33_000, 27_000],
    ],
  ] as [PayMethod[], number[]][])('tres lomitos con fernet libre: %j → %j', (methods, expected) => {
    const table = empty()
    combo(table, 3)
    expect(run(table, oneUnit, methods)).toEqual(expected)
  })

  it.each([
    [
      ['debit', 'cash', 'cash', 'cash'],
      [20_000, 10_000, 10_000, 10_000],
    ],
    [
      ['cash', 'debit', 'cash', 'debit'],
      [10_000, 20_000, 10_000, 20_000],
    ],
  ] as [PayMethod[], number[]][])('cuatro hamburguesas en 2x1: %j → %j', (methods, expected) => {
    const table = empty()
    burgers(table, [20_000, 20_000, 20_000, 20_000])
    expect(run(table, oneUnit, methods)).toEqual(expected)
  })
})

describe('partes iguales con seña: la seña la comparten todos por igual', () => {
  it.each([
    [
      ['debit', 'debit', 'cash', 'cash'],
      [15_000, 15_000, 5_000, 5_000],
    ],
    [
      ['debit', 'debit', 'debit', 'debit'],
      [15_000, 15_000, 15_000, 15_000],
    ],
    [
      ['cash', 'cash', 'debit', 'debit'],
      [5_000, 5_000, 15_000, 15_000],
    ],
  ] as [PayMethod[], number[]][])('%j → %j', (methods, expected) => {
    const table = empty(20_000)
    burgers(table, [20_000, 20_000, 20_000, 20_000])
    expect(run(table, parts(4), methods)).toEqual(expected)
  })
})

describe('mesas al azar', () => {
  // Un azar que siempre es el mismo: si un día falla, falla igual la segunda vez.
  let seed = 20261203
  const random = () => {
    seed = (seed * 48_271) % 2_147_483_647
    return seed / 2_147_483_647
  }
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)] as T
  const METHODS: readonly PayMethod[] = ['cash', 'cash', 'qr', 'debit', 'credit', 'transfer']

  function randomTable(): Table {
    const table = empty()
    for (let i = 0; i < Math.floor(random() * 3); i++) combo(table, pick([1, 1, 2, 3]))
    if (random() < 0.7) {
      burgers(
        table,
        Array.from({ length: pick([2, 3, 4, 5]) }, () => pick([15_500, 16_500, 17_500])),
      )
    }
    for (let i = 0; i < Math.floor(random() * 3); i++) {
      table.lines.push(line(`Trago ${i}`, pick([9_000, 12_000, 4_300]), pick([1, 2])))
    }
    if (table.lines.length === 0) combo(table)
    if (random() < 0.25) {
      table.discounts.push({
        id: uid('d'),
        reason: 'Atención',
        kind: 'percent',
        value: pick([500, 1_000, 2_000]),
      })
    }
    const due = billOf(table, []).bill.due_cents
    if (random() < 0.35) table.deposit = Math.floor((due * pick([0.2, 0.5])) / 100)
    return table
  }

  it('cada parte y cada producto salen lo mismo con cada medio, pague quien pague primero, y la mesa cierra justa', () => {
    for (let round = 0; round < 400; round++) {
      const table = randomTable()
      const units = table.lines.length + 4

      // Partes iguales: lo que decía la primera parte con cada medio vale para todas.
      const count = pick([2, 3, 4, 5])
      const first = new Map(
        [...new Set(METHODS)].map((method) => [
          method,
          quote(table, [], parts(count), method).charge.amountCents / 100,
        ]),
      )
      const payments: Payment[] = []
      for (let i = 0; i < count; i++) {
        const method = pick(METHODS)
        const paid = pay(table, payments, parts(count), method)
        expect(Math.abs(paid - (first.get(method) ?? 0)), `parte ${i} con ${method}`).toBeLessThan(
          40,
        )
      }
      expect(billOf(table, payments).bill.remaining_cents).toBe(0)

      // Por producto: cada unidad sale lo que salía antes de que pagara nadie. Con seña, desde el 05/12/2026 la seña no se
      // reparte entre los productos: el último cobro se lleva la que nadie usó, y por eso paga menos (nunca más).
      const byUnit: Payment[] = []
      for (let i = 0; i < 60 && billOf(table, byUnit).bill.remaining_cents > 0; i++) {
        const bill = billOf(table, byUnit)
        const group = groupLines(bill.lines).find((each) => each.freeUnits > 0)
        if (!group) break
        const method = pick(METHODS)
        const fresh = quote(
          table,
          [],
          () => ({ kind: 'items', chosen: { [group.key]: 1 } }),
          method,
        ).charge.amountCents
        const before = billOf(table, byUnit).bill.remaining_cents
        const closing = quote(table, byUnit, oneUnit, method).portion.closes
        const paid = pay(table, byUnit, oneUnit, method)
        if (closing && table.deposit > 0) {
          // Con seña, el último cobro se lleva la que nadie usó (y lo que ella cubría): paga lo que falta, nunca menos.
          expect(paid * 100, `${group.name} con ${method}, el último`).toBeGreaterThanOrEqual(
            before,
          )
        } else {
          expect(Math.abs(paid - fresh / 100), `${group.name} con ${method}`).toBeLessThan(
            units * 3,
          )
        }
      }
      expect(billOf(table, byUnit).bill.remaining_cents).toBe(0)
    }
  })
})

describe('el último cobro con seña sale lo mismo de cualquier forma (revisión del 05/12/2026)', () => {
  // 2 hamburguesas en 2x1 (solo efectivo) y un mojito, con $ 20.000 de seña. Todo lo que falta se paga con débito: se pierde la
  // promo entera, se cobre todo junto, llevándose todo por producto o escribiendo lo que falta.
  const table = () => {
    const each = empty(20_000)
    burgers(each, [17_500, 17_500])
    each.lines.push(line('Mojito', 9_000))
    return each
  }
  it.each([
    ['todo junto', () => (): Split => ({ kind: 'all' })],
    [
      'por producto, todo',
      () =>
        (bill: Bill): Split => ({
          kind: 'items',
          chosen: Object.fromEntries(
            groupLines(bill.lines).map((group) => [group.key, group.quantity]),
          ),
        }),
    ],
    [
      'otro monto, lo que falta',
      () =>
        (bill: Bill): Split => ({ kind: 'amount', cents: bill.bill.remaining_cents }),
    ],
  ] as [string, () => (bill: Bill) => Split][])('%s con débito: $ 24.000', (_name, split) => {
    const each = table()
    expect(run(each, split(), ['debit'])).toEqual([24_000])
    expect(billOf(each, []).bill.remaining_cents).toBe(6_500 * 100)
  })
})
