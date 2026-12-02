import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * «Ya pagó» / «No pagó» / «Deshacer» en Ventas online (pedido de Nacho Badra, video del
 * 27/11/2026). Lo que se fija:
 * - lo hacen el dueño y la anfitriona (como «Confirmar transferencia») y nadie más;
 * - solo en compras sin pagar con el lugar vencido, de una sucursal que quien marca ve;
 * - escribe solo la marca, con el tenant y el id, y sin pisar una compra que se pagó en el medio;
 * - queda en audit_log sin nombre ni teléfono, y repetir lo mismo no escribe nada;
 * - «Confirmar transferencia» no confirma una compra marcada (primero «Deshacer»).
 */

const TENANT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const USER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const ORDER_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7'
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

type OrderRow = {
  branch_id: string | null
  status: string
  event_date: string
  total_cents: number
  mp_payment_id: string | null
  mp_payment_type: string | null
  reservation_id: string | null
  hold_expires_at: string
  dismissed_reason: string | null
}

const state = vi.hoisted(() => ({
  role: 'host' as string,
  order: null as OrderRow | null,
  scope: { branches: [] as ReturnType<typeof branch>[], unrestricted: false },
  updateResult: { data: { id: 'x' }, error: null } as { data: unknown; error: unknown },
  updates: [] as Array<{
    table: string
    values: Record<string, unknown>
    filters: Array<[string, string, unknown]>
  }>,
}))

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/audit', () => ({ logAudit: vi.fn(async () => undefined) }))
vi.mock('@/lib/branches/scope', () => ({ getBranchScope: vi.fn(async () => state.scope) }))
vi.mock('@/lib/ticketing/settle', () => ({
  applyPayment: vi.fn(async () => ({ kind: 'settled', status: 'approved', reservationId: 'r-1' })),
  reconcilePaymentById: vi.fn(),
}))
vi.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => ({
    from: (table: string) => ({
      // La lectura de la compra (readTransferOrder).
      select: () => {
        const chain = {
          eq: () => chain,
          maybeSingle: async () => ({ data: state.order, error: null }),
        }
        return chain
      },
      update: (values: Record<string, unknown>) => {
        const entry = { table, values, filters: [] as Array<[string, string, unknown]> }
        state.updates.push(entry)
        const chain = {
          eq: (column: string, value: unknown) => {
            entry.filters.push(['eq', column, value])
            return chain
          },
          in: (column: string, value: unknown) => {
            entry.filters.push(['in', column, value])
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
import { confirmTicketTransfer, markTicketOrder } from '@/lib/ticketing/actions'
import { applyPayment } from '@/lib/ticketing/settle'
import { factoryPermissions } from './_permissions'

/** Sin pagar, con el lugar vencido hace rato y la función en 2027. */
const UNPAID: OrderRow = {
  branch_id: ALTA,
  status: 'rejected',
  event_date: '2027-03-17',
  total_cents: 4_000_000,
  mp_payment_id: null,
  mp_payment_type: null,
  reservation_id: null,
  hold_expires_at: '2026-11-25T23:39:00.000Z',
  dismissed_reason: null,
}

beforeEach(() => {
  state.role = 'host'
  state.order = { ...UNPAID }
  state.scope = { branches: [branch(ALTA, 'Alta')], unrestricted: false }
  state.updateResult = { data: { id: 'x' }, error: null }
  state.updates = []
  vi.mocked(logAudit).mockClear()
  vi.mocked(applyPayment).mockClear()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('markTicketOrder', () => {
  it('la anfitriona marca «Ya pagó»: solo la marca, con quién y cuándo, y queda auditado', async () => {
    const result = await markTicketOrder('bar', { order_id: ORDER_ID, reason: 'paid_elsewhere' })
    expect(result).toEqual({ ok: true, message: 'Listo: «Ya pagó». Salió de «Por confirmar».' })
    expect(state.updates).toHaveLength(1)
    const [update] = state.updates
    expect(update?.table).toBe('ticket_orders')
    expect(update?.values).toMatchObject({ dismissed_reason: 'paid_elsewhere', dismissed_by: USER })
    expect(Object.keys(update?.values ?? {}).sort()).toEqual([
      'dismissed_at',
      'dismissed_by',
      'dismissed_reason',
    ])
    expect(update?.filters).toEqual([
      ['eq', 'tenant_id', TENANT],
      ['eq', 'id', ORDER_ID],
      // Si Mercado Pago la aprobó en el medio, no se toca.
      ['in', 'status', ['pending', 'rejected']],
    ])
    expect(logAudit).toHaveBeenCalledWith({
      tenantId: TENANT,
      userId: USER,
      action: 'ticket_order.marked_paid_elsewhere',
      entity: 'ticket_order',
      entityId: ORDER_ID,
      payload: { from: null, to: 'paid_elsewhere', status: 'rejected', source: 'ventas_online' },
    })
  })

  it('el dueño marca «No pagó» y después lo deshace', async () => {
    state.role = 'owner'
    expect(await markTicketOrder('bar', { order_id: ORDER_ID, reason: 'not_paid' })).toEqual({
      ok: true,
      message: 'Listo: «No pagó». Salió de «Por confirmar».',
    })
    state.order = { ...UNPAID, dismissed_reason: 'not_paid' }
    expect(await markTicketOrder('bar', { order_id: ORDER_ID, reason: null })).toEqual({
      ok: true,
      message: 'Listo: volvió a «Por confirmar».',
    })
    expect(state.updates[1]?.values).toEqual({
      dismissed_reason: null,
      dismissed_at: null,
      dismissed_by: null,
    })
    expect(vi.mocked(logAudit).mock.calls.map(([entry]) => entry.action)).toEqual([
      'ticket_order.marked_not_paid',
      'ticket_order.mark_undone',
    ])
  })

  it('lo que ya estaba: no escribe ni audita', async () => {
    state.order = { ...UNPAID, dismissed_reason: 'paid_elsewhere' }
    expect(
      (await markTicketOrder('bar', { order_id: ORDER_ID, reason: 'paid_elsewhere' })).ok,
    ).toBe(true)
    state.order = { ...UNPAID }
    expect(await markTicketOrder('bar', { order_id: ORDER_ID, reason: null })).toEqual({
      ok: true,
      message: 'Ya estaba en «Por confirmar».',
    })
    expect(state.updates).toEqual([])
    expect(logAudit).not.toHaveBeenCalled()
  })

  it('mientras paga no se marca: Mercado Pago todavía la puede aprobar', async () => {
    state.order = { ...UNPAID, hold_expires_at: new Date(Date.now() + 10 * 60_000).toISOString() }
    expect(await markTicketOrder('bar', { order_id: ORDER_ID, reason: 'not_paid' })).toEqual({
      ok: false,
      message: 'Todavía está pagando: esperá a que se le venza el lugar.',
    })
    expect(state.updates).toEqual([])
  })

  it('una paga no se marca (y lo dice bien); una devuelta, tampoco', async () => {
    state.order = { ...UNPAID, status: 'approved' }
    expect(await markTicketOrder('bar', { order_id: ORDER_ID, reason: 'paid_elsewhere' })).toEqual({
      ok: true,
      message: 'Esa compra ya está paga: no hace falta marcarla.',
    })
    state.order = { ...UNPAID, status: 'refunded' }
    expect((await markTicketOrder('bar', { order_id: ORDER_ID, reason: 'not_paid' })).ok).toBe(
      false,
    )
    expect(state.updates).toEqual([])
  })

  it('de una sucursal que no tiene asignada, no', async () => {
    state.order = { ...UNPAID, branch_id: CERRO }
    expect(await markTicketOrder('bar', { order_id: ORDER_ID, reason: 'not_paid' })).toEqual({
      ok: false,
      message: 'Esa compra es de una sucursal que no tenés asignada.',
    })
    expect(state.updates).toEqual([])
  })

  it.each(['cashier', 'waiter', 'kitchen', 'editor'])('%s no puede marcar', async (role) => {
    state.role = role
    expect(await markTicketOrder('bar', { order_id: ORDER_ID, reason: 'paid_elsewhere' })).toEqual({
      ok: false,
      message: 'Tu usuario no puede marcar compras. Pedíselo a un dueño.',
    })
    expect(state.updates).toEqual([])
  })

  it('valida lo que llega (zod)', async () => {
    for (const input of [
      { order_id: 'no-es-un-id', reason: 'not_paid' },
      { order_id: ORDER_ID, reason: 'cualquiera' },
    ]) {
      expect(
        await markTicketOrder('bar', input as unknown as Parameters<typeof markTicketOrder>[1]),
      ).toEqual({ ok: false, message: 'Compra inválida.' })
    }
    expect(state.updates).toEqual([])
  })

  it('si la base no la toca (se pagó en el medio), lo dice y no audita', async () => {
    state.updateResult = { data: null, error: null }
    expect(await markTicketOrder('bar', { order_id: ORDER_ID, reason: 'not_paid' })).toEqual({
      ok: false,
      message: 'No pudimos guardar el cambio. Probá de nuevo.',
    })
    expect(logAudit).not.toHaveBeenCalled()
  })
})

describe('confirmTicketTransfer con una marca', () => {
  it('no confirma una compra marcada: primero «Deshacer»', async () => {
    state.order = { ...UNPAID, dismissed_reason: 'paid_elsewhere' }
    expect(await confirmTicketTransfer('bar', ORDER_ID)).toEqual({
      ok: false,
      message: 'Esa compra está marcada «Ya pagó». Tocá «Deshacer» y confirmala.',
    })
    expect(applyPayment).not.toHaveBeenCalled()
  })
})
