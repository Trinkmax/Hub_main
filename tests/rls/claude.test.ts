import { createHash, createHmac, randomBytes } from 'node:crypto'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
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
 * Claude conectado a HUB (docs/features/claude.md): lo que decide la base. Quién puede conectar, que ese pase no abra otro
 * bar, que cortar o sacar el permiso valga en el acto aunque el token siga vivo, y que nadie vea los tiques de otro.
 *
 * El ingreso es el de verdad: se registra una app, pide permiso, la persona acepta y se canjea el código, como hace Claude.
 */

type Person = Awaited<ReturnType<typeof createUserClient>>
type Bar = { id: string; slug: string }

const URL_BASE = process.env.SUPABASE_URL ?? 'http://127.0.0.1:54321'
const AUTH = `${URL_BASE}/auth/v1`
const ANON = process.env.SUPABASE_ANON_KEY ?? ''
const BACK = 'http://localhost:45454/callback'
/** Lo que agrega el conector a cada pedido (lib/supabase/acting.ts). La clave la pone el seed en Vault. */
const FROM_CONNECTOR = createHmac('sha256', process.env.CRON_SECRET || 'dev-cron-secret')
  .update('claude-connector')
  .digest('hex')

/** Un cliente con ese token. Sin `header`, el pase suelto: el que tendría quien se lo robe a Claude. */
const withToken = (token: string, header?: string) =>
  createClient(URL_BASE, ANON, {
    global: {
      headers: {
        Authorization: `Bearer ${token}`,
        ...(header ? { 'x-hub-connector': header } : {}),
      },
    },
    auth: { autoRefreshToken: false, persistSession: false },
  })

const describeIfRls = RLS_TESTS_ENABLED ? describe : describe.skip

