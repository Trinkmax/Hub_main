/**
 * Las promos en la carta del cliente — PURO y testeado (`tests/lib/promo-menu.test.ts`).
 *
 * Salen solo las que el dueño marcó «Los clientes, en la carta del QR», en su sucursal, las que corren ahora y las que
 * arrancan más tarde hoy («Desde las 19»: quien llega a las 18:30 se entera). El servidor las manda ya escritas.
 */
import { formatCentsShort } from '@/lib/money/format'
import { comboRegularCents } from './combo'
import { hourOf, msToNextPromoFlip, promoStatus, sameServiceDay } from './schedule'
import { type ScopeMenu, scopeItemIds } from './scope'
import type { Promo, PromoScope } from './types'
import { methodsWords, promoDoes, promoHero, whenWords } from './words'

export type MenuPromo = {
  id: string
  name: string
  /** El número grande: «$ 27.000», «2x1». */
  hero: string
  /** Qué trae o qué hace. */
  does: string
  /** «En efectivo o QR · Lunes a jueves». `null` = sin condiciones. */
  conditions: string | null
  /** «Con otro medio, $ 33.000». */
  other: string | null
  /** «Desde las 19», si todavía no arrancó. */
  starts: string | null
  /** El grupo de la carta o el producto al que lleva tocarla. */
  go: { categoryId: string } | { itemId: string } | null
}

type MenuWithPrices = {
  categories: ScopeMenu['categories']
  items: ReadonlyArray<ScopeMenu['items'][number] & { price_cents: number }>
}

const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1)

function goOf(scope: PromoScope, menu: MenuWithPrices): MenuPromo['go'] {
  if (scope.all) return null
  const [category] = scope.categories
  if (category && scope.categories.length === 1 && scope.items.length === 0) {
    return { categoryId: category }
  }
  const ids = scopeItemIds(scope, menu)
  if (ids.size === 1) {
    const [itemId] = ids
    return itemId ? { itemId } : null
  }
  // Varios productos sueltos del mismo grupo: se va al grupo.
  const homes = new Set(
    menu.items.flatMap((item) => (ids.has(item.id) && item.category_id ? [item.category_id] : [])),
  )
  const [home] = homes
  return homes.size === 1 && home ? { categoryId: home } : null
}

/** ¿Hay con qué armarla? Lo que no se vende en esa sucursal no llega a la carta, y su promo tampoco. */
function hasProducts(promo: Promo, menu: MenuWithPrices): boolean {
  if (promo.kind === 'combo') {
    return (
      promo.parts.length > 0 && promo.parts.every((part) => scopeItemIds(part.scope, menu).size > 0)
    )
  }
  return (
    scopeItemIds(promo.scope, menu).size > 0 &&
    (promo.needs === null || scopeItemIds(promo.needs.scope, menu).size > 0)
  )
}

export function promosForMenu(
  promos: ReadonlyArray<Promo>,
  {
    branchId,
    at,
    timeZone,
    menu,
  }: {
    /** `null` = la carta del bar entero: solo las que valen en todas las sucursales. */
    branchId: string | null
    at: number
    timeZone: string
    menu: MenuWithPrices
  },
): { promos: MenuPromo[]; changeInMs: number | null } {
  const mine = promos.filter(
    (promo) =>
      promo.in_menu &&
      promo.active &&
      (promo.branch_ids === null || (branchId !== null && promo.branch_ids.includes(branchId))) &&
      hasProducts(promo, menu),
  )
  const out: MenuPromo[] = []
  for (const promo of mine) {
    const status = promoStatus(promo, at, timeZone)
    const later =
      status.kind === 'waiting' && status.next !== null && sameServiceDay(status.next, at, timeZone)
    if (status.kind !== 'running' && !later) continue

    const listed =
      promo.kind === 'combo'
        ? promo.parts.reduce((sum, part) => {
            const ids = scopeItemIds(part.scope, menu)
            const prices = menu.items.flatMap((item) =>
              ids.has(item.id) ? [item.price_cents] : [],
            )
            return sum + Math.max(...prices) * part.qty
          }, 0)
        : 0
    const regular = promo.kind === 'combo' ? comboRegularCents(promo, listed) : 0
    const conditions = [
      promo.methods ? capital(methodsWords(promo.methods)) : null,
      whenWords(promo),
    ].filter(Boolean)
    out.push({
      id: promo.id,
      name: promo.name,
      hero: promoHero(promo),
      does: promo.description ?? promoDoes(promo, menu),
      conditions: conditions.length > 0 ? conditions.join(' · ') : null,
      other:
        promo.kind === 'combo' && promo.methods && regular > (promo.price_cents ?? 0)
          ? promo.other_price_cents === null
            ? 'Con otro medio, a precio de carta'
            : `Con otro medio, ${formatCentsShort(regular)}`
          : null,
      starts: later ? `Desde las ${hourOf(status.next as number, timeZone)}` : null,
      go: promo.kind === 'combo' ? null : goOf(promo.scope, menu),
    })
  }
  return { promos: out, changeInMs: msToNextPromoFlip(mine, at, timeZone) }
}
