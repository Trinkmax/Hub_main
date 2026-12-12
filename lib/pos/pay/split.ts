/**
 * Qué parte de la cuenta se cobra ahora — PURO.
 *
 * Cuatro maneras, las que se usan en una mesa de verdad: todo junto, en partes iguales, cada uno lo
 * suyo (por producto) o un monto suelto. De la manera elegida y de la cuenta que manda la base sale
 * cuánto es este cobro, con qué rótulo queda anotado y si con él la mesa se cierra.
 *
 * La seña (05/12/2026, `lib/pos/pay/deposit.ts`): lo elegido vale lo que vale, y la seña se le descuenta a quien
 * señó. Todo junto y partes iguales la llevan solos (toda, o una parte pareja por cobro); por producto y otro
 * monto, la que se elija. El último cobro se lleva la que nadie usó.
 *
 * El descuento fijo de la mesa (12/12/2026, `lib/pos/pay/table-discount.ts`): igual que la seña. Por producto, lo elegido vale
 * lo que vale y se elige si este cobro se lleva su parte; lo que nadie usó, al último.
 *
 * Lo elegido vive en el celular; la cuenta, en la base. Cuando llega una cuenta nueva (otro celular
 * cobró, se aprobó un descuento) lo elegido se pone al día acá, sin inventar plata.
 */
import {
  byProductValue,
  pickedValue,
  picksToItemIds,
  roundToPeso,
  splitEqual,
  tableDiscountCents,
} from '@/lib/pos/cash/bill'
import type { Bill, PayMethod } from '@/lib/pos/cash/types'
import { type DepositPick, depositState, NO_DEPOSIT } from './deposit'
import {
  type Chosen,
  chosenLabel,
  chosenUnits,
  expandChosen,
  freeUnits,
  type LineGroup,
  pruneChosen,
} from './lines'
import { clampParts, nextPart, resumeParts } from './plan'
import type { TableOffPick } from './table-discount'

export type Split =
  | { kind: 'all' }
  | { kind: 'equal'; parts: number }
  | { kind: 'items'; chosen: Chosen }
  | { kind: 'amount'; cents: number | null }

export type SplitKind = Split['kind']

/** Con los descuentos de producto, cada producto lleva el suyo al dividir (01/12/2026). */
type BillLike = Pick<Bill, 'bill' | 'payments' | 'lines'> & {
  discounts?: Bill['discounts']
} & Partial<Pick<Bill, 'reservation' | 'session'>>

export type Portion = {
  /** Lo que este cobro baja de la cuenta en plata: lo que se cobra. 0 = todavía no hay nada para cobrar. */
  amountCents: number
  /** Lo que vale lo elegido, antes de la seña: los productos, la parte, el monto. */
  valueCents: number
  /**
   * El descuento fijo de la mesa que se lleva este cobro, ya restado de `valueCents`: su parte si se eligió, o lo que
   * quedaba si es el último. Solo por producto.
   */
  tableOffCents: number
  /** Lo que le toca de ese descuento si se le aplica su parte. `0` = no hay nada para elegir. */
  tableOffShareCents: number
  /**
   * La seña que se le descuenta en este cobro (en el último, también la que nadie usó). Viaja (`p_deposit_cents`) y cuenta con
   * el medio de este cobro para las promos atadas a un medio.
   */
  depositCents: number
  /** Una seña nueva (no estaba cargada): cuánto y con qué se señó. Se suma entera a la de la mesa en el mismo cobro. */
  depositNewCents: number
  depositMethod: PayMethod | null
  /**
   * No se puede cobrar así: la seña nueva cubre todo lo que paga esta persona (no hay cobros de cero). Se carga en «Seña de la
   * mesa» y se les descuenta a los demás.
   */
  blocked: 'deposit_covers' | 'deposit_covers_table' | null
  /** La seña de este cobro la pone la cuenta (todo junto, partes iguales, el último cobro): no se elige. */
  depositAuto: boolean
  /** «Parte 2 de 4», «2 Mojito + 1 Lomito»: viaja con el cobro. `null` = sin rótulo. */
  label: string | null
  /** Cómo se nombra en pantalla: «toda la cuenta», «Parte 2 de 4», «3 productos». */
  title: string
  /** División por producto: el renglón repetido una vez por unidad. */
  itemIds: string[]
  /** Es una de varias partes iguales: con promos atadas a un medio, cada parte sale lo mismo (`lib/promos/methods.ts`). */
  even: boolean
  /** Con este cobro no queda nada por cobrar: la mesa se cierra sola. */
  closes: boolean
  /**
   * Cierra la mesa sin haber elegido todo: la seña y el descuento que quedaban cubren los otros productos. Se avisa, porque
   * quien cobra espera que falten los demás.
   */
  coversRest: boolean
}

