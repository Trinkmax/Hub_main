/**
 * Lo que se vende en el mostrador, antes y después de existir en la base — PURO y testeado
 * (`tests/lib/pos-counter.test.ts`).
 */
import type { DraftLine, DraftTotals, PricedLine } from '@/lib/pos/order/cart'
import type { MenuIndex } from '@/lib/pos/order/menu-index'
import type { PosMenu, SessionDetail, SessionPromoDiscount } from '@/lib/pos/types'
import { promoRuleCents, type RuleLine } from '@/lib/promos/rule'
import type { RunningPromos } from '@/lib/promos/running'
import { scopeItemIds } from '@/lib/promos/scope'
import type { Promo, PromoRule } from '@/lib/promos/types'
import { type CounterSale, cleanCounterName } from './draft'

/**
 * Las promos que se cargan acá: las que tienen algo libre («fernet libre») son de una mesa, porque en el mostrador no
 * hay a quién servirle otra vuelta. La base tampoco las deja pasar.
 */
export function counterPromos(running: RunningPromos): RunningPromos {
  const combos = running.combos.filter(({ promo }) => !promo.parts.some((part) => part.free))
  return combos.length === running.combos.length ? running : { ...running, combos }
}

/** ¿Lleva algo que se hace en la cocina? Conviene pedirle el nombre, para llamarlo cuando esté. */
export function hasFood(
  lines: readonly Pick<DraftLine, 'menu_item_id' | 'promo'>[],
  index: MenuIndex,
  menu: Pick<PosMenu, 'stations'>,
): boolean {
  const drinks = new Set(
    menu.stations.filter((station) => station.kind === 'drink').map((station) => station.id),
  )
  const isFood = (itemId: string) => {
    const station = index.items.get(itemId)?.station_id ?? null
    return station !== null && !drinks.has(station)
  }
  return lines.some((line) =>
    line.promo
      ? line.promo.picks.some((pick) => isFood(pick.menu_item_id))
      : isFood(line.menu_item_id),
  )
}

const ruleOf = (promo: Promo): PromoRule => ({
  kind: promo.kind,
  pays: promo.pays,
  ...(promo.price_cents === null ? {} : { price_cents: promo.price_cents }),
  ...(promo.take === null ? {} : { take: promo.take }),
  ...(promo.bp === null ? {} : { bp: promo.bp }),
})

/**
 * Lo que van a bajar las promos que se aplican solas, con lo que hay cargado: para que «Cobrar» diga lo que se va a
 * pagar. La cuenta que vale es la de la base (`private.pos_refresh_promos`), que es la que se ve al cobrar. Una promo
 * con condición («una por cada dos hamburguesas») no se adelanta: aparece recién ahí.
 */
export function draftDiscounts(
  lines: readonly PricedLine[],
  autos: readonly Promo[],
  menu: Pick<PosMenu, 'categories' | 'items'>,
): SessionPromoDiscount[] {
  const plain = lines.filter(({ line, missing }) => !line.promo && !line.refill && !missing)
  const taken = new Set<string>()
  const out: SessionPromoDiscount[] = []
  for (const promo of autos) {
    if (promo.needs) continue
    const scope = new Set(scopeItemIds(promo.scope, menu))
    const mine = plain
      .filter(({ line }) => scope.has(line.menu_item_id) && !taken.has(line.key))
      .map(
        (priced): RuleLine => ({
          id: priced.line.key,
          menu_item_id: priced.line.menu_item_id,
          quantity: priced.line.quantity,
          unit_price_cents: priced.unit_cents,
          line_total_cents: priced.total_cents,
          extras_cents: priced.modifiers.reduce((sum, modifier) => sum + modifier.delta_cents, 0),
        }),
      )
    const rule = ruleOf(promo)
    // Un precio especial no le toca a lo que ya sale menos.
    const usable =
      promo.kind === 'price' ? mine.filter((line) => promoRuleCents([line], rule) > 0) : mine
    const cents = promoRuleCents(usable, rule)
    if (cents <= 0) continue
    for (const line of usable) taken.add(line.id)
    out.push({
      id: promo.id,
      promo_id: promo.id,
      name: promo.name,
      kind: promo.kind,
      methods: promo.methods,
      item_ids: usable.map((line) => line.id),
      amount_cents: cents,
    })
  }
  return out
}

/** Las promos con precio propio de lo cargado, que con otro medio salen más. */
export function comboDiscounts(totals: Pick<DraftTotals, 'lines'>): {
  extraCents: number
  discounts: SessionPromoDiscount[]
} {
  const discounts: SessionPromoDiscount[] = []
  let extraCents = 0
  for (const priced of totals.lines) {
    if (!priced.line.promo || priced.regular_cents === undefined || !priced.methods) continue
    const off = (priced.regular_cents - priced.unit_cents) * priced.line.quantity
    if (off <= 0) continue
    extraCents += off
    discounts.push({
      id: priced.line.key,
      promo_id: priced.line.promo.id,
      name: priced.name,
      kind: 'combo',
      methods: priced.methods,
      item_ids: [priced.line.key],
      amount_cents: off,
    })
  }
  return { extraCents, discounts }
}

/**
 * Una venta que quedó armada en la base, como la estaba armando un dispositivo: para retomarla y cambiarla desde
 * cualquiera. Las claves de los renglones son nuevas.
 */
export function saleFromDetail(detail: SessionDetail, newId: () => string): CounterSale {
  const lines: DraftLine[] = []
  const combos = new Map<string, DraftLine>()
  for (const ticket of detail.tickets) {
    for (const item of ticket.items) {
      if (item.cancelled_at !== null) continue
      const option_ids = item.modifiers.map((modifier) => modifier.id)
      if (item.promo_use && item.promo_id) {
        const line = combos.get(item.promo_use)
        const pick = {
          part: item.promo_part ?? 0,
          menu_item_id: item.menu_item_id,
          option_ids,
          notes: item.notes,
        }
        if (line?.promo) {
          line.promo.picks.push(pick)
          continue
        }
        const combo: DraftLine = {
          key: newId(),
          menu_item_id: item.promo_id,
          quantity: item.quantity,
          option_ids: [],
          notes: null,
          promo: { id: item.promo_id, picks: [pick] },
        }
        combos.set(item.promo_use, combo)
        lines.push(combo)
        continue
      }
      lines.push({
        key: newId(),
        menu_item_id: item.menu_item_id,
        quantity: item.quantity,
        option_ids,
        notes: item.notes,
      })
    }
  }
  return {
    id: detail.session.id,
    name: cleanCounterName(detail.session.alias ?? ''),
    draft: lines.length > 0 ? { key: newId(), lines } : { key: null, lines: [] },
  }
}
