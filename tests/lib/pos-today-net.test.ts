// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { type BillDiscountLike, computeBill } from '@/lib/pos/cash/bill'
import {
  type NetDiscount,
  type NetLine,
  netOfDiscounts,
  openDiscountCents,
  shareOut,
} from '@/lib/pos/today/net'

/**
 * Lo comandado sin los descuentos (28/12/2026: «descontar los descuentos pero no las señas»), renglón por renglón. El de
 * una cuenta cerrada es el que quedó escrito; el de una mesa abierta, el mismo que calcula la base.
 */

const line = (id: string, totalCents: number, over: Partial<NetLine> = {}): NetLine => ({
  id,
  sessionId: 's1',
  quantity: 1,
  totalCents,
  cancelled: false,
  ...over,
})
const off = (over: Partial<NetDiscount>): NetDiscount => ({
  sessionId: 's1',
  kind: 'percent',
  value: 1000,
  itemIds: null,
  itemBp: null,
  promo: null,
  lostCents: 0,
  ...over,
})
const run = (
  lines: NetLine[],
  discounts: NetDiscount[] = [],
  closed: Record<string, [subtotal: number, discount: number]> = {},
  openTotals: Record<string, number> = {},
  otherDays: NetLine[] = [],
) => {
  const out = netOfDiscounts({
    lines,
    otherDays,
    discounts,
    closed: new Map(
      Object.entries(closed).map(([id, [subtotalCents, discountCents]]) => [
        id,
        { subtotalCents, discountCents },
      ]),
    ),
    openTotals: new Map(Object.entries(openTotals)),
  })
  return { net: out.lines.map((row) => row.netCents), open: Object.fromEntries(out.openDiscounts) }
}
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0)

/** Un azar que siempre es el mismo. */
function dice(seed: number) {
  let state = seed
  return (max: number) => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648
    return state % max
  }
}

describe('repartir un monto', () => {
  it('suma exacto, en pesos enteros, y a nadie le toca más de lo que vale', () => {
    expect(shareOut(100_000, [100_000, 100_000, 100_000])).toEqual([33_300, 33_400, 33_300])
    expect(shareOut(500, [300, 200])).toEqual([300, 200])
    expect(shareOut(900, [300, 200])).toEqual([300, 200])
    expect(shareOut(0, [300, 200])).toEqual([0, 0])
    expect(shareOut(100, [])).toEqual([])
    expect(shareOut(1_000, [0, 5_000, 0])).toEqual([0, 1_000, 0])
  })

  it('con centavos sueltos, reparte centavos', () => {
    const parts = shareOut(1_001, [1_000, 1_000, 1_000])
    expect(sum(parts)).toBe(1_001)
    expect(Math.max(...parts) - Math.min(...parts)).toBeLessThanOrEqual(1)
  })

  it('con montos al azar', () => {
    const roll = dice(7)
    for (let i = 0; i < 500; i++) {
      const weights = Array.from({ length: 1 + roll(12) }, () => roll(4_000_000))
      const total = roll(sum(weights) + 2)
      const parts = shareOut(total, weights)
      expect(sum(parts)).toBe(Math.min(total, sum(weights)))
      parts.forEach((part, index) => {
        expect(part).toBeGreaterThanOrEqual(0)
        expect(part).toBeLessThanOrEqual(weights[index] as number)
      })
    }
  })
})

