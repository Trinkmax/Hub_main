import { type Evaluation, hasKnownCost } from './engine'
import type { MenuProduct, Recipe, RecipeProduct, SalesRow } from './types'

/**
 * Lo que deja cada producto de la carta: su precio, lo que cuesta hacerlo (la ficha × las porciones que lleva) y lo
 * vendido. Puro. Los porcentajes van de 0 a 1.
 */

export type Quadrant = 'star' | 'workhorse' | 'gem' | 'rethink'

export type ProductRow = {
  menuItemId: string
  name: string
  category: string | null
  group: string | null
  priceCents: number
  active: boolean
  recipeId: string | null
  recipeName: string | null
  portions: number
  /** Lo que cuesta la mercadería de una unidad vendida. `null`: sin ficha o ficha vacía. */
  costCents: number | null
  /** La ficha tiene todo calculado. Si no, el costo es «por lo menos esto». */
  complete: boolean
  /** Renglones de la ficha con algo para resolver. */
  issues: number
  marginCents: number | null
  /** Qué parte del precio se va en mercadería. */
  costPct: number | null
  units: number
  revenueCents: number
  /** Lo que dejó en el período: margen por unidad × unidades. */
  contributionCents: number | null
  quadrant: Quadrant | null
}

export function buildProductRows(input: {
  menu: ReadonlyArray<MenuProduct>
  products: ReadonlyArray<RecipeProduct>
  recipes: ReadonlyArray<Pick<Recipe, 'id' | 'name'>>
  evaluation: Evaluation
  sales: ReadonlyArray<SalesRow>
}): ProductRow[] {
  const link = new Map(input.products.map((p) => [p.menuItemId, p]))
  const recipeName = new Map(input.recipes.map((r) => [r.id, r.name]))
  const sold = new Map(input.sales.map((s) => [s.menuItemId, s]))

  return input.menu.map((item) => {
    const linked = link.get(item.id)
    const cost = linked ? input.evaluation.recipes.get(linked.recipeId) : undefined
    // Sin ficha, con la ficha vacía o sin ningún renglón calculado, el producto no tiene costo.
    const unit = hasKnownCost(cost) && cost.base === 'u' ? cost.unitCents : null
    const costCents = unit !== null && linked ? unit * linked.portions : null
    const sale = sold.get(item.id)
    const units = sale?.units ?? 0
    const marginCents = costCents === null ? null : item.priceCents - costCents
    return {
      menuItemId: item.id,
      name: item.name,
      category: item.category,
      group: item.group,
      priceCents: item.priceCents,
      active: item.active,
      recipeId: linked?.recipeId ?? null,
      recipeName: linked ? (recipeName.get(linked.recipeId) ?? null) : null,
      portions: linked?.portions ?? 1,
      costCents,
      complete: cost?.complete ?? false,
      issues: cost?.issues ?? 0,
      marginCents,
      costPct: costCents === null || item.priceCents <= 0 ? null : costCents / item.priceCents,
      units,
      revenueCents: sale?.revenueCents ?? 0,
      contributionCents: marginCents === null ? null : marginCents * units,
      quadrant: null,
    }
  })
}

export type MatrixCut = {
  /** A partir de cuántas unidades un producto «se vende mucho»: el 70 % de lo que vende el promedio. */
  unitsCut: number
  /** A partir de cuánto margen por unidad «deja buena plata»: el promedio de lo vendido. */
  marginCut: number
  /** Cuántos productos entraron en la comparación. */
  compared: number
}

/**
 * Ordena los productos en cuatro grupos, comparándolos entre sí (el método clásico de ingeniería de menú):
 * mucho o poco vendido contra el 70 % del promedio de unidades; mucho o poco margen contra el margen promedio de
 * lo vendido. Entran solo los que tienen costo y se vendieron al menos una vez. Devuelve filas nuevas.
 */
export function classify(rows: ReadonlyArray<ProductRow>): {
  rows: ProductRow[]
  cut: MatrixCut | null
} {
  const eligible = rows.filter((r) => r.marginCents !== null && r.units > 0)
  if (eligible.length < 4) return { rows: rows.map((r) => ({ ...r, quadrant: null })), cut: null }
  const totalUnits = eligible.reduce((sum, r) => sum + r.units, 0)
  const totalMargin = eligible.reduce((sum, r) => sum + (r.marginCents ?? 0) * r.units, 0)
  const unitsCut = (totalUnits / eligible.length) * 0.7
  const marginCut = totalMargin / totalUnits
  const ids = new Set(eligible.map((r) => r.menuItemId))
  return {
    cut: { unitsCut, marginCut, compared: eligible.length },
    rows: rows.map((r) => {
      if (!ids.has(r.menuItemId) || r.marginCents === null) return { ...r, quadrant: null }
      const popular = r.units >= unitsCut
      const profitable = r.marginCents >= marginCut
      const quadrant: Quadrant = popular
        ? profitable
          ? 'star'
          : 'workhorse'
        : profitable
          ? 'gem'
          : 'rethink'
      return { ...r, quadrant }
    }),
  }
}

