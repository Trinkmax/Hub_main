import { describe, expect, it } from 'vitest'
import {
  addDays,
  canSendBirthdays,
  DEFAULT_SEND_HOUR,
  isQuietTime,
  nextSendingTime,
  SEND_HOURS,
  safeTimezone,
  sendHourOf,
} from '@/lib/flows/send-window'

/**
 * A qué hora salen los mensajes que manda el calendario. El proceso automático pasa cada 15 minutos, también de madrugada, y
 * los cumpleaños salían con la primera pasada del día (04/12/2026).
 */

const CORDOBA = 'America/Argentina/Cordoba'
/** Las HH:MM de Córdoba del 04/12/2026 (UTC−3). */
const at = (time: string) => new Date(`2026-12-04T${time}:00-03:00`)

describe('la hora que eligió el bar', () => {
  it('de 9 a 20, y a las 11 si no eligió o si vino cualquier cosa', () => {
    expect(SEND_HOURS).toEqual([9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20])
    expect(sendHourOf({ send_hour: 18 })).toBe(18)
    expect(sendHourOf({ send_hour: '9' })).toBe(9)
    for (const config of [
      {},
      null,
      undefined,
      { send_hour: 3 },
      { send_hour: 21 },
      { send_hour: 'x' },
    ]) {
      expect(sendHourOf(config)).toBe(DEFAULT_SEND_HOUR)
    }
  })
})

describe('canSendBirthdays', () => {
  it('desde la hora elegida y hasta las 21, en el reloj del bar', () => {
    const config = { send_hour: 11 }
    expect(canSendBirthdays(config, at('00:00'), CORDOBA)).toBe(false)
    expect(canSendBirthdays(config, at('10:59'), CORDOBA)).toBe(false)
    expect(canSendBirthdays(config, at('11:00'), CORDOBA)).toBe(true)
    // Si a las 11 el proceso no pasó, sale en la que sigue.
    expect(canSendBirthdays(config, at('16:45'), CORDOBA)).toBe(true)
    expect(canSendBirthdays(config, at('20:59'), CORDOBA)).toBe(true)
    expect(canSendBirthdays(config, at('21:00'), CORDOBA)).toBe(false)
    expect(canSendBirthdays(config, at('23:30'), CORDOBA)).toBe(false)
  })

  it('una automatización de antes, sin hora, sale a las 11 y no a la medianoche', () => {
    expect(canSendBirthdays({ type: 'birthday', offset_days: -15 }, at('00:00'), CORDOBA)).toBe(
      false,
    )
    expect(canSendBirthdays({ type: 'birthday', offset_days: -15 }, at('11:15'), CORDOBA)).toBe(
      true,
    )
  })

  it('cada bar con su reloj; uno mal cargado cae en el de Córdoba', () => {
    // Las 11 de Córdoba son las 8 en Ciudad de México.
    expect(canSendBirthdays({ send_hour: 11 }, at('11:00'), 'America/Mexico_City')).toBe(false)
    expect(safeTimezone('Marte/Olimpo')).toBe(CORDOBA)
    expect(safeTimezone(null)).toBe(CORDOBA)
    expect(canSendBirthdays({ send_hour: 11 }, at('11:00'), 'Marte/Olimpo')).toBe(true)
  })
})

describe('de noche no se molesta a nadie', () => {
  it('de 21 a 9', () => {
    expect(isQuietTime(at('08:59'), CORDOBA)).toBe(true)
    expect(isQuietTime(at('09:00'), CORDOBA)).toBe(false)
    expect(isQuietTime(at('20:59'), CORDOBA)).toBe(false)
    expect(isQuietTime(at('21:00'), CORDOBA)).toBe(true)
  })

  it('lo que quedó esperando sale a las 9: hoy si es de madrugada, mañana si ya es de noche', () => {
    expect(nextSendingTime(at('03:00'), CORDOBA)).toEqual(at('09:00'))
    expect(nextSendingTime(at('22:10'), CORDOBA)).toEqual(new Date('2026-12-05T09:00:00-03:00'))
    // El último día del año.
    expect(nextSendingTime(new Date('2026-12-31T23:00:00-03:00'), CORDOBA)).toEqual(
      new Date('2027-01-01T09:00:00-03:00'),
    )
  })

  it('sumar días no depende de la zona horaria', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29')
    expect(addDays('2027-02-28', 1)).toBe('2027-03-01')
    expect(addDays('2026-12-04', 30)).toBe('2027-01-03')
  })
})
