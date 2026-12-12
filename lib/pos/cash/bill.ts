/**
 * La cuenta — PURO y testeado.
 *
 * Todo lo que la pantalla de cobro calcula antes de mandar un cobro: cuánto por
 * persona, cómo se divide, cuánto suma el recargo, cuánto vuelto. La base
 * vuelve a calcular lo que importa (el recargo, lo que falta) y es la que
 * manda; acá las fórmulas son LAS MISMAS que en `private.pos_bill` y `pos_pay`,
 * así lo que se ve antes de cobrar es lo que queda escrito después.
 *
 * Plata en centavos enteros. Todo lo que se cobra se redondea al peso (la mitad
 * hacia arriba): nadie cobra centavos.
 */
import type { BillNumbers, DiscountKind, InvoiceByMethod, PayMethod } from './types'

const PESO = 100

/** Al peso, la mitad hacia arriba (para montos que no son negativos). */
export function roundToPeso(cents: number): number {
  return Math.floor((cents + PESO / 2) / PESO) * PESO
}

/** Lo que le toca a cada uno si se reparte parejo. `null` si no se sabe cuántos son. */
export function perPerson(cents: number, people: number | null | undefined): number | null {
  if (!people || people < 1 || cents < 0) return null
  return roundToPeso(cents / people)
}

/**
 * Partes iguales en pesos enteros. Lo que no entra parejo se reparte de a un
 * peso entre las primeras partes, así la suma da EXACTO el total.
 * `splitEqual(10_000_000, 3)` → `[3_333_400, 3_333_300, 3_333_300]`.
 *
 * Si el total no alcanza para que todos pongan al menos un peso, devuelve menos
 * partes (una parte en cero no se puede cobrar).
 */
export function splitEqual(totalCents: number, parts: number): number[] {
  if (!Number.isInteger(parts) || parts < 1 || !Number.isFinite(totalCents) || totalCents <= 0) {
    return []
  }
  const pesos = Math.floor(totalCents / PESO)
  const loose = totalCents - pesos * PESO // centavos sueltos: casi nunca, pero la suma tiene que dar
  const base = Math.floor(pesos / parts)
  const extra = pesos % parts
  const out: number[] = []
  for (let i = 0; i < parts; i += 1) {
    const cents = (base + (i < extra ? 1 : 0)) * PESO + (i === 0 ? loose : 0)
    if (cents > 0) out.push(cents)
  }
  return out
}

/** «Parte 2 de 4»: el rótulo de un cobro cuando se divide en partes iguales. */
export function partLabel(index: number, parts: number): string {
  return `Parte ${index + 1} de ${parts}`
}

/** Un renglón de la cuenta, con lo que hace falta para dividir por producto. */
export type SplitLine = {
  id: string
  quantity: number
  line_total_cents: number
  paid_units: number
}

/** Qué se lleva cada uno: el renglón y cuántas unidades de ese renglón. */
export type ProductPick = { lineId: string; units: number }

/**
 * Los `item_ids` que viajan con un cobro por producto: el renglón repetido una
 * vez por unidad.
 */
export function picksToItemIds(picks: ReadonlyArray<ProductPick>): string[] {
  return picks.flatMap((pick) =>
    Array.from({ length: Math.max(0, Math.floor(pick.units)) }, () => pick.lineId),
  )
}

/** Un descuento como lo necesita la cuenta: el de la mesa (`item_ids` vacío) o el de unos productos. */
export type BillDiscountLike = {
  kind: DiscountKind
  value: number
  item_ids?: ReadonlyArray<string> | null
  /** Con `item_ids`: el porcentaje de esos productos (puntos básicos). `null` (o ausente) = 2x1. */
  item_bp?: number | null
  /** Salió de una promo del bar: su regla la calcula la base, y lo que baja hoy viene hecho (`amount_cents`). */
  promo_rule?: unknown
  amount_cents?: number
  /** Una promo atada a un medio: lo que baja por su regla y lo que ya se perdió por pagar con otro. */
  methods?: ReadonlyArray<string> | null
  rule_cents?: number | null
  lost_cents?: number | null
}

/** Un renglón, con lo que hace falta para calcular el descuento de unos productos. */
export type DiscountLine = { id: string; quantity: number; line_total_cents: number }

