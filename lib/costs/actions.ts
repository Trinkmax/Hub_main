'use server'

import { randomUUID } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { revalidatePath } from 'next/cache'
import { logAudit } from '@/lib/audit'
import { todayInCordoba } from '@/lib/dates'
import { createClient } from '@/lib/supabase/server'
import {
  RoleRequiredError,
  requirePermission,
  requireTenantAccess,
  TenantNotFoundError,
  UnauthenticatedError,
} from '@/lib/tenant'
import { actorName } from './access'
import { evaluate, wouldCycle } from './engine'
import { impactForHistory, recipeImpacts, withCosts } from './impact'
import { getCostCatalog } from './queries'
import {
  equivSchema,
  itemCostsSchema,
  linkLinesSchema,
  raisePricesSchema,
  recipeRefSchema,
  recipeReviewedSchema,
  recipeSchema,
  resaleSchema,
  settingsSchema,
} from './schemas'
import type { CostCatalog, ItemCost } from './types'
import { NO_EQUIV } from './types'
import { baseFromStockUnit, baseOf, presentationText } from './units'

export type CostsResult<T = Record<never, never>> =
  | ({ ok: true } & T)
  | { ok: false; message: string }

/** Lo que se movió con un cambio de precios, para avisarlo apenas se guarda. */
export type PriceSaveSummary = {
  /** Precios que cambiaron de verdad (confirmar uno que sigue igual no cuenta). */
  changed: number
  /** Platos cuyo costo cambió, y los que más. */
  dishes: number
  top: Array<{ id: string; name: string; old: number; new: number }>
}

const NO_ACCESS = 'Tu rol no edita Costos.'
const GENERIC = 'No se pudo guardar. Probá de nuevo en un momento.'

async function untyped(): Promise<SupabaseClient> {
  return (await createClient()) as unknown as SupabaseClient
}

async function authorize(slug: string) {
  try {
    const access = await requireTenantAccess(slug)
    requirePermission(access, 'costs')
    return { tenantId: access.tenant.id, userId: access.user.id }
  } catch (error) {
    if (
      error instanceof RoleRequiredError ||
      error instanceof TenantNotFoundError ||
      error instanceof UnauthenticatedError
    ) {
      return null
    }
    throw error
  }
}

/** Las fichas y los precios viven en Compras; lo que cambian se ve también en Resumen › Ganancia. */
function revalidate(slug: string) {
  revalidatePath(`/${slug}/compras`, 'layout')
  revalidatePath(`/${slug}/ganancia`)
}

function firstIssue(error: { issues: Array<{ message: string }> }): string {
  return error.issues[0]?.message ?? 'Revisá los datos.'
}

type DbError = { code?: string; message?: string }

/** Los errores de la base, dichos para quien está cargando. */
function dbError(where: string, error: DbError): { ok: false; message: string } {
  console.error(`[costs.${where}]`, { code: error.code })
  const raised = error.message ?? ''
  if (error.code === '23505') return { ok: false, message: 'Ya hay una ficha con ese nombre.' }
  if (raised.includes('recipe_cycle')) {
    return {
      ok: false,
      message: 'Una de las preparaciones ya lleva a esta ficha: no pueden llevarse entre sí.',
    }
  }
  if (raised.includes('recipe_changed')) {
    return {
      ok: false,
      message:
        'Otra persona guardó esta ficha mientras la editabas. Recargá la página para ver su versión.',
    }
  }
  if (raised.includes('recipe_not_found')) return { ok: false, message: 'Esa ficha ya no existe.' }
  if (raised.includes('item_not_found'))
    return { ok: false, message: 'Ese insumo ya no está en Compras.' }
  if (raised.includes('menu_item_of_another_tenant')) {
    return { ok: false, message: 'Ese producto ya no está en la carta.' }
  }
  if (error.code === '23503') {
    return {
      ok: false,
      message: 'Un insumo o una preparación de la ficha ya no existe. Recargá la página.',
    }
  }
  if (error.code === '42501' || raised.includes('forbidden'))
    return { ok: false, message: NO_ACCESS }
  return { ok: false, message: GENERIC }
}

