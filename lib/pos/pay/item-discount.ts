/**
 * El descuento a un producto de la cuenta — PURO y testeado (`tests/lib/pos-pay-item-discount.test.ts`).
 *
 * Nacho, 01/12/2026, con «2x1 en hamburguesas esta semana» en el Cerro: «que se pueda aplicar descuento por
 * items, en porcentajes, como pasa cuando apretás el botón descuento». El descuento de la mesa es uno solo
 * (28/11/2026) y el 2x1 de las Clásicas reemplazaba al de las Triple: la caja terminaba dando de baja
 * hamburguesas y volviéndolas a cargar.
 *
 * Se toca el producto en la cuenta y se elige 2x1 o un porcentaje. Los de productos distintos se suman; uno
 * nuevo sobre el mismo producto reemplaza al que tenía; el de la mesa va sobre lo que queda. La base lo guarda
 * como un monto sobre esos renglones (`pos_add_item_discount`), que nunca baja más de lo que hoy suman.
 */
import { discountAmount, isItemDiscount, percentToBp } from '@/lib/pos/cash/bill'
import type { BillDiscount, BillLine } from '@/lib/pos/cash/types'
import { bpLabel } from '@/lib/pos/pay/charge'
import type { LineGroup } from '@/lib/pos/pay/lines'
import { twoForOne } from '@/lib/pos/pay/two-for-one'

export type ItemDiscountChoice =
  | { rule: '2x1' }
  | { rule: 'percent'; percent: number; reason: string }

type GroupLike = Pick<LineGroup, 'name' | 'quantity' | 'unitCents' | 'totalCents'>

/** Lo que bajaría ese descuento sobre ese producto: lo mismo que calcula la base al ponerlo. */
export function itemDiscountPreview(
  group: GroupLike,
  choice: { rule: '2x1' } | { rule: 'percent'; percent: number },
): number {
  const cents =
    choice.rule === '2x1'
      ? twoForOne([group]).cents
      : discountAmount(group.totalCents, 'percent', percentToBp(choice.percent))
  return Math.max(0, Math.min(cents, group.totalCents))
}

/** El descuento que ya tiene ese producto (uno que va a alguno de sus renglones), si tiene. */
export function groupDiscount<T extends Pick<BillDiscount, 'item_ids'>>(
  discounts: ReadonlyArray<T>,
  group: { lines: ReadonlyArray<{ id: string }> },
): T | null {
  const ids = new Set(group.lines.map((line) => line.id))
  return (
    discounts.find(
      (discount) =>
        isItemDiscount(discount) && (discount.item_ids ?? []).some((itemId) => ids.has(itemId)),
    ) ?? null
  )
}

/** «2x1» / «50 %»: cómo se lee el descuento de un producto. */
export function itemDiscountLabel(discount: Pick<BillDiscount, 'item_bp'>): string {
  return discount.item_bp ? bpLabel(discount.item_bp) : '2x1'
}

/** Los productos a los que va, como se leen en la cuenta: «Bacon burger TRIPLE». */
export function itemDiscountNames(
  discount: Pick<BillDiscount, 'item_ids'>,
  lines: ReadonlyArray<Pick<BillLine, 'id' | 'name'>>,
): string {
  const ids = new Set(discount.item_ids ?? [])
  return [...new Set(lines.filter((line) => ids.has(line.id)).map((line) => line.name))].join(', ')
}

/** «Descuento 10 %», «Descuento», «Descuento 2x1 · Bacon burger TRIPLE»: el título en la cuenta. */
export function discountTitle(
  discount: Pick<BillDiscount, 'kind' | 'value' | 'item_ids' | 'item_bp'>,
  lines: ReadonlyArray<Pick<BillLine, 'id' | 'name'>>,
): string {
  if (isItemDiscount(discount)) {
    const names = itemDiscountNames(discount, lines)
    return `Descuento ${itemDiscountLabel(discount)}${names ? ` · ${names}` : ''}`
  }
  return `Descuento${discount.kind === 'percent' ? ` ${bpLabel(discount.value)}` : ''}`
}
