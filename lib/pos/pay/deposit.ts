/**
 * La seña de la mesa, cobro por cobro — PURO y testeado (`tests/lib/pos-pay-deposit.test.ts`).
 *
 * HUB, Cerro, noche del 04/12/2026: «necesito un ítem sí o sí que para cobrar se pueda poner Seña y que nosotros
 * escribamos manual cuánto señaron»; «toda esa gente que vino a cobrar por separado, le tenemos que descontar de seña
 * 2.000 pesos». Y el 05/12: «hay que permitir aplicar una seña a un pago en particular […] que muestre el monto total de
 * seña y que se vaya descontando a medida que se va aplicando».
 *
 * La seña de la mesa (la de la reserva más la cargada en la cuenta) baja la cuenta, como siempre: lo que falta cobrar ya
 * la tiene descontada. Lo nuevo es a quién se le descuenta: cada cobro dice cuánto usa, y lo que nadie usó se lo lleva el
 * último cobro. La base hace lo mismo (`private.pos_pay_core`, migración `sena_por_cobro`).
 */
import { roundToPeso } from '@/lib/pos/cash/bill'
import type { Bill, PayMethod } from '@/lib/pos/cash/types'

export type DepositState = {
  /** La seña que usa la cuenta: la de la reserva más la cargada acá, nunca más que lo consumido. */
  totalCents: number
  /** Lo que ya se descontó en cobros. */
  usedCents: number
  /** Lo que todavía no se descontó en ningún cobro. */
  leftCents: number
  /** La de la reserva, entera, y la cargada en la cuenta (en «Seña de la mesa» y al cobrar). */
  reservationCents: number
  manualCents: number
  /** De esa, la que se cargó al cobrar (cada una es de su cobro: si se anula, se va). */
  loadedCents: number
  /** Cuánto señó cada uno, si la reserva lo deja claro (la seña repartida entre los que venían da pesos enteros). */
  perPersonCents: number | null
  /** En cuántos cobros se usó. */
  usedIn: number
}

type DepositBill = Pick<Bill, 'bill' | 'payments'> & Partial<Pick<Bill, 'reservation' | 'session'>>

/** La seña de la mesa: cuánto hay, cuánto se usó y cuánto queda. */
export function depositState(bill: DepositBill): DepositState {
  const totalCents = Math.max(0, bill.bill.deposit_cents)
  let usedCents = 0
  let usedIn = 0
  // Las señas que se cargaron al cobrar (una que no figuraba): son de su cobro, y suman a la de la mesa mientras esté vivo.
  let loadedCents = 0
  for (const payment of bill.payments) {
    if (payment.status !== 'ok') continue
    loadedCents += Math.max(0, payment.deposit_new_cents ?? 0)
    const cents = Math.max(0, payment.deposit_cents ?? 0)
    if (cents > 0) {
      usedCents += cents
      usedIn += 1
    }
  }
  const reservationCents = Math.max(0, bill.reservation?.deposit_cents ?? 0)
  return {
    totalCents,
    usedCents,
    leftCents: Math.max(0, totalCents - usedCents),
    reservationCents,
    manualCents: Math.max(0, bill.session?.manual_deposit_cents ?? 0) + loadedCents,
    loadedCents,
    perPersonCents: perPerson(reservationCents, bill.reservation?.guests ?? null),
    usedIn,
  }
}

/** Las señas son de a cien pesos (2.000, 2.500, 4.000): un número que no lo es no se sugiere. */
const SENA_STEP_CENTS = 10_000

/**
 * La seña de cada uno, si sale de la reserva sin dudas: la seña entre los que venían, redondeada a cien pesos, y que
 * multiplicada vuelva a dar la seña (con un peso por persona de tolerancia: las de Mercado Pago traen centavos).
 * 96.006 entre 48 → 2.000; 96.006 entre 7 no da: no se inventa.
 */
function perPerson(depositCents: number, guests: number | null): number | null {
  if (depositCents <= 0 || !guests || guests < 1) return null
  if (guests === 1) return roundToPeso(depositCents)
  const each = Math.round(depositCents / guests / SENA_STEP_CENTS) * SENA_STEP_CENTS
  if (each <= 0) return null
  return Math.abs(each * guests - depositCents) <= guests * 100 ? each : null
}

/** Lo que se descuenta de la seña en un cobro. */
export type DepositPick =
  | { kind: 'none' }
  /** De la seña de la mesa: la de la reserva o la que ya se cargó. */
  | { kind: 'pool'; cents: number }
  /** Una seña que no estaba cargada en ningún lado: se suma a la de la mesa en el mismo cobro (la carga el encargado). */
  | { kind: 'new'; cents: number; method: PayMethod }

export const NO_DEPOSIT: DepositPick = { kind: 'none' }

/** Cuánto se pidió descontar, sin mirar si entra. */
export function pickedCents(pick: DepositPick): number {
  return pick.kind === 'none' ? 0 : Math.max(0, pick.cents)
}

/**
 * Montos para descontar de un toque: lo de una persona y lo de dos (si la reserva lo dice), lo que ya se descontó en otros
 * cobros de esta mesa (la noche del 04/12 eran de 2.000 y de 4.000) y, si entra, toda la que queda. Sin repetir, de menor a
 * mayor y sin pasarse de `maxCents`.
 */
export function depositSuggestions(
  state: DepositState,
  payments: ReadonlyArray<{ status: string; deposit_cents?: number }>,
  maxCents: number,
): number[] {
  const found = new Set<number>()
  if (state.perPersonCents) {
    found.add(state.perPersonCents)
    found.add(state.perPersonCents * 2)
  }
  for (const payment of payments) {
    const cents = payment.deposit_cents ?? 0
    if (payment.status === 'ok' && cents > 0) found.add(cents)
  }
  return [...found]
    .filter((cents) => cents > 0 && cents <= maxCents)
    .sort((a, b) => a - b)
    .slice(0, 3)
}
