import { describe, expect, it, vi } from 'vitest'
import { MessagingDb } from './messaging-fake-db'

vi.mock('@/lib/jobs/queue', () => ({ enqueueJob: vi.fn() }))
vi.mock('@/lib/supabase/service', () => ({ createServiceClient: vi.fn() }))

const { evaluateTimeTriggers, pendingEventStarts } = await import('@/lib/flows/triggers')
const { enqueueJob } = await import('@/lib/jobs/queue')
const { createServiceClient } = await import('@/lib/supabase/service')

const EVENTO_A = '11111111-1111-1111-1111-111111111111'
const EVENTO_B = '22222222-2222-2222-2222-222222222222'

describe('se acerca un evento: una vez por cliente y por evento', () => {
  it('cada reserva lleva su evento, para que la base no lo repita', () => {
    expect(
      pendingEventStarts([{ customer_id: 'ana', scheduled_event_id: EVENTO_A }], new Set()),
    ).toEqual([{ customer_id: 'ana', context: { scheduled_event_id: EVENTO_A } }])
  })

  it('dos reservas de la misma persona en el mismo evento son un solo aviso', () => {
    const rows = [
      { customer_id: 'ana', scheduled_event_id: EVENTO_A },
      { customer_id: 'ana', scheduled_event_id: EVENTO_A },
    ]
    expect(pendingEventStarts(rows, new Set())).toHaveLength(1)
  })

  it('en dos eventos, dos avisos', () => {
    const rows = [
      { customer_id: 'ana', scheduled_event_id: EVENTO_A },
      { customer_id: 'ana', scheduled_event_id: EVENTO_B },
    ]
    expect(pendingEventStarts(rows, new Set())).toHaveLength(2)
  })

  it('a quien ya se le avisó de ese evento no se le vuelve a encolar', () => {
    const rows = [
      { customer_id: 'ana', scheduled_event_id: EVENTO_A },
      { customer_id: 'beto', scheduled_event_id: EVENTO_A },
    ]
    expect(pendingEventStarts(rows, new Set([`ana:${EVENTO_A}`]))).toEqual([
      { customer_id: 'beto', context: { scheduled_event_id: EVENTO_A } },
    ])
  })

  it('una reserva sin ficha no entra', () => {
    expect(
      pendingEventStarts([{ customer_id: null, scheduled_event_id: EVENTO_A }], new Set()),
    ).toEqual([])
  })
})

/**
 * Los cumpleaños salen a la hora que eligió el bar. El proceso pasa cada 15 minutos todo el día: antes de esa hora y de noche no
 * tiene que preguntar ni encolar nada.
 */
describe('cumpleaños: a la hora del bar', () => {
  const flow = (trigger_config: Record<string, unknown>) => ({
    id: 'flow-1',
    tenant_id: 'bar-1',
    trigger_type: 'birthday',
    active: true,
    trigger_config,
  })

  async function run(trigger_config: Record<string, unknown>, now: string) {
    const db = new MessagingDb({
      flows: [flow(trigger_config), { ...flow(trigger_config), id: 'flow-apagado', active: false }],
      tenants: [{ id: 'bar-1', timezone: 'America/Argentina/Cordoba' }],
    })
    db.rpcResult = (name) =>
      name === 'customers_for_birthday_flow'
        ? [{ customer_id: 'ana' }, { customer_id: 'beto' }]
        : []
    vi.mocked(createServiceClient).mockReturnValue(db.client() as never)
    vi.mocked(enqueueJob).mockClear()
    const result = await evaluateTimeTriggers(['birthday'], new Date(now))
    return {
      result,
      asked: db.rpcs.map((call) => call.args),
      jobs: vi.mocked(enqueueJob).mock.calls,
    }
  }

  it('a la hora elegida entran los de ese día, una vez cada uno y solo de las prendidas', async () => {
    const { result, asked, jobs } = await run(
      { type: 'birthday', offset_days: -30, send_hour: 11 },
      '2026-12-04T11:00:00-03:00',
    )
    expect(result).toEqual({ enqueued: 2 })
    expect(asked).toEqual([{ p_flow_id: 'flow-1' }])
    expect(jobs.map(([job]) => job.payload)).toEqual([
      { flow_id: 'flow-1', customer_id: 'ana' },
      { flow_id: 'flow-1', customer_id: 'beto' },
    ])
  })

  it.each([
    ['a la medianoche', '2026-12-04T00:00:00-03:00'],
    ['a la mañana temprano', '2026-12-04T10:45:00-03:00'],
    ['a la noche', '2026-12-04T21:00:00-03:00'],
  ])('%s no pregunta ni encola', async (_when, now) => {
    const { result, asked, jobs } = await run(
      { type: 'birthday', offset_days: -30, send_hour: 11 },
      now,
    )
    expect(result).toEqual({ enqueued: 0 })
    expect(asked).toEqual([])
    expect(jobs).toEqual([])
  })

  it('una de antes, sin hora guardada, sale a las 11', async () => {
    const config = { type: 'birthday', offset_days: -15 }
    expect((await run(config, '2026-12-04T10:45:00-03:00')).result.enqueued).toBe(0)
    expect((await run(config, '2026-12-04T11:00:00-03:00')).result.enqueued).toBe(2)
  })
})
