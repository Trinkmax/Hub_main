import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createClient } from '@/lib/supabase/server'
import {
  num,
  toCostItem,
  toItemCost,
  toPriceChange,
  toRecipe,
  toRecipeLine,
  toRecipeProduct,
  toSettings,
} from './rows'
import type {
  CostCatalog,
  DaySale,
  MenuProduct,
  PriceChange,
  RecipeLine,
  SaleKind,
  SalesByDay,
} from './types'
import { DEFAULT_SETTINGS } from './types'

/**
 * Lecturas de Costos con la sesión de quien mira (RLS: permiso `costs`). Las páginas ya validaron el permiso; la base
 * lo vuelve a decidir. Las fichas y los precios son de todo el bar; el precio de venta y lo vendido, de la sucursal
 * que se mira.
 */

type ReadError = { code?: string; message?: string }
type Row = Record<string, unknown>

/** Las tablas `cst_*` todavía no están en los tipos generados (`types/database.ts`): se leen sin tipo y se validan en `rows.ts`. */
async function untyped(): Promise<SupabaseClient> {
  return (await createClient()) as unknown as SupabaseClient
}

function fail(what: string, error: ReadError | null): never {
  console.error(`[costs.${what}]`, { code: error?.code })
  throw new Error(`No se pudo leer ${what}.`)
}

/** La migración `costos` todavía no se aplicó en esta base: se lee como vacío. */
function missingTable(error: ReadError | null): boolean {
  return error?.code === '42P01' || error?.code === 'PGRST205' || error?.code === 'PGRST202'
}

/** PostgREST corta en 1.000 filas por pedido; los renglones de las fichas las pasan. */
const PAGE_ROWS = 1_000

