import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * El botoncito «Pauta» (pedido de Nacho Badra, 02/12/2026). Lo que se fija: lo marca quien carga la pauta y nunca quien
 * cobra el extra (Luz), solo en fechas de una sucursal que ve; la base decide, y sus «no» se explican en castellano.
 */

const TENANT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const USER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const EVENT_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7'
const ALTA = 'a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1'
const CERRO = 'c2c2c2c2-c2c2-4c2c-8c2c-c2c2c2c2c2c2'

type Result = { data: unknown; error: unknown }

const state = vi.hoisted(() => ({
  role: 'owner' as string,
  scope: { branches: [] as Array<{ id: string }>, unrestricted: true },
  event: { data: null, error: null } as Result,
  rpc: { data: true, error: null } as Result,
  calls: [] as Array<[string, unknown]>,
}))

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/audit', () => ({ logAudit: vi.fn(async () => undefined) }))
vi.mock('@/lib/branches/scope', () => ({ getBranchScope: vi.fn(async () => state.scope) }))
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    from: () => {
      const chain = {
        select: () => chain,
        eq: () => chain,
        maybeSingle: async () => state.event,
      }
      return chain
    },
    rpc: async (name: string, args: unknown) => {
      state.calls.push([name, args])
      return state.rpc
    },
  }),
}))
vi.mock('@/lib/tenant', async (actual) => ({
  ...(await actual<typeof import('@/lib/tenant')>()),
  requireTenantAccess: vi.fn(async () => ({
    tenant: { id: TENANT, name: 'Bar', slug: 'bar', feature_flags: {} },
    role: state.role,
    permissions: factoryPermissions(state.role),
    isPlatformAdmin: false,
    user: { id: USER },
  })),
}))

import { revalidatePath } from 'next/cache'
import { logAudit } from '@/lib/audit'
import { setEventAdvertised } from '@/lib/commissions/event-extra-actions'
import { factoryPermissions } from './_permissions'

const mark = (advertised: boolean) => setEventAdvertised('bar', { event_id: EVENT_ID, advertised })

beforeEach(() => {
  state.role = 'owner'
  state.scope = { branches: [{ id: ALTA }], unrestricted: true }
  state.event = { data: { branch_id: ALTA }, error: null }
  state.rpc = { data: true, error: null }
  state.calls = []
  vi.mocked(logAudit).mockClear()
  vi.mocked(revalidatePath).mockClear()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('setEventAdvertised', () => {
  it('el dueño la marca: va por la función de la base y queda en la auditoría', async () => {
    expect(await mark(true)).toEqual({ ok: true, message: 'Marcada con pauta.' })
    expect(state.calls).toEqual([
      ['set_event_advertised', { p_tenant_id: TENANT, p_event_id: EVENT_ID, p_advertised: true }],
    ])
    expect(logAudit).toHaveBeenCalledWith({
      tenantId: TENANT,
      userId: USER,
      action: 'scheduled_event.advertised_changed',
      entity: 'scheduled_event',
      entityId: EVENT_ID,
      payload: { advertised: true },
    })
    // Cambia lo que ve quien cobra.
    expect(vi.mocked(revalidatePath).mock.calls.map(([path]) => path)).toEqual([
      '/bar/ventas-online/funciones',
      '/bar/estadisticas/comisiones',
      '/bar/mis-numeros',
    ])
  })

  it('quien cobra el extra no la puede marcar', async () => {
    for (const role of ['host', 'cashier', 'waiter', 'kitchen']) {
      state.role = role
      expect(await mark(true)).toEqual({ ok: false, message: 'La pauta la marca un dueño.' })
    }
    expect(state.calls).toEqual([])
  })

  it('si ya estaba así no escribe nada en la auditoría', async () => {
    state.rpc = { data: false, error: null }
    expect((await mark(false)).ok).toBe(true)
    expect(logAudit).not.toHaveBeenCalled()
  })

  it('con gasto cargado en «Cómo nos fue» no se puede decir que no hubo', async () => {
    state.rpc = { data: null, error: { code: 'P0001', message: 'event_has_ad_spend' } }
    expect(await mark(false)).toEqual({
      ok: false,
      message:
        'Esa fecha tiene gasto de pauta cargado en «Cómo nos fue». Si no tuvo, corregilo ahí primero.',
    })
    expect(logAudit).not.toHaveBeenCalled()
  })

  it('un grupo privado no lleva pauta', async () => {
    state.rpc = { data: null, error: { code: 'P0001', message: 'event_is_private_group' } }
    expect((await mark(true)).message).toBe('Es un grupo privado: no lleva pauta.')
  })

  it('una fecha de una sucursal que no ve, o que ya no existe, no', async () => {
    state.scope = { branches: [{ id: ALTA }], unrestricted: false }
    state.event = { data: { branch_id: CERRO }, error: null }
    expect((await mark(true)).message).toBe('Esa fecha es de una sucursal que no tenés asignada.')
    state.event = { data: null, error: null }
    expect((await mark(true)).message).toBe('Esa fecha ya no está en el calendario.')
    expect(state.calls).toEqual([])
  })

  it('un id inventado no llega a la base', async () => {
    const result = await setEventAdvertised('bar', { event_id: 'x', advertised: true })
    expect(result).toEqual({ ok: false, message: 'Esa fecha no existe.' })
    expect(state.calls).toEqual([])
  })
})
