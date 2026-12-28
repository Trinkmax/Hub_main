/**
 * Lo comandado, ya sin los descuentos — PURO y testeado (`tests/lib/pos-today-net.test.ts`).
 *
 * Pedido del 28/12/2026: en «En vivo», a lo comandado se le restan los descuentos (y las invitaciones) pero no las señas.
 * Un descuento es plata que no entra nunca; una seña ya entró, otro día.
 *
 * Se reparte renglón por renglón, así todo lo que la pantalla llama comandado (el número grande, cada hora, la comida y la
 * bebida, cada producto, cada persona, cada sucursal) suma lo mismo:
 *   · en una cuenta cerrada, el descuento que quedó escrito al cerrarla;
 *   · en una mesa abierta, el que tiene puesto ahora, con la misma cuenta que la base (`private.pos_bill`);
 *   · el de unos productos (una promo, un 2x1) baja lo de esos productos; el de toda la mesa, parejo lo que queda.
 */

import { discountAmount, itemRuleCents } from '@/lib/pos/cash/bill'

/** Un descuento vigente, con lo que hace falta para saber cuánto baja. */
export type NetDiscount = {
  sessionId: string
  kind: 'percent' | 'amount'
  /** Puntos básicos (1000 = 10 %) o centavos. */
  value: number
  /** Los renglones a los que va; `null` = toda la mesa. */
  itemIds: readonly string[] | null
  /** El porcentaje de esos productos (puntos básicos); `null` = 2x1. */
  itemBp: number | null
  /**
   * Salió de una promo: su monto lo mantiene al día la base. `lines`: cuántos renglones arman el combo (vale entero o
   * nada: si se dio de baja una parte, el resto queda a precio normal).
   */
  promo: { lines: number | null } | null
  /** Lo que se perdió de la promo porque alguien pagó con otro medio. */
  lostCents: number
}

export type NetLine = {
  /** El renglón de la comanda (`ticket_items.id`). */
  id: string
  sessionId: string
  quantity: number
  totalCents: number
  cancelled: boolean
}

/** Lo consumido en una cuenta y lo que bajan sus descuentos. */
export type SessionTotal = { subtotalCents: number; discountCents: number }

const sumOf = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0)

/**
 * Reparte un monto según lo que vale cada parte: enteros, que suman exacto, y a ninguna le toca más de lo que vale. En
 * pesos enteros, salvo que haya centavos sueltos.
 */
export function shareOut(totalCents: number, weights: readonly number[]): number[] {
  const all = sumOf(weights)
  if (totalCents <= 0 || all <= 0) return weights.map(() => 0)
  const unit = [totalCents, ...weights].every((cents) => cents % 100 === 0) ? 100 : 1
  const amount = Math.min(totalCents, all) / unit
  let seen = 0
  let given = 0
  return weights.map((weight) => {
    seen += weight
    const upTo = Math.round(amount * (seen / all))
    const part = upTo - given
    given = upTo
    return part * unit
  })
}

const isLive = (line: NetLine) => !line.cancelled

function scopeOf<L extends NetLine>(lines: readonly L[], discount: NetDiscount): L[] {
  const ids = new Set(discount.itemIds ?? [])
  return lines.filter((line) => ids.has(line.id))
}

/** Lo que baja hoy un descuento de productos sobre los renglones vivos, igual que `private.pos_item_discount_cents`. */
function itemDiscountNow(lines: readonly NetLine[], discount: NetDiscount): number {
  const scope = scopeOf(lines, discount)
  const cents = sumOf(scope.map((line) => line.totalCents))
  let rule: number
  if (discount.promo) {
    const broken = discount.promo.lines !== null && discount.promo.lines !== scope.length
    rule = broken ? 0 : cents
  } else {
    rule = itemRuleCents(
      scope.map((line) => ({
        id: line.id,
        quantity: line.quantity,
        line_total_cents: line.totalCents,
      })),
      discount.itemBp,
    )
  }
  return Math.max(0, Math.min(discount.value, rule) - discount.lostCents)
}

/**
 * Lo que bajan, juntos, los descuentos que una mesa abierta tiene puestos ahora, igual que `private.pos_bill`: primero los
 * de productos; el porcentaje de la mesa va sobre lo que queda; nunca más que lo consumido.
 */
