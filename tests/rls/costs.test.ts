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

/**
 * Costos (docs/features/costos.md): las fichas, los precios y su historial son del bar y de quien tiene el permiso
 * `costs` (de fábrica, los dueños). Los precios se escriben solo con `cst_save_item_costs`, que deja el historial.
 * Lo vendido (`cst_sales_by_day`, para Resumen › Ganancia) es de los dueños y pide el punto de venta prendido.
 */
describeIfRls('RLS — Costos (fichas, precios e historial)', () => {
  let service: SupabaseClient
  let owner: UserClient
  let kitchen: UserClient
  let otherOwner: UserClient
  let tenant: { id: string }
  let otherTenant: { id: string }
  let muzzaId: string
  let eggId: string
  let menuItemId: string
  let otherMenuItemId: string
  let prepId: string
  let dishId: string

  const recipe = (over: Record<string, unknown>) => ({
    id: null,
    kind: 'dish',
    name: 'Ficha',
    yield_qty: 1,
    yield_unit: 'u',
    steps: [],
    lines: [],
    products: [],
    ...over,
  })

  beforeAll(async () => {
    service = getServiceClient()
    owner = await createUserClient({ email: uniqueEmail('cst-owner') })
    kitchen = await createUserClient({ email: uniqueEmail('cst-kitchen') })
    otherOwner = await createUserClient({ email: uniqueEmail('cst-other') })
    // Con el punto de venta prendido desde el alta (el interruptor no se cambia después sin ser superadmin).
    const created = await service
      .from('tenants')
      .insert({ name: 'Bar de costos', slug: uniqueSlug('costos'), feature_flags: { pos: true } })
      .select('id')
      .single()
    expect(created.error).toBeNull()
    tenant = created.data as { id: string }
    const ownership = await service
      .from('memberships')
      .insert({ tenant_id: tenant.id, user_id: owner.userId, role: 'owner' })
    expect(ownership.error).toBeNull()
    otherTenant = await createTenant({
      name: 'Otro bar',
      slug: uniqueSlug('costos-otro'),
      ownerId: otherOwner.userId,
    })
    const member = await service
      .from('memberships')
      .insert({ tenant_id: tenant.id, user_id: kitchen.userId, role: 'kitchen' })
    expect(member.error).toBeNull()

    // Los insumos son de Compras: los carga el dueño por ahí. Todas las filas con las mismas claves.
    const items = await owner.client
      .from('pur_items')
      .insert([
        { tenant_id: tenant.id, name: 'Muzzarela', unit: 'kg', pack_label: 'x 5 kg', pack_size: 5 },
        {
          tenant_id: tenant.id,
          name: 'Huevo',
          unit: 'unidad',
          pack_label: 'Cajón x 360 u',
          pack_size: 360,
        },
      ])
      .select('id, name')
    expect(items.error).toBeNull()
    const byName = new Map(
      (items.data as Array<{ id: string; name: string }>).map((i) => [i.name, i.id]),
    )
    muzzaId = byName.get('Muzzarela') as string
    eggId = byName.get('Huevo') as string

    const menu = await service
      .from('menu_items')
      .insert([
        { tenant_id: tenant.id, name: 'Muzzarella', price_cents: 2_600_000, position: 1 },
        { tenant_id: otherTenant.id, name: 'De otro bar', price_cents: 100_000, position: 1 },
      ])
      .select('id, tenant_id')
    expect(menu.error).toBeNull()
    const rows = menu.data as Array<{ id: string; tenant_id: string }>
    menuItemId = rows.find((r) => r.tenant_id === tenant.id)?.id as string
    otherMenuItemId = rows.find((r) => r.tenant_id === otherTenant.id)?.id as string
  }, HOOK_TIMEOUT)

  afterAll(async () => {
    // Primero los bares (cascada), después las personas.
    await service.from('tenants').delete().in('id', [tenant.id, otherTenant.id])
    for (const u of [owner, kitchen, otherOwner]) await deleteUser(u.userId)
  }, HOOK_TIMEOUT)

  it(
    'el permiso: de fábrica lo tiene el dueño y no la cocina',
    async () => {
      const mine = await owner.client.rpc('my_permissions', { p_tenant: tenant.id })
      expect(mine.data as string[]).toContain('costs')
      const theirs = await kitchen.client.rpc('my_permissions', { p_tenant: tenant.id })
      expect(theirs.data as string[]).not.toContain('costs')
    },
    TEST_TIMEOUT,
  )

  it(
    'los precios: se guardan con su historial; confirmar uno que sigue igual no deja renglón',
    async () => {
      const rows = [
        {
          item_id: muzzaId,
          price_cents: 4_492_000,
          pack_qty: 1,
          content_qty: 5,
          content_unit: 'kg',
          yield_pct: 100,
        },
        {
          item_id: eggId,
          price_cents: 11_988_000,
          pack_qty: 1,
          content_qty: 360,
          content_unit: 'u',
          yield_pct: 100,
        },
      ]
      const first = await owner.client.rpc('cst_save_item_costs', {
        p_tenant_id: tenant.id,
        p_rows: rows,
      })
      expect(first.error).toBeNull()
      expect(first.data).toBe(2)
      const again = await owner.client.rpc('cst_save_item_costs', {
        p_tenant_id: tenant.id,
        p_rows: rows,
      })
      expect(again.data).toBe(0)
      const raise = await owner.client.rpc('cst_save_item_costs', {
        p_tenant_id: tenant.id,
        p_rows: [
          {
            ...rows[0],
            price_cents: 4_950_000,
            impact: [{ id: 'x', name: 'Pizza', old: 100, new: 110 }],
            impact_count: 1,
          },
        ],
        p_actor: 'Dueña',
      })
      expect(raise.data).toBe(1)

      const history = await owner.client
        .from('cst_price_changes')
        .select(
          'item_name, old_base_cents, new_base_cents, base_unit, changed_by_name, impact_count',
        )
        .eq('tenant_id', tenant.id)
        .order('created_at')
      expect(history.data).toHaveLength(3)
      const last = (history.data as Array<Record<string, unknown>>).at(-1)
      expect(last).toMatchObject({
        item_name: 'Muzzarela',
        base_unit: 'kg',
        changed_by_name: 'Dueña',
        impact_count: 1,
      })
      expect(Number(last?.old_base_cents)).toBeCloseTo(898_400)
      expect(Number(last?.new_base_cents)).toBeCloseTo(990_000)
    },
    TEST_TIMEOUT,
  )

  it(
    'los precios no se escriben por afuera de la función, ni de un insumo de otro bar',
    async () => {
      const direct = await owner.client
        .from('cst_item_costs')
        .update({ price_cents: 1 })
        .eq('item_id', muzzaId)
        .select('item_id')
      expect(direct.data ?? []).toHaveLength(0)
      const insert = await owner.client
        .from('cst_price_changes')
        .insert({ tenant_id: tenant.id, item_id: muzzaId, item_name: 'x', base_unit: 'kg' })
      expect(insert.error).not.toBeNull()
      const foreign = await otherOwner.client.rpc('cst_save_item_costs', {
        p_tenant_id: otherTenant.id,
        p_rows: [{ item_id: muzzaId, price_cents: 100, content_unit: 'kg' }],
      })
      expect(foreign.error?.message).toContain('item_not_found')
    },
    TEST_TIMEOUT,
  )

  it(
    'las fichas: una preparación, un plato que la lleva y su producto de la carta, de una',
    async () => {
      const prep = await owner.client.rpc('cst_save_recipe', {
        p_tenant_id: tenant.id,
        p_recipe: recipe({
          kind: 'prep',
          name: 'Salsa de pizza',
          yield_qty: 2,
          yield_unit: 'kg',
          steps: ['Mezclar.', '  '],
          lines: [{ label: 'Tomate triturado', qty: 2, unit: 'kg' }],
        }),
      })
      expect(prep.error).toBeNull()
      prepId = prep.data as string
      const dish = await owner.client.rpc('cst_save_recipe', {
        p_tenant_id: tenant.id,
        p_recipe: recipe({
          name: 'Pizza Muzza',
          yield_label: 'pizza entera',
          lines: [
            { label: 'Mozzarella', item_id: muzzaId, qty: 350, unit: 'g' },
            { label: 'Salsa (B13)', sub_recipe_id: prepId, qty: 120, unit: 'g' },
            { label: 'Sal', no_cost: true },
          ],
          products: [{ menu_item_id: menuItemId, portions: 0.5 }],
        }),
      })
      expect(dish.error).toBeNull()
      dishId = dish.data as string

      // Sin embeber los renglones: un renglón apunta a su ficha y, a veces, a una preparación (dos relaciones
      // con la misma tabla), y PostgREST no elige entre las dos. La app las lee siempre por separado.
      const saved = await owner.client
        .from('cst_recipes')
        .select('name, steps')
        .eq('id', prepId)
        .single()
      expect(saved.error).toBeNull()
      expect((saved.data as { steps: string[] }).steps).toEqual(['Mezclar.'])
      const lines = await owner.client
        .from('cst_recipe_lines')
        .select('label, position')
        .eq('recipe_id', dishId)
        .order('position')
      expect((lines.data as Array<{ label: string }>).map((l) => l.label)).toEqual([
        'Mozzarella',
        'Salsa (B13)',
        'Sal',
      ])
      const link = await owner.client
        .from('cst_recipe_products')
        .select('portions')
        .eq('menu_item_id', menuItemId)
        .single()
      expect(Number((link.data as { portions: unknown }).portions)).toBe(0.5)
    },
    TEST_TIMEOUT,
  )

  it(
    'lo que la base no deja: nombre repetido, una ficha que se lleva a sí misma, pisar a otro, un producto de otro bar',
    async () => {
      const dup = await owner.client.rpc('cst_save_recipe', {
        p_tenant_id: tenant.id,
        p_recipe: recipe({ name: ' pizza muzza ' }),
      })
      expect(dup.error?.code).toBe('23505')
      const cycle = await owner.client.rpc('cst_save_recipe', {
        p_tenant_id: tenant.id,
        p_recipe: recipe({
          id: prepId,
          kind: 'prep',
          name: 'Salsa de pizza',
          yield_qty: 2,
          yield_unit: 'kg',
          lines: [{ label: 'Pizza', sub_recipe_id: dishId, qty: 1, unit: 'u' }],
        }),
      })
      expect(cycle.error?.message).toContain('recipe_cycle')
      // El intento frenado no dejó la salsa sin su renglón.
      const kept = await owner.client
        .from('cst_recipe_lines')
        .select('label')
        .eq('recipe_id', prepId)
      expect((kept.data as Array<{ label: string }>).map((l) => l.label)).toEqual([
        'Tomate triturado',
      ])
      const stale = await owner.client.rpc('cst_save_recipe', {
        p_tenant_id: tenant.id,
        p_recipe: recipe({
          id: dishId,
          name: 'Pizza Muzza',
          expected_updated_at: '2020-01-01T00:00:00Z',
        }),
      })
      expect(stale.error?.message).toContain('recipe_changed')
      const foreign = await owner.client.rpc('cst_save_recipe', {
        p_tenant_id: tenant.id,
        p_recipe: recipe({
          name: 'Con producto ajeno',
          products: [{ menu_item_id: otherMenuItemId, portions: 1 }],
        }),
      })
      expect(foreign.error?.message).toContain('menu_item_of_another_tenant')
      const inUse = await owner.client.from('cst_recipes').delete().eq('id', prepId).select('id')
      expect(inUse.error?.code).toBe('23503')
    },
    TEST_TIMEOUT,
  )

  it(
    'quien no tiene el permiso y el otro bar: no ven nada y no escriben',
    async () => {
      for (const person of [kitchen, otherOwner]) {
        for (const table of [
          'cst_recipes',
          'cst_recipe_lines',
          'cst_recipe_products',
          'cst_item_costs',
          'cst_price_changes',
        ]) {
          const read = await person.client
            .from(table)
            .select('tenant_id')
            .eq('tenant_id', tenant.id)
          expect(read.data ?? []).toHaveLength(0)
        }
        const save = await person.client.rpc('cst_save_recipe', {
          p_tenant_id: tenant.id,
          p_recipe: recipe({ name: 'Intruso' }),
        })
        expect(save.error?.code).toBe('42501')
        const price = await person.client.rpc('cst_save_item_costs', {
          p_tenant_id: tenant.id,
          p_rows: [{ item_id: muzzaId, price_cents: 1, content_unit: 'kg' }],
        })
        expect(price.error?.code).toBe('42501')
        const insert = await person.client
          .from('cst_recipes')
          .insert({ tenant_id: tenant.id, kind: 'dish', name: 'Directo' })
        expect(insert.error).not.toBeNull()
        const sales = await person.client.rpc('cst_sales_by_day', {
          p_tenant_id: tenant.id,
          p_from: '2026-12-01',
          p_to: '2026-12-21',
        })
        expect(sales.error?.code).toBe('42501')
        const sheet = await person.client.rpc('cst_import_recipes', {
          p_tenant_id: tenant.id,
          p_recipes: [recipe({ name: 'Por la planilla' })],
        })
        expect(sheet.error?.code).toBe('42501')
      }
      // La cocina sigue leyendo los insumos (por Compras), como antes.
      const stock = await kitchen.client.from('pur_items').select('id').eq('tenant_id', tenant.id)
      expect(stock.data).toHaveLength(2)
    },
    TEST_TIMEOUT,
  )

  it(
    'lo vendido: el dueño lo lee día por día (sin ventas, vacío); ni rangos al revés, ni largos, ni sin punto de venta',
    async () => {
      const sales = await owner.client.rpc('cst_sales_by_day', {
        p_tenant_id: tenant.id,
        p_from: '2026-12-01',
        p_to: '2026-12-21',
      })
      expect(sales.error).toBeNull()
      expect(sales.data).toMatchObject({ rows: [], discounts: [] })
      const backwards = await owner.client.rpc('cst_sales_by_day', {
        p_tenant_id: tenant.id,
        p_from: '2026-12-21',
        p_to: '2026-12-01',
      })
      expect(backwards.error?.message).toContain('invalid_range')
      const long = await owner.client.rpc('cst_sales_by_day', {
        p_tenant_id: tenant.id,
        p_from: '2026-06-01',
        p_to: '2026-12-21',
      })
      expect(long.error?.message).toContain('invalid_range')
      // El otro bar no tiene el punto de venta: su dueño no tiene ventas que leer.
      const noPos = await otherOwner.client.rpc('cst_sales_by_day', {
        p_tenant_id: otherTenant.id,
        p_from: '2026-12-01',
        p_to: '2026-12-21',
      })
      expect(noPos.error?.message).toContain('pos_disabled')
    },
    TEST_TIMEOUT,
  )

  it(
    'un evento rinde en personas; la planilla guarda todas las fichas o ninguna',
    async () => {
      const event = await owner.client.rpc('cst_save_recipe', {
        p_tenant_id: tenant.id,
        p_recipe: recipe({
          kind: 'event',
          name: 'Comida coreana',
          yield_qty: 90,
          lines: [{ label: 'Huevo', item_id: eggId, qty: 180, unit: 'u' }],
        }),
      })
      expect(event.error).toBeNull()
      const inKilos = await owner.client.rpc('cst_save_recipe', {
        p_tenant_id: tenant.id,
        p_recipe: recipe({ kind: 'event', name: 'Evento en kilos', yield_unit: 'kg' }),
      })
      expect(inKilos.error?.code).toBe('23514')

      // Dos fichas nuevas del mismo archivo, una adentro de la otra: en orden, entran las dos.
      const prepNew = crypto.randomUUID()
      const dishNew = crypto.randomUUID()
      const sheet = [
        recipe({
          new_id: prepNew,
          kind: 'prep',
          name: 'Lactonesa',
          yield_qty: 2,
          yield_unit: 'kg',
        }),
        recipe({
          new_id: dishNew,
          name: 'Burger de planilla',
          lines: [{ label: 'Lactonesa', sub_recipe_id: prepNew, qty: 30, unit: 'g' }],
        }),
      ]
      const imported = await owner.client.rpc('cst_import_recipes', {
        p_tenant_id: tenant.id,
        p_recipes: sheet,
      })
      expect(imported.error).toBeNull()
      expect(imported.data).toBe(2)
      const saved = await owner.client
        .from('cst_recipe_lines')
        .select('sub_recipe_id')
        .eq('recipe_id', dishNew)
      expect(saved.data).toEqual([{ sub_recipe_id: prepNew }])

      // Al revés (la de adentro después) falla, y no queda ninguna de las dos.
      const a = crypto.randomUUID()
      const b = crypto.randomUUID()
      const wrong = await owner.client.rpc('cst_import_recipes', {
        p_tenant_id: tenant.id,
        p_recipes: [
          recipe({
            new_id: a,
            name: 'Queda afuera',
            lines: [{ label: 'B', sub_recipe_id: b, qty: 1, unit: 'kg' }],
          }),
          recipe({ new_id: b, kind: 'prep', name: 'Queda afuera también', yield_unit: 'kg' }),
        ],
      })
      expect(wrong.error).not.toBeNull()
      const none = await owner.client.from('cst_recipes').select('id').in('id', [a, b])
      expect(none.data ?? []).toHaveLength(0)

      // Un id que ya es de una ficha (de este bar o de otro) no se puede volver a usar.
      const stolen = await otherOwner.client.rpc('cst_save_recipe', {
        p_tenant_id: otherTenant.id,
        p_recipe: recipe({ new_id: prepNew, kind: 'prep', name: 'Robada', yield_unit: 'kg' }),
      })
      expect(stolen.error?.code).toBe('23505')
    },
    TEST_TIMEOUT,
  )

  it(
    'si Compras borra un insumo, el renglón de la ficha queda con su texto y sin vincular',
    async () => {
      const gone = await owner.client.from('pur_items').delete().eq('id', muzzaId).select('id')
      expect(gone.error).toBeNull()
      const line = await owner.client
        .from('cst_recipe_lines')
        .select('label, item_id')
        .eq('recipe_id', dishId)
        .eq('label', 'Mozzarella')
        .single()
      expect(line.data).toEqual({ label: 'Mozzarella', item_id: null })
      const cost = await owner.client
        .from('cst_item_costs')
        .select('item_id')
        .eq('item_id', muzzaId)
      expect(cost.data ?? []).toHaveLength(0)
    },
    TEST_TIMEOUT,
  )
})
