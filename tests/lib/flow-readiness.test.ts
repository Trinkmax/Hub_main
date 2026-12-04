import { beforeEach, describe, expect, it, vi } from 'vitest'
import { factoryPermissions } from './_permissions'
import { MessagingDb, type Row } from './messaging-fake-db'

/**
 * Prender una automatización: desde ahí les manda mensajes a los clientes sola. Con algo sin completar, lo armado se guarda y
 * queda en pausa; y guardar cambios no le adelanta nada a quien ya estaba adentro.
 */

const state = vi.hoisted(() => ({ db: null as unknown as { client: () => unknown } }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/supabase/service', () => ({ createServiceClient: () => state.db.client() }))
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => state.db.client() }))
vi.mock('@/lib/tenant', async (actual) => ({
  ...(await actual<typeof import('@/lib/tenant')>()),
  requireTenantAccess: vi.fn(async () => ({
    tenant: { id: 'bar-1', name: 'Bar', slug: 'bar', timezone: 'America/Argentina/Cordoba' },
    role: 'owner',
    permissions: factoryPermissions('owner'),
    user: { id: 'user-1' },
  })),
}))

import { toggleFlowActive } from '@/lib/flows/actions'
import { saveFlowGraph } from '@/lib/flows/graph-actions'
import { messageProblem } from '@/lib/flows/readiness'

const uuid = (letter: string) => `${letter}0000000-0000-4000-8000-000000000001`
const CHANNEL = uuid('c')
const TEMPLATE = uuid('d')
const FLOW = uuid('f')
const [TRIGGER, MESSAGE, WAIT, SECOND] = [uuid('1'), uuid('2'), uuid('3'), uuid('4')] as const

let db: MessagingDb
const template = () => db.rows('message_templates')[0] as Row
const flow = () => db.rows('flows')[0] as Row

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-04T14:00:00Z') })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  db = new MessagingDb({
    flows: [{ id: FLOW, tenant_id: 'bar-1', active: false, name: 'Cumple' }],
    flow_nodes: [],
    flow_edges: [],
    flow_steps: [],
    flow_executions: [],
    channels: [
      {
        id: CHANNEL,
        tenant_id: 'bar-1',
        type: 'whatsapp',
        status: 'connected',
        encrypted_access_token: 'enc',
      },
    ],
    message_templates: [
      {
        id: TEMPLATE,
        tenant_id: 'bar-1',
        name: 'cumple_antes',
        status: 'approved',
        category: 'MARKETING',
        components: [{ type: 'BODY', text: '¡Hola {{1}}!' }],
        variable_hints: { '1': 'first_name' },
      },
    ],
  })
  state.db = db
  return () => vi.useRealTimers()
})

const graph = (extra: Row = {}, message: Row = {}) => ({
  id: FLOW,
  name: 'Cumple',
  active: true,
  trigger: { type: 'birthday', offset_days: -30 },
  nodes: [
    { id: TRIGGER, kind: 'trigger', position: { x: 0, y: 0 }, config: {} },
    {
      id: MESSAGE,
      kind: 'send_template',
      position: { x: 0, y: 100 },
      config: { channel_id: CHANNEL, template_id: TEMPLATE, variables: [], ...message },
    },
  ],
  edges: [{ id: uuid('a'), source: TRIGGER, target: MESSAGE, sourceHandle: null }],
  ...extra,
})

