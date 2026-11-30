import { z } from 'zod'
import { availabilityLabel, lastSeatsThreshold } from './availability'
import { monthTitle } from './dates'

/**
 * El cupo de cada función, desde Ventas online › Funciones. Pedido de los socios del
 * 11/11/2026: «normalmente va a ser 54, el del cine, pero necesitamos poder manipularlo
 * nosotros», y lo tiene que poder cambiar Luz. Puro: lo usan la pantalla, la action y los tests.
 */

/** El mismo techo que el cupo de un evento del calendario (lib/salon/schemas.ts). */
export const FUNCTION_CAPACITY_MAX = 999

export const functionCapacitySchema = z.object({
  event_id: z.string().uuid('Esa función no existe.'),
  capacity: z
    .number({ error: 'Poné cuántas personas entran.' })
    .int('Tiene que ser un número entero.')
    .min(1, 'Tiene que entrar al menos una persona.')
    .max(FUNCTION_CAPACITY_MAX, `Como mucho entran ${FUNCTION_CAPACITY_MAX}.`),
})

export type FunctionCapacityInput = z.infer<typeof functionCapacitySchema>

/**
 * Frenar o volver a prender la venta online de una fecha. Pedido de Nacho Badra del 26/11/2026:
 * «tengo tres de Coraline, tengo que llenar la próxima, entonces freno las otras dos […] después
 * le activo otra y así». La fecha frenada sigue en la cartelera, como «Agotado» (30/11/2026).
 */
export const functionSalesSchema = z.object({
  event_id: z.string().uuid('Esa función no existe.'),
  paused: z.boolean({ error: 'Decí si la venta queda frenada o prendida.' }),
})

export type FunctionSalesInput = z.infer<typeof functionSalesSchema>

/**
 * «Avisar cuántos quedan» de una fecha (pedido de Nacho Badra, 30/11/2026: «capaz que me quedan 11
 * personas para Chihiro […] para que la gente se apure»). Prendido, la cartelera dice el número
 * real o el número X con el que el bar quiso arrancar (que se va restando solo a medida que se
 * vende).
 */
export const functionShowLeftSchema = z.object({
  event_id: z.string().uuid('Esa función no existe.'),
  show: z.boolean({ error: 'Decí si la cartelera avisa cuántos quedan.' }),
  count: z
    .number({ error: 'Poné cuántos lugares querés mostrar.' })
    .int('Tiene que ser un número entero.')
    .min(1, 'Tiene que figurar al menos 1 lugar.')
    .max(FUNCTION_CAPACITY_MAX, `Como mucho pueden figurar ${FUNCTION_CAPACITY_MAX}.`)
    .optional(),
})

export type FunctionShowLeftInput = z.infer<typeof functionShowLeftSchema>

/** Lo que se escribió en «Avisar»: un número entero de lugares para arrancar la cuenta regresiva. */
export function parseShowLeftDraft(
  raw: string,
): { ok: true; count: number } | { ok: false; message: string } {
  const text = raw.trim()
  if (!text) return { ok: false, message: 'Poné cuántos lugares querés mostrar.' }
  if (!/^\d+$/.test(text)) return { ok: false, message: 'Tiene que ser un número entero.' }
  const count = Number(text)
  if (count < 1) return { ok: false, message: 'Tiene que figurar al menos 1 lugar.' }
  if (count > FUNCTION_CAPACITY_MAX) {
    return { ok: false, message: `Como mucho pueden figurar ${FUNCTION_CAPACITY_MAX}.` }
  }
  return { ok: true, count }
}

/** Lo que se escribió en el cupo: un número entero que sirva, o por qué no. */
export function parseCapacityDraft(
  raw: string,
): { ok: true; capacity: number } | { ok: false; message: string } {
  const text = raw.trim()
  // Number('') es 0: un cupo vacío tiene que fallar, no cerrar la función.
  if (!text) return { ok: false, message: 'Poné cuántas personas entran.' }
  if (!/^\d+$/.test(text)) return { ok: false, message: 'Tiene que ser un número entero.' }
  const capacity = Number(text)
  if (capacity < 1) return { ok: false, message: 'Tiene que entrar al menos una persona.' }
  if (capacity > FUNCTION_CAPACITY_MAX) {
    return { ok: false, message: `Como mucho entran ${FUNCTION_CAPACITY_MAX}.` }
  }
  return { ok: true, capacity }
}

/**
 * El cupo no puede quedar por debajo de lo que ya está reservado: la gente con reserva entra
 * igual. Para cortar la venta alcanza con dejarlo justo en lo reservado.
 */
