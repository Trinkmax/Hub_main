import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  createTenant,
  createUserClient,
  deleteUser,
  getServiceClient,
  RLS_TESTS_ENABLED,
  uniqueEmail,
  uniqueSlug,
} from './setup'

const describeIfRls = RLS_TESTS_ENABLED ? describe : describe.skip

type BillJson = {
  bill: { subtotal_cents: number; discount_cents: number; due_cents: number }
  lines: { id: string; name: string; category: string | null }[]
  discounts: {
    item_ids: string[] | null
    item_bp: number | null
    amount_cents: number
    approved_by_name: string | null
  }[]
}

/**
 * Descuento a varios productos y a un grupo de la carta (`pos_descuento_por_grupo`, 02/12/2026), con sesiones de
 * verdad: un descuento sobre la suma del grupo, otro a una parte sin sacarle el suyo al resto, la baja de una
 * hamburguesa del 2x1, el pedido del mozo con su OK y que otro bar no lo toque. Son los mismos casos que
 * `tests/lib/pos-pay-item-discount.test.ts` prueba del lado de la pantalla.
 */
describeIfRls('Cuenta — pos_add_item_discount a un grupo de productos', () => {
  let owner: Awaited<ReturnType<typeof createUserClient>>
  let waiter: Awaited<ReturnType<typeof createUserClient>>
  let stranger: Awaited<ReturnType<typeof createUserClient>>
  let tenantId: string
  let sessionId: string
  let bacon: string
  let cheese: string
  let mojito: string

  const readBill = async (): Promise<BillJson> => {
    const { data, error } = await owner.client.rpc('pos_bill', { p_session_id: sessionId })
    if (error) throw new Error(`pos_bill failed: ${error.message}`)
    return data as BillJson
  }
  /** Cada descuento como «renglones · regla · monto», y que sumen lo que la cuenta dice que bajó. */
  const discountsOf = (bill: BillJson) => {
    const total = bill.discounts.reduce((sum, discount) => sum + discount.amount_cents, 0)
    expect(total).toBe(bill.bill.discount_cents)
    return bill.discounts.map(
      (discount) =>
        `${discount.item_ids?.length ?? 'mesa'} · ${discount.item_bp ?? '2x1'} · ${discount.amount_cents}`,
    )
  }

  beforeAll(async () => {
    owner = await createUserClient({ email: uniqueEmail('dtoA') })
    waiter = await createUserClient({ email: uniqueEmail('dtoMozo') })
    stranger = await createUserClient({ email: uniqueEmail('dtoB') })
    const svc = getServiceClient()
    // El punto de venta prendido va en el INSERT: el UPDATE de `feature_flags` lo bloquea el guard.
    const { data: tenant, error: tenantError } = await svc
      .from('tenants')
      .insert({ name: 'Descuentos A', slug: uniqueSlug('dto-a'), feature_flags: { pos: true } })
      .select('id')
      .single()
    if (tenantError || !tenant) throw new Error(`tenant failed: ${tenantError?.message}`)
    tenantId = tenant.id
    const members = await svc.from('memberships').insert([
      { tenant_id: tenantId, user_id: owner.userId, role: 'owner' },
      { tenant_id: tenantId, user_id: waiter.userId, role: 'waiter' },
    ])
    if (members.error) throw new Error(`memberships failed: ${members.error.message}`)
    await createTenant({
      name: 'Descuentos B',
      slug: uniqueSlug('dto-b'),
      ownerId: stranger.userId,
    })

    const { data: branch } = await svc
      .from('branches')
      .select('id')
      .eq('tenant_id', tenantId)
      .order('is_default', { ascending: false })
      .limit(1)
      .single()
    if (!branch) throw new Error('sin sucursal')
    const { data: categories, error: categoriesError } = await svc
      .from('menu_categories')
      .insert([
        { tenant_id: tenantId, name: 'Hamburguesas' },
        { tenant_id: tenantId, name: 'Tragos' },
      ])
      .select('id, name')
    if (categoriesError || !categories) {
      throw new Error(`categories failed: ${categoriesError?.message}`)
    }
    const categoryId = (name: string) =>
      categories.find((category) => category.name === name)?.id as string
    const { data: items, error: itemsError } = await svc
      .from('menu_items')
      .insert([
        {
          tenant_id: tenantId,
          category_id: categoryId('Hamburguesas'),
          name: 'Bacon',
          price_cents: 1_750_000,
        },
        {
          tenant_id: tenantId,
          category_id: categoryId('Hamburguesas'),
          name: 'Cheese',
          price_cents: 1_550_000,
        },
        {
          tenant_id: tenantId,
          category_id: categoryId('Tragos'),
          name: 'Mojito',
          price_cents: 900_000,
        },
      ])
      .select('id, name')
    if (itemsError || !items) throw new Error(`items failed: ${itemsError?.message}`)
    const itemId = (name: string) => items.find((item) => item.name === name)?.id as string
    const { data: table, error: tableError } = await svc
      .from('physical_tables')
      .insert({ tenant_id: tenantId, branch_id: branch.id, label: 'D1' })
      .select('id')
      .single()
    if (tableError || !table) throw new Error(`table failed: ${tableError?.message}`)

    // La mesa y la tanda, por las funciones que usa el salón (la tanda exige autor).
    const opened = await owner.client.rpc('pos_open_table', {
      p_table_id: table.id,
      p_party_size: 2,
    })
    if (opened.error) throw new Error(`open failed: ${opened.error.message}`)
    sessionId = (opened.data as { session_id: string }).session_id
    const sent = await owner.client.rpc('pos_send_order', {
      p_session_id: sessionId,
      p_items: [
        { menu_item_id: itemId('Bacon'), quantity: 1 },
        { menu_item_id: itemId('Cheese'), quantity: 1 },
        { menu_item_id: itemId('Mojito'), quantity: 2 },
      ],
    })
    if (sent.error) throw new Error(`order failed: ${sent.error.message}`)
    const lines = (await readBill()).lines
    const lineId = (name: string) => lines.find((line) => line.name === name)?.id as string
    bacon = lineId('Bacon')
    cheese = lineId('Cheese')
    mojito = lineId('Mojito')
  })

  afterAll(async () => {
    if (tenantId) await getServiceClient().from('tenants').delete().eq('id', tenantId)
    for (const user of [owner, waiter, stranger]) {
      if (user) await deleteUser(user.userId)
    }
  })

  it('la cuenta dice de qué grupo de la carta es cada renglón', async () => {
    const bill = await readBill()
    expect(bill.lines.map((line) => `${line.name}: ${line.category}`)).toEqual([
      'Bacon: Hamburguesas',
      'Cheese: Hamburguesas',
      'Mojito: Tragos',
    ])
    expect(bill.bill.subtotal_cents).toBe(5_100_000)
  })

  it('un porcentaje a varios es un solo descuento, sobre la suma', async () => {
    const { data, error } = await owner.client.rpc('pos_add_item_discount', {
      p_session_id: sessionId,
      p_item_ids: [bacon, cheese, mojito],
      p_rule: 'percent',
      p_bp: 2_000,
      p_reason: 'Promo',
    })
    expect(error).toBeNull()
    expect(data).toMatchObject({ applied: true, replaced: [], trimmed: [] })
    expect(discountsOf(await readBill())).toEqual(['3 · 2000 · 1020000'])
  })

  it('el 2x1 de las hamburguesas no le saca el 20 % al resto', async () => {
    const { data, error } = await owner.client.rpc('pos_add_item_discount', {
      p_session_id: sessionId,
      p_item_ids: [bacon, cheese],
      p_rule: '2x1',
      p_bp: null,
      p_reason: null,
    })
    expect(error).toBeNull()
    expect((data as { replaced: unknown[] }).replaced).toHaveLength(0)
    expect((data as { trimmed: unknown[] }).trimmed).toHaveLength(1)
    // Va gratis la más barata del par; el mojito sigue con su 20 %.
    expect(discountsOf(await readBill())).toEqual(['1 · 2000 · 360000', '2 · 2x1 · 1550000'])
  })

  it('si dan de baja una de las dos, la otra no queda gratis', async () => {
    const { data, error } = await owner.client.rpc('pos_request_void', {
      p_item_id: cheese,
      p_reason: 'Mal comandado',
    })
    expect(error).toBeNull()
    expect(data).toMatchObject({ applied: true })
    const bill = await readBill()
    expect(discountsOf(bill)).toEqual(['1 · 2000 · 360000', '2 · 2x1 · 0'])
    expect(bill.bill.due_cents).toBe(1_750_000 + 1_800_000 - 360_000)
  })

  it('lo que pide el mozo espera el OK, y al aprobarlo vale la misma regla', async () => {
    const asked = await waiter.client.rpc('pos_add_item_discount', {
      p_session_id: sessionId,
      p_item_ids: [mojito, bacon],
      p_rule: 'percent',
      p_bp: 5_000,
      p_reason: 'Demora',
    })
    expect(asked.error).toBeNull()
    expect(asked.data).toMatchObject({ applied: false })
    expect((await readBill()).bill.discount_cents).toBe(360_000)

    const decided = await owner.client.rpc('pos_decide_approval', {
      p_approval_id: (asked.data as { approval_id: string }).approval_id,
      p_approve: true,
      p_note: null,
    })
    expect(decided.error).toBeNull()
    // Reemplaza los dos que tenían esos productos: queda uno solo.
    const bill = await readBill()
    expect(discountsOf(bill)).toEqual(['2 · 5000 · 1775000'])
    expect(bill.discounts[0]?.approved_by_name).not.toBeNull()
  })

  it('otro bar no puede descontar nada, ni un 2x1 de una sola tiene sentido', async () => {
    const foreign = await stranger.client.rpc('pos_add_item_discount', {
      p_session_id: sessionId,
      p_item_ids: [bacon],
      p_rule: 'percent',
      p_bp: 1_000,
      p_reason: 'Promo',
    })
    expect(foreign.error?.code).toBe('42501')
    const single = await owner.client.rpc('pos_add_item_discount', {
      p_session_id: sessionId,
      p_item_ids: [bacon],
      p_rule: '2x1',
      p_bp: null,
      p_reason: null,
    })
    expect(single.error?.message).toBe('discount_invalid')
  })
})