/** Es de unos productos, no de toda la mesa. */
export function isItemDiscount(discount: Pick<BillDiscountLike, 'item_ids'>): boolean {
  return Array.isArray(discount.item_ids) && discount.item_ids.length > 0
}

/**
 * Lo que baja un descuento sobre esos renglones, igual que `private.pos_item_rule_cents`: un porcentaje
 * redondeado al peso o, con `null`, el 2x1 (de la unidad más cara a la más barata, va gratis una de cada dos).
 */
export function itemRuleCents(lines: ReadonlyArray<DiscountLine>, bp: number | null): number {
  const scope = lines.reduce((sum, line) => sum + line.line_total_cents, 0)
  if (scope <= 0) return 0
  if (bp !== null) return Math.min(discountAmount(scope, 'percent', bp), scope)
  const units = lines
    .flatMap((line) =>
      Array.from({ length: Math.max(0, line.quantity) }, () =>
        Math.floor(line.line_total_cents / line.quantity),
      ),
    )
    .sort((a, b) => b - a)
  const free = units.reduce((sum, unit, i) => (i % 2 === 1 ? sum + unit : sum), 0)
  return Math.min(free, scope)
}

/** Los renglones de la cuenta a los que va (los dados de baja ya no están). */
function linesOfDiscount<L extends { id: string }>(
  lines: ReadonlyArray<L>,
  discount: Pick<BillDiscountLike, 'item_ids'>,
): L[] {
  const ids = new Set(discount.item_ids ?? [])
  return lines.filter((line) => ids.has(line.id))
}

/**
 * Lo que baja hoy un descuento de producto, igual que la base: su regla sobre lo que sigue en la cuenta, y
 * nunca más que el monto con el que se puso. Si de un 2x1 queda una sola, no baja nada.
 */
export function itemDiscountCents(
  lines: ReadonlyArray<DiscountLine>,
  discount: Pick<
    BillDiscountLike,
    'value' | 'item_ids' | 'item_bp' | 'promo_rule' | 'amount_cents'
  >,
): number {
  if (discount.promo_rule) return discount.amount_cents ?? 0
  return Math.min(
    discount.value,
    itemRuleCents(linesOfDiscount(lines, discount), discount.item_bp ?? null),
  )
}

/** Lo que se perdió de una promo porque alguien pagó su parte con otro medio. */
function lostCents(discount: BillDiscountLike): number {
  return discount.methods ? Math.min(discount.lost_cents ?? 0, discount.rule_cents ?? 0) : 0
}

/**
 * La cuenta con todas las promos puestas, como si nadie hubiera pagado con otro medio: el consumo (`base`) y lo que
 * salía (`due`). Lo que pagó de más uno con débito es de él: no le cambia el precio a lo de los demás. Igual que
 * `v_base0` y `v_due0` de `private.pos_promo_loss`.
 */
export function billWithPromos(
  bill: Pick<BillNumbers, 'subtotal_cents' | 'due_cents'>,
  itemOffCents: number,
  discounts: ReadonlyArray<BillDiscountLike>,
): { base: number; due: number } {
  const now = Math.max(bill.subtotal_cents - itemOffCents, 0)
  const lost = discounts.reduce((sum, discount) => sum + lostCents(discount), 0)
  if (lost === 0) return { base: now, due: bill.due_cents }
  const percent = Math.min(
    discounts.reduce(
      (sum, discount) =>
        !isItemDiscount(discount) && discount.kind === 'percent' ? sum + discount.value : sum,
      0,
    ),
    10_000,
  )
  const tableOff = (amount: number) => Math.floor((amount * percent + 500_000) / 1_000_000) * PESO
  const base = now - lost
  return { base, due: bill.due_cents - lost + tableOff(now) - tableOff(base) }
}

/**
 * Lo que baja cada renglón por los descuentos de producto: el monto de cada uno, repartido entre sus
 * renglones según lo que vale cada uno (para dividir por producto). Una promo va entera, sin lo que perdió quien pagó
 * lo suyo con otro medio.
 */
