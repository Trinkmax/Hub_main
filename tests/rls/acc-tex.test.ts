import { randomUUID } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  createUserClient,
  deleteUser,
  getAnonClient,
  getServiceClient,
  RLS_TESTS_ENABLED,
  uniqueEmail,
  uniqueSlug,
} from './setup'

/**
 * Tex (migraciones 20261105120000 a 120300, 20261201233142 y 20261202000425): la charla es de quien la tuvo; cada uno ve sus
 * acciones, y quien lee Administración además las de un comprobante; un mensaje no se edita ni se borra; una
 * charla no se borra; lo usan los roles del panel, el encargado y el mozo, no la cocina; nada entre bares y nada
 * para anónimos.
 * Corre contra el Supabase local del job `rls`.
 */

const describeIfRls = RLS_TESTS_ENABLED ? describe : describe.skip

type UserCtx = Awaited<ReturnType<typeof createUserClient>>

async function createAccountingTenant(name: string, ownerId: string): Promise<string> {
  const service = getServiceClient()
  const { data, error } = await service
    .from('tenants')
    .insert({ name, slug: uniqueSlug('acc-tex'), feature_flags: { accounting: true } })
    .select('id')
    .single()
  if (error || !data) throw new Error(`create tenant failed: ${error?.message}`)
  const tenantId = (data as { id: string }).id
  const { error: memberError } = await service
    .from('memberships')
    .insert({ tenant_id: tenantId, user_id: ownerId, role: 'owner' })
  if (memberError) throw new Error(`create membership failed: ${memberError.message}`)
  // Quien crea el bar administra los accesos de Administración.
  const { error: accessError } = await service.from('acc_access').insert({
    tenant_id: tenantId,
    user_id: ownerId,
    display_name: 'Dueño de prueba',
    is_admin: true,
    source: 'platform',
  })
  if (accessError) throw new Error(`create access failed: ${accessError.message}`)
  return tenantId
}

describeIfRls('Tex', () => {
  let owner: UserCtx
  let stranger: UserCtx
  let tenantId: string
  let threadId: string
  const actionId = randomUUID()

  const asOwner = (): SupabaseClient => owner.client

  beforeAll(async () => {
    owner = await createUserClient({ email: uniqueEmail('tex-owner') })
    stranger = await createUserClient({ email: uniqueEmail('tex-otro') })
    tenantId = await createAccountingTenant('Bar de Tex', owner.userId)
    await createAccountingTenant('Otro bar', stranger.userId)
    const { data, error } = await asOwner()
      .from('acc_tex_threads')
      .insert({ tenant_id: tenantId, user_id: owner.userId, title: 'hola' })
      .select('id')
      .single()
    if (error || !data) throw new Error(`create thread failed: ${error?.message}`)
    threadId = (data as { id: string }).id
    await asOwner()
      .from('acc_tex_messages')
      .insert({
        thread_id: threadId,
        tenant_id: tenantId,
        user_id: owner.userId,
        seq: 0,
        role: 'user',
        content: [{ type: 'text', text: 'hola' }],
      })
    await asOwner().from('acc_tex_actions').insert({
      id: actionId,
      thread_id: threadId,
      tenant_id: tenantId,
      user_id: owner.userId,
      tool_use_id: 'tu_1',
      kind: 'compra',
      payload: {},
      ticket: {},
    })
  })

  afterAll(async () => {
    const service = getServiceClient()
    await service.from('tenants').delete().eq('id', tenantId)
    await deleteUser(owner.userId)
    await deleteUser(stranger.userId)
  })

  it('quien charló ve su charla', async () => {
    const { data } = await asOwner().from('acc_tex_messages').select('id').eq('thread_id', threadId)
    expect(data).toHaveLength(1)
  })

  it('el mensaje guarda el JSON tal cual: el orden de las claves no cambia', async () => {
    const { data } = await asOwner()
      .from('acc_tex_messages')
      .select('content')
      .eq('thread_id', threadId)
      .single()
    expect(JSON.stringify((data as { content: unknown }).content)).toBe(
      '[{"type":"text","text":"hola"}]',
    )
  })

  it('un mensaje no se edita ni se borra', async () => {
    const update = await asOwner()
      .from('acc_tex_messages')
      .update({ seq: 9 })
      .eq('thread_id', threadId)
    expect(update.error?.code).toBe('42501')
    const remove = await asOwner().from('acc_tex_messages').delete().eq('thread_id', threadId)
    expect(remove.error?.code).toBe('42501')
  })

  it('una charla y una acción no se borran', async () => {
    const thread = await asOwner().from('acc_tex_threads').delete().eq('id', threadId)
    expect(thread.error?.code).toBe('42501')
    const action = await asOwner().from('acc_tex_actions').delete().eq('id', actionId)
    expect(action.error?.code).toBe('42501')
  })

  it('otro bar no ve nada y no puede escribir en este', async () => {
    const threads = await stranger.client.from('acc_tex_threads').select('id').eq('id', threadId)
    expect(threads.data).toEqual([])
    const messages = await stranger.client
      .from('acc_tex_messages')
      .select('id')
      .eq('thread_id', threadId)
    expect(messages.data).toEqual([])
    const actions = await stranger.client.from('acc_tex_actions').select('id').eq('id', actionId)
    expect(actions.data).toEqual([])
    const insert = await stranger.client
      .from('acc_tex_threads')
      .insert({ tenant_id: tenantId, user_id: stranger.userId })
    expect(insert.error?.code).toBe('42501')
    const update = await stranger.client
      .from('acc_tex_actions')
      .update({ status: 'done' })
      .eq('id', actionId)
      .select('id')
    expect(update.data).toEqual([])
  })

  it('nadie crea una charla a nombre de otro', async () => {
    const insert = await stranger.client
      .from('acc_tex_threads')
      .insert({ tenant_id: tenantId, user_id: owner.userId })
    expect(insert.error?.code).toBe('42501')
  })

  it('un anónimo no tiene permiso', async () => {
    const anon = getAnonClient()
    const { error } = await anon.from('acc_tex_threads').select('id').limit(1)
    expect(error?.code).toBe('42501')
  })
})

