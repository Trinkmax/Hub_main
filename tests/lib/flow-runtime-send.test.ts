import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MessagingDb, type Row } from './messaging-fake-db'

/**
 * El paso «mandar mensaje» de una automatización, de punta a punta contra una base de mentira: qué datos viajan a Meta, a quién
 * no se le manda, qué pasa si algo falla y que nunca le llegue dos veces a la misma persona.
 */

const state = vi.hoisted(() => ({ db: null as unknown as { client: () => unknown } }))

vi.mock('@/lib/supabase/service', () => ({ createServiceClient: () => state.db.client() }))
vi.mock('@/lib/meta/whatsapp', () => ({ sendTemplate: vi.fn() }))
vi.mock('@/lib/meta/conversations', () => ({ findOrCreateConversation: vi.fn() }))

import { engineState } from '@/lib/flows/hold'
import {
  dueExecutions,
  FatalFlowError,
  markFailed,
  RecoverableFlowError,
  tickFlowExecution,
} from '@/lib/flows/runtime'
import { findOrCreateConversation } from '@/lib/meta/conversations'
import { MetaApiError, MissingMessageIdError } from '@/lib/meta/errors'
import { sendTemplate } from '@/lib/meta/whatsapp'

const BAR = 'bar-1'
const ANA = 'cliente-ana'
const send = vi.mocked(sendTemplate)

/** Viernes 04/12/2026, 11:15 en Córdoba. */
const MORNING = new Date('2026-12-04T11:15:00-03:00')

let db: MessagingDb

function seed(
  template: Partial<Row> = {},
  overrides: {
    customer?: Row
    flow?: Row
    variables?: string[]
    execution?: Row
    channel?: Row
  } = {},
) {
  db = new MessagingDb({
    tenants: [{ id: BAR, timezone: 'America/Argentina/Cordoba' }],
    flows: [
      {
        id: 'flow-1',
        tenant_id: BAR,
        active: true,
        trigger_type: 'birthday',
        trigger_config: { type: 'birthday', offset_days: -30, send_hour: 11 },
        ...overrides.flow,
      },
    ],
    flow_nodes: [
      { id: 'n-disparador', flow_id: 'flow-1', kind: 'trigger', config: {} },
      {
        id: 'n-mensaje',
        flow_id: 'flow-1',
        kind: 'send_template',
        config: {
          channel_id: 'c0000000-0000-4000-8000-000000000001',
          template_id: 'd0000000-0000-4000-8000-000000000001',
          variables: overrides.variables ?? [],
        },
      },
    ],
    flow_edges: [
      {
        flow_id: 'flow-1',
        source_node_id: 'n-disparador',
        target_node_id: 'n-mensaje',
        source_handle: null,
      },
    ],
    flow_executions: [
      {
        id: 'ejecucion-1',
        tenant_id: BAR,
        flow_id: 'flow-1',
        customer_id: ANA,
        status: 'running',
        current_step: 0,
        current_node_id: null,
        started_at: '2026-12-04T14:00:00.000Z',
        next_run_at: '2026-12-04T14:00:00.000Z',
        error: null,
        context: {},
        ...overrides.execution,
      },
    ],
    flow_execution_events: [],
    customers: [
      {
        id: ANA,
        tenant_id: BAR,
        phone: '+5493510000000',
        first_name: 'Ana',
        last_name: 'Gómez',
        birthdate: '1990-01-03',
        points_balance: 120,
        opt_in_marketing: true,
        is_blocked: false,
        deleted_at: null,
        last_visit_at: null,
        ...overrides.customer,
      },
    ],
    channels: [
      {
        id: 'c0000000-0000-4000-8000-000000000001',
        tenant_id: BAR,
        type: 'whatsapp',
        status: 'connected',
        encrypted_access_token: 'enc',
        ...overrides.channel,
      },
    ],
    message_templates: [
      {
        id: 'd0000000-0000-4000-8000-000000000001',
        tenant_id: BAR,
        name: 'cumple_antes',
        language: 'es_AR',
        category: 'MARKETING',
        status: 'approved',
        components: [{ type: 'BODY', text: '¡Hola {{1}}! En un mes cumplís años.' }],
        variable_hints: { '1': 'first_name' },
        ...template,
      },
    ],
    messages: [],
  })
  state.db = db
}

