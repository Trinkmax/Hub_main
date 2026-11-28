/**
 * Palabras de «En vivo» que usan varias piezas de la pantalla. Puras: sin reloj ni zona horaria más
 * que la que se les pasa.
 */

/** «sábado 28 de noviembre». Un día `AAAA-MM-DD` no tiene hora: se lee en UTC para no correrlo. */
export function dayWords(day: string): string {
  const date = new Date(`${day}T12:00:00.000Z`)
  if (Number.isNaN(date.getTime())) return day
  // `Intl` pone una coma después del día de la semana («sábado, 28 de noviembre»): se dice sin ella.
  return new Intl.DateTimeFormat('es-AR', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  })
    .format(date)
    .replace(',', '')
}

/** «el sábado 21»: para comparar con la semana anterior. */
export function weekdayWords(day: string): string {
  const date = new Date(`${day}T12:00:00.000Z`)
  if (Number.isNaN(date.getTime())) return day
  const weekday = new Intl.DateTimeFormat('es-AR', { weekday: 'long', timeZone: 'UTC' }).format(
    date,
  )
  return `el ${weekday} ${date.getUTCDate()}`
}

export const capital = (text: string) => text.charAt(0).toLocaleUpperCase('es') + text.slice(1)

export const count = (n: number, one: string, many: string) =>
  n === 1 ? `1 ${one}` : `${n.toLocaleString('es-AR')} ${many}`

/** «2 h 10 min», «35 min», «recién». */
export function durationWords(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000))
  if (minutes < 1) return 'recién'
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`
}

/** Lo mismo, corto, para una ficha chica: «2 h 30», «35 min». */
export function durationShort(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000))
  if (minutes < 60) return minutes < 1 ? 'recién' : `${minutes} min`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest === 0 ? `${hours} h` : `${hours} h ${String(rest).padStart(2, '0')}`
}

/** «hace 4 s», «hace 2 min», «hace 1 h». */
export function agoWords(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000))
  if (seconds < 5) return 'recién'
  if (seconds < 60) return `hace ${seconds} s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `hace ${minutes} min`
  return `hace ${Math.floor(minutes / 60)} h`
}
