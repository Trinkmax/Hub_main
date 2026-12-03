/**
 * A qué productos va una promo — PURO y testeado (`tests/lib/promo-scope.test.ts`). Igual que `private.promo_scope_items`:
 * grupos enteros con sus subgrupos (lo nuevo que se cargue ahí entra solo), productos sueltos o toda la carta, menos los
 * que se sacaron a mano.
 */
import { joinNames } from '@/lib/menu/prices/batch'
import type { PromoScope } from './types'

export type ScopeCategory = { id: string; name: string; parent_id: string | null }
export type ScopeItem = { id: string; name: string; category_id: string | null }
export type ScopeMenu = {
  categories: ReadonlyArray<ScopeCategory>
  items: ReadonlyArray<ScopeItem>
}

/** Esos grupos y todo lo que cuelga de ellos. */
export function withSubcategories(
  categories: ReadonlyArray<ScopeCategory>,
  ids: ReadonlyArray<string>,
): Set<string> {
  const children = new Map<string, string[]>()
  for (const category of categories) {
    if (!category.parent_id) continue
    const list = children.get(category.parent_id)
    if (list) list.push(category.id)
    else children.set(category.parent_id, [category.id])
  }
  const known = new Set(categories.map((category) => category.id))
  const out = new Set<string>()
  const queue = ids.filter((id) => known.has(id))
  while (queue.length > 0) {
    const id = queue.pop() as string
    if (out.has(id)) continue
    out.add(id)
    queue.push(...(children.get(id) ?? []))
  }
  return out
}

export function scopeItemIds(scope: PromoScope, menu: ScopeMenu): Set<string> {
  const categories = withSubcategories(menu.categories, scope.categories)
  const items = new Set(scope.items)
  const except = new Set(scope.except)
  const out = new Set<string>()
  for (const item of menu.items) {
    if (except.has(item.id)) continue
    if (
      scope.all ||
      items.has(item.id) ||
      (item.category_id !== null && categories.has(item.category_id))
    ) {
      out.add(item.id)
    }
  }
  return out
}

/** ¿Es un solo producto? Entonces no hay nada que elegir. */
export function onlyItem(scope: PromoScope, menu: ScopeMenu): string | null {
  const ids = scopeItemIds(scope, menu)
  return ids.size === 1 ? ([...ids][0] ?? null) : null
}

/** «Hamburguesas», «Lomo del Chef y Lomo Completo», «toda la carta, menos Sin TACC»: a qué va, en palabras. */
export function scopeLabel(scope: PromoScope, menu: ScopeMenu, max = 3): string {
  const categoryName = new Map(menu.categories.map((category) => [category.id, category.name]))
  const itemName = new Map(menu.items.map((item) => [item.id, item.name]))
  const except = scope.except.flatMap((id) => itemName.get(id) ?? [])
  const minus = except.length > 0 ? `, menos ${joinNames(except, 2)}` : ''
  if (scope.all) return `toda la carta${minus}`
  const names = [
    ...scope.categories.flatMap((id) => categoryName.get(id)?.trim() ?? []),
    ...scope.items.flatMap((id) => itemName.get(id)?.trim() ?? []),
  ]
  return names.length === 0 ? '' : `${joinNames(names, max)}${minus}`
}

// ─── Elegir en el armador ────────────────────────────────────────────────────

/** Cuánto de un grupo está elegido: todo, una parte o nada. */
export type ScopeState = 'all' | 'some' | 'none'

export function categoryState(scope: PromoScope, categoryId: string, menu: ScopeMenu): ScopeState {
  const inside = withSubcategories(menu.categories, [categoryId])
  const own = menu.items.filter((item) => item.category_id !== null && inside.has(item.category_id))
  if (own.length === 0) return scope.all || scope.categories.includes(categoryId) ? 'all' : 'none'
  const chosen = scopeItemIds(scope, menu)
  const count = own.filter((item) => chosen.has(item.id)).length
  return count === 0 ? 'none' : count === own.length ? 'all' : 'some'
}

/** Tocar un grupo: si ya está entero lo saca; si no, lo pone entero (y limpia lo suelto que tenía adentro). */
export function toggleCategory(scope: PromoScope, categoryId: string, menu: ScopeMenu): PromoScope {
  const inside = withSubcategories(menu.categories, [categoryId])
  const itemsInside = new Set(
    menu.items.flatMap((item) =>
      item.category_id !== null && inside.has(item.category_id) ? [item.id] : [],
    ),
  )
  const full = categoryState(scope, categoryId, menu) === 'all'
  // De arriba (toda la carta, o un grupo que lo contiene) no se puede sacar un grupo: se sacan sus productos.
  const ancestor = scope.all || coveredFromAbove(scope, categoryId, menu)
  const clean = {
    ...scope,
    categories: scope.categories.filter((id) => !inside.has(id)),
    items: scope.items.filter((id) => !itemsInside.has(id)),
    except: scope.except.filter((id) => !itemsInside.has(id)),
  }
  if (full) return ancestor ? { ...clean, except: [...clean.except, ...itemsInside] } : clean
  return ancestor ? clean : { ...clean, categories: [...clean.categories, categoryId] }
}

/** Tocar un producto: lo pone o lo saca, sin romper el grupo que lo contiene. */
export function toggleItem(scope: PromoScope, itemId: string, menu: ScopeMenu): PromoScope {
  const on = scopeItemIds(scope, menu).has(itemId)
  const item = menu.items.find((candidate) => candidate.id === itemId)
  const covered =
    scope.all ||
    (item?.category_id !== null &&
      item !== undefined &&
      withSubcategories(menu.categories, scope.categories).has(item.category_id as string))
  if (on) {
    return covered
      ? { ...scope, except: [...scope.except.filter((id) => id !== itemId), itemId] }
      : { ...scope, items: scope.items.filter((id) => id !== itemId) }
  }
  return covered
    ? { ...scope, except: scope.except.filter((id) => id !== itemId) }
    : { ...scope, items: [...scope.items.filter((id) => id !== itemId), itemId] }
}

function coveredFromAbove(scope: PromoScope, categoryId: string, menu: ScopeMenu): boolean {
  const parentOf = new Map(menu.categories.map((category) => [category.id, category.parent_id]))
  const chosen = new Set(scope.categories)
  let current = parentOf.get(categoryId) ?? null
  for (let depth = 0; current !== null && depth < 12; depth++) {
    if (chosen.has(current)) return true
    current = parentOf.get(current) ?? null
  }
  return false
}