const execution = () => db.rows('flow_executions')[0] as Row
const events = () => db.rows('flow_execution_events')
const sentEvent = () => events().find((event) => event.action_type === 'send_template')
const tick = () => tickFlowExecution('ejecucion-1')
const at = (minutes: number) => new Date(MORNING.getTime() + minutes * 60_000)

/** Lo que hace el proceso automático cada minuto (`lib/cron/dispatch.ts`), hasta la hora que se diga. */
async function runUntil(until: Date, stepMinutes = 1) {
  for (let now = Date.now(); now <= until.getTime(); now += stepMinutes * 60_000) {
    vi.setSystemTime(now)
    if (execution().status !== 'running') return
    for (const id of await dueExecutions(100)) {
      try {
        await tickFlowExecution(id)
      } catch (error) {
        if (error instanceof FatalFlowError) await markFailed(id, error.message)
        else execution().next_run_at = new Date(now + 30_000).toISOString()
      }
    }
  }
}

/** Le suma un paso después del mensaje. */
function thenWait(minutes: number) {
  db.rows('flow_nodes').push({
    id: 'n-espera',
    flow_id: 'flow-1',
    kind: 'wait',
    config: { minutes },
  })
  db.rows('flow_edges').push({
    flow_id: 'flow-1',
    source_node_id: 'n-mensaje',
    target_node_id: 'n-espera',
    source_handle: null,
  })
}

/** El mismo bar, con la ejecución arrancada a esa hora. */
const startedAt = (iso: string, rest: Row = {}) => ({
  started_at: new Date(iso).toISOString(),
  next_run_at: new Date(iso).toISOString(),
  ...rest,
})

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(MORNING)
  vi.clearAllMocks()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  send.mockResolvedValue({ meta_message_id: 'wamid.1' })
  vi.mocked(findOrCreateConversation).mockResolvedValue('conversacion-1')
  seed()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('los datos que viajan son los de la plantilla, ni uno más', () => {
  const values = () => send.mock.calls[0]?.[4]

  it('una sin huecos va sin datos (antes iba el nombre y Meta la rechazaba)', async () => {
    seed({
      name: 'test_difusiones',
      components: [{ type: 'BODY', text: 'TEST DIFUSIONES 1' }],
      variable_hints: {},
    })
    await tick()
    expect(send).toHaveBeenCalledTimes(1)
    expect(values()).toEqual([])
    expect(execution().status).toBe('completed')
  })

  it('con uno, el nombre', async () => {
    await tick()
    expect(values()).toEqual(['Ana'])
    expect(db.written('messages')[0]).toMatchObject({
      content: '[template:cumple_antes] Ana',
      meta_message_id: 'wamid.1',
      flow_execution_id: 'ejecucion-1',
    })
  })

  it('con varios, cada uno en su lugar', async () => {
    seed(
      {
        components: [{ type: 'BODY', text: '{{1}}, el {{2}} es tu cumple: te esperamos {{3}}' }],
        variable_hints: { '1': 'full_name', '2': 'birthdate', '3': 'custom' },
      },
      { variables: ['', '', 'con una torta'] },
    )
    await tick()
    expect(values()).toEqual(['Ana Gómez', '03/01', 'con una torta'])
  })

  it('si a la persona le falta un dato no se le manda a medias y queda dicho por qué', async () => {
    seed(
      {
        components: [{ type: 'BODY', text: '¡Hola {{1}}! Tu cumple es el {{2}}' }],
        variable_hints: { '2': 'birthdate' },
      },
      { customer: { birthdate: null } },
    )
    await tick()
    expect(send).not.toHaveBeenCalled()
    expect(sentEvent()).toMatchObject({
      status: 'skipped',
      detail: { skip_reason: 'missing_data' },
    })
    expect(execution().status).toBe('completed')
  })

  it('si falta lo que escribe el bar, esperan todas: no es de la persona', async () => {
    seed({
      components: [{ type: 'BODY', text: '¡Hola {{1}}! Vení {{2}}' }],
      variable_hints: { '2': 'custom' },
    })
    await tick()
    expect(send).not.toHaveBeenCalled()
    expect(execution()).toMatchObject({
      status: 'running',
      error: expect.stringContaining('le falta el texto que va en {{2}}'),
    })
  })

  it('una que lleva una foto arriba espera con el motivo, sin gastar un pedido a Meta', async () => {
    seed({
      components: [
        { type: 'HEADER', format: 'IMAGE' },
        { type: 'BODY', text: 'Hola' },
      ],
    })
    await tick()
    expect(execution().error).toMatch(/foto, un video o un archivo/)
    expect(send).not.toHaveBeenCalled()
  })
})

