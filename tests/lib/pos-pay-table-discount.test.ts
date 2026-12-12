import { describe, expect, it } from 'vitest'
import { byProductValue, tableDiscountCents, tableShareBp } from '@/lib/pos/cash/bill'
import type { Bill, BillDiscount, BillLine, PayMethod, Payment } from '@/lib/pos/cash/types'
import { depositState, NO_DEPOSIT } from '@/lib/pos/pay/deposit'
import { groupLines } from '@/lib/pos/pay/lines'
import { portionOf, shareOf } from '@/lib/pos/pay/split'
import { type TableOffPick, tableOffState } from '@/lib/pos/pay/table-discount'
import { methodPrices, quoteMethod } from '@/lib/promos/methods'
import { discount, line, makeBill, payment, pesos } from './pos-pay-fixtures'

/**
 * El descuento fijo de la mesa, cobro por cobro (HUB, Cerro, noche del 11/12/2026, mesa 40): «estamos cobrando por producto y
 * le descuenta la seña % a cada uno de ellos. Necesitamos que haya un botón que podamos elegir en dónde aplicar».
 *
 * La mesa de la foto: 30 pizzas libres de $ 18.000 ($ 15.000 en efectivo), tragos y bebidas, $ 40.000 de seña y un descuento
 * «Promo» de $ 36.000 a toda la mesa. Dos pizzas pedían $ 28.729 en efectivo y $ 34.729 con otro medio.
 */
const PIZZA = 'E-Pizza libre'

function cashPromo(lines: BillLine[], offPesos: number): BillDiscount {
  return discount('amount', pesos(offPesos), {
    reason: 'E-Pizza libre-Efectivo',
    amount_cents: pesos(offPesos),
    item_ids: lines.map((each) => each.id),
    promo_id: 'promo-pizza',
    promo_rule: { kind: 'price', price_cents: pesos(15_000) } as BillDiscount['promo_rule'],
    methods: ['cash'],
    rule_cents: pesos(offPesos),
    lost_cents: 0,
  })
}

/** La mesa 40, con lo que ya se cobró. Los números salen como en la base: el descuento y la seña, restados. */
function table40(payments: Payment[] = [], options: { table?: BillDiscount[] } = {}) {
  const paidOf = (id: string) =>
    payments
      .filter((each) => each.status === 'ok')
      .reduce((sum, each) => sum + each.item_ids.filter((x) => x === id).length, 0)
  const pizzas = line(PIZZA, 30, 18_000, { id: 'pizza' })
  const drinks = line('Coca-Cola · 1,25 L', 10, 11_000, { id: 'coca' })
  const rest = line('Fernet Branca + 2 Coca', 5, 60_000, { id: 'fernet' })
  const lines = [pizzas, drinks, rest].map((each) => ({ ...each, paid_units: paidOf(each.id) }))
  const lost = payments.reduce(
    (sum, each) =>
      each.status === 'ok' ? sum + (each.promo_lost ?? []).reduce((s, x) => s + x.c, 0) : sum,
    0,
  )
  const promo = {
    ...cashPromo([pizzas], 90_000),
    amount_cents: pesos(90_000) - lost,
    lost_cents: lost,
  }
  const table = options.table ?? [
    discount('amount', pesos(36_000), { id: 'promo-36', reason: 'Promo' }),
  ]
  const bill = makeBill({
    lines,
    payments,
    discounts: [promo, ...table],
    depositPesos: 40_000,
    partySize: 40,
  })
  return { bill, groups: groupLines(lines, bill.discounts) }
}

const keyOf = (groups: ReturnType<typeof groupLines>, name: string): string => {
  const group = groups.find((each) => each.name === name)
  if (!group) throw new Error(`falta ${name}`)
  return group.key
}

function choose(
  table: ReturnType<typeof table40>,
  chosen: Record<string, number>,
  tableOff: TableOffPick = 'none',
  deposit: Parameters<typeof portionOf>[3] = NO_DEPOSIT,
) {
  const keys = Object.fromEntries(
    Object.entries(chosen).map(([name, units]) => [keyOf(table.groups, name), units]),
  )
  return portionOf({ kind: 'items', chosen: keys }, table.bill, table.groups, deposit, tableOff)
}

