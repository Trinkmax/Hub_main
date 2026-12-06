import 'server-only'
import {
  applyBranchFilter,
  type BranchFilter,
  inBranchFilter,
  WHOLE_BAR,
} from '@/lib/branches/filter'
import type { BranchRef } from '@/lib/branches/types'
import { addDays, todayInCordoba } from '@/lib/dates'
import { createClient } from '@/lib/supabase/server'
import { catalogAt } from './branch-catalog'
import { type DataIssue, dataIssues } from './checks'
import {
  type EventDeadline,
  eventDeadlines,
  type SentCount,
  upcomingCounts,
  weekDeadlines,
} from './deadlines'
import { computeEventNeeds, type EventNeeds, type PlannedEvent, planEvent } from './events'
import {
  toCalendarEvent,
  toCount,
  toCountLine,
  toEventPlan,
  toItem,
  toOrder,
  toRecipe,
  toSettings,
  toSupplier,
  toZone,
} from './rows'
import { itemsForCount } from './suggest'
import {
  type CalendarEvent,
  type Catalog,
  expectedPacks,
  type OrderStatus,
  type PurCount,
  type PurCountLine,
  type PurEventPlan,
  type PurItem,
  type PurOrder,
  type PurSettings,
  type PurSupplier,
} from './types'
import { packsToUnits, roundQty } from './units'
import { deliveryPlaces } from './whatsapp'

/**
 * Lecturas de Compras con la sesión de quien mira (RLS: dueño, cocina y caja). Las páginas ya validaron el
 * rol con `requireRole`; la base lo vuelve a decidir.
 *
 * Por sucursal (docs/features/compras.md › Por sucursal): los conteos, los pedidos y las fechas del calendario
 * son de cada sucursal; la lista de insumos, los proveedores, las recetas y los ajustes son del bar. Las zonas,
 * dónde se guarda cada insumo, su objetivo y los días de entrega de un proveedor pueden ser de cada sucursal
 * (entrega 2, 06/12/2026): `getCatalog` los trae todos y `catalogAt` arma lo de una. Las lecturas de lo que es
 * por sucursal reciben el `BranchFilter` de la pantalla (`WHOLE_BAR` = todo el bar).
 */

/** La sucursal única que pide un filtro, o `null` si son varias o todo el bar. */
function singleBranch(filter: BranchFilter): string | null {
  return filter.ids !== null && filter.ids.length === 1 ? (filter.ids[0] ?? null) : null
}

export type { Catalog } from './types'

function fail(what: string, error: { code?: string; message?: string } | null): never {
  console.error(`[purchasing.${what}]`, { code: error?.code })
  throw new Error(`No se pudo leer ${what}.`)
}

/** La tabla todavía no existe (la migración `compras_zonas_por_sucursal` no se aplicó): se lee como vacía. */
function missingTable(error: { code?: string } | null): boolean {
  return error?.code === '42P01' || error?.code === 'PGRST205'
}

type ReadError = { code?: string; message?: string }

/** PostgREST corta en 1.000 filas por pedido; zona y objetivo por sucursal las pasan rápido (400 insumos × 3 sucursales). */
const PAGE_ROWS = 1_000

async function allRows<Row>(
  page: (from: number, to: number) => PromiseLike<{ data: Row[] | null; error: ReadError | null }>,
): Promise<{ rows: Row[]; error: ReadError | null }> {
  const rows: Row[] = []
  for (let from = 0; from < 50 * PAGE_ROWS; from += PAGE_ROWS) {
    const { data, error } = await page(from, from + PAGE_ROWS - 1)
    if (error) return { rows, error }
    rows.push(...(data ?? []))
    if (!data || data.length < PAGE_ROWS) break
  }
  return { rows, error: null }
}