// ───────────────────────── fichas ─────────────────────────

export async function saveRecipe(input: unknown): Promise<CostsResult<{ id: string }>> {
  const parsed = recipeSchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: firstIssue(parsed.error) }
  const v = parsed.data
  const auth = await authorize(v.slug)
  if (!auth) return { ok: false, message: NO_ACCESS }

  const db = await untyped()
  const { data, error } = await db.rpc('cst_save_recipe', {
    p_tenant_id: auth.tenantId,
    p_recipe: {
      id: v.id,
      expected_updated_at: v.expectedUpdatedAt,
      kind: v.kind,
      name: v.name,
      category: v.category,
      description: v.description,
      yield_qty: v.yieldQty,
      yield_unit: v.yieldUnit,
      yield_label: v.yieldLabel,
      g_per_u: v.gPerU,
      ml_per_u: v.mlPerU,
      kg_per_l: v.kgPerL,
      steps: v.steps.filter((s) => s.length > 0),
      notes: v.notes,
      lines: v.lines.map((l) => ({
        item_id: l.itemId,
        sub_recipe_id: l.subRecipeId,
        label: l.label,
        qty: l.qty,
        unit: l.unit,
        qty_text: l.qtyText,
        note: l.note,
        no_cost: l.noCost,
      })),
      products: v.products.map((p) => ({ menu_item_id: p.menuItemId, portions: p.portions })),
    },
  })
  if (error || typeof data !== 'string') return dbError('saveRecipe', error ?? {})
  revalidate(v.slug)
  return { ok: true, id: data }
}

export async function deleteRecipe(input: unknown): Promise<CostsResult> {
  const parsed = recipeRefSchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: firstIssue(parsed.error) }
  const v = parsed.data
  const auth = await authorize(v.slug)
  if (!auth) return { ok: false, message: NO_ACCESS }

  const db = await untyped()
  const { data, error } = await db
    .from('cst_recipes')
    .delete()
    .eq('tenant_id', auth.tenantId)
    .eq('id', v.id)
    .select('id, name')
    .maybeSingle()
  if (error) {
    // Otra ficha la lleva: la base no deja borrarla.
    if (error.code === '23503') {
      return {
        ok: false,
        message:
          'Otras fichas llevan esta preparación. Sacala de esas fichas (o cambiala por otra) y después borrala.',
      }
    }
    return dbError('deleteRecipe', error)
  }
  if (!data) return { ok: false, message: 'Esa ficha ya no existe.' }
  await logAudit({
    tenantId: auth.tenantId,
    userId: auth.userId,
    action: 'costs.recipe_deleted',
    entity: 'cst_recipe',
    entityId: v.id,
    payload: { name: (data as { name?: string }).name ?? null },
  })
  revalidate(v.slug)
  return { ok: true }
}

export async function setRecipeReviewed(input: unknown): Promise<CostsResult> {
  const parsed = recipeReviewedSchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: firstIssue(parsed.error) }
  const v = parsed.data
  const auth = await authorize(v.slug)
  if (!auth) return { ok: false, message: NO_ACCESS }

  const db = await untyped()
  const { error } = await db
    .from('cst_recipes')
    .update({
      reviewed_at: v.reviewed ? new Date().toISOString() : null,
      reviewed_by: v.reviewed ? auth.userId : null,
    })
    .eq('tenant_id', auth.tenantId)
    .eq('id', v.id)
  if (error) return dbError('setRecipeReviewed', error)
  revalidate(v.slug)
  return { ok: true }
}

/**
 * Lo que se compra y se vende tal cual (una gaseosa, una cerveza, una botella): su ficha es un solo renglón, una unidad
 * del insumo. Se arma de un toque desde «Ganancia», para no abrir el editor por cada bebida.
 */
