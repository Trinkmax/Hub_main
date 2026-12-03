import { describe, expect, it } from 'vitest'
import type { Weekday } from '@/lib/menu/availability'
import { msToNextPromoFlip, promoOpenAt, promoStatus, statusWords } from '@/lib/promos/schedule'

const TZ = 'America/Argentina/Cordoba'
const at = (text: string) => new Date(`${text}:00-03:00`)
const promo = (
  days: Weekday[],
  from: string | null = null,
  to: string | null = null,
  dates: { starts_on?: string; ends_on?: string } = {},
) => ({
  active: true,
  schedule: days.length === 0 && !from && !to ? null : { windows: [{ days, from, to }] },
  starts_on: dates.starts_on ?? null,
  ends_on: dates.ends_on ?? null,
})

describe('promoOpenAt — los días son de servicio (hasta las 5)', () => {
  // Los mismos casos que se ensayaron contra `private.promo_open_at`.
  it.each([
    [promo([2]), '2026-12-08T12:00', true],
    [promo([2]), '2026-12-09T02:30', true],
    [promo([2]), '2026-12-09T05:00', false],
    [promo([2]), '2026-12-08T04:59', false],
    [promo([5, 6], '20:00', '02:00'), '2026-12-05T01:59', true],
    [promo([5, 6], '20:00', '02:00'), '2026-12-05T02:00', false],
    [promo([5, 6], '20:00', '02:00'), '2026-12-06T01:30', true],
    [promo([5, 6], '20:00', '02:00'), '2026-12-07T01:30', false],
    [promo([], '19:00', '21:00'), '2026-12-07T18:59', false],
    [promo([], '19:00', '21:00'), '2026-12-07T20:59', true],
    [promo([4], '20:00', null), '2026-12-04T03:00', true],
    [promo([4], '20:00', null), '2026-12-03T19:00', false],
    [promo([]), '2026-12-03T19:00', true],
  ] as const)('%o a las %s → %s', (what, when, open) => {
    expect(promoOpenAt(what, at(when), TZ)).toBe(open)
  })

  it('las fechas también: «hasta el 3» incluye la madrugada del 4', () => {
    const dated = promo([], null, null, { starts_on: '2026-12-01', ends_on: '2026-12-03' })
    expect(promoOpenAt(dated, at('2026-12-04T04:00'), TZ)).toBe(true)
    expect(promoOpenAt(dated, at('2026-12-04T05:00'), TZ)).toBe(false)
    expect(promoOpenAt(dated, at('2026-12-01T04:00'), TZ)).toBe(false)
  })
})

describe('statusWords — qué dice la promo ahora', () => {
  it('corre, hasta cuándo', () => {
    expect(statusWords(promo([]), at('2026-12-03T21:00'), TZ)).toBe('Corre ahora')
    expect(statusWords(promo([], '19:00', '23:30'), at('2026-12-03T21:00'), TZ)).toBe(
      'Corre ahora, hasta las 23:30',
    )
    expect(statusWords(promo([4]), at('2026-12-03T21:00'), TZ)).toBe('Corre ahora, hasta el cierre')
    // De lunes a jueves: un martes no corta hoy; el jueves sí.
    expect(statusWords(promo([1, 2, 3, 4]), at('2026-12-01T21:00'), TZ)).toBe('Corre ahora')
    expect(statusWords(promo([1, 2, 3, 4]), at('2026-12-03T21:00'), TZ)).toBe(
      'Corre ahora, hasta el cierre',
    )
  })

  it('prendida y fuera de horario: cuándo vuelve', () => {
    expect(statusWords(promo([], '19:00', '23:00'), at('2026-12-03T17:00'), TZ)).toBe(
      'Vuelve hoy a las 19',
    )
    expect(statusWords(promo([], '19:00', '23:00'), at('2026-12-04T00:30'), TZ)).toBe(
      'Vuelve mañana a las 19',
    )
    expect(statusWords(promo([2]), at('2026-12-03T17:00'), TZ)).toBe('Vuelve el martes')
    expect(statusWords(promo([6], '20:00', '02:00'), at('2026-12-01T17:00'), TZ)).toBe(
      'Vuelve el sábado a las 20',
    )
  })

  it('apagada, por arrancar y terminada', () => {
    expect(statusWords({ ...promo([]), active: false }, at('2026-12-03T17:00'), TZ)).toBe('Apagada')
    expect(
      statusWords(promo([], null, null, { starts_on: '2026-12-05' }), at('2026-12-03T17:00'), TZ),
    ).toBe('Arranca el 5/12')
    expect(
      statusWords(promo([], null, null, { ends_on: '2026-11-30' }), at('2026-12-03T17:00'), TZ),
    ).toBe('Terminó el 30/11')
  })

  it('dice en cuánto hay que volver a mirar el reloj', () => {
    const now = at('2026-12-03T18:40').getTime()
    expect(msToNextPromoFlip([promo([]), promo([], '19:00', '21:00')], now, TZ)).toBe(20 * 60_000)
    expect(msToNextPromoFlip([promo([])], now, TZ)).toBeNull()
    expect(promoStatus(promo([], '19:00', '21:00'), now, TZ)).toEqual({
      kind: 'waiting',
      next: at('2026-12-03T19:00').getTime(),
    })
  })
})