describeIfRls('Tex en todo el panel', () => {
  let owner: UserCtx
  let partner: UserCtx
  let editor: UserCtx
  let host: UserCtx
  let accountant: UserCtx
  /** El encargado (01/12/2026): entra al panel a las reservas y tiene a Tex. */
  let encargado: UserCtx
  let waiter: UserCtx
  let kitchen: UserCtx
  let tenantId: string
  let ownerThread: string
  const customerActionId = randomUUID()
  const documentActionId = randomUUID()

  const add = async (ctx: UserCtx, role: string) => {
    const { error } = await getServiceClient()
      .from('memberships')
      .insert({ tenant_id: tenantId, user_id: ctx.userId, role })
    if (error) throw new Error(`membership ${role} failed: ${error.message}`)
  }

  /** Abre una charla, le manda un mensaje y deja una acción. Devuelve los errores que hubo. */
  const chat = async (ctx: UserCtx) => {
    const thread = await ctx.client
      .from('acc_tex_threads')
      .insert({ tenant_id: tenantId, user_id: ctx.userId })
      .select('id')
      .single()
    const id = (thread.data as { id: string } | null)?.id
    if (!id) return [thread.error?.code]
    const message = await ctx.client.from('acc_tex_messages').insert({
      thread_id: id,
      tenant_id: tenantId,
      user_id: ctx.userId,
      seq: 0,
      role: 'user',
      content: [{ type: 'text', text: 'hola' }],
    })
    const action = await ctx.client.from('acc_tex_actions').insert({
      thread_id: id,
      tenant_id: tenantId,
      user_id: ctx.userId,
      tool_use_id: 'tu_1',
      kind: 'reserva',
      payload: {},
      ticket: {},
    })
    return [message.error?.code, action.error?.code].filter(Boolean)
  }

  beforeAll(async () => {
    owner = await createUserClient({ email: uniqueEmail('tex-duenio') })
    partner = await createUserClient({ email: uniqueEmail('tex-socio') })
    editor = await createUserClient({ email: uniqueEmail('tex-editor') })
    host = await createUserClient({ email: uniqueEmail('tex-host') })
    accountant = await createUserClient({ email: uniqueEmail('tex-contadora') })
    encargado = await createUserClient({ email: uniqueEmail('tex-encargado') })
    waiter = await createUserClient({ email: uniqueEmail('tex-mozo') })
    kitchen = await createUserClient({ email: uniqueEmail('tex-cocina') })
    tenantId = await createAccountingTenant('Bar de todo el panel', owner.userId)
    // El socio es dueño pero no tiene acceso a Administración.
    await add(partner, 'owner')
    await add(editor, 'editor')
    await add(host, 'host')
    await add(accountant, 'accountant')
    // Con la service role la guarda del encargado (`encargado_requires_acc_admin`) no aplica: no hay quién inserta.
    await add(encargado, 'cashier')
    await add(waiter, 'waiter')
    await add(kitchen, 'kitchen')

    const { data, error } = await owner.client
      .from('acc_tex_threads')
      .insert({ tenant_id: tenantId, user_id: owner.userId })
      .select('id')
      .single()
    if (error || !data) throw new Error(`create thread failed: ${error?.message}`)
    ownerThread = (data as { id: string }).id
    const base = { thread_id: ownerThread, tenant_id: tenantId, user_id: owner.userId, ticket: {} }
    await owner.client.from('acc_tex_actions').insert([
      {
        ...base,
        id: customerActionId,
        tool_use_id: 'tu_cliente',
        kind: 'cliente',
        payload: { telefono: '+5493510000000' },
      },
      {
        ...base,
        id: documentActionId,
        tool_use_id: 'tu_compra',
        kind: 'compra',
        payload: {},
        document_id: randomUUID(),
      },
    ])
  })

  afterAll(async () => {
    await getServiceClient().from('tenants').delete().eq('id', tenantId)
    for (const user of [owner, partner, editor, host, accountant, encargado, waiter, kitchen]) {
      await deleteUser(user.userId)
    }
  })

  it('charlan los socios sin acceso a Administración, Contenido, la anfitriona y la contadora', async () => {
    for (const user of [partner, editor, host, accountant]) {
      expect(await chat(user)).toEqual([])
    }
  })

  it('el encargado charla con Tex (01/12/2026: entra al panel a las reservas)', async () => {
    expect(await chat(encargado)).toEqual([])
  })

  it('el mozo también charla con Tex (01/12/2026: carga y ve reservas como el encargado)', async () => {
    expect(await chat(waiter)).toEqual([])
  })

  it('la cocina no tiene Tex', async () => {
    expect(await chat(kitchen)).toEqual(['42501'])
  })

  it('y si le prenden algo del panel, sí (antes le aparecía y la primera charla fallaba)', async () => {
    const { data: role } = await owner.client
      .from('tenant_roles')
      .select('id')
      .eq('tenant_id', tenantId)
      .eq('base', 'kitchen')
      .eq('is_builtin', true)
      .single()
    const save = (permissions: string[] | null) =>
      owner.client.rpc('save_tenant_role', {
        p_tenant_id: tenantId,
        p_role_id: role?.id,
        p_payload: permissions ? { permissions } : {},
      })
    expect((await save(['kitchen', 'stock', 'menu_availability'])).error).toBeNull()
    expect(await chat(kitchen)).toEqual([])
    expect((await save(null)).error).toBeNull()
    expect(await chat(kitchen)).toEqual(['42501'])
  })

  it('la contadora no ve lo que otro hizo con Tex, salvo que sea un comprobante', async () => {
    const ids = [customerActionId, documentActionId]
    const { data } = await accountant.client.from('acc_tex_actions').select('id').in('id', ids)
    expect(data).toEqual([{ id: documentActionId }])
  })

  it('un socio sin acceso a Administración no ve lo que otro hizo con Tex', async () => {
    const ids = [customerActionId, documentActionId]
    const { data } = await partner.client.from('acc_tex_actions').select('id').in('id', ids)
    expect(data).toEqual([])
  })

  it('el encargado tampoco: ni un comprobante (lee Compras y pagos, no Administración)', async () => {
    const ids = [customerActionId, documentActionId]
    const { data } = await encargado.client.from('acc_tex_actions').select('id').in('id', ids)
    expect(data).toEqual([])
  })

  it('quien la hizo ve la suya', async () => {
    const { data } = await owner.client
      .from('acc_tex_actions')
      .select('id')
      .eq('id', customerActionId)
    expect(data).toEqual([{ id: customerActionId }])
  })

  it('nadie lee la charla de otro, aunque sea del mismo bar', async () => {
    for (const user of [partner, editor, host, accountant, encargado]) {
      const { data } = await user.client.from('acc_tex_threads').select('id').eq('id', ownerThread)
      expect(data).toEqual([])
    }
  })
})