export function itemDiscountByLine(
  lines: ReadonlyArray<DiscountLine>,
  discounts: ReadonlyArray<BillDiscountLike>,
): Map<string, number> {
  const off = new Map<string, number>()
  for (const discount of discounts) {
    if (!isItemDiscount(discount)) continue
    const scope = linesOfDiscount(lines, discount)
    const total = scope.reduce((sum, line) => sum + line.line_total_cents, 0)
    if (total <= 0) continue
    const amount = itemDiscountCents(lines, discount) + lostCents(discount)
    for (const line of scope) {
      off.set(line.id, (off.get(line.id) ?? 0) + (amount * line.line_total_cents) / total)
    }
  }
  return off
}

/** Lo que bajan en total los descuentos de producto, igual que `private.pos_item_discounts_cents`. */
export function itemDiscountsCents(
  lines: ReadonlyArray<DiscountLine>,
  discounts: ReadonlyArray<BillDiscountLike>,
): number {
  return discounts.reduce(
    (sum, discount) => (isItemDiscount(discount) ? sum + itemDiscountCents(lines, discount) : sum),
    0,
  )
}

/**
 * Lo que valen esos productos para quien se hace cargo de ellos, ANTES de la seña.
 *
 * Sin descuentos es la suma de lo elegido: lo que el cajero ve en la cuenta. Un producto con su propio
 * descuento (el 2x1 de las hamburguesas) lo lleva con él, y un porcentaje a toda la mesa baja parejo lo de
 * cada uno. Un monto fijo a toda la mesa NO se reparte (HUB, 12/12/2026: en la mesa 40 del Cerro, dos pizzas
 * de $ 15.000 pedían $ 28.729): es un vale y se lo lleva el cobro que se elija (`lib/pos/pay/table-discount.ts`).
 *
 * La seña tampoco (HUB, 05/12/2026: en la mesa 57 del Cerro, 4 hamburguesas de $ 17.500 pedían
 * $ 57.701 y «está sumando mal»): se descuenta en el cobro de quien señó (`lib/pos/pay/deposit.ts`).
 *
 * Quien se lleva todo lo que quedaba sin cobrar se lleva lo que falta exacto, más la seña que queda (que se
 * le descuenta en ese mismo cobro), sin restos de redondeo.
 */
export function byProductValue(
  lines: ReadonlyArray<SplitLine>,
  picks: ReadonlyArray<ProductPick>,
  bill: Pick<BillNumbers, 'subtotal_cents' | 'due_cents' | 'deposit_cents' | 'remaining_cents'>,
  discounts: ReadonlyArray<BillDiscountLike> = [],
  /** La seña que todavía no se descontó en ningún cobro (`depositState`). */
  depositLeftCents = 0,
): number {
  // Lo que todavía se le debe a la cuenta: la plata que falta y la seña que nadie usó.
  const owed = Math.max(0, bill.remaining_cents) + Math.max(0, depositLeftCents)
  const { picked, unpaid } = pickedValue(lines, picks, discounts)
  if (picked <= 0 || bill.remaining_cents <= 0) return 0
  // Se lleva todo lo que quedaba sin cobrar: lo que falta, justo.
  if (picked >= unpaid) return owed
  return Math.min(afterTablePercent(picked, tableDiscountCents(lines, bill, discounts)), owed)
}

/** Lo que valen unos productos con el porcentaje de la mesa, al peso. */
export function afterTablePercent(
  pickedCents: number,
  table: { base: number; percentCents: number },
): number {
  if (table.base <= 0) return 0
  return roundToPeso((pickedCents * (table.base - table.percentCents)) / table.base)
}

/**
 * Lo elegido y todo lo que sigue sin cobrar, cada producto con sus propios descuentos (sin los de toda la mesa ni la
 * seña). Nunca cuenta una unidad que ya cubrió otro cobro.
 */
export function pickedValue(
  lines: ReadonlyArray<SplitLine>,
  picks: ReadonlyArray<ProductPick>,
  discounts: ReadonlyArray<BillDiscountLike> = [],
): { picked: number; unpaid: number } {
  const off = itemDiscountByLine(lines, discounts)
  const net = (line: SplitLine) => Math.max(0, line.line_total_cents - (off.get(line.id) ?? 0))
  const byId = new Map(lines.map((line) => [line.id, line]))
  let picked = 0
  for (const pick of picks) {
    const line = byId.get(pick.lineId)
    if (!line || line.quantity < 1) continue
    const free = Math.max(0, line.quantity - line.paid_units)
    const units = Math.min(Math.max(0, Math.floor(pick.units)), free)
    picked += (net(line) * units) / line.quantity
  }
  let unpaid = 0
  for (const line of lines) {
    if (line.quantity < 1) continue
    unpaid += (net(line) * Math.max(0, line.quantity - line.paid_units)) / line.quantity
  }
  return { picked, unpaid }
}

