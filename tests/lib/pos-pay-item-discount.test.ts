import { describe, expect, it } from 'vitest'
import {
  byProductValue,
  computeBill,
  itemDiscountCents,
  itemDiscountsCents,
  itemRuleCents,
} from '@/lib/pos/cash/bill'
import { approvalTitle } from '@/lib/pos/pay/approvals'
import {
  discountsWithItems,
  discountTitle,
  groupDiscount,
  groupLineIds,
  hasItemDiscount,
  itemDiscountLabel,
  itemDiscountPreview,
  itemScopeLabel,
  lineCategories,
} from '@/lib/pos/pay/item-discount'
import { groupLines } from '@/lib/pos/pay/lines'
import { twoForOne } from '@/lib/pos/pay/two-for-one'
import { line as billLine } from './pos-pay-fixtures'

const NO_PAYMENTS: never[] = []
/** `quantity` unidades de ese producto, a ese precio cada una. */
const line = (id: string, quantity: number, pesos: number) => ({
  id,
  quantity,
  line_total_cents: quantity * pesos * 100,
})

describe('computeBill con descuentos por producto (01/12/2026)', () => {
  // La mesa de Simon: 2 Bacon TRIPLE y 2 Clásica DOBLE, cada una con su 2x1.
  const lines = [
    line('triple', 2, 17_500),
    line('clasica', 2, 16_500),
    line('coca', 1, 11_000),
    line('tonic', 1, 9_000),
  ]

  it('los de productos distintos se suman', () => {
    const bill = computeBill({
      subtotalCents: 8_800_000,
      lines,
      discounts: [
        { kind: 'amount', value: 1_750_000, item_ids: ['triple'], item_bp: null },
        { kind: 'amount', value: 1_650_000, item_ids: ['clasica'], item_bp: null },
      ],
      depositAvailableCents: 0,
      payments: NO_PAYMENTS,
    })
    expect(bill.discount_cents).toBe(3_400_000)
    expect(bill.due_cents).toBe(5_400_000)
  })

  it('el de la mesa va sobre lo que queda después de los de producto', () => {
    const bill = computeBill({
      subtotalCents: 3_690_000,
      lines: [line('bacon', 2, 16_500), line('coca', 1, 3_900)],
      discounts: [
        { kind: 'amount', value: 1_650_000, item_ids: ['bacon'], item_bp: null },
        { kind: 'percent', value: 1_000 },
      ],
      depositAvailableCents: 0,
      payments: NO_PAYMENTS,
    })
    // 2x1: 16.500; queda 20.400; el 10 % de la mesa: 2.040.
    expect(bill.discount_cents).toBe(1_650_000 + 204_000)
    expect(bill.due_cents).toBe(1_836_000)
  })

  it('sin descuentos de producto, todo sigue igual que antes', () => {
    const bill = computeBill({
      subtotalCents: 4_690_000,
      discounts: [{ kind: 'percent', value: 2_000 }],
      depositAvailableCents: 0,
      payments: NO_PAYMENTS,
    })
    expect(bill.discount_cents).toBe(938_000)
  })
})

describe('lo que baja un descuento, por su regla', () => {
  it('2x1 de productos distintos: de la más cara a la más barata, una de cada dos', () => {
    const lines = [
      line('porte', 2, 16_500),
      line('baconT', 1, 17_500),
      line('baconD', 1, 16_500),
      line('cheese', 1, 15_500),
    ]
    // 17.500 · 16.500 · 16.500 · 16.500 · 15.500: van gratis la 2.ª y la 4.ª (el ensayo de la base dio lo mismo).
    expect(itemRuleCents(lines, null)).toBe(3_300_000)
    expect(itemRuleCents(lines.slice(0, 1).concat(lines.slice(2)), null)).toBe(3_200_000)
    expect(itemRuleCents([line('x', 1, 15_000), line('y', 1, 12_000)], null)).toBe(1_200_000)
  })

  it('porcentaje de varios: sobre la suma, redondeado al peso', () => {
    expect(itemRuleCents([line('a', 4, 4_600), line('b', 2, 16_500)], 2_000)).toBe(1_028_000)
    expect(itemRuleCents([line('a', 1, 3_333)], 1_250)).toBe(41_700)
  })

  it('una sola unidad no tiene 2x1, y sin renglones no hay nada que bajar', () => {
    expect(itemRuleCents([line('a', 1, 16_500)], null)).toBe(0)
    expect(itemRuleCents([], 2_000)).toBe(0)
  })

  it('si dan de baja una de las dos del 2x1, la otra no queda gratis', () => {
    const promo = { kind: 'amount' as const, value: 1_650_000, item_ids: ['a', 'b'], item_bp: null }
    expect(itemDiscountCents([line('a', 1, 16_500), line('b', 1, 16_500)], promo)).toBe(1_650_000)
    expect(itemDiscountCents([line('a', 1, 16_500)], promo)).toBe(0)
  })

  it('el porcentaje sigue a lo que queda, y nunca baja más de lo que se puso', () => {
    const promo = { kind: 'amount' as const, value: 660_000, item_ids: ['a', 'b'], item_bp: 2_000 }
    expect(itemDiscountsCents([line('a', 1, 16_500), line('b', 1, 16_500)], [promo])).toBe(660_000)
    expect(itemDiscountsCents([line('a', 1, 16_500)], [promo])).toBe(330_000)
    expect(itemDiscountCents([line('a', 1, 16_500)], { ...promo, value: 100_000 })).toBe(100_000)
    expect(itemDiscountsCents([line('c', 1, 10_000)], [promo])).toBe(0)
  })

  it('lo que dice «Gratis» suma lo mismo que el descuento', () => {
    const groups = groupLines([
      billLine('Bacon burger TRIPLE', 1, 17_500),
      billLine('Porte american burger', 2, 16_500),
      billLine('Chesse burger DOBLE', 3, 15_500),
    ])
    const free = twoForOne(groups)
    expect(free.cents).toBe(itemDiscountPreview(groups, { rule: '2x1' }))
    expect(free.free.map((item) => `${item.quantity} ${item.name}`)).toEqual([
      '1 Porte american burger',
      '2 Chesse burger DOBLE',
    ])
  })
})

