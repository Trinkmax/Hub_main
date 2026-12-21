import { baseCents, costableKey, type Evaluation, hasKnownCost } from './engine'
import { daysBetween } from './format'
import { usageCounts } from './pending'
import type {
  BaseUnit,
  CostCatalog,
  CostItem,
  Equiv,
  ItemCost,
  MenuProduct,
  Recipe,
  RecipeKind,
  Unit,
} from './types'
import { baseFromStockUnit, baseOf, formatNumber, formatQty, presentationText } from './units'

/**
 * Lo que cada pantalla de Costos recibe del servidor, ya calculado y liviano. Puro.
 */

/** Algo que se puede poner en un renglón de una ficha: un insumo o una preparación, con su costo por medida. */
export type TargetOption = {
  key: string
  kind: 'item' | 'recipe'
  id: string
  name: string
  /** «San José · 5 kg», «Preparación · rinde 2 kg». */
  hint: string | null
  base: BaseUnit
  unitCents: number | null
  complete: boolean
  empty: boolean
  equiv: Equiv
  recipeKind: RecipeKind | null
}

export const KIND_NAME: Readonly<Record<RecipeKind, string>> = {
  dish: 'Plato',
  prep: 'Preparación',
  event: 'Evento',
}

export function yieldText(
  recipe: Pick<Recipe, 'kind' | 'yieldQty' | 'yieldUnit' | 'yieldLabel'>,
): string {
  if (recipe.yieldUnit === 'u') {
    const fallback =
      recipe.kind === 'dish'
        ? recipe.yieldQty === 1
          ? 'porción'
          : 'porciones'
        : recipe.kind === 'event'
          ? recipe.yieldQty === 1
            ? 'persona'
            : 'personas'
          : 'u'
    return `${formatNumber(recipe.yieldQty)} ${recipe.yieldLabel ?? fallback}`
  }
  const qty = formatQty(recipe.yieldQty, recipe.yieldUnit)
  return recipe.yieldLabel ? `${qty} (${recipe.yieldLabel})` : qty
}

export function targetOptions(catalog: CostCatalog, evaluation: Evaluation): TargetOption[] {
  const costByItem = new Map(catalog.costs.map((c) => [c.itemId, c]))
  const items: TargetOption[] = catalog.items
    .filter((item) => item.active)
    .map((item) => {
      const costable = evaluation.items.get(item.id)
      const cost = costByItem.get(item.id)
      const pack = cost
        ? presentationText(cost.packQty, cost.contentQty, cost.contentUnit)
        : item.packLabel
      return {
        key: costableKey({ kind: 'item', id: item.id }),
        kind: 'item' as const,
        id: item.id,
        name: item.name,
        hint: [item.supplierName, pack].filter(Boolean).join(' · ') || null,
        base: costable?.base ?? baseFromStockUnit(item.unit),
        unitCents: costable?.unitCents ?? null,
        complete: costable?.complete ?? false,
        empty: false,
        equiv: costable?.equiv ?? { gPerU: null, mlPerU: null, kgPerL: null },
        recipeKind: null,
      }
    })
  const recipes: TargetOption[] = catalog.recipes.map((recipe) => {
    const cost = evaluation.recipes.get(recipe.id)
    return {
      key: costableKey({ kind: 'recipe', id: recipe.id }),
      kind: 'recipe' as const,
      id: recipe.id,
      name: recipe.name,
      hint: `${KIND_NAME[recipe.kind]} · rinde ${yieldText(recipe)}`,
      base: cost?.base ?? baseOf(recipe.yieldUnit),
      unitCents: hasKnownCost(cost) ? cost.unitCents : null,
      complete: cost?.complete ?? false,
      empty: cost?.empty ?? true,
      equiv: recipe.equiv,
      recipeKind: recipe.kind,
    }
  })
  return [...recipes, ...items]
}

/** Una ficha en la lista. */
export type RecipeCard = {
  id: string
  name: string
  kind: RecipeKind
  category: string | null
  yieldText: string
  /** Por porción (plato), por persona (evento) o por kilo, litro o unidad (preparación). */
  unitCents: number | null
  /** Lo que cuesta el lote entero (todo lo que rinde). */
  totalCents: number | null
  base: BaseUnit
  complete: boolean
  empty: boolean
  issues: number
  reviewed: boolean
  lineCount: number
  /** En cuántas fichas va adentro. */
  usedIn: number
  products: Array<{ menuItemId: string; name: string; priceCents: number; portions: number }>
  /** Del primer producto de la carta: qué parte del precio es mercadería. */
  costPct: number | null
}

