import { randomUUID } from 'node:crypto'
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
type Placed = {
  session_id: string
  number: number
  duplicate: boolean
  bill: {
    session: { status: string; kind: string; counter_number: number | null; alias: string | null }
    bill: { due_cents: number; remaining_cents: number }
    lines: { name: string; quantity: number }[]
  }
}
type Board = {
  orders: {
    id: string
    number: number
    alias: string | null
    status: string
    sent: boolean
    ready_since: string | null
    bill: { remaining_cents: number } | null
  }[]
  recent: { id: string; number: number; paid_cents: number; methods: string[] }[]
  popular: string[]
}
type Ticket = {
  table_label: string | null
  alias: string | null
  kind: string
  counter_number?: number | null
  items: { name: string }[]
}

/**
 * Vender en el mostrador, sin mesa (migración `venta_mostrador`, 04/12/2026) con sesiones de verdad: quién puede, que el
 * número no choque con una mesa ni se repita, que nada salga a cocina hasta cobrar, y que no cuente como una mesa. Los
 * textos y el orden de la pantalla se prueban en `tests/lib/pos-counter.test.ts`.
 */
describeIfRls('Venta en el mostrador', () => {
  let owner: User
  let cashier: User
  let waiter: User
  let kitchen: User
  let stranger: User
  let tenantId: string
  let branchId: string
  let tableId: string
  let items: Record<string, string>

  const order = (
    user: User,
    saleId: string,
    names: string[],
    over: { alias?: string; fire?: boolean; key?: string; branch?: string } = {},
  ) =>
    user.client.rpc('pos_counter_order', {
      p_branch_id: over.branch ?? branchId,
      p_session_id: saleId,
      p_items: names.map((name) => ({ menu_item_id: items[name], quantity: 1, option_ids: [] })),
      p_alias: over.alias ?? null,
      p_fire: over.fire ?? false,
      p_idempotency_key: over.key ?? randomUUID(),
    })
  const place = async (...args: Parameters<typeof order>): Promise<Placed> => {
    const { data, error } = await order(...args)
    if (error) throw new Error(`pos_counter_order failed: ${error.message}`)
    return data as Placed
  }
  const charge = (user: User, saleId: string, cents: number) =>
    user.client.rpc('pos_charge', {
      p_session_id: saleId,
      p_method: 'cash',
      p_amount_cents: cents,
    })
  const discard = (user: User, saleId: string) =>
    user.client.rpc('pos_counter_discard', { p_session_id: saleId })
  const board = async (user: User = cashier): Promise<Board> => {
    const { data, error } = await user.client.rpc('pos_counter_board', { p_branch_id: branchId })
    if (error) throw new Error(`pos_counter_board failed: ${error.message}`)
    return data as Board
  }
  const tickets = async (fn: 'pos_kitchen_board' | 'pos_kitchen_queue'): Promise<Ticket[]> => {
    const { data, error } = await kitchen.client.rpc(fn, { p_branch_id: branchId })
    if (error) throw new Error(`${fn} failed: ${error.message}`)
    return (data as { tickets: Ticket[] }).tickets
  }

  beforeAll(async () => {
    owner = await createUserClient({ email: uniqueEmail('mostradorDueno') })
    cashier = await createUserClient({ email: uniqueEmail('mostradorCaja') })
    waiter = await createUserClient({ email: uniqueEmail('mostradorMozo') })
    kitchen = await createUserClient({ email: uniqueEmail('mostradorCocina') })
    stranger = await createUserClient({ email: uniqueEmail('mostradorOtro') })
    const svc = getServiceClient()
    // El punto de venta prendido va en el INSERT: el UPDATE de `feature_flags` lo bloquea el guard.
    const { data: tenant, error } = await svc
      .from('tenants')
      .insert({ name: 'Mostrador A', slug: uniqueSlug('mostra-a'), feature_flags: { pos: true } })
      .select('id')
      .single()
    if (error || !tenant) throw new Error(`tenant failed: ${error?.message}`)
    tenantId = tenant.id
    const members = await svc.from('memberships').insert([
      { tenant_id: tenantId, user_id: owner.userId, role: 'owner' },
      { tenant_id: tenantId, user_id: cashier.userId, role: 'cashier' },
      { tenant_id: tenantId, user_id: waiter.userId, role: 'waiter' },
      { tenant_id: tenantId, user_id: kitchen.userId, role: 'kitchen' },
    ])
    if (members.error) throw new Error(`memberships failed: ${members.error.message}`)
    await createTenant({
      name: 'Mostrador B',
      slug: uniqueSlug('mostra-b'),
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
    branchId = branch.id

    const stations = await svc
      .from('kitchen_stations')
      .insert([
        { tenant_id: tenantId, name: 'Cocina', kind: 'food', position: 0 },
        { tenant_id: tenantId, name: 'Barra', kind: 'drink', position: 1 },
      ])
      .select('id, name')
    if (stations.error) throw new Error(`stations failed: ${stations.error.message}`)
    const station = (name: string) => stations.data.find((row) => row.name === name)?.id as string
    const category = await svc
      .from('menu_categories')
      .insert({ tenant_id: tenantId, name: 'Todo' })
      .select('id')
      .single()
    if (category.error) throw new Error(`category failed: ${category.error.message}`)
    const rows = await svc
      .from('menu_items')
      .insert([
        {
          tenant_id: tenantId,
          category_id: category.data.id,
          name: 'Fernet',
          price_cents: 1_000_000,
          station_id: station('Barra'),
        },
        {
          tenant_id: tenantId,
          category_id: category.data.id,
          name: 'Lomo',
          price_cents: 2_000_000,
          station_id: station('Cocina'),
        },
      ])
      .select('id, name')
    if (rows.error) throw new Error(`items failed: ${rows.error.message}`)
    items = Object.fromEntries(rows.data.map((row) => [row.name, row.id]))

    // La última mesa es la 124: el mostrador arranca en el 201.
    const plan = await svc
      .from('physical_tables')
      .insert(
        ['7', '124', 'VIP'].map((label) => ({ tenant_id: tenantId, branch_id: branchId, label })),
      )
      .select('id, label')
    if (plan.error) throw new Error(`tables failed: ${plan.error.message}`)
    tableId = plan.data.find((row) => row.label === '7')?.id as string

    const shift = await owner.client.rpc('pos_open_shift', {
      p_branch_id: branchId,
      p_opening_float_cents: 0,
    })
    if (shift.error) throw new Error(`shift failed: ${shift.error.message}`)
  })

  afterAll(async () => {
    // Primero el bar (cascada): sus tandas tienen autor y no dejarían borrar a las personas.
    if (tenantId) await getServiceClient().from('tenants').delete().eq('id', tenantId)
    for (const user of [owner, cashier, waiter, kitchen, stranger]) {
      if (user) await deleteUser(user.userId)
    }
  })

  it('la arma quien atiende; ni la cocina, ni otro bar, ni alguien sin sesión', async () => {
    for (const user of [kitchen, stranger]) {
      expect((await order(user, randomUUID(), ['Fernet'])).error?.code).toBe('42501')
      const read = await user.client.rpc('pos_counter_board', { p_branch_id: branchId })
      expect(read.error?.code).toBe('42501')
    }
    const anon = await getAnonClient().rpc('pos_counter_board', { p_branch_id: branchId })
    expect(anon.error).not.toBeNull()
    // Nada quedó abierto por los intentos.
    expect((await board()).orders).toEqual([])
  })

  it('el número arranca después de la última mesa; cambiar el pedido no abre otra', async () => {
    const sale = randomUUID()
    const first = await place(waiter, sale, ['Fernet'])
    expect(first).toMatchObject({ session_id: sale, number: 201, duplicate: false })
    const changed = await place(waiter, sale, ['Fernet', 'Lomo'], { alias: 'Martín' })
    expect(changed.number).toBe(201)
    expect(changed.bill.lines).toHaveLength(2)
    expect(changed.bill.bill.due_cents).toBe(3_000_000)
    expect(changed.bill.session).toMatchObject({
      kind: 'quick',
      counter_number: 201,
      alias: 'Martín',
    })
    // Dos a la vez: cada una su número.
    const both = await Promise.all([
      place(cashier, randomUUID(), ['Fernet']),
      place(waiter, randomUUID(), ['Fernet']),
    ])
    expect(both.map((each) => each.number).sort()).toEqual([202, 203])
    for (const each of both) expect((await discard(cashier, each.session_id)).error).toBeNull()
    expect((await discard(cashier, sale)).error).toBeNull()
  })

  it('reintentar con la misma clave no la carga dos veces', async () => {
    const sale = randomUUID()
    const key = randomUUID()
    await place(cashier, sale, ['Fernet'], { key })
    const again = await place(cashier, sale, ['Fernet'], { key })
    expect(again.duplicate).toBe(true)
    expect(again.bill.lines).toHaveLength(1)
    expect((await discard(cashier, sale)).error).toBeNull()
  })

  it('nada sale a cocina hasta cobrar; al cobrar sale solo, con su número', async () => {
    const sale = randomUUID()
    const placed = await place(cashier, sale, ['Fernet', 'Lomo'], { alias: 'Martín' })
    expect(await tickets('pos_kitchen_board')).toEqual([])
    expect((await board()).orders).toMatchObject([
      { id: sale, status: 'open', sent: false, bill: { remaining_cents: 3_000_000 } },
    ])

    expect((await charge(cashier, sale, 3_000_000)).error).toBeNull()
    expect(await tickets('pos_kitchen_board')).toMatchObject([
      { table_label: null, kind: 'quick', counter_number: placed.number, alias: 'Martín' },
    ])
    // Las comanderas instaladas titulan por el nombre lo que no tiene mesa: les llega nombrado entero.
    expect((await tickets('pos_kitchen_queue'))[0]?.alias).toBe(
      `Mostrador ${placed.number} · Martín`,
    )

    // Cobrada, sigue a la vista hasta que se entrega; y ya no se puede rehacer ni descartar.
    let now = await board()
    expect(now.orders).toMatchObject([{ id: sale, status: 'paid', sent: true, bill: null }])
    expect(now.recent[0]).toMatchObject({ id: sale, paid_cents: 3_000_000, methods: ['cash'] })
    expect((await order(cashier, sale, ['Fernet'])).error?.message).toBe('session_not_open')
    expect((await discard(cashier, sale)).error?.message).toBe('session_not_open')
    const served = await cashier.client.rpc('pos_mark_served', {
      p_session_id: sale,
      p_item_ids: null,
      p_only_ready: false,
    })
    expect(served.error?.message ?? null).toBeNull()
    now = await board()
    expect(now.orders).toEqual([])
    expect(now.popular).toHaveLength(2)
  })

  it('«Cobrar después» sale ya, y lo que salió no se cambia ni se descarta', async () => {
    const sale = randomUUID()
    const placed = await place(waiter, sale, ['Lomo'], { fire: true })
    expect(await tickets('pos_kitchen_board')).toHaveLength(1)
    expect((await order(waiter, sale, ['Fernet'])).error?.message).toBe('counter_already_sent')
    expect((await discard(waiter, sale)).error?.message).toBe('counter_already_sent')

    // Al final se sientan: pasa a ser una mesa común. El número lo conserva: no se lo lleva la que sigue.
    const moved = await waiter.client.rpc('pos_move_table', {
      p_session_id: sale,
      p_table_id: tableId,
    })
    expect(moved.error?.message ?? null).toBeNull()
    const { data: session } = await getServiceClient()
      .from('table_sessions')
      .select('kind, counter_number, physical_table_id')
      .eq('id', sale)
      .single()
    expect(session).toEqual({
      kind: 'table',
      counter_number: placed.number,
      physical_table_id: tableId,
    })
    expect((await board()).orders).toEqual([])
    const next = await place(waiter, randomUUID(), ['Fernet'])
    expect(next.number).toBe(placed.number + 1)
    expect((await discard(waiter, next.session_id)).error).toBeNull()
    expect((await charge(cashier, sale, 2_000_000)).error).toBeNull()
  })

  it('una descartada no se rehace, y con algo cobrado no se descarta', async () => {
    const gone = randomUUID()
    await place(cashier, gone, ['Fernet'])
    expect((await discard(cashier, gone)).error).toBeNull()
    expect((await order(cashier, gone, ['Fernet'])).error?.message).toBe('counter_gone')

    const half = randomUUID()
    await place(cashier, half, ['Lomo'])
    expect((await charge(cashier, half, 500_000)).error).toBeNull()
    expect((await order(cashier, half, ['Fernet'])).error?.message).toBe('counter_has_payments')
    expect((await discard(cashier, half)).error?.message).toBe('counter_has_payments')
    expect((await charge(cashier, half, 1_500_000)).error).toBeNull()
  })

  it('una invitación pedida por un mozo sale apenas la aprueban', async () => {
    const sale = randomUUID()
    await place(waiter, sale, ['Fernet'])
    const asked = await waiter.client.rpc('pos_add_discount', {
      p_session_id: sale,
      p_kind: 'amount',
      p_value: 1_000_000,
      p_reason: 'Invita la casa',
    })
    expect(asked.error?.message ?? null).toBeNull()
    const approvalId = (asked.data as { approval_id: string }).approval_id
    const decided = await cashier.client.rpc('pos_decide_approval', {
      p_approval_id: approvalId,
      p_approve: true,
    })
    expect(decided.error?.message ?? null).toBeNull()
    const { data: session } = await getServiceClient()
      .from('table_sessions')
      .select('status, tickets(fired_at)')
      .eq('id', sale)
      .single()
    expect(session).toMatchObject({ status: 'paid' })
    expect((session?.tickets as { fired_at: string | null }[])[0]?.fired_at).not.toBeNull()
  })

  it('no cuenta como una mesa en el resumen del día', async () => {
    const day = (offset: number) =>
      new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10)
    // El día de servicio va de 5 a 5: con uno de cada lado entra a cualquier hora.
    const { data, error } = await owner.client.rpc('pos_sales_days', {
      p_tenant_id: tenantId,
      p_from: day(-1),
      p_to: day(1),
    })
    expect(error).toBeNull()
    const days = (data as { days: Record<string, number>[] }).days
    const sum = (key: string) => days.reduce((total, day) => total + Number(day[key] ?? 0), 0)
    // La que se sentó es una mesa; las dos cobradas y la invitación, del mostrador (la invitación suma cero).
    expect(sum('tables')).toBe(1)
    expect(sum('counter')).toBe(3)
    expect(sum('counter_cents')).toBe(3_000_000 + 2_000_000)
    expect(sum('consumption_cents')).toBe(3_000_000 + 2_000_000 + 2_000_000)
  })
})