export async function saveResaleRecipe(input: unknown): Promise<CostsResult<{ id: string }>> {
  const parsed = resaleSchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: firstIssue(parsed.error) }
  const v = parsed.data
  const auth = await authorize(v.slug)
  if (!auth) return { ok: false, message: NO_ACCESS }

  const db = await untyped()
  const [product, catalog] = await Promise.all([
    db
      .from('menu_items')
      .select('id, name')
      .eq('tenant_id', auth.tenantId)
      .eq('id', v.menuItemId)
      .maybeSingle(),
    getCostCatalog(auth.tenantId),
  ])
  if (product.error) return dbError('saveResaleRecipe', product.error)
  const menuName = (product.data as { name?: string } | null)?.name?.trim()
  if (!menuName) return { ok: false, message: 'Ese producto ya no está en la carta.' }
  const item = catalog.items.find((i) => i.id === v.itemId)
  if (!item) return { ok: false, message: 'Ese insumo ya no está en Compras.' }
  if (catalog.products.some((link) => link.menuItemId === v.menuItemId)) {
    return { ok: false, message: 'Ese producto ya tiene su ficha. Recargá la página.' }
  }
  // Solo lo que se cuenta por unidad: media botella o un vaso de algo que se compra por litro lleva su ficha.
  const cost = catalog.costs.find((c) => c.itemId === item.id)
  const base = cost ? baseOf(cost.contentUnit) : baseFromStockUnit(item.unit)
  if (base !== 'u') {
    return {
      ok: false,
      message: `${item.name} se compra por ${base === 'kg' ? 'kilo' : 'litro'}: armá la ficha diciendo cuánto lleva.`,
    }
  }
  const taken = new Set(catalog.recipes.map((r) => r.name.trim().toLowerCase()))
  let name = menuName.slice(0, 100)
  for (let n = 2; taken.has(name.toLowerCase()) && n < 50; n++)
    name = `${menuName.slice(0, 94)} (${n})`

  const { data, error } = await db.rpc('cst_save_recipe', {
    p_tenant_id: auth.tenantId,
    p_recipe: {
      id: null,
      kind: 'dish',
      name,
      category: 'Se vende tal cual',
      description: null,
      yield_qty: 1,
      yield_unit: 'u',
      yield_label: null,
      g_per_u: null,
      ml_per_u: null,
      kg_per_l: null,
      steps: [],
      notes: null,
      lines: [
        {
          item_id: item.id,
          sub_recipe_id: null,
          label: item.name,
          qty: 1,
          unit: 'u',
          qty_text: null,
          note: null,
          no_cost: false,
        },
      ],
      products: [{ menu_item_id: v.menuItemId, portions: 1 }],
    },
  })
  if (error || typeof data !== 'string') return dbError('saveResaleRecipe', error ?? {})
  revalidate(v.slug)
  return { ok: true, id: data }
}

/** Una copia para ajustar: la «Simple» y la «Triple» a partir de la «Doble». No copia los productos de la carta. */
export async function duplicateRecipe(input: unknown): Promise<CostsResult<{ id: string }>> {
  const parsed = recipeRefSchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: firstIssue(parsed.error) }
  const v = parsed.data
  const auth = await authorize(v.slug)
  if (!auth) return { ok: false, message: NO_ACCESS }

  const catalog = await getCostCatalog(auth.tenantId)
  const source = catalog.recipes.find((r) => r.id === v.id)
  if (!source) return { ok: false, message: 'Esa ficha ya no existe.' }
  const taken = new Set(catalog.recipes.map((r) => r.name.trim().toLowerCase()))
  const base = `${source.name} (copia)`.slice(0, 92)
  let name = base
  for (let n = 2; taken.has(name.toLowerCase()) && n < 50; n++) name = `${base} ${n}`

  const db = await untyped()
  const { data, error } = await db.rpc('cst_save_recipe', {
    p_tenant_id: auth.tenantId,
    p_recipe: {
      id: null,
      kind: source.kind,
      name,
      category: source.category,
      description: source.description,
      yield_qty: source.yieldQty,
      yield_unit: source.yieldUnit,
      yield_label: source.yieldLabel,
      g_per_u: source.equiv.gPerU,
      ml_per_u: source.equiv.mlPerU,
      kg_per_l: source.equiv.kgPerL,
      steps: source.steps,
      notes: source.notes,
      lines: source.lines.map((l) => ({
        item_id: l.itemId,
        sub_recipe_id: l.subRecipeId,
        label: l.label,
        qty: l.qty,
        unit: l.unit,
        qty_text: l.qtyText,
        note: l.note,
        no_cost: l.noCost,
      })),
      products: [],
    },
  })
  if (error || typeof data !== 'string') return dbError('duplicateRecipe', error ?? {})
  revalidate(v.slug)
  return { ok: true, id: data }
}

