import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Guardar el cupo de una función (Ventas online › Funciones). Lo que se fija:
 * - lo guardan el dueño y la anfitriona, con su sesión (la RLS del calendario), y nadie más;
 * - nunca por debajo de lo reservado, y solo funciones de la cartelera que no empezaron;
 * - solo funciones de una sucursal que quien guarda ve (un dueño, todas);
 * - queda en audit_log de cuánto a cuánto, sin tocar nada si el número es el mismo.
 */

const TENANT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const USER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const EVENT_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7'
const ALTA = 'a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1'
const CERRO = 'c2c2c2c2-c2c2-4c2c-8c2c-c2c2c2c2c2c2'

const branch = (id: string, name: string) => ({
  id,
  name,
  shortName: null,
  slug: name.toLowerCase(),
  color: '#2f5d50',
  address: null,
  position: 0,
  isDefault: id === ALTA,
  openedOn: null,
  seatCapacity: null,
})

const state = vi.hoisted(() => ({
  role: 'host' as string,
  // Se arma en beforeEach: vi.hoisted corre antes que las constantes de arriba.
  fn: null as {
    capacity: number
    reserved: number
    paying: number
    paused: boolean
    showLeft?: boolean
    shownLeft?: number
    branchId: string | null
  } | null,
  /** Las sucursales que ve quien guarda (`getBranchScope`). */
  scope: { branches: [] as ReturnType<typeof branch>[], unrestricted: false },
  readFails: false,
  updateResult: { data: { id: 'x' }, error: null } as { data: unknown; error: unknown },
  updates: [] as Array<{ table: string; values: unknown; filters: Array<[string, unknown]> }>,
}))

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/audit', () => ({ logAudit: vi.fn(async () => undefined) }))
vi.mock('@/lib/supabase/service', () => ({
  createServiceClient: vi.fn(() => {
    throw new Error('service_role al guardar el cupo')
  }),
}))
vi.mock('@/lib/branches/scope', () => ({
  getBranchScope: vi.fn(async () => state.scope),
}))
vi.mock('@/lib/ticketing/queries', () => ({
  getCapacityFunction: vi.fn(async () => {
    if (state.readFails) throw new Error('No pudimos leer la función.')
    return state.fn
  }),
}))
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    from: (table: string) => ({
      update: (values: unknown) => {
        const entry = { table, values, filters: [] as Array<[string, unknown]> }
        state.updates.push(entry)
        const chain = {
          eq: (column: string, value: unknown) => {
            entry.filters.push([column, value])
            return chain
          },
          select: () => chain,
          maybeSingle: async () => state.updateResult,
        }
        return chain
      },
    }),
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

import { logAudit } from '@/lib/audit'
import { setFunctionCapacity, setFunctionSales, setFunctionShowLeft } from '@/lib/ticketing/actions'
import { getCapacityFunction } from '@/lib/ticketing/queries'
import { factoryPermissions } from './_permissions'

