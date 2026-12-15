/**
 * Las acciones de las horas extra (14/12/2026), con la base y la sesión simuladas: quién puede, qué se manda, cómo se
 * dicen los errores, y el camino de la caja del salón (el retiro «hora extra» con sus horas), con su vuelta a lo de
 * siempre cuando la base no la deja ir por Horas extra.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }))
vi.mock('@/lib/audit', () => ({ logAudit: vi.fn() }))
vi.mock('@/lib/jobs/queue', () => ({ enqueueJob: vi.fn() }))
vi.mock('@/lib/tenant', async (original) => ({
  ...(await original<typeof import('@/lib/tenant')>()),
  requireTenantAccess: vi.fn(),
}))

import { dismissOvertime, saveOvertime, voidOvertime } from '@/lib/accounting/actions/overtime'
import { logAudit } from '@/lib/audit'
import { cashMovement } from '@/lib/pos/cash/actions'
import { createClient } from '@/lib/supabase/server'
import { requireTenantAccess } from '@/lib/tenant'
import type { TenantRole } from '@/lib/tenant/types'
import { factoryPermissions } from './_permissions'

const SLUG = 'hub'
const TENANT = '00000000-0000-4000-8000-0000000000aa'
const CERRO = '00000000-0000-4000-8000-000000000902'
const BRUNO = '00000000-0000-4000-8000-000000000011'
const SHIFT = '00000000-0000-4000-8000-000000000070'
const ENTRY = '00000000-0000-4000-8000-000000000001'
const MOVE = '00000000-0000-4000-8000-000000000501'

type RpcResult = { data: unknown; error: unknown }
const rpc = vi.fn<(fn: string, args: Record<string, unknown>) => Promise<RpcResult>>()

function as(role: TenantRole, accounting: Record<string, unknown> = {}) {
  vi.mocked(requireTenantAccess).mockResolvedValue({
    role,
    permissions: factoryPermissions(role),
    tenant: { id: TENANT, slug: SLUG, feature_flags: { pos: true, accounting: true } },
    user: { id: '00000000-0000-4000-8000-0000000000cc', email: 'x@y.test' },
    isPlatformAdmin: false,
    accounting: {
      enabled: true,
      setUp: true,
      read: false,
      write: false,
      admin: false,
      canSetUp: false,
      ...accounting,
    },
  } as never)
}

beforeEach(() => {
  rpc.mockReset()
  vi.mocked(logAudit).mockReset()
  vi.mocked(createClient).mockResolvedValue({ rpc } as never)
})

const ENTRY_INPUT = {
  branchId: CERRO,
  employeeId: BRUNO,
  day: '2026-12-13',
  hours: 2,
  amountCents: 1_000_000,
  note: 'Cerró la cocina',
  idempotencyKey: 'clave-0001',
}

describe('cargar', () => {
  it('el encargado carga: va todo a la base, con los nombres de la base', async () => {
    as('cashier')
    rpc.mockResolvedValue({ data: { id: ENTRY, duplicate: false, movement_id: null }, error: null })
    const result = await saveOvertime(SLUG, ENTRY_INPUT)
    expect(result).toMatchObject({
      ok: true,
      data: { id: ENTRY, duplicate: false, movementId: null },
    })
    expect(rpc).toHaveBeenCalledWith('acc_overtime_save', {
      p_tenant_id: TENANT,
      p_entry: {
        id: null,
        branch_id: CERRO,
        employee_id: BRUNO,
        day: '2026-12-13',
        hours: 2,
        amount_cents: 1_000_000,
        note: 'Cerró la cocina',
        shift_id: null,
        idempotency_key: 'clave-0001',
      },
    })
  })

  it('el mozo y un dueño sin acceso a Administración no: ni se llama a la base', async () => {
    as('waiter')
    expect((await saveOvertime(SLUG, ENTRY_INPUT)).ok).toBe(false)
    as('owner')
    expect((await saveOvertime(SLUG, ENTRY_INPUT)).ok).toBe(false)
    expect(rpc).not.toHaveBeenCalled()
  })

  it('una nueva sin la caja pide sucursal y día', async () => {
    as('cashier')
    const result = await saveOvertime(SLUG, { ...ENTRY_INPUT, branchId: null })
    expect(result).toMatchObject({ ok: false, fieldErrors: { branchId: 'Elegí en qué sucursal.' } })
    expect(rpc).not.toHaveBeenCalled()
  })

  it('los errores de la base llegan dichos para quien carga', async () => {
    as('cashier')
    rpc.mockResolvedValue({
      data: null,
      error: { code: '55000', message: 'shift_not_open', details: null },
    })
    const shift = await saveOvertime(SLUG, {
      ...ENTRY_INPUT,
      shiftId: SHIFT,
      branchId: null,
      day: null,
    })
    expect(shift).toMatchObject({
      ok: false,
      message: expect.stringContaining('turno de la caja ya cerró'),
    })

    rpc.mockResolvedValue({
      data: null,
      error: { code: 'P0001', message: 'invalid_payload', details: '{"field":"day"}' },
    })
    const day = await saveOvertime(SLUG, ENTRY_INPUT)
    expect(day).toMatchObject({ ok: false, fieldErrors: { day: expect.any(String) } })

    rpc.mockResolvedValue({
      data: null,
      error: { code: 'P0001', message: 'overtime_in_books', details: null },
    })
    const books = await saveOvertime(SLUG, { ...ENTRY_INPUT, id: ENTRY })
    expect(books).toMatchObject({
      ok: false,
      message: expect.stringContaining('ya está en los libros'),
    })
  })
})

describe('anular y «no va a los libros»', () => {
  it('anular pide un motivo de verdad', async () => {
    as('cashier')
    expect((await voidOvertime(SLUG, { id: ENTRY, reason: 'x' })).ok).toBe(false)
    expect(rpc).not.toHaveBeenCalled()
    rpc.mockResolvedValue({ data: { id: ENTRY, duplicate: false }, error: null })
    expect(await voidOvertime(SLUG, { id: ENTRY, reason: 'Estaba repetida' })).toMatchObject({
      ok: true,
    })
    expect(rpc).toHaveBeenCalledWith('acc_overtime_void', {
      p_tenant_id: TENANT,
      p_id: ENTRY,
      p_reason: 'Estaba repetida',
    })
  })

  it('«no va a los libros» es de los socios', async () => {
    as('cashier')
    expect((await dismissOvertime(SLUG, { id: ENTRY })).ok).toBe(false)
    expect(rpc).not.toHaveBeenCalled()
    as('owner', { read: true, write: true, buyRead: true, buyWrite: true, scope: 'full' })
    rpc.mockResolvedValue({ data: null, error: null })
    expect(await dismissOvertime(SLUG, { id: ENTRY })).toMatchObject({ ok: true })
  })
})

describe('la caja del salón: «Sacar plata › Hora extra» con sus horas', () => {
  const MOVE_INPUT = {
    shiftId: SHIFT,
    kind: 'out' as const,
    amountCents: 1_500_000,
    reason: null,
    purpose: 'overtime' as const,
    employeeId: BRUNO,
    hours: 2.5,
    idempotencyKey: 'clave-caja-0001',
  }

  it('va por Horas extra: el retiro y el renglón en una vuelta', async () => {
    as('cashier')
    rpc.mockResolvedValue({ data: { id: ENTRY, duplicate: false, movement_id: MOVE }, error: null })
    const result = await cashMovement(SLUG, MOVE_INPUT)
    // Dice que quedó en Horas extra: la caja muestra «con sus horas» solo entonces.
    expect(result).toEqual({
      ok: true,
      data: { movement_id: MOVE, duplicate: false, overtime: true },
    })
    expect(rpc).toHaveBeenCalledTimes(1)
    expect(rpc).toHaveBeenCalledWith('acc_overtime_save', {
      p_tenant_id: TENANT,
      p_entry: {
        employee_id: BRUNO,
        hours: 2.5,
        amount_cents: 1_500_000,
        note: null,
        shift_id: SHIFT,
        idempotency_key: 'clave-caja-0001',
      },
    })
    // El registro de la caja dice las horas, sin nombres.
    expect(vi.mocked(logAudit).mock.calls[0]?.[0]).toMatchObject({
      action: 'pos.cash_out',
      payload: { purpose: 'overtime', employee_id: BRUNO, hours: 2.5 },
    })
  })

  it('si la base no la deja ir por Horas extra (el rol no las carga), se anota como siempre', async () => {
    as('cashier')
    rpc
      .mockResolvedValueOnce({
        data: null,
        error: { code: '42501', message: 'forbidden', details: null },
      })
      .mockResolvedValueOnce({ data: { movement_id: MOVE, duplicate: false }, error: null })
    const result = await cashMovement(SLUG, MOVE_INPUT)
    expect(result).toEqual({ ok: true, data: { movement_id: MOVE, duplicate: false } })
    expect(rpc.mock.calls.map(([fn]) => fn)).toEqual(['acc_overtime_save', 'pos_cash_move'])
    expect(rpc.mock.calls[1]?.[1]).toMatchObject({ p_purpose: 'overtime', p_employee_id: BRUNO })
  })

  it('lo mismo con la base de antes (sin la función) y en el carril de práctica', async () => {
    as('cashier')
    rpc
      .mockResolvedValueOnce({
        data: null,
        error: { code: 'PGRST202', message: 'not found', details: null },
      })
      .mockResolvedValueOnce({ data: { movement_id: MOVE, duplicate: false }, error: null })
    expect((await cashMovement(SLUG, MOVE_INPUT)).ok).toBe(true)
    rpc
      .mockResolvedValueOnce({
        data: null,
        error: { code: 'P0001', message: 'invalid_payload', details: '{"field":"shift_id"}' },
      })
      .mockResolvedValueOnce({ data: { movement_id: MOVE, duplicate: false }, error: null })
    expect((await cashMovement(SLUG, MOVE_INPUT)).ok).toBe(true)
    expect(rpc.mock.calls.filter(([fn]) => fn === 'pos_cash_move')).toHaveLength(2)
  })

  it('si la base dice que sí pero sin retiro, no se sigue por otro lado (sacaría dos veces)', async () => {
    as('cashier')
    rpc.mockResolvedValue({ data: { id: ENTRY, duplicate: false, movement_id: null }, error: null })
    const result = await cashMovement(SLUG, MOVE_INPUT)
    expect(result).toMatchObject({ ok: false, message: expect.stringContaining('cinta') })
    expect(rpc).toHaveBeenCalledTimes(1)
  })

  it('un error de verdad (el turno ya cerró) no se tapa: no saca la plata por otro lado', async () => {
    as('cashier')
    rpc.mockResolvedValue({
      data: null,
      error: { code: '55000', message: 'shift_not_open', details: null },
    })
    const result = await cashMovement(SLUG, MOVE_INPUT)
    expect(result).toMatchObject({ ok: false, code: 'shift_not_open' })
    expect(rpc).toHaveBeenCalledTimes(1)
  })

  it('sin horas (o para otra cosa), el retiro de siempre', async () => {
    as('cashier')
    rpc.mockResolvedValue({ data: { movement_id: MOVE, duplicate: false }, error: null })
    await cashMovement(SLUG, { ...MOVE_INPUT, hours: null })
    await cashMovement(SLUG, { ...MOVE_INPUT, purpose: 'advance' })
    expect(rpc.mock.calls.map(([fn]) => fn)).toEqual(['pos_cash_move', 'pos_cash_move'])
  })
})
