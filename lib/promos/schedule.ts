/**
 * Cuándo corre una promo — PURO y testeado (`tests/lib/promo-schedule.test.ts`).
 *
 * Los días son **de servicio**: empiezan a las 5 de la mañana, como en todo el salón. «Los martes» llega hasta las 5 del
 * miércoles y «de 20 a 2» del viernes incluye la madrugada del sábado. La base decide con la misma regla
 * (`private.promo_open_at`); acá se usa para mostrar qué corre ahora, hasta cuándo, y cuándo vuelve.
 */
import { formatInTimeZone } from 'date-fns-tz'
import { type AvailabilityWindow, dayName, localClock, type Weekday } from '@/lib/menu/availability'
import type { Promo } from './types'

const FIVE_AM = 5 * 60
const DAY = 24 * 60
const MINUTE_MS = 60_000
const SHIFT_MS = FIVE_AM * MINUTE_MS

type When = Pick<Promo, 'schedule' | 'starts_on' | 'ends_on'>

/** «HH:MM» → minutos desde las 5, cuando empieza el día de servicio. */
function sinceFive(time: string | null): number | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time ?? '')
  if (!match) return null
  return (Number(match[1]) * 60 + Number(match[2]) - FIVE_AM + DAY) % DAY
}

const startOf = (window: AvailabilityWindow): number => sinceFive(window.from) ?? 0
const endOf = (window: AvailabilityWindow): number => sinceFive(window.to) || DAY

/** El día de servicio de un instante y los minutos que pasaron desde las 5. */
function serviceClock(
  at: number,
  timeZone: string,
): { date: string; day: Weekday; minutes: number } {
  const shifted = at - SHIFT_MS
  const { day, minutes } = localClock(shifted, timeZone)
  return { date: formatInTimeZone(shifted, timeZone, 'yyyy-MM-dd'), day, minutes }
}

function windowOpen(window: AvailabilityWindow, day: Weekday, minutes: number): boolean {
  const on = (candidate: number) =>
    window.days.length === 0 || window.days.includes(candidate as Weekday)
  const from = startOf(window)
  const to = endOf(window)
  if (to > from) return on(day) && minutes >= from && minutes < to
  return (on(day) && minutes >= from) || (on((day + 6) % 7) && minutes < to)
}

/** ¿Corre en ese momento? Igual que la base. No mira si está prendida. */
export function promoOpenAt(promo: When, at: Date | number, timeZone: string): boolean {
  const { date, day, minutes } = serviceClock(+at, timeZone)
  if (promo.starts_on && date < promo.starts_on) return false
  if (promo.ends_on && date > promo.ends_on) return false
  const windows = promo.schedule?.windows ?? []
  return windows.length === 0 || windows.some((window) => windowOpen(window, day, minutes))
}

/**
 * El próximo momento en que cambia (abre o cierra), en milisegundos. `null` si en los próximos ocho días no cambia. Se
 * mira solo donde puede cambiar: los bordes de cada franja y el cambio de día de servicio.
 */
function nextFlip(promo: When, at: number, timeZone: string): number | null {
  const open = promoOpenAt(promo, at, timeZone)
  const { minutes } = serviceClock(at, timeZone)
  const dayStart = at - minutes * MINUTE_MS - (at % MINUTE_MS)
  const edges = new Set<number>([0])
  for (const window of promo.schedule?.windows ?? []) {
    edges.add(startOf(window))
    edges.add(endOf(window) % DAY)
  }
  const ordered = [...edges].sort((a, b) => a - b)
  for (let day = 0; day <= 8; day++) {
    for (const edge of ordered) {
      const when = dayStart + (day * DAY + edge) * MINUTE_MS
      if (when > at && promoOpenAt(promo, when, timeZone) !== open) return when
    }
  }
  return null
}