/** Lo mínimo que se puede cobrar: un peso. */
export const MIN_CHARGE_CENTS = 100

/** Cuánto es este cobro, según cómo se divide y cuánta seña se le descuenta. */
export function portionOf(
  split: Split,
  bill: BillLike,
  groups: ReadonlyArray<LineGroup>,
  pick: DepositPick = NO_DEPOSIT,
  /** El descuento fijo de la mesa en este cobro (solo por producto). De fábrica, no lo lleva. */
  tableOff: TableOffPick = 'none',
): Portion {
  const remaining = Math.max(0, bill.bill.remaining_cents)
  const left = depositState(bill).leftCents
  const base = {
    tableOffCents: 0,
    tableOffShareCents: 0,
    depositNewCents: 0,
    depositMethod: null,
    blocked: null,
    depositAuto: false,
    label: null as string | null,
    itemIds: [] as string[],
    even: false,
    coversRest: false,
  }
  const nothing = (title: string): Portion => ({
    ...base,
    amountCents: 0,
    valueCents: 0,
    depositCents: 0,
    title,
    closes: false,
  })

  // Todo junto: lo que falta, con toda la seña que queda.
  if (split.kind === 'all') {
    return {
      ...base,
      amountCents: remaining,
      valueCents: remaining + left,
      depositCents: left,
      depositAuto: true,
      title: bill.bill.paid_cents > 0 ? 'todo lo que falta' : 'toda la cuenta',
      closes: remaining > 0,
    }
  }

  // Partes iguales: cada parte, lo que falta entre los que no pagaron, y su parte pareja de la seña.
  if (split.kind === 'equal') {
    const part = nextPart(split.parts, bill.payments, remaining)
    const closes = part.amountCents > 0 && part.amountCents === remaining
    const deposit = closes ? left : (splitEqual(left, part.left)[0] ?? 0)
    return {
      ...base,
      amountCents: part.amountCents,
      valueCents: part.amountCents + deposit,
      depositCents: deposit,
      depositAuto: true,
      label: part.label,
      title: part.label,
      even: true,
      closes,
    }
  }

  let value = 0
  // Lo que valen los productos sin el descuento fijo de la mesa, y la parte de ese descuento que les toca.
  let listed = 0
  let offShare = 0
  let others = false
  let title = 'una parte'
  let label: string | null = null
  let itemIds: string[] = []
  if (split.kind === 'items') {
    const picks = expandChosen(groups, split.chosen)
    const units = chosenUnits(groups, split.chosen)
    title = units === 0 ? 'por producto' : units === 1 ? '1 producto' : `${units} productos`
    if (units === 0) return nothing(title)
    const discounts = bill.discounts ?? []
    const full = byProductValue(bill.lines, picks, bill.bill, discounts, left, 'none')
    offShare = Math.max(
      0,
      full - byProductValue(bill.lines, picks, bill.bill, discounts, left, 'share'),
    )
    value = tableOff === 'share' ? full - offShare : full
    const { picked, unpaid } = pickedValue(bill.lines, picks, discounts)
    others = picked < unpaid
    const table = tableDiscountCents(bill.lines, bill.bill, discounts)
    if (table.fixedCents > 0 && table.base > 0) {
      listed = roundToPeso((picked * (table.base - table.percentCents)) / table.base)
    }
    label = chosenLabel(groups, split.chosen)
    itemIds = picksToItemIds(picks)
  } else {
    // Un monto suelto: lo que vale lo suyo (con la seña que queda, puede ser más que la plata que falta).
    value = split.cents !== null && split.cents > 0 ? Math.min(split.cents, remaining + left) : 0
  }
  if (value <= 0) return { ...nothing(title), label, itemIds }

  // La seña de este cobro: de la de la mesa (nunca más de la que queda) o una nueva, que se suma en el mismo cobro.
  // Siempre queda algo para cobrar (un peso): un cobro de cero no existe, y la seña que sobre se la lleva el último.
  const room = Math.max(0, value - MIN_CHARGE_CENTS)
  // Una seña nueva va entera: si cubre todo lo de esta persona, no hay nada que cobrarle (se carga en «Seña de la mesa»).
  const fresh = pick.kind === 'new' ? Math.max(0, pick.cents) : 0
  // O si con ella ya no falta cobrar nada de la mesa: se carga en «Seña de la mesa» y se cierra.
  if (pick.kind === 'new' && (fresh > room || fresh >= remaining)) {
    return {
      ...base,
      amountCents: 0,
      valueCents: value,
      tableOffCents: tableOff === 'share' ? offShare : 0,
      tableOffShareCents: offShare,
      depositCents: 0,
      depositNewCents: fresh,
      depositMethod: pick.method,
      blocked: fresh > room ? 'deposit_covers' : 'deposit_covers_table',
      label,
      title,
      itemIds,
      closes: false,
    }
  }
  const wanted = pick.kind === 'pool' ? Math.min(Math.max(0, pick.cents), left) : fresh
  // La seña nueva baja lo que falta en plata.
  const owed = Math.max(0, remaining - fresh)
  const ask = Math.min(wanted, room)
  const amount = Math.min(value - ask, owed)
  const closes = amount > 0 && amount === owed
  // El último cobro se lleva la seña que queda (la base hace lo mismo).
  const deposit = closes ? left + fresh : ask
  return {
    ...base,
    amountCents: amount,
    valueCents: closes ? amount + deposit : value,
    // El último cobro se lleva también el descuento que nadie usó.
    tableOffCents: closes
      ? Math.max(0, listed - amount - deposit)
      : tableOff === 'share'
        ? offShare
        : 0,
    tableOffShareCents: offShare,
    depositCents: deposit,
    depositNewCents: fresh,
    depositMethod: pick.kind === 'new' && fresh > 0 ? pick.method : null,
    depositAuto: closes && deposit !== ask,
    label,
    title,
    itemIds,
    closes,
    coversRest: closes && others,
  }
}

