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

type Queue = {
  tickets: Array<{
    id: string
    items: Array<{ id: string; name: string; station_id: string; companion_of?: string }>
    waiting: Array<{ id: string; name: string; station_id: string; companion_of?: string }>
  }>
}

/**
 * «Preparar pizza» y «Preparar café» (`20261129010000_pase_preparar_pizza_cafe`): la pizza de una tanda con
 * más comida espera el aviso de cocina, y el café de un combo nace cuando la cocina lo pide. Se prueba con
 * sesiones de verdad: que la cola lo muestre aparte, que el aviso lo libere, que se pueda deshacer, que solo
 * el bar dueño lo toque y que la tabla del café no se escriba a mano.
 */
describeIfRls('Pase — pos_kitchen_call y el café de los combos', () => {
  let owner: Awaited<ReturnType<typeof createUserClient>>
  let other: Awaited<ReturnType<typeof createUserClient>>
  let tenant: { id: string; slug: string }
  let branchId: string
  let pizzeros: string
  let barra: string
  let ticketId: string
  let comboItemId: string
  let categoryId: string
  let cocinaId: string

  const queueOf = async (client: (typeof owner)['client']): Promise<Queue> => {
    const { data, error } = await client.rpc('pos_kitchen_board', { p_branch_id: branchId })
    if (error) throw new Error(`board failed: ${error.message}`)
    return data as Queue
  }
  /** Lo que leen las comanderas: cada aviso, una tanda aparte. */
  const paperOf = async (client: (typeof owner)['client']): Promise<Queue> => {
    const { data, error } = await client.rpc('pos_kitchen_queue', { p_branch_id: branchId })
    if (error) throw new Error(`queue failed: ${error.message}`)
    return data as Queue
  }
  const ticketIn = (queue: Queue) => {
    const found = queue.tickets.find((ticket) => ticket.id === ticketId)
    if (!found) throw new Error('la tanda no está en la cola')
    return found
  }

  beforeAll(async () => {
    owner = await createUserClient({ email: uniqueEmail('paseA') })
    other = await createUserClient({ email: uniqueEmail('paseB') })
    const svc = getServiceClient()
    // El punto de venta prendido va en el INSERT: el UPDATE de `feature_flags` lo bloquea el guard (solo un
    // superadmin de plataforma lo cambia).
    const slug = uniqueSlug('pase-a')
    const { data: created, error: tenantError } = await svc
      .from('tenants')
      .insert({ name: 'Pase A', slug, feature_flags: { pos: true } })
      .select('id')
      .single()
    if (tenantError || !created) throw new Error(`tenant failed: ${tenantError?.message}`)
    tenant = { id: created.id, slug }
    const member = await svc
      .from('memberships')
      .insert({ tenant_id: tenant.id, user_id: owner.userId, role: 'owner' })
    if (member.error) throw new Error(`membership failed: ${member.error.message}`)
    await createTenant({ name: 'Pase B', slug: uniqueSlug('pase-b'), ownerId: other.userId })
    const { data: branch } = await svc
      .from('branches')
      .select('id')
      .eq('tenant_id', tenant.id)
      .order('is_default', { ascending: false })
      .limit(1)
      .single()
    if (!branch) throw new Error('sin sucursal')
    branchId = branch.id

    const { data: stations, error: stationsError } = await svc
      .from('kitchen_stations')
      .insert([
        {
          tenant_id: tenant.id,
          name: 'Cocina',
          kind: 'food',
          position: 0,
          waits_for_kitchen: false,
        },
        {
          tenant_id: tenant.id,
          name: 'Pizzeros',
          kind: 'food',
          position: 1,
          waits_for_kitchen: true,
        },
        {
          tenant_id: tenant.id,
          name: 'Barra',
          kind: 'drink',
          position: 2,
          waits_for_kitchen: false,
        },
      ])
      .select('id, name')
    if (stationsError || !stations) throw new Error(`stations failed: ${stationsError?.message}`)
    const stationId = (name: string) =>
      stations.find((station) => station.name === name)?.id as string
    const cocina = stationId('Cocina')
    pizzeros = stationId('Pizzeros')
    barra = stationId('Barra')

    const { data: category } = await svc
      .from('menu_categories')
      .insert({ tenant_id: tenant.id, name: 'Todo' })
      .select('id')
      .single()
    if (!category) throw new Error('category failed')
    categoryId = category.id
    cocinaId = cocina
    const { data: items, error: itemsError } = await svc
      .from('menu_items')
      .insert([
        {
          tenant_id: tenant.id,
          category_id: category.id,
          name: 'Pizza',
          price_cents: 100,
          station_id: pizzeros,
        },
        {
          tenant_id: tenant.id,
          category_id: category.id,
          name: 'Milanesa',
          price_cents: 100,
          station_id: cocina,
        },
        {
          tenant_id: tenant.id,
          category_id: category.id,
          name: 'Infusión + Chocotorta',
          price_cents: 100,
          station_id: cocina,
          kitchen_companion_station_id: barra,
        },
      ])
      .select('id, name, station_id')
    if (itemsError || !items) throw new Error(`items failed: ${itemsError?.message}`)

    const { data: table } = await svc
      .from('physical_tables')
      .insert({ tenant_id: tenant.id, branch_id: branchId, label: 'P1' })
      .select('id')
      .single()
    if (!table) throw new Error('table failed')
    const { data: session, error: sessionError } = await svc
      .from('table_sessions')
      .insert({
        tenant_id: tenant.id,
        branch_id: branchId,
        physical_table_id: table.id,
        party_size: 2,
      })
      .select('id')
      .single()
    if (sessionError || !session) throw new Error(`session failed: ${sessionError?.message}`)
    const { data: ticket, error: ticketError } = await svc
      .from('tickets')
      .insert({
        tenant_id: tenant.id,
        session_id: session.id,
        status: 'accepted',
        fired_at: new Date().toISOString(),
        // Una tanda tiene autor: alguien del equipo o un invitado (`tickets_check`).
        created_by_user_id: owner.userId,
      })
      .select('id')
      .single()
    if (ticketError || !ticket) throw new Error(`ticket failed: ${ticketError?.message}`)
    ticketId = ticket.id
    const { data: lines, error: linesError } = await svc
      .from('ticket_items')
      .insert(
        items.map((entry) => ({
          ticket_id: ticketId,
          menu_item_id: entry.id,
          quantity: 1,
          unit_price_cents: 100,
          line_total_cents: 100,
          station_id: entry.station_id,
        })),
      )
      .select('id, menu_item_id')
    if (linesError || !lines) throw new Error(`lines failed: ${linesError?.message}`)
    const combo = items.find((entry) => entry.name === 'Infusión + Chocotorta')
    comboItemId = lines.find((line) => line.menu_item_id === combo?.id)?.id as string
  })

  afterAll(async () => {
    // Primero el bar (cascada): su tanda tiene autor y no dejaría borrar a la persona.
    if (tenant) await getServiceClient().from('tenants').delete().eq('id', tenant.id)
    for (const user of [owner, other]) {
      if (user) await deleteUser(user.userId)
    }
  })

  it('la pizza y el café del combo esperan aparte; la cocina sigue con lo suyo', async () => {
    const tanda = ticketIn(await queueOf(owner.client))
    expect(tanda.items.map((entry) => entry.name).sort()).toEqual([
      'Infusión + Chocotorta',
      'Milanesa',
    ])
    expect(tanda.waiting.map((entry) => entry.station_id).sort()).toEqual([barra, pizzeros].sort())
    expect(tanda.waiting.find((entry) => entry.companion_of)?.name).toBe('Infusión · Chocotorta')
  })

  it('otro bar no puede avisar ni mover nada', async () => {
    const call = await other.client.rpc('pos_kitchen_call', {
      p_ticket_ids: [ticketId],
      p_station_id: pizzeros,
    })
    expect(call.error?.code).toBe('42501')
  })

  it('«Preparar pizza» la pasa a la pizzería; «Preparar café» crea el café en la barra', async () => {
    const pizza = await owner.client.rpc('pos_kitchen_call', {
      p_ticket_ids: [ticketId],
      p_station_id: pizzeros,
    })
    expect(pizza.error).toBeNull()
    expect(pizza.data).toMatchObject({ called: 1 })
    const cafe = await owner.client.rpc('pos_kitchen_call', {
      p_ticket_ids: [ticketId],
      p_station_id: barra,
    })
    expect(cafe.error).toBeNull()
    expect(cafe.data).toMatchObject({ parts: 1 })

    const tanda = ticketIn(await queueOf(owner.client))
    expect(tanda.waiting).toEqual([])
    expect(
      tanda.items.some((entry) => entry.name === 'Pizza' && entry.station_id === pizzeros),
    ).toBe(true)
    const part = tanda.items.find((entry) => entry.companion_of === comboItemId)
    expect(part?.station_id).toBe(barra)

    // El café se lee (lo ve el bar dueño, no otro) y no se escribe a mano.
    const mine = await owner.client.from('ticket_item_companions').select('id, prep_status')
    expect(mine.data?.map((row) => row.id)).toContain(part?.id)
    const theirs = await other.client.from('ticket_item_companions').select('id')
    expect(theirs.data ?? []).toHaveLength(0)
    const forged = await owner.client.from('ticket_item_companions').insert({
      tenant_id: tenant.id,
      ticket_item_id: comboItemId,
      station_id: barra,
    })
    expect(forged.error).not.toBeNull()
  })

  it('el café pasa por sus pasos con su función, y solo desde el bar dueño', async () => {
    const tanda = ticketIn(await queueOf(owner.client))
    const part = tanda.items.find((entry) => entry.companion_of === comboItemId)
    const foreign = await other.client.rpc('pos_kitchen_companion_move', {
      p_ids: [part?.id],
      p_to: 'ready',
    })
    expect(foreign.error?.code).toBe('42501')
    const moved = await owner.client.rpc('pos_kitchen_companion_move', {
      p_ids: [part?.id],
      p_to: 'ready',
    })
    expect(moved.error).toBeNull()
    expect(moved.data).toMatchObject({ moved: 1 })
  })

  it('deshacer el aviso de la pizza la vuelve a poner en espera', async () => {
    const undo = await owner.client.rpc('pos_kitchen_call', {
      p_ticket_ids: [ticketId],
      p_station_id: pizzeros,
      p_undo: true,
    })
    expect(undo.error).toBeNull()
    const tanda = ticketIn(await queueOf(owner.client))
    expect(tanda.waiting.map((entry) => entry.name)).toEqual(['Pizza'])
  })

  it('si la cocina termina sin avisar, la pizza sale sola y no vuelve a esconderse', async () => {
    const svc = getServiceClient()
    const { data: mila } = await svc
      .from('ticket_items')
      .select('id')
      .eq('ticket_id', ticketId)
      .neq('id', comboItemId)
      .neq('station_id', pizzeros)
      .single()
    if (!mila) throw new Error('sin milanesa')
    await svc
      .from('ticket_items')
      .update({ prep_status: 'ready' })
      .eq('ticket_id', ticketId)
      .neq('station_id', pizzeros)
    let tanda = ticketIn(await queueOf(owner.client))
    expect(tanda.waiting.filter((entry) => entry.station_id === pizzeros)).toEqual([])
    expect(tanda.items.some((entry) => entry.name === 'Pizza')).toBe(true)

    // La cocina vuelve la milanesa para atrás: la pizza ya avisada no vuelve a esperar.
    await svc.from('ticket_items').update({ prep_status: 'preparing' }).eq('id', mila.id)
    tanda = ticketIn(await queueOf(owner.client))
    expect(tanda.items.some((entry) => entry.name === 'Pizza')).toBe(true)
    expect(tanda.waiting.filter((entry) => entry.station_id === pizzeros)).toEqual([])
  })

  it('el café de un combo que terminó sin pedirlo nace solo', async () => {
    const svc = getServiceClient()
    const { data: combo } = await svc
      .from('ticket_items')
      .select('menu_item_id')
      .eq('id', comboItemId)
      .single()
    const { data: line, error } = await svc
      .from('ticket_items')
      .insert({
        ticket_id: ticketId,
        menu_item_id: combo?.menu_item_id,
        quantity: 1,
        unit_price_cents: 100,
        line_total_cents: 100,
        station_id: (
          await svc
            .from('kitchen_stations')
            .select('id')
            .eq('tenant_id', tenant.id)
            .eq('name', 'Cocina')
            .single()
        ).data?.id,
      })
      .select('id')
      .single()
    if (error || !line) throw new Error(`line failed: ${error?.message}`)
    await svc.from('ticket_items').update({ prep_status: 'ready' }).eq('id', line.id)
    const { data: parts } = await svc
      .from('ticket_item_companions')
      .select('station_id')
      .eq('ticket_item_id', line.id)
    expect(parts).toEqual([{ station_id: barra }])
  })
  it('el café pedido aparte espera a la cocina; el jugo no, y lo avisado tiene su propio papel', async () => {
    const svc = getServiceClient()
    const { data: calientes } = await svc
      .from('menu_categories')
      .insert({ tenant_id: tenant.id, name: 'Calientes', waits_for_kitchen: true })
      .select('id')
      .single()
    if (!calientes) throw new Error('sin rubro')
    const carta = [
      { name: 'Latte', category_id: calientes.id, station_id: barra },
      { name: 'Jugo', category_id: categoryId, station_id: barra },
      { name: 'Torta', category_id: categoryId, station_id: cocinaId },
    ]
    const { data: items, error: itemsError } = await svc
      .from('menu_items')
      .insert(carta.map((entry) => ({ ...entry, tenant_id: tenant.id, price_cents: 100 })))
      .select('id, name, station_id')
    if (itemsError || !items) throw new Error(`items failed: ${itemsError?.message}`)
    const { data: first } = await svc
      .from('tickets')
      .select('session_id')
      .eq('id', ticketId)
      .single()
    const { data: tanda, error: tandaError } = await svc
      .from('tickets')
      .insert({
        tenant_id: tenant.id,
        session_id: first?.session_id,
        status: 'accepted',
        fired_at: new Date().toISOString(),
        created_by_user_id: owner.userId,
      })
      .select('id')
      .single()
    if (tandaError || !tanda) throw new Error(`ticket failed: ${tandaError?.message}`)
    const lines = await svc.from('ticket_items').insert(
      items.map((entry) => ({
        ticket_id: tanda.id,
        menu_item_id: entry.id,
        quantity: 1,
        unit_price_cents: 100,
        line_total_cents: 100,
        station_id: entry.station_id,
      })),
    )
    if (lines.error) throw new Error(`lines failed: ${lines.error.message}`)

    const enPantalla = (await queueOf(owner.client)).tickets.find((t) => t.id === tanda.id)
    expect(enPantalla?.items.map((entry) => entry.name).sort()).toEqual(['Jugo', 'Torta'])
    expect(enPantalla?.waiting.map((entry) => entry.name)).toEqual(['Latte'])

    const call = await owner.client.rpc('pos_kitchen_call', {
      p_ticket_ids: [tanda.id],
      p_station_id: barra,
    })
    expect(call.error).toBeNull()
    // Solo el café: el jugo ya había salido (y ya se había impreso).
    expect(call.data).toMatchObject({ called: 1 })

    const papel = (await paperOf(owner.client)).tickets.filter((t) => t.id.startsWith(tanda.id))
    const barraDe = (entries: Queue['tickets'][number]['items']) =>
      entries.filter((entry) => entry.station_id === barra).map((entry) => entry.name)
    expect(barraDe(papel.find((t) => t.id === tanda.id)?.items ?? [])).toEqual(['Jugo'])
    const avisado = papel.filter((t) => t.id !== tanda.id)
    expect(avisado).toHaveLength(1)
    expect(barraDe(avisado[0]?.items ?? [])).toEqual(['Latte'])
  })

  it('otro bar no lee la cocina', async () => {
    const board = await other.client.rpc('pos_kitchen_board', { p_branch_id: branchId })
    expect(board.error?.code).toBe('42501')
    const paper = await other.client.rpc('pos_kitchen_queue', { p_branch_id: branchId })
    expect(paper.error?.code).toBe('42501')
  })
})