describe('byProductValue: cada producto lleva su descuento', () => {
  const lines = [
    { id: 'bacon', quantity: 2, line_total_cents: 3_300_000, paid_units: 0 },
    { id: 'coca', quantity: 1, line_total_cents: 390_000, paid_units: 0 },
  ]
  const discounts = [
    { kind: 'amount' as const, value: 1_650_000, item_ids: ['bacon'], item_bp: null },
  ]
  const bill = {
    subtotal_cents: 3_690_000,
    due_cents: 2_040_000,
    deposit_cents: 0,
    remaining_cents: 2_040_000,
  }

  it('la gaseosa paga la gaseosa, sin llevarse parte del 2x1', () => {
    expect(byProductValue(lines, [{ lineId: 'coca', units: 1 }], bill, discounts)).toBe(390_000)
  })

  it('una de las dos hamburguesas paga la mitad de lo que quedó de las dos', () => {
    expect(byProductValue(lines, [{ lineId: 'bacon', units: 1 }], bill, discounts)).toBe(825_000)
  })

  it('sin descuentos de producto, como siempre', () => {
    expect(
      byProductValue(lines, [{ lineId: 'coca', units: 1 }], {
        subtotal_cents: 3_690_000,
        due_cents: 3_690_000,
        deposit_cents: 0,
        remaining_cents: 3_690_000,
      }),
    ).toBe(390_000)
  })
})

describe('cómo quedan los descuentos al poner otro', () => {
  const lines = [
    line('moca', 4, 4_600),
    line('porte', 2, 16_500),
    line('baconT', 1, 17_500),
    line('cheese', 1, 15_500),
  ]
  const all = {
    kind: 'amount' as const,
    value: 1_688_000,
    item_ids: ['moca', 'porte', 'baconT', 'cheese'],
    item_bp: 2_000,
  }
  const table = { kind: 'percent' as const, value: 1_000 }

  it('los productos que compartían descuento conservan el suyo', () => {
    const after = discountsWithItems(lines, [all, table], ['porte', 'baconT', 'cheese'], {
      rule: '2x1',
    })
    // El 20 % queda en las mocas; el 2x1 va a las hamburguesas; el de la mesa no se toca.
    expect(after).toEqual([
      { kind: 'amount', value: 368_000, item_ids: ['moca'], item_bp: 2_000 },
      table,
      {
        kind: 'amount',
        value: 1_650_000 + 1_550_000,
        item_ids: ['porte', 'baconT', 'cheese'],
        item_bp: null,
      },
    ])
  })

  it('un 2x1 que se queda con una sola se va; el de los mismos productos se reemplaza', () => {
    const pair = {
      kind: 'amount' as const,
      value: 1_550_000,
      item_ids: ['baconT', 'cheese'],
      item_bp: null,
    }
    expect(discountsWithItems(lines, [pair], ['baconT'], { rule: 'percent', percent: 50 })).toEqual(
      [{ kind: 'amount', value: 875_000, item_ids: ['baconT'], item_bp: 5_000 }],
    )
    expect(
      discountsWithItems(lines, [pair], ['baconT', 'cheese'], { rule: 'percent', percent: 10 }),
    ).toEqual([{ kind: 'amount', value: 330_000, item_ids: ['baconT', 'cheese'], item_bp: 1_000 }])
  })

  it('reconoce el que ya está puesto, con los productos en cualquier orden', () => {
    const pair = { item_ids: ['cheese', 'baconT'], item_bp: null }
    expect(hasItemDiscount([pair], ['baconT', 'cheese'], { rule: '2x1' })).toBe(true)
    expect(hasItemDiscount([pair], ['baconT'], { rule: '2x1' })).toBe(false)
    expect(hasItemDiscount([pair], ['baconT', 'cheese'], { rule: 'percent', percent: 50 })).toBe(
      false,
    )
    expect(hasItemDiscount([{ item_ids: null, item_bp: null }], [], { rule: '2x1' })).toBe(false)
  })
})

