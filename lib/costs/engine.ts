import type { BaseUnit, CostItem, Equiv, ItemCost, LineTarget, Recipe, RecipeLine } from './types'
import { NO_EQUIV } from './types'
import {
  baseFromStockUnit,
  baseOf,
  convertBase,
  type EquivField,
  equivFieldFor,
  toBase,
} from './units'

/**
 * La cuenta de Costos. Pura: la usan el servidor, la ficha mientras se edita, el simulador y las pruebas.
 *
 *   costo por kilo, litro o unidad de un insumo = lo que se paga ÷ (envases × contenido × lo que se aprovecha)
 *   costo de un renglón = cantidad (pasada a la medida de compra) × costo por medida
 *   costo de una ficha  = la suma de sus renglones; por porción (o por kilo), dividido lo que rinde
 *
 * Una ficha puede llevar otra (la milanesa lleva pan rallado; la napolitana lleva la milanesa). Lo que no se puede
 * calcular no frena la suma: se suma lo que se sabe y la ficha queda marcada como incompleta, diciendo qué le falta.
 */

/** Por qué un renglón no tiene costo, o lo tiene a medias. */
export type LineIssue =
  /** No apunta a ningún insumo ni preparación. */
  | 'unlinked'
  /** El insumo o la preparación a la que apuntaba ya no está. */
  | 'missing'
  /** Falta la cantidad o la unidad. */
  | 'no_qty'
  /** El insumo no tiene precio cargado. */
  | 'no_price'
  /** Se usa en una medida que no se puede pasar a la de compra sin una equivalencia. */
  | 'unit_mismatch'
  /** La preparación que lleva todavía no tiene receta. */
  | 'sub_empty'
  /** La preparación que lleva tiene faltantes: se suma lo que se sabe de ella. */
  | 'sub_incomplete'
  /** La preparación termina llevando a esta misma ficha. */
  | 'cycle'

export type LineCost = {
  lineId: string
  /** Centavos (con decimales). `null`: no se pudo calcular nada. */
  cents: number | null
  issue: LineIssue | null
  /** Con `unit_mismatch`: qué equivalencia destraba la cuenta, y de quién. */
  needs: { target: LineTarget; field: EquivField } | null
}

export type RecipeCost = {
  recipeId: string
  /** La suma de lo que se pudo calcular. */
  totalCents: number
  /** Todos los renglones tienen costo (o no suman costo) y las preparaciones que lleva también. */
  complete: boolean
  /** Sin renglones: es una ficha por cargar. */
  empty: boolean
  /** Por porción, kilo, litro o unidad de lo que rinde. `null` en una ficha vacía. */
  unitCents: number | null
  base: BaseUnit
  lines: LineCost[]
  /** Renglones con algo para resolver. */
  issues: number
}

/** Algo que tiene un costo por medida y puede ir en un renglón: un insumo o una ficha. */
export type Costable = {
  kind: 'item' | 'recipe'
  id: string
  base: BaseUnit
  unitCents: number | null
  complete: boolean
  empty: boolean
  equiv: Equiv
}

export function costableKey(target: LineTarget): string {
  return `${target.kind === 'item' ? 'i' : 'r'}:${target.id}`
}

export function targetOf(line: Pick<RecipeLine, 'itemId' | 'subRecipeId'>): LineTarget | null {
  if (line.itemId) return { kind: 'item', id: line.itemId }
  if (line.subRecipeId) return { kind: 'recipe', id: line.subRecipeId }
  return null
}

function valid(n: number | null | undefined): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n > 0
}

/**
 * El costo por kilo, litro o unidad aprovechable de un insumo, en centavos. `null` si falta el precio o la
 * presentación no cierra.
 */
export function baseCents(cost: ItemCost | undefined | null): number | null {
  if (!cost || !valid(cost.priceCents) || !valid(cost.packQty) || !valid(cost.contentQty))
    return null
  if (!valid(cost.yieldPct) || cost.yieldPct > 100) return null
  const usable = cost.packQty * toBase(cost.contentQty, cost.contentUnit) * (cost.yieldPct / 100)
  return usable > 0 ? cost.priceCents / usable : null
}

