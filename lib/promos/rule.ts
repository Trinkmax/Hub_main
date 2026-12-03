/**
 * Cuánto baja la regla de una rebaja sobre unos renglones — PURO y testeado (`tests/lib/promo-rule.test.ts`). La cuenta que
 * vale es la de la base (`private.pos_promo_rule_cents`, que además mira la condición «con cada…»); esto es para mostrar
 * antes de guardar cómo queda una cuenta, en el armador y en la hoja de descuentos.
 */
import type { PromoRule } from './types'

export type RuleLine = {
  id: string
  /** El producto: con «solo iguales», cada uno arma sus propios pares. */
  menu_item_id?: string
  quantity: number
  unit_price_cents: number
  line_total_cents: number
  /** Lo que suman las aclaraciones con precio de una unidad: un precio especial no las descuenta. */
  extras_cents?: number
}

const percentOf = (cents: number, bp: number): number =>
  Math.floor((cents * bp + 500_000) / 1_000_000) * 100

export function promoRuleCents(lines: ReadonlyArray<RuleLine>, rule: PromoRule): number {
  const scope = lines.reduce((sum, line) => sum + line.line_total_cents, 0)
  if (scope <= 0) return 0
  const bp = rule.bp ?? 0
  if (rule.kind === 'percent') return Math.min(percentOf(scope, bp), scope)
  if (rule.kind === 'price') {
    const price = rule.price_cents ?? 0
    const off = lines.reduce(
      (sum, line) =>
        sum + Math.max(0, line.unit_price_cents - (line.extras_cents ?? 0) - price) * line.quantity,
      0,
    )
    return Math.min(off, scope)
  }
  if (rule.kind === 'nxm') {
    const take = rule.take ?? 2
    // Con «solo iguales» cada producto va por su lado; si no, todos juntos.
    const boxes = new Map<string, number[]>()
    for (const line of lines) {
      const key = rule.pays === 'same' ? (line.menu_item_id ?? line.id) : ''
      const units = boxes.get(key) ?? []
      for (let i = 0; i < line.quantity; i++) {
        units.push(Math.floor(line.line_total_cents / line.quantity))
      }
      boxes.set(key, units)
    }
    let off = 0
    for (const units of boxes.values()) {
      units.sort((a, b) => b - a)
      for (let start = 0; start + take <= units.length; start += take) {
        // Se paga la más cara: descuenta la última del grupo. «La más barata»: descuenta la primera.
        const unit = units[rule.pays === 'lowest' ? start : start + take - 1] ?? 0
        off += bp >= 10_000 ? unit : percentOf(unit, bp)
      }
    }
    return Math.min(off, scope)
  }
  return 0
}
