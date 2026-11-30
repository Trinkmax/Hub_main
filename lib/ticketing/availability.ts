import type { FunctionState, PublicFunction } from './types'

/**
 * Cuántos lugares le quedan a una función y cómo se dice.
 *
 * La cuenta de ocupados y guardados la hace la base (ticketing_event_seats):
 * acá solo se interpreta, así la cartelera, la página de la película y la
 * compra dicen siempre lo mismo.
 */

export function seatsLeft(capacity: number, taken: number, held: number): number {
  return Math.max(0, capacity - taken - held)
}

/**
 * Desde cuándo se avisa «Últimos N»: el 20 % del cupo, con techo de 10 y
 * piso de 1. En una función de 50 son 10 lugares; en una de 120 también 10
 * (24 sería mucho para hablar de «últimos»); en una de 4, el último.
 */
export function lastSeatsThreshold(capacity: number): number {
  return Math.max(1, Math.min(10, Math.ceil(capacity * 0.2)))
}

/**
 * `minParty` es el mínimo de personas de la película: con menos lugares que
 * eso (Cine y degustación se vende de a 2 y queda 1), para la venta online la
 * función ya está agotada.
 *
 * `showLeft`: el bar prendió «Avisar» en esa función (Funciones y cupos, 30/11/2026): dice cuántos
 * quedan desde antes de los últimos 10. Siempre el número real.
 *
 * `paused`: el bar frenó la venta de esa fecha. Es un estado del PANEL (la etiqueta «Frenada»
 * de Funciones y cupos y de Entradas): en la cartelera una frenada es «Agotado», igual que una
 * llena (pedido de Nacho, 30/11/2026: «no quiero que diga "pronto" […] debería decir "Agotado"
 * directamente»). La traducción la hace `publicFunctionView` al armar lo público.
 */
export function functionState(
  left: number,
  capacity: number,
  minParty = 1,
  paused = false,
  showLeft = false,
): FunctionState {
  if (left <= 0 || left < minParty) return 'sold_out'
  if (paused) return 'paused'
  if (showLeft || left <= lastSeatsThreshold(capacity)) return 'last'
  return 'available'
}

/** Hasta cuántos lugares se dice «Últimos N»; con más (el bar prendió «Avisar»), «Quedan N». */
export const LAST_WORDING_MAX = 10

/** El mínimo fijo en el que queda «Avisar» si se venden los X lugares pero sigue habiendo cupo real. */
export const SHOW_LEFT_FLOOR = 2

/**
 * Cuántos lugares muestra «Avisar» cuando se configuró un número X inicial (`showLeftCap = ocupados + X`).
 * A medida que entran ventas (`used` sube), `showLeftCap - used` baja solo. Si se venden esos X lugares
 * mientras todavía queda cupo real en el salón, se mantiene en un mínimo fijo (2 lugares) y sigue
 * vendiendo hasta llenar el cupo real.
 */
export function shownSeatsLeft(
  realLeft: number,
  used: number,
  showLeftCap: number | null | undefined,
  minParty = 1,
): number {
  if (realLeft <= 0 || showLeftCap == null) return realLeft
  const floor = Math.min(realLeft, Math.max(SHOW_LEFT_FLOOR, minParty))
  return Math.max(floor, showLeftCap - used)
}

/** Los lugares que se muestran al público: el X configurable de «Avisar» (si hay) o los reales. */
export function visibleLeft(fn: Pick<PublicFunction, 'left' | 'shownLeft'>): number {
  return fn.shownLeft ?? fn.left
}

/** ¿Se puede comprar ahora? Tiene lugar y el bar no le frenó la venta. */
export function isOpen(fn: Pick<PublicFunction, 'state'>): boolean {
  return fn.state === 'available' || fn.state === 'last'
}

