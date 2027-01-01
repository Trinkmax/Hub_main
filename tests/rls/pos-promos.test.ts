import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  createTenant,
  createUserClient,
  deleteUser,
  getAnonClient,
  getServiceClient,
  RLS_TESTS_ENABLED,
  uniqueEmail,
  uniqueSlug,
} from './setup'

const describeIfRls = RLS_TESTS_ENABLED ? describe : describe.skip

type User = Awaited<ReturnType<typeof createUserClient>>
type Bill = {
  bill: {
    subtotal_cents: number
    discount_cents: number
    due_cents: number
    remaining_cents: number
  }
  lines: {
    id: string
    name: string
    quantity: number
    line_total_cents: number
    promo_use: string | null
    promo_refill: boolean
  }[]
  discounts: {
    id: string
    promo_id: string | null
    amount_cents: number
    methods: string[] | null
  }[]
  payments: { id: string; method: string; amount_cents: number; status: string }[]
}

const EMPTY = { all: false, categories: [], items: [], except: [] }

/**
 * Promos (migración `promos`, 03/12/2026) con sesiones de verdad: quién las arma, quién las ve y quién las carga; un combo con
 * su parte libre, un 2x1 en el que se paga la más cara, y lo que pasa con la cuenta cuando pagan con otro medio. Los cálculos
 * finos (35.000 casos al azar contra la pantalla) están en `tests/lib/promo-methods.test.ts`.
 */