// ───────────────────────── precios ─────────────────────────

type CostRowDb = {
  item_id: string
  price_cents: number | null
  pack_qty: number
  content_qty: number
  content_unit: string
  yield_pct: number
  g_per_u: number | null
  ml_per_u: number | null
  kg_per_l: number | null
  priced_on: string
  needs_review: boolean
  presentation: string
  impact: Array<{ id: string; name: string; old: number; new: number }>
  impact_count: number
}

/**
 * Guarda precios nuevos con su historial. Antes de guardar calcula qué platos mueve cada uno (con todo el fichero),
 * así el historial dice «la muzza subió 10 % y la pizza pasó de $ 3.144 a $ 3.465».
 */
async function writeCosts(
  auth: { tenantId: string; userId: string },
  catalog: CostCatalog,
  next: ItemCost[],
  source: 'manual' | 'bulk',
  batchId: string | null,
): Promise<CostsResult<{ summary: PriceSaveSummary }>> {
  const input = { items: catalog.items, costs: catalog.costs, recipes: catalog.recipes }
  const before = evaluate(input)
  const rows: CostRowDb[] = next.map((cost) => {
    const impacts = recipeImpacts(catalog.recipes, before, evaluate(withCosts(input, [cost])))
    const history = impactForHistory(impacts)
    return {
      item_id: cost.itemId,
      price_cents: cost.priceCents,
      pack_qty: cost.packQty,
      content_qty: cost.contentQty,
      content_unit: cost.contentUnit,
      yield_pct: cost.yieldPct,
      g_per_u: cost.equiv.gPerU,
      ml_per_u: cost.equiv.mlPerU,
      kg_per_l: cost.equiv.kgPerL,
      priced_on: cost.pricedOn,
      needs_review: false,
      presentation: presentationText(cost.packQty, cost.contentQty, cost.contentUnit),
      impact: history.top,
      impact_count: history.count,
    }
  })

  const db = await untyped()
  const { data, error } = await db.rpc('cst_save_item_costs', {
    p_tenant_id: auth.tenantId,
    p_rows: rows,
    p_source: source,
    p_batch_id: batchId,
    p_actor: await actorName(),
  })
  if (error) return dbError('saveItemCosts', error)

  const all = impactForHistory(
    recipeImpacts(catalog.recipes, before, evaluate(withCosts(input, next))),
    3,
  )
  return {
    ok: true,
    summary: { changed: typeof data === 'number' ? data : 0, dishes: all.count, top: all.top },
  }
}

export async function saveItemCosts(
  input: unknown,
): Promise<CostsResult<{ summary: PriceSaveSummary }>> {
  const parsed = itemCostsSchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: firstIssue(parsed.error) }
  const v = parsed.data
  const auth = await authorize(v.slug)
  if (!auth) return { ok: false, message: NO_ACCESS }

  const catalog = await getCostCatalog(auth.tenantId)
  const known = new Set(catalog.items.map((i) => i.id))
  if (v.rows.some((row) => !known.has(row.itemId))) {
    return { ok: false, message: 'Uno de esos insumos ya no está en Compras. Recargá la página.' }
  }
  const today = todayInCordoba()
  const next: ItemCost[] = v.rows.map((row) => ({
    itemId: row.itemId,
    priceCents: row.priceCents,
    packQty: row.packQty,
    contentQty: row.contentQty,
    contentUnit: row.contentUnit,
    yieldPct: row.yieldPct,
    equiv: { gPerU: row.gPerU, mlPerU: row.mlPerU, kgPerL: row.kgPerL },
    pricedOn: today,
    needsReview: false,
    source: 'manual',
    note: null,
  }))
  const result = await writeCosts(auth, catalog, next, 'manual', null)
  if (result.ok) revalidate(v.slug)
  return result
}