export async function getCatalog(tenantId: string): Promise<Catalog> {
  const db = await createClient()
  const [settings, zones, suppliers, items, recipes, places, supplierDays] = await Promise.all([
    db.from('pur_settings').select('*').eq('tenant_id', tenantId).maybeSingle(),
    db.from('pur_zones').select('*').eq('tenant_id', tenantId).order('sort_order').order('name'),
    db.from('pur_suppliers').select('*').eq('tenant_id', tenantId).order('name'),
    db.from('pur_items').select('*').eq('tenant_id', tenantId).order('name'),
    db.from('pur_recipes').select('*, pur_recipe_lines(*)').eq('tenant_id', tenantId).order('name'),
    // Dónde se guarda cada insumo y cuánto tiene que haber, en cada sucursal.
    allRows<{
      item_id: string
      branch_id: string
      zone_id: string | null
      target_qty: number | null
    }>((from, to) =>
      db
        .from('pur_item_branches')
        .select('item_id, branch_id, zone_id, target_qty')
        .eq('tenant_id', tenantId)
        .order('item_id')
        .order('branch_id')
        .range(from, to),
    ),
    // Los días de entrega de cada proveedor en una sucursal, si no son los suyos.
    db
      .from('pur_supplier_branches')
      .select('supplier_id, branch_id, delivery_weekdays')
      .eq('tenant_id', tenantId),
  ])
  if (settings.error) fail('los ajustes', settings.error)
  if (zones.error) fail('las zonas', zones.error)
  if (suppliers.error) fail('los proveedores', suppliers.error)
  if (items.error) fail('los insumos', items.error)
  if (recipes.error) fail('las recetas', recipes.error)
  if (places.error && !missingTable(places.error)) fail('dónde se guarda cada insumo', places.error)
  if (supplierDays.error && !missingTable(supplierDays.error)) {
    fail('los días de entrega de cada sucursal', supplierDays.error)
  }
  const itemList = items.data.map(toItem)
  const byItem = new Map(itemList.map((item) => [item.id, item]))
  for (const row of places.rows) {
    const item = byItem.get(row.item_id)
    if (!item) continue
    item.places[row.branch_id] = {
      zoneId: row.zone_id,
      targetQty: row.target_qty == null ? null : Number(row.target_qty),
    }
  }
  const supplierList = suppliers.data.map(toSupplier)
  const bySupplier = new Map(supplierList.map((supplier) => [supplier.id, supplier]))
  for (const row of supplierDays.data ?? []) {
    const supplier = bySupplier.get(row.supplier_id)
    if (supplier) supplier.branchWeekdays[row.branch_id] = (row.delivery_weekdays ?? []).map(Number)
  }
  return {
    settings: toSettings(settings.data),
    zones: zones.data.map(toZone),
    suppliers: supplierList,
    items: itemList,
    recipes: recipes.data.map(toRecipe),
  }
}

/** Las fechas del calendario entre dos días (de las sucursales que se miran), con sus planes (variante y personas). */
export async function getEventsBetween(
  tenantId: string,
  from: string,
  to: string,
  branch: BranchFilter = WHOLE_BAR,
): Promise<{ events: CalendarEvent[]; plans: PurEventPlan[] }> {
  const db = await createClient()
  const only = singleBranch(branch)
  const { data, error } = await db.rpc('pur_events_between', {
    p_tenant_id: tenantId,
    p_from: from,
    p_to: to,
    ...(only ? { p_branch_id: only } : {}),
  })
  if (error) fail('el calendario', error)
  const events: CalendarEvent[] = []
  for (const row of data ?? []) {
    const event = toCalendarEvent(row)
    // Varias sucursales (no todas): la base las trae todas y acá se recortan.
    if (only || inBranchFilter(event.branchId, branch)) events.push(event)
  }
  if (!events.length) return { events, plans: [] }
  const plans = await db
    .from('pur_event_plans')
    .select('*')
    .eq('tenant_id', tenantId)
    .in(
      'scheduled_event_id',
      events.map((e) => e.id),
    )
  if (plans.error) fail('los planes de los eventos', plans.error)
  return { events, plans: plans.data.map(toEventPlan) }
}

/**
 * Lo que ya está pedido y no llegó, por insumo y en su unidad (para no pedirlo dos veces). De la sucursal que
 * cuenta: lo que viene al Cerro no le falta a Alta Córdoba.
 */
