import { describe, expect, it } from 'vitest'
import {
  type EngineState,
  engineState,
  patienceMinutes,
  planHold,
  sendBy,
  withEngineState,
} from '@/lib/flows/hold'

/**
 * Cuánto y cada cuánto se espera un mensaje que todavía no puede salir. Un aviso que llega tarde es peor que ninguno; uno que se
 * pierde porque nadie miró la cuenta de Meta, también.
 */

const HOUR = 60
const DAY = 24 * HOUR
const DUE = new Date('2026-12-04T14:00:00.000Z')
const minutesIn = (minutes: number) => new Date(DUE.getTime() + minutes * 60_000)

describe('patienceMinutes', () => {
  it.each([
    ['birthday', { offset_days: -60 }, 8 * DAY],
    ['birthday', { offset_days: -30 }, 4 * DAY],
    ['birthday', { offset_days: -7 }, DAY],
    ['birthday', { offset_days: -1 }, 12 * HOUR],
    ['birthday', { offset_days: 0 }, 12 * HOUR],
    ['birthday', {}, 12 * HOUR],
    ['customer_inactive', { days: 60 }, 2 * DAY],
    ['after_visit', {}, 12 * HOUR],
    ['tag_added', null, 12 * HOUR],
  ])('%s %o', (type, config, minutes) => {
    expect(patienceMinutes(type, config)).toBe(minutes)
  })
})

describe('sendBy: hasta cuándo sirve', () => {
  const until = (triggerType: string, triggerConfig: unknown, due: string, context = {}) =>
    sendBy({ triggerType, triggerConfig, context, due: new Date(due) })

  it('un saludo del mismo día nunca llega al siguiente: sale hasta las 21 y el otro día arranca a las 9', () => {
    const latest = until('birthday', { offset_days: 0 }, '2026-12-04T20:59:00-03:00')
    expect(latest.getTime()).toBeLessThan(new Date('2026-12-05T09:00:00-03:00').getTime())
  })

  it('el aviso de un evento, hasta que empieza', () => {
    const event = { scheduled_event_id: 'e1', event_at: '2026-12-05T00:00:00.000Z' }
    const config = { hours_before: 24 }
    // «En dos horas empieza», después de una espera.
    expect(until('event_starting', config, '2026-12-04T22:00:00Z', event)).toEqual(
      new Date(event.event_at),
    )
    // Con tiempo de sobra, lo de siempre.
    expect(until('event_starting', config, '2026-12-04T00:30:00Z', event)).toEqual(
      new Date('2026-12-04T12:30:00Z'),
    )
    // «¿Cómo la pasaron?», al otro día: ese es para después.
    expect(until('event_starting', config, '2026-12-05T14:00:00Z', event)).toEqual(
      new Date('2026-12-06T02:00:00Z'),
    )
  })

  it('sin la hora del evento, no más que las horas de anticipación', () => {
    for (const hours of [1, 2, 6, 24, 168]) {
      const limit = until('event_starting', { hours_before: hours }, DUE.toISOString())
      expect(limit.getTime()).toBeLessThanOrEqual(minutesIn(hours * HOUR).getTime())
    }
  })
})

describe('planHold', () => {
  const plan = (kind: 'later' | 'setup', state: EngineState, now = DUE) =>
    planHold({ state, kind, until: minutesIn(4 * DAY), now })

  it('lo que arregla el bar se prueba una vez por hora', () => {
    expect(plan('setup', { due: DUE.toISOString() }, minutesIn(90))).toEqual({
      over: false,
      note: true,
      state: { due: DUE.toISOString(), tries: 1, noted: true },
      nextRunAt: minutesIn(150).toISOString(),
    })
  })

  it('lo pasajero se prueba cada vez más espaciado, hasta media hora', () => {
    const minutes: number[] = []
    let state: EngineState = {}
    let now = DUE
    for (let step = 0; step < 8; step += 1) {
      const next = plan('later', state, now)
      if (next.over) break
      minutes.push((new Date(next.nextRunAt).getTime() - now.getTime()) / 60_000)
      expect(next.note).toBe(false)
      state = next.state
      now = new Date(next.nextRunAt)
    }
    expect(minutes).toEqual([2, 4, 8, 16, 30, 30, 30, 30])
  })

  it('en Registros queda una vez, aunque antes haya fallado por algo pasajero', () => {
    const first = plan('later', {})
    const second = plan('setup', first.over ? {} : first.state, minutesIn(5))
    const third = plan('setup', second.over ? {} : second.state, minutesIn(70))
    expect([first, second, third].map((step) => !step.over && step.note)).toEqual([
      false,
      true,
      false,
    ])
  })

  it('prueba una última vez antes del límite y ahí termina', () => {
    expect(plan('setup', { tries: 90 }, minutesIn(4 * DAY - 40))).toMatchObject({
      over: false,
      nextRunAt: minutesIn(4 * DAY - 5).toISOString(),
    })
    expect(plan('setup', { tries: 91 }, minutesIn(4 * DAY - 5))).toEqual({ over: true })
    expect(plan('setup', {}, minutesIn(5 * DAY))).toEqual({ over: true })
  })

  it('siempre termina: nada queda probando para siempre', () => {
    for (const kind of ['later', 'setup'] as const) {
      let state: EngineState = {}
      let now = DUE
      let steps = 0
      for (; steps < 500; steps += 1) {
        const next = plan(kind, state, now)
        if (next.over) break
        expect(new Date(next.nextRunAt).getTime()).toBeGreaterThan(now.getTime())
        state = next.state
        now = new Date(next.nextRunAt)
      }
      expect(steps).toBeLessThan(250)
    }
  })

  it('no se olvida de que lo estaba mandando', () => {
    expect(plan('setup', { sending: 'n1' })).toMatchObject({ state: { sending: 'n1' } })
  })
})

describe('lo que el motor anota en la ejecución', () => {
  it('va aparte: no toca el evento que la disparó', () => {
    const context = { scheduled_event_id: 'evento-1', event_at: '2026-12-05T00:00:00.000Z' }
    const state = { due: DUE.toISOString(), tries: 2, noted: true, sending: 'n1' }
    const marked = withEngineState(context, state)
    expect(marked).toMatchObject(context)
    expect(engineState(marked)).toEqual(state)
    expect(withEngineState(marked, null)).toEqual(context)
  })

  it('una ejecución de antes, o con cualquier cosa adentro, va normal', () => {
    for (const context of [
      null,
      undefined,
      {},
      [],
      'texto',
      { _motor: 'x' },
      { _motor: { due: 3 } },
    ]) {
      expect(engineState(context)).toEqual({})
    }
    expect(withEngineState(null, null)).toEqual({})
  })
})
