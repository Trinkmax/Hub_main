import { randomUUID } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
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

/**
 * El tablero estilo Monday (migración 20261115230118_marketing_tasks_board_v2):
 * dueños, Contenido (`editor`) y anfitriona (`host`) trabajan las tareas; los
 * grupos los arma el dueño; a una tarea solo se suma gente que trabaja el
 * tablero de ESE bar; un mozo no ve nada; otro bar tampoco.
 */
describeIfRls('RLS — tablero de tareas estilo Monday', () => {
  let service: SupabaseClient
  let ownerA: Awaited<ReturnType<typeof createUserClient>>
  let hostA: Awaited<ReturnType<typeof createUserClient>>
  let editorA: Awaited<ReturnType<typeof createUserClient>>
  let waiterA: Awaited<ReturnType<typeof createUserClient>>
  let ownerB: Awaited<ReturnType<typeof createUserClient>>
  let tenantA: { id: string; slug: string }
  let groupId: string
  let taskId: string

  beforeAll(async () => {
    service = getServiceClient()
    ownerA = await createUserClient({ email: uniqueEmail('mtb-ownerA') })
    hostA = await createUserClient({ email: uniqueEmail('mtb-hostA') })
    editorA = await createUserClient({ email: uniqueEmail('mtb-editorA') })
    waiterA = await createUserClient({ email: uniqueEmail('mtb-waiterA') })
    ownerB = await createUserClient({ email: uniqueEmail('mtb-ownerB') })

    tenantA = await createTenant({
      name: 'Bar Tablero A',
      slug: uniqueSlug('mtba'),
      ownerId: ownerA.userId,
    })
    // El bar B solo existe para que su dueño sea «de otro bar».
    await createTenant({
      name: 'Bar Tablero B',
      slug: uniqueSlug('mtbb'),
      ownerId: ownerB.userId,
    })

    await service.from('memberships').insert([
      { tenant_id: tenantA.id, user_id: hostA.userId, role: 'host' },
      { tenant_id: tenantA.id, user_id: editorA.userId, role: 'editor' },
      { tenant_id: tenantA.id, user_id: waiterA.userId, role: 'waiter' },
    ])

    const { data: group } = await service
      .from('marketing_task_groups')
      .insert({ tenant_id: tenantA.id, name: 'Eventos', color: 'forest', position: 1 })
      .select('id')
      .single()
    groupId = (group as { id: string }).id

    const { data: task } = await service
      .from('marketing_tasks')
      .insert({
        tenant_id: tenantA.id,
        group_id: groupId,
        title: 'Diseñar el flyer de la noche de tacos',
        created_by: ownerA.userId,
      })
      .select('id')
      .single()
    taskId = (task as { id: string }).id
  })

  afterAll(async () => {
    for (const user of [ownerA, hostA, editorA, waiterA, ownerB]) {
      if (user) await deleteUser(user.userId)
    }
  })

  it('la anfitriona y Contenido ven el tablero de su bar', async () => {
    for (const user of [hostA, editorA]) {
      const tasks = await user.client.from('marketing_tasks').select('id')
      expect((tasks.data ?? []).map((row) => row.id)).toContain(taskId)
      const groups = await user.client.from('marketing_task_groups').select('id')
      expect((groups.data ?? []).map((row) => row.id)).toContain(groupId)
    }
  })

  it('un mozo del mismo bar y el dueño de otro bar no ven nada', async () => {
    for (const user of [waiterA, ownerB]) {
      for (const table of [
        'marketing_task_groups',
        'marketing_tasks',
        'marketing_task_people',
        'marketing_task_updates',
        'marketing_task_files',
      ] as const) {
        const { data } = await user.client.from(table).select('*').eq('tenant_id', tenantA.id)
        expect(data ?? [], `${table}`).toEqual([])
      }
    }
  })

  it('los grupos los arma el dueño: la anfitriona y Contenido no', async () => {
    for (const user of [hostA, editorA]) {
      const { error } = await user.client
        .from('marketing_task_groups')
        .insert({ tenant_id: tenantA.id, name: 'Intento', color: 'sky' })
        .select('id')
      expect(error).not.toBeNull()
    }
    const { error } = await ownerA.client
      .from('marketing_task_groups')
      .insert({ tenant_id: tenantA.id, name: 'Redes', color: 'violet', position: 2 })
      .select('id')
    expect(error).toBeNull()
  })

  it('Contenido crea una tarea y la anfitriona deja una actualización', async () => {
    const created = await editorA.client
      .from('marketing_tasks')
      .insert({
        tenant_id: tenantA.id,
        group_id: groupId,
        title: 'Reel del sushi',
        created_by: editorA.userId,
      })
      .select('id')
      .single()
    expect(created.error).toBeNull()

    const update = await hostA.client
      .from('marketing_task_updates')
      .insert({
        tenant_id: tenantA.id,
        task_id: taskId,
        author_id: hostA.userId,
        body: 'Te dejo las fotos',
      })
      .select('id')
      .single()
    expect(update.error).toBeNull()

    // Nadie escribe a nombre de otro.
    const forged = await hostA.client
      .from('marketing_task_updates')
      .insert({
        tenant_id: tenantA.id,
        task_id: taskId,
        author_id: ownerA.userId,
        body: 'Soy el dueño',
      })
      .select('id')
    expect(forged.error).not.toBeNull()
  })

  it('a una tarea se suma gente del tablero de ese bar, nunca un mozo', async () => {
    const host = await ownerA.client
      .from('marketing_task_people')
      .insert({ tenant_id: tenantA.id, task_id: taskId, user_id: hostA.userId, role: 'involved' })
      .select('id')
    expect(host.error).toBeNull()

    const waiter = await ownerA.client
      .from('marketing_task_people')
      .insert({ tenant_id: tenantA.id, task_id: taskId, user_id: waiterA.userId, role: 'involved' })
      .select('id')
    expect(waiter.error).not.toBeNull()

    const otherBar = await ownerA.client
      .from('marketing_task_people')
      .insert({
        tenant_id: tenantA.id,
        task_id: taskId,
        user_id: ownerB.userId,
        role: 'responsible',
      })
      .select('id')
    expect(otherBar.error).not.toBeNull()
  })

  it('nadie se adueña de una tarea ajena para borrarla (candado del 15/11/2026)', async () => {
    await hostA.client
      .from('marketing_tasks')
      .update({ created_by: hostA.userId, completed_by: hostA.userId })
      .eq('id', taskId)
    const { data: after } = await service
      .from('marketing_tasks')
      .select('created_by, completed_by')
      .eq('id', taskId)
      .single()
    expect(after?.created_by).toBe(ownerA.userId)
    expect(after?.completed_by).toBeNull()

    const sneaky = await hostA.client
      .from('marketing_tasks')
      .insert({
        tenant_id: tenantA.id,
        group_id: groupId,
        title: 'A nombre del dueño',
        created_by: ownerA.userId,
      })
      .select('created_by')
      .single()
    expect(sneaky.data?.created_by).toBe(hostA.userId)
  })

  it('borra una tarea el dueño o quien la creó', async () => {
    const byHost = await hostA.client.from('marketing_tasks').delete().eq('id', taskId).select('id')
    expect(byHost.data ?? []).toEqual([])

    const byOwner = await ownerA.client
      .from('marketing_tasks')
      .delete()
      .eq('id', taskId)
      .select('id')
    expect((byOwner.data ?? []).map((row) => row.id)).toEqual([taskId])
  })

  it('anon no llega a ninguna tabla del tablero', async () => {
    const anon = getAnonClient()
    for (const table of [
      'marketing_task_groups',
      'marketing_task_people',
      'marketing_task_updates',
      'marketing_task_files',
    ] as const) {
      const { data, error } = await anon.from(table).select('*')
      expect(error !== null || (data ?? []).length === 0).toBe(true)
    }
  })
})