/**
 * Qué parte de la cuenta es este cobro, para las promos atadas a un medio (`quoteMethod`, `methodPrices`): sus productos, si es
 * una de varias partes iguales y la seña que se le descuenta. En el último cobro, toda la que quedaba: con un monto o
 * llevándose todo por producto sale lo mismo que «todo junto» (revisión del 05/12/2026). Igual que `private.pos_pay_core`.
 */
export function shareOf(portion: Pick<Portion, 'itemIds' | 'even' | 'depositCents'>): {
  itemIds: string[]
  even: boolean
  depositCents: number
} {
  return { itemIds: portion.itemIds, even: portion.even, depositCents: portion.depositCents }
}

/** Con qué división arranca la pantalla: si la mesa ya venía en partes iguales, sigue así. */
export function initialSplit(bill: Pick<BillLike, 'bill' | 'payments'>): Split {
  const parts = resumeParts(bill.payments, bill.bill.remaining_cents)
  return parts === null ? { kind: 'all' } : { kind: 'equal', parts }
}

/**
 * Lo elegido, puesto al día con una cuenta nueva. Devuelve el mismo objeto si no hay nada que
 * cambiar (así la pantalla no se vuelve a dibujar de gusto).
 */
export function reconcileSplit(
  split: Split,
  bill: BillLike,
  groups: ReadonlyArray<LineGroup>,
): Split {
  const remaining = Math.max(0, bill.bill.remaining_cents)
  if (split.kind === 'all') {
    // Otro celular empezó a cobrar por partes: esta pantalla sigue el mismo plan.
    const parts = resumeParts(bill.payments, remaining)
    return parts === null ? split : { kind: 'equal', parts }
  }
  if (split.kind === 'equal') {
    const parts = clampParts(split.parts, bill.payments)
    return parts === split.parts ? split : { kind: 'equal', parts }
  }
  if (split.kind === 'items') {
    // Ya no queda nada que elegir: lo que falta se cobra junto.
    if (freeUnits(groups) === 0) return { kind: 'all' }
    const chosen = pruneChosen(groups, split.chosen)
    return chosen === split.chosen ? split : { kind: 'items', chosen }
  }
  // Lo que se había escrito ya no entra en lo que falta: se vuelve a preguntar.
  const owed = remaining + depositState(bill).leftCents
  if (split.cents !== null && split.cents > owed) return { kind: 'amount', cents: null }
  return split
}

/**
 * La seña elegida, puesta al día con una cuenta nueva: si ya no queda la que se eligió (otro cobro la usó), se
 * achica a la que queda. Devuelve el mismo objeto si no cambia.
 */
export function reconcileDeposit(pick: DepositPick, bill: BillLike): DepositPick {
  if (pick.kind !== 'pool') return pick
  const left = depositState(bill).leftCents
  if (left <= 0) return NO_DEPOSIT
  return pick.cents > left ? { kind: 'pool', cents: left } : pick
}
