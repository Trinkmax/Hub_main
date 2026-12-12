/**
 * Con qué se paga una promo — PURO y testeado (`tests/lib/promo-methods.test.ts`). Es la MISMA cuenta que
 * `private.pos_promo_loss` en la base: la pantalla la muestra antes de cobrar y la base la vuelve a hacer al cobrar.
 *
 * Una promo en efectivo o QR sale su precio si se paga con eso. Quien paga su parte con otro medio la paga a precio
 * normal. La regla, en una frase: **lo que no es de una promo se puede pagar con cualquier medio, así que primero se usa
 * eso; recién lo que sobra se cobra sin la promo**. No importa el orden en que paga cada uno ni cómo se divida.
 *
 * Para cada conjunto de medios S, lo cobrado con ellos no puede pasar de la cuenta menos lo reservado a las promos que no
 * aceptan ninguno de S. Lo que haga falta sacarles para que el cobro entre es lo menos posible y sale de todas en proporción.
 *
 * Todo en enteros exactos (`bigint` donde hay productos grandes) y al peso, la mitad hacia arriba, como la base.
 */
import { billWithPromos } from '@/lib/pos/cash/bill'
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

/**
 * Qué parte de la cuenta es: unos productos (el renglón repetido una vez por unidad) o una de varias partes iguales, la seña
 * que se le descuenta (05/12/2026) y la parte del descuento fijo de la mesa que se lleva (12/12/2026): lo que el cobro cubre de
 * la cuenta es la plata más su seña y su descuento.
 */
export type Share = {
  itemIds?: ReadonlyArray<string>
  even?: boolean
  depositCents?: number
  discountCents?: number
}

type Row = {
  id: string
  /** Los medios que acepta, en bits. */
  mask: number
  /** Lo que baja hoy. */
  now: number
  /** Lo que sale lo de la promo, con la promo. */
  net: bigint
  /** Lo que falta cobrar de ella y solo se puede pagar con sus medios. */
  hold: number
  /** Cuánto de eso se paga con este medio. */
  give: number
}

type BillLike = {
  bill: BillNumbers
  lines: ReadonlyArray<Pick<BillLine, 'id' | 'quantity' | 'line_total_cents'>>
  discounts: ReadonlyArray<BillDiscount>
  payments: ReadonlyArray<
    Pick<Payment, 'method' | 'amount_cents' | 'status' | 'deposit_cents' | 'discount_cents'>
  >
}

/** `num / den` centavos, al peso, la mitad hacia arriba. Igual que `private.pos_peso`. */
function toPeso(num: bigint, den: bigint): number {
  if (den <= 0n || num <= 0n) return 0
  return Number(((num + den * 50n) / (den * 100n)) * 100n)
}

const bitOf = (method: PayMethod): number => 1 << PAY_METHODS.indexOf(method)

/** Una unidad se mide en millonésimos de centavo: enteros, para dar lo mismo que la base. */
const FINE = 1_000_000n

/**
 * Lo que valen unos productos (el renglón repetido una vez por unidad) con todas las promos puestas: su precio con sus propios
 * descuentos y el porcentaje de la mesa (`net` de `base`). Igual que `private.pos_items_worth_cents`.
 */
