import { randomUUID } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  createUserClient,
  deleteUser,
  getServiceClient,
  RLS_TESTS_ENABLED,
  uniqueEmail,
  uniqueSlug,
} from './setup'

/**
 * Las horas extra (migración `horas_extra_encargados`, 14/12/2026): el encargado las carga al cerrar el turno en sus
 * sucursales y no ve nada más; el socio ve todo el bar y Sueldos las cuenta; la contadora mira; el mozo y otro bar, nada.
 * Si se le pagó del cajón de un turno abierto, se anota además el retiro de la caja. Corre contra el Supabase local del
 * job `rls`.
 */

const describeIfRls = RLS_TESTS_ENABLED ? describe : describe.skip

type UserCtx = Awaited<ReturnType<typeof createUserClient>>

function cordobaNow(): Date {
  return new Date(Date.now() - 3 * 60 * 60 * 1000)
}

/** El día de servicio de hoy (hasta las 5 de la mañana sigue siendo ayer). */
function serviceDay(): string {
  return new Date(cordobaNow().getTime() - 5 * 60 * 60 * 1000).toISOString().slice(0, 10)
}

function daysAgo(n: number): string {
  const day = new Date(`${serviceDay()}T12:00:00Z`)
  day.setUTCDate(day.getUTCDate() - n)
  return day.toISOString().slice(0, 10)
}

async function createTenant(name: string, ownerId: string): Promise<string> {
  const service = getServiceClient()
  // El flag va en el alta: `feature_flags` no se cambia con un update (solo un superadmin).
  const { data, error } = await service
    .from('tenants')
    .insert({ name, slug: uniqueSlug('acc-horas'), feature_flags: { accounting: true, pos: true } })
    .select('id')
    .single()
  if (error || !data) throw new Error(`create tenant failed: ${error?.message}`)
  const tenantId = (data as { id: string }).id
  const { error: memberError } = await service
    .from('memberships')
    .insert({ tenant_id: tenantId, user_id: ownerId, role: 'owner' })
  if (memberError) throw new Error(`create membership failed: ${memberError.message}`)
  return tenantId
}

async function bootstrap(client: SupabaseClient, tenantId: string, cuit: string): Promise<void> {
  const now = cordobaNow()
  const booksStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 2, 1))
    .toISOString()
    .slice(0, 10)
  const { error } = await client.rpc('acc_bootstrap', {
    p_tenant_id: tenantId,
    p_payload: {
      settings: {
        legal_name: 'Bar de las horas extra SAS',
        cuit,
        books_start_date: booksStart,
        iva_condition: 'responsable_inscripto',
        fiscal_year_end_month: 12,
      },
      treasuries: [{ key: 'cash_main', name: 'Caja', kind: 'cash' }],
      sales: { enabled_methods: ['cash'], sales_points: [{ number: 5 }] },
    },
  })
  if (error) throw new Error(`acc_bootstrap failed: ${error.message}`)
}

async function member(tenantId: string, user: UserCtx, role: string): Promise<void> {
  // Con la service role la guarda del encargado (`encargado_requires_acc_admin`) no aplica: no hay quién inserta.
  const { error } = await getServiceClient()
    .from('memberships')
    .insert({ tenant_id: tenantId, user_id: user.userId, role })
  if (error) throw new Error(`membership ${role} failed: ${error.message}`)
}

async function employee(tenantId: string, branchId: string, name: string): Promise<string> {
  const { data, error } = await getServiceClient()
    .from('acc_employees')
    .insert({ tenant_id: tenantId, branch_id: branchId, name, active: true })
    .select('id')
    .single()
  if (error || !data) throw new Error(`employee failed: ${error?.message}`)
  return (data as { id: string }).id
}

