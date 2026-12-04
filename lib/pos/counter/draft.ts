/**
 * La venta que se está armando en este dispositivo — PURO y testeado (`tests/lib/pos-counter.test.ts`).
 *
 * En la base no existe hasta que se cobra (o se manda sin cobrar): abrir el mostrador y volver no deja nada. Mientras
 * tanto vive acá, guardada en el dispositivo por sucursal y por persona, para que un toque de más o una recarga no la
 * pierdan. Desde que existe en la base manda lo que quedó allá (`syncSale`, en `sale.ts`): se le pudo dar de baja un
 * producto, poner un nombre o cobrar desde otro lado.
 */
import { type Draft, type DraftLine, EMPTY_DRAFT } from '@/lib/pos/order/cart'
import { restoreOrder, serializeOrder } from '@/lib/pos/order/outbox'

export const COUNTER_PREFIX = 'hub:pos:counter:'
export const COUNTER_NAME_MAX = 40
/** Una venta a medio armar es de este momento: pasado esto no se le ofrece a nadie. */
export const SALE_TTL_MS = 3 * 60 * 60_000

export type CounterSale = {
  /** El id con el que va a nacer la venta: lo elige este dispositivo, así reintentar nunca abre dos. */
  id: string
  /** A nombre de quién, si hace falta llamarlo. */
  name: string
  draft: Draft
}

/** Cómo está guardada en la base: con qué productos y a nombre de quién. */
export type SavedSale = { order: string; name: string }

export type DeviceSale = CounterSale & {
  /** `null` = en la base todavía no existe. */
  saved: SavedSale | null
  /** Cuándo se la tocó por última vez. */
  at: number
}

/** Por persona: el dispositivo pasa de mano en mano y nadie quiere cobrarle al que sigue lo del anterior. */
export const counterKey = (branchId: string, by: string | null) =>
  `${COUNTER_PREFIX}${branchId}${by ? `:${by}` : ''}`

export function cleanCounterName(name: string): string {
  return name.replace(/\s+/g, ' ').trim().slice(0, COUNTER_NAME_MAX).trim()
}

export function newSale(id: string): CounterSale {
  return { id, name: '', draft: EMPTY_DRAFT }
}

// ─── Guardada en el dispositivo ──────────────────────────────────────────────

/** `null` = no hay nada que valga la pena guardar. */
export function serializeSale(
  sale: DeviceSale,
  owner: { by: string | null; bar: string },
): string | null {
  const order = serializeOrder({ draft: sale.draft, outbox: [], ...owner }, sale.at)
  if (!order) return null
  return JSON.stringify({
    v: 1,
    id: sale.id,
    name: sale.name,
    saved: sale.saved,
    at: sale.at,
    order,
  })
}

const isSaved = (value: unknown): value is SavedSale =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as SavedSale).order === 'string' &&
  typeof (value as SavedSale).name === 'string'

/** Lo que había quedado, para quien la estaba armando, en el mismo bar y hace poco. */
export function restoreSale(
  raw: string | null | undefined,
  viewer: { by: string | null; bar: string },
  now: number,
): DeviceSale | null {
  if (!raw) return null
  let json: unknown
  try {
    json = JSON.parse(raw)
  } catch {
    return null
  }
  if (typeof json !== 'object' || json === null) return null
  const { v, id, name, order, saved, at } = json as Record<string, unknown>
  if (v !== 1 || typeof id !== 'string' || id.length < 8 || typeof order !== 'string') return null
  if (typeof at !== 'number' || !(now - at < SALE_TTL_MS)) return null
  const stored = restoreOrder(order, now)
  if (stored.draft.lines.length === 0) return null
  if (stored.bar && stored.bar !== viewer.bar) return null
  if (stored.by && viewer.by && stored.by !== viewer.by) return null
  return {
    id,
    name: typeof name === 'string' ? cleanCounterName(name) : '',
    draft: stored.draft,
    saved: isSaved(saved) ? saved : null,
    at,
  }
}

/** ¿Lo guardado en el dispositivo es esta venta? Para sacarla aunque la pantalla ya no esté. */
export function storedSaleId(raw: string | null | undefined): string | null {
  try {
    const id = (JSON.parse(raw ?? 'null') as { id?: unknown } | null)?.id
    return typeof id === 'string' ? id : null
  } catch {
    return null
  }
}

// ─── ¿Es lo mismo? ───────────────────────────────────────────────────────────

/** FNV-1a de 53 bits: alcanza para distinguir dos pedidos del mismo borrador. */
function fingerprint(text: string): string {
  let high = 0x811c9dc5
  let low = 0x1000193
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    high = Math.imul(high ^ code, 0x01000193)
    low = Math.imul(low ^ (code + i), 0x5bd1e995)
  }
  return (high >>> 0).toString(36) + (low >>> 0).toString(36)
}

const sorted = (ids: readonly string[]) => [...ids].sort()

const asked = (line: DraftLine): string =>
  JSON.stringify([
    line.menu_item_id,
    line.quantity,
    sorted(line.option_ids),
    line.notes || null,
    line.promo
      ? [
          line.promo.id,
          line.promo.picks
            .map((pick) =>
              JSON.stringify([
                pick.part,
                pick.menu_item_id,
                sorted(pick.option_ids),
                pick.notes || null,
              ]),
            )
            .sort(),
        ]
      : null,
  ])

/**
 * Qué lleva, sin importar en qué orden se cargó ni con qué claves: lo que se arma acá y lo que vuelve de la base se
 * comparan por esto.
 */
export function orderMark(draft: Draft): string {
  return fingerprint(JSON.stringify(sorted(draft.lines.map(asked))))
}

export const savedAs = (sale: CounterSale): SavedSale => ({
  order: orderMark(sale.draft),
  name: cleanCounterName(sale.name),
})

/** La base ya tiene estos productos: no hace falta mandarla de nuevo (rehacerla perdería los descuentos que tenga). */
export function sameOrder(sale: CounterSale & { saved: SavedSale | null }): boolean {
  return sale.saved !== null && sale.saved.order === orderMark(sale.draft)
}

/**
 * La clave con la que viaja. Es la misma mientras se manda lo mismo (reintentar devuelve la misma cuenta) y otra si
 * algo cambió: entonces la venta se rehace.
 */
export function saleKey(sale: CounterSale, fire: boolean): string {
  const body = JSON.stringify([orderMark(sale.draft), cleanCounterName(sale.name), fire])
  return `${sale.draft.key ?? sale.id}:${fingerprint(body)}`
}
