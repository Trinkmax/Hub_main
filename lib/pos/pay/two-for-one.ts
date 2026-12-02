/**
 * El 2x1 — PURO y testeado (`tests/lib/pos-pay-two-for-one.test.ts`).
 *
 * Nacho, 01/12/2026, con el Cerro lleno: «hoy tienen 2x1 y no se le puede aplicar el descuento al item de
 * las hamburguesas» («hay 2x1 en hamburguesas esta semana»). Esa noche se resolvió a mano: en una mesa se
 * calculó el precio de una hamburguesa y se puso como descuento en pesos; en otra se dieron de baja las dos
 * y se cargó una sola, y quedaron como «salió sin venderse» dos hamburguesas que se comieron.
 *
 * La regla: de lo elegido, en cada par va gratis la más barata. Se ordenan las unidades de la más cara a la
 * más barata y va gratis una de cada dos (la 2.ª, la 4.ª…): con 3 iguales, una gratis; con 2 Bacon TRIPLE y
 * 2 Clásica DOBLE, una de cada una.
 *
 * Queda como un descuento en pesos de la mesa con el motivo «Promo 2x1 · …»: la cuenta sigue mostrando
 * todo lo que se comió y la base no cambia (`pos_add_discount`, un descuento por mesa: si después se suma
 * otra hamburguesa, se vuelve a poner el 2x1 y reemplaza al anterior).
 */
import type { LineGroup } from '@/lib/pos/pay/lines'

export const TWO_FOR_ONE_PREFIX = 'Promo 2x1'

/** Hasta dónde llega el motivo de un descuento en la base. */
const REASON_MAX = 200

export type TwoForOneFree = { name: string; quantity: number; unitCents: number }

export type TwoForOne = {
  /** Unidades elegidas. */
  units: number
  /** Lo que se descuenta: la suma de las que van gratis. */
  cents: number
  /** Las que van gratis, por producto, de la más cara a la más barata. */
  free: TwoForOneFree[]
  /** El motivo como queda anotado: «Promo 2x1 · Bacon burger DOBLE». */
  reason: string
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

  const names = [
    ...new Set(groups.filter((group) => group.quantity > 0).map((group) => group.name)),
  ]
  return { units: units.length, cents, free, reason: twoForOneReason(names) }
}

/** «Promo 2x1 · Bacon burger DOBLE, Clasica DOBLE», sin pasarse de lo que entra en la base. */
export function twoForOneReason(names: ReadonlyArray<string>): string {
  const text = names.length > 0 ? `${TWO_FOR_ONE_PREFIX} · ${names.join(', ')}` : TWO_FOR_ONE_PREFIX
  return text.length <= REASON_MAX ? text : `${text.slice(0, REASON_MAX - 1)}…`
}

/** «1 Bacon burger DOBLE y 1 Clasica DOBLE»: lo que va gratis, como se lee en la hoja. */
export function freeText(free: ReadonlyArray<TwoForOneFree>): string {
  const parts = free.map((item) => `${item.quantity} ${item.name}`)
  if (parts.length <= 1) return parts.join('')
  return `${parts.slice(0, -1).join(', ')} y ${parts[parts.length - 1]}`
}
