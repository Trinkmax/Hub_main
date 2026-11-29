/**
 * El cierre del día es de UNA sucursal (entrega 2 de «Administración por sucursal»): hay un solo cierre por
 * sucursal por día y turno. Con una sucursal elegida arriba, es esa; mirando «Todas», la pantalla pide de cuál es
 * (`BranchField`) y la vuelve a pedir con `?sucursal=` (no toca lo que eligió el dispositivo, como el cupo del
 * salón). Puro: lo usan la página y las pruebas.
 */

import { missingDays } from '@/components/administracion/cajas-ventas/closes'
import { hrefWith } from '@/components/administracion/cajas-ventas/periods'
import { missingCloseDays, type ProjectionSourceDay } from '@/lib/accounting/projection'
import type { BranchRef, BranchScope } from '@/lib/branches/types'

export type CloseBranch = {
  /** La sucursal del cierre; `null` mirando «Todas» (se elige) o en un bar sin sucursales. */
  branch: Pick<BranchRef, 'id' | 'name' | 'slug'> | null
  /** Mirando «Todas» con varias sucursales: el cierre todavía no tiene sucursal y se elige acá. */
  choosing: boolean
  /** El selector de sucursal se ve en la pantalla: mirando «Todas», o si se llegó eligiendo acá. */
  picker: boolean
  /** El `?sucursal=` que conservan los links de la pantalla (se llegó eligiendo acá); `null`: ninguno. */
  keep: string | null
}

export function closeBranchOf(
  scope: Pick<BranchScope, 'isAll' | 'multi' | 'current' | 'source'>,
): CloseBranch {
  const branch = scope.isAll ? null : scope.current
  const choosing = scope.isAll && scope.multi
  const fromLink = branch !== null && scope.multi && scope.source === 'param'
  return {
    branch: branch ? { id: branch.id, name: branch.name, slug: branch.slug } : null,
    choosing,
    picker: choosing || fromLink,
    keep: fromLink && branch ? branch.slug : null,
  }
}

/** El cierre de un día, conservando la sucursal que se eligió en la pantalla. */
export function closeDayHref(base: string, day: string, keep: string | null): string {
  return hrefWith(`${base}/ventas/cierre`, { fecha: day, sucursal: keep })
}

/**
 * Los días que le faltan a la sucursal del cierre (los de los últimos 30 días, del más viejo al más nuevo).
 * Con `closes_due` (`due`) manda la base: una sucursal debe cierres desde que abrió o desde su primer cierre (el
 * Cerro no debe nada hasta cargar el primero). Sin él (una base de antes, o si la lectura falló), como siempre:
 * los días sin cierre desde el arranque de los libros (`closedDays`). Mirando «Todas», los días a los que les
 * falta el de alguna sucursal.
 */
export function closeMissingDays(input: {
  due: ReadonlyArray<Pick<ProjectionSourceDay, 'day' | 'closes' | 'closesDue'>> | null
  closedDays: ReadonlySet<string> | null
  booksStart: string
  serviceDay: string
}): string[] {
  const fromDue = input.due ? missingCloseDays(input.due, input.serviceDay) : null
  if (fromDue) return fromDue
  if (!input.closedDays) return []
  return missingDays({
    closedDays: input.closedDays,
    booksStart: input.booksStart,
    serviceDay: input.serviceDay,
  })
}

/** «El Cerro no tiene caja en efectivo. Creala en Ajustes › Cajas.» */
export function noCashBoxText(branchName: string | null): string {
  return `${branchName?.trim() || 'Esta sucursal'} no tiene caja en efectivo. Creala en Ajustes › Cajas.`
}
