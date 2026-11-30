/**
 * El sector del plano en las reservas (docs/reservas.md › «El sector del plano»).
 *
 * Pedido de Nacho (30/11/2026): «que en la sección de reservas aparezca para seleccionar los sectores del Cerro;
 * en Alta Córdoba podés seleccionar abajo o arriba, acá en el Cerro no se puede. Esto debe estar todo conectado:
 * los sectores del Cerro son los que están cargados».
 *
 * - Los sectores son los del plano de la sucursal (`floor_plan_areas`), no una lista aparte que se desactualice:
 *   el mismo nombre, el mismo orden de las pestañas y los lugares de sus mesas.
 * - Una sucursal con plantas (Alta Córdoba) sigue con Planta Alta / Planta Baja: ahí no se ofrecen sectores.
 * - El sector es opcional: sin elegirlo la reserva queda «Sin ubicar», que se ve en todos lados y se asigna después
 *   (igual que una reserva de evento sin planta en Alta Córdoba).
 * - Los lugares de un sector orientan, no frenan: pasarse se avisa y se guarda igual (como el cupo del servicio).
 *
 * Puro (sin supabase ni react): lo usan el alta, la ficha rápida, el operativo, la lista, el mapa y las pruebas.
 */

/** Un sector del plano tal como se ofrece al reservar. */
export type ReservationSector = {
  id: string
  name: string
  /** El orden de las pestañas del plano. */
  position: number
  /** Lugares: las sillas de las mesas prendidas que están dibujadas en el sector. */
  seats: number
  /** Mesas prendidas dibujadas en el sector. */
  tables: number
  /** ¿Se ofrece al reservar? Se cambia en los ajustes del sector, en el plano (`floor_plan_areas.reservable`). */
  reservable: boolean
}

/** Los sectores de cada sucursal (id de sucursal → sus sectores, en el orden del plano). */
export type SectorsByBranch = Readonly<Record<string, ReadonlyArray<ReservationSector>>>

/** El sector de una reserva tal como viene en su join (`area:floor_plan_areas(id, name, position)`). */
export type ReservationArea = { id: string; name: string; position: number }

/** El orden de las pestañas del plano; si empatan, por nombre. */
export function sortSectors<T extends { position: number; name: string }>(
  sectors: readonly T[],
): T[] {
  return [...sectors].sort(
    (a, b) =>
      a.position - b.position || a.name.localeCompare(b.name, 'es', { sensitivity: 'base' }),
  )
}

/**
 * Los sectores que se ofrecen al reservar: los que el plano marca para reservar, más el que la reserva ya tiene
 * aunque después lo hayan apagado (editarla no le saca el sector sin que nadie lo decida).
 */
export function offeredSectors(
  sectors: ReadonlyArray<ReservationSector> | undefined,
  currentAreaId?: string | null,
): ReservationSector[] {
  if (!sectors) return []
  return sortSectors(sectors.filter((s) => s.reservable || s.id === currentAreaId))
}

/** «Sin ubicar»: la reserva todavía no tiene sector. Es el mismo nombre que usa Alta Córdoba para el evento sin planta. */
export const NO_SECTOR_LABEL = 'Sin ubicar'

/**
 * El filtro de la lista y de «Exportar» por sector: `?sector=<id>` o `?sector=sin` (las que no tienen sector). En la
 * consulta, «sin» viaja como este valor.
 */
export const SECTOR_FILTER_NONE = 'none'

/** Lee `?sector=` de la URL: un id de sector o «sin». Lo demás se ignora (un link roto no rompe la pantalla). */
export function parseSectorParam(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const value = raw.trim().toLowerCase()
  if (value === 'sin') return SECTOR_FILTER_NONE
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value)
    ? value
    : undefined
}

/** Lo inverso: el valor del filtro como va en la URL. */
export function sectorParamOf(area: string | undefined): string | undefined {
  if (!area) return undefined
  return area === SECTOR_FILTER_NONE ? 'sin' : area
}

/** La opción de no elegir sector todavía (el cliente no sabe, o lo decide la anfitriona al llegar). */
export const SECTOR_UNDECIDED_LABEL = 'A definir'

/** La pregunta del alta. */
export const SECTOR_QUESTION = '¿En qué sector?'

export type SectorTone = 'idle' | 'ok' | 'warn' | 'over'

