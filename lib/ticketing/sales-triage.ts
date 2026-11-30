import { DEFAULT_TZ, formatShortDate, formatTime } from './dates'
import { formatOrderMoment, holdExpired, type OrderStatusView } from './order-view'
import { canConfirmTransfer } from './transfer'
import type { OrderDismissReason, OrderStatus } from './types'

/**
 * Ventas online › «Por confirmar» (pedido de Nacho Badra, video del 27/11/2026).
 *
 * Mercado Pago rechaza seguido (su antifraude): la gente reintenta y paga en otra compra, o
 * transfiere. Cada intento sin cobrar quedaba «Sin pagar» con «Confirmar transferencia», y la
 * lista se llenaba de compras ya resueltas: «Agos Benavidez intentó transferir y después se ve que
 * pagó directamente […] no quiero que me salga más esto». En HUB, el 30/11, 50 de las 75 compras
 * sin pagar de funciones por venir ya tenían otra compra paga o una reserva.
 *
 * Una compra sin pagar está resuelta si:
 *   · alguien del bar la marcó «Ya pagó» o «No pagó» (`dismissed_reason`);
 *   · el mismo WhatsApp pagó la MISMA función en otra compra, para al menos esas personas;
 *   · ya tiene una reserva en pie para esa función con su WhatsApp (se la cargaron a mano);
 *   · el mismo WhatsApp pagó OTRA fecha de la misma película dentro de las 48 h (cambió de fecha en
 *     el medio; más tarde puede ser otra salida, y esa transferencia sí hay que mirarla).
 * Las que siguen sin resolver y todavía se pueden confirmar son las «Por confirmar».
 *
 * Puro: sin DB ni React (lo usan la página, la acción y los tests).
 */

export const DISMISS_REASONS = [
  'paid_elsewhere',
  'not_paid',
] as const satisfies readonly OrderDismissReason[]

/** Cambió de fecha en el medio de la compra: más tarde ya es otra salida. */
export const OTHER_DATE_WINDOW_MS = 48 * 60 * 60 * 1000

/** Lo que hace falta de una compra para saber si quedó resuelta. */
export type TriageOrder = {
  id: string
  status: OrderStatus
  guest_phone: string
  scheduled_event_id: string | null
  experience_id: string | null
  party_size: number
  event_date: string
  created_at: string
  hold_expires_at: string
  dismissed_reason: OrderDismissReason | null
}

/** Otra compra paga del mismo WhatsApp. */
export type PaidSibling = {
  id: string
  guest_phone: string
  scheduled_event_id: string | null
  experience_id: string | null
  party_size: number
  title: string
  event_date: string
  event_time: string
  created_at: string
  paid_at: string | null
}

/** Una reserva en pie (ni cancelada ni «no vino») para una de esas funciones. */
export type ReservationSibling = {
  id: string
  guest_phone: string | null
  scheduled_event_id: string | null
  guests: number
}

export type TriageFacts = {
  paid: readonly PaidSibling[]
  reservations: readonly ReservationSibling[]
}

export const NO_FACTS: TriageFacts = { paid: [], reservations: [] }

export type OrderResolution =
  /** Pagó esa misma función en otra compra. */
  | { kind: 'paid_same'; orderId: string; paidAt: string }
  /** Ya tiene reserva para esa función (cargada a mano, por WhatsApp o en el bar). */
  | { kind: 'reservation'; reservationId: string }
  /** Pagó otra fecha de la misma película, en el mismo rato. */
  | { kind: 'paid_other'; orderId: string; title: string; date: string; time: string }

export function isUnpaid(order: { status: OrderStatus }): boolean {
  return order.status === 'pending' || order.status === 'rejected'
}

/** ¿Lo que el bar sabe por otro lado ya resuelve esta compra sin pagar? `null` si no. */
export function resolveOrder(order: TriageOrder, facts: TriageFacts): OrderResolution | null {
  if (!isUnpaid(order)) return null
  const mine = facts.paid.filter(
    (p) =>
      p.id !== order.id && p.guest_phone === order.guest_phone && p.party_size >= order.party_size,
  )
  const eventId = order.scheduled_event_id
  if (eventId) {
    const same = mine.find((p) => p.scheduled_event_id === eventId)
    if (same)
      return { kind: 'paid_same', orderId: same.id, paidAt: same.paid_at ?? same.created_at }
    const reservation = facts.reservations.find(
      (r) =>
        r.scheduled_event_id === eventId &&
        r.guest_phone === order.guest_phone &&
        r.guests >= order.party_size,
    )
    if (reservation) return { kind: 'reservation', reservationId: reservation.id }
  }
  const createdAt = Date.parse(order.created_at)
  const other = order.experience_id
    ? mine.find(
        (p) =>
          p.experience_id === order.experience_id &&
          p.scheduled_event_id !== eventId &&
          Math.abs(Date.parse(p.created_at) - createdAt) <= OTHER_DATE_WINDOW_MS,
      )
    : undefined
  if (other) {
    return {
      kind: 'paid_other',
      orderId: other.id,
      title: other.title,
      date: other.event_date,
      time: other.event_time,
    }
  }
  return null
}

/**
 * ¿Va en «Por confirmar»? Sin pagar, sin marca, sin resolver por otro lado y con la función por
 * delante (lo mismo que deja confirmar la transferencia).
 */
export function needsConfirmation(
  order: TriageOrder,
  resolution: OrderResolution | null,
  now: Date = new Date(),
  tz: string = DEFAULT_TZ,
): boolean {
  return (
    order.dismissed_reason === null && resolution === null && canConfirmTransfer(order, now, tz)
  )
}

