/**
 * Con qué se paga una promo — PURO y testeado (`tests/lib/promo-methods.test.ts`). Es la MISMA cuenta que
 * `private.pos_promo_loss` en la base: la pantalla la muestra antes de cobrar y la base la vuelve a hacer al cobrar.
 *
 * Una promo en efectivo o QR sale su precio si se paga con eso. Quien paga su parte con otro medio la paga a precio
 * normal. La regla, en una frase: **lo que no es de una promo se puede pagar con cualquier medio, así que primero se usa
 * eso; recién lo que sobra se cobra sin la promo**. No importa el orden en que paga cada uno ni cómo se divida.
 *
 * Para cada conjunto de medios S, lo cobrado con ellos no puede pasar de la cuenta menos lo reservado a las promos que no
 * aceptan ninguno de S. Lo que haga falta sacarle a cada promo para que el cobro entre, se pierde en proporción.
 *
 * Todo en enteros exactos (`bigint` donde hay productos grandes) y al peso, la mitad hacia arriba, como la base.
 */
import {
  type BillDiscount,
  type BillLine,
  type BillNumbers,
  PAY_METHODS,
  type PayMethod,
  type Payment,
} from '@/lib/pos/cash/types'

export type PromoLost = { d: string; c: number }

export type MethodQuote = {
  /** Lo que se cobra de más por pagar una parte de la promo con ese medio. */
  extraCents: number
  /** De qué descuentos sale. */
  lost: PromoLost[]
}

export const NO_LOSS: MethodQuote = { extraCents: 0, lost: [] }

type BillLike = {
  bill: BillNumbers
  lines: ReadonlyArray<Pick<BillLine, 'id' | 'quantity' | 'line_total_cents'>>
  discounts: ReadonlyArray<BillDiscount>
  payments: ReadonlyArray<Pick<Payment, 'method' | 'amount_cents' | 'status'>>
}

/** `num / den` centavos, al peso, la mitad hacia arriba. Igual que `private.pos_peso`. */
function toPeso(num: bigint, den: bigint): number {
  if (den <= 0n || num <= 0n) return 0
  return Number(((num + den * 50n) / (den * 100n)) * 100n)
}

const bitOf = (method: PayMethod): number => 1 << PAY_METHODS.indexOf(method)

/** Las horas llegan de la base con microsegundos y el mismo formato: comparar el texto es exacto. */
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

/** Los descuentos que solo valen con algunos medios y todavía bajan algo. */
export function restrictedDiscounts(discounts: ReadonlyArray<BillDiscount>): BillDiscount[] {
  return discounts.filter(
    (discount) =>
      Array.isArray(discount.methods) &&
      (discount.rule_cents ?? 0) > 0 &&
      (discount.lost_cents ?? 0) < (discount.rule_cents ?? 0),
  )
}

/**
 * Lo que se pierde de las promos si con `method` se paga una parte de `coverCents` de lo que falta (contada al precio de la
 * promo). Con `itemIds` (división por producto) se miran esos productos: quien paga su hamburguesa con débito pierde la
 * promo de su hamburguesa, no la de otro.
 */
