/**
 * Rubros «solo para cobrar» — PURO y testeado (`tests/lib/menu-pos-only.test.ts`).
 *
 * Lo que se cobra en el salón y no es un producto de la carta: los eventos, que se cobran por persona («E-Pizza libre»).
 * No salen en la carta del QR ni van a cocina. Vale para el rubro y para todo lo que tenga adentro, igual que en la base
 * (`private.pos_is_charge`).
 */
type Category = { id: string; parent_id: string | null; pos_only?: boolean | null }

/** Los rubros que son solo para cobrar, por sí mismos o por el que los contiene. */
export function chargeCategoryIds(categories: readonly Category[]): ReadonlySet<string> {
  const out = new Set<string>()
  if (!categories.some((category) => category.pos_only)) return out
  const byId = new Map(categories.map((category) => [category.id, category]))
  for (const category of categories) {
    let at: Category | undefined = category
    for (let depth = 0; at && depth < 12; depth++) {
      if (at.pos_only || out.has(at.id)) {
        out.add(category.id)
        break
      }
      at = at.parent_id ? byId.get(at.parent_id) : undefined
    }
  }
  return out
}

/** La carta sin lo que es solo para cobrar: la que ve el cliente, y la que le toca a la cocina. */
export function withoutCharges<C extends Category, I extends { category_id: string | null }>(menu: {
  categories: readonly C[]
  items: readonly I[]
}): { categories: C[]; items: I[] } {
  const charges = chargeCategoryIds(menu.categories)
  return {
    categories: menu.categories.filter((category) => !charges.has(category.id)),
    items: menu.items.filter((item) => !item.category_id || !charges.has(item.category_id)),
  }
}