export function itemCostable(
  item: Pick<CostItem, 'id' | 'unit'>,
  cost: ItemCost | undefined,
): Costable {
  const unitCents = baseCents(cost)
  return {
    kind: 'item',
    id: item.id,
    // Sin precio todavía, la medida sale de cómo lo cuenta Compras: alcanza para avisar qué va a faltar.
    base: cost ? baseOf(cost.contentUnit) : baseFromStockUnit(item.unit),
    unitCents,
    complete: unitCents !== null,
    empty: false,
    equiv: cost?.equiv ?? NO_EQUIV,
  }
}

/** El costo de un renglón contra aquello a lo que apunta. `target` indefinido = ya no existe. */
export function costLine(line: RecipeLine, target: Costable | undefined | 'cycle'): LineCost {
  const none = (issue: LineIssue): LineCost => ({
    lineId: line.id,
    cents: null,
    issue,
    needs: null,
  })
  if (line.noCost) return { lineId: line.id, cents: 0, issue: null, needs: null }
  const ref = targetOf(line)
  if (!ref) return none('unlinked')
  if (target === 'cycle') return none('cycle')
  if (!target) return none('missing')
  if (line.qty === null || line.unit === null || !Number.isFinite(line.qty) || line.qty < 0)
    return none('no_qty')
  if (target.unitCents === null) {
    if (target.kind === 'item') return none('no_price')
    return none(target.empty ? 'sub_empty' : 'sub_incomplete')
  }
  const from = baseOf(line.unit)
  const inTargetBase = convertBase(toBase(line.qty, line.unit), from, target.base, target.equiv)
  if (inTargetBase === null) {
    const field = equivFieldFor(from, target.base)
    return {
      lineId: line.id,
      cents: null,
      issue: 'unit_mismatch',
      needs: field ? { target: ref, field } : null,
    }
  }
  const cents = inTargetBase * target.unitCents
  return {
    lineId: line.id,
    cents,
    issue: target.kind === 'recipe' && !target.complete ? 'sub_incomplete' : null,
    needs: null,
  }
}

/** El costo de una ficha, dado cómo encontrar lo que llevan sus renglones. */
export function costRecipe(
  recipe: Pick<Recipe, 'id' | 'yieldQty' | 'yieldUnit' | 'lines'>,
  lookup: (target: LineTarget) => Costable | undefined | 'cycle',
): RecipeCost {
  let total = 0
  let issues = 0
  const lines = recipe.lines.map((line) => {
    const ref = targetOf(line)
    const result = costLine(line, ref ? lookup(ref) : undefined)
    if (result.cents !== null) total += result.cents
    if (result.issue !== null) issues += 1
    return result
  })
  const base = baseOf(recipe.yieldUnit)
  const empty = recipe.lines.length === 0
  const yieldBase = valid(recipe.yieldQty) ? toBase(recipe.yieldQty, recipe.yieldUnit) : null
  return {
    recipeId: recipe.id,
    totalCents: total,
    complete: !empty && issues === 0,
    empty,
    unitCents: empty || yieldBase === null ? null : total / yieldBase,
    base,
    lines,
    issues,
  }
}

/**
 * ¿Hay un costo para mostrar? Una ficha vacía no tiene; una en la que no se pudo calcular NINGÚN renglón tampoco: su
 * «por lo menos $ 0» no dice nada (y haría pasar por ganancia pura lo que solo es falta de datos).
 */
export function hasKnownCost(cost: RecipeCost | undefined | null): cost is RecipeCost {
  if (!cost || cost.empty || cost.unitCents === null) return false
  return cost.complete || cost.totalCents > 0
}

export function recipeCostable(recipe: Pick<Recipe, 'id' | 'equiv'>, cost: RecipeCost): Costable {
  return {
    kind: 'recipe',
    id: recipe.id,
    base: cost.base,
    // Una preparación en la que no se pudo calcular nada no aporta un «$ 0»: no tiene costo todavía.
    unitCents: hasKnownCost(cost) ? cost.unitCents : null,
    complete: cost.complete,
    empty: cost.empty,
    equiv: recipe.equiv,
  }
}