export async function getInTransit(
  tenantId: string,
  branch: BranchFilter = WHOLE_BAR,
): Promise<Map<string, number>> {
  const db = await createClient()
  const query = db
    .from('pur_orders')
    .select('id, status, pur_order_lines(item_id, ordered_packs, confirmed_packs, pack_size)')
    .eq('tenant_id', tenantId)
    .in('status', ['sent', 'confirmed'])
  const { data, error } = await applyBranchFilter(query, branch)
  if (error) fail('lo que está en camino', error)
  const out = new Map<string, number>()
  for (const order of data ?? []) {
    for (const line of order.pur_order_lines ?? []) {
      if (!line.item_id) continue
      const packs = expectedPacks({
        confirmedPacks: line.confirmed_packs == null ? null : Number(line.confirmed_packs),
        orderedPacks: line.ordered_packs == null ? null : Number(line.ordered_packs),
      })
      if (packs <= 0) continue
      const units = packsToUnits(packs, line.pack_size == null ? null : Number(line.pack_size))
      out.set(line.item_id, roundQty((out.get(line.item_id) ?? 0) + units))
    }
  }
  return out
}

/** El último día en que se contó cada insumo, en los conteos enviados de los últimos 45 días. */
export async function getLastCounted(
  tenantId: string,
  today: string,
  branch: BranchFilter = WHOLE_BAR,
): Promise<Map<string, string>> {
  const db = await createClient()
  const query = db
    .from('pur_counts')
    .select('count_date, pur_count_lines(item_id)')
    .eq('tenant_id', tenantId)
    .eq('status', 'sent')
    .gte('count_date', addDays(today, -45))
  const { data, error } = await applyBranchFilter(query, branch).order('count_date', {
    ascending: false,
  })
  if (error) fail('los conteos anteriores', error)
  const out = new Map<string, string>()
  for (const count of data ?? []) {
    for (const line of count.pur_count_lines ?? []) {
      if (!out.has(line.item_id)) out.set(line.item_id, count.count_date)
    }
  }
  return out
}

/** El conteo abierto de una sucursal (hay uno por sucursal como mucho: `pur_counts_one_open`). */
export async function getOpenCount(tenantId: string, branchId: string): Promise<PurCount | null> {
  const db = await createClient()
  const { data, error } = await db
    .from('pur_counts')
    .select('*')
    .eq('tenant_id', tenantId)
    .eq('branch_id', branchId)
    .eq('status', 'open')
    .maybeSingle()
  if (error) fail('el conteo abierto', error)
  return data ? toCount(data) : null
}

/** Los conteos abiertos de las sucursales que se miran (en «Todas», uno por sucursal como mucho). */
export async function getOpenCounts(
  tenantId: string,
  branch: BranchFilter = WHOLE_BAR,
): Promise<PurCount[]> {
  const db = await createClient()
  const query = db.from('pur_counts').select('*').eq('tenant_id', tenantId).eq('status', 'open')
  const { data, error } = await applyBranchFilter(query, branch)
  if (error) fail('los conteos abiertos', error)
  return (data ?? []).map(toCount)
}

/** Los conteos mandados de las últimas dos semanas, con su ventana de eventos (el más nuevo primero). */
export async function getRecentSentCounts(
  tenantId: string,
  branch: BranchFilter = WHOLE_BAR,
): Promise<Array<SentCount & { branchId: string }>> {
  const db = await createClient()
  const query = db
    .from('pur_counts')
    .select('id, branch_id, count_date, events_until')
    .eq('tenant_id', tenantId)
    .eq('status', 'sent')
    .gte('count_date', addDays(todayInCordoba(), -14))
  const { data, error } = await applyBranchFilter(query, branch)
    .order('count_date', { ascending: false })
    .limit(20)
  if (error) fail('los conteos mandados', error)
  return (data ?? []).map((c) => ({
    id: c.id,
    branchId: c.branch_id,
    countDate: c.count_date,
    eventsUntil: c.events_until,
  }))
}

