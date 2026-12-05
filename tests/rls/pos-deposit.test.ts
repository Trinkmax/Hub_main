import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  createUserClient,
  deleteUser,
  getServiceClient,
  RLS_TESTS_ENABLED,
  uniqueEmail,
  uniqueSlug,
} from './setup'

const describeIfRls = RLS_TESTS_ENABLED ? describe : describe.skip

type User = Awaited<ReturnType<typeof createUserClient>>
type Numbers = {
  subtotal_cents: number
  discount_cents: number
  deposit_cents: number
  remaining_cents: number
}

/**
 * La seña que se descuenta de la cuenta aunque la mesa no tenga reserva (migración `sena_en_la_cuenta`, 04/12/2026), con
 * sesiones de verdad: quién puede, que no sea un descuento y que no se pase de la cuenta.
 */
describeIfRls('Seña cargada en la cuenta', () => {
  let owner: User
  let cashier: User
  let waiter: User
  let stranger: User
  let tenantId: string
  let sessionId: string

  const set = (who: User, cents: number, method: string | null = 'transfer') =>
    who.client.rpc('pos_set_deposit', {
      p_session_id: sessionId,
      p_cents: cents,
      p_method: method,
    })
  const numbers = async (): Promise<Numbers> => {
    const { data, error } = await owner.client.rpc('pos_bill', { p_session_id: sessionId })
    expect(error).toBeNull()
    return (data as { bill: Numbers }).bill
  }

  beforeAll(async () => {
    const service = getServiceClient()
    owner = await createUserClient({ email: uniqueEmail('sena-owner') })
    cashier = await createUserClient({ email: uniqueEmail('sena-caja') })
    waiter = await createUserClient({ email: uniqueEmail('sena-mozo') })
    stranger = await createUserClient({ email: uniqueEmail('sena-ajeno') })
    // El punto de venta prendido va en el INSERT: el UPDATE de `feature_flags` lo bloquea el guard.
    const { data: tenant, error: tenantError } = await service
      .from('tenants')
      .insert({ name: 'Seña', slug: uniqueSlug('sena'), feature_flags: { pos: true } })
      .select('id')
      .single()
    if (tenantError || !tenant) throw new Error(`tenant failed: ${tenantError?.message}`)
    tenantId = tenant.id
    const members = await service.from('memberships').insert([
      { tenant_id: tenantId, user_id: owner.userId, role: 'owner' },
      { tenant_id: tenantId, user_id: cashier.userId, role: 'cashier' },
      { tenant_id: tenantId, user_id: waiter.userId, role: 'waiter' },
    ])
    expect(members.error).toBeNull()
    const { data: branch } = await service
      .from('branches')
      .select('id')
      .eq('tenant_id', tenantId)
      .eq('is_default', true)
      .single()
    const { data: table, error: tableError } = await service
      .from('physical_tables')
      .insert({ tenant_id: tenantId, branch_id: branch?.id, label: 'S1', capacity: 4 })
      .select('id')
      .single()
    expect(tableError).toBeNull()
    const { data: category } = await service
      .from('menu_categories')
      .insert({ tenant_id: tenantId, name: 'Hamburguesas', position: 0 })
      .select('id')
      .single()
    const { data: item } = await service
      .from('menu_items')
      .insert({
        tenant_id: tenantId,
        category_id: category?.id,
        name: 'Burger',
        price_cents: 1_750_000,
        position: 0,
      })
      .select('id')
      .single()
    const opened = await waiter.client.rpc('pos_open_table', {
      p_table_id: table?.id,
      p_party_size: 2,
    })
    expect(opened.error).toBeNull()
    sessionId = (opened.data as { session_id: string }).session_id
    const order = await waiter.client.rpc('pos_send_order', {
      p_session_id: sessionId,
      p_items: [{ menu_item_id: item?.id, quantity: 2 }],
      p_fire: true,
      p_course: 1,
      p_idempotency_key: randomUUID(),
    })
    expect(order.error).toBeNull()
  }, 60_000)

  afterAll(async () => {
    const service = getServiceClient()
    if (tenantId) await service.from('tenants').delete().eq('id', tenantId)
    for (const user of [owner, cashier, waiter, stranger]) if (user) await deleteUser(user.userId)
  })

  it('el mozo y quien no es del bar no la cargan', async () => {
    expect((await set(waiter, 400_000)).error?.message).toContain('forbidden')
    expect((await set(stranger, 400_000)).error).not.toBeNull()
    expect((await numbers()).deposit_cents).toBe(0)
  })

  it('el encargado la descuenta: es seña, no descuento', async () => {
    expect((await set(cashier, 400_000)).error).toBeNull()
    expect(await numbers()).toMatchObject({
      subtotal_cents: 3_500_000,
      discount_cents: 0,
      deposit_cents: 400_000,
      remaining_cents: 3_100_000,
    })
  })

  it('cambiarla la reemplaza, y no puede pasarse de lo que falta', async () => {
    expect((await set(cashier, 500_000, 'cash')).error).toBeNull()
    expect((await numbers()).deposit_cents).toBe(500_000)
    expect((await set(cashier, 3_600_000)).error?.message).toContain('deposit_exceeds_remaining')
    expect((await numbers()).deposit_cents).toBe(500_000)
  })

  it('con 0 se saca', async () => {
    expect((await set(owner, 0, null)).error).toBeNull()
    expect((await numbers()).remaining_cents).toBe(3_500_000)
  })
})
