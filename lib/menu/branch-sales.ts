/**
 * Qué se vende en cada sucursal, para el editor de la carta (docs/features/carta-por-sucursal.md › En el panel).
 *
 * Sale de `menu_item_branches`: la misma fila que usan la carta pública, el punto de venta y Carta → Precios. Sin fila,
 * el producto se vende en esa sucursal al precio de la carta. El nombre, la foto, la descripción y el orden son de todo
 * el bar; lo único que cambia por sucursal es si se vende ahí y, si lo tiene, su precio propio.
 *
 * Módulo puro (sin I/O): lo comparten el servidor, el navegador y las pruebas.
 */

/** Una fila de `menu_item_branches`, como llega al editor. */
export type BranchSaleRow = {
  branchId: string
  itemId: string
  available: boolean
  /** El precio propio de esa sucursal. Vacío = el de la carta. */
  priceCents: number | null
  /** Cuándo cambió la fila (ISO): para decir desde cuándo no hay algo. */
  changedAt?: string | null
}

/** Lo que un producto tiene de distinto en una sucursal. */
export type BranchSale = { available: boolean; priceCents: number | null }

/** Las filas por sucursal y producto (`saleKey`). Lo que no está se vende, al precio de la carta. */
export type BranchSales = ReadonlyMap<string, BranchSale>

export function saleKey(branchId: string, itemId: string): string {
  return `${branchId}:${itemId}`
}

export function indexBranchSales(rows: ReadonlyArray<BranchSaleRow>): Map<string, BranchSale> {
  const out = new Map<string, BranchSale>()
  for (const row of rows) {
    out.set(saleKey(row.branchId, row.itemId), {
      available: row.available,
      priceCents: row.priceCents,
    })
  }
  return out
}

/** ¿Se vende en esa sucursal? Sin fila, sí. */
export function isSoldIn(sales: BranchSales, branchId: string, itemId: string): boolean {
  return sales.get(saleKey(branchId, itemId))?.available ?? true
}

/** El precio propio de la sucursal, si lo tiene. */
export function ownPriceIn(sales: BranchSales, branchId: string, itemId: string): number | null {
  return sales.get(saleKey(branchId, itemId))?.priceCents ?? null
}

/** Lo que se cobra en esa sucursal: su precio propio o el de la carta. */
export function priceIn(
  sales: BranchSales,
  branchId: string,
  itemId: string,
  menuCents: number,
): number {
  return ownPriceIn(sales, branchId, itemId) ?? menuCents
}

export type SoldCount = { sold: number; total: number }

/** De estos productos, cuántos se venden en la sucursal. */
export function countSold(
  sales: BranchSales,
  branchId: string,
  itemIds: Iterable<string>,
): SoldCount {
  let sold = 0
  let total = 0
  for (const itemId of itemIds) {
    total += 1
    if (isSoldIn(sales, branchId, itemId)) sold += 1
  }
  return { sold, total }
}

/**
 * Cómo está una categoría en la sucursal: todo se vende, una parte, nada, o está vacía (sin productos que contar).
 */
export type Coverage = 'all' | 'some' | 'none' | 'empty'

export function coverageOf({ sold, total }: SoldCount): Coverage {
  if (total === 0) return 'empty'
  if (sold === total) return 'all'
  if (sold === 0) return 'none'
  return 'some'
}

/** Los productos de una categoría y de todo lo que tiene adentro. */
export function subtreeItemIds(node: SubtreeNode): string[] {
  const out: string[] = []
  const walk = (current: SubtreeNode) => {
    for (const item of current.items) out.push(item.id)
    for (const child of current.children) walk(child)
  }
  walk(node)
  return out
}

export type SubtreeNode = {
  items: ReadonlyArray<{ id: string }>
  children: ReadonlyArray<SubtreeNode>
}

/**
 * Los productos que cambian si se los deja en `available` en la sucursal: los que hoy están distinto. Así «Apagar todo»
 * sobre una categoría a medias escribe solo lo que hace falta, y el aviso cuenta lo que de verdad cambió.
 */
export function itemsToChange(
  sales: BranchSales,
  branchId: string,
  itemIds: Iterable<string>,
  available: boolean,
): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const itemId of itemIds) {
    if (seen.has(itemId)) continue
    seen.add(itemId)
    if (isSoldIn(sales, branchId, itemId) !== available) out.push(itemId)
  }
  return out
}

/** Un cambio optimista: un mapa nuevo con esos productos en `available` en la sucursal (el precio propio queda). */
export function withAvailability(
  sales: BranchSales,
  branchId: string,
  itemIds: Iterable<string>,
  available: boolean,
): Map<string, BranchSale> {
  const out = new Map(sales)
  for (const itemId of itemIds) {
    const key = saleKey(branchId, itemId)
    const before = out.get(key)
    out.set(key, { available, priceCents: before?.priceCents ?? null })
  }
  return out
}

/** Dónde se vende un producto, entre las sucursales que se miran (en su orden). */
export function whereSold<Branch extends { id: string }>(
  sales: BranchSales,
  branches: ReadonlyArray<Branch>,
  itemId: string,
): { sold: Branch[]; missing: Branch[] } {
  const sold: Branch[] = []
  const missing: Branch[] = []
  for (const branch of branches) {
    if (isSoldIn(sales, branch.id, itemId)) sold.push(branch)
    else missing.push(branch)
  }
  return { sold, missing }
}

/** Para la tarjeta de un producto mirando «Todas»: nada si se vende en todas. */
export type WhereSoldNote =
  | { kind: 'only'; branches: string[] }
  | { kind: 'missing'; branches: string[] }
  | { kind: 'nowhere' }

/**
 * La nota corta de dónde se vende, mirando «Todas»:
 * - en todas: nada (lo normal no se anota);
 * - en ninguna: «No se vende en ninguna sucursal»;
 * - en una sola (habiendo varias): «Solo en Alta Córdoba»;
 * - en varias pero no en todas: «No va en Cerro».
 */
export function whereSoldNote<Branch extends { id: string; name: string }>(
  sales: BranchSales,
  branches: ReadonlyArray<Branch>,
  itemId: string,
): WhereSoldNote | null {
  if (branches.length < 2) return null
  const { sold, missing } = whereSold(sales, branches, itemId)
  if (missing.length === 0) return null
  if (sold.length === 0) return { kind: 'nowhere' }
  if (sold.length === 1) return { kind: 'only', branches: sold.map((branch) => branch.name) }
  return { kind: 'missing', branches: missing.map((branch) => branch.name) }
}

/** «Alta Córdoba», «Alta Córdoba y Cerro», «Alta Córdoba, Cerro y Centro». */
export function joinNames(names: ReadonlyArray<string>): string {
  if (names.length <= 1) return names[0] ?? ''
  return `${names.slice(0, -1).join(', ')} y ${names[names.length - 1]}`
}

export function whereSoldText(note: WhereSoldNote): string {
  if (note.kind === 'nowhere') return 'No se vende en ninguna sucursal'
  if (note.kind === 'only') return `Solo en ${joinNames(note.branches)}`
  return `No va en ${joinNames(note.branches)}`
}

/** «1 producto», «12 productos». */
export function productsWord(count: number): string {
  return `${count} producto${count === 1 ? '' : 's'}`
}
