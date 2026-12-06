import 'server-only'
import type { createClient } from '@/lib/supabase/server'
import { hasOwnWeekdays } from './branch-catalog'
import type { PurItem, PurSupplier } from './types'

/**
 * Lo de una sucursal para lo que se lee de a poco (un pedido, un renglón): la zona y el objetivo de cada insumo y los días
 * en que le entrega un proveedor (docs/features/compras.md › Por sucursal, entrega 2). Lo que lee el catálogo entero usa
 * `catalogAt`. Sin sucursal (un bar de antes de las sucursales: la base pone la principal), lo guardado, que es lo de la
 * principal.
 */

type Db = Awaited<ReturnType<typeof createClient>>

/** La tabla todavía no existe (la migración `compras_zonas_por_sucursal` no se aplicó): se queda lo de la principal. */
function missingTable(error: { code?: string } | null): boolean {
  return error?.code === '42P01' || error?.code === 'PGRST205'
}

type PlaceRow = { item_id: string; zone_id: string | null; target_qty: number | null }

/** Hasta tantos ids van en la lista `in.(…)`; con más, la dirección no entra (lib/accounting/context.ts usa 100). */
const IN_LIST_MAX = 50
/** PostgREST corta en 1.000 filas por pedido. */
const PAGE_ROWS = 1_000

/** Las filas de una sucursal: de los insumos pedidos, o (si son muchos) todas, de a páginas. */
async function placeRows(
  db: Db,
  tenantId: string,
  itemIds: readonly string[],
  branchId: string,
): Promise<{ rows: PlaceRow[]; error: { code?: string } | null }> {
  const base = () =>
    db
      .from('pur_item_branches')
      .select('item_id, zone_id, target_qty')
      .eq('tenant_id', tenantId)
      .eq('branch_id', branchId)
  if (itemIds.length <= IN_LIST_MAX) {
    const { data, error } = await base().in('item_id', [...itemIds])
    return { rows: (data ?? []) as PlaceRow[], error }
  }
  const rows: PlaceRow[] = []
  for (let from = 0; from < 50 * PAGE_ROWS; from += PAGE_ROWS) {
    const { data, error } = await base()
      .order('item_id')
      .range(from, from + PAGE_ROWS - 1)
    if (error) return { rows, error }
    rows.push(...((data ?? []) as PlaceRow[]))
    if (!data || data.length < PAGE_ROWS) break
  }
  return { rows, error: null }
}

/** Los insumos vistos desde una sucursal: su zona y su objetivo son los de ella. */
export async function itemsAt(
  db: Db,
  tenantId: string,
  items: readonly PurItem[],
  branchId: string | null,
): Promise<PurItem[]> {
  if (!branchId || !items.length) return [...items]
  const { rows: data, error } = await placeRows(
    db,
    tenantId,
    items.map((item) => item.id),
    branchId,
  )
  if (error) {
    if (missingTable(error)) return [...items]
    console.error('[purchasing.itemsAt]', { code: error.code })
    throw new Error('No se pudo leer dónde se guarda cada insumo.')
  }
  const byItem = new Map(data.map((row) => [row.item_id, row]))
  return items.map((item) => {
    const row = byItem.get(item.id)
    if (!row) return item
    return {
      ...item,
      zoneId: row.zone_id,
      targetQty: row.target_qty == null ? null : Number(row.target_qty),
      places: {
        ...item.places,
        [branchId]: {
          zoneId: row.zone_id,
          targetQty: row.target_qty == null ? null : Number(row.target_qty),
        },
      },
    }
  })
}

/** El proveedor visto desde una sucursal: si ella tiene días de entrega propios, esos. */
export async function supplierAtBranch(
  db: Db,
  tenantId: string,
  supplier: PurSupplier,
  branchId: string | null,
): Promise<PurSupplier> {
  if (!branchId) return supplier
  if (hasOwnWeekdays(supplier, branchId)) {
    return { ...supplier, deliveryWeekdays: supplier.branchWeekdays[branchId] ?? [] }
  }
  const { data, error } = await db
    .from('pur_supplier_branches')
    .select('delivery_weekdays')
    .eq('tenant_id', tenantId)
    .eq('supplier_id', supplier.id)
    .eq('branch_id', branchId)
    .maybeSingle()
  if (error) {
    if (missingTable(error)) return supplier
    console.error('[purchasing.supplierAtBranch]', { code: error.code })
    throw new Error('No se pudieron leer los días de entrega.')
  }
  if (!data) return supplier
  const days = (data.delivery_weekdays ?? []).map(Number)
  return {
    ...supplier,
    deliveryWeekdays: days,
    branchWeekdays: { ...supplier.branchWeekdays, [branchId]: days },
  }
}
