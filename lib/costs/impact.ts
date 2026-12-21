import { type EvaluateInput, type Evaluation, evaluate } from './engine'
import { buildProductRows, type ProductRow, suggestedPriceCents } from './products'
import type { ItemCost, MenuProduct, Recipe, RecipeProduct, SalesRow } from './types'

/**
 * Qué se mueve cuando cambia un precio de compra. Puro: lo usan el aviso después de guardar, el historial y el
 * simulador de aumentos.
 */

export type RecipeImpact = {
  id: string
  name: string
  kind: Recipe['kind']
  /** Centavos por porción (o por kilo, en una preparación), antes y después. */
  old: number
  new: number
}

/** Las fichas cuyo costo cambia entre dos cálculos, de la que más cambia en plata a la que menos. */
export function recipeImpacts(
  recipes: ReadonlyArray<Pick<Recipe, 'id' | 'name' | 'kind'>>,
  before: Evaluation,
  after: Evaluation,
): RecipeImpact[] {
  const out: RecipeImpact[] = []
  for (const recipe of recipes) {
    const a = before.recipes.get(recipe.id)?.unitCents ?? null
    const b = after.recipes.get(recipe.id)?.unitCents ?? null
    if (a === null && b === null) continue
    const oldCents = a ?? 0
    const newCents = b ?? 0
    if (Math.abs(newCents - oldCents) < 0.5) continue
    out.push({ id: recipe.id, name: recipe.name, kind: recipe.kind, old: oldCents, new: newCents })
  }
  return out.sort((x, y) => Math.abs(y.new - y.old) - Math.abs(x.new - x.old))
}

/** El catálogo con unos precios cambiados (los que vienen pisan a los que había). */
export function withCosts(input: EvaluateInput, changed: ReadonlyArray<ItemCost>): EvaluateInput {
  const ids = new Set(changed.map((c) => c.itemId))
  return { ...input, costs: [...input.costs.filter((c) => !ids.has(c.itemId)), ...changed] }
}

/** Lo que se guarda en el historial: los platos que más cambian (las preparaciones solo si no hay platos). */
export function impactForHistory(impacts: ReadonlyArray<RecipeImpact>, limit = 6) {
  const dishes = impacts.filter((i) => i.kind !== 'prep')
  const list = dishes.length > 0 ? dishes : impacts
  return {
    count: list.length,
    top: list.slice(0, limit).map((i) => ({
      id: i.id,
      name: i.name,
      old: Math.round(i.old),
      new: Math.round(i.new),
    })),
  }
}

export type SimulatedProduct = {
  row: ProductRow
  newCostCents: number
  newCostPct: number | null
  /** El precio que deja el mismo porcentaje de mercadería que hoy, redondeado para arriba a los $ 100. */
  keepMarginPriceCents: number | null
  /** El precio para volver al techo del bar. */
  targetPriceCents: number | null
}

export type Simulation = {
  products: SimulatedProduct[]
  /** De cada peso vendido, cuánto es mercadería: hoy y con el aumento (pesado por lo vendido). */
  costPctBefore: number | null
  costPctAfter: number | null
  /** Lo que se dejaría de ganar en el período si no se toca ningún precio. */
  lostCents: number
}

/**
 * «¿Y si aumenta…?»: los productos de la carta que se encarecen si a unos insumos se les aplica un aumento, y a
 * cuánto habría que venderlos para no perder margen.
 */
export function simulateIncrease(input: {
  catalog: EvaluateInput
  recipes: ReadonlyArray<Pick<Recipe, 'id' | 'name'>>
  menu: ReadonlyArray<MenuProduct>
  products: ReadonlyArray<RecipeProduct>
  sales: ReadonlyArray<SalesRow>
  /** Insumo → cuánto aumenta (0.1 = 10 %). */
  increases: ReadonlyMap<string, number>
  targetCostPct: number
}): Simulation {
  const base = evaluate(input.catalog)
  const raised = evaluate(input.catalog, {
    priceFactor: (itemId) => 1 + (input.increases.get(itemId) ?? 0),
  })
  const rowsOf = (evaluation: Evaluation) =>
    buildProductRows({
      menu: input.menu,
      products: input.products,
      recipes: input.recipes,
      evaluation,
      sales: input.sales,
    })
  const before = rowsOf(base)
  const after = new Map(rowsOf(raised).map((r) => [r.menuItemId, r]))

  const products: SimulatedProduct[] = []
  let listSales = 0
  let costBefore = 0
  let costAfter = 0
  let lost = 0
  for (const row of before) {
    const next = after.get(row.menuItemId)
    if (row.costCents === null || !next || next.costCents === null) continue
    if (row.units > 0) {
      listSales += row.priceCents * row.units
      costBefore += row.costCents * row.units
      costAfter += next.costCents * row.units
    }
    const delta = next.costCents - row.costCents
    if (Math.abs(delta) < 0.5) continue
    lost += delta * row.units
    const keep =
      row.costPct !== null && row.costPct > 0
        ? Math.ceil(next.costCents / row.costPct / 10_000 - 1e-9) * 10_000
        : null
    products.push({
      row,
      newCostCents: next.costCents,
      newCostPct: next.costPct,
      keepMarginPriceCents: keep,
      targetPriceCents: suggestedPriceCents(next.costCents, input.targetCostPct),
    })
  }
  products.sort(
    (a, b) =>
      (b.newCostCents - (b.row.costCents ?? 0)) * Math.max(b.row.units, 1) -
      (a.newCostCents - (a.row.costCents ?? 0)) * Math.max(a.row.units, 1),
  )
  return {
    products,
    costPctBefore: listSales > 0 ? costBefore / listSales : null,
    costPctAfter: listSales > 0 ? costAfter / listSales : null,
    lostCents: lost,
  }
}