export function recipeCards(
  catalog: CostCatalog,
  evaluation: Evaluation,
  menu: ReadonlyArray<MenuProduct>,
): RecipeCard[] {
  const menuById = new Map(menu.map((m) => [m.id, m]))
  const uses = usageCounts(catalog)
  const productsByRecipe = new Map<string, RecipeCard['products']>()
  for (const link of catalog.products) {
    const item = menuById.get(link.menuItemId)
    if (!item) continue
    const list = productsByRecipe.get(link.recipeId) ?? []
    list.push({
      menuItemId: item.id,
      name: item.name,
      priceCents: item.priceCents,
      portions: link.portions,
    })
    productsByRecipe.set(link.recipeId, list)
  }
  return catalog.recipes.map((recipe) => {
    const cost = evaluation.recipes.get(recipe.id)
    const products = productsByRecipe.get(recipe.id) ?? []
    const first = products[0]
    // Una ficha en la que no se pudo calcular nada no tiene costo para mostrar («≥ $ 0» no dice nada).
    const unit = hasKnownCost(cost) ? cost.unitCents : null
    return {
      id: recipe.id,
      name: recipe.name,
      kind: recipe.kind,
      category: recipe.category,
      yieldText: yieldText(recipe),
      unitCents: unit,
      totalCents: hasKnownCost(cost) ? cost.totalCents : null,
      base: cost?.base ?? baseOf(recipe.yieldUnit),
      complete: cost?.complete ?? false,
      empty: cost?.empty ?? true,
      issues: cost?.issues ?? 0,
      reviewed: recipe.reviewedAt !== null,
      lineCount: recipe.lines.length,
      usedIn: uses.get(costableKey({ kind: 'recipe', id: recipe.id })) ?? 0,
      products,
      costPct:
        first && unit !== null && first.priceCents > 0
          ? (unit * first.portions) / first.priceCents
          : null,
    }
  })
}

export type PriceStatus = 'ok' | 'missing' | 'review' | 'stale'

/** Un insumo en la planilla de precios. */
export type PriceRow = {
  item: CostItem
  cost: ItemCost | null
  baseCents: number | null
  base: BaseUnit
  /** Fichas que lo llevan. */
  uses: number
  status: PriceStatus
  /** La presentación que se propone mientras no haya una guardada (sale de cómo lo compra Compras). */
  presentation: { packQty: number; contentQty: number; contentUnit: Unit }
}

/** «x 5 kg» de Compras leído como presentación: 1 × 5 kg. Sin dato, una unidad de su medida. */
export function defaultPresentation(
  item: Pick<CostItem, 'unit' | 'packSize'>,
): PriceRow['presentation'] {
  const base = baseFromStockUnit(item.unit)
  const size = item.packSize !== null && item.packSize > 0 ? item.packSize : 1
  return { packQty: 1, contentQty: size, contentUnit: base }
}

export function priceRows(catalog: CostCatalog, today: string): PriceRow[] {
  const costByItem = new Map(catalog.costs.map((c) => [c.itemId, c]))
  const uses = usageCounts(catalog)
  return catalog.items
    .filter((item) => item.active || costByItem.has(item.id))
    .map((item) => {
      const cost = costByItem.get(item.id) ?? null
      const presentation = cost
        ? { packQty: cost.packQty, contentQty: cost.contentQty, contentUnit: cost.contentUnit }
        : defaultPresentation(item)
      const status: PriceStatus =
        !cost || cost.priceCents === null
          ? 'missing'
          : cost.needsReview
            ? 'review'
            : daysBetween(cost.pricedOn, today) > catalog.settings.priceStaleDays
              ? 'stale'
              : 'ok'
      return {
        item,
        cost,
        baseCents: baseCents(cost),
        base: baseOf(presentation.contentUnit),
        uses: uses.get(costableKey({ kind: 'item', id: item.id })) ?? 0,
        status,
        presentation,
      }
    })
}