async function allRows(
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

/** Todo lo que hace falta para calcular: insumos de Compras con su precio, fichas con sus renglones y sus productos. */
export async function getCostCatalog(tenantId: string): Promise<CostCatalog> {
  const db = await untyped()
  const [items, suppliers, costs, recipes, lines, products, settings] = await Promise.all([
    allRows((from, to) =>
      db
        .from('pur_items')
        .select('id, code, name, unit, pack_label, pack_size, supplier_id, active')
        .eq('tenant_id', tenantId)
        .order('name')
        .order('id')
        .range(from, to),
    ),
    db.from('pur_suppliers').select('id, name').eq('tenant_id', tenantId),
    allRows((from, to) =>
      db
        .from('cst_item_costs')
        .select('*')
        .eq('tenant_id', tenantId)
        .order('item_id')
        .range(from, to),
    ),
    allRows((from, to) =>
      db
        .from('cst_recipes')
        .select('*')
        .eq('tenant_id', tenantId)
        .eq('active', true)
        .order('name')
        .order('id')
        .range(from, to),
    ),
    allRows((from, to) =>
      db
        .from('cst_recipe_lines')
        .select(
          'id, recipe_id, position, item_id, sub_recipe_id, label, qty, unit, qty_text, note, no_cost',
        )
        .eq('tenant_id', tenantId)
        .order('recipe_id')
        .order('position')
        .order('id')
        .range(from, to),
    ),
    allRows((from, to) =>
      db
        .from('cst_recipe_products')
        .select('menu_item_id, recipe_id, portions')
        .eq('tenant_id', tenantId)
        .order('menu_item_id')
        .range(from, to),
    ),
    db
      .from('cst_settings')
      .select('target_cost_pct, price_stale_days')
      .eq('tenant_id', tenantId)
      .maybeSingle(),
  ])

  if (items.error) fail('los insumos', items.error)
  if (suppliers.error) fail('los proveedores', suppliers.error)
  const supplierNames = new Map(
    (suppliers.data ?? []).map((s: Row) => [String(s.id), String(s.name ?? '')]),
  )
  const catalogItems = items.rows.map((row) => toCostItem(row, supplierNames))

  // Sin la migración aplicada, la sección abre vacía en vez de romperse.
  if (
    [costs.error, recipes.error, lines.error, products.error, settings.error].some(missingTable)
  ) {
    return { items: catalogItems, costs: [], recipes: [], products: [], settings: DEFAULT_SETTINGS }
  }
  if (costs.error) fail('los precios', costs.error)
  if (recipes.error) fail('las fichas', recipes.error)
  if (lines.error) fail('los ingredientes', lines.error)
  if (products.error) fail('los productos de las fichas', products.error)
  if (settings.error) fail('los ajustes de Costos', settings.error)

  const linesByRecipe = new Map<string, RecipeLine[]>()
  for (const row of lines.rows) {
    const recipeId = String(row.recipe_id)
    const list = linesByRecipe.get(recipeId) ?? []
    list.push(toRecipeLine(row))
    linesByRecipe.set(recipeId, list)
  }
  const recipeList = recipes.rows.map((row) =>
    toRecipe(row, linesByRecipe.get(String(row.id)) ?? []),
  )
  const recipeIds = new Set(recipeList.map((r) => r.id))

  return {
    items: catalogItems,
    costs: costs.rows.map(toItemCost),
    recipes: recipeList,
    products: products.rows.map(toRecipeProduct).filter((p) => recipeIds.has(p.recipeId)),
    settings: toSettings(settings.data as Row | null),
  }
}

/**
 * Los productos de la carta con el precio de una sucursal (`branchId`) o el de la carta (`null`: todo el bar). Como en
 * Carta › Precios: el precio propio de la sucursal pisa al de la carta, y lo que esa sucursal no vende no entra.
 */
export async function getMenuProducts(
  tenantId: string,
  branchId: string | null,
): Promise<MenuProduct[]> {
  const db = await untyped()
  const [items, categories, branchRows] = await Promise.all([
    allRows((from, to) =>
      db
        .from('menu_items')
        .select('id, name, category_id, price_cents, position, active')
        .eq('tenant_id', tenantId)
        .order('position')
        .order('id')
        .range(from, to),
    ),
    db
      .from('menu_categories')
      .select('id, name, parent_id, position, active, pos_only')
      .eq('tenant_id', tenantId),
    branchId
      ? allRows((from, to) =>
          db
            .from('menu_item_branches')
            .select('menu_item_id, price_cents, available')
            .eq('tenant_id', tenantId)
            .eq('branch_id', branchId)
            .order('menu_item_id')
            .range(from, to),
        )
      : Promise.resolve({ rows: [] as Row[], error: null }),
  ])
  if (items.error) fail('la carta', items.error)
  if (categories.error) fail('las categorías de la carta', categories.error)
  if (branchRows.error) fail('los precios de la sucursal', branchRows.error)

  const categoryById = new Map((categories.data ?? []).map((c: Row) => [String(c.id), c]))
  const own = new Map(branchRows.rows.map((r) => [String(r.menu_item_id), r]))

  const out: MenuProduct[] = []
  for (const row of items.rows) {
    const category = row.category_id ? categoryById.get(String(row.category_id)) : undefined
    const parent = category?.parent_id ? categoryById.get(String(category.parent_id)) : undefined
    const branch = own.get(String(row.id))
    if (branch && branch.available === false) continue
    const categoryActive = category ? category.active !== false && parent?.active !== false : true
    out.push({
      id: String(row.id),
      name: String(row.name ?? ''),
      category: category ? String(category.name ?? '') : null,
      group: parent ? String(parent.name ?? '') : null,
      priceCents: num(branch?.price_cents) ?? num(row.price_cents) ?? 0,
      active: row.active !== false && categoryActive,
      posOnly: category?.pos_only === true || parent?.pos_only === true,
      position:
        (num(parent?.position) ?? num(category?.position) ?? 999) * 1_000_000 +
        (parent ? (num(category?.position) ?? 0) : 0) * 1_000 +
        (num(row.position) ?? 0),
    })
  }
  return out.sort((a, b) => a.position - b.position || a.name.localeCompare(b.name, 'es'))
}

/** Por qué no hay ventas para mostrar. */
export type SalesIssue =
  /** El bar no tiene el punto de venta prendido: no hay de dónde sacar lo vendido. */
  | 'no_pos'
  /** Quien mira no es socio (lo vendido es de los dueños, como «En vivo»). */
  | 'forbidden'
  /** La lectura falló. */
  | 'failed'

export type SalesResult = { ok: true; sales: SalesByDay } | { ok: false; issue: SalesIssue }

const SALE_KINDS: ReadonlySet<string> = new Set<SaleKind>(['food', 'drink', 'other'])

/**
 * Lo vendido día por día y producto por producto, entre dos días de servicio (`YYYY-MM-DD`), en una sucursal o en
 * todas las que ve quien mira. Son los mismos renglones que cuenta «En vivo», a precio de carta: los descuentos van
 * aparte. Solo los dueños, con el punto de venta.
 */
export async function getSalesByDay(
  tenantId: string,
  from: string,
  to: string,
  branchId: string | null,
): Promise<SalesResult> {
  const db = await untyped()
  const { data, error } = await db.rpc('cst_sales_by_day', {
    p_tenant_id: tenantId,
    p_from: from,
    p_to: to,
    p_branch_id: branchId,
  })
  if (error) {
    const raised = error.message ?? ''
    if (raised.includes('pos_disabled')) return { ok: false, issue: 'no_pos' }
    if (error.code === '42501' || raised.includes('forbidden'))
      return { ok: false, issue: 'forbidden' }
    if (!missingTable(error)) console.error('[costs.ventas]', { code: error.code })
    return { ok: false, issue: 'failed' }
  }
  const payload = (data ?? {}) as { rows?: unknown; discounts?: unknown }
  const rows: DaySale[] = []
  for (const raw of Array.isArray(payload.rows) ? payload.rows : []) {
    if (!Array.isArray(raw)) continue
    const [day, menuItemId, kind, units, cents] = raw as unknown[]
    const unitCount = num(units)
    if (typeof day !== 'string' || typeof menuItemId !== 'string' || unitCount === null) continue
    rows.push({
      day,
      menuItemId,
      kind: typeof kind === 'string' && SALE_KINDS.has(kind) ? (kind as SaleKind) : 'other',
      units: unitCount,
      revenueCents: num(cents) ?? 0,
    })
  }
  const discounts: SalesByDay['discounts'] = []
  for (const raw of Array.isArray(payload.discounts) ? payload.discounts : []) {
    if (!Array.isArray(raw)) continue
    const [day, cents] = raw as unknown[]
    const value = num(cents)
    if (typeof day === 'string' && value !== null && value > 0)
      discounts.push({ day, cents: value })
  }
  return { ok: true, sales: { rows, discounts } }
}

/** Los últimos cambios de precio, del más nuevo al más viejo. */
export async function getPriceChanges(tenantId: string, limit = 80): Promise<PriceChange[]> {
  const db = await untyped()
  const { data, error } = await db
    .from('cst_price_changes')
    .select(
      'id, item_id, item_name, base_unit, old_base_cents, new_base_cents, presentation, source, impact, impact_count, changed_by_name, created_at',
    )
    .eq('tenant_id', tenantId)
    .order('created_at', { ascending: false })
    .order('id')
    .limit(limit)
  if (error) {
    if (missingTable(error)) return []
    fail('el historial de precios', error)
  }
  return ((data ?? []) as Row[]).map(toPriceChange)
}