describe('guardar con «Activa» tildado', () => {
  it('con todo en regla queda prendida', async () => {
    expect(await saveFlowGraph('bar', graph())).toEqual({ ok: true, id: FLOW })
    expect(flow().active).toBe(true)
  })

  it.each([
    ['el mensaje en revisión', () => (template().status = 'pending'), 'está revisando'],
    ['el mensaje rechazado', () => (template().status = 'rejected'), 'no aprobó'],
    [
      'WhatsApp desconectado',
      () => ((db.rows('channels')[0] as Row).status = 'disconnected'),
      'no está conectado',
    ],
    ['un mensaje de otro bar', () => (template().tenant_id = 'bar-2'), 'ya no está'],
  ])('con %s guarda lo armado y queda en pausa', async (_case, change, words) => {
    change()
    const result = await saveFlowGraph('bar', graph())
    expect(result).toMatchObject({
      ok: true,
      message: expect.stringMatching(new RegExp(`^Quedó guardada, pero en pausa\\. .*${words}`)),
    })
    expect(flow().active).toBe(false)
    expect(db.rows('flow_nodes')).toHaveLength(2)
  })

  it('con un paso sin completar, también', async () => {
    const result = await saveFlowGraph('bar', graph({}, { template_id: '' }))
    expect(result).toMatchObject({ ok: true, message: expect.stringContaining('«Mandar mensaje»') })
    expect(flow().active).toBe(false)
  })

  it('un paso suelto no se ejecuta nunca: no cuenta, pero sin ninguno unido no hace nada', async () => {
    const loose = { id: WAIT, kind: 'add_tag', position: { x: 9, y: 9 }, config: { tag_id: '' } }
    const full = graph()
    expect(await saveFlowGraph('bar', { ...full, nodes: [...full.nodes, loose] })).toMatchObject({
      ok: true,
      id: FLOW,
    })
    expect(flow().active).toBe(true)
    expect(await saveFlowGraph('bar', graph({ edges: [] }))).toMatchObject({
      message: expect.stringContaining('ningún paso unido'),
    })
    expect(flow().active).toBe(false)
  })

  it('en pausa se puede guardar a medio armar', async () => {
    const result = await saveFlowGraph('bar', graph({ active: false }, { template_id: '' }))
    expect(result).toEqual({ ok: true, id: FLOW })
  })
})

describe('quien ya estaba adentro', () => {
  const withWait = () => {
    const base = graph()
    return {
      ...base,
      nodes: [
        ...base.nodes,
        { id: WAIT, kind: 'wait', position: { x: 0, y: 200 }, config: { minutes: 10_080 } },
        { ...(base.nodes[1] as Row), id: SECOND },
      ],
      edges: [
        ...base.edges,
        { id: uuid('b'), source: MESSAGE, target: WAIT, sourceHandle: null },
        { id: uuid('e'), source: WAIT, target: SECOND, sourceHandle: null },
      ],
    }
  }

  const inAWeek = '2026-12-11T14:00:00.000Z'

  it('sigue a la hora que tenía: guardar un cambio no le manda ya el mensaje de la semana que viene', async () => {
    db.tables.flow_nodes = [MESSAGE, SECOND, uuid('9')].map((id) => ({ id, flow_id: FLOW }))
    db.tables.flow_executions = [
      {
        id: 'ana',
        flow_id: FLOW,
        status: 'running',
        current_node_id: SECOND,
        next_run_at: inAWeek,
      },
      {
        id: 'beto',
        flow_id: FLOW,
        status: 'running',
        current_node_id: MESSAGE,
        next_run_at: '2026-12-04T13:59:00.000Z',
      },
      {
        id: 'caro',
        flow_id: FLOW,
        status: 'running',
        current_node_id: uuid('9'),
        next_run_at: inAWeek,
      },
    ]
    const result = await saveFlowGraph('bar', withWait())
    expect(db.rows('flow_executions')).toMatchObject([
      { id: 'ana', current_node_id: SECOND, next_run_at: inAWeek, status: 'running' },
      { id: 'beto', current_node_id: MESSAGE, next_run_at: '2026-12-04T14:00:00.000Z' },
      { id: 'caro', status: 'cancelled' },
    ])
    expect(result).toMatchObject({
      message: 'Una persona estaba en un paso que sacaste: ya no sigue.',
    })
  })

  it('a quien avanzó mientras se guardaba no se lo vuelve atrás: le llegaría otra vez', async () => {
    db.tables.flow_nodes = [{ id: MESSAGE, flow_id: FLOW }]
    db.tables.flow_executions = [
      {
        id: 'beto',
        flow_id: FLOW,
        status: 'running',
        current_node_id: MESSAGE,
        next_run_at: '2026-12-04T13:59:00.000Z',
      },
    ]
    vi.spyOn(db, 'nextId').mockImplementation(() => {
      Object.assign(db.rows('flow_executions')[0] as Row, {
        current_node_id: SECOND,
        next_run_at: inAWeek,
      })
      return 'x'
    })
    await saveFlowGraph('bar', withWait())
    expect(db.rows('flow_executions')[0]).toMatchObject({
      current_node_id: SECOND,
      next_run_at: inAWeek,
    })
  })

  it('si el guardado se corta con los pasos borrados, queda en pausa y lo dice', async () => {
    flow().active = true
    db.missingReferences.add('flow_id')
    expect(await saveFlowGraph('bar', graph())).toEqual({
      ok: false,
      message: expect.stringContaining('quedó en pausa. Volvé a guardar'),
    })
    expect(flow().active).toBe(false)
    db.missingReferences.clear()
    expect(await saveFlowGraph('bar', graph())).toEqual({ ok: true, id: FLOW })
    expect(flow().active).toBe(true)
  })

  it('y si recién se creaba, no queda una vacía', async () => {
    db.missingReferences.add('flow_id')
    expect(await saveFlowGraph('bar', graph({ id: undefined }))).toMatchObject({ ok: false })
    expect(db.rows('flows')).toHaveLength(1)
  })

  it('si no se puede leer quiénes son, no se toca nada: les volvería a llegar todo', async () => {
    db.rows('flow_nodes').push({ id: MESSAGE, flow_id: FLOW, kind: 'send_template' })
    db.failingReads.set('flow_executions', 1)
    expect(await saveFlowGraph('bar', graph())).toMatchObject({ ok: false })
    expect(db.rows('flow_nodes')).toHaveLength(1)
  })
})