export function quoteMethod(
  bill: BillLike,
  method: PayMethod,
  coverCents: number,
  itemIds: ReadonlyArray<string> = [],
): MethodQuote {
  const promos = restrictedDiscounts(bill.discounts)
  const bit = bitOf(method)
  if (coverCents <= 0 || !promos.some((promo) => !promo.methods?.includes(method))) return NO_LOSS

  const { subtotal_cents: subtotal, due_cents: due } = bill.bill
  const itemOff = bill.discounts.reduce(
    (sum, discount) => (discount.item_ids ? sum + discount.amount_cents : sum),
    0,
  )
  const base = Math.max(subtotal - itemOff, 0)
  if (base <= 0 || due <= 0) return NO_LOSS
  const percent = Math.min(
    bill.discounts.reduce(
      (sum, discount) =>
        !discount.item_ids && discount.kind === 'percent' ? sum + discount.value : sum,
      0,
    ),
    10_000,
  )

  const paid = PAY_METHODS.map((each) =>
    bill.payments.reduce(
      (sum, payment) =>
        payment.status === 'ok' && payment.method === each ? sum + payment.amount_cents : sum,
      0,
    ),
  )
  const byId = new Map(bill.lines.map((line) => [line.id, line]))

  const rows = [...promos]
    .sort(
      (a, b) =>
        (a.methods?.length ?? 0) - (b.methods?.length ?? 0) ||
        compare(a.at, b.at) ||
        compare(a.id, b.id),
    )
    .map((promo) => {
      const scope = (promo.item_ids ?? []).flatMap((id) => byId.get(id) ?? [])
      const gross = scope.reduce((sum, line) => sum + line.line_total_cents, 0)
      const rule = promo.rule_cents ?? 0
      const now = rule - (promo.lost_cents ?? 0)
      const mask = (promo.methods ?? []).reduce((sum, each) => sum | bitOf(each), 0)
      const net = BigInt(gross - rule)
      // Lo que falta cobrar de esta promo y solo se puede pagar con sus medios.
      const hold = toPeso(net * BigInt(now) * BigInt(due), BigInt(rule) * BigInt(base))
      let give = 0
      if (itemIds.length > 0 && (mask & bit) === 0 && gross > 0) {
        const whole = toPeso(net * BigInt(due), BigInt(base))
        const inScope = new Set(promo.item_ids ?? [])
        const picked = itemIds.reduce((sum, id) => {
          const line = inScope.has(id) ? byId.get(id) : undefined
          return line ? sum + Math.round(line.line_total_cents / line.quantity) : sum
        }, 0)
        give = Math.min(hold, coverCents, toPeso(BigInt(whole) * BigInt(picked), BigInt(gross)))
      }
      return { id: promo.id, mask, now, hold, give }
    })

  // Lo que hace falta sacarle a cada una para que el cobro entre, empezando por las de menos medios.
  for (const row of rows) {
    if ((row.mask & bit) !== 0) continue
    let need = 0
    for (let set = 1; set < 64; set++) {
      if ((set & bit) === 0 || (set & row.mask) !== 0) continue
      let room = due
      for (let i = 0; i < paid.length; i++) if (set & (1 << i)) room -= paid[i] ?? 0
      for (const other of rows) if ((set & other.mask) === 0) room += other.give - other.hold
      need = Math.max(need, coverCents - room)
    }
    row.give += Math.min(row.hold - row.give, need)
  }

  const lost: PromoLost[] = []
  let sum = 0
  for (const row of rows) {
    if (row.give <= 0) continue
    const cents =
      row.give >= row.hold
        ? row.now
        : Math.min(toPeso(BigInt(row.now) * BigInt(row.give), BigInt(row.hold)), row.now)
    if (cents <= 0) continue
    lost.push({ d: row.id, c: cents })
    sum += cents
  }
  // El descuento de la mesa va sobre lo que queda: si se pierde promo, crece con ella.
  const tableOff = (amount: number) => Math.floor((amount * percent + 500_000) / 1_000_000) * 100
  return { extraCents: sum - tableOff(base + sum) + tableOff(base), lost }
}

/** Lo que se cobra por una parte con cada medio. `null` = la cuenta no tiene promos atadas a un medio. */
export function methodPrices(
  bill: BillLike,
  coverCents: number,
  itemIds: ReadonlyArray<string> = [],
): Record<PayMethod, number> | null {
  if (restrictedDiscounts(bill.discounts).length === 0) return null
  const out = {} as Record<PayMethod, number>
  for (const method of PAY_METHODS) {
    out[method] = coverCents + quoteMethod(bill, method, coverCents, itemIds).extraCents
  }
  return out
}