describe('una mesa abierta', () => {
  it('sin descuentos queda a precio de carta', () => {
    expect(run([line('a', 1_000_000), line('b', 500_000)])).toEqual({
      net: [1_000_000, 500_000],
      open: { s1: 0 },
    })
  })

  it('un porcentaje a toda la mesa baja parejo cada renglón', () => {
    expect(run([line('a', 1_000_000), line('b', 500_000)], [off({ value: 1000 })])).toEqual({
      net: [900_000, 450_000],
      open: { s1: 150_000 },
    })
  })

  it('un monto fijo se reparte según lo que vale cada cosa, y nunca pasa de lo consumido', () => {
    const lines = [line('a', 3_000_000), line('b', 1_000_000)]
    expect(run(lines, [off({ kind: 'amount', value: 400_000 })]).net).toEqual([2_700_000, 900_000])
    expect(run(lines, [off({ kind: 'amount', value: 9_000_000 })])).toEqual({
      net: [0, 0],
      open: { s1: 4_000_000 },
    })
  })

  it('el 2x1 de las hamburguesas baja solo las hamburguesas; el de la mesa va sobre lo que queda', () => {
    const lines = [line('burger', 3_500_000, { quantity: 2 }), line('coca', 500_000)]
    const twoForOne = off({ kind: 'amount', value: 1_750_000, itemIds: ['burger'] })
    expect(run(lines, [twoForOne]).net).toEqual([1_750_000, 500_000])
    // 10 % sobre los $ 22.500 que quedan.
    expect(run(lines, [twoForOne, off({ value: 1000 })])).toEqual({
      net: [1_575_000, 450_000],
      open: { s1: 1_975_000 },
    })
  })

  it('un porcentaje a unos productos, con uno dado de baja', () => {
    const lines = [
      line('a', 1_000_000),
      line('b', 1_000_000, { cancelled: true }),
      line('c', 600_000),
    ]
    const half = off({ kind: 'amount', value: 1_000_000, itemIds: ['a', 'b'], itemBp: 5000 })
    expect(run(lines, [half])).toEqual({ net: [500_000, 0, 600_000], open: { s1: 500_000 } })
  })

  it('una promo baja su monto, menos lo que se perdió por pagar con otro medio', () => {
    const lines = [line('a', 1_500_000), line('b', 700_000)]
    const promo = off({
      kind: 'amount',
      value: 400_000,
      itemIds: ['a'],
      promo: { lines: null },
      lostCents: 100_000,
    })
    expect(run(lines, [promo]).net).toEqual([1_200_000, 700_000])
    expect(run(lines, [{ ...promo, lostCents: 400_000 }]).net).toEqual([1_500_000, 700_000])
  })

  it('un combo al que le dieron de baja una parte queda a precio normal', () => {
    const combo = off({
      kind: 'amount',
      value: 300_000,
      itemIds: ['a', 'b'],
      promo: { lines: 2 },
    })
    expect(run([line('a', 1_000_000), line('b', 500_000)], [combo]).net).toEqual([800_000, 400_000])
    expect(
      run([line('a', 1_000_000), line('b', 500_000, { cancelled: true })], [combo]).net,
    ).toEqual([1_000_000, 0])
  })

  it('si viene de otro día, a lo de hoy le toca su parte', () => {
    // La mesa consumió $ 30.000 y acá se ven $ 10.000: del 10 % ($ 3.000), $ 1.000.
    expect(run([line('a', 1_000_000)], [off({})], {}, { s1: 3_000_000 })).toEqual({
      net: [900_000],
      open: { s1: 300_000 },
    })
  })

  it('una abierta que hoy no pidió nada también dice cuánto baja', () => {
    expect(run([], [off({})], {}, { s1: 2_000_000 })).toEqual({ net: [], open: { s1: 200_000 } })
  })

  it('cada mesa con lo suyo', () => {
    const lines = [line('a', 1_000_000), line('b', 1_000_000, { sessionId: 's2' })]
    expect(run(lines, [off({ sessionId: 's2', value: 5000 })])).toEqual({
      net: [1_000_000, 500_000],
      open: { s1: 0, s2: 500_000 },
    })
  })

  it('da lo mismo que la cuenta que ve el cajero antes de cobrar', () => {
    const roll = dice(28)
    for (let i = 0; i < 400; i++) {
      const lines = Array.from({ length: 1 + roll(8) }, (_, index) => {
        const quantity = 1 + roll(4)
        return line(`l${index}`, quantity * (1 + roll(300)) * 10_000, { quantity })
      })
      const discounts: NetDiscount[] = []
      const same: BillDiscountLike[] = []
      for (let d = roll(4); d > 0; d--) {
        const picked = lines.filter(() => roll(2) === 0).map((row) => row.id)
        const onItems = picked.length > 0 && roll(2) === 0
        const kind = onItems || roll(2) === 0 ? 'amount' : 'percent'
        const value = kind === 'percent' ? (1 + roll(100)) * 100 : (1 + roll(500)) * 10_000
        const bp = onItems && roll(2) === 0 ? (1 + roll(100)) * 100 : null
        discounts.push(off({ kind, value, itemIds: onItems ? picked : null, itemBp: bp }))
        same.push({ kind, value, item_ids: onItems ? picked : null, item_bp: bp })
      }
      const subtotalCents = sum(lines.map((row) => row.totalCents))
      const bill = computeBill({
        subtotalCents,
        discounts: same,
        lines: lines.map((row) => ({
          id: row.id,
          quantity: row.quantity,
          line_total_cents: row.totalCents,
        })),
        depositAvailableCents: 0,
        payments: [],
      })
      expect(openDiscountCents(subtotalCents, lines, discounts)).toBe(bill.discount_cents)
      const { net } = run(lines, discounts)
      expect(sum(net)).toBe(subtotalCents - bill.discount_cents)
      net.forEach((cents, index) => {
        expect(cents).toBeGreaterThanOrEqual(0)
        expect(cents).toBeLessThanOrEqual((lines[index] as NetLine).totalCents)
      })
    }
  })
})