/**
 * Cómo sale una función en la cartelera. Una con la venta frenada es una agotada más, también en
 * los números: sin lugares a la vista (ni en lo que viaja a la página), así nadie la distingue de
 * una llena. Pedido de Nacho del 30/11/2026: «Pronto» daba la sensación de que la fecha estaba
 * vacía y en breve se vendía; la idea es que parezca que hay pocos lugares. Para el bar sigue
 * siendo «Frenada» (Funciones y cupos, Entradas, Tex).
 */
export function publicFunctionView<F extends Pick<PublicFunction, 'left' | 'state' | 'shownLeft'>>(
  fn: F,
): F {
  if (fn.state !== 'paused') return fn
  const { shownLeft: _omit, ...rest } = fn
  return { ...(rest as F), state: 'sold_out' as const, left: 0 }
}

/**
 * «Agotado» · «Último lugar» · «Últimos 4» · «Quedan 11» (con «Avisar» prendido) · null (hay de
 * sobra: no se dice). Una frenada también es «Agotado»: es lo que ve la gente.
 */
export function availabilityLabel(
  fn: Pick<PublicFunction, 'left' | 'state' | 'shownLeft'>,
): string | null {
  if (fn.state === 'sold_out' || fn.state === 'paused') return 'Agotado'
  if (fn.state === 'last') {
    const left = visibleLeft(fn)
    if (left === 1) return 'Último lugar'
    return left <= LAST_WORDING_MAX ? `Últimos ${left}` : `Quedan ${left}`
  }
  return null
}

/**
 * El aviso de urgencia para el botón de la cartelera y de la página de la película cuando una
 * función tiene «Avisar» prendido o está en sus últimos lugares:
 * «¡Quedan 8 lugares! Reservá antes que se agoten!!».
 */
export function urgencyBannerText(
  fn: Pick<PublicFunction, 'left' | 'state' | 'shownLeft'>,
): string | null {
  if (fn.state !== 'last') return null
  const left = visibleLeft(fn)
  if (left <= 0) return null
  const places = left === 1 ? '¡Queda 1 lugar!' : `¡Quedan ${left} lugares!`
  return `${places} Reservá antes que se agoten!!`
}

/**
 * ¿Todavía se vende? Hasta la hora de inicio, en el reloj del bar. `nowLocal`
 * es «YYYY-MM-DD HH:MM» en la zona del bar (ver dates.ts).
 */
export function isOnSale(date: string, time: string, nowLocal: string): boolean {
  return `${date} ${time.slice(0, 5)}` > nowLocal
}

/** La primera función que se puede comprar, para preseleccionarla. */
export function firstAvailable(functions: PublicFunction[]): PublicFunction | null {
  return functions.find(isOpen) ?? null
}

/** Todas agotadas (o ninguna a la venta): las frenadas cuentan como agotadas. */
export function allSoldOut(functions: PublicFunction[]): boolean {
  return functions.every((f) => !isOpen(f))
}

/**
 * Cómo viene la venta de una película, mirando todas sus fechas:
 *
 *   open       hay al menos una fecha para comprar;
 *   sold_out   no hay ninguna para comprar: se agotaron todas (las frenadas cuentan como agotadas);
 *   none       no tiene fechas.
 */
export type SaleStatus = 'open' | 'sold_out' | 'none'

export function saleStatus(functions: ReadonlyArray<Pick<PublicFunction, 'state'>>): SaleStatus {
  if (functions.length === 0) return 'none'
  return functions.some(isOpen) ? 'open' : 'sold_out'
}

/** Máximo de personas que se pueden elegir para una función. */
export function maxSelectable(fn: Pick<PublicFunction, 'left'>, maxPartySize: number): number {
  return Math.max(0, Math.min(fn.left, maxPartySize))
}

/**
 * Por qué no se puede comprar para esa cantidad de personas, o null si se
 * puede: «Se reserva desde 2 personas.» / «Para más de 10 personas,
 * escribinos.».
 */
export function partySizeError(partySize: number, min: number, max: number): string | null {
  if (partySize < min) return `Se reserva desde ${min} personas.`
  if (partySize > max) return `Para más de ${max} personas, escribinos.`
  return null
}
