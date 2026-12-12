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
type Snapshot = {
  session: { status: string }
  bill: { due_cents: number; remaining_cents: number; discount_cents: number }
  lines: { id: string; name: string }[]
  payments: { amount_cents: number; discount_cents: number; status: string }[]
}

/**
 * El descuento fijo de la mesa, cobro por cobro (migración `descuento_por_cobro`, 12/12/2026), con sesiones de verdad. La mesa
 * que cobraba mal en la revisión: 2 hamburguesas en 2x1 solo en efectivo, 3 tragos y $ 10.000 de descuento a la mesa.
 */
describeIfRls('Descuento de la mesa en cada cobro', () => {
  let cashier: User
  let waiter: User
  let tenantId: string
  let sessionId: string
  let burger: string
  let drink: string

  const bill = async (): Promise<Snapshot> => {
    const { data, error } = await waiter.client.rpc('pos_bill', { p_session_id: sessionId })
    expect(error).toBeNull()
    return data as unknown as Snapshot
  }
  const charge = (method: string, cents: number, extra: Record<string, unknown> = {}) =>
    waiter.client.rpc('pos_charge', {
      p_session_id: sessionId,
      p_method: method,
      p_amount_cents: cents,
      p_idempotency_key: randomUUID(),
      ...extra,
    })

  beforeAll(async () => {
    const service = getServiceClient()
    cashier = await createUserClient({ email: uniqueEmail('desc-caja') })
    waiter = await createUserClient({ email: uniqueEmail('desc-mozo') })
    const { data: tenant, error: tenantError } = await service
      .from('tenants')
      .insert({ name: 'Descuento', slug: uniqueSlug('desc'), feature_flags: { pos: true } })
      .select('id')
      .single()
    if (tenantError || !tenant) throw new Error(`tenant failed: ${tenantError?.message}`)
    tenantId = tenant.id
    const members = await service.from('memberships').insert([
      { tenant_id: tenantId, user_id: cashier.userId, role: 'owner' },
      { tenant_id: tenantId, user_id: waiter.userId, role: 'waiter' },
    ])
    expect(members.error).toBeNull()
    const { data: branch } = await service
      .from('branches')
      .select('id')
      .eq('tenant_id', tenantId)
      .eq('is_default', true)
      .single()
    const { data: table } = await service
      .from('physical_tables')
      .insert({ tenant_id: tenantId, branch_id: branch?.id, label: 'D1', capacity: 4 })
      .select('id')
      .single()
    const { data: category } = await service
      .from('menu_categories')
      .insert({ tenant_id: tenantId, name: 'Hamburguesas', position: 0 })
      .select('id')
      .single()
    const items = await service
      .from('menu_items')
      .insert([
        {
          tenant_id: tenantId,
          category_id: category?.id,
          name: 'Hamburguesa',
          price_cents: 1_750_000,
          position: 0,
        },
        { tenant_id: tenantId, name: 'Trago', price_cents: 1_000_000, position: 1 },
      ])
      .select('id, name')
    expect(items.error).toBeNull()
    const idOf = (name: string) => items.data?.find((item) => item.name === name)?.id as string
    const promo = await cashier.client.rpc('save_promo', {
      p_tenant_id: tenantId,
      p_promo_id: null as unknown as string,
      p_payload: {
        kind: 'nxm',
        name: '2x1 en efectivo',
        take: 2,
        bp: 10_000,
        scope: { items: [idOf('Hamburguesa')] },
        methods: ['cash'],
      },
    })
    expect(promo.error).toBeNull()
    const shift = await cashier.client.rpc('pos_open_shift', {
      p_branch_id: branch?.id as string,
      p_opening_float_cents: 0,
    })
    expect(shift.error).toBeNull()
    const opened = await waiter.client.rpc('pos_open_table', {
      p_table_id: table?.id as string,
      p_party_size: 3,
    })
    expect(opened.error).toBeNull()
    sessionId = (opened.data as { session_id: string }).session_id
    const order = await waiter.client.rpc('pos_send_order', {
      p_session_id: sessionId,
      p_items: [
        { menu_item_id: idOf('Hamburguesa'), quantity: 2 },
        { menu_item_id: idOf('Trago'), quantity: 3 },
      ],
      p_fire: true,
      p_course: 1,
      p_idempotency_key: randomUUID(),
    })
    expect(order.error).toBeNull()
    const off = await cashier.client.rpc('pos_add_discount', {
      p_session_id: sessionId,
      p_kind: 'amount',
      p_value: 1_000_000,
      p_reason: 'Demora',
    })
    expect(off.error).toBeNull()
    const { lines } = await bill()
    burger = lines.find((line) => line.name === 'Hamburguesa')?.id as string
    drink = lines.find((line) => line.name === 'Trago')?.id as string
  }, 60_000)

  afterAll(async () => {
    const service = getServiceClient()
    if (tenantId) await service.from('tenants').delete().eq('id', tenantId)
    for (const user of [cashier, waiter]) if (user) await deleteUser(user.userId)
  })

  it('un trago con QR sale un trago: nadie paga la promo de otro', async () => {
    const paid = await charge('qr', 2_000_000, { p_item_ids: [drink, drink] })
    expect(paid.error).toBeNull()
    expect((await bill()).bill.remaining_cents).toBe(1_750_000)
  })

  it('no se puede llevar más descuento del que queda', async () => {
    const tooMuch = await charge('cash', 100_000, { p_discount_cents: 1_000_100 })
    expect(tooMuch.error?.message).toContain('discount_exceeds_left')
    expect(tooMuch.error?.details).toBe('1000000')
    expect((await charge('cash', 100_000, { p_discount_cents: -1 })).error?.message).toContain(
      'discount_invalid',
    )
  })

  it('un cobro se lleva una parte, queda anotada y se va si se anula', async () => {
    const part = await charge('cash', 800_000, { p_item_ids: [drink], p_discount_cents: 200_000 })
    expect(part.error).toBeNull()
    const payment = (part.data as { payment: { id: string; discount_cents: number } }).payment
    expect(payment.discount_cents).toBe(200_000)
    expect((await charge('cash', 100, { p_discount_cents: 900_000 })).error?.message).toContain(
      'discount_exceeds_left',
    )
    const voided = await cashier.client.rpc('pos_void_payment', {
      p_payment_id: payment.id,
      p_reason: 'Prueba',
    })
    expect(voided.error).toBeNull()
    expect((await bill()).bill.remaining_cents).toBe(1_750_000)
  })

  it('el último se lleva el que nadie usó, y con otro medio pierde solo su promo', async () => {
    const drinkToo = await charge('cash', 1_000_000, { p_item_ids: [drink] })
    expect(drinkToo.error).toBeNull()
    // Quedan las dos hamburguesas: 35.000 sin la promo, menos los 10.000 de descuento.
    const last = await charge('qr', 2_500_000, {
      p_item_ids: [burger, burger],
      p_promo_lost_cents: 1_750_000,
    })
    expect(last.error).toBeNull()
    const end = await bill()
    expect(end.session.status).toBe('paid')
    expect(end.bill.remaining_cents).toBe(0)
    const live = end.payments.filter((payment) => payment.status === 'ok')
    expect(live.map((payment) => payment.discount_cents)).toEqual([0, 0, 1_000_000])
    expect(live.reduce((sum, payment) => sum + payment.amount_cents, 0)).toBe(5_500_000)
  })
})