/**
 * El descuento de toda la mesa, en sus dos formas: el porcentaje, que baja parejo lo de cada uno, y el monto fijo, que
 * es un vale y se lo lleva el cobro que se elija (lo que de verdad baja la cuenta, igual que `private.pos_table_fixed_cents`).
 * `base` es el consumo sobre el que se puso, con todas las promos puestas, como `billWithPromos`.
 */
export function tableDiscountCents(
  lines: ReadonlyArray<DiscountLine>,
  bill: Pick<BillNumbers, 'subtotal_cents' | 'due_cents' | 'deposit_cents'>,
  discounts: ReadonlyArray<BillDiscountLike>,
): { base: number; percentCents: number; fixedCents: number } {
  const itemOff = itemDiscountsCents(lines, discounts)
  let percentBp = 0
  let listed = 0
  for (const discount of discounts) {
    if (isItemDiscount(discount)) continue
    if (discount.kind === 'percent') percentBp += discount.value
    else listed += discount.value
  }
  const percentOf = (amount: number) =>
    discountAmount(amount, 'percent', Math.min(percentBp, 10_000))
  const now = Math.max(bill.subtotal_cents - itemOff, 0)
  const fixed = now - percentOf(now) - bill.due_cents - Math.max(0, bill.deposit_cents)
  const { base } = billWithPromos(bill, itemOff, discounts)
  return {
    base,
    percentCents: percentOf(base),
    fixedCents: Math.min(listed, Math.max(0, fixed)),
  }
}

/**
 * Cuánto baja lo de cada producto, al dividir por producto, el porcentaje puesto a toda la mesa («10 %»). `0` si no hay: un
 * monto fijo no se reparte solo.
 */
export function tableShareBp(
  lines: ReadonlyArray<DiscountLine>,
  bill: Pick<BillNumbers, 'subtotal_cents' | 'due_cents' | 'deposit_cents'>,
  discounts: ReadonlyArray<BillDiscountLike>,
): number {
  if (!discounts.some((discount) => !isItemDiscount(discount) && discount.kind === 'percent')) {
    return 0
  }
  const { base, percentCents } = tableDiscountCents(lines, bill, discounts)
  return base > 0 ? Math.round((percentCents * 10_000) / base) : 0
}

/**
 * El recargo de crédito, solo sobre lo que se paga con crédito. `bp` en puntos
 * básicos (1000 = 10 %). Misma cuenta que la base, en enteros:
 * `((monto × bp + 500000) / 1000000) × 100`.
 */
export function creditSurcharge(amountCents: number, bp: number): number {
  if (amountCents <= 0 || bp <= 0) return 0
  return Math.floor((amountCents * bp + 500_000) / 1_000_000) * PESO
}

/** Lo que se le va a cobrar por ese medio, para mostrarlo ANTES de cobrar. */
export function chargePreview(input: {
  amountCents: number
  method: PayMethod
  surchargeBp: number
  tipCents?: number
}): { surchargeCents: number; tipCents: number; totalCents: number } {
  const surchargeCents =
    input.method === 'credit' ? creditSurcharge(input.amountCents, input.surchargeBp) : 0
  const tipCents = Math.max(0, input.tipCents ?? 0)
  return { surchargeCents, tipCents, totalCents: input.amountCents + surchargeCents + tipCents }
}

/** La propina de un botón de porcentaje, al peso. */
export function tipFromPct(amountCents: number, pct: number): number {
  if (amountCents <= 0 || pct <= 0) return 0
  return roundToPeso((amountCents * pct) / 100)
}

/**
 * El vuelto: lo que entregó menos el monto y la propina. `null` si lo que
 * entregó no alcanza (la pantalla no deja cobrar).
 */
export function cashChange(
  tenderedCents: number,
  amountCents: number,
  tipCents = 0,
): number | null {
  const change = tenderedCents - amountCents - tipCents
  return change < 0 ? null : change
}