describe('prenderla sin abrir el editor', () => {
  const toggle = (active: boolean, id = FLOW) => {
    const form = new FormData()
    form.set('id', id)
    form.set('active', String(active))
    return toggleFlowActive('bar', { ok: true }, form)
  }

  it('pide lo mismo que el editor; apagarla se puede siempre', async () => {
    await saveFlowGraph('bar', graph({ active: false }))
    template().status = 'pending'
    expect(await toggle(true)).toMatchObject({
      ok: false,
      message: expect.stringContaining('Todavía no se puede prender. Meta todavía está revisando'),
    })
    template().status = 'approved'
    expect(await toggle(true)).toEqual({ ok: true })
    expect(flow().active).toBe(true)
    template().status = 'pending'
    expect(await toggle(false)).toEqual({ ok: true })
    expect(flow().active).toBe(false)
  })

  it('una vieja, por pasos, se mira igual', async () => {
    db.rows('flow_steps').push({
      id: 's1',
      flow_id: FLOW,
      position: 0,
      type: 'send_template',
      config: { channel_id: CHANNEL, template_id: TEMPLATE, variables: [] },
    })
    expect(await toggle(true)).toEqual({ ok: true })
  })

  it('la de otro bar no existe', async () => {
    flow().tenant_id = 'bar-2'
    expect(await toggle(true)).toEqual({ ok: false, message: 'Esa automatización ya no existe.' })
    expect(flow().active).toBe(false)
  })
})

describe('messageProblem', () => {
  const channel = { type: 'whatsapp', status: 'connected', encrypted_access_token: 'enc' }
  const ready = {
    name: 'promo',
    status: 'approved',
    category: 'MARKETING',
    components: [{ type: 'BODY', text: 'Vení {{1}}' }],
    variable_hints: { '1': 'custom' },
  }

  it('lo que se escribe a mano tiene que estar escrito', () => {
    expect(messageProblem({ template: ready, channel, written: [] })).toContain('{{1}}')
    expect(messageProblem({ template: ready, channel, written: ['el viernes'] })).toBeNull()
  })

  it('el de los códigos de ingreso no sirve para esto', () => {
    const otp = { ...ready, category: 'authentication', variable_hints: {} }
    expect(messageProblem({ template: otp, channel, written: [] })).toContain('códigos de ingreso')
  })
})
