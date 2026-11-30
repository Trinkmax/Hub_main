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
 * Compras por sucursal (migración compras_por_sucursal): cada sucursal cuenta y pide lo suyo. Un conteo del Cerro
 * arma su propio borrador y no reemplaza el de la principal; puede haber un conteo abierto en cada sucursal a la
 * vez (uno solo por sucursal); lo que llega sin sucursal toma la de su conteo o la principal.
 */
describeIfRls('Compras por sucursal (conteos y borradores)', () => {
  let service: SupabaseClient
  let owner: UserClient
  let kitchen: UserClient
  let tenantId: string
  let mainId: string
  let cerroId: string
  let supplierId: string
  let itemId: string

  const line = (packs: number) => ({
    item_id: itemId,
    name: 'Bondiola de cerdo',
    unit: 'kg',
    pack_label: 'Por kg',
    pack_size: 1,
    counted_qty: 0,
    count_state: 'none',
    target_qty: 10,
    event_qty: 0,
    event_names: [],
    in_transit_qty: 0,
    suggested_packs: packs,
    ordered_packs: packs,
  })

  async function openCount(branchId: string | null, who: string): Promise<string> {
    const { data, error } = await kitchen.client
      .from('pur_counts')
      .insert({
        tenant_id: tenantId,
        ...(branchId ? { branch_id: branchId } : {}),
        kind: 'order',
        count_date: '2026-11-30',
        events_until: '2026-12-02',
        counted_by_name: who,
      })
      .select('id, branch_id')
      .single()
    expect(error).toBeNull()
    const row = data as { id: string; branch_id: string }
    expect(row.branch_id).toBe(branchId ?? mainId)
    return row.id
  }

  async function drafts() {
    const { data, error } = await service
      .from('pur_orders')
      .select('id, branch_id, status, pur_order_lines(ordered_packs)')
      .eq('tenant_id', tenantId)
      .eq('status', 'draft')
    expect(error).toBeNull()
    return data as Array<{
      id: string
      branch_id: string
      status: string
      pur_order_lines: Array<{ ordered_packs: number }>
    }>
  }

  beforeAll(async () => {
    service = getServiceClient()
    owner = await createUserClient({ email: uniqueEmail('purbr-owner') })
    kitchen = await createUserClient({ email: uniqueEmail('purbr-kitchen') })
    const tenant = await createTenant({
      name: 'Bar con dos sucursales',
      slug: uniqueSlug('compras-suc'),
      ownerId: owner.userId,
    })
    tenantId = tenant.id
    await service
      .from('memberships')
      .insert({ tenant_id: tenantId, user_id: kitchen.userId, role: 'kitchen' })

    // La principal nace con el bar; el Cerro se suma.
    const main = await service
      .from('branches')
      .select('id')
      .eq('tenant_id', tenantId)
      .eq('is_default', true)
      .single()
    expect(main.error).toBeNull()
    mainId = (main.data as { id: string }).id
    const cerro = await service
      .from('branches')
      .insert({ tenant_id: tenantId, name: 'Cerro', slug: 'cerro', is_default: false })
      .select('id')
      .single()
    expect(cerro.error).toBeNull()
    cerroId = (cerro.data as { id: string }).id

    const supplier = await owner.client
      .from('pur_suppliers')
      .insert({ tenant_id: tenantId, name: 'Va Food', delivery_weekdays: [3, 5] })
      .select('id')
      .single()
    expect(supplier.error).toBeNull()
    supplierId = (supplier.data as { id: string }).id
    const item = await owner.client
      .from('pur_items')
      .insert({
        tenant_id: tenantId,
        name: 'Bondiola de cerdo',
        unit: 'kg',
        target_qty: 10,
        pack_label: 'Por kg',
        pack_size: 1,
        supplier_id: supplierId,
      })
      .select('id')
      .single()
    expect(item.error).toBeNull()
    itemId = (item.data as { id: string }).id
  }, HOOK_TIMEOUT)

  afterAll(async () => {
    // Primero el bar (cascada) y después las personas.
    await service.from('tenants').delete().eq('id', tenantId)
    for (const u of [owner, kitchen]) await deleteUser(u.userId)
  }, HOOK_TIMEOUT)

  it(
    'cada sucursal cuenta y arma lo suyo; el Cerro no reemplaza el borrador de la principal',
    async () => {
      // Dos cocinas contando a la vez: una en cada sucursal.
      const mainCount = await openCount(null, 'Flor')
      const cerroCount = await openCount(cerroId, 'Pamela')

      // Pero un segundo conteo abierto en la misma sucursal, no.
      const twice = await kitchen.client.from('pur_counts').insert({
        tenant_id: tenantId,
        branch_id: cerroId,
        kind: 'top_up',
        count_date: '2026-11-30',
        events_until: '2026-12-01',
        counted_by_name: 'Otra',
      })
      expect(twice.error?.code).toBe('23505')

      for (const countId of [mainCount, cerroCount]) {
        const lineRes = await kitchen.client
          .from('pur_count_lines')
          .insert({ tenant_id: tenantId, count_id: countId, item_id: itemId, state: 'none' })
        expect(lineRes.error).toBeNull()
      }

      const first = await kitchen.client.rpc('pur_submit_count', {
        p_count_id: mainCount,
        p_orders: [{ supplier_id: supplierId, expected_date: '2026-12-02', lines: [line(10)] }],
      })
      expect(first.error).toBeNull()

      const second = await kitchen.client.rpc('pur_submit_count', {
        p_count_id: cerroCount,
        p_orders: [{ supplier_id: supplierId, expected_date: '2026-12-02', lines: [line(4)] }],
      })
      expect(second.error).toBeNull()
      // Armó uno nuevo (el de su sucursal), no se sumó al de la principal.
      expect((second.data as { created: number; replaced: number }).created).toBe(1)
      expect((second.data as { created: number; replaced: number }).replaced).toBe(0)

      const all = await drafts()
      expect(all).toHaveLength(2)
      const main = all.find((o) => o.branch_id === mainId)
      const cerro = all.find((o) => o.branch_id === cerroId)
      expect(main?.pur_order_lines.map((l) => Number(l.ordered_packs))).toEqual([10])
      expect(cerro?.pur_order_lines.map((l) => Number(l.ordered_packs))).toEqual([4])
    },
    TEST_TIMEOUT,
  )

  it(
    'un pedido armado a mano sin sucursal va a la principal; con la de un conteo, a la del conteo',
    async () => {
      const manual = await owner.client
        .from('pur_orders')
        .insert({ tenant_id: tenantId, supplier_id: supplierId, status: 'discarded' })
        .select('branch_id')
        .single()
      expect(manual.error).toBeNull()
      expect((manual.data as { branch_id: string }).branch_id).toBe(mainId)

      const otherBar = await service
        .from('branches')
        .select('id')
        .neq('tenant_id', tenantId)
        .limit(1)
        .maybeSingle()
      if (otherBar.data) {
        // Una sucursal de otro bar no entra (FK compuesta con el bar).
        const foreign = await owner.client.from('pur_orders').insert({
          tenant_id: tenantId,
          branch_id: (otherBar.data as { id: string }).id,
          supplier_id: supplierId,
          status: 'discarded',
        })
        expect(foreign.error).not.toBeNull()
      }
    },
    TEST_TIMEOUT,
  )

  it(
    'las fechas del calendario se piden por sucursal (y sin ella, como antes)',
    async () => {
      const withBranch = await kitchen.client.rpc('pur_events_between', {
        p_tenant_id: tenantId,
        p_from: '2026-11-30',
        p_to: '2026-12-06',
        p_branch_id: cerroId,
      })
      expect(withBranch.error).toBeNull()
      expect(withBranch.data).toEqual([])
      const without = await kitchen.client.rpc('pur_events_between', {
        p_tenant_id: tenantId,
        p_from: '2026-11-30',
        p_to: '2026-12-06',
      })
      expect(without.error).toBeNull()
    },
    TEST_TIMEOUT,
  )
})
