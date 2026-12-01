/**
 * Los saldos iniciales por sucursal (01/12/2026, pedido de los socios: «no se puede seleccionar una sola
 * sucursal»). Puro: lo usan la página, Tex y las pruebas (`administracion-opening-branches.test.ts`).
 *
 * - Cada sucursal carga los suyos UNA vez: sus cajas y lo que les debía a sus proveedores. La base lo cuida
 *   (`adoc_one_opening_per_branch_uq` + `acc_check_document`).
 * - Una apertura sin sucursal (de antes de separar) vale para todas.
 * - Las cajas de todo el bar (Mercado Pago, el banco) van con los saldos de la principal: tienen un solo saldo y
 *   así no se cargan dos veces. En las otras sucursales se dice dónde van.
 */

export type OpeningBranch = { id: string; name: string; isDefault: boolean }

export type OpeningDoc = {
  id: string
  seq: number | null
  branchId: string | null
  totalCents: number
  createdByName: string | null
  createdAt: string
}

export type OpeningBranchState = {
  branch: OpeningBranch
  /** La apertura que ya tiene (la suya o una de todo el bar); `null` = pendientes. */
  doc: OpeningDoc | null
}

/** La apertura que cubre a esa sucursal: la suya o una sin sucursal. */
export function openingForBranch(docs: readonly OpeningDoc[], branchId: string): OpeningDoc | null {
  return docs.find((d) => d.branchId === branchId) ?? docs.find((d) => d.branchId === null) ?? null
}

/** Cada sucursal (en el orden de siempre: la principal primero) con sus saldos iniciales, si ya los tiene. */
export function openingBranchStates(
  branches: readonly OpeningBranch[],
  docs: readonly OpeningDoc[],
): OpeningBranchState[] {
  return branches.map((branch) => ({ branch, doc: openingForBranch(docs, branch.id) }))
}

/** ¿Ya cargaron todas? (con una de todo el bar, sí). */
export function allBranchesOpened(states: readonly OpeningBranchState[]): boolean {
  return states.length > 0 && states.every((s) => s.doc !== null)
}

type WithBranch = { branchId?: string | null }

/**
 * Las cajas del formulario de una sucursal: las suyas y, en la principal, las de todo el bar. Sin sucursal (un
 * bar de una sola), todas.
 */
export function treasuriesForOpening<T extends WithBranch>(
  treasuries: readonly T[],
  branch: Pick<OpeningBranch, 'id' | 'isDefault'> | null,
): T[] {
  if (!branch) return [...treasuries]
  return treasuries.filter((t) => (t.branchId ? t.branchId === branch.id : branch.isDefault))
}

/** Las de todo el bar que NO entran en el formulario de esta sucursal (van con la principal). */
export function sharedTreasuriesElsewhere<T extends WithBranch & { name: string }>(
  treasuries: readonly T[],
  branch: Pick<OpeningBranch, 'isDefault'> | null,
): T[] {
  if (!branch || branch.isDefault) return []
  return treasuries.filter((t) => !t.branchId)
}

/** «Mercado Pago», «Mercado Pago y BBVA», «Mercado Pago, BBVA y Galicia». */
export function namesList(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? ''
  return `${names.slice(0, -1).join(', ')} y ${names.at(-1)}`
}