/**
 * «Paga con…»: justo, y después el próximo monto redondo que se arma con cada
 * billete del bar, de los billetes grandes a los chicos (es con lo que la gente
 * paga). Un billete que no llega al 5 % del total no redondea nada que alguien
 * vaya a entregar (nadie paga $ 17.600 una cuenta de $ 17.500), salvo los dos
 * más grandes, que siempre se ofrecen.
 *
 * `denominations` en pesos; devuelve centavos, de menor a mayor.
 * `tenderSuggestions(1_750_000, [20000, 10000, 2000, 1000, 500, 200, 100])` →
 * `[1_750_000, 1_800_000, 2_000_000]`.
 */
export function tenderSuggestions(
  totalCents: number,
  denominations: ReadonlyArray<number>,
  max = 5,
): number[] {
  if (!Number.isFinite(totalCents) || totalCents <= 0) return []
  const found = new Set<number>([totalCents])
  const bills = [...new Set(denominations)]
    .filter((value) => Number.isFinite(value) && value > 0)
    .sort((a, b) => b - a)
  bills.forEach((value, index) => {
    if (found.size >= max) return
    const bill = value * PESO
    if (index >= 2 && bill < totalCents / 20) return
    found.add(Math.ceil(totalCents / bill) * bill)
  })
  return [...found].sort((a, b) => a - b)
}

/** Si ese medio se factura cuando nadie dijo nada. El efectivo y «otro», no. */
export function defaultInvoice(method: PayMethod, byMethod: InvoiceByMethod | null): boolean {
  return byMethod?.[method] ?? (method !== 'cash' && method !== 'other')
}

/** «10» o «12,5» (por ciento) → puntos básicos, que es como viaja y se guarda. */
export function percentToBp(percent: number): number {
  return Math.round(percent * 100)
}

/** Cuánto baja un descuento sobre ese consumo. Porcentaje en puntos básicos, monto en centavos. */
export function discountAmount(subtotalCents: number, kind: DiscountKind, value: number): number {
  if (kind === 'amount') return value
  return Math.floor((subtotalCents * value + 500_000) / 1_000_000) * PESO
}

/**
 * La cuenta entera, igual que `private.pos_bill`: para mostrar cómo queda con un
 * descuento antes de pedirlo, o para no esperar la vuelta después de un cobro.
 *
 * `depositAvailableCents`: lo que la reserva tiene de seña sin usar (0 si no hay
 * reserva o la mesa es de práctica).
 */
export function computeBill(input: {
  subtotalCents: number
  /** El de la mesa y los de producto (`item_ids`); los de producto necesitan `lines`. */
  discounts: ReadonlyArray<BillDiscountLike>
  lines?: ReadonlyArray<DiscountLine>
  depositAvailableCents: number
  payments: ReadonlyArray<{
    amount_cents: number
    surcharge_cents: number
    tip_cents: number
    status: 'ok' | 'voided'
  }>
}): BillNumbers {
  const subtotal = Math.max(0, input.subtotalCents)
  // Primero los de producto; el de la mesa va sobre lo que queda (igual que `private.pos_bill`).
  const itemOff = itemDiscountsCents(input.lines ?? [], input.discounts)
  let percentBp = 0
  let amountOff = 0
  for (const discount of input.discounts) {
    if (isItemDiscount(discount)) continue
    if (discount.kind === 'percent') percentBp += discount.value
    else amountOff += discount.value
  }
  const base = Math.max(subtotal - itemOff, 0)
  const discount = Math.min(
    subtotal,
    itemOff + discountAmount(base, 'percent', Math.min(percentBp, 10_000)) + amountOff,
  )
  const net = subtotal - discount
  const deposit = Math.min(Math.max(0, input.depositAvailableCents), net)
  const due = net - deposit

  let paid = 0
  let surcharge = 0
  let tip = 0
  for (const payment of input.payments) {
    if (payment.status !== 'ok') continue
    paid += payment.amount_cents
    surcharge += payment.surcharge_cents
    tip += payment.tip_cents
  }
  return {
    subtotal_cents: subtotal,
    discount_cents: discount,
    deposit_cents: deposit,
    due_cents: due,
    paid_cents: paid,
    remaining_cents: Math.max(due - paid, 0),
    overpaid_cents: Math.max(paid - due, 0),
    surcharge_cents: surcharge,
    tip_cents: tip,
  }
}
