/**
 * El catálogo de Compras visto desde una sucursal (docs/features/compras.md › Por sucursal, entrega 2 del 06/12/2026).
 *
 * La lista de insumos, los proveedores y las recetas son del bar. Las zonas del recorrido son de cada sucursal, y dónde se
 * guarda cada insumo, cuánto tiene que haber y los días de entrega de un proveedor pueden ser distintos en cada una
 * (`pur_item_branches`, `pur_supplier_branches`). Puro: lo usan el servidor, el navegador y las pruebas.
 */
import type { PurItem, PurItemPlace, PurSupplier, PurZone } from './types'
import { formatAmount } from './units'

/**
 * Las zonas del recorrido de una sucursal, en su orden. Sin sucursal, todas (como están guardadas). Una zona sin
 * sucursal es de antes de la migración, cuando las zonas eran del bar: entra en todas.
 */
export function zonesAt(zones: readonly PurZone[], branchId: string | null): PurZone[] {
  if (!branchId) return [...zones]
  return zones.filter((zone) => zone.branchId === null || zone.branchId === branchId)
}

/** Dónde se guarda un insumo en una sucursal y cuánto tiene que haber ahí (sin fila: lo de la principal). */
export function placeAt(item: PurItem, branchId: string | null): PurItemPlace {
  const place = branchId ? item.places[branchId] : undefined
  return place ?? { zoneId: item.zoneId, targetQty: item.targetQty }
}

/**
 * El insumo visto desde una sucursal: su zona y su objetivo son los de ella. Con `zoneIds` (las zonas de esa sucursal),
 * una zona que no es de ahí queda en «sin zona».
 */
export function itemAt(
  item: PurItem,
  branchId: string | null,
  zoneIds?: ReadonlySet<string>,
): PurItem {
  if (!branchId) return item
  const place = placeAt(item, branchId)
  const zoneId = place.zoneId && (!zoneIds || zoneIds.has(place.zoneId)) ? place.zoneId : null
  return { ...item, zoneId, targetQty: place.targetQty }
}

/** Los días en que el proveedor le entrega a una sucursal: los suyos, salvo que esa sucursal tenga otros. */
export function weekdaysAt(supplier: PurSupplier, branchId: string | null): number[] {
  return (branchId ? supplier.branchWeekdays[branchId] : undefined) ?? supplier.deliveryWeekdays
}

/** ¿Esta sucursal tiene días de entrega propios con este proveedor? */
export function hasOwnWeekdays(supplier: PurSupplier, branchId: string | null): boolean {
  return branchId !== null && supplier.branchWeekdays[branchId] !== undefined
}

/** El proveedor visto desde una sucursal: sus días de entrega son los de ella. */
export function supplierAt(supplier: PurSupplier, branchId: string | null): PurSupplier {
  if (!hasOwnWeekdays(supplier, branchId)) return supplier
  return { ...supplier, deliveryWeekdays: weekdaysAt(supplier, branchId) }
}

/**
 * El catálogo visto desde una sucursal: sus zonas y, de cada insumo y proveedor, lo de ella. Todo lo que trabaja en una
 * sucursal (el conteo, sus pedidos, sus plazos, la planilla de esa sucursal) lee esto. `null` = como está guardado.
 */
export function catalogAt<
  C extends {
    readonly zones: readonly PurZone[]
    readonly items: readonly PurItem[]
    readonly suppliers: readonly PurSupplier[]
  },
>(catalog: C, branchId: string | null): C {
  if (!branchId) return catalog
  const zones = zonesAt(catalog.zones, branchId)
  const zoneIds = new Set(zones.map((zone) => zone.id))
  return {
    ...catalog,
    zones,
    items: catalog.items.map((item) => itemAt(item, branchId, zoneIds)),
    suppliers: catalog.suppliers.map((supplier) => supplierAt(supplier, branchId)),
  }
}

/**
 * Dónde está un insumo en otra sucursal, para leer al lado de la ficha: «En Cerro: Heladera del patio · 5 kg». Sin zona o
 * sin objetivo lo dice.
 */
export function placeText(
  item: PurItem,
  branch: { id: string; name: string },
  zones: readonly PurZone[],
): string {
  const place = placeAt(item, branch.id)
  const zone = place.zoneId
    ? zones.find((z) => z.id === place.zoneId && z.branchId === branch.id)
    : null
  const target = place.targetQty == null ? 'sin objetivo' : formatAmount(place.targetQty, item.unit)
  return `En ${branch.name}: ${zone ? zone.name : 'sin zona'} · ${target}`
}