export const QUADRANT_INFO: Record<Quadrant, { label: string; short: string; advice: string }> = {
  star: {
    label: 'Estrellas',
    short: 'Se venden mucho y dejan bien',
    advice: 'Cuidalas: que no falten, que salgan siempre igual y que estén a la vista.',
  },
  workhorse: {
    label: 'Caballitos de batalla',
    short: 'Se venden mucho, dejan poco',
    advice: 'Un retoque de precio o de receta acá se nota enseguida, porque salen todo el tiempo.',
  },
  gem: {
    label: 'Joyas escondidas',
    short: 'Dejan bien, se piden poco',
    advice: 'Mostralas más: arriba en la carta, en la recomendación del mozo, en las redes.',
  },
  rethink: {
    label: 'Para repensar',
    short: 'Se piden poco y dejan poco',
    advice: 'Fijate si vale la pena tenerlos, o si con otra receta u otro precio cambian de grupo.',
  },
}

export type MarginSummary = {
  /** Productos de la carta que se miran (activos y que no son solo para cobrar). */
  products: number
  withRecipe: number
  /** Con ficha y con todo calculado. */
  complete: number
  /** Qué parte de lo vendido (en plata) corresponde a productos con costo. `null` sin ventas. */
  salesCovered: number | null
  /** De cada peso vendido a precio de carta, cuánto es mercadería. Pesado por lo vendido; sin ventas, promedio simple. */
  costPct: number | null
  /** ¿Salió de lo vendido o del promedio simple? */
  weighted: boolean
  /** Lo mismo contra lo que entró de verdad (con promos y descuentos). `null` si no hay ventas. */
  realCostPct: number | null
  /** Lo que dejaron en el período los productos con costo. */
  contributionCents: number
  /** Productos con costo por encima del techo. */
  overTarget: number
}

export function summarize(rows: ReadonlyArray<ProductRow>, targetCostPct: number): MarginSummary {
  const withCost = rows.filter((r) => r.costCents !== null)
  const sold = withCost.filter((r) => r.units > 0)
  const totalRevenue = rows.reduce((sum, r) => sum + r.revenueCents, 0)
  const coveredRevenue = withCost.reduce((sum, r) => sum + r.revenueCents, 0)
  const listSales = sold.reduce((sum, r) => sum + r.priceCents * r.units, 0)
  const costOfSold = sold.reduce((sum, r) => sum + (r.costCents ?? 0) * r.units, 0)
  const realRevenue = sold.reduce((sum, r) => sum + r.revenueCents, 0)
  const withPct = withCost.filter((r) => r.costPct !== null)
  const simple =
    withPct.length > 0
      ? withPct.reduce((sum, r) => sum + (r.costPct ?? 0), 0) / withPct.length
      : null
  const weighted = listSales > 0
  return {
    products: rows.length,
    withRecipe: rows.filter((r) => r.recipeId !== null).length,
    complete: rows.filter((r) => r.costCents !== null && r.complete).length,
    salesCovered: totalRevenue > 0 ? coveredRevenue / totalRevenue : null,
    costPct: weighted ? costOfSold / listSales : simple,
    weighted,
    realCostPct: realRevenue > 0 ? costOfSold / realRevenue : null,
    contributionCents: sold.reduce((sum, r) => sum + (r.contributionCents ?? 0), 0),
    overTarget: withPct.filter((r) => (r.costPct ?? 0) * 100 > targetCostPct + 1e-9).length,
  }
}

/**
 * El precio al que habría que vender para que la mercadería sea el techo que se puso el bar, redondeado para arriba
 * a los $ 100 (nadie cobra $ 16.137).
 */
export function suggestedPriceCents(
  costCents: number | null,
  targetCostPct: number,
): number | null {
  if (costCents === null || costCents <= 0 || targetCostPct <= 0) return null
  const raw = costCents / (targetCostPct / 100)
  return Math.ceil(raw / 10_000 - 1e-9) * 10_000
}
