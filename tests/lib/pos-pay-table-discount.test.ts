import { describe, expect, it } from 'vitest'
import { byProductValue, tableDiscountCents, tableShareBp } from '@/lib/pos/cash/bill'
import type { Bill, BillDiscount, BillLine, PayMethod, Payment } from '@/lib/pos/cash/types'
import { composeCharge, toChargeInput } from '@/lib/pos/pay/charge'
import { type DepositPick, depositState, NO_DEPOSIT } from '@/lib/pos/pay/deposit'
import { groupLines } from '@/lib/pos/pay/lines'
import { portionOf, type Split, shareOf } from '@/lib/pos/pay/split'
import { type TableOffPick, tableOffState, vouchersLeft } from '@/lib/pos/pay/table-discount'
import { methodPrices, quoteMethod } from '@/lib/promos/methods'
import { discount, line, makeBill, payment, pesos } from './pos-pay-fixtures'

/**
 * El descuento fijo de la mesa, cobro por cobro (HUB, Cerro, noche del 11/12/2026, mesa 40): «estamos cobrando por producto y
 * le descuenta la seña % a cada uno de ellos. Necesitamos que haya un botón que podamos elegir en dónde aplicar».
 */

type Item = { name: string; units: number; price: number; promo?: number }
type Options = { table?: BillDiscount[]; deposit?: number }

/**
 * Una mesa con una promo solo en efectivo sobre los productos que traen `promo` (su precio así), un descuento a toda la mesa y
 * una seña. Los números salen como en la base a partir de lo cobrado.
 */
function tableOf(items: Item[], payments: Payment[], options: Options) {
  const live = payments.filter((each) => each.status === 'ok')
  const lines: BillLine[] = items.map((item) =>
    line(item.name, item.units, item.price, {
      id: item.name,
      paid_units: live.reduce(
        (sum, each) => sum + each.item_ids.filter((id) => id === item.name).length,
        0,
      ),
    }),
  )
  const discounts: BillDiscount[] = items.flatMap((item) => {
    if (item.promo === undefined) return []
    const id = `promo-${item.name}`
    const rule = pesos((item.price - item.promo) * item.units)
    const lost = live.reduce(
      (sum, each) => sum + (each.promo_lost ?? []).reduce((s, x) => s + (x.d === id ? x.c : 0), 0),
      0,
    )
    return [
      discount('amount', rule, {
        id,
        reason: `${item.name} en efectivo`,
        amount_cents: rule - lost,
        item_ids: [item.name],
        promo_id: id,
        promo_rule: { kind: 'price', price_cents: pesos(item.promo) } as BillDiscount['promo_rule'],
        methods: ['cash'],
        rule_cents: rule,
        lost_cents: lost,
      }),
    ]
  })
  const bill = makeBill({
    lines,
    payments,
    discounts: [...discounts, ...(options.table ?? [])],
    depositPesos: options.deposit ?? 0,
    partySize: 40,
  })
  return { bill, groups: groupLines(lines, bill.discounts), items, options }
}
type Table = ReturnType<typeof tableOf>

const keyOf = (table: Pick<Table, 'groups'>, name: string): string => {
  const group = table.groups.find((each) => each.name === name)
  if (!group) throw new Error(`falta ${name}`)
  return group.key
}

function pick(
  table: Table,
  chosen: Record<string, number>,
  off: TableOffPick = 'none',
  deposit: DepositPick = NO_DEPOSIT,
) {
  const keys = Object.fromEntries(
    Object.entries(chosen).map(([name, units]) => [keyOf(table, name), units]),
  )
  return portionOf({ kind: 'items', chosen: keys }, table.bill, table.groups, deposit, off)
}