beforeEach(() => {
  state.role = 'host'
  state.fn = { capacity: 54, reserved: 48, paying: 2, paused: false, branchId: ALTA }
  state.scope = { branches: [branch(ALTA, 'Alta')], unrestricted: false }
  state.readFails = false
  state.updateResult = { data: { id: 'x' }, error: null }
  state.updates = []
  vi.mocked(logAudit).mockClear()
  vi.mocked(getCapacityFunction).mockClear()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('setFunctionCapacity', () => {
  it('la anfitriona sube el cupo: se guarda con su sesión y queda en la auditoría', async () => {
    const result = await setFunctionCapacity('bar', { event_id: EVENT_ID, capacity: 100 })
    expect(result).toEqual({ ok: true, message: 'Ahora entran 100. Quedan 50 lugares a la venta.' })
    expect(state.updates).toEqual([
      {
        table: 'scheduled_events',
        values: { capacity: 100 },
        filters: [
          ['tenant_id', TENANT],
          ['id', EVENT_ID],
        ],
      },
    ])
    expect(logAudit).toHaveBeenCalledWith({
      tenantId: TENANT,
      userId: USER,
      action: 'scheduled_event.capacity_changed',
      entity: 'scheduled_event',
      entityId: EVENT_ID,
      payload: { from: 54, to: 100, reserved: 48, source: 'ventas_online' },
    })
  })

  it('el dueño también; justo en lo reservado corta la venta', async () => {
    state.role = 'owner'
    state.fn = { capacity: 54, reserved: 48, paying: 0, paused: false, branchId: ALTA }
    const result = await setFunctionCapacity('bar', { event_id: EVENT_ID, capacity: 48 })
    expect(result).toEqual({ ok: true, message: 'Ahora entran 48. Quedan 0 lugares a la venta.' })
    expect(state.updates).toHaveLength(1)
  })

  it.each([
    'cashier',
    'waiter',
    'kitchen',
    'editor',
    'accountant',
  ])('%s no puede, y no se toca nada', async (role) => {
    state.role = role
    const result = await setFunctionCapacity('bar', { event_id: EVENT_ID, capacity: 100 })
    expect(result.ok).toBe(false)
    expect(state.updates).toEqual([])
    expect(getCapacityFunction).not.toHaveBeenCalled()
  })

  it('por debajo de lo reservado, no', async () => {
    const result = await setFunctionCapacity('bar', { event_id: EVENT_ID, capacity: 40 })
    expect(result).toEqual({
      ok: false,
      message: 'Ya hay 48 personas reservadas: el cupo no puede ser menos.',
      field: 'capacity',
    })
    expect(state.updates).toEqual([])
    expect(logAudit).not.toHaveBeenCalled()
  })

  it('la anfitriona de Alta no toca el cupo del Cerro; un dueño sí', async () => {
    state.fn = { capacity: 54, reserved: 10, paying: 0, paused: false, branchId: CERRO }
    const result = await setFunctionCapacity('bar', { event_id: EVENT_ID, capacity: 60 })
    expect(result).toEqual({
      ok: false,
      message: 'Esa función es de una sucursal que no tenés asignada.',
    })
    expect(state.updates).toEqual([])
    expect(logAudit).not.toHaveBeenCalled()

    // Un dueño ve todas las sucursales (también las que no aparecen en su lista).
    state.role = 'owner'
    state.scope = { branches: [branch(ALTA, 'Alta')], unrestricted: true }
    const owner = await setFunctionCapacity('bar', { event_id: EVENT_ID, capacity: 60 })
    expect(owner.ok).toBe(true)
    expect(state.updates).toHaveLength(1)
  })

  it('una función que ya empezó o que no es de la cartelera, no', async () => {
    state.fn = null
    const result = await setFunctionCapacity('bar', { event_id: EVENT_ID, capacity: 60 })
    expect(result).toEqual({
      ok: false,
      message: 'Esa función ya empezó o no está en la cartelera.',
    })
    expect(state.updates).toEqual([])
  })

  it('el mismo número: no escribe ni audita', async () => {
    const result = await setFunctionCapacity('bar', { event_id: EVENT_ID, capacity: 54 })
    expect(result).toEqual({ ok: true, message: 'Ya entraban 54.' })
    expect(state.updates).toEqual([])
    expect(logAudit).not.toHaveBeenCalled()
  })

  it.each([
    [{ event_id: EVENT_ID, capacity: 0 }],
    [{ event_id: EVENT_ID, capacity: 54.5 }],
    [{ event_id: EVENT_ID, capacity: 1000 }],
    [{ event_id: 'no-es-un-id', capacity: 54 }],
  ])('un dato que no sirve no llega a la base: %o', async (input) => {
    const result = await setFunctionCapacity('bar', input)
    expect(result.ok).toBe(false)
    expect(getCapacityFunction).not.toHaveBeenCalled()
    expect(state.updates).toEqual([])
  })

  it('si la base falla, lo dice y no audita', async () => {
    state.updateResult = { data: null, error: { code: '42501' } }
    const result = await setFunctionCapacity('bar', { event_id: EVENT_ID, capacity: 60 })
    expect(result).toEqual({ ok: false, message: 'No pudimos guardar el cupo. Probá de nuevo.' })
    expect(logAudit).not.toHaveBeenCalled()

    state.readFails = true
    expect(await setFunctionCapacity('bar', { event_id: EVENT_ID, capacity: 60 })).toEqual({
      ok: false,
      message: 'No pudimos leer la función. Probá de nuevo.',
    })
  })
})

/**
 * Frenar o volver a prender la venta online de una fecha (pedido de Nacho Badra, 26/11/2026).
 * Lo que se fija: lo hacen el dueño y la anfitriona con su sesión, solo en funciones de la
 * cartelera y de su sucursal, queda auditado, y repetir lo que ya estaba no escribe nada.
 */
describe('setFunctionSales', () => {
  it('la anfitriona frena una fecha: se guarda con su sesión y queda en la auditoría', async () => {
    const result = await setFunctionSales('bar', { event_id: EVENT_ID, paused: true })
    expect(result).toEqual({
      ok: true,
      message: 'Venta frenada: en la cartelera dice «Agotado» y no se puede comprar.',
    })
    expect(state.updates).toEqual([
      {
        table: 'scheduled_events',
        values: { online_sales_paused: true },
        filters: [
          ['tenant_id', TENANT],
          ['id', EVENT_ID],
        ],
      },
    ])
    expect(logAudit).toHaveBeenCalledWith({
      tenantId: TENANT,
      userId: USER,
      action: 'scheduled_event.sales_paused',
      entity: 'scheduled_event',
      entityId: EVENT_ID,
      payload: { capacity: 54, reserved: 48, left: 4, source: 'ventas_online' },
    })
  })

  it('el dueño la vuelve a prender y dice cuánto queda a la venta', async () => {
    state.role = 'owner'
    state.fn = { capacity: 54, reserved: 48, paying: 2, paused: true, branchId: ALTA }
    const result = await setFunctionSales('bar', { event_id: EVENT_ID, paused: false })
    expect(result).toEqual({ ok: true, message: 'Venta prendida: quedan 4 lugares a la venta.' })
    expect(state.updates[0]?.values).toEqual({ online_sales_paused: false })
    expect(vi.mocked(logAudit).mock.calls[0]?.[0]).toMatchObject({
      action: 'scheduled_event.sales_resumed',
    })
  })

  it('una agotada se puede frenar, y se avisa que la cartelera sigue diciendo «Agotado»', async () => {
    state.fn = { capacity: 54, reserved: 54, paying: 0, paused: false, branchId: ALTA }
    expect(await setFunctionSales('bar', { event_id: EVENT_ID, paused: true })).toEqual({
      ok: true,
      message: 'Venta frenada: en la cartelera dice «Agotado» y no se puede comprar.',
    })
    state.fn = { capacity: 54, reserved: 54, paying: 0, paused: true, branchId: ALTA }
    expect(await setFunctionSales('bar', { event_id: EVENT_ID, paused: false })).toEqual({
      ok: true,
      message: 'Venta prendida, pero no le quedan lugares: sigue «Agotado».',
    })
  })

  it('lo que ya estaba: no escribe ni audita', async () => {
    expect(await setFunctionSales('bar', { event_id: EVENT_ID, paused: false })).toEqual({
      ok: true,
      message: 'La venta ya estaba prendida.',
    })
    state.fn = { capacity: 54, reserved: 48, paying: 2, paused: true, branchId: ALTA }
    expect(await setFunctionSales('bar', { event_id: EVENT_ID, paused: true })).toEqual({
      ok: true,
      message: 'La venta ya estaba frenada.',
    })
    expect(state.updates).toEqual([])
    expect(logAudit).not.toHaveBeenCalled()
  })

  it.each([
    'cashier',
    'waiter',
    'kitchen',
    'editor',
    'accountant',
  ])('%s no puede, y no se toca nada', async (role) => {
    state.role = role
    const result = await setFunctionSales('bar', { event_id: EVENT_ID, paused: true })
    expect(result.ok).toBe(false)
    expect(state.updates).toEqual([])
    expect(getCapacityFunction).not.toHaveBeenCalled()
  })

  it('la anfitriona de Alta no frena una fecha del Cerro; un dueño sí', async () => {
    state.fn = { capacity: 54, reserved: 10, paying: 0, paused: false, branchId: CERRO }
    expect(await setFunctionSales('bar', { event_id: EVENT_ID, paused: true })).toEqual({
      ok: false,
      message: 'Esa función es de una sucursal que no tenés asignada.',
    })
    expect(state.updates).toEqual([])

    state.role = 'owner'
    state.scope = { branches: [branch(ALTA, 'Alta')], unrestricted: true }
    expect((await setFunctionSales('bar', { event_id: EVENT_ID, paused: true })).ok).toBe(true)
    expect(state.updates).toHaveLength(1)
  })

  it('una función que ya empezó o que no es de la cartelera, no', async () => {
    state.fn = null
    expect(await setFunctionSales('bar', { event_id: EVENT_ID, paused: true })).toEqual({
      ok: false,
      message: 'Esa función ya empezó o no está en la cartelera.',
    })
    expect(state.updates).toEqual([])
  })

  it.each([
    [{ event_id: 'no-es-un-id', paused: true }],
    [{ event_id: EVENT_ID, paused: 'sí' as unknown as boolean }],
    [{ event_id: EVENT_ID } as unknown as { event_id: string; paused: boolean }],
  ])('un dato que no sirve no llega a la base: %o', async (input) => {
    const result = await setFunctionSales('bar', input)
    expect(result.ok).toBe(false)
    expect(getCapacityFunction).not.toHaveBeenCalled()
    expect(state.updates).toEqual([])
  })

  it('si la base falla, lo dice y no audita', async () => {
    state.updateResult = { data: null, error: { code: '42501' } }
    expect(await setFunctionSales('bar', { event_id: EVENT_ID, paused: true })).toEqual({
      ok: false,
      message: 'No pudimos guardar el cambio. Probá de nuevo.',
    })
    expect(logAudit).not.toHaveBeenCalled()

    state.readFails = true
    expect(await setFunctionSales('bar', { event_id: EVENT_ID, paused: true })).toEqual({
      ok: false,
      message: 'No pudimos leer la función. Probá de nuevo.',
    })
  })
})

/**
 * «Avisar cuántos quedan» (pedido de Nacho Badra, 30/11/2026): lo prenden el dueño y la anfitriona
 * con su sesión, solo en funciones de la cartelera y de su sucursal, queda auditado, y el mensaje
 * dice el número real que va a ver la gente.
 */
describe('setFunctionShowLeft', () => {
  it('la anfitriona lo prende: se guarda con su sesión, se audita y dice el número real', async () => {
    state.fn = {
      capacity: 54,
      reserved: 41,
      paying: 2,
      paused: false,
      showLeft: false,
      branchId: ALTA,
    }
    const result = await setFunctionShowLeft('bar', { event_id: EVENT_ID, show: true })
    expect(result).toEqual({
      ok: true,
      message: 'Listo: la cartelera dice «Quedan 11» y baja sola con cada venta.',
    })
    expect(state.updates).toEqual([
      {
        table: 'scheduled_events',
        values: { online_show_left: true },
        filters: [
          ['tenant_id', TENANT],
          ['id', EVENT_ID],
        ],
      },
    ])
    expect(logAudit).toHaveBeenCalledWith({
      tenantId: TENANT,
      userId: USER,
      action: 'scheduled_event.show_left_on',
      entity: 'scheduled_event',
      entityId: EVENT_ID,
      payload: { capacity: 54, reserved: 41, left: 11, source: 'ventas_online' },
    })
  })

  it('el dueño lo apaga', async () => {
    state.role = 'owner'
    state.fn = {
      capacity: 54,
      reserved: 20,
      paying: 0,
      paused: false,
      showLeft: true,
      branchId: ALTA,
    }
    expect(await setFunctionShowLeft('bar', { event_id: EVENT_ID, show: false })).toEqual({
      ok: true,
      message: 'Listo: la cartelera ya no dice cuántos quedan.',
    })
    expect(vi.mocked(logAudit).mock.calls[0]?.[0]).toMatchObject({
      action: 'scheduled_event.show_left_off',
    })
  })

  it('lo que ya estaba: no escribe ni audita', async () => {
    state.fn = {
      capacity: 54,
      reserved: 20,
      paying: 0,
      paused: false,
      showLeft: true,
      branchId: ALTA,
    }
    expect(await setFunctionShowLeft('bar', { event_id: EVENT_ID, show: true })).toEqual({
      ok: true,
      message: 'Ya avisaba cuántos quedan.',
    })
    expect(state.updates).toEqual([])
    expect(logAudit).not.toHaveBeenCalled()
  })

  it.each(['cashier', 'waiter', 'kitchen'])('%s no puede', async (role) => {
    state.role = role
    expect(await setFunctionShowLeft('bar', { event_id: EVENT_ID, show: true })).toEqual({
      ok: false,
      message: 'Tu usuario no puede cambiar la cartelera. Pedíselo a un dueño.',
    })
    expect(state.updates).toEqual([])
  })

  it('de otra sucursal, o una que ya empezó, no', async () => {
    state.fn = {
      capacity: 54,
      reserved: 20,
      paying: 0,
      paused: false,
      showLeft: false,
      branchId: CERRO,
    }
    expect((await setFunctionShowLeft('bar', { event_id: EVENT_ID, show: true })).ok).toBe(false)
    state.fn = null
    expect(await setFunctionShowLeft('bar', { event_id: EVENT_ID, show: true })).toEqual({
      ok: false,
      message: 'Esa función ya empezó o no está en la cartelera.',
    })
    expect(state.updates).toEqual([])
  })

  it('guarda el número X configurable como techo virtual (ocupados + X) para ir restando con cada venta', async () => {
    state.fn = {
      capacity: 54,
      reserved: 21,
      paying: 0,
      paused: false,
      showLeft: false,
      branchId: ALTA,
    }
    const result = await setFunctionShowLeft('bar', { event_id: EVENT_ID, show: true, count: 8 })
    expect(result).toEqual({
      ok: true,
      message: 'Listo: la cartelera dice «Últimos 8» y baja sola con cada venta.',
    })
    expect(state.updates).toEqual([
      {
        table: 'scheduled_events',
        values: { online_show_left: true, online_show_left_cap: 29 },
        filters: [
          ['tenant_id', TENANT],
          ['id', EVENT_ID],
        ],
      },
    ])
    expect(logAudit).toHaveBeenCalledWith({
      tenantId: TENANT,
      userId: USER,
      action: 'scheduled_event.show_left_on',
      entity: 'scheduled_event',
      entityId: EVENT_ID,
      payload: {
        capacity: 54,
        reserved: 21,
        left: 33,
        shown_left: 8,
        source: 'ventas_online',
      },
    })
  })
})
