/**
 * Una promo con precio propio, en la comanda — PURO y testeado (`tests/lib/promo-combo.test.ts`).
 *
 * «Lomito + fernet libre»: partes que se eligen y un precio. Acá se decide qué se puede elegir hoy en cada parte, qué falta
 * elegir y cuánto sale; la base lo vuelve a mirar todo al mandar la tanda (`private.pos_order_promo`).
 */
import type { PosMenu } from '@/lib/pos/types'
import { scopeItemIds } from './scope'
import type { Promo, PromoPart } from './types'

/** Lo elegido para UNA promo: un producto por cada unidad de cada parte. */
export type ComboPick = {
  part: number
  menu_item_id: string
  option_ids: string[]
  notes: string | null
}

type Menu = Pick<PosMenu, 'categories' | 'items'>
type Item = PosMenu['items'][number]

export type ComboPart = {
  index: number
  part: PromoPart
  /** Lo que se puede elegir hoy en esta sucursal, en el orden de la carta (lo agotado también, para decirlo). */
  options: Item[]
  /** Con una sola opción no hay nada que elegir. */
  fixed: Item | null
}

export function comboParts(promo: Pick<Promo, 'parts'>, menu: Menu): ComboPart[] {
  return promo.parts.map((part, index) => {
    const ids = scopeItemIds(part.scope, menu)
    const options = menu.items.filter((item) => ids.has(item.id))
    return { index, part, options, fixed: options.length === 1 ? (options[0] ?? null) : null }
  })
}

/** Por qué hoy no se puede cargar, si no se puede: falta una parte entera. */
export function comboBlocked(parts: ReadonlyArray<ComboPart>): string | null {
  for (const { part, options } of parts) {
    if (options.length === 0) return `Hoy no hay ${part.label.toLowerCase()}`
    if (options.every((item) => item.sold_out)) {
      return options.length === 1
        ? `Se agotó: ${options[0]?.name ?? part.label}`
        : `Se agotó: ${part.label.toLowerCase()}`
    }
  }
  return null
}

/** Cuántas de cada producto, por parte: lo que marca el mozo. `counts[parte][producto] = unidades`. */
export type ComboCounts = ReadonlyArray<Readonly<Record<string, number>>>

const total = (counts: Readonly<Record<string, number>> | undefined): number =>
  Object.values(counts ?? {}).reduce((sum, units) => sum + units, 0)

/**
 * Cuántas promos se están cargando: lo que manda la primera parte que se elige. «2 Lomo del Chef y 1 Lomito Veggie» son
 * tres promos.
 */
export function comboUnits(parts: ReadonlyArray<ComboPart>, counts: ComboCounts): number {
  const chosen = parts.filter((part) => part.fixed === null)
  if (chosen.length === 0) return total(counts[0])
  return Math.max(0, ...chosen.map(({ index, part }) => Math.ceil(total(counts[index]) / part.qty)))
}

/** Lo que falta elegir para que cierre: «1 gaseosa». `null` = está. */
export function comboMissing(
  parts: ReadonlyArray<ComboPart>,
  counts: ComboCounts,
): { label: string; units: number } | null {
  const units = comboUnits(parts, counts)
  if (units === 0) {
    const first = parts.find((part) => part.fixed === null) ?? parts[0]
    return first ? { label: first.part.label, units: first.part.qty } : null
  }
  for (const { index, part, fixed } of parts) {
    if (fixed) continue
    const need = units * part.qty - total(counts[index])
    if (need > 0) return { label: part.label, units: need }
  }
  return null
}

/**
 * Las promos que se arman con lo marcado, cada una con lo suyo. Las iguales van juntas (una sola vez, con su cantidad): tres
 * «Lomo del Chef + fernet» son un renglón de 3.
 */
export function buildCombos(
  parts: ReadonlyArray<ComboPart>,
  counts: ComboCounts,
): { quantity: number; picks: ComboPick[] }[] {
  const units = comboUnits(parts, counts)
  if (units === 0 || comboMissing(parts, counts)) return []
  // De cada parte, la fila de productos a repartir, en el orden de la carta.
  const rows = parts.map(({ index, part, options, fixed }) =>
    fixed
      ? Array.from({ length: units * part.qty }, () => fixed.id)
      : options.flatMap((item) =>
          Array.from({ length: counts[index]?.[item.id] ?? 0 }, () => item.id),
        ),
  )
  const out = new Map<string, { quantity: number; picks: ComboPick[] }>()
  for (let unit = 0; unit < units; unit++) {
    const picks = parts.flatMap(({ index, part }) =>
      (rows[index] ?? [])
        .slice(unit * part.qty, (unit + 1) * part.qty)
        .map((id) => ({ part: index, menu_item_id: id, option_ids: [], notes: null })),
    )
    const key = picks.map((pick) => `${pick.part}:${pick.menu_item_id}`).join('|')
    const same = out.get(key)
    if (same) same.quantity += 1
    else out.set(key, { quantity: 1, picks })
  }
  return [...out.values()]
}

/** Lo que suman en la carta las cosas de una promo, sin aclaraciones. */
export function comboListCents(
  picks: ReadonlyArray<Pick<ComboPick, 'menu_item_id'>>,
  priceOf: (itemId: string) => number,
): number {
  return picks.reduce((sum, pick) => sum + priceOf(pick.menu_item_id), 0)
}

/** Lo que sale con un medio que no es de la promo. Con cualquier medio, lo mismo. Igual que la base. */
export function comboRegularCents(
  promo: Pick<Promo, 'price_cents' | 'other_price_cents' | 'methods'>,
  listCents: number,
): number {
  const price = promo.price_cents ?? 0
  if (!promo.methods) return price
  return Math.max(price, promo.other_price_cents ?? listCents)
}

/** Las partes «libres» a las que les toca un producto: para cargar otra vuelta sin cargo. */
export function freePartOf(promo: Pick<Promo, 'parts'>, itemId: string, menu: Menu): number | null {
  const index = promo.parts.findIndex(
    (part) => part.free && scopeItemIds(part.scope, menu).has(itemId),
  )
  return index < 0 ? null : index
}