/** Un cobro hecho como lo hace la pantalla: lo que pide y lo que queda anotado. */
function charge(
  table: Table,
  split: Split,
  method: PayMethod,
  off: TableOffPick = 'none',
  deposit: DepositPick = NO_DEPOSIT,
): Payment {
  const portion = portionOf(split, table.bill, table.groups, deposit, off)
  const quote = quoteMethod(table.bill, method, portion.amountCents, shareOf(portion))
  const composed = composeCharge({
    method,
    portion,
    tip: { kind: 'none' },
    tender: { kind: 'exact' },
    invoice: null,
    settings: table.bill.settings,
    remainingCents: table.bill.bill.remaining_cents,
    quote,
  })
  const input = toChargeInput('session-1', composed, { key: 'clave-de-prueba', portion })
  return payment(method, input.amountCents / 100, {
    item_ids: input.itemIds ?? [],
    payer_label: input.payerLabel,
    deposit_cents: input.depositCents,
    discount_cents: input.discountCents,
    promo_lost: quote.lost,
  })
}

const PIZZA = 'Pizza libre'
const ITEMS_40: Item[] = [
  { name: PIZZA, units: 30, price: 18_000, promo: 15_000 },
  { name: 'Coca', units: 10, price: 11_000 },
  { name: 'Fernet', units: 5, price: 60_000 },
]
const promo36 = () => discount('amount', pesos(36_000), { id: 'fijo', reason: 'Promo' })
/** La mesa de la foto: 30 pizzas libres, bebidas, $ 40.000 de seña y $ 36.000 de descuento a toda la mesa. */
const table40 = (payments: Payment[] = []) =>
  tableOf(ITEMS_40, payments, { table: [promo36()], deposit: 40_000 })

/** Ya se cobró todo menos 6 pizzas: 24 en efectivo y las bebidas con QR. */
const allButSix = () => {
  const start = table40()
  const cash = charge(start, { kind: 'items', chosen: { [keyOf(start, PIZZA)]: 24 } }, 'cash')
  const after = table40([cash])
  const drinks = { [keyOf(after, 'Coca')]: 10, [keyOf(after, 'Fernet')]: 5 }
  return [cash, charge(after, { kind: 'items', chosen: drinks }, 'qr')]
}

