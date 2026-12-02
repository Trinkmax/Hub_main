/**
 * El 2x1 — PURO y testeado (`tests/lib/pos-pay-two-for-one.test.ts`).
 *
 * «Hay 2x1 en hamburguesas esta semana» (Cerro, 01/12/2026). Al tocar un producto de la cuenta, «2x1» lo
 * descuenta (`lib/pos/pay/item-discount.ts`): de la más cara a la más barata, va gratis una de cada dos (la
 * 2.ª, la 4.ª…). Con 3 iguales, una gratis. La base hace la misma cuenta al ponerlo (`pos_add_item_discount`);
 * esto es para mostrar antes cuánto baja.
 */
import type { LineGroup } from '@/lib/pos/pay/lines'

export type TwoForOneFree = { name: string; quantity: number; unitCents: number }

export type TwoForOne = {
  /** Unidades elegidas. */
  units: number
  /** Lo que se descuenta: la suma de las que van gratis. */
  cents: number
  /** Las que van gratis, por producto, de la más cara a la más barata. */
  free: TwoForOneFree[]
}

type Unit = { name: string; unitCents: number; order: number }

export function twoForOne(
  groups: ReadonlyArray<Pick<LineGroup, 'name' | 'quantity' | 'unitCents'>>,
): TwoForOne {
  const units: Unit[] = []
  groups.forEach((group, order) => {
    for (let i = 0; i < group.quantity; i++) {
      units.push({ name: group.name, unitCents: group.unitCents, order })
    }
  })
  // De la más cara a la más barata; entre las que valen lo mismo, en el orden de la cuenta.
  units.sort((a, b) => b.unitCents - a.unitCents || a.order - b.order)

  const free: TwoForOneFree[] = []
  let cents = 0
  units.forEach((unit, index) => {
    if (index % 2 === 0) return
    cents += unit.unitCents
    const same = free.find((item) => item.name === unit.name && item.unitCents === unit.unitCents)
    if (same) same.quantity += 1
    else free.push({ name: unit.name, quantity: 1, unitCents: unit.unitCents })
  })
  return { units: units.length, cents, free }
}
