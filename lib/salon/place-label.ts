/**
 * Dónde se sienta una reserva, en palabras: la planta o el sector, el evento, o los dos.
 *
 * Una reserva de evento puede ir a la zona flotante ("Pizza libre", todavía
 * sin planta) o a una planta concreta ("Pizza libre · Planta Alta"): el dueño
 * pidió poder elegir la planta al reservar dentro de un evento (22/09/2026),
 * y ya había datos así (el 21/09, 29 personas de Pizza libre en Planta Alta).
 * En una sucursal sin plantas (el Cerro) lo mismo pasa con el sector del plano
 * ("Pizza libre · Terraza"), desde el 30/11/2026.
 * Antes cada pantalla armaba su propia versión y la mayoría mostraba solo el
 * evento, escondiendo la planta. Una sola función para que todas digan lo
 * mismo. Puro: sin supabase ni react.
 */

import { NO_SECTOR_LABEL } from './sectors'
import { type SalonZone, ZONE_LABELS } from './types'

export type PlaceInput = {
  /** `null` en una sucursal sin plantas (el Cerro): manda el sector, si tiene. */
  zone: SalonZone | null
  scheduled_event_id: string | null
  /** El sector del plano, resuelto (el join `area`). Solo en una sucursal sin plantas. */
  area?: { name: string } | null
}

/**
 * - con evento y sin planta ni sector → "Pizza libre"
 * - con evento y planta              → "Pizza libre · Planta Alta"
 * - con evento y sector              → "Pizza libre · Terraza"
 * - sin evento                       → "Planta Baja" · "Terraza" · "Sin ubicar" (sin planta ni sector)
 *
 * `eventName` null con `scheduled_event_id` puesto (el join no vino) cae en
 * "Evento". Una zona flotante sin evento no debería existir (el schema la
 * rechaza), pero si aparece se muestra como "Evento" y no rompe.
 */
export function placeLabel(r: PlaceInput, eventName: string | null): string {
  const hasEvent = r.scheduled_event_id !== null
  const name = eventName?.trim() || 'Evento'
  const sector = r.area?.name?.trim()
  if (sector) return hasEvent ? `${name} · ${sector}` : sector
  if (r.zone === 'event_floating') return name
  // Sin planta ni sector: con evento alcanza el evento; sin evento, todavía no tiene dónde sentarse.
  if (r.zone === null) return hasEvent ? name : NO_SECTOR_LABEL
  const zone = ZONE_LABELS[r.zone] ?? NO_SECTOR_LABEL
  return hasEvent ? `${name} · ${zone}` : zone
}

/** El nombre del evento tal como viene en el join de `RESERVATION_JOIN_SELECT`. */
export function joinedEventName(r: {
  scheduled_event?: { template?: { name: string } | null } | null
}): string | null {
  return r.scheduled_event?.template?.name ?? null
}