describe('el descuento fijo de la mesa no se reparte solo (mesa 40 del Cerro)', () => {
  it('dos pizzas valen dos pizzas: 30.000 en efectivo y 36.000 con otro medio', () => {
    const table = table40()
    const portion = pick(table, { [PIZZA]: 2 })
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

  it('se puede llevar su parte, o todo', () => {
    const table = table40()
    // Su parte: 30.000 × 36.000 ÷ 860.000 = 1.256.
    const share = pick(table, { [PIZZA]: 2 }, 'share')
    expect(share).toMatchObject({
      amountCents: pesos(28_744),
      tableOffCents: pesos(1_256),
      tableOffShareCents: pesos(1_256),
    })
    // Todo no entra en dos pizzas (36.000 contra 30.000): no se ofrece.
    expect(share.tableOffAllCents).toBe(0)
    expect(pick(table, { [PIZZA]: 2 }, 'all')).toMatchObject({
      amountCents: pesos(30_000),
      tableOffCents: 0,
    })
    // En cuatro sí: 60.000 − 36.000 en efectivo, 72.000 − 36.000 con otro medio.
    const all = pick(table, { [PIZZA]: 4 }, 'all')
    expect(all).toMatchObject({
      amountCents: pesos(24_000),
      tableOffCents: pesos(36_000),
      tableOffAllCents: pesos(36_000),
      closes: false,
    })
    const prices = methodPrices(table.bill, all.amountCents, shareOf(all))
    expect(prices).toMatchObject({ cash: pesos(24_000), qr: pesos(36_000) })
  })

  it('el descuento y la seña se eligen por separado', () => {
    const table = table40()
    const one = { kind: 'pool', cents: pesos(1_000) } as const
    expect(pick(table, { [PIZZA]: 2 }, 'none', one)).toMatchObject({
      amountCents: pesos(29_000),
      depositCents: pesos(1_000),
      tableOffCents: 0,
    })
    expect(pick(table, { [PIZZA]: 2 }, 'share', one)).toMatchObject({
      amountCents: pesos(27_744),
      valueCents: pesos(28_744),
      depositCents: pesos(1_000),
      tableOffCents: pesos(1_256),
    })
  })

  it('dice cuánto queda: lo que se llevó cada cobro, y vuelve si el cobro se anula', () => {
    expect(tableOffState(table40().bill)).toEqual({
      totalCents: pesos(36_000),
      leftCents: pesos(36_000),
      reason: 'Promo',
    })
    const two = { kind: 'items', chosen: { [keyOf(table40(), PIZZA)]: 2 } } as const
    const part = charge(table40(), two, 'cash', 'share')
    const full = charge(table40([part]), two, 'qr')
    expect(tableOffState(table40([part, full]).bill).leftCents).toBe(pesos(34_744))
    expect(tableOffState(table40([{ ...part, status: 'voided' }, full]).bill).leftCents).toBe(
      pesos(36_000),
    )
    expect(vouchersLeft(table40([part, full]).bill)).toEqual({
      depositCents: pesos(40_000),
      discountCents: pesos(34_744),
    })
  })

  it('después de que alguien se lo llevó entero, no queda nada que elegir', () => {
    const before = table40()
    const four = { kind: 'items', chosen: { [keyOf(before, PIZZA)]: 4 } } as const
    const all = charge(before, four, 'qr', 'all')
    expect(all.amount_cents).toBe(pesos(36_000))
    const after = table40([all])
    expect(tableOffState(after.bill).leftCents).toBe(0)
    expect(pick(after, { [PIZZA]: 2 }, 'all')).toMatchObject({
      amountCents: pesos(30_000),
      tableOffShareCents: 0,
      tableOffAllCents: 0,
    })
  })

  it('el último cobro se lleva el descuento y la seña que nadie usó, con cualquier medio', () => {
    const before = table40(allButSix())
    expect(before.bill.bill.remaining_cents).toBe(pesos(14_000))
    const last = pick(before, { [PIZZA]: 6 })
    // De arriba para abajo: 90.000 − 36.000 − 40.000 = 14.000.
    expect(last).toMatchObject({
      amountCents: pesos(14_000),
      depositCents: pesos(40_000),
      tableOffCents: pesos(36_000),
      closes: true,
      coversRest: false,
    })
    expect(last.valueCents + last.tableOffCents).toBe(pesos(90_000))
    // Con QR pierde la promo de sus seis: 108.000 − 76.000. (Repartiendo el descuento pedía 25.278: revisión del 12/12/2026.)
    const prices = methodPrices(before.bill, last.amountCents, shareOf(last))
    expect(prices).toMatchObject({ cash: pesos(14_000), qr: pesos(32_000) })
  })
})

describe('con una promo solo en efectivo, cada uno paga lo suyo (revisión del 12/12/2026)', () => {
  const items: Item[] = [
    { name: 'Hamburguesa', units: 2, price: 17_500, promo: 8_750 },
    { name: 'Trago', units: 3, price: 10_000 },
  ]
  const demora = () => [discount('amount', pesos(10_000), { id: 'fijo', reason: 'Demora' })]
  const pay = (
    payments: Payment[],
    name: string,
    units: number,
    method: PayMethod,
    off: TableOffPick = 'none',
  ) => {
    const now = tableOf(items, payments, { table: demora() })
    const split = { kind: 'items', chosen: { [keyOf(now, name)]: units } } as const
    return [...payments, charge(now, split, method, off)]
  }
  const amounts = (payments: Payment[]) => payments.map((each) => each.amount_cents / 100)

  it('los tragos con QR salen lo que salen, aunque se paguen primero', () => {
    const first = pay([], 'Trago', 3, 'qr')
    expect(amounts(first)).toEqual([30_000])
    expect(amounts(pay(first, 'Hamburguesa', 2, 'cash'))).toEqual([30_000, 7_500])
  })

  it('de a un trago con débito, ninguno paga la promo de otro', () => {
    let payments: Payment[] = []
    for (let i = 0; i < 3; i++) payments = pay(payments, 'Trago', 1, 'debit')
    expect(amounts(payments)).toEqual([10_000, 10_000, 10_000])
  })

  it('las hamburguesas con QR al final pierden su promo entera', () => {
    const payments = pay(pay([], 'Trago', 3, 'cash'), 'Hamburguesa', 2, 'qr')
    expect(amounts(payments)).toEqual([30_000, 25_000])
  })

  it('las hamburguesas con QR y todo el descuento: 35.000 − 10.000', () => {
    const payments = pay(pay([], 'Hamburguesa', 2, 'qr', 'all'), 'Trago', 3, 'cash')
    expect(amounts(payments)).toEqual([25_000, 30_000])
  })

  it('si después sacan el descuento, lo que falta se paga con cualquier medio sin perder de más', () => {
    const first = pay([], 'Trago', 1, 'qr', 'share')
    expect(first[0]).toMatchObject({ amount_cents: pesos(7_895), discount_cents: pesos(2_105) })
    const now = tableOf(items, first, {})
    expect(now.bill.bill.remaining_cents).toBe(pesos(39_605))
    const two = charge(now, { kind: 'items', chosen: { [keyOf(now, 'Trago')]: 2 } }, 'qr')
    expect(two).toMatchObject({ amount_cents: pesos(20_000), discount_cents: 0 })
  })
})

describe('el que cierra la mesa pierde solo la promo de lo suyo (segunda revisión, 12/12/2026)', () => {
  // 2 Bacon en 2x1 solo en efectivo (17.500), 3 Mojito (27.000) y 18.000 de descuento: faltan 26.500.
  const table = (options: Options = {}) =>
    tableOf(
      [
        { name: 'Bacon', units: 2, price: 17_500, promo: 8_750 },
        { name: 'Mojito', units: 3, price: 9_000 },
      ],
      [],
      { table: [discount('amount', pesos(18_000), { reason: 'Demora' })], ...options },
    )
  const prices = (now: Table, chosen: Record<string, number>) => {
    const portion = pick(now, chosen)
    return { portion, by: methodPrices(now.bill, portion.amountCents, shareOf(portion)) }
  }

  it('marcando los mojitos, con QR sale lo mismo que en efectivo: no son de la promo', () => {
    const { portion, by } = prices(table(), { Mojito: 3 })
    expect(portion).toMatchObject({
      amountCents: pesos(26_500),
      markedCents: pesos(27_000),
      closes: true,
      coversRest: true,
    })
    // Pedía 44.000: le sumaba los 17.500 de las hamburguesas que nadie marcó.
    expect(by).toMatchObject({ cash: pesos(26_500), qr: pesos(26_500) })
  })

  it('marcando todo, con QR pierde la promo entera, igual que «todo junto»', () => {
    const { by } = prices(table(), { Mojito: 3, Bacon: 2 })
    expect(by).toMatchObject({ cash: pesos(26_500), qr: pesos(44_000) })
    const now = table()
    const all = portionOf({ kind: 'all' }, now.bill, now.groups)
    expect(methodPrices(now.bill, all.amountCents, shareOf(all))).toEqual(by)
  })

  it('lo mismo cuando lo que sobra es seña', () => {
    const { by } = prices(table({ table: [], deposit: 18_000 }), { Mojito: 3 })
    expect(by).toMatchObject({ cash: pesos(26_500), qr: pesos(26_500) })
  })

  it('cuatro de las últimas seis pizzas con QR: las suyas a precio de carta, menos los vales que le tocan', () => {
    const before = table40(allButSix())
    const { portion, by } = prices(before, { [PIZZA]: 4 })
    expect(portion).toMatchObject({ amountCents: pesos(14_000), markedCents: pesos(60_000) })
    // 72.000 − 46.000: los otros 30.000 de vales cubren las dos pizzas que nadie marcó.
    expect(by).toMatchObject({ cash: pesos(14_000), qr: pesos(26_000) })
  })
})

describe('cuando lo que queda de vales cubre a los demás', () => {
  // Ana 30.000, Beto 12.000 y 15.000 de descuento: faltan 27.000.
  const table = () =>
    tableOf(
      [
        { name: 'Ana', units: 1, price: 30_000 },
        { name: 'Beto', units: 1, price: 12_000 },
      ],
      [],
      { table: [discount('amount', pesos(15_000), { reason: 'Demora' })] },
    )

  it('avisa que la mesa queda paga, y deja elegir otra cosa', () => {
    expect(pick(table(), { Ana: 1 })).toMatchObject({
      amountCents: pesos(27_000),
      closes: true,
      coversRest: true,
      tableOffCents: pesos(15_000),
      tableOffShareCents: pesos(10_714),
      tableOffAllCents: pesos(15_000),
    })
  })

  it('con su parte, o con todo, paga menos y el otro paga lo suyo', () => {
    expect(pick(table(), { Ana: 1 }, 'share')).toMatchObject({
      amountCents: pesos(19_286),
      closes: false,
      coversRest: false,
    })
    expect(pick(table(), { Ana: 1 }, 'all')).toMatchObject({
      amountCents: pesos(15_000),
      closes: false,
    })
  })

  it('llevándose todo lo que queda no hay nada que elegir', () => {
    expect(pick(table(), { Ana: 1, Beto: 1 }, 'share')).toMatchObject({
      amountCents: pesos(27_000),
      tableOffCents: pesos(15_000),
      tableOffShareCents: 0,
      tableOffAllCents: 0,
      closes: true,
      coversRest: false,
    })
  })
})

describe('lo que no cambia', () => {
  const lines = [line('Lomo', 1, 30_000, { id: 'lomo' }), line('Birra', 3, 5_000, { id: 'birra' })]

  it('un porcentaje a toda la mesa sigue bajando parejo lo de cada uno, sin preguntar', () => {
    const bill = makeBill({ lines, discounts: [discount('percent', 1000)] })
    const groups = groupLines(lines, bill.discounts)
    const chosen = { [keyOf({ groups }, 'Lomo')]: 1 }
    expect(portionOf({ kind: 'items', chosen }, bill, groups, NO_DEPOSIT, 'all')).toMatchObject({
      amountCents: pesos(27_000),
      tableOffCents: 0,
      tableOffShareCents: 0,
      tableOffAllCents: 0,
    })
    expect(tableOffState(bill)).toEqual({ totalCents: 0, leftCents: 0, reason: null })
    expect(tableShareBp(bill.lines, bill.bill, bill.discounts)).toBe(1000)
  })

  it('con los dos, el porcentaje baja parejo y el fijo se elige', () => {
    const bill = makeBill({
      lines,
      discounts: [discount('percent', 1000), discount('amount', pesos(4_050), { reason: 'Vale' })],
    })
    const groups = groupLines(lines, bill.discounts)
    const chosen = { [keyOf({ groups }, 'Lomo')]: 1 }
    const amount = (off: TableOffPick) =>
      portionOf({ kind: 'items', chosen }, bill, groups, NO_DEPOSIT, off).amountCents
    expect(tableDiscountCents(bill.lines, bill.bill, bill.discounts)).toEqual({
      base: pesos(45_000),
      percentCents: pesos(4_500),
      fixedCents: pesos(4_050),
    })
    expect([amount('none'), amount('share'), amount('all')]).toEqual([
      pesos(27_000),
      pesos(24_300),
      pesos(22_950),
    ])
  })

  it('todo junto y partes iguales piden lo mismo de siempre y se llevan el descuento solos', () => {
    const { bill, groups } = table40()
    const all = portionOf({ kind: 'all' }, bill, groups)
    expect(all).toMatchObject({ amountCents: pesos(784_000), tableOffCents: pesos(36_000) })
    expect(methodPrices(bill, all.amountCents, shareOf(all))).toMatchObject({
      cash: pesos(784_000),
      qr: pesos(874_000),
    })
    const quarter = portionOf({ kind: 'equal', parts: 4 }, bill, groups)
    expect(quarter).toMatchObject({ amountCents: pesos(196_000), tableOffCents: pesos(9_000) })
    expect(methodPrices(bill, quarter.amountCents, shareOf(quarter))).toMatchObject({
      cash: pesos(196_000),
      qr: pesos(218_500),
    })
    // No se eligen: lo que falta ya lo tiene restado.
    for (const split of [{ kind: 'all' } as const, { kind: 'equal', parts: 4 } as const]) {
      expect(portionOf(split, bill, groups, NO_DEPOSIT, 'all')).toEqual(
        portionOf(split, bill, groups),
      )
    }
  })

  it('un monto suelto no se lleva el descuento, salvo que sea el último', () => {
    const { bill, groups } = table40()
    expect(portionOf({ kind: 'amount', cents: pesos(30_000) }, bill, groups)).toMatchObject({
      amountCents: pesos(30_000),
      tableOffCents: 0,
    })
    expect(portionOf({ kind: 'amount', cents: pesos(784_000) }, bill, groups)).toMatchObject({
      closes: true,
      tableOffCents: pesos(36_000),
    })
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
  const OFF: TableOffPick[] = ['none', 'none', 'share', 'all']

  it.each(
    Array.from({ length: 120 }, (_, i) => i + 1),
  )('noche %i: cada uno paga lo suyo', (seed) => {
    const roll = dice(seed)
    const payments: Payment[] = []
    for (let step = 0; step < 80; step++) {
      const table = table40(payments)
      if (table.bill.bill.remaining_cents === 0) break
      const open = table.groups.filter((group) => group.freeUnits > 0)
      const group = open[roll(open.length)]
      if (!group) throw new Error('falta plata y no queda ningún producto sin cobrar')
      const units = 1 + roll(Math.min(5, group.freeUnits))
      const method = METHODS[roll(METHODS.length)] ?? 'cash'
      const off = OFF[roll(OFF.length)] ?? 'none'
      const sena: DepositPick =
        roll(4) === 0 && depositState(table.bill).leftCents > 0
          ? { kind: 'pool', cents: pesos(1_000) }
          : NO_DEPOSIT
      const split: Split = { kind: 'items', chosen: { [group.key]: units } }
      const portion = portionOf(split, table.bill, table.groups, sena, off)
      const paid = charge(table, split, method, off, sena)
      expect(paid.amount_cents).toBeGreaterThan(0)
      if (!portion.closes) {
        // Su precio con su medio, menos lo que se llevó de los vales. Ni un peso de otro.
        const item = ITEMS_40.find((each) => each.name === group.name)
        const price = method === 'cash' ? (item?.promo ?? item?.price ?? 0) : (item?.price ?? 0)
        expect(paid.amount_cents).toBe(
          pesos(price * units) - portion.tableOffCents - portion.depositCents,
        )
      }
      payments.push(paid)
    }
    const end: Bill = table40(payments).bill
    expect(end.bill).toMatchObject({ remaining_cents: 0, overpaid_cents: 0 })
    const sum = (of: (each: Payment) => number) => payments.reduce((s, each) => s + of(each), 0)
    // El descuento y la seña se usaron enteros, una sola vez.
    expect(sum((each) => each.discount_cents ?? 0)).toBe(pesos(36_000))
    expect(sum((each) => each.deposit_cents ?? 0)).toBe(pesos(40_000))
    const lost = sum((each) => (each.promo_lost ?? []).reduce((s, x) => s + x.c, 0))
    expect(sum((each) => each.amount_cents)).toBe(pesos(784_000) + lost)
  })
})
