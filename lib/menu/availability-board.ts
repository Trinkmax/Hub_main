import type { BranchRef } from '@/lib/branches/types'
import { type BranchSaleRow, type BranchSales, isSoldIn, saleKey } from './branch-sales'
import { buildCartaRoots, type CartaRoot } from './carta'
import type { MenuCategory, MenuItem } from './queries'
import { buildSearchIndex, type SearchIndex } from './search'
import { buildCategoryTree } from './tree'

/**
 * La carta del que la prende y la apaga (docs/features/roles-y-permisos.md): el encargado saca lo que se terminó y lo
 * vuelve a poner, sin tocar precios ni textos. Puro: lo comparten el servidor, el navegador y las pruebas.
 *
 * Con varias sucursales se prende y se apaga en la que se mira, y lo que está fuera de la carta en todo el bar no aparece:
 * eso lo decide quien la edita. Con una sola, el interruptor es el de la carta misma.
 */

/** La sucursal de mentira de un bar de una sola: se prende y se apaga «en el bar». */
export function wholeBarBranch(name: string, color: string | null): BranchRef {
  return {
    id: 'bar',
    name,
    shortName: null,
    slug: 'bar',
    color: color ?? '#2f5d50',
    address: null,
    position: 0,
    isDefault: true,
    openedOn: null,
    seatCapacity: null,
  }
}

/** Los productos apagados de un bar de una sola sucursal, con la forma de las filas por sucursal. */
export function wholeBarRows(
  items: ReadonlyArray<Pick<MenuItem, 'id' | 'active'>>,
): BranchSaleRow[] {
  return items
    .filter((item) => !item.active)
    .map((item) => ({ branchId: 'bar', itemId: item.id, available: false, priceCents: null }))
}

export type AvailabilityBoard = {
  roots: CartaRoot[]
  index: SearchIndex
  /** Todos los productos, en el orden de la carta. */
  items: BoardEntry[]
}

export type BoardEntry = {
  item: MenuItem
  /** «Comida › Hamburguesas». */
  where: string
}

/** Lo que se puede prender y apagar, como está en la carta: rubros, secciones y productos. */
export function buildAvailabilityBoard(
  menu: { categories: ReadonlyArray<MenuCategory>; items: ReadonlyArray<MenuItem> },
  wholeBar: boolean,
): AvailabilityBoard {
  const roots = buildCartaRoots(
    buildCategoryTree(
      menu.categories.filter((category) => category.active),
      menu.items.filter((item) => wholeBar || item.active),
    ),
  )
  const index = buildSearchIndex(roots)
  return {
    roots,
    index,
    items: index.entries.map((entry) => ({ item: entry.item, where: entry.where })),
  }
}

export type MissingEntry = BoardEntry & {
  /** Desde cuándo no hay (ISO). `null`: se acaba de apagar o no se sabe. */
  since: string | null
}

/**
 * La pizarra de una sucursal: lo que no hay, lo último que se apagó primero.
 *
 * `recent` es lo de los últimos días (lo que se terminó); el resto son los que en esa sucursal no se venden nunca (la
 * cocina del Cerro no hace tallarines) y van plegados.
 */
export function missingIn(
  entries: ReadonlyArray<BoardEntry>,
  sales: BranchSales,
  branchId: string,
  since: ReadonlyMap<string, string>,
  recentFrom: string,
): { recent: MissingEntry[]; older: MissingEntry[] } {
  const all = entries
    .filter((entry) => !isSoldIn(sales, branchId, entry.item.id))
    .map((entry): MissingEntry => {
      return { ...entry, since: since.get(saleKey(branchId, entry.item.id)) ?? null }
    })
    // Lo que se acaba de tocar todavía no tiene hora: va primero.
    .sort((a, b) => (b.since ?? '9999').localeCompare(a.since ?? '9999'))
  return {
    recent: all.filter((entry) => entry.since === null || entry.since >= recentFrom),
    older: all.filter((entry) => entry.since !== null && entry.since < recentFrom),
  }
}

/** Desde cuándo está apagado cada uno, por sucursal y producto (`saleKey`). */
export function missingSince(rows: ReadonlyArray<BranchSaleRow>): Map<string, string> {
  const out = new Map<string, string>()
  for (const row of rows) {
    if (!row.available && row.changedAt) out.set(saleKey(row.branchId, row.itemId), row.changedAt)
  }
  return out
}