describeIfRls('Horas extra: el encargado carga en su sucursal, el socio controla', () => {
  let owner: UserCtx
  let ownerB: UserCtx
  let encargado: UserCtx
  let waiter: UserCtx
  let accountant: UserCtx
  let tenant: string
  let tenantB: string
  let alta: string
  let cerro: string
  let ana: string
  let bruno: string
  let anaB: string
  let shift: string

  const save = (user: UserCtx, entry: Record<string, unknown>, tenantId = tenant) =>
    user.client.rpc('acc_overtime_save', { p_tenant_id: tenantId, p_entry: entry })

  beforeAll(async () => {
    owner = await createUserClient({ email: uniqueEmail('horasOwn') })
    ownerB = await createUserClient({ email: uniqueEmail('horasOwnB') })
    encargado = await createUserClient({ email: uniqueEmail('horasEnc') })
    waiter = await createUserClient({ email: uniqueEmail('horasMozo') })
    accountant = await createUserClient({ email: uniqueEmail('horasCont') })
    tenant = await createTenant('Bar de las horas extra', owner.userId)
    tenantB = await createTenant('Otro bar', ownerB.userId)
    await bootstrap(owner.client, tenant, '30718760034')
    await bootstrap(ownerB.client, tenantB, '30718760042')

    const service = getServiceClient()
    const main = await service
      .from('branches')
      .select('id')
      .eq('tenant_id', tenant)
      .eq('is_default', true)
      .single()
    if (main.error || !main.data) throw new Error(`main branch failed: ${main.error?.message}`)
    alta = (main.data as { id: string }).id
    const second = await service
      .from('branches')
      .insert({ tenant_id: tenant, name: 'Cerro', slug: 'cerro', color: '#a8452d', position: 1 })
      .select('id')
      .single()
    if (second.error || !second.data) throw new Error(`cerro failed: ${second.error?.message}`)
    cerro = (second.data as { id: string }).id
    const mainB = await service
      .from('branches')
      .select('id')
      .eq('tenant_id', tenantB)
      .eq('is_default', true)
      .single()
    if (mainB.error || !mainB.data) throw new Error(`main B failed: ${mainB.error?.message}`)

    await member(tenant, encargado, 'cashier')
    await member(tenant, waiter, 'waiter')
    await member(tenant, accountant, 'accountant')
    // El encargado trabaja en el Cerro.
    const mb = await service
      .from('membership_branches')
      .insert({ tenant_id: tenant, user_id: encargado.userId, branch_id: cerro })
    if (mb.error) throw new Error(`membership branch failed: ${mb.error.message}`)

    ana = await employee(tenant, alta, 'Ana de Alta Córdoba')
    bruno = await employee(tenant, cerro, 'Bruno del Cerro')
    anaB = await employee(tenantB, (mainB.data as { id: string }).id, 'Ana de otro bar')

    // La caja del Cerro con su turno abierto (hoy).
    const register = await service
      .from('pos_registers')
      .insert({ tenant_id: tenant, branch_id: cerro, name: 'Caja del Cerro' })
      .select('id')
      .single()
    if (register.error || !register.data)
      throw new Error(`register failed: ${register.error?.message}`)
    const opened = await service
      .from('pos_shifts')
      .insert({
        tenant_id: tenant,
        branch_id: cerro,
        register_id: (register.data as { id: string }).id,
        service_day: serviceDay(),
        label: 'Noche',
        status: 'open',
        is_practice: false,
        opened_by_name: 'Simón',
        opening_float_cents: 0,
      })
      .select('id')
      .single()
    if (opened.error || !opened.data) throw new Error(`shift failed: ${opened.error?.message}`)
    shift = (opened.data as { id: string }).id
  })

  afterAll(async () => {
    // Primero el bar (cascada), después las personas.
    const service = getServiceClient()
    await service.from('tenants').delete().eq('id', tenant)
    await service.from('tenants').delete().eq('id', tenantB)
    for (const user of [owner, ownerB, encargado, waiter, accountant]) await deleteUser(user.userId)
  })

  it('el Encargado trae el permiso de fábrica; el mozo no', async () => {
    const perms = async (user: UserCtx) =>
      (await user.client.rpc('my_permissions', { p_tenant: tenant })).data as string[]
    expect(await perms(encargado)).toContain('overtime')
    expect(await perms(waiter)).not.toContain('overtime')
  })

  it('el encargado carga en el Cerro, no en Alta Córdoba', async () => {
    const ok = await save(encargado, {
      branch_id: cerro,
      employee_id: bruno,
      day: daysAgo(1),
      hours: 2,
      amount_cents: 1_000_000,
      note: 'Se quedó a cerrar',
      idempotency_key: 'rls-horas-0001',
    })
    expect(ok.error).toBeNull()
    const again = await save(encargado, {
      branch_id: cerro,
      employee_id: bruno,
      day: daysAgo(1),
      hours: 2,
      amount_cents: 1_000_000,
      idempotency_key: 'rls-horas-0001',
    })
    expect((again.data as { duplicate: boolean }).duplicate).toBe(true)

    const other = await save(encargado, {
      branch_id: alta,
      employee_id: ana,
      day: daysAgo(1),
      hours: 1,
      amount_cents: 500_000,
    })
    expect(other.error?.message).toContain('branch_forbidden')
  })

  it('el mozo, la contadora y un dueño de otro bar no cargan', async () => {
    const entry = {
      branch_id: alta,
      employee_id: ana,
      day: daysAgo(1),
      hours: 1,
      amount_cents: 500_000,
    }
    expect((await save(waiter, entry)).error?.code).toBe('42501')
    expect((await save(accountant, entry)).error?.code).toBe('42501')
    expect((await save(ownerB, entry)).error?.code).toBe('42501')
    // Ni con alguien de su bar en el bar de otro.
    expect(
      (await save(encargado, { ...entry, employee_id: anaB, branch_id: cerro }, tenantB)).error
        ?.code,
    ).toBe('42501')
  })

  it('el socio carga en cualquier sucursal (y Sueldos la cuenta desde que se carga)', async () => {
    const { error } = await save(owner, {
      branch_id: alta,
      employee_id: ana,
      day: daysAgo(2),
      hours: 1.5,
      amount_cents: 750_000,
    })
    expect(error).toBeNull()
    const report = await owner.client.rpc('acc_report_payroll', {
      p_tenant_id: tenant,
      p_month: `${daysAgo(2).slice(0, 7)}-01`,
    })
    expect(report.error).toBeNull()
    const employees = (
      report.data as { employees: Array<{ id: string; pending_overtime: unknown[] }> }
    ).employees
    const anaRow = employees.find((e) => e.id === ana)
    expect(anaRow?.pending_overtime).toEqual([
      expect.objectContaining({ amount_cents: 750000, hours: 1.5, branch_id: alta }),
    ])
  })

  it('cada uno lee lo suyo: el encargado su sucursal, el socio y la contadora todo, el mozo y otro bar nada', async () => {
    const rows = async (user: UserCtx) => {
      const { data, error } = await user.client
        .from('acc_overtime')
        .select('branch_id')
        .eq('tenant_id', tenant)
      expect(error).toBeNull()
      return (data as Array<{ branch_id: string }>).map((row) => row.branch_id)
    }
    expect(new Set(await rows(encargado))).toEqual(new Set([cerro]))
    expect((await rows(owner)).length).toBeGreaterThanOrEqual(2)
    expect((await rows(accountant)).length).toBe((await rows(owner)).length)
    expect(await rows(waiter)).toEqual([])
    expect(await rows(ownerB)).toEqual([])
    // Y nadie escribe directo: todo pasa por las funciones.
    const direct = await owner.client
      .from('acc_overtime')
      .update({ hours: 9 })
      .eq('tenant_id', tenant)
    expect(direct.error).not.toBeNull()
  })

  it('el control del mes: el encargado ve el Cerro; pedir Alta Córdoba no se puede', async () => {
    const month = `${daysAgo(1).slice(0, 7)}-01`
    const mine = await encargado.client.rpc('acc_overtime_report', {
      p_tenant_id: tenant,
      p_month: month,
    })
    expect(mine.error).toBeNull()
    const report = mine.data as {
      level: string
      events: Array<{ branch_id: string; can_pass: boolean }>
    }
    expect(report.level).toBe('staff')
    expect(report.events.every((e) => e.branch_id === cerro)).toBe(true)
    expect(report.events.every((e) => e.can_pass === false)).toBe(true)
    const theirs = await encargado.client.rpc('acc_overtime_report', {
      p_tenant_id: tenant,
      p_month: month,
      p_branch_id: alta,
    })
    expect(theirs.error?.code).toBe('42501')
    const read = await accountant.client.rpc('acc_overtime_report', {
      p_tenant_id: tenant,
      p_month: month,
    })
    expect((read.data as { level: string }).level).toBe('read')
    expect(
      (await waiter.client.rpc('acc_overtime_report', { p_tenant_id: tenant, p_month: month }))
        .error?.code,
    ).toBe('42501')
  })

  it('del cajón: se anota también el retiro, una sola vez; anularla lo anula', async () => {
    const key = `rls-caja-${randomUUID().slice(0, 8)}`
    const entry = {
      employee_id: bruno,
      hours: 3,
      amount_cents: 1_500_000,
      shift_id: shift,
      idempotency_key: key,
    }
    const first = await save(encargado, entry)
    expect(first.error).toBeNull()
    const { id, movement_id: movementId } = first.data as { id: string; movement_id: string }
    expect(movementId).toBeTruthy()
    const second = await save(encargado, entry)
    expect((second.data as { duplicate: boolean }).duplicate).toBe(true)

    const service = getServiceClient()
    const moves = await service
      .from('pos_cash_movements')
      .select('id, purpose, amount_cents')
      .eq('shift_id', shift)
    expect(moves.data).toEqual([{ id: movementId, purpose: 'overtime', amount_cents: 1500000 }])

    // Lo que salió del cajón no cambia de monto desde acá.
    const changed = await save(encargado, { id, hours: 3, amount_cents: 1_600_000 })
    expect(changed.error?.message).toContain('overtime_from_register')
    // Las horas sí.
    expect((await save(encargado, { id, hours: 2.5, amount_cents: 1_500_000 })).error).toBeNull()

    const voided = await encargado.client.rpc('acc_overtime_void', {
      p_tenant_id: tenant,
      p_id: id,
      p_reason: 'Era para mañana',
    })
    expect(voided.error).toBeNull()
    const move = await service
      .from('pos_cash_movements')
      .select('voided_at')
      .eq('id', movementId)
      .single()
    expect((move.data as { voided_at: string | null }).voided_at).not.toBeNull()
  })

  it('pasarla a los libros y «no va» son de los socios', async () => {
    const { data } = await owner.client
      .from('acc_overtime')
      .select('id')
      .eq('tenant_id', tenant)
      .eq('employee_id', ana)
      .limit(1)
      .single()
    const id = (data as { id: string }).id
    const asStaff = await encargado.client.rpc('acc_overtime_dismiss', {
      p_tenant_id: tenant,
      p_id: id,
    })
    expect(asStaff.error?.code).toBe('42501')
    const link = await encargado.client.rpc('acc_overtime_link', {
      p_tenant_id: tenant,
      p_id: id,
      p_client_ref: randomUUID(),
    })
    expect(link.error?.code).toBe('42501')
    expect(
      (await owner.client.rpc('acc_overtime_dismiss', { p_tenant_id: tenant, p_id: id })).error,
    ).toBeNull()
  })
})
