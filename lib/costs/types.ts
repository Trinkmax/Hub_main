/**
 * Costos (docs/features/costos.md): fichas técnicas, precio de los insumos y lo que deja cada plato.
 *
 * Los insumos son los de Compras (`pur_items`); acá se les suma el precio. Una ficha es un plato (lo que se vende, por
 * porción) o una preparación (un lote que usan otras fichas). Módulo de tipos, puro.
 */

export const UNITS = ['kg', 'g', 'L', 'ml', 'u'] as const
/** En qué se escribe una cantidad: peso, volumen o unidades. */
export type Unit = (typeof UNITS)[number]
/** En qué se guarda un costo: por kilo, por litro o por unidad. */
export type BaseUnit = 'kg' | 'L' | 'u'

/**
 * Cómo pasar de una medida a otra cuando la ficha usa el insumo distinto de como se compra: «1 unidad pesa 600 g»,
 * «1 unidad trae 350 ml», «1 litro pesa 0,92 kg». Sin el dato, la cuenta no se hace (no se inventa).
 */
export type Equiv = {
  gPerU: number | null
  mlPerU: number | null
  kgPerL: number | null
}

export const NO_EQUIV: Equiv = { gPerU: null, mlPerU: null, kgPerL: null }

/** Un insumo de Compras, con lo que Costos muestra de él. */
export type CostItem = {
  id: string
  code: string | null
  name: string
  /** La unidad en la que Compras lo cuenta (kg, unidad, atado…): orienta la presentación que se propone. */
  unit: string
  packLabel: string | null
  packSize: number | null
  supplierId: string | null
  supplierName: string | null
  active: boolean
}

export type CostSource = 'manual' | 'bulk' | 'import'

/** El precio vigente de un insumo: lo que se paga por una presentación. */
export type ItemCost = {
  itemId: string
  /** Lo que se paga por la presentación entera, en centavos. `null`: todavía sin precio. */
  priceCents: number | null
  /** Envases que trae la compra («6» en 6 × 1,5 L). */
  packQty: number
  /** Lo que trae cada envase. */
  contentQty: number
  contentUnit: Unit
  /** Qué parte se aprovecha después de limpiar (100 = todo). */
  yieldPct: number
  equiv: Equiv
  /** De cuándo es el precio (`YYYY-MM-DD`). */
  pricedOn: string
  /** Viene de una planilla vieja o de una lectura automática: alguien lo tiene que confirmar. */
  needsReview: boolean
  source: CostSource
  note: string | null
}

/**
 * `dish`: lo que se vende, por porción. `event`: lo que lleva un evento entero (un coreano, un ramen), por persona; se
 * cobra con su producto «E-…». `prep`: un lote que usan otras fichas (salsas, milanesas, lactonesa).
 */
export const RECIPE_KINDS = ['dish', 'prep', 'event'] as const
export type RecipeKind = (typeof RECIPE_KINDS)[number]

/** Las fichas que se venden (plato o evento) rinden en porciones o personas; las preparaciones, en kilos, litros o unidades. */
export function isSold(kind: RecipeKind): boolean {
  return kind !== 'prep'
}

export type RecipeLine = {
  id: string
  position: number
  itemId: string | null
  subRecipeId: string | null
  /** Como lo dice la ficha («Medallón de carne (B2)»). Si el renglón no apunta a nada, es todo lo que hay. */
  label: string
  qty: number | null
  unit: Unit | null
  /** La cantidad como la escribió quien hizo la ficha («2 fetas (40 g)»). */
  qtyText: string | null
  note: string | null
  /** No suma costo: agua, sal a gusto. */
  noCost: boolean
}

export type Recipe = {
  id: string
  kind: RecipeKind
  name: string
  category: string | null
  description: string | null
  /** Cuánto rinde: porciones en un plato; kilos, litros o unidades en una preparación. */
  yieldQty: number
  yieldUnit: Unit
  yieldLabel: string | null
  equiv: Equiv
  steps: string[]
  notes: string | null
  reviewedAt: string | null
  updatedAt: string
  lines: RecipeLine[]
}

/** Con qué producto de la carta se vende una ficha. */
export type RecipeProduct = {
  menuItemId: string
  recipeId: string
  /** Porciones de la ficha que lleva el producto: media pizza = 0,5. */
  portions: number
}

export type CostSettings = {
  /** El techo de costo de mercadería, en porcentaje del precio (30 = de cada $ 100, $ 30). */
  targetCostPct: number
  /** A los cuántos días un precio se considera viejo. */
  priceStaleDays: number
}

export const DEFAULT_SETTINGS: CostSettings = { targetCostPct: 30, priceStaleDays: 45 }

export type CostCatalog = {
  items: CostItem[]
  costs: ItemCost[]
  recipes: Recipe[]
  products: RecipeProduct[]
  settings: CostSettings
}

/**
 * Los insumos con los que Costos trabaja: los activos de Compras y los que ya tienen su precio cargado acá aunque
 * Compras no los cuente. Es el caso de la barra: sus botellas están desactivadas en Compras para no entrar en los
 * conteos, los pedidos ni los avisos de la cocina, y las fichas de los tragos las usan igual. Uno desactivado y sin
 * precio no se ofrece: es uno que el bar dejó de comprar.
 */
export function usableItems(catalog: Pick<CostCatalog, 'items' | 'costs'>): CostItem[] {
  const priced = new Set(catalog.costs.map((cost) => cost.itemId))
  return catalog.items.filter((item) => item.active || priced.has(item.id))
}

/** Un producto de la carta, con el precio de la sucursal que se mira. */
export type MenuProduct = {
  id: string
  name: string
  /** La categoría donde está («Hamburguesas») y la de arriba, si tiene («Comida»). */
  category: string | null
  group: string | null
  priceCents: number
  active: boolean
  /** Rubros que solo existen para cobrar (eventos): no son platos. */
  posOnly: boolean
  position: number
}

/** Lo vendido de un producto en el período. */
export type SalesRow = {
  menuItemId: string
  units: number
  revenueCents: number
}

/** De qué lado sale un producto: la estación que lo prepara dice si es comida o bebida. Sin estación, `other` (los eventos). */
export type SaleKind = 'food' | 'drink' | 'other'

/** Lo vendido de un producto en un día de servicio (lo que «En vivo» llama comandado). */
export type DaySale = {
  day: string
  menuItemId: string
  kind: SaleKind
  units: number
  revenueCents: number
}

/** Las ventas de un período, día por día, con lo que no se cobró (descuentos e invitaciones) de cada día. */
export type SalesByDay = {
  rows: DaySale[]
  discounts: Array<{ day: string; cents: number }>
}

/** A qué apunta un renglón. */
export type LineTarget = { kind: 'item'; id: string } | { kind: 'recipe'; id: string }

export type PriceChange = {
  id: string
  itemId: string
  itemName: string
  baseUnit: BaseUnit
  oldBaseCents: number | null
  newBaseCents: number | null
  presentation: string | null
  source: CostSource
  impact: Array<{ id: string; name: string; old: number; new: number }>
  impactCount: number
  changedByName: string | null
  createdAt: string
}