describe('a qué va: productos y grupos de la carta', () => {
  const burgers = { category_id: 'c-burgers', category: 'Hamburguesas' }
  const drinks = { category_id: 'c-tragos', category: 'Tragos HUB!' }
  const bacon = billLine('Bacon burger TRIPLE', 1, 17_500, burgers)
  const cheese = billLine('Chesse burger DOBLE', 1, 15_500, burgers)
  const bacon2 = billLine('Bacon burger TRIPLE', 1, 17_500, burgers)
  const gin = billLine('Gin tonic', 2, 9_000, drinks)
  const extra = billLine('Descorche', 1, 5_000)
  const lines = [bacon, gin, cheese, bacon2, extra]

  it('junta los productos de cada grupo, sin los que ya se cobraron ni los que no tienen', () => {
    const categories = lineCategories(groupLines(lines))
    expect(categories.map((c) => [c.name, c.groups.map((g) => g.name), c.totalCents])).toEqual([
      ['Hamburguesas', ['Bacon burger TRIPLE', 'Chesse burger DOBLE'], 5_050_000],
      ['Tragos HUB!', ['Gin tonic'], 1_800_000],
    ])
    const paid = groupLines([{ ...gin, paid_units: 2 }, cheese])
    expect(lineCategories(paid).map((c) => c.name)).toEqual(['Hamburguesas'])
    expect(groupLineIds(categories[0]?.groups ?? []).sort()).toEqual(
      [bacon.id, bacon2.id, cheese.id].sort(),
    )
  })

  it('el grupo entero se lee con su nombre; una parte, con los productos', () => {
    expect(itemScopeLabel([bacon.id, cheese.id, bacon2.id], lines)).toBe('Hamburguesas')
    // De las dos Bacon, una: se dice cuántas (05/12/2026), para que se sepa cuál de las iguales lo tiene.
    expect(itemScopeLabel([bacon.id, cheese.id], lines)).toBe(
      '1 Bacon burger TRIPLE y Chesse burger DOBLE',
    )
    // Un grupo con un solo producto se lee con el producto.
    expect(itemScopeLabel([gin.id], lines)).toBe('Gin tonic')
    expect(itemScopeLabel([bacon.id, cheese.id, bacon2.id, gin.id, extra.id], lines)).toBe(
      'Hamburguesas, Gin tonic y Descorche',
    )
  })

  it('muchos productos sueltos se cuentan', () => {
    const many = ['Papas', 'Nachos', 'Rabas', 'Nuggets'].map((name) => billLine(name, 1, 10_000))
    expect(
      itemScopeLabel(
        many.map((l) => l.id),
        many,
      ),
    ).toBe('Papas, Nachos y 2 más')
  })

  it('el título en la cuenta', () => {
    expect(itemDiscountLabel({ item_bp: null })).toBe('2x1')
    expect(itemDiscountLabel({ item_bp: 5_000 })).toBe('50 %')
    expect(
      discountTitle(
        { kind: 'amount', value: 1, item_ids: [bacon.id, bacon2.id], item_bp: null },
        lines,
      ),
    ).toBe('Descuento 2x1 · Bacon burger TRIPLE')
    expect(
      discountTitle(
        { kind: 'amount', value: 1, item_ids: [bacon.id, cheese.id, bacon2.id], item_bp: 2_000 },
        lines,
      ),
    ).toBe('Descuento 20 % · Hamburguesas')
    expect(discountTitle({ kind: 'percent', value: 1_000, item_ids: null }, lines)).toBe(
      'Descuento 10 %',
    )
    expect(discountTitle({ kind: 'amount', value: 500_000 }, lines)).toBe('Descuento')
  })

  it('encuentra el que ya tiene ese producto, no el de la mesa ni el de otro', () => {
    const group = groupLines(lines)[0]
    if (!group) throw new Error('sin grupo')
    const onTable = { id: 't', item_ids: null }
    const onOther = { id: 'o', item_ids: [gin.id] }
    const onThis = { id: 'm', item_ids: [gin.id, bacon2.id] }
    expect(groupDiscount([onTable, onOther, onThis], group)).toBe(onThis)
    expect(groupDiscount([onTable, onOther], group)).toBeNull()
  })

  it('el pedido de OK dice a qué productos va', () => {
    expect(
      approvalTitle({
        kind: 'discount',
        summary: '2x1 · Promo 2x1 · 1 × Bacon burger TRIPLE, 1 × Chesse burger DOBLE',
        payload: {
          kind: 'amount',
          value: 1_550_000,
          reason: 'Promo 2x1',
          item_ids: [bacon.id, cheese.id],
          item_bp: null,
          items: '1 × Bacon burger TRIPLE, 1 × Chesse burger DOBLE',
        },
      }),
    ).toBe('Descuento 2x1 · 1 × Bacon burger TRIPLE, 1 × Chesse burger DOBLE')
  })
})
