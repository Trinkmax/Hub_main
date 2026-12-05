import { describe, expect, it } from 'vitest'
import { computeBill } from '@/lib/pos/cash/bill'
import {
  discountsWithItems,
  itemDiscountPreview,
  selectUnits,
  splitBlock,
} from '@/lib/pos/pay/item-discount'
import { groupLines } from '@/lib/pos/pay/lines'
import { discount, line, pesos } from './pos-pay-fixtures'

/**
 * El descuento a unas unidades de un producto repetido (HUB, 05/12/2026): «no te permite aplicarle un descuento a solo 1
 * producto, sino que se lo aplica a la totalidad de productos repetidos».
 */
describe('elegir unas unidades', () => {
  it('1 de 4 hamburguesas: ese renglón se parte, y viaja una unidad', () => {
    const bacon = line('Bacon burger TRIPLE', 4, 17_500)
    const mojito = line('Mojito', 1, 9_000)
    const [group] = groupLines([bacon])
    if (!group) throw new Error('falta la hamburguesa')
    const selection = selectUnits([bacon, mojito], [{ group, units: 1 }])
    expect(selection.partial).toBe(true)
    expect(selection.unitIds).toEqual([bacon.id])
    expect(selection.groups.map((each) => `${each.quantity} ${each.name}`)).toEqual([
      '1 Bacon burger TRIPLE',
    ])
    expect(selection.lines.map((each) => [each.quantity, each.line_total_cents])).toEqual([
      [3, pesos(52_500)],
      [1, pesos(17_500)],
      [1, pesos(9_000)],
    ])
    // 10 % a una: baja 1.750, no 7.000.
    expect(itemDiscountPreview(selection.groups, { rule: 'percent', percent: 10 })).toBe(
      pesos(1_750),
    )
  })

  it('todas: renglones enteros, como siempre (no viaja por unidades)', () => {
    const bacon = line('Bacon burger TRIPLE', 4, 17_500)
    const [group] = groupLines([bacon])
    if (!group) throw new Error('falta la hamburguesa')
    const selection = selectUnits([bacon], [{ group, units: 4 }])
    expect(selection.partial).toBe(false)
    expect(selection.itemIds).toEqual([bacon.id])
  })

  it('si hay un renglón que entra entero, no se parte nada', () => {
    const three = line('Bacon burger TRIPLE', 3, 17_500)
    const one = line('Bacon burger TRIPLE', 1, 17_500)
    const [group] = groupLines([three, one])
    if (!group) throw new Error('falta la hamburguesa')
    const selection = selectUnits([three, one], [{ group, units: 1 }])
    expect(selection.partial).toBe(false)
    expect(selection.itemIds).toEqual([one.id])
  })

  it('de lo ya cobrado no se toma: lo cobrado se queda en el renglón de origen', () => {
    const bacon = line('Bacon burger TRIPLE', 4, 17_500, { paid_units: 1 })
    const [group] = groupLines([bacon])
    if (!group) throw new Error('falta la hamburguesa')
    const selection = selectUnits([bacon], [{ group, units: 3 }])
    expect(selection.partial).toBe(true)
    expect(selection.unitIds).toEqual([bacon.id, bacon.id, bacon.id])
    expect(selection.lines.map((each) => [each.quantity, each.paid_units])).toEqual([
      [1, 1],
      [3, 0],
    ])
  })

  it('cómo queda la cuenta: el descuento va solo a esa unidad', () => {
    const bacon = line('Bacon burger TRIPLE', 4, 17_500)
    const [group] = groupLines([bacon])
    if (!group) throw new Error('falta la hamburguesa')
    const selection = selectUnits([bacon], [{ group, units: 1 }])
    const discounts = discountsWithItems(selection.lines, [], selection.itemIds, {
      rule: 'percent',
      percent: 10,
    })
    const after = computeBill({
      subtotalCents: pesos(70_000),
      discounts,
      lines: selection.lines,
      depositAvailableCents: 0,
      payments: [],
    })
    expect(after.due_cents).toBe(pesos(68_250))
  })
})

describe('la cuenta separa lo que tiene descuento', () => {
  it('«3 Bacon» y «1 Bacon» con su 10 %, para cobrar cada una por su precio', () => {
    const three = line('Bacon burger TRIPLE', 3, 17_500)
    const one = line('Bacon burger TRIPLE', 1, 17_500)
    const off = discount('amount', pesos(1_750), { item_ids: [one.id], item_bp: 1_000 })
    expect(groupLines([three, one]).map((group) => group.quantity)).toEqual([4])
    expect(groupLines([three, one], [off]).map((group) => group.quantity)).toEqual([3, 1])
  })

  it('una promo del bar no separa: es de todos los iguales', () => {
    const a = line('Bacon burger TRIPLE', 1, 17_500)
    const b = line('Bacon burger TRIPLE', 1, 17_500)
    const promo = discount('amount', pesos(17_500), {
      item_ids: [a.id, b.id],
      item_bp: null,
      promo_rule: { kind: 'nxm', take: 2, bp: 10_000, pays: 'highest' },
    })
    expect(groupLines([a, b], [promo]).map((group) => group.quantity)).toEqual([2])
  })
})

describe('cuándo no se parte', () => {
  it('en una promo del bar o con una baja pedida, el descuento va a todas', () => {
    const bacon = line('Bacon burger TRIPLE', 4, 17_500)
    const [group] = groupLines([bacon])
    if (!group) throw new Error('falta la hamburguesa')
    expect(splitBlock(group, [], new Set())).toBeNull()
    const promo = discount('amount', pesos(35_000), {
      item_ids: [bacon.id],
      promo_rule: { kind: 'nxm', take: 2, bp: 10_000, pays: 'highest' },
      reason: '2x1 en hamburguesas',
    })
    expect(splitBlock(group, [promo], new Set())).toContain('2x1 en hamburguesas')
    expect(splitBlock(group, [], new Set([bacon.id]))).toContain('baja pedida')
  })
})
