import type { SupabaseClient } from '@supabase/supabase-js'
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

type UserClient = Awaited<ReturnType<typeof createUserClient>>

const HOOK_TIMEOUT = 180_000
const TEST_TIMEOUT = 60_000

/** Dentro del mes que viene: las condiciones valen desde el 01/12/2026. */
const DATE = '2031-03-05'

/**
 * El extra por función llena de lo que se vende online (20261204174510).
 *
 * 1. La marca de pauta la pone quien carga la pauta; la anfitriona, que es quien cobra el extra, no (ni por la función ni
 *    escribiendo la fecha, que sí puede por el cupo).
 * 2. El extra sale de las tres condiciones, y queda parejo en las comisiones impagas de esa función cambie lo que cambie: la
 *    pauta, quién gestionó, cuánta gente hay, el monto. Cargar otra cosa de la noche no borra la marca.
 * 3. `event_extras` no le contesta a otro bar ni a quien no carga reservas ni ve ninguno de esos números.
 * 4. El orden de la cartelera lo guarda el dueño.
 */
describeIfRls('RLS — pauta por función y extra de quien reserva', () => {
  let service: SupabaseClient
  let owner: UserClient
  let host: UserClient
  let waiter: UserClient
  let kitchen: UserClient
  let other: UserClient
  let tenant: { id: string; slug: string }
  let otherTenant: { id: string; slug: string }
  let eventId: string
  let experienceIds: string[]
  let hostManager: string
  let webManager: string
  let reservationId: string

  beforeAll(async () => {
    service = getServiceClient()
    owner = await createUserClient({ email: uniqueEmail('ext-owner') })
    host = await createUserClient({ email: uniqueEmail('ext-host') })
    waiter = await createUserClient({ email: uniqueEmail('ext-waiter') })
    kitchen = await createUserClient({ email: uniqueEmail('ext-kitchen') })
    other = await createUserClient({ email: uniqueEmail('ext-other') })
    tenant = await createTenant({
      name: 'Bar Extra',
      slug: uniqueSlug('ext-a'),
      ownerId: owner.userId,
    })
    otherTenant = await createTenant({
      name: 'Otro Bar',
      slug: uniqueSlug('ext-b'),
      ownerId: other.userId,
    })
    const { error: memberError } = await service.from('memberships').insert([
      { tenant_id: tenant.id, user_id: host.userId, role: 'host' },
      { tenant_id: tenant.id, user_id: waiter.userId, role: 'waiter' },
      { tenant_id: tenant.id, user_id: kitchen.userId, role: 'kitchen' },
    ])
    if (memberError) throw new Error(`memberships insert failed: ${memberError.message}`)

    const { data: templates, error: tplError } = await service
      .from('scheduled_event_templates')
      .insert(
        ['Coraline Test', 'Shrek Test'].map((name) => ({
          tenant_id: tenant.id,
          name,
          slug: uniqueSlug('ext-tpl'),
          color_hex: '#3f6aa0',
          default_capacity: 4,
          default_meal_type: 'dinner',
          active: true,
        })),
      )
      .select('id')
    if (tplError || !templates) throw new Error(`templates insert failed: ${tplError?.message}`)

    const { data: event, error: eventError } = await service
      .from('scheduled_events')
      .insert({
        tenant_id: tenant.id,
        template_id: templates[0]?.id,
        event_date: DATE,
        starts_at_local: '21:00',
        capacity: 4,
        meal_type: 'dinner',
        full_bonus_active: true,
      })
      .select('id')
      .single()
    if (eventError || !event) throw new Error(`event insert failed: ${eventError?.message}`)
    eventId = event.id as string

    const { data: experiences, error: expError } = await service
      .from('event_experiences')
      .insert(
        templates.map((template, index) => ({
          tenant_id: tenant.id,
          template_id: template.id,
          slug: `peli-${index}`,
          title: `Peli ${index}`,
          price_cents: 4_500_000,
          deposit_cents: 2_000_000,
          min_party_size: 2,
          published: true,
          sort_order: index + 1,
        })),
      )
      .select('id, slug')
      .order('slug')
    if (expError || !experiences) throw new Error(`experiences insert failed: ${expError?.message}`)
    experienceIds = experiences.map((row) => row.id as string)

    // El gestor de cada persona lo crea la base desde la membresía; acá se lo hace elegible.
    const { data: manager, error: managerError } = await service
      .from('reservation_managers')
      .update({ commission_eligible: true })
      .eq('tenant_id', tenant.id)
      .eq('user_id', host.userId)
      .select('id')
      .single()
    if (managerError || !manager) throw new Error(`manager failed: ${managerError?.message}`)
    hostManager = manager.id as string

    const { data: web, error: webError } = await service
      .from('reservation_managers')
      .insert({
        tenant_id: tenant.id,
        display_name: 'Venta online',
        commission_eligible: false,
      })
      .select('id')
      .single()
    if (webError || !web) throw new Error(`web manager failed: ${webError?.message}`)
    webManager = web.id as string
    const { error: settingsError } = await service
      .from('ticketing_settings')
      .upsert({ tenant_id: tenant.id, online_manager_id: webManager }, { onConflict: 'tenant_id' })
    if (settingsError) throw new Error(`settings failed: ${settingsError.message}`)

    const { error: ruleError } = await owner.client.from('commission_bonus_rules').upsert(
      {
        tenant_id: tenant.id,
        scope: 'scheduled_event_full',
        bonus_per_guest_cents: 20_000,
        active: true,
        online_requires_ads: true,
        online_max_direct_pct: 65,
        online_from: '2026-12-01',
      },
      { onConflict: 'tenant_id,scope' },
    )
    if (ruleError) throw new Error(`rule upsert failed: ${ruleError.message}`)

    const { data: reservation, error: reservationError } = await service
      .from('salon_reservations')
      .insert({
        tenant_id: tenant.id,
        guest_name: 'Mesa de prueba',
        guest_phone: '+5493510000000',
        reservation_date: DATE,
        reservation_time_local: '21:00',
        meal_type: 'dinner',
        estimated_guests: 4,
        zone: 'event_floating',
        scheduled_event_id: eventId,
        primary_manager_id: hostManager,
        status: 'pending',
      })
      .select('id')
      .single()
    if (reservationError || !reservation) {
      throw new Error(`reservation insert failed: ${reservationError?.message}`)
    }
    reservationId = reservation.id as string
    const { error: recalcError } = await service.rpc('recalc_reservation_commission', {
      p_reservation_id: reservation.id,
    })
    if (recalcError) throw new Error(`recalc failed: ${recalcError.message}`)
  }, HOOK_TIMEOUT)

  afterAll(async () => {
    const ids = [tenant?.id, otherTenant?.id].filter(Boolean)
    if (service && ids.length > 0) await service.from('tenants').delete().in('id', ids)
    for (const user of [owner, host, waiter, kitchen, other]) {
      if (user) await deleteUser(user.userId)
    }
  }, HOOK_TIMEOUT)

  const advertised = async (): Promise<boolean | null> => {
    const { data, error } = await service
      .from('scheduled_events')
      .select('advertised')
      .eq('id', eventId)
      .single()
    expect(error).toBeNull()
    return (data as { advertised: boolean | null }).advertised
  }
  const markAdvertised = async (value: boolean | null) => {
    const { error } = await owner.client.rpc('set_event_advertised', {
      p_tenant_id: tenant.id,
      p_event_id: eventId,
      p_advertised: value,
    })
    expect(error).toBeNull()
  }
  const bonusTotal = async (): Promise<number> => {
    const { data, error } = await service
      .from('commission_ledger')
      .select('bonus_total_cents')
      .eq('tenant_id', tenant.id)
    expect(error).toBeNull()
    return (data ?? []).reduce((sum, row) => sum + Number(row.bonus_total_cents), 0)
  }

  it(
    'llena y gestionada, pero sin pauta: no hay extra, y la anfitriona ve por qué',
    async () => {
      const { data, error } = await host.client.rpc('event_extras', {
        p_tenant_id: tenant.id,
        p_event_ids: [eventId],
      })
      expect(error).toBeNull()
      expect((data as Array<Record<string, unknown>>)[0]).toMatchObject({
        ruled: true,
        sold: 4,
        direct: 0,
        is_full: true,
        advertised: null,
        applies: false,
        reason: 'no_ads',
      })
      expect(await bonusTotal()).toBe(0)
    },
    TEST_TIMEOUT,
  )

  it(
    'la anfitriona no puede decir que hubo pauta, de ninguna manera',
    async () => {
      const byFunction = await host.client.rpc('set_event_advertised', {
        p_tenant_id: tenant.id,
        p_event_id: eventId,
        p_advertised: true,
      })
      expect(byFunction.error?.code).toBe('42501')
      const byTable = await host.client
        .from('scheduled_events')
        .update({ advertised: true })
        .eq('id', eventId)
        .select('id')
      expect(byTable.error?.code).toBe('42501')
      // El cupo de la misma fecha sí es cosa suya.
      const capacity = await host.client
        .from('scheduled_events')
        .update({ capacity: 4 })
        .eq('id', eventId)
        .select('id')
      expect(capacity.error).toBeNull()
      expect(capacity.data).toHaveLength(1)
      expect(await bonusTotal()).toBe(0)
    },
    TEST_TIMEOUT,
  )

  it(
    'la marca el dueño: aparece el extra en lo impago, y sacarla lo saca',
    async () => {
      const on = await owner.client.rpc('set_event_advertised', {
        p_tenant_id: tenant.id,
        p_event_id: eventId,
        p_advertised: true,
      })
      expect(on.error).toBeNull()
      expect(on.data).toBe(true)
      expect(await bonusTotal()).toBe(80_000)
      const off = await owner.client.rpc('set_event_advertised', {
        p_tenant_id: tenant.id,
        p_event_id: eventId,
        p_advertised: false,
      })
      expect(off.error).toBeNull()
      expect(await bonusTotal()).toBe(0)
    },
    TEST_TIMEOUT,
  )

  it(
    'cargar otra cosa de la noche no borra la marca; «No tuvo pauta» sí, y se puede deshacer',
    async () => {
      await markAdvertised(true)
      const night = { tenant_id: tenant.id, scheduled_event_id: eventId, ad_spend_usd_cents: 0 }
      // Otro socio carga el costo. El formulario manda también el gasto, en 0.
      const cost = await owner.client
        .from('scheduled_event_marketing')
        .insert({ ...night, cost_per_guest_ars_cents: 1_500_000 })
      expect(cost.error).toBeNull()
      expect(await advertised()).toBe(true)
      const fix = await owner.client
        .from('scheduled_event_marketing')
        .update({ ad_spend_usd_cents: 0, cost_per_guest_ars_cents: 1_600_000 })
        .eq('scheduled_event_id', eventId)
      expect(fix.error).toBeNull()
      expect(await advertised()).toBe(true)
      expect(await bonusTotal()).toBe(80_000)
      const clear = () =>
        owner.client.from('scheduled_event_marketing').delete().eq('scheduled_event_id', eventId)
      expect((await clear()).error).toBeNull()
      expect(await advertised()).toBe(true)

      // «No tuvo pauta», y Deshacer.
      const none = await owner.client.from('scheduled_event_marketing').insert(night)
      expect(none.error).toBeNull()
      expect(await advertised()).toBe(false)
      expect(await bonusTotal()).toBe(0)
      expect((await clear()).error).toBeNull()
      expect(await advertised()).toBe(true)
      expect(await bonusTotal()).toBe(80_000)
    },
    TEST_TIMEOUT,
  )

  it(
    'cambiar quién la gestionó, el cupo o el monto empareja el extra solo',
    async () => {
      await markAdvertised(true)
      expect(await bonusTotal()).toBe(80_000)

      // Entra una compra de la web: 4 de 8 se vendieron solos, pero ya no está llena.
      const capacity = async (value: number) => {
        const { error } = await service
          .from('scheduled_events')
          .update({ capacity: value })
          .eq('id', eventId)
        expect(error).toBeNull()
      }
      await capacity(8)
      expect(await bonusTotal()).toBe(0)
      const { data: bought, error: boughtError } = await service
        .from('salon_reservations')
        .insert({
          tenant_id: tenant.id,
          guest_name: 'Compra web',
          guest_phone: '+5493510000001',
          reservation_date: DATE,
          reservation_time_local: '21:00',
          meal_type: 'dinner',
          estimated_guests: 4,
          zone: 'event_floating',
          scheduled_event_id: eventId,
          primary_manager_id: webManager,
          origin: 'web',
          status: 'pending',
        })
        .select('id')
        .single()
      expect(boughtError).toBeNull()
      // Con la compra se llenó: aparece sin que nadie marque «Llegó».
      expect(await bonusTotal()).toBe(80_000)

      // Si toda la noche se vendió sola, no.
      const own = (manager: string) =>
        service
          .from('salon_reservations')
          .update({ primary_manager_id: manager, origin: 'web' })
          .eq('id', reservationId)
      expect((await own(webManager)).error).toBeNull()
      expect(await bonusTotal()).toBe(0)
      expect((await own(hostManager)).error).toBeNull()
      expect(await bonusTotal()).toBe(80_000)

      const amount = (cents: number) =>
        owner.client
          .from('commission_bonus_rules')
          .update({ bonus_per_guest_cents: cents })
          .eq('tenant_id', tenant.id)
      expect((await amount(30_000)).error).toBeNull()
      expect(await bonusTotal()).toBe(120_000)
      expect((await amount(20_000)).error).toBeNull()

      // Se borra la compra: quedan 4 de 8.
      const gone = await service.from('salon_reservations').delete().eq('id', bought?.id)
      expect(gone.error).toBeNull()
      expect(await bonusTotal()).toBe(0)
      await capacity(4)
      expect(await bonusTotal()).toBe(80_000)
    },
    TEST_TIMEOUT,
  )

  it(
    'cambiar el mínimo por compra o a nombre de quién quedan las compras no deja nada desparejo',
    async () => {
      await markAdvertised(true)
      const capacity = async (value: number) => {
        const { error } = await service
          .from('scheduled_events')
          .update({ capacity: value })
          .eq('id', eventId)
        expect(error).toBeNull()
      }
      const minParty = async (value: number) => {
        const { error } = await owner.client
          .from('event_experiences')
          .update({ min_party_size: value })
          .eq('id', experienceIds[0])
        expect(error).toBeNull()
      }
      // 4 de 5: de a 2 ya no se vende más, de a 1 todavía queda un lugar.
      await capacity(5)
      expect(await bonusTotal()).toBe(80_000)
      await minParty(1)
      expect(await bonusTotal()).toBe(0)
      await minParty(2)
      expect(await bonusTotal()).toBe(80_000)

      // Toda la noche la compró sola la gente: no hay extra, ni aunque después cambien el gestor de la venta online.
      const { error: webError } = await service
        .from('salon_reservations')
        .update({ primary_manager_id: webManager, origin: 'web' })
        .eq('id', reservationId)
      expect(webError).toBeNull()
      expect(await bonusTotal()).toBe(0)
      const { data: next, error: nextError } = await service
        .from('reservation_managers')
        .insert({ tenant_id: tenant.id, display_name: 'Boletería', commission_eligible: false })
        .select('id')
        .single()
      expect(nextError).toBeNull()
      const setManager = async (id: unknown) => {
        const { error } = await owner.client
          .from('ticketing_settings')
          .update({ online_manager_id: id })
          .eq('tenant_id', tenant.id)
        expect(error).toBeNull()
      }
      await setManager(next?.id)
      const { data: seen } = await host.client.rpc('event_extras', {
        p_tenant_id: tenant.id,
        p_event_ids: [eventId],
      })
      expect((seen as Array<Record<string, unknown>>)[0]).toMatchObject({
        sold: 4,
        direct: 4,
        reason: 'direct',
      })
      expect(await bonusTotal()).toBe(0)

      await setManager(webManager)
      const { error: backError } = await service
        .from('salon_reservations')
        .update({ primary_manager_id: hostManager, origin: 'whatsapp' })
        .eq('id', reservationId)
      expect(backError).toBeNull()
      await capacity(4)
      expect(await bonusTotal()).toBe(80_000)
    },
    TEST_TIMEOUT,
  )

  it(
    'empezar a vender con su link un evento que ya tenía reservas le pone las condiciones',
    async () => {
      const before = await bonusTotal()
      const { data: template, error: templateError } = await service
        .from('scheduled_event_templates')
        .insert({
          tenant_id: tenant.id,
          name: 'Noche Coreana Test',
          slug: uniqueSlug('ext-tpl'),
          color_hex: '#3f6aa0',
          default_capacity: 2,
          default_meal_type: 'dinner',
          active: true,
        })
        .select('id')
        .single()
      expect(templateError).toBeNull()
      const { data: night, error: nightError } = await service
        .from('scheduled_events')
        .insert({
          tenant_id: tenant.id,
          template_id: template?.id,
          event_date: DATE,
          starts_at_local: '22:30',
          capacity: 2,
          meal_type: 'dinner',
          full_bonus_active: true,
        })
        .select('id')
        .single()
      expect(nightError).toBeNull()
      const { data: table, error: tableError } = await service
        .from('salon_reservations')
        .insert({
          tenant_id: tenant.id,
          guest_name: 'Mesa coreana',
          guest_phone: '+5493510000002',
          reservation_date: DATE,
          reservation_time_local: '22:30',
          meal_type: 'dinner',
          estimated_guests: 2,
          zone: 'event_floating',
          scheduled_event_id: night?.id,
          primary_manager_id: hostManager,
          status: 'pending',
        })
        .select('id')
        .single()
      expect(tableError).toBeNull()
      const recalc = await service.rpc('recalc_reservation_commission', {
        p_reservation_id: table?.id,
      })
      expect(recalc.error).toBeNull()
      // Se reserva a mano: el extra es solo por llenarse.
      expect((await bonusTotal()) - before).toBe(40_000)

      const { error: pageError } = await owner.client.from('event_experiences').insert({
        tenant_id: tenant.id,
        template_id: template?.id,
        slug: uniqueSlug('coreana'),
        title: 'Noche Coreana',
        price_cents: 3_000_000,
        deposit_cents: 1_000_000,
        min_party_size: 2,
        published: true,
      })
      expect(pageError).toBeNull()
      // Se vende online y nadie dijo que tuviera pauta.
      expect((await bonusTotal()) - before).toBe(0)

      for (const [name, id] of [
        ['salon_reservations', table?.id],
        ['scheduled_events', night?.id],
        ['scheduled_event_templates', template?.id],
      ] as const) {
        expect((await service.from(name).delete().eq('id', id)).error).toBeNull()
      }
    },
    TEST_TIMEOUT,
  )

  it(
    'un grupo privado no lleva pauta ni extra',
    async () => {
      await markAdvertised(true)
      const set = (value: boolean) =>
        owner.client.from('scheduled_events').update({ private_group: value }).eq('id', eventId)
      expect((await set(true)).error).toBeNull()
      expect(await advertised()).toBeNull()
      expect(await bonusTotal()).toBe(0)
      expect((await set(false)).error).toBeNull()
      expect(await advertised()).toBeNull()
    },
    TEST_TIMEOUT,
  )

  it(
    'quien carga reservas ve la cuenta (el formulario le dice cuánto cobraría); otro bar y la cocina, no',
    async () => {
      const seen = await waiter.client.rpc('event_extras', {
        p_tenant_id: tenant.id,
        p_event_ids: [eventId],
      })
      expect(seen.error).toBeNull()
      expect(seen.data).toHaveLength(1)
      for (const client of [kitchen.client, other.client]) {
        const { data, error } = await client.rpc('event_extras', {
          p_tenant_id: tenant.id,
          p_event_ids: [eventId],
        })
        expect(error?.code).toBe('42501')
        expect(data).toBeNull()
      }
    },
    TEST_TIMEOUT,
  )

  it(
    'el orden de la cartelera lo guarda el dueño, y moverla no es editarla',
    async () => {
      const read = async () => {
        const { data } = await service
          .from('event_experiences')
          .select('id, sort_order, updated_at')
          .eq('tenant_id', tenant.id)
          .order('sort_order')
        return (data ?? []) as Array<{ id: string; sort_order: number; updated_at: string }>
      }
      const before = await read()
      const reversed = [...experienceIds].reverse()

      const byHost = await host.client.rpc('ticketing_reorder_experiences', {
        p_tenant_id: tenant.id,
        p_ordered_ids: reversed,
      })
      expect(byHost.data ?? 0).toBe(0)
      expect((await read()).map((row) => row.id)).toEqual(before.map((row) => row.id))

      const byOwner = await owner.client.rpc('ticketing_reorder_experiences', {
        p_tenant_id: tenant.id,
        p_ordered_ids: reversed,
      })
      expect(byOwner.error).toBeNull()
      expect(byOwner.data).toBe(2)
      const after = await read()
      expect(after.map((row) => row.id)).toEqual(reversed)
      const stamp = new Map(before.map((row) => [row.id, row.updated_at]))
      for (const row of after) expect(row.updated_at).toBe(stamp.get(row.id))
    },
    TEST_TIMEOUT,
  )
})
