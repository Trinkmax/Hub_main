/**
 * Dónde se sienta la gente que acaba de llegar: el sector y, adentro, sus mesas libres.
 *
 * Pedido de los socios (04/12/2026): «cuando está recepcionando dice "llegó" y tiene que poner en qué mesa; ahí tiene
 * únicamente la barra, hay que agregarle terraza, bajo terraza, lo mismo que está en el sistema. Y cuando se le accione
 * "está en la terraza", que le traiga únicamente las mesas de la terraza: no tiene que elegir a mano el número».
 *
 * - Los sectores y las mesas son los del plano de la sucursal: lo que se cambia en el editor cambia acá.
 * - Una mesa está tomada si tiene una cuenta abierta o si otra reserva ya se sentó ahí. Como cobrar una mesa no cierra
 *   la reserva, la que se cobró DESPUÉS de que esa reserva llegó vuelve a estar libre.
 *
 * Puro (sin supabase ni react): lo usan la ventana de «Llegó» del Operativo, la del salón y las pruebas.
 */

import { floorLabel } from './event-floor'
import { normalizeText, splitTableLabel } from './operativo'
import type { ReservationArea } from './sectors'
import type { ReservationWithJoins, SalonZone } from './types'

/** Una mesa del plano tal como la manda el servidor. */
export type SeatingTable = {
  label: string
  seats: number
  /** Tiene una cuenta abierta en el salón. */
  open: boolean
  /** La reserva de esa cuenta abierta, si está vinculada. */
  openReservationId: string | null
  /** Cuándo se cobró su última cuenta de la noche (ISO). */
  freedAt: string | null
}

export type SeatingSector = { id: string; name: string; position: number; tables: SeatingTable[] }

export type SeatingPlan = {
  /** En una sucursal con plantas (Alta Córdoba) la reserva no guarda el sector: ahí manda la planta. */
  savesSector: boolean
  /** Solo los sectores con alguna mesa, en el orden del plano. */
  sectors: SeatingSector[]
}

/** Quién está en una mesa según las reservas de la noche. */
export type SeatingReservation = Pick<
  ReservationWithJoins,
  'id' | 'status' | 'table_label' | 'guest_name' | 'arrived_at'
>

export type SeatOption = {
  label: string
  seats: number
  /** `null` = libre. Si no, quién la tiene («Abierta» cuando es una cuenta sin reserva). */
  takenBy: string | null
}

export const OPEN_TABLE_LABEL = 'Abierta'

/** Números primero, de menor a mayor; después los nombres. */
export function compareTableLabels(a: string, b: string): number {
  return a.localeCompare(b, 'es-AR', { numeric: true, sensitivity: 'base' })
}

/** Las mesas de un sector, en orden, con quién las tiene. `exceptId` es la reserva que se está sentando. */
export function seatOptions(
  sector: Pick<SeatingSector, 'tables'>,
  reservations: readonly SeatingReservation[],
  exceptId?: string,
): SeatOption[] {
  return [...sector.tables]
    .sort((a, b) => compareTableLabels(a.label, b.label))
    .map((table) => ({
      label: table.label,
      seats: table.seats,
      takenBy: takenBy(table, reservations, exceptId),
    }))
}

function takenBy(
  table: SeatingTable,
  reservations: readonly SeatingReservation[],
  exceptId: string | undefined,
): string | null {
  const key = normalizeText(table.label)
  const freedAt = table.freedAt ? Date.parse(table.freedAt) : Number.NaN
  const seated = reservations.find((r) => {
    if (r.id === exceptId || (r.status !== 'arrived' && r.status !== 'seated')) return false
    if (!splitTableLabel(r.table_label).includes(key)) return false
    if (table.open) return true
    // Se cobró después de que llegaron: ya se fueron, aunque la reserva siga en «Llegó».
    const arrivedAt = r.arrived_at ? Date.parse(r.arrived_at) : Number.NaN
    return !(freedAt >= arrivedAt)
  })
  if (seated) return seated.guest_name
  // La cuenta abierta de esta misma reserva no la deja afuera de su propia mesa.
  if (table.open && !(exceptId && table.openReservationId === exceptId)) return OPEN_TABLE_LABEL
  return null
}

