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
 * La planilla de pedidos (migración compras_planilla): se guarda sola y un producto se pasa a otro proveedor. Lo que decide
 * la base: solo quien maneja Compras, solo mientras el pedido sigue para revisar, y siempre en la misma sucursal.
 */
describeIfRls('la planilla de pedidos', () => {
  let service: SupabaseClient
  let owner: UserClient
  let kitchen: UserClient
  let stranger: UserClient
  let tenantId: string
  let mainId: string
  let cerroId: string
  const suppliers: Record<string, string> = {}
  const items: Record<string, string> = {}

  const insertOne = async (table: string, row: Record<string, unknown>): Promise<string> => {
    const { data, error } = await owner.client
      .from(table)
      .insert({ tenant_id: tenantId, ...row })
      .select('id')
      .single()
    if (error) throw new Error(`${table}: ${error.message}`)
    return (data as { id: string }).id
  }
  const draft = (supplierId: string | null, branchId = mainId) =>
    insertOne('pur_orders', { supplier_id: supplierId, branch_id: branchId, status: 'draft' })
  const addLine = (orderId: string, name: string, packs: number | null) =>
    insertOne('pur_order_lines', {
      order_id: orderId,
      item_id: items[name],
      name,
      unit: 'kg',
      ordered_packs: packs,
      sort_order: 1,
    })
  const lineNow = async (id: string) => {
    const { data } = await service
      .from('pur_order_lines')
      .select('order_id, ordered_packs')
      .eq('id', id)
      .maybeSingle()
    return data as { order_id: string; ordered_packs: number | null } | null
  }
  const orderNow = async (id: string) => {
    const { data } = await service
      .from('pur_orders')
      .select('supplier_id, branch_id, status')
      .eq('id', id)
      .maybeSingle()
    return data as { supplier_id: string | null; branch_id: string; status: string } | null
  }
  const move = (who: UserClient, lineId: string, supplierId: string | null, remember = false) =>
    who.client.rpc('pur_move_draft_line', {
      p_tenant_id: tenantId,
      p_line_id: lineId,
      p_supplier_id: supplierId,
      p_expected_date: null,
      p_remember: remember,
    })
  const setPacks = (who: UserClient, lines: Array<{ id: string; packs: number | null }>) =>
    who.client.rpc('pur_set_draft_packs', { p_tenant_id: tenantId, p_lines: lines })

  beforeAll(async () => {
    service = getServiceClient()
    owner = await createUserClient({ email: uniqueEmail('pursheet-owner') })
    kitchen = await createUserClient({ email: uniqueEmail('pursheet-kitchen') })
    stranger = await createUserClient({ email: uniqueEmail('pursheet-stranger') })
    const tenant = await createTenant({
      name: 'Bar de la planilla',
      slug: uniqueSlug('planilla'),
      ownerId: owner.userId,
    })
    tenantId = tenant.id
    await service
      .from('memberships')
      .insert({ tenant_id: tenantId, user_id: kitchen.userId, role: 'kitchen' })
    const main = await service
      .from('branches')
      .select('id')
      .eq('tenant_id', tenantId)
      .eq('is_default', true)
      .single()
    mainId = (main.data as { id: string }).id
    const cerro = await service
      .from('branches')
      .insert({ tenant_id: tenantId, name: 'Cerro', slug: 'cerro', is_default: false })
      .select('id')
      .single()
    cerroId = (cerro.data as { id: string }).id
    for (const name of ['Barracuda', 'Facio']) {
      suppliers[name] = await insertOne('pur_suppliers', { name })
    }
    for (const name of ['Mejillones', 'Rabas', 'Azúcar']) {
      items[name] = await insertOne('pur_items', {
        name,
        unit: 'kg',
        supplier_id: name === 'Azúcar' ? null : suppliers.Barracuda,
      })
    }
  }, HOOK_TIMEOUT)

  afterAll(async () => {
    // Primero el bar (cascada) y después las personas.
    await service.from('tenants').delete().eq('id', tenantId)
    for (const u of [owner, kitchen, stranger]) await deleteUser(u.userId)
  }, HOOK_TIMEOUT)

  it(
    'las cantidades las guarda quien maneja Compras; la cocina y los de afuera, no',
    async () => {
      const orderId = await draft(suppliers.Barracuda ?? null)
      const lineId = await addLine(orderId, 'Mejillones', 4)
      const saved = await setPacks(owner, [{ id: lineId, packs: 6.5 }])
      expect(saved.error).toBeNull()
      expect(Number((await lineNow(lineId))?.ordered_packs)).toBe(6.5)
      // «A definir».
      expect((await setPacks(owner, [{ id: lineId, packs: null }])).error).toBeNull()
      expect((await lineNow(lineId))?.ordered_packs).toBeNull()

      for (const who of [kitchen, stranger]) {
        expect((await setPacks(who, [{ id: lineId, packs: 99 }])).error?.code).toBe('42501')
        expect((await move(who, lineId, suppliers.Facio ?? null)).error?.code).toBe('42501')
      }
      expect((await lineNow(lineId))?.ordered_packs).toBeNull()
      await service.from('pur_orders').delete().eq('id', orderId)
    },
    TEST_TIMEOUT,
  )

  it(
    'un producto pasa a otro proveedor: se le arma el pedido en esa sucursal, y solo por esta vez',
    async () => {
      const orderId = await draft(suppliers.Barracuda ?? null, cerroId)
      const mejillones = await addLine(orderId, 'Mejillones', 4)
      const rabas = await addLine(orderId, 'Rabas', 2)
      // Facio ya tiene uno, pero en la otra sucursal: no se mezcla.
      const otherBranch = await draft(suppliers.Facio ?? null, mainId)
      await addLine(otherBranch, 'Azúcar', 1)

      const first = await move(owner, mejillones, suppliers.Facio ?? null)
      expect(first.error).toBeNull()
      const target = (first.data as { order_id: string; merged: boolean }).order_id
      expect(target).not.toBe(otherBranch)
      expect(await orderNow(target)).toMatchObject({
        supplier_id: suppliers.Facio,
        branch_id: cerroId,
        status: 'draft',
      })
      expect(await lineNow(mejillones)).toMatchObject({ order_id: target })
      const item = await service
        .from('pur_items')
        .select('supplier_id')
        .eq('id', items.Mejillones ?? '')
        .single()
      expect((item.data as { supplier_id: string }).supplier_id).toBe(suppliers.Barracuda)

      // El segundo se suma al mismo, y el que se quedó vacío se va.
      const second = await move(owner, rabas, suppliers.Facio ?? null, true)
      expect((second.data as { order_id: string }).order_id).toBe(target)
      expect(await orderNow(orderId)).toBeNull()
      const kept = await service
        .from('pur_items')
        .select('supplier_id')
        .eq('id', items.Rabas ?? '')
        .single()
      expect((kept.data as { supplier_id: string }).supplier_id).toBe(suppliers.Facio)
      await service.from('pur_orders').delete().eq('tenant_id', tenantId)
    },
    TEST_TIMEOUT,
  )

  it(
    'si el otro pedido ya llevaba lo mismo, se suman en un renglón',
    async () => {
      const barracuda = await draft(suppliers.Barracuda ?? null)
      const facio = await draft(suppliers.Facio ?? null)
      const moving = await addLine(barracuda, 'Mejillones', 4)
      const there = await addLine(facio, 'Mejillones', 3)
      const res = await move(owner, moving, suppliers.Facio ?? null)
      expect(res.data).toMatchObject({ merged: true, line_id: there })
      expect(Number((await lineNow(there))?.ordered_packs)).toBe(7)
      expect(await lineNow(moving)).toBeNull()
      await service.from('pur_orders').delete().eq('tenant_id', tenantId)
    },
    TEST_TIMEOUT,
  )

  it(
    'lo que ya se mandó no se toca',
    async () => {
      const orderId = await draft(suppliers.Barracuda ?? null)
      const lineId = await addLine(orderId, 'Mejillones', 4)
      await service
        .from('pur_orders')
        .update({ status: 'sent', sent_at: new Date().toISOString() })
        .eq('id', orderId)
      expect((await setPacks(owner, [{ id: lineId, packs: 1 }])).error?.message).toContain(
        'order_moved',
      )
      expect((await move(owner, lineId, suppliers.Facio ?? null)).error?.message).toContain(
        'order_moved',
      )
      expect(Number((await lineNow(lineId))?.ordered_packs)).toBe(4)
      await service.from('pur_orders').delete().eq('id', orderId)
    },
    TEST_TIMEOUT,
  )
})