describe('una mesa abierta que viene de otro día', () => {
  const today = [line('hoy', 1_000_000)]
  const before = [line('ayer', 3_000_000)]

  it('su porcentaje sale de la mesa entera, y de hoy solo se devuelve lo de hoy', () => {
    expect(run(today, [off({ value: 1000 })], {}, { s1: 4_000_000 }, before)).toEqual({
      net: [900_000],
      open: { s1: 400_000 },
    })
  })

  it('el descuento de un producto de ayer no baja lo de hoy', () => {
    const promo = off({
      kind: 'amount',
      value: 500_000,
      itemIds: ['ayer'],
      promo: { lines: null },
    })
    expect(run(today, [promo], {}, { s1: 4_000_000 }, before)).toEqual({
      net: [1_000_000],
      open: { s1: 500_000 },
    })
    // Con un 10 % a la mesa encima: va sobre lo que queda ($ 35.000), y a lo de hoy le toca su parte.
    expect(run(today, [promo, off({ value: 1000 })], {}, { s1: 4_000_000 }, before)).toEqual({
      net: [900_000],
      open: { s1: 850_000 },
    })
  })

  it('si hoy no pidió nada, igual se sabe cuánto baja', () => {
    expect(run([], [off({ value: 1000 })], {}, { s1: 3_000_000 }, before)).toEqual({
      net: [],
      open: { s1: 300_000 },
    })
  })

  it('un renglón dado de baja otro día no cuenta', () => {
    const cancelled = line('baja', 2_000_000, { cancelled: true })
    expect(
      run(today, [off({ value: 1000 })], {}, { s1: 4_000_000 }, [...before, cancelled]),
    ).toEqual({ net: [900_000], open: { s1: 400_000 } })
  })
})

describe('una cuenta cerrada', () => {
  it('manda el descuento que quedó escrito, aunque no se lea de qué fue', () => {
    expect(
      run([line('a', 1_000_000), line('b', 500_000)], [], { s1: [1_500_000, 300_000] }),
    ).toEqual({ net: [800_000, 400_000], open: {} })
  })

  it('lo de cada producto va a ese producto y el resto, parejo', () => {
    const lines = [line('pizza', 1_500_000), line('trago', 500_000)]
    const promo = off({
      kind: 'amount',
      value: 500_000,
      itemIds: ['pizza'],
      promo: { lines: null },
    })
    // $ 5.000 de la promo de la pizza y $ 1.500 más de toda la mesa.
    expect(run(lines, [promo], { s1: [2_000_000, 650_000] }).net).toEqual([900_000, 450_000])
  })

  it('una invitación queda en cero', () => {
    expect(run([line('a', 1_000_000)], [], { s1: [1_000_000, 1_000_000] }).net).toEqual([0])
  })

  it('una que cruzó las 5 reparte el descuento entre los dos días', () => {
    expect(run([line('a', 1_000_000)], [], { s1: [4_000_000, 400_000] }).net).toEqual([900_000])
  })
})