function itemsWorth(
  bill: Pick<BillLike, 'lines' | 'discounts'>,
  itemIds: ReadonlyArray<string>,
  base: number,
  net: number,
): number {
  const byId = new Map(bill.lines.map((line) => [line.id, line]))
  const off = new Map<string, bigint>()
  for (const discount of bill.discounts) {
    const lines = (discount.item_ids ?? []).flatMap((id) => byId.get(id) ?? [])
    const scope = lines.reduce((sum, line) => sum + line.line_total_cents, 0)
    if (scope <= 0) continue
    const lost = discount.methods ? Math.min(discount.lost_cents ?? 0, discount.rule_cents ?? 0) : 0
    const cents = BigInt(discount.amount_cents + lost)
    for (const line of lines) {
      const part = (cents * BigInt(line.line_total_cents) * FINE) / BigInt(scope)
      off.set(line.id, (off.get(line.id) ?? 0n) + part)
    }
  }
  let worth = 0n
  for (const id of itemIds) {
    const line = byId.get(id)
    if (!line || line.quantity < 1) continue
    const fine = BigInt(line.line_total_cents) * FINE - (off.get(id) ?? 0n)
    if (fine > 0n) worth += fine / BigInt(line.quantity)
  }
  return toPeso(worth * BigInt(net), BigInt(base) * FINE)
}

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
 * promo).
 *
 * - `share.itemIds` (división por producto): se miran esos productos. Quien paga su hamburguesa con débito pierde la promo de
 *   su hamburguesa, no la de otro.
 * - `share.even` (partes iguales): cada parte lleva la misma porción de todo. «13.250 en efectivo o 21.000 con débito cada uno»
 *   vale para todos, en cualquier orden.
 */