export function openDiscountCents(
  subtotalCents: number,
  lines: readonly NetLine[],
  discounts: readonly NetDiscount[],
): number {
  let items = 0
  let percentBp = 0
  let fixed = 0
  for (const discount of discounts) {
    if (discount.itemIds !== null) items += itemDiscountNow(lines, discount)
    else if (discount.kind === 'percent') percentBp += discount.value
    else fixed += discount.value
  }
  const base = Math.max(subtotalCents - items, 0)
  const percent = discountAmount(base, 'percent', Math.min(percentBp, 10_000))
  return Math.min(Math.max(subtotalCents, 0), items + percent + fixed)
}

/** Lo que queda de cada renglón de una cuenta, en el orden en que vinieron. */
function netOfSession(
  lines: readonly NetLine[],
  whole: SessionTotal,
  discounts: readonly NetDiscount[],
): number[] {
  const left = lines.map((line) => line.totalCents)
  // Una cuenta que cruzó las 5 tiene renglones en otro día: su parte del descuento es de ese día.
  const elsewhere = Math.max(0, whole.subtotalCents - sumOf(left))
  let rest = Math.min(Math.max(0, whole.discountCents), sumOf(left) + elsewhere)
  for (const discount of discounts) {
    if (discount.itemIds === null) continue
    const ids = new Set(discount.itemIds)
    const scope = lines.flatMap((line, index) => (ids.has(line.id) ? [index] : []))
    const weights = scope.map((index) => left[index] as number)
    const amount = Math.min(rest, sumOf(weights), itemDiscountNow(lines, discount))
    shareOut(amount, weights).forEach((part, at) => {
      left[scope[at] as number] = (weights[at] as number) - part
    })
    rest -= amount
  }
  const parts = shareOut(rest, [...left, elsewhere])
  return left.map((cents, index) => cents - (parts[index] as number))
}

function groupBySession<T extends { sessionId: string }>(rows: readonly T[]): Map<string, T[]> {
  const out = new Map<string, T[]>()
  for (const row of rows) {
    const list = out.get(row.sessionId)
    if (list) list.push(row)
    else out.set(row.sessionId, [row])
  }
  return out
}

/**
 * Los renglones con `netCents` (lo que quedan valiendo; cero si se dieron de baja) y cuánto bajan los descuentos de cada
 * mesa abierta.
 */
export function netOfDiscounts<L extends NetLine>(input: {
  lines: readonly L[]
  /** Los renglones de otros días de una mesa que sigue abierta: cuentan para repartir su descuento, y no se devuelven. */
  otherDays?: readonly NetLine[]
  discounts: readonly NetDiscount[]
  /** Las cuentas cerradas, como quedaron escritas. */
  closed: ReadonlyMap<string, SessionTotal>
  /** Lo consumido en cada mesa abierta. */
  openTotals: ReadonlyMap<string, number>
}): { lines: Array<L & { netCents: number }>; openDiscounts: Map<string, number> } {
  const linesOf = groupBySession<NetLine>(
    [...input.lines, ...(input.otherDays ?? [])].filter(isLive),
  )
  const discountsOf = groupBySession(input.discounts)
  const net = new Map<string, number>()
  const openDiscounts = new Map<string, number>()
  for (const sessionId of new Set([...linesOf.keys(), ...input.openTotals.keys()])) {
    const lines = linesOf.get(sessionId) ?? []
    const discounts = discountsOf.get(sessionId) ?? []
    let whole = input.closed.get(sessionId)
    if (!whole) {
      const subtotalCents =
        input.openTotals.get(sessionId) ?? sumOf(lines.map((line) => line.totalCents))
      whole = { subtotalCents, discountCents: openDiscountCents(subtotalCents, lines, discounts) }
      openDiscounts.set(sessionId, whole.discountCents)
    }
    netOfSession(lines, whole, discounts).forEach((cents, index) => {
      net.set((lines[index] as NetLine).id, cents)
    })
  }
  return {
    lines: input.lines.map((line) => ({ ...line, netCents: net.get(line.id) ?? 0 })),
    openDiscounts,
  }
}