/** «Me aumentó un 8 %»: sube (o baja) el precio de varios insumos de una, con el mismo porcentaje. */
export async function raisePrices(
  input: unknown,
): Promise<CostsResult<{ summary: PriceSaveSummary }>> {
  const parsed = raisePricesSchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: firstIssue(parsed.error) }
  const v = parsed.data
  if (Math.abs(v.percent) < 0.01) return { ok: false, message: 'Poné de cuánto es el aumento.' }
  const auth = await authorize(v.slug)
  if (!auth) return { ok: false, message: NO_ACCESS }

  const catalog = await getCostCatalog(auth.tenantId)
  const wanted = new Set(v.itemIds)
  const today = todayInCordoba()
  const next: ItemCost[] = catalog.costs
    .filter((cost) => wanted.has(cost.itemId) && cost.priceCents !== null)
    .map((cost) => ({
      ...cost,
      // A pesos enteros: nadie paga $ 44.920,37.
      priceCents: Math.max(
        100,
        Math.round(((cost.priceCents ?? 0) * (1 + v.percent / 100)) / 100) * 100,
      ),
      pricedOn: today,
      needsReview: false,
      source: 'bulk' as const,
    }))
  if (next.length === 0)
    return { ok: false, message: 'Ninguno de esos insumos tiene precio cargado todavía.' }
  const result = await writeCosts(auth, catalog, next, 'bulk', randomUUID())
  if (result.ok) revalidate(v.slug)
  return result
}

// ───────────────────────── completar ─────────────────────────

const CHUNK = 50

/**
 * Vincula de una vez todos los renglones que dicen lo mismo («Mozzarella» en nueve fichas) a un insumo o a una
 * preparación, o los marca como «no suma costo».
 */
export async function linkLines(
  input: unknown,
): Promise<CostsResult<{ linked: number; skipped: number }>> {
  const parsed = linkLinesSchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: firstIssue(parsed.error) }
  const v = parsed.data
  const auth = await authorize(v.slug)
  if (!auth) return { ok: false, message: NO_ACCESS }

  const catalog = await getCostCatalog(auth.tenantId)
  const recipeOfLine = new Map<string, string>()
  for (const recipe of catalog.recipes)
    for (const line of recipe.lines) recipeOfLine.set(line.id, recipe.id)

  let ids = v.lineIds.filter((lineId) => recipeOfLine.has(lineId))
  let patch: Record<string, unknown>
  if (v.target.kind === 'item') {
    const itemId = v.target.id
    if (!catalog.items.some((i) => i.id === itemId))
      return { ok: false, message: 'Ese insumo ya no está en Compras.' }
    patch = { item_id: itemId, sub_recipe_id: null, no_cost: false }
  } else if (v.target.kind === 'recipe') {
    const subId = v.target.id
    if (!catalog.recipes.some((r) => r.id === subId))
      return { ok: false, message: 'Esa preparación ya no existe.' }
    // Una ficha no puede terminar llevándose a sí misma: esos renglones se dejan como están.
    ids = ids.filter(
      (lineId) => !wouldCycle(recipeOfLine.get(lineId) ?? '', subId, catalog.recipes),
    )
    patch = { item_id: null, sub_recipe_id: subId, no_cost: false }
  } else {
    patch = { item_id: null, sub_recipe_id: null, no_cost: true }
  }
  const skipped = v.lineIds.length - ids.length
  if (ids.length === 0) {
    return {
      ok: false,
      message: 'Esa preparación ya lleva a esas fichas: no pueden llevarse entre sí.',
    }
  }

  const db = await untyped()
  let linked = 0
  for (let from = 0; from < ids.length; from += CHUNK) {
    const { data, error } = await db
      .from('cst_recipe_lines')
      .update(patch)
      .eq('tenant_id', auth.tenantId)
      .in('id', ids.slice(from, from + CHUNK))
      .select('id')
    if (error) return dbError('linkLines', error)
    linked += data?.length ?? 0
  }
  await logAudit({
    tenantId: auth.tenantId,
    userId: auth.userId,
    action: 'costs.lines_linked',
    entity: 'cst_recipe_line',
    payload: {
      lines: linked,
      target: v.target.kind,
      target_id: 'id' in v.target ? v.target.id : null,
    },
  })
  revalidate(v.slug)
  return { ok: true, linked, skipped }
}