describe('el descuento fijo de la mesa no se reparte solo (mesa 40 del Cerro)', () => {
  it('dos pizzas valen dos pizzas: 30.000 en efectivo y 36.000 con otro medio', () => {
    const table = table40()
    const portion = choose(table, { [PIZZA]: 2 })
    expect(portion).toMatchObject({
      amountCents: pesos(30_000),
      valueCents: pesos(30_000),
      tableOffCents: 0,
      depositCents: 0,
      closes: false,
    })
    const prices = methodPrices(table.bill, portion.amountCents, shareOf(portion))
    expect(prices).toMatchObject({ cash: pesos(30_000), qr: pesos(36_000), debit: pesos(36_000) })
  })

  it('si lleva el descuento, se le resta su parte (lo que antes salía siempre)', () => {
    const table = table40()
    const portion = choose(table, { [PIZZA]: 2 }, 'share')
    // 30.000 × 36.000 ÷ 860.000 = 1.256.
    expect(portion).toMatchObject({
      amountCents: pesos(28_744),
      tableOffCents: pesos(1_256),
      tableOffShareCents: pesos(1_256),
      closes: false,
    })
    expect(choose(table, { [PIZZA]: 2 }).tableOffShareCents).toBe(pesos(1_256))
  })

  it('el descuento y la seña se eligen por separado', () => {
    const table = table40()
    expect(
      choose(table, { [PIZZA]: 2 }, 'none', { kind: 'pool', cents: pesos(1_000) }),
    ).toMatchObject({ amountCents: pesos(29_000), depositCents: pesos(1_000), tableOffCents: 0 })
    expect(
      choose(table, { [PIZZA]: 2 }, 'share', { kind: 'pool', cents: pesos(1_000) }),
    ).toMatchObject({
      amountCents: pesos(27_744),
      valueCents: pesos(28_744),
      depositCents: pesos(1_000),
      tableOffCents: pesos(1_256),
    })
  })

  it('dice cuánto queda: nadie lo usó, una parte, o nada', () => {
    expect(tableOffState(table40().bill)).toEqual({
      totalCents: pesos(36_000),
      leftCents: pesos(36_000),
      reason: 'Promo',
    })
    // Una persona se llevó su parte (1.256) con sus dos pizzas; otra pagó las suyas enteras.
    const some = table40([
      payment('cash', 28_744, { item_ids: ['pizza', 'pizza'] }),
      payment('cash', 30_000, { item_ids: ['pizza', 'pizza'] }),
    ])
    expect(tableOffState(some.bill).leftCents).toBe(pesos(34_744))
    // Pagado con otro medio (36.000: 6.000 son de perder la promo) tampoco usa el descuento.
    const qr = table40([
      payment('qr', 36_000, {
        item_ids: ['pizza', 'pizza'],
        promo_lost: [{ d: 'promo-pizza', c: pesos(6_000) }],
      }),
    ])
    expect(qr.bill.bill.remaining_cents).toBe(pesos(754_000))
    expect(tableOffState(qr.bill).leftCents).toBe(pesos(36_000))
  })

  it('un monto suelto, sin productos, tampoco lo usa', () => {
    const table = table40([payment('cash', 30_000), payment('qr', 11_000)])
    expect(tableOffState(table.bill).leftCents).toBe(pesos(36_000))
  })

  it('el último cobro se lleva el descuento y la seña que nadie usó, y cierra justo', () => {
    // Ya se cobró todo menos 6 pizzas (90.000 en efectivo).
    const before = table40([
      payment('cash', 360_000, { item_ids: Array.from({ length: 24 }, () => 'pizza') }),
      payment('qr', 410_000, {
        item_ids: [
          ...Array.from({ length: 10 }, () => 'coca'),
          ...Array.from({ length: 5 }, () => 'fernet'),
        ],
      }),
    ])
    expect(before.bill.bill.remaining_cents).toBe(pesos(14_000))
    const last = choose(before, { [PIZZA]: 6 })
    expect(last).toMatchObject({
      amountCents: pesos(14_000),
      depositCents: pesos(40_000),
      tableOffCents: pesos(36_000),
      closes: true,
      coversRest: false,
    })
    // De arriba para abajo: 90.000 − 36.000 − 40.000 = 14.000.
    expect(last.valueCents + last.tableOffCents).toBe(pesos(90_000))
  })

  it('si lo que falta es menos que lo elegido, se cobra lo que falta y la mesa se cierra', () => {
    const before = table40([
      payment('cash', 360_000, { item_ids: Array.from({ length: 24 }, () => 'pizza') }),
      payment('qr', 410_000, {
        item_ids: [
          ...Array.from({ length: 10 }, () => 'coca'),
          ...Array.from({ length: 5 }, () => 'fernet'),
        ],
      }),
    ])
    // Elige 4 de las 6: valen 60.000 y faltan 14.000.
    expect(choose(before, { [PIZZA]: 4 })).toMatchObject({
      amountCents: pesos(14_000),
      depositCents: pesos(40_000),
      tableOffCents: pesos(6_000),
      closes: true,
      coversRest: true,
    })
  })
})