export type PromoStatus =
  /** Apagada a mano. */
  | { kind: 'off' }
  /** Ya pasó su última fecha. */
  | { kind: 'ended' }
  /** Todavía no llegó su primera fecha. */
  | { kind: 'upcoming' }
  /** Corre ahora. `until` = hasta cuándo, si corta en el día. */
  | { kind: 'running'; until: number | null }
  /** Prendida, fuera de su horario. `next` = cuándo vuelve. */
  | { kind: 'waiting'; next: number | null }

export function promoStatus(
  promo: When & Pick<Promo, 'active'>,
  at: Date | number,
  timeZone: string,
): PromoStatus {
  if (!promo.active) return { kind: 'off' }
  const now = +at
  const { date } = serviceClock(now, timeZone)
  if (promo.ends_on && date > promo.ends_on) return { kind: 'ended' }
  if (promo.starts_on && date < promo.starts_on) return { kind: 'upcoming' }
  const flip = nextFlip(promo, now, timeZone)
  return promoOpenAt(promo, now, timeZone)
    ? { kind: 'running', until: flip }
    : { kind: 'waiting', next: flip }
}

/** «19», «19:30»: la hora como se dice. */
export const hourOf = (at: number, timeZone: string): string => {
  const text = formatInTimeZone(at, timeZone, 'H:mm')
  return text.endsWith(':00') ? text.slice(0, -3) : text
}

/** ¿Son el mismo día de servicio (de las 5 a las 5)? */
export const sameServiceDay = (a: number, b: number, timeZone: string): boolean =>
  serviceClock(a, timeZone).date === serviceClock(b, timeZone).date

/** «5/12»: una fecha suelta («2026-12-05») como se dice. */
export function shortDate(iso: string): string {
  const [, month, day] = iso.split('-')
  return `${Number(day)}/${Number(month)}`
}

/** «Corre ahora, hasta las 23», «Vuelve hoy a las 19», «Vuelve el martes a las 20», «Arranca el 5/12». */
export function statusWords(
  promo: When & Pick<Promo, 'active'>,
  at: Date | number,
  timeZone: string,
): string {
  const status = promoStatus(promo, at, timeZone)
  const today = serviceClock(+at, timeZone).date
  switch (status.kind) {
    case 'off':
      return 'Apagada'
    case 'ended':
      return `Terminó el ${shortDate(promo.ends_on ?? today)}`
    case 'upcoming':
      return `Arranca el ${shortDate(promo.starts_on ?? today)}`
    case 'running': {
      // «De lunes a jueves», un lunes: mañana sigue, no corta hoy.
      if (status.until === null || !sameServiceDay(status.until - 1, +at, timeZone)) {
        return 'Corre ahora'
      }
      // Corta a las 5 de la mañana: es el fin de la noche, no un horario.
      if (serviceClock(status.until, timeZone).minutes === 0) return 'Corre ahora, hasta el cierre'
      return `Corre ahora, hasta las ${hourOf(status.until, timeZone)}`
    }
    case 'waiting': {
      if (status.next === null) return 'Fuera de horario'
      const when = serviceClock(status.next, timeZone)
      const hour = when.minutes === 0 ? '' : ` a las ${hourOf(status.next, timeZone)}`
      if (when.date === today) return `Vuelve hoy${hour}`
      const tomorrow = serviceClock(+at + DAY * MINUTE_MS, timeZone).date
      return when.date === tomorrow
        ? `Vuelve mañana${hour}`
        : `Vuelve el ${dayName(when.day).replace(/s$/, (s) => (when.day === 0 || when.day === 6 ? '' : s))}${hour}`
    }
  }
}

/** Cuánto falta para que cambie alguna (para volver a mirar el reloj justo ahí). `null` = ninguna cambia pronto. */
export function msToNextPromoFlip(
  promos: ReadonlyArray<When>,
  at: number,
  timeZone: string,
): number | null {
  let best: number | null = null
  for (const promo of promos) {
    const flip = nextFlip(promo, at, timeZone)
    if (flip !== null && (best === null || flip - at < best)) best = flip - at
  }
  return best
}
