/**
 * La venta que se está armando en este dispositivo — PURO y testeado (`tests/lib/pos-counter.test.ts`).
 *
 * En la base no existe hasta que se cobra (o se manda sin cobrar): abrir el mostrador y volver no deja nada. Mientras
 * tanto vive acá, guardada en el dispositivo por sucursal, para que un toque de más o una recarga no la pierdan.
 */
import { type Draft, type DraftLine, EMPTY_DRAFT } from '@/lib/pos/order/cart'
import { restoreOrder, serializeOrder } from '@/lib/pos/order/outbox'

export const COUNTER_PREFIX = 'hub:pos:counter:'
export const COUNTER_NAME_MAX = 40

export type CounterSale = {
  /** El id con el que va a nacer la venta: lo elige este dispositivo, así reintentar nunca abre dos. */
  id: string
  /** A nombre de quién, si hace falta llamarlo. */
  name: string
  draft: Draft
}

export const counterKey = (branchId: string) => `${COUNTER_PREFIX}${branchId}`

export function cleanCounterName(name: string): string {
  return name.replace(/\s+/g, ' ').trim().slice(0, COUNTER_NAME_MAX).trim()
}

export function newSale(id: string): CounterSale {
  return { id, name: '', draft: EMPTY_DRAFT }
}

/** `null` = no hay nada que valga la pena guardar. */
export function serializeSale(
  sale: CounterSale,
  owner: { by: string | null; bar: string },
  now: number,
): string | null {
  const order = serializeOrder({ draft: sale.draft, outbox: [], ...owner }, now)
  if (!order) return null
  return JSON.stringify({ v: 1, id: sale.id, name: sale.name, order })
}

/**
 * Lo que había quedado. Solo para quien la estaba armando y en el mismo bar: el dispositivo pasa de mano en mano y
 * nadie quiere cobrarle al que sigue lo del anterior.
 */
export function restoreSale(
  raw: string | null | undefined,
  viewer: { by: string | null; bar: string },
  now: number,
): CounterSale | null {
  if (!raw) return null
  let json: unknown
  try {
    json = JSON.parse(raw)
  } catch {
    return null
  }
  if (typeof json !== 'object' || json === null) return null
  const { v, id, name, order } = json as Record<string, unknown>
  if (v !== 1 || typeof id !== 'string' || id.length < 8 || typeof order !== 'string') return null
  const stored = restoreOrder(order, now)
  if (stored.draft.lines.length === 0) return null
  if (stored.bar && stored.bar !== viewer.bar) return null
  if (stored.by && viewer.by && stored.by !== viewer.by) return null
  return { id, name: typeof name === 'string' ? cleanCounterName(name) : '', draft: stored.draft }
}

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

const asked = (line: DraftLine) => [
  line.menu_item_id,
  line.quantity,
  [...line.option_ids].sort(),
  line.notes,
  line.promo ?? null,
]

/**
 * La clave con la que viaja. Es la misma mientras se manda lo mismo (reintentar devuelve la misma cuenta) y otra si
 * algo cambió: entonces la venta se rehace.
 */
export function saleKey(sale: CounterSale, fire: boolean): string {
  const body = JSON.stringify([sale.draft.lines.map(asked), cleanCounterName(sale.name), fire])
  return `${sale.draft.key ?? sale.id}:${fingerprint(body)}`
}