/** «Un pan de campo pesa 600 g»: la equivalencia que destraba las fichas que usan algo en otra medida. */
export async function saveEquiv(input: unknown): Promise<CostsResult> {
  const parsed = equivSchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: firstIssue(parsed.error) }
  const v = parsed.data
  const auth = await authorize(v.slug)
  if (!auth) return { ok: false, message: NO_ACCESS }
  const db = await untyped()

  if (v.target.kind === 'recipe') {
    const column = v.field === 'gPerU' ? 'g_per_u' : v.field === 'mlPerU' ? 'ml_per_u' : 'kg_per_l'
    const { error } = await db
      .from('cst_recipes')
      .update({ [column]: v.value, updated_by: auth.userId })
      .eq('tenant_id', auth.tenantId)
      .eq('id', v.target.id)
    if (error) return dbError('saveEquiv', error)
    revalidate(v.slug)
    return { ok: true }
  }

  const itemId = v.target.id
  const catalog = await getCostCatalog(auth.tenantId)
  const item = catalog.items.find((i) => i.id === itemId)
  if (!item) return { ok: false, message: 'Ese insumo ya no está en Compras.' }
  const current = catalog.costs.find((c) => c.itemId === itemId)
  // Sin precio todavía: se guarda la equivalencia con la presentación que sale de cómo lo cuenta Compras.
  const base: ItemCost = current ?? {
    itemId,
    priceCents: null,
    packQty: 1,
    contentQty: 1,
    contentUnit: baseFromStockUnit(item.unit),
    yieldPct: 100,
    equiv: NO_EQUIV,
    pricedOn: todayInCordoba(),
    needsReview: false,
    source: 'manual',
    note: null,
  }
  const next: ItemCost = { ...base, equiv: { ...base.equiv, [v.field]: v.value } }
  // La equivalencia no cambia el precio: no deja renglón en el historial ni le saca el «a confirmar».
  const { error } = await db.rpc('cst_save_item_costs', {
    p_tenant_id: auth.tenantId,
    p_rows: [
      {
        item_id: next.itemId,
        price_cents: next.priceCents,
        pack_qty: next.packQty,
        content_qty: next.contentQty,
        content_unit: next.contentUnit,
        yield_pct: next.yieldPct,
        g_per_u: next.equiv.gPerU,
        ml_per_u: next.equiv.mlPerU,
        kg_per_l: next.equiv.kgPerL,
        priced_on: next.pricedOn,
        needs_review: next.needsReview,
        presentation: presentationText(next.packQty, next.contentQty, next.contentUnit),
      },
    ],
    p_source: 'manual',
    p_batch_id: null,
    p_actor: await actorName(),
  })
  if (error) return dbError('saveEquiv', error)
  revalidate(v.slug)
  return { ok: true }
}

export async function saveCostSettings(input: unknown): Promise<CostsResult> {
  const parsed = settingsSchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: firstIssue(parsed.error) }
  const v = parsed.data
  const auth = await authorize(v.slug)
  if (!auth) return { ok: false, message: NO_ACCESS }

  const db = await untyped()
  const { error } = await db.from('cst_settings').upsert(
    {
      tenant_id: auth.tenantId,
      target_cost_pct: v.targetCostPct,
      price_stale_days: v.priceStaleDays,
      updated_by: auth.userId,
    },
    { onConflict: 'tenant_id' },
  )
  if (error) return dbError('saveCostSettings', error)
  await logAudit({
    tenantId: auth.tenantId,
    userId: auth.userId,
    action: 'costs.settings_saved',
    entity: 'cst_settings',
    payload: { target_cost_pct: v.targetCostPct, price_stale_days: v.priceStaleDays },
  })
  revalidate(v.slug)
  return { ok: true }
}
