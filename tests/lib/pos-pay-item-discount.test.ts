import { describe, expect, it } from 'vitest'
import { byProductAmount, computeBill, itemDiscountsCents } from '@/lib/pos/cash/bill'
import { approvalTitle } from '@/lib/pos/pay/approvals'
import {
  discountTitle,
  groupDiscount,
  itemDiscountLabel,
  itemDiscountPreview,
} from '@/lib/pos/pay/item-discount'

const NO_PAYMENTS: never[] = []
const line = (id: string, pesos: number) => ({ id, line_total_cents: pesos * 100 })

describe('computeBill con descuentos por producto (01/12/2026)', () => {
  // La mesa de Simon: 2 Bacon TRIPLE y 2 Clásica DOBLE, cada una con su 2x1.
  const lines = [
    line('triple', 35_000),
    line('clasica', 33_000),
    line('coca', 11_000),
    line('tonic', 9_000),
  ]

  it('los de productos distintos se suman', () => {
    const bill = computeBill({
      subtotalCents: 8_800_000,
      lines,
      discounts: [
        { kind: 'amount', value: 1_750_000, item_ids: ['triple'] },
        { kind: 'amount', value: 1_650_000, item_ids: ['clasica'] },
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
      lines: [line('bacon', 33_000), line('coca', 3_900)],
      discounts: [
        { kind: 'amount', value: 1_650_000, item_ids: ['bacon'] },
        { kind: 'percent', value: 1_000 },
      ],
      depositAvailableCents: 0,
      payments: NO_PAYMENTS,
    })
    // 2x1: 16.500; queda 20.400; el 10 % de la mesa: 2.040.
    expect(bill.discount_cents).toBe(1_650_000 + 204_000)
    expect(bill.due_cents).toBe(1_836_000)
  })

  it('nunca baja más de lo que hoy suman sus renglones (si se dio de baja uno)', () => {
    // El 2x1 era de 2 renglones; uno ya no está en la cuenta.
    expect(
      itemDiscountsCents(
        [line('a', 16_500)],
        [{ kind: 'amount', value: 3_000_000, item_ids: ['a', 'b'] }],
      ),
    ).toBe(1_650_000)
    expect(
      itemDiscountsCents(
        [line('c', 10_000)],
        [{ kind: 'amount', value: 500_000, item_ids: ['x'] }],
      ),
    ).toBe(0)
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

describe('byProductAmount: cada producto lleva su descuento', () => {
  const lines = [
    { id: 'bacon', quantity: 2, line_total_cents: 3_300_000, paid_units: 0 },
    { id: 'coca', quantity: 1, line_total_cents: 390_000, paid_units: 0 },
  ]
  const discounts = [{ kind: 'amount' as const, value: 1_650_000, item_ids: ['bacon'] }]
  const bill = { subtotal_cents: 3_690_000, due_cents: 2_040_000, remaining_cents: 2_040_000 }

  it('la gaseosa paga la gaseosa, sin llevarse parte del 2x1', () => {
    expect(byProductAmount(lines, [{ lineId: 'coca', units: 1 }], bill, discounts)).toBe(390_000)
  })

  it('una de las dos hamburguesas paga la mitad de lo que quedó de las dos', () => {
    expect(byProductAmount(lines, [{ lineId: 'bacon', units: 1 }], bill, discounts)).toBe(825_000)
  })

  it('sin descuentos de producto, como siempre', () => {
    expect(
      byProductAmount(lines, [{ lineId: 'coca', units: 1 }], {
        subtotal_cents: 3_690_000,
        due_cents: 3_690_000,
        remaining_cents: 3_690_000,
      }),
    ).toBe(390_000)
  })
})

describe('el descuento de un producto en la hoja', () => {
  const group = {
    name: 'Bacon burger TRIPLE',
    quantity: 3,
    unitCents: 1_750_000,
    totalCents: 5_250_000,
    lines: [{ id: 'l1' }, { id: 'l2' }],
  }

  it('2x1: una de cada dos, y con 3 solo una', () => {
    expect(itemDiscountPreview(group, { rule: '2x1' })).toBe(1_750_000)
    expect(
      itemDiscountPreview({ ...group, quantity: 2, totalCents: 3_500_000 }, { rule: '2x1' }),
    ).toBe(1_750_000)
  })

  it('porcentaje redondeado al peso, como la base', () => {
    expect(itemDiscountPreview(group, { rule: 'percent', percent: 50 })).toBe(2_625_000)
    expect(itemDiscountPreview(group, { rule: 'percent', percent: 12.5 })).toBe(656_300)
  })

  it('encuentra el que ya tiene ese producto, no el de la mesa ni el de otro', () => {
    const table = { id: 't', item_ids: null }
    const other = { id: 'o', item_ids: ['zz'] }
    const mine = { id: 'm', item_ids: ['l2'] }
    expect(groupDiscount([table, other, mine], group)).toBe(mine)
    expect(groupDiscount([table, other], group)).toBeNull()
  })

  it('se lee con el producto', () => {
    const lines = [
      { id: 'l1', name: 'Bacon burger TRIPLE' },
      { id: 'l2', name: 'Bacon burger TRIPLE' },
    ]
    expect(itemDiscountLabel({ item_bp: null })).toBe('2x1')
    expect(itemDiscountLabel({ item_bp: 5_000 })).toBe('50 %')
    expect(
      discountTitle({ kind: 'amount', value: 1, item_ids: ['l1', 'l2'], item_bp: null }, lines),
    ).toBe('Descuento 2x1 · Bacon burger TRIPLE')
    expect(discountTitle({ kind: 'percent', value: 1_000, item_ids: null }, lines)).toBe(
      'Descuento 10 %',
    )
    expect(discountTitle({ kind: 'amount', value: 500_000 }, lines)).toBe('Descuento')
  })

  it('el pedido de OK dice a qué producto va', () => {
    expect(
      approvalTitle({
        kind: 'discount',
        summary: '2x1 · Promo 2x1 · 2 × Bacon burger TRIPLE',
        payload: {
          kind: 'amount',
          value: 1_750_000,
          reason: 'Promo 2x1',
          item_ids: ['l1'],
          item_bp: null,
          items: '2 × Bacon burger TRIPLE',
        },
      }),
    ).toBe('Descuento 2x1 · 2 × Bacon burger TRIPLE')
  })
})
