import { beforeEach, describe, expect, it, vi } from 'vitest'
import { factoryPermissions } from './_permissions'
import { FakeDb, fake } from './tex-mensajeria-kit'

/**
 * Automatizaciones y audiencias se escriben con la service role, así que el bar lo tiene que mirar el código. Los pasos, los
 * nodos y las flechas no llevan `tenant_id`: con el id de una automatización de otro bar, antes se los borraba y reescribía.
 */

const MINE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const THEIRS = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const FLOW = '11111111-1111-4111-8111-111111111111'
const NODE = '22222222-2222-4222-8222-222222222222'
const AUDIENCE = '33333333-3333-4333-8333-333333333333'

const access = vi.hoisted(() => ({ role: 'owner' }))

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/audit', () => ({ logAudit: vi.fn() }))
vi.mock('@/lib/supabase/service', async () => {
  const { fake: kit, fakeClient } = await import('./tex-mensajeria-kit')
  return { createServiceClient: () => fakeClient(kit.db, 'service') }
})
vi.mock('@/lib/bandeja/queries', () => ({
  listApprovedTemplates: vi.fn(async () => [{ id: 't', name: 'recordatorio', language: 'es_AR' }]),
}))
vi.mock('@/lib/tenant', async (actual) => ({
  ...(await actual<typeof import('@/lib/tenant')>()),
  requireTenantAccess: vi.fn(async () => ({
    tenant: { id: MINE, name: 'HUB', slug: 'hub' },
    role: access.role,
    permissions: factoryPermissions(access.role),
    user: { id: 'u' },
  })),
}))

const steps = () => fake.db.rows('flow_steps').map((row) => row.config)
const nodes = () => fake.db.rows('flow_nodes').map((row) => row.id)

beforeEach(() => {
  access.role = 'owner'
  fake.db = new FakeDb({
    flows: [{ id: FLOW, tenant_id: THEIRS, name: 'La de otro bar', active: true }],
    flow_steps: [{ id: 's', flow_id: FLOW, position: 0, type: 'wait', config: 'lo de ellos' }],
    flow_nodes: [{ id: NODE, flow_id: FLOW, kind: 'trigger' }],
    audiences: [{ id: AUDIENCE, tenant_id: THEIRS, filters: {} }],
  })
})

describe('una automatización de otro bar no se toca', () => {
  it('desde el editor de pasos', async () => {
    const { updateFlow } = await import('@/lib/flows/actions')
    const form = new FormData()
    form.set('id', FLOW)
    form.set('name', 'Mía')
    form.set('trigger', JSON.stringify({ type: 'after_visit' }))
    form.set('steps', JSON.stringify([{ type: 'wait', minutes: 5 }]))
    expect(await updateFlow('hub', { ok: true }, form)).toEqual({
      ok: false,
      message: 'Esa automatización ya no existe.',
    })
    expect(steps()).toEqual(['lo de ellos'])
  })

  it('desde el editor de flechas', async () => {
    const { saveFlowGraph } = await import('@/lib/flows/graph-actions')
    const result = await saveFlowGraph('hub', {
      id: FLOW,
      name: 'Mía',
      active: false,
      trigger: { type: 'after_visit' },
      nodes: [
        {
          id: '44444444-4444-4444-8444-444444444444',
          kind: 'trigger',
          position: { x: 0, y: 0 },
          config: {},
        },
      ],
      edges: [],
    })
    expect(result).toEqual({ ok: false, message: 'Esa automatización ya no existe.' })
    expect(nodes()).toEqual([NODE])
  })

  it('y una audiencia de otro bar no se cuenta', async () => {
    const { recalcAudience } = await import('@/lib/audiences/actions')
    const form = new FormData()
    form.set('id', AUDIENCE)
    expect(await recalcAudience('hub', { ok: true }, form)).toMatchObject({ ok: false })
  })
})

describe('«Contactar» desde una reserva', () => {
  it('lo usa quien ve las reservas o los clientes; la cocina no, y se le dice', async () => {
    const { contactCustomer, getContactTemplates } = await import('@/lib/meta/contact')
    for (const role of ['owner', 'cashier', 'waiter', 'host']) {
      access.role = role
      expect(await getContactTemplates('hub'), role).toHaveLength(1)
    }
    access.role = 'kitchen'
    expect(await getContactTemplates('hub')).toEqual([])
    expect(await contactCustomer('hub', { phone: '3515551234', body: 'Hola' })).toMatchObject({
      ok: false,
      message: 'Tu rol no manda mensajes desde el bar.',
    })
  })
})