export async function getCountWithLines(
  tenantId: string,
  countId: string,
): Promise<{ count: PurCount; lines: PurCountLine[] } | null> {
  const db = await createClient()
  const [count, lines] = await Promise.all([
    db.from('pur_counts').select('*').eq('tenant_id', tenantId).eq('id', countId).maybeSingle(),
    db
      .from('pur_count_lines')
      .select('item_id, state, quantity')
      .eq('tenant_id', tenantId)
      .eq('count_id', countId),
  ])
  if (count.error) fail('el conteo', count.error)
  if (lines.error) fail('lo contado', lines.error)
  if (!count.data) return null
  return { count: toCount(count.data), lines: lines.data.map(toCountLine) }
}

export async function getOrders(
  tenantId: string,
  statuses: readonly OrderStatus[],
  branch: BranchFilter = WHOLE_BAR,
): Promise<PurOrder[]> {
  const db = await createClient()
  const query = db
    .from('pur_orders')
    .select('*, pur_order_lines(*)')
    .eq('tenant_id', tenantId)
    .in('status', [...statuses])
  const { data, error } = await applyBranchFilter(query, branch)
    .order('expected_date', { ascending: true, nullsFirst: false })
    .order('created_at', { ascending: true })
  if (error) fail('los pedidos', error)
  return (data ?? []).map(toOrder)
}

export async function getOrder(tenantId: string, orderId: string): Promise<PurOrder | null> {
  const db = await createClient()
  const { data, error } = await db
    .from('pur_orders')
    .select('*, pur_order_lines(*)')
    .eq('tenant_id', tenantId)
    .eq('id', orderId)
    .maybeSingle()
  if (error) fail('el pedido', error)
  return data ? toOrder(data) : null
}

/** Los pedidos que se cerraron en los últimos días (para el historial del panel). */
export async function getRecentlyClosed(
  tenantId: string,
  branch: BranchFilter = WHOLE_BAR,
  days = 14,
): Promise<PurOrder[]> {
  const db = await createClient()
  const since = `${addDays(todayInCordoba(), -days)}T00:00:00-03:00`
  const query = db
    .from('pur_orders')
    .select('*, pur_order_lines(*)')
    .eq('tenant_id', tenantId)
    .in('status', ['completed', 'discarded'])
    .gte('updated_at', since)
  const { data, error } = await applyBranchFilter(query, branch)
    .order('updated_at', { ascending: false })
    .limit(40)
  if (error) fail('el historial', error)
  return (data ?? []).map(toOrder)
}

/**
 * Cómo se nombra cada sucursal en el WhatsApp al proveedor («entrega en Cerro, Av. …»), por id. Vacío con una
 * sola sucursal activa. Es la misma cuenta en el panel, al mandar y en Tex: el mensaje que se abre es el que se
 * guarda.
 */
export async function getDeliveryPlaces(tenantId: string): Promise<Record<string, string>> {
  const db = await createClient()
  const { data, error } = await db
    .from('branches')
    .select('id, name, address, position')
    .eq('tenant_id', tenantId)
    .eq('active', true)
    .order('position', { ascending: true })
  if (error) fail('las sucursales', error)
  return deliveryPlaces(data ?? [])
}

// ─────────────────────────────────────────────────────────────────────────────
// Lo que arma cada pantalla
// ─────────────────────────────────────────────────────────────────────────────

export type CountContext = {
  catalog: Catalog
  count: PurCount
  lines: PurCountLine[]
  /** Lo que aparece en este conteo, en el orden del recorrido. */
  items: PurItem[]
  eventNeeds: EventNeeds
  inTransit: Map<string, number>
}