describeIfRls('Promos del salón', () => {
  let owner: User
  let cashier: User
  let waiter: User
  let stranger: User
  let tenantId: string
  let branchId: string
  let tables: string[]
  let categories: Record<string, string>
  let items: Record<string, string>
  let lomito: string
  let burgers: string

  const scope = (over: Partial<typeof EMPTY>) => ({ ...EMPTY, ...over })
  const lomitoPayload = () => ({
    name: 'Lomito + fernet libre',
    kind: 'combo',
    price_cents: 2_700_000,
    other_price_cents: 3_300_000,
    parts: [
      {
        label: 'Lomito',
        qty: 1,
        free: false,
        free_max: null,
        scope: scope({ items: [items.Chef, items.Veggie] as never }),
      },
      {
        label: 'Fernet',
        qty: 1,
        free: true,
        free_max: 3,
        scope: scope({ items: [items.Fernet] as never }),
      },
    ],
    methods: ['cash', 'qr'],
  })
  const save = (user: User, payload: Record<string, unknown>, id: string | null = null) =>
    user.client.rpc('save_promo', { p_tenant_id: tenantId, p_promo_id: id, p_payload: payload })

  const open = async (index: number): Promise<string> => {
    const { data, error } = await waiter.client.rpc('pos_open_table', {
      p_table_id: tables[index],
      p_party_size: 2,
    })
    if (error) throw new Error(`open failed: ${error.message}`)
    return (data as { session_id: string }).session_id
  }
  const send = (user: User, sessionId: string, entries: Record<string, unknown>[]) =>
    user.client.rpc('pos_send_order', { p_session_id: sessionId, p_items: entries })
  const combo = (promoId: string, lomo: string) => ({
    promo_id: promoId,
    quantity: 1,
    picks: [
      { part: 0, menu_item_id: lomo },
      { part: 1, menu_item_id: items.Fernet },
    ],
  })
  const bill = async (sessionId: string): Promise<Bill> => {
    const { data, error } = await owner.client.rpc('pos_bill', { p_session_id: sessionId })
    if (error) throw new Error(`pos_bill failed: ${error.message}`)
    return data as Bill
  }
  const charge = (sessionId: string, method: string, cents: number, lost = 0) =>
    owner.client.rpc('pos_charge', {
      p_session_id: sessionId,
      p_method: method,
      p_amount_cents: cents,
      p_promo_lost_cents: lost,
    })

  beforeAll(async () => {
    owner = await createUserClient({ email: uniqueEmail('promoDueno') })
    cashier = await createUserClient({ email: uniqueEmail('promoCaja') })
    waiter = await createUserClient({ email: uniqueEmail('promoMozo') })
    stranger = await createUserClient({ email: uniqueEmail('promoOtro') })
    const svc = getServiceClient()
    // El punto de venta prendido va en el INSERT: el UPDATE de `feature_flags` lo bloquea el guard.
    const { data: tenant, error } = await svc
      .from('tenants')
      .insert({ name: 'Promos A', slug: uniqueSlug('promos-a'), feature_flags: { pos: true } })
      .select('id')
      .single()
    if (error || !tenant) throw new Error(`tenant failed: ${error?.message}`)
    tenantId = tenant.id
    const members = await svc.from('memberships').insert([
      { tenant_id: tenantId, user_id: owner.userId, role: 'owner' },
      { tenant_id: tenantId, user_id: cashier.userId, role: 'cashier' },
      { tenant_id: tenantId, user_id: waiter.userId, role: 'waiter' },
    ])
    if (members.error) throw new Error(`memberships failed: ${members.error.message}`)
    await createTenant({ name: 'Promos B', slug: uniqueSlug('promos-b'), ownerId: stranger.userId })

    const { data: branch } = await svc
      .from('branches')
      .select('id')
      .eq('tenant_id', tenantId)
      .order('is_default', { ascending: false })
      .limit(1)
      .single()
    if (!branch) throw new Error('sin sucursal')
    branchId = branch.id

    const cats = await svc
      .from('menu_categories')
      .insert(['Hamburguesas', 'Lomitos', 'Tragos'].map((name) => ({ tenant_id: tenantId, name })))
      .select('id, name')
    if (cats.error) throw new Error(`categories failed: ${cats.error.message}`)
    categories = Object.fromEntries(cats.data.map((row) => [row.name, row.id]))
    const rows = await svc
      .from('menu_items')
      .insert(
        (
          [
            ['Bacon', 'Hamburguesas', 1_750_000],
            ['Clasica', 'Hamburguesas', 1_550_000],
            ['Chef', 'Lomitos', 2_100_000],
            ['Veggie', 'Lomitos', 1_450_000],
            ['Fernet', 'Tragos', 1_200_000],
            ['Mojito', 'Tragos', 900_000],
          ] as const
        ).map(([name, category, price]) => ({
          tenant_id: tenantId,
          category_id: categories[category],
          name,
          price_cents: price,
        })),
      )
      .select('id, name')
    if (rows.error) throw new Error(`items failed: ${rows.error.message}`)
    items = Object.fromEntries(rows.data.map((row) => [row.name, row.id]))
    const plan = await svc
      .from('physical_tables')
      .insert(
        ['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7', 'P8', 'P9', 'P10'].map((label) => ({
          tenant_id: tenantId,
          branch_id: branchId,
          label,
        })),
      )
      .select('id, label')
    if (plan.error) throw new Error(`tables failed: ${plan.error.message}`)
    tables = [...plan.data].sort((a, b) => a.label.localeCompare(b.label)).map((row) => row.id)

    const shift = await owner.client.rpc('pos_open_shift', {
      p_branch_id: branchId,
      p_opening_float_cents: 0,
    })
    if (shift.error) throw new Error(`shift failed: ${shift.error.message}`)
  })

  afterAll(async () => {
    if (tenantId) await getServiceClient().from('tenants').delete().eq('id', tenantId)
    for (const user of [owner, cashier, waiter, stranger]) {
      if (user) await deleteUser(user.userId)
    }
  })

  it('de fábrica las arman solo los dueños: ni la caja, ni el mozo, ni otro bar, ni alguien sin sesión', async () => {
    for (const user of [cashier, waiter, stranger]) {
      const { error } = await save(user, lomitoPayload())
      expect(error?.code).toBe('42501')
    }
    const anon = await getAnonClient().rpc('save_promo', {
      p_tenant_id: tenantId,
      p_promo_id: null,
      p_payload: lomitoPayload(),
    })
    expect(anon.error).not.toBeNull()

    const saved = await save(owner, lomitoPayload())
    expect(saved.error).toBeNull()
    lomito = (saved.data as { id: string }).id
    const second = await save(owner, {
      name: '2x1 en hamburguesas',
      kind: 'nxm',
      take: 2,
      bp: 10_000,
      pays: 'highest',
      scope: scope({ categories: [categories.Hamburguesas] as never }),
      methods: ['cash'],
    })
    expect(second.error).toBeNull()
    burgers = (second.data as { id: string }).id
  })

  it('la tabla no se escribe a mano, y cada bar ve las suyas', async () => {
    const insert = await owner.client
      .from('promos')
      .insert({ tenant_id: tenantId, name: 'A mano', kind: 'percent', bp: 5_000 })
    expect(insert.error?.code).toBe('42501')
    const update = await owner.client.from('promos').update({ active: false }).eq('id', lomito)
    expect(update.error?.code).toBe('42501')
    const mine = await waiter.client.from('promos').select('id').eq('tenant_id', tenantId)
    expect(mine.data).toHaveLength(2)
    const foreign = await stranger.client.from('promos').select('id').eq('tenant_id', tenantId)
    expect(foreign.data ?? []).toEqual([])
    const anon = await getAnonClient().from('promos').select('id')
    expect(anon.data ?? []).toEqual([])
  })

  it('un producto de otro bar no entra en una promo', async () => {
    const { data: other } = await stranger.client
      .from('tenants')
      .select('id')
      .neq('id', tenantId)
      .limit(1)
      .single()
    const saved = await stranger.client.rpc('save_promo', {
      p_tenant_id: (other as { id: string }).id,
      p_promo_id: null,
      p_payload: {
        name: 'Robada',
        kind: 'percent',
        bp: 5_000,
        scope: scope({ items: [items.Bacon] as never }),
      },
    })
    expect(saved.error?.message).toBe('promo_scope_empty')
  })

  it('el mozo carga el combo: dos renglones a su precio, y la vuelta libre no se cobra', async () => {
    const session = await open(0)
    expect((await send(waiter, session, [combo(lomito, items.Chef as string)])).error).toBeNull()
    let now = await bill(session)
    expect(now.lines.map((line) => line.name).sort()).toEqual(['Chef', 'Fernet'])
    // Se anota al precio con otro medio; la diferencia vale solo con efectivo o QR.
    expect(now.bill).toMatchObject({ subtotal_cents: 3_300_000, due_cents: 2_700_000 })
    expect(now.discounts[0]).toMatchObject({ promo_id: lomito, methods: ['cash', 'qr'] })

    const use = now.lines[0]?.promo_use
    const pour = (quantity: number) =>
      send(waiter, session, [{ promo_use: use, menu_item_id: items.Fernet, quantity }])
    expect((await pour(2)).error).toBeNull()
    now = await bill(session)
    expect(now.bill.due_cents).toBe(2_700_000)
    expect(now.lines.filter((line) => line.promo_refill)).toMatchObject([
      { quantity: 2, line_total_cents: 0 },
    ])
    // Tres por promo, contando la primera: la cuarta no entra. Y lo libre es fernet, no un mojito.
    expect((await pour(1)).error?.message).toBe('promo_refill_limit')
    const mojito = await send(waiter, session, [
      { promo_use: use, menu_item_id: items.Mojito, quantity: 1 },
    ])
    expect(mojito.error?.message).toBe('promo_not_available')
    // Con débito se cobra la diferencia: si la pantalla no la calculó, no se cobra nada.
    expect((await charge(session, 'debit', 2_700_000)).error?.message).toBe('promo_method')
    expect((await charge(session, 'debit', 3_300_000, 600_000)).error).toBeNull()
  })

  it('el 2x1 se aplica solo y se paga la más cara; con otro medio, la carta; al anular, vuelve', async () => {
    const session = await open(1)
    const sent = await send(waiter, session, [
      { menu_item_id: items.Bacon, quantity: 1 },
      { menu_item_id: items.Clasica, quantity: 1 },
      { menu_item_id: items.Mojito, quantity: 1 },
    ])
    expect(sent.error).toBeNull()
    expect((await bill(session)).bill).toMatchObject({
      discount_cents: 1_550_000,
      due_cents: 1_750_000 + 900_000,
    })
    // El mojito no es de la promo: quien lo paga con crédito no pierde nada.
    expect((await charge(session, 'credit', 900_000)).error).toBeNull()
    // Lo que queda es la promo: con débito salen las dos hamburguesas.
    const paid = await charge(session, 'debit', 1_000_000 + 885_700, 885_700)
    expect(paid.error?.message ?? null).toBeNull()
    const before = await bill(session)
    expect(before.discounts[0]?.amount_cents).toBe(1_550_000 - 885_700)
    const debit = before.payments.find((payment) => payment.method === 'debit')
    const voided = await owner.client.rpc('pos_void_payment', {
      p_payment_id: debit?.id,
      p_reason: 'Se equivocaron de medio',
    })
    expect(voided.error).toBeNull()
    const after = await bill(session)
    expect(after.discounts[0]?.amount_cents).toBe(1_550_000)
    expect(after.bill.remaining_cents).toBe(1_750_000)
    expect((await charge(session, 'cash', 1_750_000)).error).toBeNull()
  })

  it('en partes iguales cada una sale lo mismo: la mitad en efectivo, la mitad con débito a precio de carta', async () => {
    const session = await open(5)
    await send(waiter, session, [
      { menu_item_id: items.Bacon, quantity: 1 },
      { menu_item_id: items.Clasica, quantity: 1 },
    ])
    const half = (method: string, cents: number, lost: number) =>
      owner.client.rpc('pos_charge', {
        p_session_id: session,
        p_method: method,
        p_amount_cents: cents,
        p_promo_lost_cents: lost,
        p_payer_label: method === 'cash' ? 'Parte 1 de 2' : 'Parte 2 de 2',
        p_even: true,
      })
    expect((await half('cash', 875_000, 0)).error).toBeNull()
    const second = await half('debit', 1_650_000, 775_000)
    expect(second.error?.message ?? null).toBeNull()
    expect((second.data as { closed: boolean }).closed).toBe(true)
  })

  it('si dan de baja una parte, lo que queda vale lo de la carta: lo libre no sigue gratis', async () => {
    const session = await open(6)
    await send(waiter, session, [combo(lomito, items.Chef as string)])
    const use = (await bill(session)).lines[0]?.promo_use
    await send(waiter, session, [{ promo_use: use, menu_item_id: items.Fernet, quantity: 2 }])
    expect((await bill(session)).bill.due_cents).toBe(2_700_000)
    const charged = (await bill(session)).lines.find(
      (line) => line.name === 'Fernet' && !line.promo_refill,
    )
    const gone = await waiter.client.rpc('pos_request_void', {
      p_item_id: charged?.id,
      p_reason: null,
    })
    expect(gone.error).toBeNull()
    // El lomo y las dos vueltas, a precio de carta. Y ya no hay más vueltas.
    expect((await bill(session)).bill.due_cents).toBe(2_100_000 + 2 * 1_200_000)
    const more = await send(waiter, session, [
      { promo_use: use, menu_item_id: items.Fernet, quantity: 1 },
    ])
    expect(more.error?.message).toBe('promo_not_available')
  })

  it('quitar una promo y deshacer no olvida lo que se perdió, y el medio de un cobro no la esquiva', async () => {
    const session = await open(7)
    await send(waiter, session, [{ menu_item_id: items.Bacon, quantity: 2 }])
    expect((await charge(session, 'debit', 1_750_000, 875_000)).error).toBeNull()
    expect((await bill(session)).bill.remaining_cents).toBe(875_000)
    const id = (await bill(session)).discounts[0]?.id
    expect((await owner.client.rpc('pos_remove_discount', { p_discount_id: id })).error).toBeNull()
    expect((await owner.client.rpc('pos_restore_promo', { p_discount_id: id })).error).toBeNull()
    expect((await bill(session)).bill.remaining_cents).toBe(875_000)
    const edited = await owner.client.rpc('pos_edit_payment', {
      p_payment_id: (await bill(session)).payments[0]?.id,
      p_method: 'cash',
    })
    expect(edited.error?.message).toBe('payment_method_promo')
  })

  it('el dueño puede elegir que se pague la más barata, o que valga solo con iguales', async () => {
    const payload = {
      name: '2x1 en hamburguesas',
      kind: 'nxm',
      take: 2,
      bp: 10_000,
      scope: scope({ categories: [categories.Hamburguesas] as never }),
      methods: ['cash'],
    }
    const due = async (pays: string, table: number) => {
      expect((await save(owner, { ...payload, pays }, burgers)).error).toBeNull()
      const session = await open(table)
      await send(waiter, session, [
        { menu_item_id: items.Bacon, quantity: 1 },
        { menu_item_id: items.Clasica, quantity: 1 },
      ])
      return (await bill(session)).bill.due_cents
    }
    expect(await due('lowest', 2)).toBe(1_550_000)
    expect(await due('same', 3)).toBe(3_300_000)
  })

  it('una promo solo para la caja no le aparece al mozo y no la puede cargar; apagada, nadie', async () => {
    expect((await save(owner, { ...lomitoPayload(), loaded_by: 'cash' }, lomito)).error).toBeNull()
    const session = await open(4)
    expect(
      (await send(waiter, session, [combo(lomito, items.Chef as string)])).error?.message,
    ).toBe('promo_needs_cash')
    expect((await send(cashier, session, [combo(lomito, items.Chef as string)])).error).toBeNull()

    const off = await owner.client.rpc('set_promo_active', {
      p_tenant_id: tenantId,
      p_promo_id: lomito,
      p_on: false,
    })
    expect(off.error).toBeNull()
    expect(
      (await send(cashier, session, [combo(lomito, items.Chef as string)])).error?.message,
    ).toBe('promo_not_available')
    // La mesa que ya la pidió la sigue teniendo.
    expect((await bill(session)).bill.due_cents).toBe(2_700_000)
  })

  it('otro bar no carga la promo ni lee los números; quedan en la auditoría los cambios', async () => {
    const stats = await stranger.client.rpc('promos_stats', {
      p_tenant_id: tenantId,
      p_from: '2026-01-01',
      p_to: '2026-12-31',
      p_branch_id: null,
    })
    expect(stats.error?.code).toBe('42501')
    const { data: log } = await getServiceClient()
      .from('audit_log')
      .select('action')
      .eq('tenant_id', tenantId)
      .eq('entity', 'promo')
    const actions = (log ?? []).map((row) => row.action)
    expect(actions.filter((action) => action === 'promo.created')).toHaveLength(2)
    expect(actions).toContain('promo.updated')
    expect(actions).toContain('promo.off')
  })

  it('un evento por persona: se cobra a su precio por medio, no va a cocina y no sale en la lista de la cocina', async () => {
    const svc = getServiceClient()
    const category = await svc
      .from('menu_categories')
      .insert({ tenant_id: tenantId, name: 'Eventos', pos_only: true })
      .select('id')
      .single()
    if (category.error) throw new Error(`category failed: ${category.error.message}`)
    const event = await svc
      .from('menu_items')
      .insert({
        tenant_id: tenantId,
        category_id: category.data.id,
        name: 'E-Pizza libre',
        price_cents: 1_800_000,
      })
      .select('id')
      .single()
    if (event.error) throw new Error(`item failed: ${event.error.message}`)
    const saved = await save(owner, {
      name: 'E-Pizza libre-Efectivo',
      kind: 'price',
      price_cents: 1_500_000,
      scope: scope({ items: [event.data.id] as never }),
      methods: ['cash'],
    })
    expect(saved.error?.message ?? null).toBeNull()

    const session = await open(8)
    const sent = await send(waiter, session, [
      { menu_item_id: event.data.id, quantity: 15 },
      { menu_item_id: items.Mojito, quantity: 1 },
    ])
    expect(sent.error?.message ?? null).toBeNull()
    const now = await bill(session)
    expect(now.bill).toMatchObject({
      subtotal_cents: 15 * 1_800_000 + 900_000,
      due_cents: 15 * 1_500_000 + 900_000,
    })
    const board = await owner.client.rpc('pos_kitchen_board', { p_branch_id: branchId })
    expect(JSON.stringify(board.data)).not.toContain('E-Pizza libre')
    const { data: lines } = await svc
      .from('ticket_items')
      .select('prep_status, station_id, ticket:tickets!inner(session_id)')
      .eq('menu_item_id', event.data.id)
    expect(lines).toMatchObject([{ prep_status: 'served', station_id: null }])
    expect((await charge(session, 'cash', 15 * 1_500_000 + 900_000)).error).toBeNull()
  })

  it('un 2x1 «Desde Promociones» no se aplica solo: vale para lo que el mozo carga ahí (09/12/2026)', async () => {
    const saved = await save(
      owner,
      {
        name: '2x1 en hamburguesas',
        kind: 'nxm',
        take: 2,
        bp: 10_000,
        pays: 'highest',
        manual: true,
        scope: scope({ categories: [categories.Hamburguesas] as never }),
        methods: ['cash'],
      },
      burgers,
    )
    expect(saved.error).toBeNull()
    expect((saved.data as { manual: boolean }).manual).toBe(true)
    const session = await open(9)
    // Pedidas sueltas: a precio de carta, aunque la promo corra.
    const loose = await send(waiter, session, [
      { menu_item_id: items.Bacon, quantity: 1 },
      { menu_item_id: items.Clasica, quantity: 1 },
    ])
    expect(loose.error).toBeNull()
    expect((await bill(session)).bill).toMatchObject({
      subtotal_cents: 3_300_000,
      due_cents: 3_300_000,
    })
    // Desde Promociones: dos hamburguesas que la cocina ve como tales, y la más barata va gratis.
    const picks = [items.Bacon, items.Clasica].map((id) => ({ part: 0, menu_item_id: id }))
    expect(
      (await send(waiter, session, [{ promo_id: burgers, quantity: 1, picks }])).error,
    ).toBeNull()
    const now = await bill(session)
    expect(now.bill).toMatchObject({
      subtotal_cents: 6_600_000,
      discount_cents: 1_550_000,
      due_cents: 5_050_000,
    })
    expect(now.discounts).toMatchObject([{ promo_id: burgers, methods: ['cash'] }])
    const loaded = now.lines.filter((line) => line.promo_use)
    expect(loaded.map((line) => line.line_total_cents).sort((a, b) => a - b)).toEqual([
      1_550_000, 1_750_000,
    ])
    // Una sola no alcanza.
    const half = await send(waiter, session, [
      { promo_id: burgers, quantity: 1, picks: picks.slice(0, 1) },
    ])
    expect(half.error?.message).toBe('promo_incomplete')
    expect((await charge(session, 'cash', 5_050_000)).error).toBeNull()
  })

  it('el cine para quien ya vino: $ 35.000 en efectivo solo en la mesa de esa reserva, y se pone al día sola (10/12/2026)', async () => {
    const svc = getServiceClient()
    const category = await svc
      .from('menu_categories')
      .insert({ tenant_id: tenantId, name: 'Cine', pos_only: true })
      .select('id')
      .single()
    if (category.error) throw new Error(`category failed: ${category.error.message}`)
    const cine = await svc
      .from('menu_items')
      .insert({
        tenant_id: tenantId,
        category_id: category.data.id,
        name: 'E-Cine y degustación',
        price_cents: 4_500_000,
      })
      .select('id')
      .single()
    if (cine.error) throw new Error(`item failed: ${cine.error.message}`)
    const saved = await save(owner, {
      name: 'E-Cine y degustación-Ya vino',
      kind: 'price',
      price_cents: 3_500_000,
      scope: scope({ items: [cine.data.id] as never }),
      methods: ['cash'],
      returning_only: true,
    })
    expect(saved.error?.message ?? null).toBeNull()
    const promoId = (saved.data as { id: string; returning_only: boolean }).id
    expect((saved.data as { returning_only: boolean }).returning_only).toBe(true)
    // Una rebaja desde Promociones nunca es «solo a quien ya vino».
    const both = await save(owner, {
      name: 'Las dos cosas',
      kind: 'price',
      price_cents: 3_500_000,
      scope: scope({ items: [cine.data.id] as never }),
      manual: true,
      returning_only: true,
    })
    expect((both.data as { returning_only: boolean }).returning_only).toBe(false)
    expect(
      (
        await owner.client.rpc('archive_promo', {
          p_tenant_id: tenantId,
          p_promo_id: (both.data as { id: string }).id,
        })
      ).error,
    ).toBeNull()

    const plan = await svc
      .from('physical_tables')
      .insert(['C1', 'C2'].map((label) => ({ tenant_id: tenantId, branch_id: branchId, label })))
      .select('id, label')
    if (plan.error) throw new Error(`tables failed: ${plan.error.message}`)
    const [c1, c2] = [...plan.data]
      .sort((a, b) => a.label.localeCompare(b.label))
      .map((row) => row.id)
    const manager = await svc
      .from('reservation_managers')
      .select('id')
      .eq('tenant_id', tenantId)
      .eq('user_id', waiter.userId)
      .single()
    if (manager.error) throw new Error(`manager failed: ${manager.error.message}`)
    const reservation = await svc
      .from('salon_reservations')
      .insert({
        tenant_id: tenantId,
        branch_id: branchId,
        guest_name: 'Ya vino',
        reservation_date: '2027-01-15',
        reservation_time_local: '21:00',
        meal_type: 'dinner',
        estimated_guests: 2,
        primary_manager_id: manager.data.id,
        guest_price_cents: 3_500_000,
      })
      .select('id')
      .single()
    if (reservation.error) throw new Error(`reservation failed: ${reservation.error.message}`)

    const seat = async (table: string | undefined, reservationId: string | null) => {
      const { data, error } = await waiter.client.rpc('pos_open_table', {
        p_table_id: table,
        p_party_size: 2,
        p_reservation_id: reservationId,
      })
      if (error) throw new Error(`open failed: ${error.message}`)
      return (data as { session_id: string }).session_id
    }
    const returning = await seat(c1, reservation.data.id)
    const walkIn = await seat(c2, null)
    for (const session of [returning, walkIn]) {
      expect(
        (await send(waiter, session, [{ menu_item_id: cine.data.id, quantity: 2 }])).error,
      ).toBeNull()
    }
    const due = async (session: string) => (await bill(session)).bill.due_cents

    // La mesa de quien ya vino: $ 35.000 cada uno en efectivo. La de al lado, la carta.
    const now = await bill(returning)
    expect(now.bill).toMatchObject({ subtotal_cents: 9_000_000, due_cents: 7_000_000 })
    expect(now.discounts).toMatchObject([{ promo_id: promoId, methods: ['cash'] }])
    expect(await due(walkIn)).toBe(9_000_000)

    // Le sacan la marca a la reserva con la mesa abierta: la cuenta vuelve a la carta. Y vuelve.
    const unmark = await owner.client
      .from('salon_reservations')
      .update({ guest_price_cents: null })
      .eq('id', reservation.data.id)
    expect(unmark.error).toBeNull()
    expect(await due(returning)).toBe(9_000_000)
    await owner.client
      .from('salon_reservations')
      .update({ guest_price_cents: 3_500_000 })
      .eq('id', reservation.data.id)
    expect(await due(returning)).toBe(7_000_000)

    // La cuenta deja de ser de esa reserva, o pasa a serlo: lo mismo.
    await svc.from('table_sessions').update({ reservation_id: null }).eq('id', returning)
    expect(await due(returning)).toBe(9_000_000)
    await svc
      .from('table_sessions')
      .update({ reservation_id: reservation.data.id })
      .eq('id', returning)
    expect(await due(returning)).toBe(7_000_000)

    // Es en efectivo: pagar la mitad con débito pierde la mitad de la rebaja, y la base está de acuerdo.
    const half = await charge(returning, 'debit', 4_500_000, 1_000_000)
    expect(half.error?.message ?? null).toBeNull()
    // Con un cobro hecho, la marca ya no mueve la cuenta: sacarla no deja la mesa pagada de más.
    await owner.client
      .from('salon_reservations')
      .update({ guest_price_cents: null })
      .eq('id', reservation.data.id)
    expect((await bill(returning)).bill.remaining_cents).toBe(3_500_000)
    expect((await charge(returning, 'cash', 3_500_000)).error).toBeNull()

    // Y al revés: un débito cobrado antes de marcarla no queda pagando el precio en efectivo.
    const other = await svc
      .from('salon_reservations')
      .insert({
        tenant_id: tenantId,
        branch_id: branchId,
        guest_name: 'Se acordaron tarde',
        reservation_date: '2027-01-15',
        reservation_time_local: '21:00',
        meal_type: 'dinner',
        estimated_guests: 2,
        primary_manager_id: manager.data.id,
      })
      .select('id')
      .single()
    if (other.error) throw new Error(`reservation failed: ${other.error.message}`)
    await svc.from('table_sessions').update({ reservation_id: other.data.id }).eq('id', walkIn)
    expect(await due(walkIn)).toBe(9_000_000)
    expect((await charge(walkIn, 'debit', 4_500_000)).error).toBeNull()
    await owner.client
      .from('salon_reservations')
      .update({ guest_price_cents: 3_500_000 })
      .eq('id', other.data.id)
    expect((await bill(walkIn)).bill).toMatchObject({
      due_cents: 9_000_000,
      remaining_cents: 4_500_000,
    })
    expect((await charge(walkIn, 'cash', 4_500_000)).error).toBeNull()
  })

  it('corregir una promo no mueve las mesas abiertas; llevársela sí, menos a la que ya tiene un cobro (31/12/2026)', async () => {
    const svc = getServiceClient()
    const made = await svc
      .from('menu_items')
      .insert({
        tenant_id: tenantId,
        category_id: categories.Tragos,
        name: 'Año Nuevo',
        price_cents: 7_000_000,
      })
      .select('id')
      .single()
    if (made.error) throw new Error(`item failed: ${made.error.message}`)
    const plan = await svc
      .from('physical_tables')
      .insert(
        ['N1', 'N2', 'N3'].map((label) => ({ tenant_id: tenantId, branch_id: branchId, label })),
      )
      .select('id, label')
      .order('label')
    if (plan.error) throw new Error(`tables failed: ${plan.error.message}`)

    // Como esa noche: armada con el mismo precio de la carta, y corregida con las mesas sentadas.
    const night = (price: number, more: Record<string, unknown> = {}) => ({
      name: 'Año Nuevo en efectivo',
      kind: 'price',
      price_cents: price,
      scope: scope({ items: [made.data.id] as never }),
      methods: ['cash'],
      ...more,
    })
    const saved = await save(owner, night(7_000_000))
    expect(saved.error).toBeNull()
    const promoId = (saved.data as { id: string }).id
    const sessions: string[] = []
    for (const table of plan.data) {
      const opened = await waiter.client.rpc('pos_open_table', {
        p_table_id: table.id,
        p_party_size: 2,
      })
      if (opened.error) throw new Error(`open failed: ${opened.error.message}`)
      const session = (opened.data as { session_id: string }).session_id
      sessions.push(session)
      const sent = await send(waiter, session, [{ menu_item_id: made.data.id, quantity: 2 }])
      expect(sent.error).toBeNull()
    }
    const [n1, n2, n3] = sessions as [string, string, string]
    const due = async (session: string) => (await bill(session)).bill.due_cents
    const openTables = (user: User, apply?: boolean) =>
      user.client.rpc('promo_open_tables', {
        p_tenant_id: tenantId,
        p_promo_id: promoId,
        ...(apply === undefined ? {} : { p_apply: apply }),
      })
    type Tables = { tables: { label: string; cents: number; paid: boolean }[] }
    const seen = async (apply?: boolean) => {
      const { data, error } = await openTables(owner, apply)
      if (error) throw new Error(`promo_open_tables failed: ${error.message}`)
      return (data as Tables).tables
        .map((each) => `${each.label} ${each.cents / 100}${each.paid ? ' con cobro' : ''}`)
        .sort()
    }
    expect(await seen()).toEqual([])
    expect((await charge(n3, 'cash', 1_000_000)).error).toBeNull()

    expect((await save(owner, night(6_000_000), promoId)).error).toBeNull()
    expect(await due(n1)).toBe(14_000_000)
    // Mirar dice qué cambiaría y no cambia nada.
    expect(await seen()).toEqual(['N1 -20000', 'N2 -20000', 'N3 -20000 con cobro'])
    expect(await due(n1)).toBe(14_000_000)

    // Lo decide quien arma las promos: ni la caja, ni el mozo, ni otro bar, ni alguien sin sesión.
    for (const user of [cashier, waiter, stranger]) {
      expect((await openTables(user, true)).error?.code).toBe('42501')
    }
    const anon = await getAnonClient().rpc('promo_open_tables', {
      p_tenant_id: tenantId,
      p_promo_id: promoId,
      p_apply: true,
    })
    expect(anon.error).not.toBeNull()
    expect(await due(n1)).toBe(14_000_000)

    expect(await seen(true)).toEqual(['N1 -20000', 'N2 -20000'])
    expect([await due(n1), await due(n2), await due(n3)]).toEqual([
      12_000_000, 12_000_000, 14_000_000,
    ])
    expect(await seen(true)).toEqual([])
    const audit = await owner.client
      .from('audit_log')
      .select('payload')
      .eq('action', 'promo.refreshed')
      .eq('entity_id', promoId)
    expect(audit.data).toHaveLength(1)

    // La que ya la tenía también toma el precio nuevo, y vuelve a la carta si deja de ir sola.
    expect((await save(owner, night(5_000_000), promoId)).error).toBeNull()
    expect(await due(n1)).toBe(12_000_000)
    expect(await seen(true)).toEqual(['N1 -20000', 'N2 -20000'])
    expect(await due(n1)).toBe(10_000_000)
    expect((await save(owner, night(5_000_000, { manual: true }), promoId)).error).toBeNull()
    expect(await seen(true)).toEqual(['N1 40000', 'N2 40000'])
    expect(await due(n1)).toBe(14_000_000)
  })
})