export function capacityBelowReserved(capacity: number, reserved: number): string | null {
  if (capacity >= reserved) return null
  return reserved === 1
    ? 'Ya hay 1 persona reservada: el cupo no puede ser menos.'
    : `Ya hay ${reserved} personas reservadas: el cupo no puede ser menos.`
}

export type CapacityTone = 'open' | 'last' | 'full' | 'over'

type CapacityNumbers = { capacity: number; reserved: number; paying: number; left: number }

/**
 * Lo que queda dicho al frenar o prender la venta de una fecha. Frenada, la cartelera dice
 * «Agotado» (tenga lugar o no). Si ya no le quedan lugares, se avisa: prenderla no la pone a la
 * venta.
 */
export function salesToggleMessage(paused: boolean, left: number): string {
  if (paused) return 'Venta frenada: en la cartelera dice «Agotado» y no se puede comprar.'
  if (left <= 0) return 'Venta prendida, pero no le quedan lugares: sigue «Agotado».'
  return left === 1
    ? 'Venta prendida: queda 1 lugar a la venta.'
    : `Venta prendida: quedan ${left} lugares a la venta.`
}

/**
 * Lo que queda dicho al prender o apagar «Avisar». Dice lo que va a ver la gente: el número
 * configurado (o el real), o por qué todavía no lo ve (frenada o sin lugares).
 */
export function showLeftToggleMessage(
  show: boolean,
  fn: { left: number; capacity: number; paused: boolean; shownLeft?: number },
): string {
  if (fn.left <= 0) return 'Listo. No le quedan lugares: sigue «Agotado».'
  if (show) {
    const label = availabilityLabel({
      left: fn.left,
      state: 'last',
      ...(fn.shownLeft !== undefined ? { shownLeft: fn.shownLeft } : {}),
    })
    return fn.paused
      ? `Listo. Está frenada: cuando la prendas, la cartelera va a decir «${label}».`
      : `Listo: la cartelera dice «${label}» y baja sola con cada venta.`
  }
  if (!fn.paused && fn.left <= lastSeatsThreshold(fn.capacity)) {
    return `Listo. Igual dice «${availabilityLabel({ left: fn.left, state: 'last' })}»: con tan pocos lugares lo avisa sola.`
  }
  return 'Listo: la cartelera ya no dice cuántos quedan.'
}

/**
 * Cómo viene la función, para la línea debajo de la barrita: «Quedan 6», «Agotado»,
 * «Se pasó por 2», más los que están pagando ahora (su lugar está guardado).
 */
export function capacityView(fn: CapacityNumbers): { tone: CapacityTone; label: string } {
  const paying = fn.paying > 0 ? ` · ${fn.paying} pagando ahora` : ''
  if (fn.reserved > fn.capacity) {
    return { tone: 'over', label: `Se pasó por ${fn.reserved - fn.capacity}` }
  }
  if (fn.left <= 0) return { tone: 'full', label: `Agotado${paying}` }
  const left = fn.left === 1 ? 'Queda 1 lugar' : `Quedan ${fn.left}`
  const tone = fn.left <= lastSeatsThreshold(fn.capacity) ? 'last' : 'open'
  return { tone, label: `${left}${paying}` }
}

/** Qué parte del cupo está reservada o pagándose, de 0 a 100, para la barrita. */
export function capacityPercent(fn: CapacityNumbers): number {
  if (fn.capacity <= 0) return 100
  const used = Math.min(fn.capacity, fn.reserved + fn.paying)
  return Math.round((used / fn.capacity) * 100)
}

/**
 * Las películas que tienen funciones por delante, sin repetir y en el orden en que viene su
 * próxima función: los chips para filtrar la lista.
 */
export function filmsOf<T extends { slug: string; title: string }>(
  functions: ReadonlyArray<T>,
): Array<{ slug: string; title: string; count: number }> {
  const films = new Map<string, { slug: string; title: string; count: number }>()
  for (const fn of functions) {
    const film = films.get(fn.slug)
    if (film) film.count += 1
    else films.set(fn.slug, { slug: fn.slug, title: fn.title, count: 1 })
  }
  return [...films.values()]
}

/** Las funciones agrupadas por mes («Noviembre 2026»), en el orden en que vienen. */
export function groupByMonth<T extends { date: string }>(
  functions: ReadonlyArray<T>,
): Array<{ key: string; title: string; functions: T[] }> {
  const groups: Array<{ key: string; title: string; functions: T[] }> = []
  for (const fn of functions) {
    const key = fn.date.slice(0, 7)
    const last = groups.at(-1)
    if (last && last.key === key) last.functions.push(fn)
    else groups.push({ key, title: monthTitle(fn.date), functions: [fn] })
  }
  return groups
}