/** Todo lo que necesita la cocina para contar y para ver el resumen. */
export async function getCountContext(
  tenantId: string,
  countId: string,
): Promise<CountContext | null> {
  const found = await getCountWithLines(tenantId, countId)
  if (!found) return null
  const { count, lines } = found
  // Todo lo de un conteo es de su sucursal: sus fechas, lo que viene en camino y cuándo se contó cada cosa.
  const here: BranchFilter = { ids: [count.branchId] }
  const [stored, calendar, inTransit, lastCounted] = await Promise.all([
    getCatalog(tenantId),
    getEventsBetween(tenantId, count.countDate, count.eventsUntil, here),
    getInTransit(tenantId, here),
    getLastCounted(tenantId, count.countDate, here),
  ])
  // El recorrido, los objetivos y los días de entrega son los de la sucursal del conteo.
  const catalog = catalogAt(stored, count.branchId)
  const itemsById = new Map(catalog.items.map((i) => [i.id, i]))
  const eventNeeds = computeEventNeeds({
    events: calendar.events,
    recipes: catalog.recipes,
    plans: calendar.plans,
    items: itemsById,
    baseGuests: catalog.settings.recipeBaseGuests,
  })
  // Lo que alguien ya contó aparece siempre, aunque hoy no le tocara (lo agregaron a mano o cambió la frecuencia).
  const counted = new Set(lines.map((l) => l.itemId))
  const items = itemsForCount({
    items: catalog.items,
    needs: eventNeeds.needs,
    lastCounted,
    countDate: count.countDate,
  })
  const shown = new Set(items.map((i) => i.id))
  for (const id of counted) {
    const item = itemsById.get(id)
    if (item && !shown.has(id)) items.push(item)
  }
  return { catalog, count, lines, items, eventNeeds, inTransit }
}

/** Una sucursal del panel: el nombre para los avisos y el slug para sus links (Tex no los usa). */
type PanelBranch = Pick<BranchRef, 'id' | 'name'> & { slug?: string }

export type PanelData = {
  catalog: Catalog
  today: string
  drafts: PurOrder[]
  sent: PurOrder[]
  confirmed: PurOrder[]
  differences: PurOrder[]
  closed: PurOrder[]
  upcoming: PlannedEvent[]
  /** Las fechas de la semana con hasta cuándo pedirle a cada proveedor (y lo de más adelante que hay que pedir ya). */
  deadlines: EventDeadline[]
  issues: ReturnType<typeof dataIssues>
  /** Los conteos que la cocina tiene abiertos (uno por sucursal como mucho). */
  openCounts: PurCount[]
  /** Dónde se entrega cada sucursal, para el WhatsApp (`getDeliveryPlaces`). */
  places: Record<string, string>
}

/**
 * El panel de quien compra: los cuatro estados, los próximos 7 días y los datos para corregir, de las sucursales
 * que se miran. `branchIds` son las sucursales del bar que entran en lo que se mira: los plazos de cada fecha se
 * calculan con los conteos y los pedidos de SU sucursal (sin sucursales, como antes: todo junto).
 */
