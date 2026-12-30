import type { BranchFilter } from '@/lib/branches/filter'
import {
  branchHasFloors,
  type SegmentBranchScope,
  singleBranchSegmentScope,
} from '@/lib/salon/branch-scope'
import { normalizeText } from '@/lib/salon/operativo'
import {
  NO_SECTOR_LABEL,
  offeredSectors,
  type ReservationSector,
  SECTOR_UNDECIDED_LABEL,
} from '@/lib/salon/sectors'
import { branchById, branchName, isAllBranches, isMultiBranch } from '../../branch'
import { matchByName } from '../actions/_gastos-values'
import type { TexBranch, TexBranchView } from '../types'
import type { FloorWord } from './_words'

/**
 * La sucursal en Reservas (docs/features/sucursales.md). Una reserva y una fecha del calendario son de UNA sucursal, y
 * el cupo también: nunca se suma entre dos, que no comparten sillas. Mirando «Todas», la gente se cuenta junta, cada
 * fila dice de cuál es y el cupo va sucursal por sucursal. Puro.
 */

/** El nombre de la sucursal de una fila, o `null` si no hace falta decirlo (ver `rowBranchTag`). */
export type RowTag = (branchId: string | null | undefined) => string | null

export const NO_TAG: RowTag = () => null

export type AgendaPart = {
  branchId: string | null
  /** Cómo se llama, si hay más de una. */
  name: string | null
  /** Qué reservas, qué eventos y qué cupo leer. Sin sucursales a la vista, todo el bar. */
  scope: SegmentBranchScope | undefined
}

function partOf(view: TexBranchView, branch: TexBranch): AgendaPart {
  return {
    branchId: branch.id,
    name: isMultiBranch(view) ? branch.name : null,
    scope: singleBranchSegmentScope(branch),
  }
}

/** Lo que se mira, sucursal por sucursal: una si mira una, todas las que ve en «Todas». */
export function agendaParts(view: TexBranchView): AgendaPart[] {
  if (isAllBranches(view)) return view.branches.map((branch) => partOf(view, branch))
  const only = branchById(view, view.currentId) ?? view.branches[0]
  return only ? [partOf(view, only)] : [{ branchId: null, name: null, scope: undefined }]
}

/**
 * Todas las que ve la persona, se mire la que se mire: para encontrar algo por su nombre («la de García»). Mirando el
 * Cerro, una reserva de Alta Córdoba también aparece, diciendo de dónde es.
 */
export function seenBranches(view: TexBranchView): BranchFilter {
  if (view.isAll || view.branches.length === 0) return view.filter
  return { ids: view.branches.map((branch) => branch.id) }
}

/** El cupo de una sola sucursal. Sin sucursales a la vista, `undefined`: todo el bar. */
export function branchScopeOf(
  view: TexBranchView,
  branchId: string | null,
): SegmentBranchScope | undefined {
  const branch = branchById(view, branchId)
  return branch ? singleBranchSegmentScope(branch) : undefined
}

/** La sucursal de una fila, si la persona la ve. Sin sucursales a la vista, `null`: la decide la base. */
export function knownBranchId(view: TexBranchView, branchId: string | null | undefined) {
  return branchById(view, branchId)?.id ?? null
}

/** Siempre que haya más de una: para lo que se busca en todas. */
export function anyBranchTag(view: TexBranchView): RowTag {
  return isMultiBranch(view) ? (branchId) => branchName(view, branchId) : NO_TAG
}

// ─── Dónde se sienta ─────────────────────────────────────────────────────────

/**
 * Dónde se reserva. Con plantas se elige Planta Alta o Baja; sin plantas (`branchHasFloors`), un sector del plano. Es
 * lo mismo que ofrece el formulario según la sucursal.
 */
export type ReservationPlace = {
  branchId: string | null
  floors: boolean
  /** El sector pedido, con los lugares que tiene en el plano. */
  sector: Pick<ReservationSector, 'id' | 'name' | 'seats'> | null
}

/** Un bar sin sucursales a la vista: con plantas, como siempre. */
export const WHOLE_BAR_PLACE: ReservationPlace = { branchId: null, floors: true, sector: null }

export function hasFloors(view: TexBranchView, branchId: string | null): boolean {
  const branch = branchById(view, branchId)
  return branch ? branchHasFloors(branch) : true
}

/** «Que quede sin sector»: se puede pedir. */
const NO_SECTOR_WORDS: ReadonlySet<string> = new Set(
  [NO_SECTOR_LABEL, SECTOR_UNDECIDED_LABEL, 'sin sector', 'ninguno'].map(normalizeText),
)

/** El lugar pedido contra lo que tiene la sucursal: una planta donde no hay, o un sector que no existe, se pregunta. */
export function pickPlace(input: {
  view: TexBranchView
  branchId: string | null
  planta?: FloorWord
  sector?: string
  /** Los del plano de esa sucursal, si no tiene plantas. */
  sectors: readonly ReservationSector[]
  /** El que ya tiene la reserva: se puede dejar aunque después lo hayan apagado. */
  currentAreaId?: string | null
}): { ok: true; place: ReservationPlace } | { ok: false; message: string } {
  const { view, branchId, planta, sector } = input
  const floors = hasFloors(view, branchId)
  const where = branchId && isMultiBranch(view) ? `En ${branchName(view, branchId)}` : 'Acá'
  if (floors) {
    if (sector) {
      return {
        ok: false,
        message: `${where} se elige planta (alta o baja), no sector: preguntale cuál.`,
      }
    }
    return { ok: true, place: { branchId, floors, sector: null } }
  }
  const offered = offeredSectors(input.sectors, input.currentAreaId)
  const names = offered.map((item) => item.name).join(', ')
  const options = names
    ? `Los que hay: ${names}. También puede quedar sin ubicar.`
    : 'Todavía no hay sectores para reservar: queda sin ubicar.'
  if (planta) {
    return { ok: false, message: `${where} no hay plantas, hay sectores. ${options}` }
  }
  if (!sector || NO_SECTOR_WORDS.has(normalizeText(sector))) {
    return { ok: true, place: { branchId, floors, sector: null } }
  }
  const match = matchByName(offered, sector)
  if (!match.ok) {
    return {
      ok: false,
      message:
        match.reason === 'many'
          ? `«${sector}» puede ser ${match.options.join(' o ')}: preguntale cuál.`
          : `${where} no hay un sector «${sector}». ${options}`,
    }
  }
  const { id, name, seats } = match.value
  return { ok: true, place: { branchId, floors, sector: { id, name, seats } } }
}
