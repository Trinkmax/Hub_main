/**
 * Las promos de una mesa, para la comanda del mozo — PURO y testeado (`tests/lib/promo-session.test.ts`).
 *
 * Tres cosas: cómo se leen los renglones de una tanda (una promo es un renglón con sus partes adentro), qué tiene libre la
 * mesa («Fernet libre · van 4», y a nombre de cuál promo va la próxima vuelta) y cuánto viene con las promos.
 */
import { PAY_METHODS, type PayMethod } from '@/lib/pos/cash/types'
import type { DraftLine } from '@/lib/pos/order/cart'
import type { PosMenu, SessionItem, SessionPromoDiscount, SessionTicket } from '@/lib/pos/types'
import { scopeItemIds } from './scope'
import type { Promo } from './types'

// ─── Una tanda, con las promos juntas ────────────────────────────────────────

export type TicketRow =
  | { kind: 'item'; item: SessionItem; tag: string | null }
  | {
      kind: 'promo'
      use: string
      name: string
      quantity: number
      /** Lo que sale, con su precio de promo. */
      cents: number
      items: SessionItem[]
    }

const live = (item: SessionItem): boolean => item.cancelled_at === null

/**
 * Los renglones de una tanda como se leen: una promo entera es uno solo, con sus partes adentro. Si le dieron de baja una
 * parte, lo que queda se ve suelto (a su precio). Una vuelta de lo libre lleva su etiqueta.
 */
export function ticketRows(
  ticket: Pick<SessionTicket, 'items'>,
  promos: ReadonlyMap<string, Pick<Promo, 'name'>>,
  discounts: ReadonlyArray<SessionPromoDiscount> = [],
): TicketRow[] {
  const broken = new Set(
    ticket.items.flatMap((item) =>
      item.promo_use && !item.promo_refill && !live(item) ? [item.promo_use] : [],
    ),
  )
  const rows: TicketRow[] = []
  const byUse = new Map<string, Extract<TicketRow, { kind: 'promo' }>>()
  for (const item of ticket.items) {
    const use = item.promo_use
    const name = (item.promo_id && promos.get(item.promo_id)?.name) || 'Promo'
    if (!use || item.promo_refill || broken.has(use)) {
      rows.push({
        kind: 'item',
        item,
        tag: item.promo_refill ? `${name} · sin cargo` : use ? `Era de ${name}` : null,
      })
      continue
    }
    const row = byUse.get(use)
    if (row) {
      row.items.push(item)
      row.cents += item.line_total_cents
      continue
    }
    const next: Extract<TicketRow, { kind: 'promo' }> = {
      kind: 'promo',
      use,
      name,
      quantity: item.quantity,
      cents: item.line_total_cents,
      items: [item],
    }
    byUse.set(use, next)
    rows.push(next)
  }
  for (const row of byUse.values()) {
    const ids = new Set(row.items.map((item) => item.id))
    for (const discount of discounts) {
      if (discount.kind === 'combo' && discount.item_ids.some((id) => ids.has(id))) {
        row.cents -= discount.amount_cents
      }
    }
  }
  return rows
}

// ─── Lo libre ────────────────────────────────────────────────────────────────

export type FreePour = {
  promoId: string
  promoName: string
  part: number
  /** «Fernet»: cómo le dice la promo. */
  label: string
  /** Lo que se puede servir (casi siempre, una sola cosa). */
  itemIds: string[]
  /** El último que pidieron de eso: lo que se carga con un toque. */
  lastItemId: string
  /** Cuántas promos hay en la mesa. */
  people: number
  /** Cuántas van servidas, con la primera de cada una y lo que está sin enviar. */
  taken: number
  /** Cuántas quedan. `null` = sin límite. */
  left: number | null
  /** A nombre de cuál va la próxima: la que menos lleva. */
  nextUse: string
}

/**
 * Lo que la mesa tiene libre ahora. Una vuelta va a nombre de la promo que menos lleva: al mozo no le importa de quién es y
 * así el límite (si tiene) se reparte solo.
 */