export function quoteMethod(
  bill: BillLike,
  method: PayMethod,
  coverCents: number,
  share: Share = {},
): MethodQuote {
  const itemIds = share.itemIds ?? []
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
  // La seña (05/12/2026) ya no se reparte entre los productos: se le descuenta a quien señó, en su cobro. Así que todo se mide
  // sin ella, y cada cobro cubre su plata más su seña, con su medio (la seña de cada uno es suya: no le salva la promo a nadie).
  const deposit = Math.max(0, bill.bill.deposit_cents ?? 0)
  // Lo que falta de cada promo se mide contra la cuenta con todas puestas, sin nada perdido. Con la de ahora, una seña (que es
  // fija) se repartía distinto apenas alguien pagaba con otro medio, y al siguiente se le cobraba de más.
  const { base: base0, due: dueWithPromos } = billWithPromos(bill.bill, itemOff, bill.discounts)
  const percent = Math.min(
    bill.discounts.reduce(
      (sum, discount) =>
        !discount.item_ids && discount.kind === 'percent' ? sum + discount.value : sum,
      0,
    ),
    10_000,
  )
  const tableOff = (amount: number) => Math.floor((amount * percent + 500_000) / 1_000_000) * 100
  // Lo mismo con el descuento fijo de la mesa (12/12/2026): es otro vale, se lo lleva el cobro que se elija. Repartido, lo que
  // no es de la promo no alcanzaba para pagarse con cualquier medio: tres tragos de 30.000 con QR pedían 38.000.
  const table = Math.max(0, base - tableOff(base) - due - deposit)
  const due0 = dueWithPromos + deposit + table
  if (base0 <= 0 || due0 <= 0) return NO_LOSS
  const covered =
    coverCents + Math.max(0, share.depositCents ?? 0) + Math.max(0, share.discountCents ?? 0)
  // Por producto, un cobro no cubre más que lo que valen sus productos (12/12/2026). Cuando cierra la mesa sin haber marcado
  // todo, lo que sobra de la seña y del descuento cubre lo que nadie marcó: eso no se paga con este medio. (Unos pesos de más
  // son el redondeo: ahí no se toca nada.)
  const worth = itemIds.length > 0 ? itemsWorth(bill, itemIds, base0, due0) : covered
  const coverage = covered - worth > 1_000 ? worth : covered
  if (coverage <= 0) return NO_LOSS

  const live = bill.payments.filter((payment) => payment.status === 'ok')
  const cutOf = (payment: (typeof live)[number]) => Math.max(0, payment.discount_cents ?? 0)
  const used = live.reduce((sum, payment) => sum + cutOf(payment), 0)
  const paid = PAY_METHODS.map((each) => {
    let cents = 0
    let cut = 0
    for (const payment of live) {
      if (payment.method !== each) continue
      cents += payment.amount_cents + Math.max(0, payment.deposit_cents ?? 0)
      cut += cutOf(payment)
    }
    // Si al descuento lo achicaron o lo sacaron después de usado, de lo usado cuenta lo que queda de él.
    return cents + (used > table ? Number((BigInt(cut) * BigInt(table)) / BigInt(used)) : cut)
  })
  const byId = new Map(bill.lines.map((line) => [line.id, line]))

  const rows: Row[] = [...promos]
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
      const hold = toPeso(net * BigInt(now) * BigInt(due0), BigInt(rule) * BigInt(base0))
      let give = 0
      if (itemIds.length > 0 && (mask & bit) === 0 && gross > 0) {
        const whole = toPeso(net * BigInt(due0), BigInt(base0))
        const inScope = new Set(promo.item_ids ?? [])
        const picked = itemIds.reduce((sum, id) => {
          const line = inScope.has(id) ? byId.get(id) : undefined
          return line ? sum + Math.round(line.line_total_cents / line.quantity) : sum
        }, 0)
        give = Math.min(hold, coverage, toPeso(BigInt(whole) * BigInt(picked), BigInt(gross)))
      }
      return { id: promo.id, mask, now, net, hold, give }
    })

  // Partes iguales: cada parte lleva la misma porción de todo, así que pierde la misma porción de cada promo. Sale lo mismo sin
  // importar quién paga primero ni con qué pagan los demás.
  if (share.even && itemIds.length === 0) {
    for (const row of rows) {
      if ((row.mask & bit) !== 0) continue
      row.give = Math.min(row.hold, toPeso(row.net * BigInt(coverage), BigInt(base0)))
      // El redondeo de cada parte no deja una promo de un peso colgada en la cuenta.
      if (row.hold - row.give < 1_000) row.give = row.hold
    }
  }

  // Lo que hace falta sacarles para que el cobro entre. En cada vuelta se mira qué conjunto de medios aprieta más (cuánto falta
  // contra lo que tienen sus promos), esas ponen en proporción a lo que les queda y salen de la cuenta. Así se pierde lo menos
  // posible y parejo: con un lomito y un 2x1 en promo, pagar la mitad con débito cuesta la mitad de las dos.
  const fixed = new Set<Row>()
  for (;;) {
    let set = 0
    let need = 0
    let left = 1
    for (let candidate = 1; candidate < 64; candidate++) {
      if ((candidate & bit) === 0) continue
      let room = due + deposit + table
      for (let i = 0; i < paid.length; i++) if (candidate & (1 << i)) room -= paid[i] ?? 0
      let free = 0
      for (const row of rows) {
        if ((candidate & row.mask) !== 0) continue
        room -= row.hold - row.give
        if (!fixed.has(row)) free += row.hold - row.give
      }
      const want = Math.min(coverage - room, free)
      if (want <= 0) continue
      const tighter = BigInt(want) * BigInt(left) - BigInt(need) * BigInt(free)
      if (tighter > 0n || (tighter === 0n && free > left)) {
        set = candidate
        need = want
        left = free
      }
    }
    if (set === 0) break
    // Hacia abajo, y los centavos que sobran, a las primeras: la suma es exacta.
    const stuck = rows.filter((row) => (set & row.mask) === 0 && !fixed.has(row))
    const shares = stuck.map((row) =>
      Number((BigInt(row.hold - row.give) * BigInt(need)) / BigInt(left)),
    )
    let rest = need - shares.reduce((sum, each) => sum + each, 0)
    stuck.forEach((row, index) => {
      const part = shares[index] ?? 0
      const more = Math.min(rest, row.hold - row.give - part)
      row.give += part + more
      rest -= more
      fixed.add(row)
    })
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
  // El porcentaje de la mesa va sobre lo que queda: si se pierde promo, crece con ella.
  return { extraCents: sum - tableOff(base + sum) + tableOff(base), lost }
}

/** Lo que se cobra por una parte con cada medio. `null` = la cuenta no tiene promos atadas a un medio. */
export function methodPrices(
  bill: BillLike,
  coverCents: number,
  share: Share = {},
): Record<PayMethod, number> | null {
  if (restrictedDiscounts(bill.discounts).length === 0) return null
  const out = {} as Record<PayMethod, number>
  for (const method of PAY_METHODS) {
    out[method] = coverCents + quoteMethod(bill, method, coverCents, share).extraCents
  }
  return out
}