export async function getPanelData(
  tenantId: string,
  branch: BranchFilter = WHOLE_BAR,
  branches: ReadonlyArray<PanelBranch> = [],
): Promise<PanelData> {
  const today = todayInCordoba()
  const [catalog, orders, closed, calendar, openCounts, sentCounts, places] = await Promise.all([
    getCatalog(tenantId),
    getOrders(tenantId, ['draft', 'sent', 'confirmed', 'with_differences'], branch),
    getRecentlyClosed(tenantId, branch),
    getEventsBetween(tenantId, today, addDays(today, 13), branch),
    getOpenCounts(tenantId, branch),
    getRecentSentCounts(tenantId, branch),
    getDeliveryPlaces(tenantId),
  ])
  const planByEvent = new Map(calendar.plans.map((p) => [p.scheduledEventId, p]))
  const upcoming = calendar.events.map((event) =>
    planEvent({
      event,
      recipes: catalog.recipes,
      plan: planByEvent.get(event.id),
      baseGuests: catalog.settings.recipeBaseGuests,
    }),
  )
  const groups: Array<PanelBranch | null> = branches.length
    ? branches.filter((b) => inBranchFilter(b.id, branch))
    : [null]
  const several = branches.length > 1
  const all: EventDeadline[] = []
  const issues: DataIssue[] = []
  const seenIssues = new Set<string>()
  for (const group of groups) {
    const id = group?.id ?? null
    // Cada sucursal con lo suyo: sus objetivos y los días en que le entrega cada proveedor (entrega 2, 06/12/2026).
    const here = catalogAt(catalog, id)
    const ownEvents = upcoming.filter((p) => id === null || p.event.branchId === id)
    for (const issue of dataIssues({
      items: here.items,
      suppliers: here.suppliers,
      recipes: catalog.recipes,
      upcoming: ownEvents,
      branch:
        several && group
          ? {
              id: group.id,
              name: group.name,
              slug: group.slug ?? group.id,
              zoneCount: here.zones.length,
            }
          : null,
    })) {
      if (seenIssues.has(issue.key)) continue
      seenIssues.add(issue.key)
      issues.push(issue)
    }
    const ownSent = sentCounts.filter((c) => id === null || c.branchId === id)
    all.push(
      ...eventDeadlines({
        events: ownEvents,
        items: new Map(here.items.map((i) => [i.id, i])),
        suppliers: new Map(here.suppliers.map((s) => [s.id, s])),
        orders: [...orders, ...closed].filter((o) => id === null || o.branchId === id),
        sentCounts: ownSent,
        counts: upcomingCounts({
          today,
          schedule: catalog.settings,
          openCount: openCounts.find((c) => id === null || c.branchId === id) ?? null,
          lastSentCountDate: ownSent[0]?.countDate ?? null,
        }),
        arriveDaysBefore: catalog.settings.arriveDaysBefore,
        today,
      }),
    )
  }
  all.sort((a, b) =>
    (a.planned.event.date + (a.planned.event.startsAt ?? '')).localeCompare(
      b.planned.event.date + (b.planned.event.startsAt ?? ''),
    ),
  )
  const deadlines = weekDeadlines(all, today)
  return {
    catalog,
    today,
    drafts: orders.filter((o) => o.status === 'draft'),
    sent: orders.filter((o) => o.status === 'sent'),
    confirmed: orders.filter((o) => o.status === 'confirmed'),
    differences: orders.filter((o) => o.status === 'with_differences'),
    closed,
    upcoming,
    deadlines,
    issues,
    openCounts,
    places,
  }
}

export type KitchenHome = {
  settings: PurSettings
  today: string
  openCount: (PurCount & { counted: number }) | null
  /** Lo que la cocina puede recibir: confirmado o mandado (con el aviso de que no se confirmó). */
  receivable: PurOrder[]
  suppliers: PurSupplier[]
  week: PlannedEvent[]
}

/** La cocina trabaja en un lugar: lo de su sucursal (la del equipo). */
export async function getKitchenHome(tenantId: string, branchId: string): Promise<KitchenHome> {
  const today = todayInCordoba()
  const db = await createClient()
  const here: BranchFilter = { ids: [branchId] }
  const [stored, receivable, calendar, openCount] = await Promise.all([
    getCatalog(tenantId),
    getOrders(tenantId, ['sent', 'confirmed'], here),
    getEventsBetween(tenantId, today, addDays(today, 6), here),
    getOpenCount(tenantId, branchId),
  ])
  const catalog = catalogAt(stored, branchId)
  let counted = 0
  if (openCount) {
    const { count, error } = await db
      .from('pur_count_lines')
      .select('id', { count: 'exact', head: true })
      .eq('tenant_id', tenantId)
      .eq('count_id', openCount.id)
    if (error) fail('el conteo abierto', error)
    counted = count ?? 0
  }
  const planByEvent = new Map(calendar.plans.map((p) => [p.scheduledEventId, p]))
  const week = calendar.events.map((event) =>
    planEvent({
      event,
      recipes: catalog.recipes,
      plan: planByEvent.get(event.id),
      baseGuests: catalog.settings.recipeBaseGuests,
    }),
  )
  return {
    settings: catalog.settings,
    today,
    openCount: openCount ? { ...openCount, counted } : null,
    receivable,
    suppliers: catalog.suppliers,
    week,
  }
}
