/**
 * Un solo descuento por mesa — PURO y testeado (`tests/lib/pos-pay-discount-rule.test.ts`).
 *
 * Nacho, 28/11/2026, después de la primera noche con el salón completo: «Se acumulaban descuentos, esto no
 * puede pasar nunca: si una mesa tenía un 20 % de descuento, luego venía otra persona de la mesa y le ponían
 * el mismo descuento del 20 % y se hacía un descuento del 50». Pasaba con las cuentas divididas: el descuento
 * de la mesa ya se aplica a todo (también a lo que paga cada uno), y se lo volvían a poner por persona.
 *
 * La regla es la misma que aplica la base (`pos_add_discount`, `pos_decide_approval`):
 *   · una mesa tiene UN descuento: poner otro lo REEMPLAZA (el que estaba queda quitado, con quién y cuándo);
 *   · el mismo descuento que ya tiene no se vuelve a poner;
 *   · lo único que va encima es lo que bonifica TODO lo que falta («No se cobra», o un monto igual a lo que
 *     falta): deja la mesa en cero y se cierra.
 */
import type { DiscountKind } from '@/lib/pos/cash/types'

export type DiscountLike = { kind: DiscountKind; value: number }

export type DiscountPlan =
  /** La mesa no tenía descuento: se agrega. */
  | { kind: 'add' }
  /** Ya tenía uno (o más, de antes de esta regla): el nuevo los reemplaza. */
  | { kind: 'replace'; replaced: number }
  /** Ya tiene exactamente ese descuento: no se hace nada. */
  | { kind: 'same' }
  /** Bonifica todo lo que falta: va encima de lo que haya y deja la mesa en cero. */
  | { kind: 'closes' }

export function planDiscount(
  current: ReadonlyArray<DiscountLike>,
  chosen: DiscountLike,
  remainingCents: number,
): DiscountPlan {
  const closes = chosen.kind === 'amount' && remainingCents > 0 && chosen.value >= remainingCents
  if (closes) return { kind: 'closes' }
  if (current.length === 0) return { kind: 'add' }
  const only = current.length === 1 ? current[0] : undefined
  if (only && only.kind === chosen.kind && only.value === chosen.value) return { kind: 'same' }
  return { kind: 'replace', replaced: current.length }
}

/** Los descuentos que va a tener la mesa después de aplicar `chosen` (para mostrar cómo queda la cuenta). */
export function discountsAfter<T extends DiscountLike>(
  current: ReadonlyArray<T>,
  chosen: DiscountLike,
  remainingCents: number,
): DiscountLike[] {
  const plan = planDiscount(current, chosen, remainingCents)
  if (plan.kind === 'same') return [...current]
  if (plan.kind === 'replace') return [chosen]
  return [...current, chosen]
}