/** El sector donde está la primera mesa de una etiqueta («12+13»). */
export function sectorOfLabel(
  sectors: readonly SeatingSector[],
  label: string | null | undefined,
): SeatingSector | null {
  const parts = splitTableLabel(label)
  if (parts.length === 0) return null
  return sectors.find((s) => s.tables.some((t) => parts.includes(normalizeText(t.label)))) ?? null
}

/**
 * Con qué sector abre la ventana: el de la mesa que ya tiene, el que se eligió al reservar, o la planta de la reserva
 * si un sector del plano se llama igual. Con un solo sector no hay nada que elegir.
 */
export function initialSector(
  sectors: readonly SeatingSector[],
  r: { areaId: string | null | undefined; tableLabel: string | null; floorName: string | null },
): string | null {
  const byLabel = sectorOfLabel(sectors, r.tableLabel)
  if (byLabel) return byLabel.id
  if (r.areaId && sectors.some((s) => s.id === r.areaId)) return r.areaId
  if (r.floorName) {
    const floor = normalizeText(r.floorName)
    const same = sectors.find((s) => normalizeText(s.name) === floor)
    if (same) return same.id
  }
  return sectors.length === 1 ? (sectors[0]?.id ?? null) : null
}

/** Alguna mesa de la etiqueta que no está en el plano («Barra», una mesa que ya sacaron): se muestra escrita a mano. */
export function hasUnknownTable(sectors: readonly SeatingSector[], label: string): boolean {
  const known = new Set(sectors.flatMap((s) => s.tables.map((t) => normalizeText(t.label))))
  return splitTableLabel(label).some((part) => !known.has(part))
}

/** Los lugares que suman las mesas elegidas, para avisar que conviene sumar otra. 0 si alguna no es del plano. */
export function seatsOfLabel(sectors: readonly SeatingSector[], label: string): number {
  const seats = new Map(
    sectors.flatMap((s) => s.tables.map((t) => [normalizeText(t.label), t.seats] as const)),
  )
  let total = 0
  for (const part of splitTableLabel(label)) {
    const n = seats.get(part)
    if (!n) return 0
    total += n
  }
  return total
}

/** Lo que se guarda al confirmar: `undefined` = no se toca. */
export type SeatChange = { tableLabel?: string | null; area?: ReservationArea }

/** Lo elegido en la ventana. */
export type SeatDraft = { sectorId: string | null; label: string }

/** Dónde está sentada una reserva: su mesa, su sector o, donde hay plantas, su planta. */
export type SeatedWhere = {
  table_label: string | null
  area_id?: string | null
  zone: SalonZone | null
}

/** Con qué abre la ventana: lo que la reserva ya tiene. */
export function initialDraft(plan: SeatingPlan | null | undefined, r: SeatedWhere): SeatDraft {
  return {
    sectorId: plan
      ? initialSector(plan.sectors, {
          areaId: r.area_id,
          tableLabel: r.table_label,
          floorName: r.zone ? floorLabel(r.zone) : null,
        })
      : null,
    label: r.table_label ?? '',
  }
}

/** Deja la mesa como la guarda la base: sin espacios de más. */
export function cleanTableLabel(value: string): string {
  return value.trim().replace(/\s+/g, ' ')
}

/**
 * Qué cambió respecto de la reserva. Borrar la mesa se guarda (`null`); no haber elegido sector no borra el que tenía.
 */
export function seatChange(
  draft: SeatDraft,
  r: { table_label: string | null; area_id?: string | null },
  plan: SeatingPlan | null | undefined,
): SeatChange {
  const label = cleanTableLabel(draft.label)
  const sector = plan?.savesSector ? plan.sectors.find((s) => s.id === draft.sectorId) : undefined
  return {
    ...(label === (r.table_label ?? '') ? {} : { tableLabel: label || null }),
    ...(sector && sector.id !== (r.area_id ?? null)
      ? { area: { id: sector.id, name: sector.name, position: sector.position } }
      : {}),
  }
}

/** «2 en mesa 71», «2 en Terraza», «2 personas»: lo que dice el botón. */
export function seatSummary(guests: number, draft: SeatDraft, sectorName: string | null): string {
  const label = cleanTableLabel(draft.label)
  if (label) {
    const many = splitTableLabel(label).length > 1
    return `${guests} en ${many ? 'mesas' : 'mesa'} ${label}`
  }
  if (sectorName) return `${guests} en ${sectorName}`
  return `${guests} ${guests === 1 ? 'persona' : 'personas'}`
}