export type SectorFill = {
  people: number
  seats: number
  tone: SectorTone
  /** Cuánto de la barra se llena (0 a 1). Sin lugares en el plano, 0: no hay contra qué medir. */
  ratio: number
  /** Personas de más (0 si entra). */
  excess: number
}

/**
 * Cómo viene un sector en un servicio: la gente reservada contra sus lugares.
 *
 * - Sin gente: `idle`. Pasado: `over`. Al 90 % o más: `warn` (en enteros, para que 18 de 20 no dependa de un float).
 * - Un sector sin mesas en el plano (0 lugares) no tiene tope: se cuenta la gente y listo.
 */
export function sectorFill(people: number, seats: number): SectorFill {
  const p = Number.isFinite(people) && people > 0 ? Math.floor(people) : 0
  const s = Number.isFinite(seats) && seats > 0 ? Math.floor(seats) : 0
  if (p === 0) return { people: 0, seats: s, tone: 'idle', ratio: 0, excess: 0 }
  if (s === 0) return { people: p, seats: 0, tone: 'ok', ratio: 0, excess: 0 }
  const ratio = Math.min(1, p / s)
  if (p > s) return { people: p, seats: s, tone: 'over', ratio, excess: p - s }
  if (p * 10 >= s * 9) return { people: p, seats: s, tone: 'warn', ratio, excess: 0 }
  return { people: p, seats: s, tone: 'ok', ratio, excess: 0 }
}

/** «12 de 20» · «Sin mesas» si el sector no tiene mesas en el plano y nadie reservado. */
export function sectorFillLabel(fill: SectorFill): string {
  if (fill.seats === 0)
    return fill.people > 0 ? `${fill.people} reservados` : 'Sin mesas en el plano'
  return `${fill.people} de ${fill.seats}`
}

/** Para el lector de pantalla: «Terraza: 12 personas de 20 lugares en la cena». */
export function sectorFillAria(
  name: string,
  fill: SectorFill,
  segmentLabel: string | null,
): string {
  const where = segmentLabel ? ` en ${segmentLabel}` : ''
  const people = `${fill.people} ${fill.people === 1 ? 'persona' : 'personas'}`
  if (fill.seats === 0) return `${name}: ${people}${where}`
  const over = fill.excess > 0 ? `, ${fill.excess} de más` : ''
  return `${name}: ${people} de ${fill.seats} lugares${where}${over}`
}

/**
 * «Terraza 20 · Patio 34 · Sin ubicar 6»: la gente de un servicio por sector, en el orden del plano.
 *
 * Solo los sectores con gente (con siete sectores la línea no entra y un 0 no ayuda a armar nada); «Sin ubicar»
 * es la gente del servicio que todavía no tiene sector, solo si hay alguien. Un sector que ya no está en la lista
 * (lo borraron del plano después de cargar la reserva) no se nombra: su gente cae en «Sin ubicar», que es lo que la
 * base guarda cuando se borra un sector.
 */
export function sectorBreakdown(
  byArea: Readonly<Record<string, number>>,
  sectors: ReadonlyArray<Pick<ReservationArea, 'id' | 'name' | 'position'>>,
  people: number,
): string {
  let placed = 0
  const parts: string[] = []
  for (const sector of sortSectors(sectors)) {
    const n = byArea[sector.id] ?? 0
    if (n <= 0) continue
    placed += n
    parts.push(`${sector.name} ${n}`)
  }
  const unplaced = Math.max(0, people - placed)
  if (unplaced > 0) parts.push(`${NO_SECTOR_LABEL} ${unplaced}`)
  return parts.join(' · ')
}

/**
 * Los sectores que aparecen en un grupo de reservas (los de su join), sin repetir y en el orden del plano. Alcanza
 * para nombrarlos en un resumen sin pedir el plano aparte.
 */
export function sectorsOfReservations(
  rows: ReadonlyArray<{ area?: ReservationArea | null }>,
): ReservationArea[] {
  const byId = new Map<string, ReservationArea>()
  for (const r of rows) {
    if (r.area && !byId.has(r.area.id)) byId.set(r.area.id, r.area)
  }
  return sortSectors([...byId.values()])
}

/** El sector de una reserva por su id, entre los de su sucursal. */
export function sectorById<T extends { id: string }>(
  sectors: ReadonlyArray<T> | undefined,
  id: string | null | undefined,
): T | null {
  if (!id || !sectors) return null
  return sectors.find((s) => s.id === id) ?? null
}
