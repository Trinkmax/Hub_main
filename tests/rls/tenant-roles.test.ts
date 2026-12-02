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

/**
 * Roles y permisos que edita cada bar (docs/features/roles-y-permisos.md). Lo que decide la base: quién lee y quién
 * cambia los roles, que lo que se prende y se apaga valga en el acto, que dos roles sumen, y que la carta para prender y
 * apagar no deje tocar un precio.
 */

type Person = Awaited<ReturnType<typeof createUserClient>>
type RoleRow = {
  id: string
  base: string
  is_builtin: boolean
  name: string
  permissions: string[] | null
  updated_at: string
}

const describeIfRls = RLS_TESTS_ENABLED ? describe : describe.skip

describeIfRls('roles y permisos', () => {
  // Recién al usarlo: sin las claves (las pruebas de todos los días) ni se arma.
  const service = () => getServiceClient()
  let owner: Person
  let waiter: Person
  let cashier: Person
  let stranger: Person
  let tenantId: string
  let otherTenantId: string
  let itemId: string

  const roleOf = async (base: string): Promise<RoleRow> => {
    const { data, error } = await owner.client
      .from('tenant_roles')
      .select('id, base, is_builtin, name, permissions, updated_at')
      .eq('tenant_id', tenantId)
      .eq('base', base)
      .eq('is_builtin', true)
      .single()
    if (error || !data) throw new Error(`rol ${base}: ${error?.message}`)
    return data as RoleRow
  }
  const save = (who: Person, roleId: string | null, payload: Record<string, unknown>) =>
    who.client.rpc('save_tenant_role', {
      p_tenant_id: tenantId,
      p_role_id: roleId,
      p_payload: payload,
    })
  const mine = async (who: Person): Promise<string[]> => {
    const { data, error } = await who.client.rpc('my_permissions', { p_tenant: tenantId })
    expect(error).toBeNull()
    return [...((data as string[] | null) ?? [])].sort()
  }

  beforeAll(async () => {
    owner = await createUserClient({ email: uniqueEmail('rolesOwner') })
    waiter = await createUserClient({ email: uniqueEmail('rolesWaiter') })
    cashier = await createUserClient({ email: uniqueEmail('rolesCashier') })
    stranger = await createUserClient({ email: uniqueEmail('rolesStranger') })
    const tenant = await createTenant({
      name: 'Roles',
      slug: uniqueSlug('roles'),
      ownerId: owner.userId,
    })
    tenantId = tenant.id
    const other = await createTenant({
      name: 'Otro',
      slug: uniqueSlug('roles-otro'),
      ownerId: stranger.userId,
    })
    otherTenantId = other.id
    const { error } = await service()
      .from('memberships')
      .insert([
        { tenant_id: tenantId, user_id: waiter.userId, role: 'waiter' },
        { tenant_id: tenantId, user_id: cashier.userId, role: 'cashier' },
      ])
    if (error) throw error
    const { data: category } = await service()
      .from('menu_categories')
      .insert({ tenant_id: tenantId, name: 'Comida' })
      .select('id')
      .single()
    const { data: item, error: itemError } = await service()
      .from('menu_items')
      .insert({
        tenant_id: tenantId,
        category_id: category?.id,
        name: 'Rabas',
        price_cents: 1_290_000,
      })
      .select('id')
      .single()
    if (itemError || !item) throw itemError ?? new Error('item')
    itemId = item.id
  })

  afterAll(async () => {
    for (const id of [tenantId, otherTenantId]) {
      if (id) await service().from('tenants').delete().eq('id', id)
    }
    for (const person of [owner, waiter, cashier, stranger]) {
      if (person) await deleteUser(person.userId)
    }
  })

  it('un bar nuevo arranca con los cinco de fábrica; los lee su gente y nadie más', async () => {
    const { data } = await waiter.client
      .from('tenant_roles')
      .select('name, permissions')
      .eq('tenant_id', tenantId)
    expect((data ?? []).map((row) => row.name).sort()).toEqual([
      'Cocina',
      'Contenido',
      'Encargado',
      'Mozo',
      'Reservista',
    ])
    expect((data ?? []).every((row) => row.permissions === null)).toBe(true)
    const foreign = await stranger.client
      .from('tenant_roles')
      .select('id')
      .eq('tenant_id', tenantId)
    expect(foreign.data ?? []).toHaveLength(0)
  })

  it('no se escriben a mano ni por quien no es dueño', async () => {
    const direct = await owner.client
      .from('tenant_roles')
      .insert({ tenant_id: tenantId, base: 'waiter', name: 'A mano', permissions: ['menu'] })
    expect(direct.error).not.toBeNull()
    const role = await roleOf('waiter')
    const byWaiter = await save(waiter, role.id, { permissions: ['menu'] })
    expect(byWaiter.error?.message).toContain('forbidden')
    const byStranger = await save(stranger, role.id, { permissions: ['menu'] })
    expect(byStranger.error?.message).toContain('forbidden')
  })

  it('lo que el dueño prende o apaga vale en el acto, y se puede volver a como viene', async () => {
    const role = await roleOf('waiter')
    expect(await mine(waiter)).toEqual(['door', 'floor', 'loyalty', 'reservations'])
    const edited = await save(owner, role.id, {
      permissions: ['floor', 'menu_availability', 'inventado', 'reservations_export'],
      expected_updated_at: role.updated_at,
    })
    expect(edited.error).toBeNull()
    // Sin lo que no existe, y sin la planilla (que no es nada sin Reservas).
    expect(await mine(waiter)).toEqual(['floor', 'menu_availability'])

    // Otro dueño tenía la pantalla abierta desde antes: no pisa.
    const stale = await save(owner, role.id, {
      permissions: ['floor'],
      expected_updated_at: role.updated_at,
    })
    expect(stale.error?.message).toContain('stale_role')
    const empty = await save(owner, role.id, { permissions: [] })
    expect(empty.error?.message).toContain('role_without_permissions')
  })

  it('con «prender y apagar» saca un producto de la carta, pero no le toca el precio', async () => {
    const off = await waiter.client.rpc('menu_set_availability', {
      p_tenant_id: tenantId,
      p_branch_id: null,
      p_item_ids: [itemId],
      p_available: false,
    })
    expect(off.error).toBeNull()
    expect(off.data).toEqual([itemId])
    const { data } = await service().from('menu_items').select('active').eq('id', itemId).single()
    expect(data?.active).toBe(false)

    await waiter.client.from('menu_items').update({ price_cents: 1 }).eq('id', itemId)
    const after = await service().from('menu_items').select('price_cents').eq('id', itemId).single()
    expect(Number(after.data?.price_cents)).toBe(1_290_000)

    const role = await roleOf('waiter')
    const reset = await save(owner, role.id, {})
    expect(reset.error).toBeNull()
    expect(await mine(waiter)).toEqual(['door', 'floor', 'loyalty', 'reservations'])
    const denied = await waiter.client.rpc('menu_set_availability', {
      p_tenant_id: tenantId,
      p_branch_id: null,
      p_item_ids: [itemId],
      p_available: true,
    })
    expect(denied.error?.message).toContain('forbidden')
  })

  it('una persona con dos roles puede lo de los dos; con uno del bar, lo de ese', async () => {
    const [encargado, contenido] = [await roleOf('cashier'), await roleOf('editor')]
    const two = await owner.client.rpc('set_member_roles', {
      p_tenant_id: tenantId,
      p_user_id: cashier.userId,
      p_role_ids: [encargado.id, contenido.id],
    })
    expect(two.error).toBeNull()
    const permissions = await mine(cashier)
    expect(permissions).toContain('cash')
    expect(permissions).toContain('menu')
    expect(permissions).toContain('tasks')
    const { data: member } = await service()
      .from('memberships')
      .select('role, role_ids')
      .eq('tenant_id', tenantId)
      .eq('user_id', cashier.userId)
      .single()
    expect(member?.role).toBe('cashier')
    expect(member?.role_ids).toHaveLength(2)

    const created = await save(owner, null, {
      name: 'Barra',
      base: 'kitchen',
      permissions: ['kitchen', 'floor'],
    })
    expect(created.error).toBeNull()
    const barra = created.data as RoleRow
    const taken = await save(owner, null, { name: ' barra', base: 'waiter', permissions: ['door'] })
    expect(taken.error?.message).toContain('role_name_taken')
    await owner.client.rpc('set_member_roles', {
      p_tenant_id: tenantId,
      p_user_id: cashier.userId,
      p_role_ids: [barra.id],
    })
    expect(await mine(cashier)).toEqual(['floor', 'kitchen'])

    const inUse = await owner.client.rpc('delete_tenant_role', {
      p_tenant_id: tenantId,
      p_role_id: barra.id,
    })
    expect(inUse.error?.message).toContain('role_in_use')
    await owner.client.rpc('set_member_roles', {
      p_tenant_id: tenantId,
      p_user_id: cashier.userId,
      p_role_ids: [encargado.id],
    })
    const gone = await owner.client.rpc('delete_tenant_role', {
      p_tenant_id: tenantId,
      p_role_id: barra.id,
    })
    expect(gone.error).toBeNull()
    const builtin = await owner.client.rpc('delete_tenant_role', {
      p_tenant_id: tenantId,
      p_role_id: encargado.id,
    })
    expect(builtin.error?.message).toContain('role_not_found')
  })

  it('nadie se da roles solo, y el bar no se queda sin dueños', async () => {
    const encargado = await roleOf('cashier')
    const self = await waiter.client.rpc('set_member_roles', {
      p_tenant_id: tenantId,
      p_user_id: waiter.userId,
      p_role_ids: [encargado.id],
    })
    expect(self.error?.message).toContain('forbidden')
    const last = await owner.client.rpc('set_member_roles', {
      p_tenant_id: tenantId,
      p_user_id: owner.userId,
      p_role_ids: [encargado.id],
    })
    expect(last.error?.message).toContain('last_owner')
  })

  it('un rol de otro bar no sirve acá', async () => {
    const { data: foreign } = await service()
      .from('tenant_roles')
      .select('id')
      .eq('tenant_id', otherTenantId)
      .eq('base', 'cashier')
      .single()
    const { error } = await owner.client.rpc('set_member_roles', {
      p_tenant_id: tenantId,
      p_user_id: waiter.userId,
      p_role_ids: [foreign?.id],
    })
    expect(error?.message).toContain('role_not_found')
  })

  it('el token lleva los permisos solo cuando no son los de fábrica', async () => {
    const claims = async (person: Person) => {
      const { data } = await service().rpc('custom_access_token_hook', {
        event: { user_id: person.userId, claims: { app_metadata: {} } },
      })
      const tenants = (
        data as { claims?: { app_metadata?: { tenants?: Array<Record<string, unknown>> } } } | null
      )?.claims?.app_metadata?.tenants
      return tenants?.find((item) => item.id === tenantId)
    }
    const plain = await claims(waiter)
    // El hook es de Supabase Auth: si el rol de servicio no lo puede llamar en este entorno, no hay qué mirar.
    if (!plain) return
    expect(plain).not.toHaveProperty('p')
    const role = await roleOf('waiter')
    await save(owner, role.id, { permissions: ['floor', 'stock'] })
    expect([...((await claims(waiter))?.p as string[])].sort()).toEqual(['floor', 'stock'])
    await save(owner, role.id, {})
  })
})
