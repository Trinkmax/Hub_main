/**
 * «¿Son ellos?» al abrir una mesa libre en el mapa: qué reservas se ofrecen y en qué orden. PURO y testeado.
 *
 * - La reserva de ESTA mesa, primero.
 * - Después, las que llegan sin mesa asignada, si ya llegaron o vienen en la próxima hora (hasta hora y media tarde):
 *   las del sector de esta mesa antes que las de otro (la reservista ya dijo dónde se sientan: «esto debe estar todo
 *   conectado», Nacho 30/11/2026), las que ya llegaron antes que las que vienen, y por cercanía en el tiempo.
 * - Una reserva con OTRA mesa no se ofrece: nadie sienta a un grupo en una mesa que no es la suya (Nacho, 27/11: «no
 *   deben poder elegir quién va en las mesas»).
 */
import { serviceMinutesOf, tablesOfLabel } from '../table-state'
import type { FloorReservation } from '../types'

/** Cuánto antes de su hora se ofrece una reserva sin mesa. */
export const ARRIVAL_AHEAD_MIN = 60
/** Hasta cuánto después de su hora se sigue ofreciendo. */
export const ARRIVAL_LATE_MIN = 90

export type ArrivalSuggestion = {
  r: FloorReservation
  /** Minutos que faltan para la hora de la reserva (negativo = ya pasó). */
  away: number
  /** Reservó ESTA mesa. */
  mine: boolean
  /** Reservó el sector de esta mesa (sin mesa todavía). */
  sameSector: boolean
}

export function arrivalSuggestions(
  table: { label: string; areaId?: string | null },
  reservations: readonly FloorReservation[],
  nowService: number,
  limit = 4,
): ArrivalSuggestion[] {
  const wanted = table.label.trim().toLowerCase()
  const area = table.areaId ?? null
  return reservations
    .map((r) => {
      const at = serviceMinutesOf(r.time)
      const away = at === null ? 9999 : at - nowService
      const mine = wanted.length > 0 && tablesOfLabel(r.table_label).includes(wanted)
      const sameSector = area !== null && (r.area_id ?? null) === area
      return { r, away, mine, sameSector }
    })
    .filter(
      ({ away, mine, r }) =>
        mine ||
        (!r.table_label?.trim() &&
          (r.status === 'arrived' || (away <= ARRIVAL_AHEAD_MIN && away >= -ARRIVAL_LATE_MIN))),
    )
    .sort(
      (a, b) =>
        Number(b.mine) - Number(a.mine) ||
        Number(b.sameSector) - Number(a.sameSector) ||
        Number(b.r.status === 'arrived') - Number(a.r.status === 'arrived') ||
        Math.abs(a.away) - Math.abs(b.away),
    )
    .slice(0, limit)
}
