/**
 * Qué promos hay AHORA en la comanda — PURO y testeado (`tests/lib/promo-running.test.ts`).
 *
 * La base manda las prendidas de la sucursal; acá, con el reloj de la pantalla, quedan las que corren: las que se cargan (con
 * precio propio, o una rebaja manual) con lo que se puede elegir hoy, y las que se aplican solas, con el cartelito que lleva
 * cada producto.
 */
import { normalize, wordsOf } from '@/lib/pos/order/text'
import type { PosMenu } from '@/lib/pos/types'
import { type ComboPart, comboBlocked, comboParts } from './combo'
import { promoOpenAt } from './schedule'
import { scopeItemIds } from './scope'
import { loadsFromPromos, type Promo } from './types'
import { promoHero } from './words'

export type ComboOffer = {
  promo: Promo
  parts: ComboPart[]
  /** Por qué hoy no se puede cargar («Se agotó: fernet»). `null` = se puede. */
  blocked: string | null
}

export type RunningPromos = {
  combos: ComboOffer[]
  autos: Promo[]
  /** De cada producto, lo que dice su cartelito: «2x1», «20 %». Si le tocan dos, la de más arriba en la lista. */
  tags: ReadonlyMap<string, string>
}

export const NO_PROMOS: RunningPromos = { combos: [], autos: [], tags: new Map() }

export function runningPromos(
  promos: Iterable<Promo>,
  menu: Pick<PosMenu, 'categories' | 'items'>,
  at: number,
  timeZone: string,
  /** Puede cargar también las que son solo de la caja. */
  canCash: boolean,
  /**
   * La mesa es de una reserva de quien ya vino a una función (tiene el precio de quien vuelve): corren también las que son
   * solo para esa gente. El mostrador no tiene reserva.
   */
  returning = false,
): RunningPromos {
  const open = [...promos].filter(
    (promo) =>
      promo.active && (returning || !promo.returning_only) && promoOpenAt(promo, at, timeZone),
  )
  if (open.length === 0) return NO_PROMOS
  // Las que se cargan desde Promociones: los combos y las rebajas manuales (un 2x1 que no se aplica solo, 09/12/2026).
  const combos = open
    .filter((promo) => loadsFromPromos(promo) && (canCash || promo.loaded_by === 'floor'))
    .map((promo) => {
      const parts = comboParts(promo, menu)
      return { promo, parts, blocked: comboBlocked(parts) }
    })
  const autos = open.filter((promo) => !loadsFromPromos(promo))
  const tags = new Map<string, string>()
  for (const promo of autos) {
    // «Toda la carta» con su cartelito en cada producto no dice nada: eso va arriba, una sola vez.
    if (promo.scope.all) continue
    const label = promo.kind === 'price' ? 'Precio especial' : promoHero(promo)
    for (const id of scopeItemIds(promo.scope, menu)) if (!tags.has(id)) tags.set(id, label)
  }
  return { combos, autos, tags }
}

/**
 * Las promos que coinciden con lo que se escribe: por su nombre, por sus partes o por lo que se puede elegir («lomo»,
 * «fernet», «promo»). Cada palabra tiene que empezar alguna de las suyas.
 */
export function searchCombos(combos: ReadonlyArray<ComboOffer>, query: string): ComboOffer[] {
  const tokens = normalize(query).split(' ').filter(Boolean)
  if (tokens.length === 0) return []
  return combos.filter(({ promo, parts }) => {
    const words = [
      'promo',
      ...wordsOf(promo.name),
      ...parts.flatMap(({ part, options }) => [
        ...wordsOf(part.label),
        ...options.flatMap((item) => wordsOf(item.name)),
      ]),
    ]
    return tokens.every((token) => words.some((word) => word.startsWith(token)))
  })
}
