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

/**
 * Tutoriales (docs/features/tutoriales.md). Lo que decide la base: cada uno lee los de sus roles y los de todos, publicados;
 * los carga solo un dueño del bar; «lo vi» lo escribe cada uno por la función, solo de los suyos; y el dueño ve quién vio
 * cada uno. Si cambia el video, vuelve a quedar pendiente.
 */

type Person = Awaited<ReturnType<typeof createUserClient>>

const describeIfRls = RLS_TESTS_ENABLED ? describe : describe.skip

const VIDEO = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
const OTHER_VIDEO = 'https://www.youtube.com/watch?v=jNQXAC9IVRw'

describeIfRls('tutoriales', () => {
  const service = () => getServiceClient()
  let owner: Person
  let waiter: Person
  let kitchen: Person
  let accountant: Person
  let stranger: Person
  let tenantId: string
  let otherTenantId: string
  const roles: Record<string, string> = {}
  const ids: Record<string, string> = {}

  const titles = async (who: Person): Promise<string[]> => {
    const { data, error } = await who.client
      .from('tutorials')
      .select('title')
      .eq('tenant_id', tenantId)
      .order('position', { ascending: true })
    expect(error).toBeNull()
    return (data ?? []).map((row) => row.title as string)
  }
  const mark = (who: Person, title: string, finished: boolean) =>
    who.client.rpc('mark_tutorial_seen', {
      p_tutorial_id: ids[title],
      p_finished: finished,
    })
  const viewsOf = async (who: Person) => {
    const { data, error } = await who.client
      .from('tutorial_views')
      .select('tutorial_id, user_id, finished_at')
      .eq('tenant_id', tenantId)
    expect(error).toBeNull()
    return data ?? []
  }

  beforeAll(async () => {
    owner = await createUserClient({ email: uniqueEmail('tutOwner') })
    waiter = await createUserClient({ email: uniqueEmail('tutWaiter') })
    kitchen = await createUserClient({ email: uniqueEmail('tutKitchen') })
    accountant = await createUserClient({ email: uniqueEmail('tutCont') })
    stranger = await createUserClient({ email: uniqueEmail('tutStranger') })
    tenantId = (
      await createTenant({ name: 'Tutoriales', slug: uniqueSlug('tut'), ownerId: owner.userId })
    ).id
    otherTenantId = (
      await createTenant({ name: 'Otro', slug: uniqueSlug('tut-otro'), ownerId: stranger.userId })
    ).id
    const { error: membersError } = await service()
      .from('memberships')
      .insert([
        { tenant_id: tenantId, user_id: waiter.userId, role: 'waiter' },
        { tenant_id: tenantId, user_id: kitchen.userId, role: 'kitchen' },
        { tenant_id: tenantId, user_id: accountant.userId, role: 'accountant' },
      ])
    if (membersError) throw membersError
    const { data: roleRows, error: rolesError } = await service()
      .from('tenant_roles')
      .select('id, base')
      .eq('tenant_id', tenantId)
      .eq('is_builtin', true)
    if (rolesError) throw rolesError
    for (const role of roleRows ?? []) roles[role.base] = role.id

    // Con la sesión del dueño: es quien los carga. Todas las filas con las mismas claves.
    const tutorial = (
      title: string,
      position: number,
      over: { for_everyone?: boolean; role_ids?: string[]; published?: boolean },
    ) => ({
      tenant_id: tenantId,
      title,
      video_url: VIDEO,
      section: 'salon',
      position,
      for_everyone: over.for_everyone ?? false,
      role_ids: over.role_ids ?? [],
      published: over.published ?? true,
    })
    const { data: rows, error } = await owner.client
      .from('tutorials')
      .insert([
        tutorial('De todos', 1, { for_everyone: true }),
        tutorial('De mozos', 2, { role_ids: [roles.waiter ?? ''] }),
        tutorial('De cocina', 3, { role_ids: [roles.kitchen ?? ''] }),
        tutorial('De dueños', 4, {}),
        tutorial('Apagado', 5, { for_everyone: true, published: false }),
      ])
      .select('id, title')
    if (error) throw error
    for (const row of rows ?? []) ids[row.title] = row.id
  })

  afterAll(async () => {
    for (const id of [tenantId, otherTenantId]) {
      if (id) await service().from('tenants').delete().eq('id', id)
    }
    for (const person of [owner, waiter, kitchen, accountant, stranger]) {
      if (person) await deleteUser(person.userId)
    }
  })

  it('cada uno lee los suyos: los de todos y los de su rol, publicados', async () => {
    expect(await titles(owner)).toEqual([
      'De todos',
      'De mozos',
      'De cocina',
      'De dueños',
      'Apagado',
    ])
    expect(await titles(waiter)).toEqual(['De todos', 'De mozos'])
    expect(await titles(kitchen)).toEqual(['De todos', 'De cocina'])
    // La contadora entra solo a Administración; el dueño de otro bar no es de este.
    expect(await titles(accountant)).toEqual([])
    expect(await titles(stranger)).toEqual([])
    const anon = await getAnonClient().from('tutorials').select('id')
    expect(anon.error).not.toBeNull()
  })

  it('quien tiene dos roles lee los de los dos, en el acto', async () => {
    const both = await owner.client.rpc('set_member_roles', {
      p_tenant_id: tenantId,
      p_user_id: waiter.userId,
      p_role_ids: [roles.waiter, roles.kitchen],
    })
    expect(both.error).toBeNull()
    expect(await titles(waiter)).toEqual(['De todos', 'De mozos', 'De cocina'])
    const back = await owner.client.rpc('set_member_roles', {
      p_tenant_id: tenantId,
      p_user_id: waiter.userId,
      p_role_ids: [roles.waiter],
    })
    expect(back.error).toBeNull()
    expect(await titles(waiter)).toEqual(['De todos', 'De mozos'])
  })

  it('los carga, cambia, ordena y borra solo un dueño de ese bar', async () => {
    const extra = {
      tenant_id: tenantId,
      title: 'Colado',
      video_url: VIDEO,
      for_everyone: true,
    }
    for (const person of [waiter, accountant, stranger]) {
      const inserted = await person.client.from('tutorials').insert(extra)
      expect(inserted.error?.code).toBe('42501')
      const updated = await person.client
        .from('tutorials')
        .update({ title: 'Cambiado' })
        .eq('tenant_id', tenantId)
        .select('id')
      expect(updated.data ?? []).toHaveLength(0)
      const deleted = await person.client
        .from('tutorials')
        .delete()
        .eq('tenant_id', tenantId)
        .select('id')
      expect(deleted.data ?? []).toHaveLength(0)
      const ordered = await person.client.rpc('reorder_tutorials', {
        p_tenant_id: tenantId,
        p_ordered_ids: [ids['De mozos'], ids['De todos']],
      })
      expect(ordered.data ?? 0).toBe(0)
    }
    expect(await titles(owner)).toHaveLength(5)
    expect((await titles(owner))[0]).toBe('De todos')

    const moved = await owner.client.rpc('reorder_tutorials', {
      p_tenant_id: tenantId,
      p_ordered_ids: [ids['De mozos'], ids['De todos']],
    })
    expect(moved.error).toBeNull()
    expect(moved.data).toBe(2)
    expect((await titles(owner)).slice(0, 2)).toEqual(['De mozos', 'De todos'])
  })

  it('«lo vi»: cada uno lo suyo y solo de los que le tocan; el dueño ve lo de todos', async () => {
    expect((await mark(waiter, 'De mozos', false)).error).toBeNull()
    expect((await viewsOf(waiter)).map((view) => view.finished_at)).toEqual([null])
    expect((await mark(waiter, 'De mozos', true)).error).toBeNull()
    // Volver a abrirlo no lo deja sin ver.
    expect((await mark(waiter, 'De mozos', false)).error).toBeNull()
    const own = await viewsOf(waiter)
    expect(own).toHaveLength(1)
    expect(own[0]?.finished_at).not.toBeNull()

    for (const title of ['De cocina', 'De dueños', 'Apagado']) {
      expect((await mark(waiter, title, true)).error?.message, title).toContain(
        'tutorial_not_found',
      )
    }
    expect((await mark(accountant, 'De todos', true)).error?.message).toContain(
      'tutorial_not_found',
    )
    expect((await mark(stranger, 'De todos', true)).error?.message).toContain('tutorial_not_found')

    expect((await mark(kitchen, 'De todos', true)).error).toBeNull()
    expect(await viewsOf(waiter)).toHaveLength(1)
    expect(await viewsOf(kitchen)).toHaveLength(1)
    expect(await viewsOf(owner)).toHaveLength(2)
    expect(await viewsOf(stranger)).toHaveLength(0)
  })

  it('las vistas no se escriben a mano: nadie marca por otro', async () => {
    const forged = await waiter.client.from('tutorial_views').insert({
      tutorial_id: ids['De todos'],
      tenant_id: tenantId,
      user_id: kitchen.userId,
    })
    expect(forged.error).not.toBeNull()
    const wiped = await owner.client.from('tutorial_views').delete().eq('tenant_id', tenantId)
    expect(wiped.error).not.toBeNull()
    expect(await viewsOf(owner)).toHaveLength(2)
  })

  it('otro video es otro tutorial: les vuelve a quedar pendiente; corregir el nombre, no', async () => {
    const renamed = await owner.client
      .from('tutorials')
      .update({ title: 'De mozos, corregido', video_url: VIDEO })
      .eq('tenant_id', tenantId)
      .eq('id', ids['De mozos'] ?? '')
    expect(renamed.error).toBeNull()
    expect(await viewsOf(waiter)).toHaveLength(1)

    const replaced = await owner.client
      .from('tutorials')
      .update({ video_url: OTHER_VIDEO })
      .eq('tenant_id', tenantId)
      .eq('id', ids['De mozos'] ?? '')
    expect(replaced.error).toBeNull()
    expect(await viewsOf(waiter)).toHaveLength(0)
    // Las de los demás videos quedan como estaban.
    expect(await viewsOf(kitchen)).toHaveLength(1)
  })

  it('borrar uno se lleva quién lo había visto', async () => {
    const { error } = await owner.client
      .from('tutorials')
      .delete()
      .eq('tenant_id', tenantId)
      .eq('id', ids['De todos'] ?? '')
    expect(error).toBeNull()
    expect(await viewsOf(owner)).toHaveLength(0)
  })

  it('solo entra un link https, con nombre', async () => {
    const bad = (over: Record<string, unknown>) =>
      owner.client
        .from('tutorials')
        .insert({ tenant_id: tenantId, title: 'X', video_url: VIDEO, ...over })
    expect((await bad({ video_url: 'http://youtu.be/dQw4w9WgXcQ' })).error?.code).toBe('23514')
    expect((await bad({ title: '   ' })).error?.code).toBe('23514')
    expect((await bad({ section: 'Sección rara' })).error?.code).toBe('23514')
  })
})