/**
 * El tablero de los socios (migración tablero_de_tareas): grupos que ven solo ellos, columnas
 * propias, Completados, papelera con «Deshacer», conversación con respuestas y la campanita.
 */
describeIfRls('RLS — el tablero de los socios', () => {
  type User = Awaited<ReturnType<typeof createUserClient>>
  type Notice = { kind: string; task_title: string; old_value: unknown; new_value: unknown }

  let service: SupabaseClient
  let maxi: User
  let porte: User
  let luz: User
  let mozo: User
  let otherBar: User
  let bar: { id: string }
  let elsewhere: { id: string }

  const team = randomUUID()
  const owners = randomUUID()
  const field = randomUUID()
  const report = randomUUID()
  const poster = randomUUID()

  const apply = (user: User, items: Record<string, unknown>[], tenantId = bar.id) =>
    user.client.rpc('marketing_apply_tasks', { p_tenant: tenantId, p_items: items })
  const noticesOf = async (user: User) => {
    const { data } = await user.client
      .from('marketing_task_notices')
      .select('kind, task_title, old_value, new_value')
      .order('created_at')
    return (data ?? []) as Notice[]
  }
  const forgetNotices = () =>
    service.from('marketing_task_notices').delete().eq('tenant_id', bar.id)
  const taskRow = async (id: string) => {
    const { data } = await service.from('marketing_tasks').select('*').eq('id', id).single()
    return data as Record<string, unknown>
  }

  beforeAll(async () => {
    service = getServiceClient()
    maxi = await createUserClient({ email: uniqueEmail('tds-maxi') })
    porte = await createUserClient({ email: uniqueEmail('tds-porte') })
    luz = await createUserClient({ email: uniqueEmail('tds-luz') })
    mozo = await createUserClient({ email: uniqueEmail('tds-mozo') })
    otherBar = await createUserClient({ email: uniqueEmail('tds-otro') })
    bar = await createTenant({
      name: 'Bar de los socios',
      slug: uniqueSlug('tds'),
      ownerId: maxi.userId,
    })
    elsewhere = await createTenant({
      name: 'Otro bar',
      slug: uniqueSlug('tdso'),
      ownerId: otherBar.userId,
    })
    await service.from('memberships').insert([
      { tenant_id: bar.id, user_id: porte.userId, role: 'owner' },
      { tenant_id: bar.id, user_id: luz.userId, role: 'host' },
      { tenant_id: bar.id, user_id: mozo.userId, role: 'waiter' },
    ])

    const groups = await maxi.client.from('marketing_task_groups').insert([
      { id: team, tenant_id: bar.id, name: 'Eventos', position: 1, visibility: 'team' },
      { id: owners, tenant_id: bar.id, name: 'Administración', position: 2, visibility: 'owners' },
    ])
    expect(groups.error).toBeNull()
    const fields = await maxi.client.from('marketing_task_fields').insert({
      id: field,
      tenant_id: bar.id,
      name: 'Sucursal',
      options: [
        { id: 'a', label: 'Cerro', color: 'forest' },
        { id: 'b', label: 'Ambas', color: 'violet' },
      ],
    })
    expect(fields.error).toBeNull()

    const created = await apply(maxi, [
      {
        id: report,
        new: true,
        title: 'Informe de rentabilidad',
        group: owners,
        position: 1,
        owners: [porte.userId],
        fields: { [field]: 'a' },
      },
      {
        id: poster,
        new: true,
        title: 'Cartel de la entrada',
        group: team,
        position: 1,
        owners: [luz.userId],
        involved: [porte.userId],
      },
    ])
    expect(created.error).toBeNull()
    expect(created.data).toBe(2)
  })

  afterAll(async () => {
    // Primero los bares: el tablero apunta a su gente.
    for (const tenant of [bar, elsewhere]) {
      if (tenant) await service.from('tenants').delete().eq('id', tenant.id)
    }
    for (const user of [maxi, porte, luz, mozo, otherBar]) {
      if (user) await deleteUser(user.userId)
    }
  })

  it('un grupo de los socios no lo ve el resto del equipo: ni sus tareas ni quién está', async () => {
    const groups = await luz.client.from('marketing_task_groups').select('id')
    expect((groups.data ?? []).map((row) => row.id)).toEqual([team])
    const tasks = await luz.client.from('marketing_tasks').select('id')
    expect((tasks.data ?? []).map((row) => row.id)).toEqual([poster])
    const people = await luz.client
      .from('marketing_task_people')
      .select('user_id')
      .eq('task_id', report)
    expect(people.data).toEqual([])
    // El otro socio, sí.
    const seen = await porte.client.from('marketing_tasks').select('id').eq('id', report)
    expect(seen.data).toHaveLength(1)
  })

  it('ni carga ahí, ni manda una tarea suya, ni toca una que no ve', async () => {
    const created = await apply(luz, [{ id: randomUUID(), new: true, title: 'x', group: owners }])
    expect(created.error?.code).toBe('42501')
    const moved = await apply(luz, [{ id: poster, group: owners }])
    expect(moved.error?.code).toBe('42501')
    const renamed = await apply(luz, [{ id: report, title: 'Hackeada' }])
    expect(renamed.data).toBe(0)
    expect((await taskRow(report)).title).toBe('Informe de rentabilidad')
  })

  it('a quien no ve el grupo no se le asigna nada ahí', async () => {
    const { error } = await apply(maxi, [{ id: report, owners: [luz.userId] }])
    expect(error?.code).toBe('42501')
  })

  it('un mozo y otro bar no ven ni escriben nada', async () => {
    for (const user of [mozo, otherBar]) {
      for (const table of [
        'marketing_task_groups',
        'marketing_task_fields',
        'marketing_tasks',
        'marketing_task_notices',
        'marketing_task_update_likes',
      ] as const) {
        const { data } = await user.client.from(table).select('*').eq('tenant_id', bar.id)
        expect(data ?? [], table).toEqual([])
      }
      const { error } = await apply(user, [
        { id: randomUUID(), new: true, title: 'x', group: team },
      ])
      expect(error?.code).toBe('42501')
    }
  })

  it('los grupos y las columnas los arman los socios', async () => {
    const group = await luz.client
      .from('marketing_task_groups')
      .insert({ tenant_id: bar.id, name: 'Mío' })
    expect(group.error?.code).toBe('42501')
    const column = await luz.client
      .from('marketing_task_fields')
      .insert({ tenant_id: bar.id, name: 'Mía', options: [{ id: 'a', label: 'A', color: 'sky' }] })
    expect(column.error?.code).toBe('42501')
    const columns = await luz.client.from('marketing_task_fields').select('id')
    expect((columns.data ?? []).map((row) => row.id)).toEqual([field])
  })

  it('varias tareas se guardan todas o ninguna', async () => {
    const id = randomUUID()
    const { error } = await apply(luz, [
      { id, new: true, title: 'Buena', group: team },
      { id: randomUUID(), new: true, title: 'Mala', group: owners },
    ])
    expect(error).not.toBeNull()
    const { data } = await service.from('marketing_tasks').select('id').eq('id', id)
    expect(data).toEqual([])
  })

  it('avisa a quien está en la tarea, nunca a quien hizo el cambio', async () => {
    await forgetNotices()
    // Lo que se cambia recién creada no avisa aparte: ya va en «te sumó a una tarea nueva».
    await service
      .from('marketing_tasks')
      .update({ created_at: new Date(Date.now() - 86_400_000).toISOString() })
      .eq('id', poster)
    await apply(maxi, [{ id: poster, status: 'in_progress' }])
    await apply(maxi, [{ id: poster, status: 'blocked' }])

    // Dos cambios de estado seguidos son un solo aviso, de donde estaba a donde quedó.
    for (const user of [luz, porte]) {
      const notices = await noticesOf(user)
      expect(notices.map((notice) => notice.kind)).toEqual(['status'])
      expect(notices[0]?.old_value).toMatchObject({ s: 'todo' })
      expect(notices[0]?.new_value).toMatchObject({ s: 'blocked' })
    }
    expect(await noticesOf(maxi)).toEqual([])
  })

  it('cada uno marca como leídos los suyos, y nadie inventa ni reescribe un aviso', async () => {
    const forged = await luz.client.from('marketing_task_notices').insert({
      tenant_id: bar.id,
      user_id: maxi.userId,
      actor_id: luz.userId,
      task_id: poster,
      task_title: 'x',
      kind: 'new',
    })
    expect(forged.error?.code).toBe('42501')
    const rewritten = await luz.client
      .from('marketing_task_notices')
      .update({ task_title: 'x' })
      .eq('tenant_id', bar.id)
    expect(rewritten.error?.code).toBe('42501')

    const read = await luz.client
      .from('marketing_task_notices')
      .update({ read_at: new Date().toISOString() })
      .eq('tenant_id', bar.id)
      .select('user_id')
    expect(read.error).toBeNull()
    expect(new Set((read.data ?? []).map((row) => row.user_id))).toEqual(new Set([luz.userId]))
  })

  it('Completados: solo lo terminado, y reabrirla la devuelve a su grupo', async () => {
    await apply(luz, [{ id: poster, archived: true }])
    expect((await taskRow(poster)).archived_at).toBeNull()

    await apply(luz, [{ id: poster, status: 'done', archived: true }])
    const finished = await taskRow(poster)
    expect(finished.archived_at).not.toBeNull()
    expect(finished.completed_by).toBe(luz.userId)

    await apply(luz, [{ id: poster, status: 'in_progress' }])
    const reopened = await taskRow(poster)
    expect(reopened.archived_at).toBeNull()
    expect(reopened.completed_at).toBeNull()
    expect(reopened.group_id).toBe(team)
  })

  it('borra un socio o quien la creó, y se puede deshacer', async () => {
    const byLuz = await apply(luz, [{ id: poster, deleted: true }])
    expect(byLuz.error?.code).toBe('42501')

    const mine = randomUUID()
    await apply(luz, [{ id: mine, new: true, title: 'De Luz', group: team }])
    expect((await apply(luz, [{ id: mine, deleted: true }])).error).toBeNull()
    const deleted = await taskRow(mine)
    expect(deleted.deleted_at).not.toBeNull()
    expect(deleted.deleted_by).toBe(luz.userId)

    expect((await apply(luz, [{ id: mine, deleted: false }])).error).toBeNull()
    expect((await taskRow(mine)).deleted_at).toBeNull()
  })

  it('borrar un grupo se lleva sus tareas, y deshacerlo trae solo esas', async () => {
    const group = randomUUID()
    const [kept, gone] = [randomUUID(), randomUUID()]
    await maxi.client
      .from('marketing_task_groups')
      .insert({ id: group, tenant_id: bar.id, name: 'Obra', visibility: 'team', position: 3 })
    await apply(maxi, [
      { id: kept, new: true, title: 'Queda', group },
      { id: gone, new: true, title: 'Ya borrada', group },
    ])
    await apply(maxi, [{ id: gone, deleted: true }])

    const byLuz = await luz.client.rpc('marketing_set_group_deleted', {
      p_group: group,
      p_deleted: true,
    })
    expect(byLuz.error).not.toBeNull()

    const setDeleted = (deleted: boolean) =>
      maxi.client.rpc('marketing_set_group_deleted', { p_group: group, p_deleted: deleted })
    expect((await setDeleted(true)).data).toBe(1)
    expect((await taskRow(kept)).deleted_at).not.toBeNull()
    expect((await setDeleted(false)).data).toBe(1)
    expect((await taskRow(kept)).deleted_at).toBeNull()
    expect((await taskRow(gone)).deleted_at).not.toBeNull()
  })

  it('la conversación: etiquetar avisa, responder cuelga del mensaje y cada uno borra lo suyo', async () => {
    await apply(maxi, [{ id: poster, owners: [luz.userId], involved: [porte.userId] }])
    await forgetNotices()
    const [first, reply] = [randomUUID(), randomUUID()]
    const say = (user: User, row: Record<string, unknown>) =>
      user.client
        .from('marketing_task_updates')
        .insert({ tenant_id: bar.id, task_id: poster, author_id: user.userId, ...row })
    expect(
      (
        await say(maxi, {
          id: first,
          body: 'Mirá @Luz',
          rich: [{ x: 'Mirá ' }, { m: luz.userId }],
        })
      ).error,
    ).toBeNull()
    expect((await noticesOf(luz)).map((notice) => notice.kind)).toEqual(['mention'])
    expect((await noticesOf(porte)).map((notice) => notice.kind)).toEqual(['comment'])

    expect((await say(luz, { id: reply, body: 'Dale', parent_id: first })).error).toBeNull()
    expect((await noticesOf(maxi)).map((notice) => notice.kind)).toEqual(['reply'])

    const setDeleted = (user: User, id: string, deleted: boolean) =>
      user.client.rpc('marketing_set_update_deleted', { p_update: id, p_deleted: deleted })
    expect((await setDeleted(luz, first, true)).error?.code).toBe('42501')
    expect((await setDeleted(maxi, first, true)).data).toBe(2)
    expect((await setDeleted(maxi, first, false)).data).toBe(2)
  })

  it('nadie pone «me gusta» por otro', async () => {
    const { data: update } = await service
      .from('marketing_task_updates')
      .select('id')
      .eq('task_id', poster)
      .is('parent_id', null)
      .limit(1)
      .single()
    const like = (user: User, userId: string) =>
      user.client
        .from('marketing_task_update_likes')
        .insert({ tenant_id: bar.id, update_id: update?.id, user_id: userId })
    expect((await like(luz, maxi.userId)).error?.code).toBe('42501')
    expect((await like(luz, luz.userId)).error).toBeNull()
  })

  it('si un grupo pasa a ser de los socios, el resto deja de ver sus tareas y sus avisos', async () => {
    expect((await noticesOf(luz)).length).toBeGreaterThan(0)
    const changed = await maxi.client
      .from('marketing_task_groups')
      .update({ visibility: 'owners' })
      .eq('id', team)
    expect(changed.error).toBeNull()
    const tasks = await luz.client.from('marketing_tasks').select('id').eq('group_id', team)
    expect(tasks.data).toEqual([])
    const about = (await noticesOf(luz)).map((notice) => notice.task_title)
    expect(about).not.toContain('Cartel de la entrada')
  })
})
