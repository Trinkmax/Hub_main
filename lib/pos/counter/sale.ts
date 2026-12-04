/**
 * Lo que se vende en el mostrador, antes y después de existir en la base — PURO y testeado
 * (`tests/lib/pos-counter.test.ts`).
 */
import type { Bill } from '@/lib/pos/cash/types'
import type { DraftLine, DraftTotals, PricedLine } from '@/lib/pos/order/cart'
import type { MenuIndex } from '@/lib/pos/order/menu-index'
import type { PosMenu, SessionDetail, SessionItem, SessionPromoDiscount } from '@/lib/pos/types'
import { promoRuleCents, type RuleLine } from '@/lib/promos/rule'
import type { RunningPromos } from '@/lib/promos/running'
import { scopeItemIds } from '@/lib/promos/scope'
import type { Promo, PromoRule } from '@/lib/promos/types'
import {
  type CounterSale,
  cleanCounterName,
  type DeviceSale,
  orderMark,
  type SavedSale,
  savedAs,
} from './draft'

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
 * con condición («una por cada dos hamburguesas») no se adelanta: aparece recién ahí. Si está por cumplirse, lo suyo
 * tampoco entra en una de más abajo: el botón puede decir de más, nunca de menos.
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
    const scope = new Set(scopeItemIds(promo.scope, menu))
    if (promo.needs) {
      const needed = new Set(scopeItemIds(promo.needs.scope, menu))
      if (!plain.some(({ line }) => needed.has(line.menu_item_id))) continue
      for (const { line } of plain) if (scope.has(line.menu_item_id)) taken.add(line.key)
      continue
    }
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

/** Un renglón vivo de la venta, como viene en el pedido o en la cuenta. */
type SoldItem = Pick<
  SessionItem,
  'menu_item_id' | 'quantity' | 'modifiers' | 'notes' | 'promo_id' | 'promo_use' | 'promo_part'
> & { promo_broken?: boolean }

/** Los renglones de la base, como los arma la pantalla: una promo con precio propio vuelve a ser una sola cosa. */
function linesFrom(items: readonly SoldItem[], newId: () => string): DraftLine[] {
  const lines: DraftLine[] = []
  const combos = new Map<string, DraftLine>()
  for (const item of items) {
    const option_ids = item.modifiers.map((modifier) => modifier.id)
    // A la que le sacaron una parte ya no es la promo: lo que queda va suelto, a su precio.
    if (item.promo_use && item.promo_id && !item.promo_broken) {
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
  return lines
}

/** Cómo está una venta en la base. */
export type RemoteSale = {
  status: string
  /** Algo ya salió a preparar. */
  sent: boolean
  /** Tiene algo cobrado. */
  paid: boolean
  /** Lo que lleva, para seguir armándola acá. Las claves de los renglones son nuevas. */
  sale: CounterSale
}

const saleOf = (
  session: { id: string; alias: string | null },
  items: readonly SoldItem[],
  newId: () => string,
): CounterSale => {
  const lines = linesFrom(items, newId)
  return {
    id: session.id,
    name: cleanCounterName(session.alias ?? ''),
    draft: lines.length > 0 ? { key: newId(), lines } : { key: null, lines: [] },
  }
}

/** Desde el pedido: para retomar una que quedó armada, en este dispositivo o en cualquiera. */
export function remoteFromDetail(
  detail: SessionDetail,
  paid: boolean,
  newId: () => string,
): RemoteSale {
  // Una promo a la que le sacaron una parte: el pedido no lo dice, se ve en que esa parte está dada de baja.
  const broken = new Set(
    detail.tickets
      .flatMap((ticket) => ticket.items)
      .filter((item) => item.cancelled_at !== null && item.promo_use)
      .map((item) => item.promo_use),
  )
  const live = detail.tickets.map((ticket) => ({
    sent: Boolean(ticket.fired_at),
    items: ticket.items
      .filter((item) => item.cancelled_at === null)
      .map((item) => ({ ...item, promo_broken: broken.has(item.promo_use) })),
  }))
  return {
    status: detail.session.status,
    sent: live.some((ticket) => ticket.sent && ticket.items.length > 0),
    paid,
    sale: saleOf(
      detail.session,
      live.flatMap((ticket) => ticket.items),
      newId,
    ),
  }
}

/** Desde la cuenta, al volver de ella: se le pudo dar de baja algo, poner un nombre o cobrar una parte. */
export function remoteFromBill(
  bill: Pick<Bill, 'session' | 'lines' | 'payments'>,
  newId: () => string,
): RemoteSale {
  return {
    status: bill.session.status,
    sent: false,
    paid: bill.payments.some((payment) => payment.status === 'ok'),
    sale: saleOf(bill.session, bill.lines, newId),
  }
}

/** ¿Se puede seguir armando? Solo mientras nadie pagó y nada salió a preparar. */
export const isEditable = (remote: RemoteSale): boolean =>
  remote.status === 'open' && !remote.paid && !remote.sent && remote.sale.draft.lines.length > 0

/** Qué hacer acá con una venta, según cómo está en la base. */
export type SaleSync =
  /**
   * Se sigue armando. `saved`: cómo está guardada (`null`, si allá no existe). `changed`: los productos no son los que
   * había acá, porque cambiaron allá (una baja, otro dispositivo).
   */
  | { kind: 'keep'; sale: CounterSale; saved: SavedSale | null; changed: boolean }
  /** Ya no es de quien la armaba: se cobró, salió a preparar, tiene un cobro o la descartaron. */
  | { kind: 'drop' }

/**
 * Compara la venta de este dispositivo con la de la base (`null` = allá no existe): al volver de la cuenta y al abrir el
 * mostrador con una a medio armar. Lo que se cambió acá y todavía no se mandó se conserva solo si allá nadie tocó los
 * productos.
 */
export function syncSale(local: DeviceSale, remote: RemoteSale | null): SaleSync {
  const here: CounterSale = { id: local.id, name: local.name, draft: local.draft }
  if (remote === null) return { kind: 'keep', sale: here, saved: null, changed: false }
  if (!isEditable(remote)) return { kind: 'drop' }
  const there = remote.sale
  const saved = savedAs(there)
  // Si acá no le cambiaron el nombre, vale el que tiene allá.
  const name = cleanCounterName(local.name) === (local.saved?.name ?? '') ? there.name : local.name
  const mine =
    orderMark(local.draft) === saved.order ||
    (local.saved !== null && local.saved.order === saved.order)
  return mine
    ? { kind: 'keep', sale: { ...here, name }, saved, changed: false }
    : { kind: 'keep', sale: { ...there, name }, saved, changed: true }
}
