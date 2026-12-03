/**
 * Cuánto sale lo mismo según con qué se paga — PURO y testeado (`tests/lib/promo-session.test.ts`). Con promos atadas a un
 * medio, una cuenta tiene dos precios (o más): la pantalla, el papel y el mozo los dicen siempre igual.
 */
import { PAY_METHODS, type PayMethod } from '@/lib/pos/cash/types'
import { methodsWords } from './words'

export type PriceGroup = { methods: PayMethod[]; cents: number }

/** Los medios que salen lo mismo, juntos; del precio más bajo al más alto. */
export function priceGroups(prices: Readonly<Record<PayMethod, number>>): PriceGroup[] {
  const groups = new Map<number, PayMethod[]>()
  for (const method of PAY_METHODS) {
    const cents = prices[method]
    const list = groups.get(cents)
    if (list) list.push(method)
    else groups.set(cents, [method])
  }
  return [...groups]
    .map(([cents, methods]) => ({ cents, methods }))
    .sort((a, b) => a.cents - b.cents)
}

/**
 * Cómo se dice cada precio: «en efectivo o QR», y el último, si son varios medios, «con otro medio» (nadie lee una lista de
 * cuatro medios para saber que el suyo es el de siempre).
 */
export function priceGroupWords(
  groups: ReadonlyArray<PriceGroup>,
): { words: string; cents: number }[] {
  return groups.map((group, index) => ({
    cents: group.cents,
    words:
      index > 0 && index === groups.length - 1 && group.methods.length > 1
        ? 'con otro medio'
        : methodsWords(group.methods),
  }))
}
