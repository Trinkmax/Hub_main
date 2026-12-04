/**
 * Lo que le falta a un 2x1 en el pedido que se está armando — PURO y testeado (`tests/lib/promo-pairs.test.ts`).
 *
 * El 2x1 se aplica solo en la cuenta, pero en la cocina se hace lo que dice el pedido. La primera noche (03/12/2026) los mozos
 * tocaban una vez la hamburguesa con el cartelito «2x1» creyendo que cargaban las dos, y a la plancha le llegaba una. Por eso
 * al cargar una se pregunta cuál es la otra, y no se puede enviar sin haberlo contestado.
 */
import type { DraftLine } from '@/lib/pos/order/cart'
import type { MenuItem, PosMenu } from '@/lib/pos/types'
import { scopeItemIds } from './scope'
import type { Promo } from './types'

export type PairGap = {
  /** La promo; con «solo iguales», la promo y el producto: cada uno arma sus propios pares. */
  key: string
  promo: Promo
  /** Cuántas hay en el pedido y cuántas faltan para completar. */
  units: number
  missing: number
  /** El último producto que se cargó de la promo, y cuántos hay de ese. */
  item: MenuItem
  itemUnits: number
  /** Con qué otra cosa se puede completar: lo de la promo que hoy hay. Vacío con «solo iguales». */
  others: MenuItem[]
}

/** Regala algo cada tantas (2x1, 3x2). En «la segunda al 50 %» la segunda se paga: si piden una sola, está bien. */
export function givesOneFree(promo: Promo): boolean {
  return promo.kind === 'nxm' && (promo.take ?? 2) > 1 && (promo.bp ?? 0) >= 10_000
}

type Line = Pick<DraftLine, 'menu_item_id' | 'quantity' | 'promo' | 'refill'>

/**
 * Las promos a las que les falta algo en estos renglones. Cada producto cuenta para una sola: la primera de la lista que lo
 * tiene, la misma de su cartelito. Las promos con precio propio y las vueltas libres no cuentan.
 */
export function openPairs(
  lines: ReadonlyArray<Line>,
  autos: ReadonlyArray<Promo>,
  menu: Pick<PosMenu, 'categories' | 'items'>,
  /** El producto que se acaba de tocar: se ofrece otro igual a ese. */
  lastItemId?: string,
): PairGap[] {
  const free = autos.filter(givesOneFree)
  if (free.length === 0) return []
  const byId = new Map(menu.items.map((item) => [item.id, item]))
  const scopes = free.map((promo) => ({ promo, ids: scopeItemIds(promo.scope, menu) }))
  const groups = new Map<
    string,
    { promo: Promo; ids: ReadonlySet<string>; units: Map<string, number> }
  >()
  for (const line of lines) {
    if (line.promo || line.refill) continue
    const scope = scopes.find(({ ids }) => ids.has(line.menu_item_id))
    if (!scope) continue
    const same = scope.promo.pays === 'same'
    const key = same ? `${scope.promo.id}:${line.menu_item_id}` : scope.promo.id
    const group = groups.get(key) ?? { ...scope, units: new Map<string, number>() }
    group.units.set(line.menu_item_id, (group.units.get(line.menu_item_id) ?? 0) + line.quantity)
    groups.set(key, group)
  }
  const gaps: PairGap[] = []
  for (const [key, { promo, ids, units }] of groups) {
    const take = promo.take ?? 2
    const total = [...units.values()].reduce((sum, count) => sum + count, 0)
    const missing = (take - (total % take)) % take
    if (missing === 0) continue
    const lastId =
      lastItemId !== undefined && units.has(lastItemId) ? lastItemId : [...units.keys()].pop()
    const item = lastId === undefined ? undefined : byId.get(lastId)
    if (!item) continue
    gaps.push({
      key,
      promo,
      units: total,
      missing,
      item,
      itemUnits: units.get(item.id) ?? 0,
      others:
        promo.pays === 'same'
          ? []
          : menu.items.filter(
              (other) => ids.has(other.id) && other.id !== item.id && !other.sold_out,
            ),
    })
  }
  return gaps
}

/** «Cocina hace las 2 y se paga 1, la más cara». */
export function pairWords(promo: Promo): string {
  const take = promo.take ?? 2
  const which =
    promo.pays === 'same'
      ? ' Tienen que ser iguales.'
      : take > 2
        ? ''
        : promo.pays === 'lowest'
          ? ' Si son distintas, se paga la más barata.'
          : ' Si son distintas, se paga la más cara.'
  return `Se hacen ${take} y se paga${take > 2 ? 'n' : ''} ${take - 1}.${which}`
}