describe('lo que no cambia', () => {
  const lines = [line('Lomo', 1, 30_000, { id: 'lomo' }), line('Birra', 3, 5_000, { id: 'birra' })]

  it('un porcentaje a toda la mesa sigue bajando parejo lo de cada uno, sin preguntar', () => {
    const table = { table: [discount('percent', 1000, { reason: '10 % efectivo' })] }
    const bill = makeBill({ lines, discounts: table.table })
    const groups = groupLines(lines, bill.discounts)
    const portion = portionOf(
      { kind: 'items', chosen: { [keyOf(groups, 'Lomo')]: 1 } },
      bill,
      groups,
    )
    expect(portion).toMatchObject({
      amountCents: pesos(27_000),
      tableOffCents: 0,
      tableOffShareCents: 0,
    })
    expect(tableOffState(bill).totalCents).toBe(0)
    expect(tableShareBp(bill.lines, bill.bill, bill.discounts)).toBe(1000)
  })

  it('con un monto fijo no se avisa que cada producto baja un porcentaje', () => {
    const { bill } = table40()
    expect(tableShareBp(bill.lines, bill.bill, bill.discounts)).toBe(0)
  })

  it('con los dos, el porcentaje baja parejo y el fijo se elige', () => {
    const bill = makeBill({
      lines,
      discounts: [discount('percent', 1000), discount('amount', pesos(4_050), { reason: 'Vale' })],
    })
    const groups = groupLines(lines, bill.discounts)
    const chosen = { [keyOf(groups, 'Lomo')]: 1 }
    expect(tableDiscountCents(bill.lines, bill.bill, bill.discounts)).toEqual({
      base: pesos(45_000),
      percentCents: pesos(4_500),
      fixedCents: pesos(4_050),
    })
    expect(portionOf({ kind: 'items', chosen }, bill, groups).amountCents).toBe(pesos(27_000))
    expect(
      portionOf({ kind: 'items', chosen }, bill, groups, NO_DEPOSIT, 'share').amountCents,
    ).toBe(pesos(24_300))
  })

  it('todo junto, partes iguales y otro monto salen igual, se elija lo que se elija', () => {
    const { bill, groups } = table40()
    for (const split of [
      { kind: 'all' } as const,
      { kind: 'equal', parts: 4 } as const,
      { kind: 'amount', cents: pesos(30_000) } as const,
    ]) {
      const plain = portionOf(split, bill, groups)
      expect(portionOf(split, bill, groups, NO_DEPOSIT, 'share')).toEqual(plain)
      expect(plain).toMatchObject({ tableOffCents: 0, tableOffShareCents: 0 })
    }
    expect(portionOf({ kind: 'all' }, bill, groups).amountCents).toBe(pesos(784_000))
  })

  it('sin descuento de mesa, por producto no hay nada que elegir', () => {
    const bill = makeBill({ lines })
    expect(tableOffState(bill)).toEqual({ totalCents: 0, leftCents: 0, reason: null })
    expect(byProductValue(bill.lines, [{ lineId: 'lomo', units: 1 }], bill.bill)).toBe(
      pesos(30_000),
    )
  })
})

/** Un azar que se repite: la misma semilla da siempre la misma noche. */
function dice(seed: number) {
  let state = seed
  return (max: number) => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648
    return Math.floor((state / 2_147_483_648) * max)
  }
}

describe('cobrando por producto hasta el final, elija lo que elija cada uno', () => {
  const METHODS: PayMethod[] = ['cash', 'qr', 'debit', 'transfer']

  it.each(Array.from({ length: 60 }, (_, i) => i + 1))('noche %i: cierra en cero', (seed) => {
    const roll = dice(seed)
    const payments: Payment[] = []
    for (let step = 0; step < 80; step++) {
      const table = table40(payments)
      if (table.bill.bill.remaining_cents === 0) break
      const open = table.groups.filter((group) => group.freeUnits > 0)
      const group = open[roll(open.length)]
      if (!group) throw new Error('falta plata y no queda ningún producto sin cobrar')
      const units = 1 + roll(Math.min(4, group.freeUnits))
      const method = METHODS[roll(METHODS.length)] ?? 'cash'
      const left = depositState(table.bill).leftCents
      const portion = portionOf(
        { kind: 'items', chosen: { [group.key]: units } },
        table.bill,
        table.groups,
        roll(4) === 0 && left > 0 ? { kind: 'pool', cents: pesos(1_000) } : NO_DEPOSIT,
        roll(2) === 0 ? 'none' : 'share',
      )
      const state = tableOffState(table.bill)
      // Nunca se descuenta más de lo que queda (un peso por cobro de redondeo), ni se cobra de más o en cero.
      expect(portion.amountCents).toBeGreaterThan(0)
      expect(portion.amountCents).toBeLessThanOrEqual(table.bill.bill.remaining_cents)
      expect(portion.tableOffCents).toBeLessThanOrEqual(
        state.leftCents + pesos(payments.length + 1),
      )
      const quote = quoteMethod(table.bill, method, portion.amountCents, shareOf(portion))
      payments.push(
        payment(method, (portion.amountCents + quote.extraCents) / 100, {
          item_ids: portion.itemIds.map((id) => id),
          deposit_cents: portion.depositCents,
          promo_lost: quote.lost,
        }),
      )
    }
    const end: Bill = table40(payments).bill
    expect(end.bill).toMatchObject({ remaining_cents: 0, overpaid_cents: 0 })
    // Todo lo cobrado, más la seña y el descuento, es el consumo menos la promo que de verdad se usó.
    const paid = payments.reduce((sum, each) => sum + each.amount_cents, 0)
    const lost = payments.reduce(
      (sum, each) => sum + (each.promo_lost ?? []).reduce((s, x) => s + x.c, 0),
      0,
    )
    expect(paid).toBe(pesos(950_000 - 90_000 - 36_000 - 40_000) + lost)
  })
})