export function freePours(
  tickets: ReadonlyArray<Pick<SessionTicket, 'items'>>,
  promos: ReadonlyMap<string, Pick<Promo, 'id' | 'name' | 'parts'>>,
  menu: Pick<PosMenu, 'categories' | 'items'>,
  draft: ReadonlyArray<Pick<DraftLine, 'menu_item_id' | 'quantity' | 'refill'>> = [],
): FreePour[] {
  type Use = {
    use: string
    promoId: string
    units: number
    taken: Map<number, number>
    last: Map<number, string>
  }
  const uses = new Map<string, Use>()
  const broken = new Set<string>()
  for (const ticket of tickets) {
    for (const item of ticket.items) {
      if (!item.promo_use || !item.promo_id) continue
      if (!live(item)) {
        if (!item.promo_refill) broken.add(item.promo_use)
        continue
      }
      const use: Use = uses.get(item.promo_use) ?? {
        use: item.promo_use,
        promoId: item.promo_id,
        units: 0,
        taken: new Map(),
        last: new Map(),
      }
      const part = item.promo_part ?? 0
      if (!item.promo_refill) use.units = Math.max(use.units, item.quantity)
      use.taken.set(part, (use.taken.get(part) ?? 0) + item.quantity)
      use.last.set(part, item.menu_item_id)
      uses.set(item.promo_use, use)
    }
  }

  const pours = new Map<
    string,
    FreePour & { open: { use: string; taken: number; room: number }[] }
  >()
  for (const use of uses.values()) {
    const promo = promos.get(use.promoId)
    if (!promo || use.units === 0 || broken.has(use.use)) continue
    promo.parts.forEach((part, index) => {
      if (!part.free) return
      const ids = scopeItemIds(part.scope, menu)
      const itemIds = menu.items.flatMap((item) => (ids.has(item.id) ? [item.id] : []))
      const fallback = itemIds[0]
      if (!fallback) return
      const unsent = draft.reduce(
        (sum, line) =>
          line.refill?.use === use.use && ids.has(line.menu_item_id) ? sum + line.quantity : sum,
        0,
      )
      const taken = (use.taken.get(index) ?? 0) + unsent
      const limit = part.free_max === null ? null : part.free_max * use.units
      const room = limit === null ? Number.POSITIVE_INFINITY : Math.max(0, limit - taken)
      const key = `${promo.id}:${index}`
      const last = use.last.get(index)
      const pour = pours.get(key) ?? {
        promoId: promo.id,
        promoName: promo.name,
        part: index,
        label: part.label,
        itemIds,
        lastItemId: fallback,
        people: 0,
        taken: 0,
        left: null,
        nextUse: use.use,
        open: [],
      }
      if (last && itemIds.includes(last)) pour.lastItemId = last
      pour.people += use.units
      pour.taken += taken
      if (limit !== null) pour.left = (pour.left ?? 0) + room
      pour.open.push({ use: use.use, taken: taken / use.units, room })
      pours.set(key, pour)
    })
  }
  return [...pours.values()].map(({ open, ...pour }) => {
    const next = open.filter((each) => each.room > 0).sort((a, b) => a.taken - b.taken)[0]
    return { ...pour, nextUse: next?.use ?? pour.nextUse }
  })
}

/** Lo libre que sirve ese producto, si la mesa tiene y todavía queda. */
export function pourFor(pours: ReadonlyArray<FreePour>, itemId: string): FreePour | null {
  return (
    pours.find((pour) => pour.itemIds.includes(itemId) && (pour.left === null || pour.left > 0)) ??
    null
  )
}

// ─── Cuánto viene ────────────────────────────────────────────────────────────

export type TableTotals = {
  /** Con las promos. */
  cents: number
  /** Sin las que piden un medio de pago: lo que sale con otro. */
  regularCents: number
  /** Con qué medios sale `cents`: los que sirven para todas las promos de la mesa. `null` = con cualquiera. */
  methods: PayMethod[] | null
  /** Lo que se descuenta solo, para decirlo: «2x1 en hamburguesas». */
  applied: { id: string; name: string; cents: number; methods: PayMethod[] | null }[]
}

/** Lo que consumió la mesa, con sus promos. No mira descuentos a la mesa, señas ni cobros: eso es de la cuenta. */
export function tableTotals(
  totalCents: number,
  discounts: ReadonlyArray<SessionPromoDiscount>,
): TableTotals {
  const real = discounts.filter((discount) => discount.amount_cents > 0)
  // Con cada medio, solo las que lo aceptan: dos promos que no comparten ninguno no se pagan las dos a su precio.
  const prices = PAY_METHODS.map((method) =>
    real.reduce(
      (sum, { methods, amount_cents }) =>
        methods === null || methods.includes(method) ? sum - amount_cents : sum,
      totalCents,
    ),
  )
  const cents = Math.min(...prices)
  const best = PAY_METHODS.filter((_, index) => prices[index] === cents)
  return {
    cents,
    regularCents: Math.max(...prices),
    methods: best.length === PAY_METHODS.length ? null : best,
    applied: real
      .filter((discount) => discount.kind !== 'combo')
      .map(({ id, name, amount_cents, methods: own }) => ({
        id,
        name,
        cents: amount_cents,
        methods: own,
      })),
  }
}