export type Evaluation = {
  items: ReadonlyMap<string, Costable>
  recipes: ReadonlyMap<string, RecipeCost>
  /** Lo que lleva un renglón, ya calculado. */
  costable(target: LineTarget): Costable | undefined
}

export type EvaluateInput = {
  items: ReadonlyArray<Pick<CostItem, 'id' | 'unit'>>
  costs: ReadonlyArray<ItemCost>
  recipes: ReadonlyArray<Recipe>
}

export type EvaluateOptions = {
  /** Para simular un aumento: por cuánto se multiplica el precio de cada insumo (1 = igual). */
  priceFactor?: (itemId: string) => number
}

/** Calcula todo el fichero de una vez: cada insumo y cada ficha, con las fichas que llevan otras fichas. */
export function evaluate(input: EvaluateInput, options: EvaluateOptions = {}): Evaluation {
  const costByItem = new Map(input.costs.map((c) => [c.itemId, c]))
  const items = new Map<string, Costable>()
  for (const item of input.items) {
    const costable = itemCostable(item, costByItem.get(item.id))
    const factor = options.priceFactor?.(item.id) ?? 1
    items.set(
      item.id,
      costable.unitCents !== null && factor !== 1
        ? { ...costable, unitCents: costable.unitCents * factor }
        : costable,
    )
  }

  const byId = new Map(input.recipes.map((r) => [r.id, r]))
  const done = new Map<string, RecipeCost>()
  const visiting = new Set<string>()

  const solve = (recipe: Recipe): RecipeCost => {
    const cached = done.get(recipe.id)
    if (cached) return cached
    visiting.add(recipe.id)
    const cost = costRecipe(recipe, (target) => {
      if (target.kind === 'item') return items.get(target.id)
      const sub = byId.get(target.id)
      if (!sub) return undefined
      if (visiting.has(sub.id)) return 'cycle'
      return recipeCostable(sub, solve(sub))
    })
    visiting.delete(recipe.id)
    done.set(recipe.id, cost)
    return cost
  }
  for (const recipe of input.recipes) solve(recipe)

  return {
    items,
    recipes: done,
    costable(target) {
      if (target.kind === 'item') return items.get(target.id)
      const recipe = byId.get(target.id)
      const cost = done.get(target.id)
      return recipe && cost ? recipeCostable(recipe, cost) : undefined
    },
  }
}

/** Las fichas que llevan esta (directo o a través de otras): las que cambian si esta cambia. */
export function dependentsOf(
  target: LineTarget,
  recipes: ReadonlyArray<Pick<Recipe, 'id' | 'lines'>>,
): Set<string> {
  const usedBy = new Map<string, Set<string>>()
  for (const recipe of recipes) {
    for (const line of recipe.lines) {
      const ref = targetOf(line)
      if (!ref) continue
      const key = costableKey(ref)
      const set = usedBy.get(key) ?? new Set<string>()
      set.add(recipe.id)
      usedBy.set(key, set)
    }
  }
  const out = new Set<string>()
  const queue = [costableKey(target)]
  while (queue.length > 0) {
    const key = queue.pop()
    if (key === undefined) break
    for (const id of usedBy.get(key) ?? []) {
      if (out.has(id)) continue
      out.add(id)
      queue.push(costableKey({ kind: 'recipe', id }))
    }
  }
  return out
}

/** ¿Poner `sub` adentro de `recipeId` haría que una ficha termine llevándose a sí misma? */
export function wouldCycle(
  recipeId: string,
  subRecipeId: string,
  recipes: ReadonlyArray<Pick<Recipe, 'id' | 'lines'>>,
): boolean {
  if (recipeId === subRecipeId) return true
  return dependentsOf({ kind: 'recipe', id: recipeId }, recipes).has(subRecipeId)
}
