/**
 * El precio por persona de una reserva de cine cargada a mano (docs/reservas.md › «Precio del cine»).
 *
 * A quien ya vino a una función se le ofrece un descuento en la próxima película, en efectivo (HUB: $ 45.000 →
 * $ 35.000). Quien carga la reserva elige entre los dos y la reserva guarda el pactado en `guest_price_cents`:
 * `null` es el de siempre; un número, el de quien vuelve. Lo dice la película de la función
 * (`event_experiences.return_discount_cents`); sin descuento cargado, la reserva no ofrece nada.
 *
 * PURO: lo usan el formulario, la Server Action y las pruebas.
 */

/** Lo que la película de una función dice del precio. Solo existe si tiene descuento para quien vuelve. */
export type EventPriceOption = {
  /** El de siempre, por persona. */
  priceCents: number
  /** Cuánto menos paga quien ya vino. Siempre > 0 y < `priceCents` (la base lo exige). */
  discountCents: number
}

/** El precio de quien vuelve, por persona. */
export function returnPriceCents(option: EventPriceOption): number {
  return option.priceCents - option.discountCents
}

/**
 * La opción de una película leída de la base, o `null` si no ofrece descuento (o el dato no cierra: un precio que no
 * deja lugar al descuento no se ofrece, en vez de proponer un precio negativo).
 */
export function priceOptionFrom(row: {
  price_cents: number | string | null
  return_discount_cents: number | string | null
}): EventPriceOption | null {
  const priceCents = Number(row.price_cents ?? 0)
  const discountCents = Number(row.return_discount_cents ?? 0)
  if (!Number.isFinite(priceCents) || !Number.isFinite(discountCents)) return null
  if (discountCents <= 0 || discountCents >= priceCents) return null
  return { priceCents, discountCents }
}

export type GuestPriceResolution =
  | {
      ok: true /** `undefined` = no tocar la columna (edición que no la manda). */
      value: number | null | undefined
    }
  | { ok: false; message: string }

const WRONG_PRICE = 'Ese precio no es el de esta función. Elegilo de nuevo.'

/**
 * Qué se guarda en `guest_price_cents`.
 *
 * - `requested` ausente (`undefined`): en el alta, el de siempre; en la edición no se toca, salvo que la reserva se haya
 *   ido de la función con la que se pactó (otra función, o ninguna): ahí vuelve al de siempre.
 * - `requested` `null`: el de siempre.
 * - un número: tiene que ser el de quien vuelve de ESA función. En la edición vale también el que ya tenía, si sigue
 *   en la misma función: si la película cambió de precio después, no se le cambia a quien ya reservó.
 */
export function resolveGuestPrice(opts: {
  requested: number | null | undefined
  option: EventPriceOption | null
  mode: 'create' | 'update'
  /** Lo guardado (edición). */
  current?: number | null
  /** ¿La reserva sigue en la misma función? (edición) */
  sameEvent?: boolean
}): GuestPriceResolution {
  const { requested, option, mode } = opts
  const current = opts.current ?? null
  const sameEvent = opts.sameEvent ?? false

  if (requested === undefined) {
    if (mode === 'create') return { ok: true, value: null }
    return { ok: true, value: current !== null && !sameEvent ? null : undefined }
  }
  if (requested === null) return { ok: true, value: null }
  if (option && requested === returnPriceCents(option)) return { ok: true, value: requested }
  if (mode === 'update' && sameEvent && current !== null && requested === current) {
    return { ok: true, value: requested }
  }
  return { ok: false, message: WRONG_PRICE }
}

/** Las dos opciones que muestra el formulario, o `null` si la función elegida no ofrece descuento. */
export type GuestPriceChoices = {
  /** El de siempre (se guarda como `null`). */
  regularCents: number
  /** El de quien vuelve. */
  returnCents: number
}

/**
 * Las opciones del formulario. `kept` es el que ya tenía la reserva en esta misma función (edición): si la película
 * cambió de precio después, se sigue ofreciendo el pactado.
 */
export function guestPriceChoices(
  option: EventPriceOption | null,
  kept: number | null,
): GuestPriceChoices | null {
  if (!option) return null
  return { regularCents: option.priceCents, returnCents: kept ?? returnPriceCents(option) }
}

/**
 * Lo que manda el formulario. Lo elegido vale solo si es el de quien vuelve de la función que quedó elegida: al pasar a
 * otra película con el mismo precio, quien ya vino sigue siéndolo; a una sin descuento (u otro precio), el de siempre.
 * Si la película le sacó el descuento después de reservar, editar otra cosa no le cambia el precio pactado (`kept`).
 */
export function guestPriceToSave(
  chosen: number | null | undefined,
  choices: GuestPriceChoices | null,
  kept: number | null = null,
): number | null {
  if (!choices) return kept
  if (chosen === null || chosen === undefined) return null
  return chosen === choices.returnCents ? chosen : null
}
