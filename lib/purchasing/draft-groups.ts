import type { PurItem, PurOrder, PurOrderLine, PurSupplier, PurZone } from './types'
import { formatAmount } from './units'

/**
 * La planilla de «Para revisar y mandar» (docs/features/compras.md): todos los productos de una sucursal, uno por renglón,
 * ordenados por proveedor. Puro: lo que se toca (una cantidad, otro proveedor) se ve en el momento y la base lo confirma.
 */

export type DraftRow = {
  line: PurOrderLine
  /** El pedido en el que está guardado hoy. */
  orderId: string
  /** El proveedor con el que se lo ve: el del pedido o el que se acaba de elegir. */
  supplierId: string | null
  /** El de siempre del insumo: si es otro, este cambio es solo por esta vez. */
  usualSupplierId: string | null
  zone: string | null
  /** Cuánto se pide, en presentaciones, con lo recién tocado. `null` = a definir; 0 = no se pide. */
  packs: number | null
  /** Se acaba de mover y todavía no se guardó. */
  moving: boolean
}

export type DraftGroup = {
  /** El id del pedido o, si todavía no tiene uno, `nuevo:<proveedor>`. */
  key: string
  supplier: PurSupplier | null
  /** El pedido para revisar de ese proveedor. `null`: se le está armando. */
  order: PurOrder | null
  rows: DraftRow[]
}

/** Lo que se tocó y todavía no volvió de la base. */
export type DraftTouched = {
  packs: ReadonlyMap<string, number | null>
  /** Renglón → a qué proveedor pasó (`null` = sin proveedor). */
  moves: ReadonlyMap<string, string | null>
}

export const NOTHING_TOUCHED: DraftTouched = { packs: new Map(), moves: new Map() }

/** El último pedido para revisar de cada proveedor: es al que la base le suma lo que se mueve. */
function ordersBySupplier(orders: readonly PurOrder[]): Map<string | null, PurOrder> {
  const out = new Map<string | null, PurOrder>()
  for (const order of orders) {
    const known = out.get(order.supplierId)
    if (!known || order.createdAt > known.createdAt) out.set(order.supplierId, order)
  }
  return out
}

/**
 * Los pedidos para revisar de una sucursal como la planilla: lo que no tiene proveedor va primero (es lo que hay que
 * resolver) y después cada proveedor, por nombre, con sus productos en el orden del recorrido. Un renglón al que se le
 * cambió el proveedor ya aparece con los del nuevo.
 */
export function draftGroups(input: {
  orders: readonly PurOrder[]
  suppliers: readonly PurSupplier[]
  items: readonly PurItem[]
  zones: readonly PurZone[]
  touched?: DraftTouched
}): DraftGroup[] {
  const { orders, touched = NOTHING_TOUCHED } = input
  const suppliers = new Map(input.suppliers.map((supplier) => [supplier.id, supplier]))
  const items = new Map(input.items.map((item) => [item.id, item]))
  const zones = new Map(input.zones.map((zone) => [zone.id, zone.name]))
  const target = ordersBySupplier(orders)

  const groups = new Map<string, DraftGroup>()
  const groupFor = (order: PurOrder | null, supplierId: string | null): DraftGroup => {
    const key = order?.id ?? `nuevo:${supplierId ?? ''}`
    const known = groups.get(key)
    if (known) return known
    const created: DraftGroup = {
      key,
      supplier: supplierId ? (suppliers.get(supplierId) ?? null) : null,
      order,
      rows: [],
    }
    groups.set(key, created)
    return created
  }

  const moved: DraftRow[] = []
  for (const order of orders) {
    for (const line of order.lines) {
      const item = line.itemId ? items.get(line.itemId) : undefined
      const goes = touched.moves.get(line.id)
      const moving = goes !== undefined && goes !== order.supplierId
      const row: DraftRow = {
        line,
        orderId: order.id,
        supplierId: moving ? goes : order.supplierId,
        usualSupplierId: item?.supplierId ?? null,
        zone: item?.zoneId ? (zones.get(item.zoneId) ?? null) : null,
        packs: touched.packs.has(line.id)
          ? (touched.packs.get(line.id) ?? null)
          : line.orderedPacks,
        moving,
      }
      if (moving) moved.push(row)
      else groupFor(order, order.supplierId).rows.push(row)
    }
  }
  // Al final de los de su proveedor nuevo, como los va a guardar la base.
  for (const row of moved) {
    groupFor(target.get(row.supplierId) ?? null, row.supplierId).rows.push(row)
  }

  return [...groups.values()]
    .filter((group) => group.rows.length > 0)
    .sort((a, b) => {
      const an = a.supplier?.name
      const bn = b.supplier?.name
      if (an === undefined || bn === undefined) return an === bn ? 0 : an === undefined ? -1 : 1
      return an.localeCompare(bn, 'es') || a.key.localeCompare(b.key)
    })
}

/** «2,5 kg», «≈ 3 kg», «no se contó»: lo que hay según el último conteo. */
export function hayText(line: PurOrderLine): string {
  if (line.addedByHand && line.countState == null) return '–'
  switch (line.countState) {
    case null:
      return 'no se contó'
    case 'enough':
      return 'alcanza'
    case 'none':
      return formatAmount(0, line.unit)
    case 'low':
      return `≈ ${formatAmount(line.countedQty, line.unit)}`
    default:
      return formatAmount(line.countedQty, line.unit)
  }
}

/** Lo que falta para poder dar el OK, o `null` si ya se puede. */
export function okProblem(group: DraftGroup): string | null {
  if (!group.supplier) return 'Elegile un proveedor a cada producto.'
  const missing = group.rows.filter((row) => row.packs == null).map((row) => row.line.name)
  if (missing.length > 0) return `Falta cuánto pedir de ${missing.join(', ')}.`
  if (!group.rows.some((row) => (row.packs ?? 0) > 0)) {
    return 'No hay nada para pedirle: usá «Hoy no pido».'
  }
  return null
}