/**
 * ¿Se le puede poner «Ya pagó» o «No pagó»? Cuando ya no está pagando (se le venció el lugar) y la
 * función todavía no pasó. Mientras paga, Mercado Pago todavía puede aprobarla.
 */
export function canMarkOrder(
  order: TriageOrder,
  resolution: OrderResolution | null,
  now: Date = new Date(),
  tz: string = DEFAULT_TZ,
): boolean {
  return needsConfirmation(order, resolution, now, tz) && holdExpired(order.hold_expires_at, now)
}

/** ¿Tiene una marca que se puede deshacer? Solo si sigue sin pagar. */
export function canUndoMark(order: Pick<TriageOrder, 'status' | 'dismissed_reason'>): boolean {
  return order.dismissed_reason !== null && isUnpaid(order)
}

/**
 * Cómo se dice una compra resuelta por otro lado, en el lugar del «Sin pagar»: el estado, una línea
 * corta debajo (`detail`) y qué significa (`hint`, para el `title` y el lector de pantalla).
 */
export function resolutionView(
  resolution: OrderResolution,
  now: Date = new Date(),
  tz: string = DEFAULT_TZ,
): OrderStatusView & { detail: string } {
  switch (resolution.kind) {
    case 'paid_same':
      return {
        label: 'Pagó en otra compra',
        tone: 'resolved',
        detail: `Pagó ${lowerFirst(formatOrderMoment(resolution.paidAt, now, tz))}`,
        hint: 'Pagó esta misma función en otra compra: no hay transferencia que confirmar.',
      }
    case 'reservation':
      return {
        label: 'Ya tiene reserva',
        tone: 'resolved',
        detail: 'Cargada a mano',
        hint: 'Tiene una reserva para esta función con el mismo WhatsApp: no hay nada que confirmar.',
      }
    case 'paid_other':
      return {
        label: 'Compró otra fecha',
        tone: 'resolved',
        detail: `${resolution.title} · ${formatShortDate(resolution.date)} ${formatTime(resolution.time)}`,
        hint: 'En el mismo rato pagó otra fecha de la misma película: no hay transferencia que confirmar.',
      }
  }
}

/** «Hoy 13:04» → «hoy 13:04»; «26/11 13:04» queda igual. */
function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1)
}

/**
 * Quién y cuándo marcó «Ya pagó» o «No pagó»: «Luz · ayer 23:10». Sin nombre (no se pudo leer o ya
 * no está en el equipo), solo cuándo.
 */
export function markDetail(
  order: { dismissed_at: string | null },
  by: string | null,
  now: Date = new Date(),
  tz: string = DEFAULT_TZ,
): string | null {
  if (!order.dismissed_at) return by ? `Marcó ${by}` : null
  const when = lowerFirst(formatOrderMoment(order.dismissed_at, now, tz))
  return by ? `Marcó ${by} · ${when}` : `Marcado ${when}`
}

/** Lo que llega de la base: un motivo que no conocemos no cuenta como marca. */
export function parseDismissReason(value: unknown): OrderDismissReason | null {
  return value === 'paid_elsewhere' || value === 'not_paid' ? value : null
}

/**
 * Lo que dice abajo de «Por confirmar»: qué hay y qué no está (y dónde está), para que nadie piense
 * que se perdió una compra: «No están las 50 que ya se resolvieron solas (…) ni las 3 marcadas».
 */
export function toConfirmNote(resolved: number, marked: number): string {
  const base = 'Son las compras sin pagar de funciones que vienen.'
  const parts: string[] = []
  if (resolved > 0) {
    parts.push(
      resolved === 1
        ? 'la que ya se resolvió sola (pagó en otra compra o tiene reserva)'
        : `las ${resolved} que ya se resolvieron solas (pagaron en otra compra o tienen reserva)`,
    )
  }
  if (marked > 0) {
    parts.push(
      marked === 1
        ? 'la marcada «Ya pagó» o «No pagó»'
        : `las ${marked} marcadas «Ya pagó» o «No pagó»`,
    )
  }
  if (parts.length === 0) return base
  return `${base} No están ${parts.join(' ni ')}: las ves en «Todas».`
}

// ──────────────────────────────────────────────
// La URL: ?ver=por-confirmar&q=…
// ──────────────────────────────────────────────

export type SalesView = 'all' | 'to_confirm'

export const TO_CONFIRM_PARAM = 'por-confirmar'

/** `?ver=por-confirmar` muestra solo las que hay que confirmar; cualquier otra cosa, todas. */
export function salesView(raw: string | string[] | undefined): SalesView {
  const value = Array.isArray(raw) ? raw[0] : raw
  return value === TO_CONFIRM_PARAM ? 'to_confirm' : 'all'
}

export const SALES_SEARCH_MAX = 60

/** Lo que se busca (`?q=`), limpio: `null` si no hay nada que buscar. */
export function salesSearch(raw: string | string[] | undefined): string | null {
  const value = (Array.isArray(raw) ? raw[0] : raw) ?? ''
  const text = value.replace(/\s+/g, ' ').trim().slice(0, SALES_SEARCH_MAX).trim()
  return text.length >= 2 ? text : null
}

/** El link de Ventas online con lo que se mira y lo que se busca (sin semana: eso es de «todas»). */
export function salesHref(
  tenantSlug: string,
  opts: { view?: SalesView; q?: string | null } = {},
): string {
  const params = new URLSearchParams()
  if (opts.view === 'to_confirm') params.set('ver', TO_CONFIRM_PARAM)
  if (opts.q) params.set('q', opts.q)
  const query = params.toString()
  return `/${tenantSlug}/ventas-online${query ? `?${query}` : ''}`
}
