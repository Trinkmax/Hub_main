import { formatInTimeZone, fromZonedTime } from 'date-fns-tz'

/**
 * A qué hora salen los mensajes que manda el calendario: un cumpleaños, «hace rato que no venís».
 *
 * El proceso automático pasa cada 15 minutos, también a las 3 de la mañana, y hasta el 04/12/2026 los cumpleaños salían
 * con la primera pasada del día. Ahora tienen una hora de envío (la que elige el bar, 11 de fábrica) y un horario en el
 * que no se molesta a nadie: de 21 a 9. Siempre en el reloj del bar.
 *
 * Puro: lo usan el motor, el editor y las pruebas.
 */

export const BAR_TIMEZONE = 'America/Argentina/Cordoba'

/** Antes de las 9 no sale ninguno. */
export const FIRST_SEND_HOUR = 9
/** Desde las 21, tampoco. */
export const QUIET_HOUR = 21
/** La hora de siempre, si el bar no eligió otra. */
export const DEFAULT_SEND_HOUR = 11

/** Las horas que se pueden elegir: de 9 a 20. */
export const SEND_HOURS: readonly number[] = Array.from(
  { length: QUIET_HOUR - FIRST_SEND_HOUR },
  (_, index) => FIRST_SEND_HOUR + index,
)

/** Una zona horaria mal cargada no puede frenar los envíos (ni sacarlos de noche): cae en la de Córdoba. */
export function safeTimezone(timezone: string | null | undefined): string {
  if (!timezone) return BAR_TIMEZONE
  try {
    new Intl.DateTimeFormat('es-AR', { timeZone: timezone })
    return timezone
  } catch {
    return BAR_TIMEZONE
  }
}

function hourIn(now: Date, timezone: string | null | undefined): number {
  return Number(formatInTimeZone(now, safeTimezone(timezone), 'H'))
}

/** La hora que eligió el bar en el disparador. Las automatizaciones de antes no la tienen: salen a las 11. */
export function sendHourOf(triggerConfig: unknown): number {
  const raw = (triggerConfig as { send_hour?: unknown } | null | undefined)?.send_hour
  const hour = typeof raw === 'number' || typeof raw === 'string' ? Number(raw) : Number.NaN
  return SEND_HOURS.includes(hour) ? hour : DEFAULT_SEND_HOUR
}

/**
 * ¿Ya se puede avisar de los cumpleaños de hoy? Desde la hora elegida hasta las 21: si a las 11 el proceso no pasó, sale
 * en la pasada que sigue, pero nunca de noche.
 */
export function canSendBirthdays(
  triggerConfig: unknown,
  now: Date,
  timezone: string | null | undefined,
): boolean {
  const hour = hourIn(now, timezone)
  return hour >= sendHourOf(triggerConfig) && hour < QUIET_HOUR
}

/** De 21 a 9 no se manda nada que la persona no esté esperando. */
export function isQuietTime(now: Date, timezone: string | null | undefined): boolean {
  const hour = hourIn(now, timezone)
  return hour < FIRST_SEND_HOUR || hour >= QUIET_HOUR
}

/** Las próximas 9 de la mañana del bar: a esa hora sale lo que quedó esperando por la noche. */
export function nextSendingTime(now: Date, timezone: string | null | undefined): Date {
  const zone = safeTimezone(timezone)
  const at = (day: string) =>
    fromZonedTime(`${day}T${String(FIRST_SEND_HOUR).padStart(2, '0')}:00:00`, zone)
  const today = formatInTimeZone(now, zone, 'yyyy-MM-dd')
  const morning = at(today)
  return morning > now ? morning : at(addDays(today, 1))
}

/** `2026-12-31` + 1 → `2027-01-01`. Sin reloj: una fecha pelada no tiene zona horaria. */
export function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

/** «11 h» */
export function sendHourLabel(hour: number): string {
  return `${hour} h`
}
