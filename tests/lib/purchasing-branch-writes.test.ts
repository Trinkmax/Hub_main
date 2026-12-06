/**
 * Lo que se guarda por sucursal en Compras (06/12/2026) y lo que encontró la revisión independiente:
 * - la zona y el objetivo se guardan en la sucursal que se ve, nunca en el insumo (que es lo de la principal);
 * - un insumo nuevo no queda a medias si su lugar no entra, y su objetivo va solo en la sucursal donde se carga;
 * - con muchos insumos, lo de una sucursal se lee de a páginas (cientos de ids no entran en la dirección).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/supabase/server', async () => {
  const { fake, fakeClient } = await import('./tex-mensajeria-kit')
  return {
    createClient: async () => fakeClient(fake.db, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'),
  }
})
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/audit', () => ({ logAudit: vi.fn(async () => undefined) }))
vi.mock('@/lib/branches/scope', () => ({
  getBranchScope: vi.fn(async () => ({
    // Quien ve solo el Cerro (no la principal): el caso que encontró la revisión.
    branches: [{ id: '22222222-2222-4222-8222-000000000002', name: 'Cerro', isDefault: false }],
  })),
}))
vi.mock('@/lib/tenant', async (actual) => ({
  ...(await actual<typeof import('@/lib/tenant')>()),
  requireTenantAccess: vi.fn(async () => ({
    tenant: { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'HUB', slug: 'hub' },
    role: 'owner',
    permissions: factoryPermissions('owner'),
    isPlatformAdmin: false,
    user: { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' },
  })),
}))

import { itemsAt } from '@/lib/purchasing/branch-reads'
import { saveItem } from '@/lib/purchasing/catalog-actions'
import { toItem } from '@/lib/purchasing/rows'
import { createClient } from '@/lib/supabase/server'
import { factoryPermissions } from './_permissions'
import { FakeDb, type FakeRow, fake } from './tex-mensajeria-kit'

const TENANT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const ALTA = '22222222-2222-4222-8222-000000000001'
const CERRO = '22222222-2222-4222-8222-000000000002'
const id = (n: number) => `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`

const itemRow = (iid: string, name: string, extra: FakeRow = {}): FakeRow => ({
  id: iid,
  tenant_id: TENANT,
  code: null,
  name,
  brand: null,
  zone_id: null,
  unit: 'kg',
  frequency: 'frequent',
  target_qty: '15.000',
  pack_label: null,
  pack_size: null,
  supplier_id: null,
  notes: null,
  active: true,
  created_by: null,
  updated_by: null,
  ...extra,
})

const input = (over: Record<string, unknown> = {}) => ({
  slug: 'hub',
  id: id(1),
  code: null,
  name: 'Cebolla blanca',
  brand: null,
  zoneId: id(30),
  unit: 'kg',
  frequency: 'frequent',
  targetQty: 6,
  packLabel: null,
  packSize: null,
  supplierId: null,
  notes: null,
  active: true,
  branchId: CERRO,
  ...over,
})

describe('guardar un insumo desde una sucursal', () => {
  beforeEach(() => {
    fake.db = new FakeDb({
      pur_items: [itemRow(id(1), 'Cebolla blanca', { zone_id: id(20) })],
      pur_item_branches: [
        {
          item_id: id(1),
          branch_id: ALTA,
          tenant_id: TENANT,
          zone_id: id(20),
          target_qty: '15.000',
        },
        {
          item_id: id(1),
          branch_id: CERRO,
          tenant_id: TENANT,
          zone_id: null,
          target_qty: '15.000',
        },
      ],
    })
  })

  it('la zona y el objetivo van a la sucursal que se ve; el insumo (lo de la principal) no se toca', async () => {
    expect(await saveItem(input())).toEqual({ ok: true, id: id(1) })
    const update = fake.db.writes.find((w) => w.table === 'pur_items' && w.kind === 'update')
    expect(update?.payload).not.toHaveProperty('zone_id')
    expect(update?.payload).not.toHaveProperty('target_qty')
    const places = fake.db.rows('pur_item_branches')
    expect(places.find((p) => p.branch_id === CERRO)).toMatchObject({
      zone_id: id(30),
      target_qty: 6,
    })
    expect(places.find((p) => p.branch_id === ALTA)).toMatchObject({
      zone_id: id(20),
      target_qty: '15.000',
    })
  })

  it('una sucursal que no es de esta persona no se usa', async () => {
    expect(await saveItem(input({ branchId: ALTA }))).toEqual({
      ok: false,
      message: 'Esa sucursal no es tuya.',
    })
    expect(fake.db.writes).toEqual([])
  })

  it('uno nuevo: sin objetivo en el insumo (las otras sucursales lo deciden) y su lugar en esta', async () => {
    const result = await saveItem(input({ id: null, name: 'Puerro' }))
    expect(result.ok).toBe(true)
    const insert = fake.db.writes.find((w) => w.table === 'pur_items' && w.kind === 'insert')
    expect(insert?.payload).not.toHaveProperty('target_qty')
    expect(insert?.payload).not.toHaveProperty('zone_id')
    const created = fake.db.rows('pur_items').find((r) => r.name === 'Puerro')
    expect(fake.db.rows('pur_item_branches').find((p) => p.item_id === created?.id)).toMatchObject({
      branch_id: CERRO,
      target_qty: 6,
    })
  })

  it('uno nuevo cuyo lugar no entra no queda a medias (otro intento no lo duplica)', async () => {
    fake.db.failing.add('pur_item_branches')
    const result = await saveItem(input({ id: null, name: 'Puerro' }))
    expect(result.ok).toBe(false)
    expect(fake.db.rows('pur_items').some((r) => r.name === 'Puerro')).toBe(false)
  })
})

describe('lo de una sucursal con muchos insumos', () => {
  it('se lee de a páginas, sin la lista de ids en la dirección', async () => {
    const items = Array.from({ length: 120 }, (_, i) => itemRow(id(100 + i), `Insumo ${i}`))
    fake.db = new FakeDb({
      pur_items: items,
      pur_item_branches: items.map((row) => ({
        item_id: row.id,
        branch_id: CERRO,
        tenant_id: TENANT,
        zone_id: null,
        target_qty: 3,
      })),
    })
    const db = await createClient()
    // Cada pedido a la base, mirando si alguno lleva la lista `in.(…)`.
    let withInList = 0
    const from = db.from.bind(db)
    vi.spyOn(db, 'from').mockImplementation(((table: string) => {
      const builder = from(table as never) as unknown as { in: (...args: unknown[]) => unknown }
      const realIn = builder.in.bind(builder)
      builder.in = (...args: unknown[]) => {
        withInList += 1
        return realIn(...args)
      }
      return builder
    }) as never)
    const seen = await itemsAt(
      db,
      TENANT,
      items.map((r) => toItem(r as never)),
      CERRO,
    )
    expect(seen).toHaveLength(120)
    expect(seen.every((item) => item.targetQty === 3)).toBe(true)
    expect(withInList).toBe(0)
    // Con pocos, sí: un solo pedido corto.
    await itemsAt(
      db,
      TENANT,
      items.slice(0, 3).map((r) => toItem(r as never)),
      CERRO,
    )
    expect(withInList).toBe(1)
  })
})
