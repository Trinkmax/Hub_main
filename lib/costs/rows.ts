import type {
  BaseUnit,
  CostItem,
  CostSettings,
  CostSource,
  Equiv,
  ItemCost,
  PriceChange,
  Recipe,
  RecipeLine,
  RecipeProduct,
  Unit,
} from './types'
import { DEFAULT_SETTINGS } from './types'
import { isUnit } from './units'

/**
 * De las filas de la base a los tipos de Costos. Puro. Las tablas `cst_*` se leen sin los tipos generados (la
 * migración se aplica aparte): acá se cuida que cada dato tenga la forma que se espera.
 */

type Row = Record<string, unknown>

function str(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

/** Los `numeric` de Postgres llegan como texto o como número según por dónde vengan. */
export function num(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value)
    return Number.isFinite(n) ? n : null
  }
  return null
}

function unit(value: unknown, fallback: Unit): Unit {
  return isUnit(value) ? value : fallback
}

function equivOf(row: Row): Equiv {
  return { gPerU: num(row.g_per_u), mlPerU: num(row.ml_per_u), kgPerL: num(row.kg_per_l) }
}

function source(value: unknown): CostSource {
  return value === 'bulk' || value === 'import' ? value : 'manual'
}

export function toCostItem(row: Row, supplierNames: ReadonlyMap<string, string>): CostItem {
  const supplierId = str(row.supplier_id)
  return {
    id: String(row.id),
    code: str(row.code),
    name: String(row.name ?? ''),
    unit: String(row.unit ?? ''),
    packLabel: str(row.pack_label),
    packSize: num(row.pack_size),
    supplierId,
    supplierName: supplierId ? (supplierNames.get(supplierId) ?? null) : null,
    active: row.active !== false,
  }
}

export function toItemCost(row: Row): ItemCost {
  return {
    itemId: String(row.item_id),
    priceCents: num(row.price_cents),
    packQty: num(row.pack_qty) ?? 1,
    contentQty: num(row.content_qty) ?? 1,
    contentUnit: unit(row.content_unit, 'u'),
    yieldPct: num(row.yield_pct) ?? 100,
    equiv: equivOf(row),
    pricedOn: String(row.priced_on ?? '').slice(0, 10),
    needsReview: row.needs_review === true,
    source: source(row.source),
    note: str(row.note),
  }
}

export function toRecipeLine(row: Row): RecipeLine {
  const u = row.unit
  return {
    id: String(row.id),
    position: num(row.position) ?? 0,
    itemId: str(row.item_id),
    subRecipeId: str(row.sub_recipe_id),
    label: String(row.label ?? ''),
    qty: num(row.qty),
    unit: isUnit(u) ? u : null,
    qtyText: str(row.qty_text),
    note: str(row.note),
    noCost: row.no_cost === true,
  }
}

export function toRecipe(row: Row, lines: RecipeLine[]): Recipe {
  return {
    id: String(row.id),
    kind: row.kind === 'prep' ? 'prep' : row.kind === 'event' ? 'event' : 'dish',
    name: String(row.name ?? ''),
    category: str(row.category),
    description: str(row.description),
    yieldQty: num(row.yield_qty) ?? 1,
    yieldUnit: unit(row.yield_unit, 'u'),
    yieldLabel: str(row.yield_label),
    equiv: equivOf(row),
    steps: Array.isArray(row.steps)
      ? row.steps.filter((s): s is string => typeof s === 'string')
      : [],
    notes: str(row.notes),
    reviewedAt: str(row.reviewed_at),
    updatedAt: String(row.updated_at ?? ''),
    lines: [...lines].sort((a, b) => a.position - b.position),
  }
}

export function toRecipeProduct(row: Row): RecipeProduct {
  return {
    menuItemId: String(row.menu_item_id),
    recipeId: String(row.recipe_id),
    portions: num(row.portions) ?? 1,
  }
}

export function toSettings(row: Row | null | undefined): CostSettings {
  if (!row) return DEFAULT_SETTINGS
  return {
    targetCostPct: num(row.target_cost_pct) ?? DEFAULT_SETTINGS.targetCostPct,
    priceStaleDays: num(row.price_stale_days) ?? DEFAULT_SETTINGS.priceStaleDays,
  }
}

function baseUnit(value: unknown): BaseUnit {
  return value === 'kg' || value === 'L' ? value : 'u'
}

export function toPriceChange(row: Row): PriceChange {
  const impact = Array.isArray(row.impact) ? row.impact : []
  return {
    id: String(row.id),
    itemId: String(row.item_id),
    itemName: String(row.item_name ?? ''),
    baseUnit: baseUnit(row.base_unit),
    oldBaseCents: num(row.old_base_cents),
    newBaseCents: num(row.new_base_cents),
    presentation: str(row.presentation),
    source: source(row.source),
    impact: impact.flatMap((entry) => {
      if (!entry || typeof entry !== 'object') return []
      const e = entry as Row
      const oldCents = num(e.old)
      const newCents = num(e.new)
      if (oldCents === null || newCents === null) return []
      return [{ id: String(e.id ?? ''), name: String(e.name ?? ''), old: oldCents, new: newCents }]
    }),
    impactCount: num(row.impact_count) ?? 0,
    changedByName: str(row.changed_by_name),
    createdAt: String(row.created_at ?? ''),
  }
}