describe('a quién no se le manda', () => {
  it.each([
    ['no aceptó promos', { opt_in_marketing: false }, 'no_opt_in'],
    ['pidió que no la contacten', { is_blocked: true }, 'blocked'],
    ['borraron su ficha', { deleted_at: '2026-12-01T00:00:00Z' }, 'deleted'],
  ])('%s', async (_case, customer, reason) => {
    seed({}, { customer })
    await tick()
    expect(send).not.toHaveBeenCalled()
    expect(sentEvent()).toMatchObject({ status: 'skipped', detail: { skip_reason: reason } })
  })

  it('una plantilla de otro bar no existe para este', async () => {
    seed({ tenant_id: 'otro-bar' })
    await tick()
    expect(execution().error).toContain('ya no está')
    expect(send).not.toHaveBeenCalled()
  })
})

describe('nunca dos veces', () => {
  it('si el proceso se cortó después de mandarlo, sigue sin repetirlo', async () => {
    seed({}, { execution: { current_node_id: 'n-mensaje' } })
    db.rows('flow_execution_events').push({
      id: 'e1',
      execution_id: 'ejecucion-1',
      // Editaron la automatización en el medio: sus nodos se crearon de nuevo y el registro perdió el suyo.
      node_id: null,
      action_type: 'send_template',
      status: 'executed',
      detail: { step: 'n-mensaje' },
    })
    await tick()
    expect(send).not.toHaveBeenCalled()
    expect(execution().status).toBe('completed')
    expect(events().filter((event) => event.action_type === 'send_template')).toHaveLength(1)
  })

  it('si el proceso se murió esperando a Meta, no se manda de nuevo y queda dicho', async () => {
    send.mockImplementation(() => new Promise(() => {}))
    void tick()
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    expect(engineState(execution().context).sending).toBe('n-mensaje')

    // Dos minutos después le vuelve a tocar.
    vi.setSystemTime(at(3))
    await tick()
    expect(send).toHaveBeenCalledTimes(1)
    expect(sentEvent()).toMatchObject({
      status: 'error',
      error: expect.stringContaining('puede que le haya llegado'),
    })
    expect(execution().status).toBe('completed')
  })

  it.each([
    ['tarda más de la cuenta', Object.assign(new Error('timeout'), { name: 'TimeoutError' })],
    [
      'corta la conexión después de recibirlo',
      Object.assign(new TypeError('fetch failed'), { cause: { code: 'UND_ERR_SOCKET' } }),
    ],
    ['dice que sí sin decir cuál es', new MissingMessageIdError()],
    ['se cansó el intermediario', new MetaApiError(504, { message: 'Gateway Timeout' })],
    ['devuelve una página de error', new MetaApiError(500, { message: '<!DOCTYPE html>' })],
    ['se corta en el camino', new MetaApiError(502, { message: '<html>Bad Gateway</html>' })],
  ])('si Meta %s, puede haber salido: no se repite', async (_case, error) => {
    send.mockRejectedValue(error)
    await runUntil(at(24 * 60))
    expect(send).toHaveBeenCalledTimes(1)
    expect(sentEvent()).toMatchObject({ status: 'error' })
    expect(execution().status).toBe('completed')
  })

  it('a Meta se la espera menos de lo que dura la reserva de la ejecución', async () => {
    await tick()
    expect(send.mock.calls[0]?.[5]?.timeoutMs).toBeLessThan(2 * 60_000)
  })

  it('si salió pero no se pudo guardar en la bandeja, no vuelve a salir', async () => {
    vi.mocked(findOrCreateConversation).mockRejectedValue(new Error('base caída'))
    await tick()
    expect(send).toHaveBeenCalledTimes(1)
    expect(execution().status).toBe('completed')
    expect(sentEvent()).toMatchObject({ status: 'executed' })
  })

  it('si salió pero la base no deja avanzar, al volver avanza sin mandarlo otra vez', async () => {
    thenWait(10_080)
    send.mockImplementation(async () => {
      db.failingWrites.add('flow_executions')
      return { meta_message_id: 'wamid.1' }
    })
    await expect(tick()).rejects.toBeInstanceOf(RecoverableFlowError)
    db.failingWrites.clear()
    vi.setSystemTime(at(3))
    await tick()
    expect(send).toHaveBeenCalledTimes(1)
    expect(execution().current_node_id).toBe('n-espera')
    expect(engineState(execution().context)).toEqual({ due: at(3).toISOString() })
  })

  it('se murió mandando, la pausaron y la prendieron: sigue sabiendo que pudo haber salido', async () => {
    send.mockImplementation(() => new Promise(() => {}))
    void tick()
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    const flow = db.rows('flows')[0] as Row
    flow.active = false
    await runUntil(at(90))
    flow.active = true
    send.mockResolvedValue({ meta_message_id: 'wamid.2' })
    await runUntil(at(180))
    expect(send).toHaveBeenCalledTimes(1)
    expect(execution().status).toBe('completed')
  })

  it('si algo nuestro falla después de que salió, tampoco se repite', async () => {
    thenWait(60)
    // La base anda, pero el paso que sigue ya no se puede leer: cualquier tropiezo que no esté previsto.
    const [, , wait] = db.rows('flow_nodes')
    send.mockImplementation(async () => {
      Object.defineProperty(wait as Row, 'id', {
        get: () => {
          throw new Error('algo raro')
        },
      })
      return { meta_message_id: 'wamid.1' }
    })
    await tick().catch(() => {})
    Object.defineProperty(wait as Row, 'id', { value: 'n-espera', writable: true })
    await runUntil(at(120))
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('si justo la están guardando, queda anotado que salió y no se repite', async () => {
    send.mockImplementation(async () => {
      // Se borraron los pasos para crearlos de nuevo: el registro no puede apuntar al suyo.
      db.missingReferences.add('node_id')
      return { meta_message_id: 'wamid.1' }
    })
    await tick()
    db.missingReferences.clear()
    expect(sentEvent()).toMatchObject({
      status: 'executed',
      node_id: null,
      detail: { step: 'n-mensaje' },
    })
    // Al terminar de guardar, su lugar vuelve a ser el del mensaje.
    Object.assign(execution(), {
      status: 'running',
      current_node_id: 'n-mensaje',
      context: {},
      next_run_at: at(1).toISOString(),
    })
    await runUntil(at(30))
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('dos pasadas a la vez: la segunda no encuentra nada para hacer', async () => {
    await Promise.all([tick(), tick()])
    expect(send).toHaveBeenCalledTimes(1)
  })
})

describe('una lectura que falla no es un dato que falta', () => {
  it.each([
    'flows',
    'tenants',
    'flow_nodes',
    'flow_edges',
    'customers',
    'message_templates',
  ])('%s: se prueba de nuevo desde el mismo lugar', async (table) => {
    db.failingReads.set(table, 1)
    await expect(tick()).rejects.toBeInstanceOf(RecoverableFlowError)
    expect(send).not.toHaveBeenCalled()
    expect(execution().status).toBe('running')
    vi.setSystemTime(at(3))
    await tick()
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('sin saber si ya salió, no sale', async () => {
    seed({}, { execution: { current_node_id: 'n-mensaje' } })
    db.rows('flow_execution_events').push({
      id: 'e1',
      execution_id: 'ejecucion-1',
      action_type: 'send_template',
      status: 'executed',
      detail: { step: 'n-mensaje' },
    })
    db.failingReads.set('flow_execution_events', 1)
    await expect(tick()).rejects.toBeInstanceOf(RecoverableFlowError)
    expect(send).not.toHaveBeenCalled()
  })

  it('de noche y sin poder leer la automatización, tampoco', async () => {
    vi.setSystemTime(new Date('2026-12-04T22:30:00-03:00'))
    db.failingReads.set('flows', 1)
    await expect(tick()).rejects.toBeInstanceOf(RecoverableFlowError)
    expect(send).not.toHaveBeenCalled()
  })
})

describe('cuando Meta dice que no', () => {
  it.each([
    [131026, 'puede no tener WhatsApp'],
    [131050, 'no recibir promos'],
    [130403, 'bloqueó al bar'],
  ])('%s es de esa persona: se corta ahí, con el motivo en palabras', async (code, words) => {
    send.mockRejectedValue(new MetaApiError(400, { code, message: 'x' }))
    const error = await tick().catch((reason: unknown) => reason)
    expect(error).toBeInstanceOf(FatalFlowError)
    expect((error as FatalFlowError).recoverable).toBe(false)
    expect((error as Error).message).toContain(words)
  })

  it.each([
    ['se venció la conexión', new MetaApiError(401, { code: 190, message: 'Expired' })],
    ['falta el medio de pago', new MetaApiError(400, { code: 131042, message: 'Payment' })],
    ['pausaron la plantilla', new MetaApiError(400, { code: 132015, message: 'Paused' })],
    ['no está aprobado el nombre', new MetaApiError(400, { code: 131037, message: 'Name' })],
    ['un código que no conocemos', new MetaApiError(400, { code: 999_999, message: 'Nuevo' })],
  ])('%s: le pasa a todas, así que espera y sale cuando se arregla', async (_case, failure) => {
    send.mockRejectedValue(failure)
    await runUntil(at(3 * 60))
    expect(execution()).toMatchObject({ status: 'running', error: expect.any(String) })
    // Una vez por hora, no una por minuto.
    expect(send.mock.calls.length).toBeLessThanOrEqual(4)
    const held = events().filter((event) => event.action_label === 'Frenado: todavía no sale')
    expect(held).toHaveLength(1)
    expect(held[0]).toMatchObject({ status: 'waiting', error: execution().error })

    send.mockResolvedValue({ meta_message_id: 'wamid.2' })
    await runUntil(at(5 * 60))
    expect(execution()).toMatchObject({ status: 'completed', error: null })
    expect(events().filter((event) => event.status === 'executed')).not.toHaveLength(0)
    expect(db.written('messages')).toHaveLength(1)
  })

  it('el de un mes antes espera cuatro días; después se corta y dice por qué', async () => {
    send.mockRejectedValue(new MetaApiError(400, { code: 131042, message: 'Payment' }))
    await runUntil(at(3.9 * 24 * 60), 5)
    expect(execution().status).toBe('running')
    await runUntil(at(4.5 * 24 * 60), 5)
    expect(execution()).toMatchObject({
      status: 'failed',
      error: expect.stringMatching(/^No salió a tiempo\. Falta el medio de pago/),
    })
  })

  it.each([
    9, 11, 14, 17, 20,
  ])('el saludo del mismo día, con hora de las %i, no llega al día siguiente', async (hour) => {
    const start = new Date(`2026-12-04T${String(hour).padStart(2, '0')}:00:00-03:00`)
    seed(
      {},
      {
        flow: { trigger_config: { type: 'birthday', offset_days: 0, send_hour: hour } },
        execution: startedAt(start.toISOString()),
      },
    )
    send.mockRejectedValue(new MetaApiError(400, { code: 131042, message: 'Payment' }))
    vi.setSystemTime(start)
    // La conexión vuelve a las 22.
    await runUntil(new Date('2026-12-04T22:00:00-03:00'))
    send.mockClear()
    send.mockResolvedValue({ meta_message_id: 'wamid.2' })
    await runUntil(new Date('2026-12-05T14:00:00-03:00'))
    expect(send).not.toHaveBeenCalled()
    expect(execution()).toMatchObject({
      status: 'failed',
      error: expect.stringMatching(/^No salió a tiempo\./),
    })
  })

  it('lo que nunca falló pero llega tarde tampoco sale: el proceso automático estuvo parado', async () => {
    const event = {
      scheduled_event_id: 'evento-1',
      event_at: new Date('2026-12-04T21:00:00-03:00').toISOString(),
    }
    const reminder = () =>
      seed(
        { category: 'UTILITY' },
        {
          flow: { trigger_type: 'event_starting', trigger_config: { hours_before: 2 } },
          execution: startedAt('2026-12-04T19:00:00-03:00', { context: event }),
        },
      )
    reminder()
    vi.setSystemTime(new Date('2026-12-04T22:30:00-03:00'))
    await runUntil(new Date('2026-12-04T23:30:00-03:00'))
    expect(send).not.toHaveBeenCalled()
    expect(execution()).toMatchObject({ status: 'failed', error: 'No salió a tiempo.' })

    // Con media hora de atraso todavía sirve.
    reminder()
    vi.setSystemTime(new Date('2026-12-04T19:30:00-03:00'))
    await runUntil(new Date('2026-12-04T19:40:00-03:00'))
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('el aviso de una función de las 23 que se atrasó media hora sale esa noche, no a la mañana', async () => {
    seed(
      { category: 'UTILITY' },
      {
        flow: { trigger_type: 'event_starting', trigger_config: { hours_before: 2 } },
        execution: startedAt('2026-12-04T21:00:00-03:00', {
          context: { event_at: new Date('2026-12-04T23:00:00-03:00').toISOString() },
        }),
      },
    )
    vi.setSystemTime(new Date('2026-12-04T21:30:00-03:00'))
    await tick()
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('con Meta caída prueba de nuevo más tarde, cada vez más espaciado, y sin llenar Registros', async () => {
    send.mockRejectedValue(new MetaApiError(503, { message: 'Service unavailable' }))
    await tick()
    expect(execution()).toMatchObject({ status: 'running', next_run_at: at(2).toISOString() })
    vi.setSystemTime(at(3))
    await tick()
    expect(execution().next_run_at).toBe(at(3 + 4).toISOString())
    expect(events()).toHaveLength(0)

    // Se arregló: sale, y la cuenta vuelve a cero.
    send.mockResolvedValue({ meta_message_id: 'wamid.2' })
    vi.setSystemTime(at(10))
    await tick()
    expect(execution()).toMatchObject({ status: 'completed', error: null })
  })

  it('sin conexión con Meta el mensaje no salió: se prueba de nuevo', async () => {
    send.mockRejectedValueOnce(
      Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }),
    )
    await runUntil(at(5))
    expect(send).toHaveBeenCalledTimes(2)
    expect(execution().status).toBe('completed')
  })

  it.each([
    ['desconectado', { status: 'disconnected', encrypted_access_token: null }],
    ['sin la clave', { encrypted_access_token: null }],
  ])('con WhatsApp %s lo dice y espera, sin llamar a Meta', async (_case, channel) => {
    seed({}, { channel })
    await tick()
    expect(send).not.toHaveBeenCalled()
    expect(execution()).toMatchObject({
      status: 'running',
      error: expect.stringContaining('WhatsApp no está conectado'),
    })
  })

  it.each([
    ['pending', 'Meta todavía está revisando «Cumple antes»'],
    ['rejected', 'Meta no aprobó «Cumple antes»'],
    ['disabled', 'WhatsApp pausó «Cumple antes»'],
  ])('con la plantilla %s espera a que se pueda usar', async (status, words) => {
    seed({ status })
    await tick()
    expect(send).not.toHaveBeenCalled()
    expect(execution().error).toContain(words)
    ;(db.rows('message_templates')[0] as Row).status = 'approved'
    await runUntil(at(90))
    expect(send).toHaveBeenCalledTimes(1)
  })
})

describe('en pausa no sale nada', () => {
  it('tampoco para quien ya estaba adentro; si la vuelven a prender, sigue enseguida', async () => {
    const flow = db.rows('flows')[0] as Row
    flow.active = false
    await runUntil(at(60))
    expect(send).not.toHaveBeenCalled()
    expect(execution().status).toBe('running')
    flow.active = true
    await runUntil(at(63))
    expect(send).toHaveBeenCalledTimes(1)
    expect(execution().status).toBe('completed')
  })

  it('las que están en pausa no le sacan el turno a las demás', async () => {
    const [flow] = db.rows('flows')
    db.rows('flows').push({ ...flow, id: 'flow-pausada', active: false })
    for (let n = 0; n < 150; n += 1) {
      db.rows('flow_executions').push({
        ...execution(),
        id: `pausada-${n}`,
        flow_id: 'flow-pausada',
        next_run_at: '2026-11-01T00:00:00.000Z',
      })
    }
    expect(await dueExecutions(100)).toEqual(['ejecucion-1'])
  })

  it('si queda en pausa mucho tiempo, no le llega un mensaje viejo', async () => {
    const flow = db.rows('flows')[0] as Row
    flow.active = false
    await runUntil(at(5 * 24 * 60), 5)
    flow.active = true
    await runUntil(at(6 * 24 * 60), 5)
    expect(send).not.toHaveBeenCalled()
    expect(execution().status).toBe('failed')
  })
})

describe('un paso a medio armar', () => {
  it('sin nada unido al disparador no dice «Terminó»: espera, y sale cuando lo arreglan', async () => {
    const edges = db.rows('flow_edges').splice(0)
    await runUntil(at(10))
    expect(execution()).toMatchObject({
      status: 'running',
      error: 'No tiene ningún paso unido al disparador. Se arregla en el editor.',
    })
    expect(events().map((event) => event.action_label)).toEqual(['Frenado: todavía no sale'])
    db.rows('flow_edges').push(...edges)
    await runUntil(at(90))
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('a quien le toca justo mientras la guardan, le sale a los dos minutos', async () => {
    const nodes = db.rows('flow_nodes').splice(0)
    await tick()
    expect(execution()).toMatchObject({ status: 'running', next_run_at: at(2).toISOString() })
    db.rows('flow_nodes').push(...nodes)
    await runUntil(at(5))
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('espera con el motivo y, completado, sale: ni se repite para siempre ni se pierde', async () => {
    const node = db.rows('flow_nodes')[1] as Row
    const complete = node.config
    node.config = { channel_id: '', template_id: '', variables: [] }
    await runUntil(at(3 * 60))
    expect(execution()).toMatchObject({
      status: 'running',
      error: 'Al paso «Mandar mensaje» le falta completar algo. Se arregla en el editor.',
    })
    expect(events()).toHaveLength(1)
    node.config = complete
    await runUntil(at(5 * 60))
    expect(send).toHaveBeenCalledTimes(1)
  })
})

describe('de noche', () => {
  const NIGHT = new Date('2026-12-04T21:30:00-03:00')

  it('lo que estuvo frenado ya no sale cuando toca: a las 3 de la mañana espera hasta las 9', async () => {
    const thanks = () =>
      seed(
        {},
        {
          flow: { trigger_type: 'after_visit', trigger_config: {} },
          execution: startedAt('2026-12-04T23:40:00-03:00'),
        },
      )
    thanks()
    vi.setSystemTime(new Date('2026-12-04T23:40:00-03:00'))
    send.mockRejectedValue(new MetaApiError(401, { code: 190, message: 'Expired' }))
    await runUntil(new Date('2026-12-05T03:00:00-03:00'))
    send.mockClear()
    send.mockResolvedValue({ meta_message_id: 'wamid.2' })
    await runUntil(new Date('2026-12-05T08:59:00-03:00'))
    expect(send).not.toHaveBeenCalled()
    await runUntil(new Date('2026-12-05T09:05:00-03:00'))
    expect(send).toHaveBeenCalledTimes(1)

    // En pausa a las 23:40 y prendida a las 2: lo mismo.
    thanks()
    send.mockClear()
    const flow = db.rows('flows')[0] as Row
    flow.active = false
    vi.setSystemTime(new Date('2026-12-04T23:40:00-03:00'))
    await runUntil(new Date('2026-12-05T02:10:00-03:00'))
    flow.active = true
    await runUntil(new Date('2026-12-05T08:59:00-03:00'))
    expect(send).not.toHaveBeenCalled()
    await runUntil(new Date('2026-12-05T09:05:00-03:00'))
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('el de cumpleaños espera a las 9 del día siguiente y no se pierde', async () => {
    vi.setSystemTime(NIGHT)
    await tick()
    expect(send).not.toHaveBeenCalled()
    expect(execution().next_run_at).toBe(new Date('2026-12-05T09:00:00-03:00').toISOString())
    expect(events()).toContainEqual(
      expect.objectContaining({
        action_type: 'wait',
        status: 'waiting',
        action_label: 'Esperar a la mañana',
      }),
    )

    vi.setSystemTime(new Date('2026-12-05T09:01:00-03:00'))
    await tick()
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('el «hace rato que no venís» también', async () => {
    seed({}, { flow: { trigger_type: 'customer_inactive' } })
    vi.setSystemTime(NIGHT)
    await tick()
    expect(send).not.toHaveBeenCalled()
  })

  it('y si mientras tanto vino, ya no se le manda', async () => {
    seed(
      {},
      {
        flow: { trigger_type: 'customer_inactive' },
        customer: { last_visit_at: '2026-12-05T01:00:00.000Z' },
      },
    )
    vi.setSystemTime(new Date('2026-12-05T09:01:00-03:00'))
    await tick()
    expect(send).not.toHaveBeenCalled()
    expect(sentEvent()).toMatchObject({ status: 'skipped', detail: { skip_reason: 'came_back' } })
  })

  it('el gracias por venir y un aviso de reserva salen igual: los está esperando', async () => {
    seed(
      {},
      {
        flow: { trigger_type: 'after_visit' },
        execution: startedAt(NIGHT.toISOString()),
      },
    )
    vi.setSystemTime(NIGHT)
    await tick()
    expect(send).toHaveBeenCalledTimes(1)

    vi.clearAllMocks()
    seed({ category: 'UTILITY' }, { execution: startedAt(NIGHT.toISOString()) })
    vi.setSystemTime(NIGHT)
    await tick()
    expect(send).toHaveBeenCalledTimes(1)
  })
})

describe('las automatizaciones viejas, por pasos', () => {
  it('siguen andando igual', async () => {
    seed({}, { execution: { current_step: 0 } })
    db.tables.flow_nodes = []
    db.tables.flow_steps = [
      {
        id: 'p0',
        flow_id: 'flow-1',
        position: 0,
        type: 'send_template',
        config: {
          channel_id: 'c0000000-0000-4000-8000-000000000001',
          template_id: 'd0000000-0000-4000-8000-000000000001',
          variables: [],
        },
      },
    ]
    await tick()
    expect(send.mock.calls[0]?.[4]).toEqual(['Ana'])
    expect(sentEvent()).toMatchObject({ step_position: 0, status: 'executed' })
    expect(execution().current_step).toBe(1)
  })
})
