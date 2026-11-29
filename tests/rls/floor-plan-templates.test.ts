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

/**
 * Plantillas del plano (migración plano_plantillas, 29/11/2026): las guardan y usan el dueño y la caja;
 * el mozo no; otro bar no las ve. Usar una deja el plano como en la foto y guarda antes cómo estaba.
 */
describeIfRls('RLS — plantillas del plano', () => {
  let ownerA: Awaited<ReturnType<typeof createUserClient>>
  let ownerB: Awaited<ReturnType<typeof createUserClient>>
  let cashierA: Awaited<ReturnType<typeof createUserClient>>
  let waiterA: Awaited<ReturnType<typeof createUserClient>>
  let branchA: string
  let areaA: string
  let tableA: string
  let templateId: string

  beforeAll(async () => {
    ownerA = await createUserClient({ email: uniqueEmail('tplOwnerA') })
    ownerB = await createUserClient({ email: uniqueEmail('tplOwnerB') })
    cashierA = await createUserClient({ email: uniqueEmail('tplCash') })
    waiterA = await createUserClient({ email: uniqueEmail('tplWait') })
    const tenantA = await createTenant({
      name: 'TPL Bar A',
      slug: uniqueSlug('tpl-a'),
      ownerId: ownerA.userId,
    })
    await createTenant({ name: 'TPL Bar B', slug: uniqueSlug('tpl-b'), ownerId: ownerB.userId })

    const service = getServiceClient()
    await service.from('memberships').insert([
      { tenant_id: tenantA.id, user_id: cashierA.userId, role: 'cashier' },
      { tenant_id: tenantA.id, user_id: waiterA.userId, role: 'waiter' },
    ])
    const { data: area, error: areaErr } = await service
      .from('floor_plan_areas')
      .insert({ tenant_id: tenantA.id, name: 'Salón', position: 0, number_start: 1 })
      .select('id, branch_id')
      .single()
    if (areaErr || !area) throw new Error(`seed area failed: ${areaErr?.message}`)
    areaA = area.id
    branchA = area.branch_id
    const { data: table, error: tableErr } = await service
      .from('physical_tables')
      .insert({ tenant_id: tenantA.id, label: '1', capacity: 4 })
      .select('id')
      .single()
    if (tableErr || !table) throw new Error(`seed table failed: ${tableErr?.message}`)
    tableA = table.id
    const { error: elErr } = await service.from('floor_plan_elements').insert({
      tenant_id: tenantA.id,
      area_id: areaA,
      kind: 'table',
      shape: 'rect',
      physical_table_id: tableA,
      x: 100,
      y: 100,
      width: 80,
      height: 80,
      z_index: 10,
    })
    if (elErr) throw new Error(`seed element failed: ${elErr.message}`)
  })

  afterAll(async () => {
    await deleteUser(ownerA.userId)
    await deleteUser(ownerB.userId)
    await deleteUser(cashierA.userId)
    await deleteUser(waiterA.userId)
  })

  it('la caja guarda una plantilla de todo el local', async () => {
    const { data, error } = await cashierA.client.rpc('fp_save_template', {
      p_branch_id: branchA,
      p_area_id: null,
      p_name: 'Noche de sábado',
    })
    expect(error).toBeNull()
    const saved = data as { id: string; tables: number; seats: number }
    expect(saved.tables).toBe(1)
    expect(saved.seats).toBe(4)
    templateId = saved.id
  })

  it('el mozo no guarda ni usa plantillas', async () => {
    const save = await waiterA.client.rpc('fp_save_template', {
      p_branch_id: branchA,
      p_area_id: null,
      p_name: 'Del mozo',
    })
    expect(save.error?.message).toContain('owner_required')
    const apply = await waiterA.client.rpc('fp_apply_template', { p_template_id: templateId })
    expect(apply.error?.message).toContain('owner_required')
    const { data } = await waiterA.client.from('floor_plan_templates').select('id')
    expect(data ?? []).toHaveLength(0)
  })

  it('otro bar no ve ni usa las plantillas de A', async () => {
    const { data } = await ownerB.client.from('floor_plan_templates').select('id')
    expect(data ?? []).toHaveLength(0)
    const apply = await ownerB.client.rpc('fp_apply_template', { p_template_id: templateId })
    expect(apply.error?.message).toContain('owner_required')
  })

  it('usarla deja la mesa como en la foto y guarda antes cómo estaba', async () => {
    const service = getServiceClient()
    await service.from('physical_tables').update({ label: 'X', capacity: 9 }).eq('id', tableA)
    await service.from('floor_plan_elements').update({ x: 500 }).eq('physical_table_id', tableA)

    const { data, error } = await ownerA.client.rpc('fp_apply_template', {
      p_template_id: templateId,
    })
    expect(error).toBeNull()
    const result = data as { applied: boolean; undo_id: string; kept_busy: string[] }
    expect(result.applied).toBe(true)
    expect(result.undo_id).toBeTruthy()

    const { data: table } = await service
      .from('physical_tables')
      .select('label, capacity, active')
      .eq('id', tableA)
      .single()
    expect(table).toMatchObject({ label: '1', capacity: 4, active: true })
    const { data: el } = await service
      .from('floor_plan_elements')
      .select('x')
      .eq('physical_table_id', tableA)
      .single()
    expect(el?.x).toBe(100)

    const { data: rows } = await ownerA.client
      .from('floor_plan_templates')
      .select('kind')
      .eq('branch_id', branchA)
    expect((rows ?? []).filter((row) => row.kind === 'auto')).toHaveLength(1)
  })
})
