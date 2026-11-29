/**
 * Marca y medida en la carta del mozo — PURO y testeado (`tests/lib/pos-order-brand.test.ts`).
 *
 * Nacho, 28/11/2026: «botón de marca y medida en la carta para comandar, todo con su respectiva medida […]
 * que el producto no sea la línea, si no que lo dividas en los productos que corresponde: si hay que comandar
 * una Fanta, que se pueda». Cada bebida es su propio producto y se llama «Marca · Medida» («Fanta · Vidrio
 * 350 ml»): así lo dicen la comanda, la cocina, la cuenta y los reportes, sin tocar la base.
 *
 * En la carta del mozo, los productos de una misma marca (dentro de una sección) van en UN renglón: la marca
 * y un botón por medida con su precio. Un toque en la medida la carga. Lo que no se llama «Marca · Medida»
 * sigue siendo un renglón común.
 */

/** Lo que separa la marca de la medida en el nombre del producto. */
export const BRAND_SEPARATOR = ' · '

/** «Fanta · Vidrio 350 ml» → { brand: 'Fanta', size: 'Vidrio 350 ml' }. Sin separador → `null`. */
export function splitBrand(name: string): { brand: string; size: string } | null {
  const at = name.indexOf(BRAND_SEPARATOR)
  if (at <= 0) return null
  const brand = name.slice(0, at).trim()
  const size = name.slice(at + BRAND_SEPARATOR.length).trim()
  if (!brand || !size) return null
  return { brand, size }
}

export type BrandSize<T> = { item: T; size: string }

export type PickerRow<T> =
  | { kind: 'item'; item: T }
  | { kind: 'brand'; key: string; brand: string; sizes: BrandSize<T>[] }

/**
 * Los renglones de una sección: cada marca una sola vez (donde aparece primero), con sus medidas en el orden
 * de la carta; lo demás, igual que siempre.
 */
export function brandRows<T extends { name: string }>(items: readonly T[]): PickerRow<T>[] {
  const rows: PickerRow<T>[] = []
  const byBrand = new Map<string, Extract<PickerRow<T>, { kind: 'brand' }>>()
  for (const item of items) {
    const parts = splitBrand(item.name)
    if (!parts) {
      rows.push({ kind: 'item', item })
      continue
    }
    const key = parts.brand.toLocaleLowerCase('es')
    const existing = byBrand.get(key)
    if (existing) {
      existing.sizes.push({ item, size: parts.size })
      continue
    }
    const row: Extract<PickerRow<T>, { kind: 'brand' }> = {
      kind: 'brand',
      key,
      brand: parts.brand,
      sizes: [{ item, size: parts.size }],
    }
    byBrand.set(key, row)
    rows.push(row)
  }
  return rows
}