describeIfRls('Claude conectado a HUB', () => {
  const service = () => getServiceClient()
  let owner: Person
  let cashier: Person
  let stranger: Person
  let admin: Person
  let bar: Bar
  let other: Bar
  let app: string

  async function auth(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers)
    headers.set('apikey', ANON)
    return fetch(`${AUTH}${path}`, { ...init, headers, redirect: 'manual' })
  }

  async function register(): Promise<string> {
    const answer = await auth('/oauth/clients/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Claude',
        redirect_uris: [BACK],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      }),
    })
    const body = await answer.json()
    if (!answer.ok) throw new Error(`register: ${JSON.stringify(body)}`)
    return body.client_id
  }

  /** Claude pide entrar a ese bar: el número del pedido y con qué canjear después. */
  async function ask(slug: string) {
    const verifier = randomBytes(32).toString('base64url')
    const query = new URLSearchParams({
      response_type: 'code',
      client_id: app,
      redirect_uri: BACK,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
      state: 'x',
      scope: 'email',
      resource: `https://bar.test/mcp/${slug}`,
    })
    const answer = await auth(`/oauth/authorize?${query}`)
    const location = answer.headers.get('location')
    const id = location ? new URL(location).searchParams.get('authorization_id') : null
    if (!id) throw new Error(`authorize ${answer.status}: ${location ?? (await answer.text())}`)
    return { id, verifier }
  }

  const connect = (who: { client: SupabaseClient }, slug: string, id: string) =>
    who.client.rpc('claude_connect', {
      p_slug: slug,
      p_authorization_id: id,
      p_surface: 'claude_code',
    })

  /** Lo que hace la pantalla cuando la persona toca «Permitir». Devuelve a Claude ya adentro, con su token. */
  async function allow(who: Person, slug: string) {
    const { id, verifier } = await ask(slug)
    const connected = await connect(who, slug, id)
    if (connected.error) throw new Error(`claude_connect: ${connected.error.message}`)
    const { oauth } = who.client.auth
    const details = await oauth.getAuthorizationDetails(id)
    if (details.error || !details.data) throw details.error ?? new Error('sin detalles')
    let url = 'redirect_url' in details.data ? details.data.redirect_url : null
    if (!url) {
      const approved = await oauth.approveAuthorization(id, { skipBrowserRedirect: true })
      if (approved.error || !approved.data) throw approved.error ?? new Error('sin permiso')
      url = approved.data.redirect_url
    }
    const answer = await auth('/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: new URL(url).searchParams.get('code') ?? '',
        redirect_uri: BACK,
        client_id: app,
        code_verifier: verifier,
      }),
    })
    const tokens = await answer.json()
    if (!answer.ok) throw new Error(`token: ${JSON.stringify(tokens)}`)
    return {
      client: withToken(tokens.access_token, FROM_CONNECTOR),
      token: String(tokens.access_token),
      refreshToken: String(tokens.refresh_token),
      connectionId: String(connected.data),
    }
  }

  /** ¿Claude puede pedir un token nuevo? */
  async function renews(refreshToken: string): Promise<boolean> {
    const answer = await auth('/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
        client_id: app,
      }),
    })
    return answer.ok
  }

  const enter = async (client: SupabaseClient, slug: string) => {
    const { data, error } = await client.rpc('claude_session', { p_slug: slug })
    expect(error).toBeNull()
    return data as { ok: boolean; reason?: string; connection_id?: string }
  }
  const ticket = (bar: Bar, who: Person, patch: Record<string, unknown> = {}) => ({
    tenant_id: bar.id,
    user_id: who.userId,
    tool: 'preparar_reserva',
    kind: 'reserva',
    payload: { executor: 'x', data: null },
    ticket: { title: 'Reserva' },
    key_hash: 'a'.repeat(64),
    ...patch,
  })
  const setPermissions = async (permissions: string[] | null) => {
    const { data: role } = await owner.client
      .from('tenant_roles')
      .select('id')
      .eq('tenant_id', bar.id)
      .eq('base', 'cashier')
      .eq('is_builtin', true)
      .single()
    const { error } = await owner.client.rpc('save_tenant_role', {
      p_tenant_id: bar.id,
      p_role_id: role?.id,
      p_payload: permissions ? { permissions } : {},
    })
    expect(error).toBeNull()
  }

  async function createBar(name: string, ownerId: string): Promise<Bar> {
    const { data, error } = await service()
      .from('tenants')
      .insert({ name, slug: uniqueSlug(name.toLowerCase()), feature_flags: { claude: true } })
      .select('id, slug')
      .single()
    if (error || !data) throw new Error(`bar: ${error?.message}`)
    const member = await service()
      .from('memberships')
      .insert({ tenant_id: data.id, user_id: ownerId, role: 'owner' })
    if (member.error) throw member.error
    return data
  }

  beforeAll(async () => {
    owner = await createUserClient({ email: uniqueEmail('claudeowner') })
    cashier = await createUserClient({ email: uniqueEmail('claudecashier') })
    stranger = await createUserClient({ email: uniqueEmail('claudestranger') })
    admin = await createUserClient({ email: uniqueEmail('claudeadmin') })
    bar = await createBar('Conectado', owner.userId)
    other = await createBar('Otro', stranger.userId)
    const joined = await service()
      .from('memberships')
      .insert({ tenant_id: bar.id, user_id: cashier.userId, role: 'cashier' })
    if (joined.error) throw joined.error
    const listed = await service()
      .from('platform_admins')
      .insert({ email: admin.email.toLowerCase() })
    if (listed.error) throw listed.error
    app = await register()
  })

  afterAll(async () => {
    for (const tenant of [bar, other]) {
      if (tenant) await service().from('tenants').delete().eq('id', tenant.id)
    }
    if (admin)
      await service().from('platform_admins').delete().eq('email', admin.email.toLowerCase())
    for (const person of [owner, cashier, stranger, admin]) {
      if (person) await deleteUser(person.userId)
    }
  })

  it('la pantalla sabe quién pide y a dónde vuelve; sin sesión no se cuenta nada', async () => {
    const { id } = await ask(bar.slug)
    const { data } = await owner.client.rpc('claude_request', { p_authorization_id: id })
    expect(data).toEqual({
      client_name: 'Claude',
      redirect_uri: BACK,
      resource: `https://bar.test/mcp/${bar.slug}`,
      open: true,
    })
    const invented = await owner.client.rpc('claude_request', { p_authorization_id: 'inventado' })
    expect(invented.data).toBeNull()
    for (const [name, args] of [
      ['claude_request', { p_authorization_id: id }],
      ['claude_connect', { p_slug: bar.slug, p_authorization_id: id, p_surface: 'claude' }],
      ['claude_session', { p_slug: bar.slug }],
    ] as const) {
      expect((await getAnonClient().rpc(name, args)).error, name).not.toBeNull()
    }
  })

  it('conecta quien tiene el permiso, y solo a su bar', async () => {
    const { id } = await ask(bar.slug)
    expect((await connect(cashier, bar.slug, id)).error?.message).toContain('forbidden')
    expect((await connect(stranger, bar.slug, id)).error?.message).toContain('forbidden')
    // El pedido es para este bar: no sirve para anotar una conexión a otro.
    const elsewhere = await connect(stranger, other.slug, id)
    expect(elsewhere.error?.message).toContain('claude_request_gone')
    expect((await connect(owner, bar.slug, 'inventado')).error?.message).toContain(
      'claude_request_gone',
    )
    expect((await connect(owner, bar.slug, id)).error).toBeNull()
  })

  it('el token de Claude entra a ese bar y a ningún otro; la sesión del navegador, a ninguno', async () => {
    const claude = await allow(owner, bar.slug)
    expect(await enter(claude.client, bar.slug)).toEqual({
      ok: true,
      connection_id: claude.connectionId,
      tenant_id: bar.id,
    })
    expect(await enter(claude.client, other.slug)).toEqual({ ok: false, reason: 'disconnected' })
    expect(await enter(owner.client, bar.slug)).toEqual({ ok: false, reason: 'disconnected' })
  })

  it('una app conectada no se da permisos a sí misma', async () => {
    const claude = await allow(owner, bar.slug)
    const { id } = await ask(bar.slug)
    expect((await connect(claude, bar.slug, id)).error?.message).toContain('forbidden')
  })

  it('cortar vale en el acto y termina el pase: ni ese token ni uno nuevo', async () => {
    const claude = await allow(owner, bar.slug)
    const cut = () =>
      owner.client.rpc('claude_disconnect', { p_connection_id: claude.connectionId })
    expect(await cut()).toMatchObject({ data: true, error: null })
    expect(await enter(claude.client, bar.slug)).toEqual({ ok: false, reason: 'disconnected' })
    expect(await renews(claude.refreshToken)).toBe(false)
    // Dos veces no es un error: ya estaba.
    expect(await cut()).toMatchObject({ data: false, error: null })

    const again = await allow(owner, bar.slug)
    expect((await enter(again.client, bar.slug)).ok).toBe(true)
    // Volver a conectar no revive el de antes.
    expect(await enter(claude.client, bar.slug)).toEqual({ ok: false, reason: 'disconnected' })
    expect(await renews(again.refreshToken)).toBe(true)
  })

  it('por afuera del conector, el pase no abre nada', async () => {
    const claude = await allow(owner, bar.slug)
    const forged = ticket(bar, owner, { connection_id: claude.connectionId })
    const pin = {
      p_device_id: crypto.randomUUID(),
      p_secret_hash: 'a'.repeat(64),
      p_pin: '4821',
      p_user_agent: 'x',
    }
    for (const header of [undefined, 'a'.repeat(64), '']) {
      const loose = withToken(claude.token, header)
      const attempts = [
        loose.from('memberships').select('id'),
        loose.from('tenants').update({ name: 'Otro nombre' }).eq('id', bar.id),
        // Anotar un tique con una llave propia y confirmarlo solo.
        loose.from('claude_actions').insert(forged),
        loose.rpc('claude_session', { p_slug: bar.slug }),
        // Un PIN quedaría aunque se corte la conexión.
        loose.rpc('device_pin_set', pin),
        loose.rpc('claude_disconnect', { p_connection_id: claude.connectionId }),
      ]
      for (const attempt of attempts) {
        expect((await attempt).error, String(header)).toMatchObject({
          code: '42501',
          message: 'connected_app_outside',
        })
      }
    }
    // El mismo pase, por el conector.
    const { data } = await claude.client.from('memberships').select('tenant_id')
    expect(data).toEqual(expect.arrayContaining([{ tenant_id: bar.id }]))
    const { data: same } = await service().from('tenants').select('name').eq('id', bar.id).single()
    expect(same?.name).toBe('Conectado')
  })

  it('los archivos, tampoco', async (test) => {
    const up = await fetch(`${URL_BASE}/storage/v1/status`).catch(() => null)
    // En la copia local sin Docker no está Storage. En CI, sí.
    if (!up?.ok) return test.skip()
    const claude = await allow(owner, bar.slug)
    const path = `${bar.id}/prueba.png`
    const upload = (client: SupabaseClient) =>
      client.storage
        .from('menu-images')
        .upload(path, new Blob(['x'], { type: 'image/png' }), { upsert: false })
    expect((await upload(withToken(claude.token))).error).not.toBeNull()
    expect((await upload(claude.client)).error).toBeNull()
    expect((await owner.client.storage.from('menu-images').remove([path])).error).toBeNull()
  })

  it('para conectar hay que haber puesto la contraseña recién: un PIN o un enlace no alcanzan', async () => {
    const { data: link } = await service().auth.admin.generateLink({
      type: 'magiclink',
      email: owner.email,
    })
    const byPin = createClient(URL_BASE, ANON, {
      auth: { autoRefreshToken: false, persistSession: false },
    })
    const entered = await byPin.auth.verifyOtp({
      token_hash: link.properties?.hashed_token ?? '',
      type: 'email',
    })
    expect(entered.error).toBeNull()
    const { id } = await ask(bar.slug)
    const refused = await connect({ client: byPin }, bar.slug, id)
    expect(refused.error?.message).toContain('claude_password_required')
    expect((await connect(owner, bar.slug, id)).error).toBeNull()
  })

  it('la que nunca se usó se ve y se puede cortar; al volver a conectar se corta sola', async () => {
    const row = async (id: string) => {
      const { data } = await service()
        .from('claude_connections')
        .select('last_used_at, revoked_at')
        .eq('id', id)
        .single()
      return data
    }
    const usual = app
    try {
      app = await register()
      const left = await allow(owner, bar.slug)
      expect(await row(left.connectionId)).toEqual({ last_used_at: null, revoked_at: null })
      const { data: seen } = await owner.client.from('claude_connections').select('id')
      expect(seen).toContainEqual({ id: left.connectionId })

      // Otra app registrada, como cuando se saca el conector y se lo vuelve a poner.
      app = await register()
      await allow(owner, bar.slug)
      // Recién conectada: puede ser que la esté por usar.
      expect((await row(left.connectionId))?.revoked_at).toBeNull()
      await service()
        .from('claude_connections')
        .update({ connected_at: new Date(Date.now() - 61 * 60_000).toISOString() })
        .eq('id', left.connectionId)
      app = await register()
      await allow(owner, bar.slug)
      expect((await row(left.connectionId))?.revoked_at).not.toBeNull()
      expect(await renews(left.refreshToken)).toBe(false)
    } finally {
      app = usual
    }
  })

  it('el dueño ve y corta la de alguien de su equipo; el resto, ni la ve', async () => {
    await setPermissions(['reservations', 'claude'])
    const claude = await allow(cashier, bar.slug)
    const seen = async (who: Person) =>
      ((await who.client.from('claude_connections').select('id')).data ?? []).map((row) => row.id)
    expect(await seen(owner)).toContain(claude.connectionId)
    expect(await seen(cashier)).toEqual([claude.connectionId])
    expect(await seen(stranger)).toEqual([])

    const foreign = { p_connection_id: claude.connectionId }
    expect((await stranger.client.rpc('claude_disconnect', foreign)).error?.message).toContain(
      'forbidden',
    )
    expect((await owner.client.rpc('claude_disconnect', foreign)).error).toBeNull()
    expect((await enter(claude.client, bar.slug)).ok).toBe(false)
    // A mano no se escriben.
    const byHand = await owner.client
      .from('claude_connections')
      .update({ revoked_at: null })
      .eq('id', claude.connectionId)
    expect(byHand.error).not.toBeNull()
  })

  it('sacarle el permiso o apagarlo en el bar vale en el acto, y no pide volver a conectar', async () => {
    await setPermissions(['reservations', 'claude'])
    const claude = await allow(cashier, bar.slug)
    expect((await enter(claude.client, bar.slug)).ok).toBe(true)
    await setPermissions(['reservations'])
    expect(await enter(claude.client, bar.slug)).toEqual({ ok: false, reason: 'forbidden' })
    // Sin el permiso, igual puede sacar lo suyo.
    expect((await cashier.client.from('claude_connections').select('id')).data).toHaveLength(1)
    await setPermissions(['reservations', 'claude'])
    const flag = async (claude: boolean) => {
      const { error } = await admin.client
        .from('tenants')
        .update({ feature_flags: { claude } })
        .eq('id', bar.id)
      expect(error).toBeNull()
    }
    await flag(false)
    expect(await enter(claude.client, bar.slug)).toEqual({ ok: false, reason: 'off' })
    await flag(true)
    expect((await enter(claude.client, bar.slug)).ok).toBe(true)
    await setPermissions(['reservations'])
    const own = await cashier.client.rpc('claude_disconnect', {
      p_connection_id: claude.connectionId,
    })
    expect(own).toMatchObject({ data: true, error: null })
    expect(await renews(claude.refreshToken)).toBe(false)
  })

  it('los tiques son de quien los pidió: no los ve ni el dueño, y nadie los anota por otro', async () => {
    await setPermissions(['reservations', 'claude'])
    const claude = await allow(cashier, bar.slug)
    const id = crypto.randomUUID()
    const mine = await claude.client
      .from('claude_actions')
      .insert(ticket(bar, cashier, { id, connection_id: claude.connectionId }))
    expect(mine.error).toBeNull()

    const reads = async (client: SupabaseClient) =>
      ((await client.from('claude_actions').select('id').eq('id', id)).data ?? []).length
    expect(await reads(claude.client)).toBe(1)
    // Lo confirma en el panel, con su sesión de siempre.
    expect(await reads(cashier.client)).toBe(1)
    expect(await reads(owner.client)).toBe(0)
    expect(await reads(stranger.client)).toBe(0)

    await owner.client.from('claude_actions').update({ status: 'done' }).eq('id', id)
    const { data } = await service().from('claude_actions').select('status').eq('id', id).single()
    expect(data?.status).toBe('pending')

    const forged = await owner.client.from('claude_actions').insert(ticket(bar, cashier))
    expect(forged.error).not.toBeNull()
    const elsewhere = await owner.client.from('claude_actions').insert(ticket(other, owner))
    expect(elsewhere.error).not.toBeNull()
    // Lo que pasó no se borra.
    expect((await cashier.client.from('claude_actions').delete().eq('id', id)).error).not.toBeNull()
  })

  it('sin el permiso ya no los ve ni los toca', async () => {
    await setPermissions(['reservations'])
    const { data } = await cashier.client.from('claude_actions').select('id')
    expect(data ?? []).toEqual([])
    const added = await cashier.client.from('claude_actions').insert(ticket(bar, cashier))
    expect(added.error).not.toBeNull()
  })

  it('el que nadie confirmó en tres días queda sin efecto y sin datos, use Claude quien use', async () => {
    const old = new Date(Date.now() - 4 * 86_400_000).toISOString()
    const patch = { created_at: old, payload: { telefono: 'x' } }
    const [mine, teammate, elsewhere] = [
      ticket(bar, owner, { id: crypto.randomUUID(), ...patch }),
      ticket(bar, cashier, { id: crypto.randomUUID(), ...patch }),
      ticket(other, owner, { id: crypto.randomUUID(), ...patch }),
    ]
    const ids = [mine, teammate, elsewhere].map((row) => String((row as { id?: string }).id))
    const added = await service().from('claude_actions').insert([mine, teammate, elsewhere])
    expect(added.error).toBeNull()
    const claude = await allow(owner, bar.slug)
    // Se limpia una vez por minuto como mucho: como si hiciera rato que no pregunta.
    await service()
      .from('claude_connections')
      .update({ last_used_at: old })
      .eq('id', claude.connectionId)
    await enter(claude.client, bar.slug)
    const { data } = await service()
      .from('claude_actions')
      .select('id, status, payload')
      .in('id', ids)
    const now = new Map(data?.map((row) => [row.id, { status: row.status, payload: row.payload }]))
    const expired = { status: 'expired', payload: {} }
    expect(ids.map((id) => now.get(id))).toEqual([
      expired,
      expired,
      { status: 'pending', payload: { telefono: 'x' } },
    ])
  })
})
