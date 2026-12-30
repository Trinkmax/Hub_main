/** La puerta de `/mcp/<bar>`: quién entra, a quién se le pide conectarse y a quién se le explica por qué no. */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { getClaims, rpc, bearerClient } = vi.hoisted(() => {
  const getClaims = vi.fn()
  const rpc = vi.fn()
  return { getClaims, rpc, bearerClient: vi.fn(() => ({ auth: { getClaims }, rpc })) }
})
vi.mock('@/lib/supabase/acting', () => ({ bearerClient }))

import { bearerToken, openGate } from '@/lib/mcp/gate'
import { CONNECTION, ORIGIN, TENANT, USER } from './mcp-kit'

const CLIENT = '00000000-0000-4000-8000-00000000eeee'
const TOKEN = 'aaa.bbb.ccc'
const OPEN = { ok: true, connection_id: CONNECTION, tenant_id: TENANT }

const knock = (authorization: string | null = `Bearer ${TOKEN}`) =>
  openGate(new Headers(authorization ? { authorization } : {}), ORIGIN, 'hub')

async function refused(gate: Awaited<ReturnType<typeof openGate>>) {
  if (gate.kind !== 'response') throw new Error(`no contestó: ${gate.kind}`)
  const { response } = gate
  return {
    status: response.status,
    challenge: response.headers.get('www-authenticate') ?? '',
    retry: response.headers.get('retry-after'),
    body: await response.text(),
  }
}

beforeEach(() => {
  getClaims.mockReset().mockResolvedValue({
    data: { claims: { sub: USER, client_id: CLIENT, session_id: CLIENT } },
    error: null,
  })
  rpc.mockReset().mockResolvedValue({ data: OPEN, error: null })
  bearerClient.mockClear()
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

describe('el token', () => {
  it.each([
    [`Bearer ${TOKEN}`, TOKEN],
    [`bearer ${TOKEN}`, TOKEN],
    [`  Bearer ${TOKEN}  `, TOKEN],
    [`Basic ${TOKEN}`, null],
    [`Bearer ${TOKEN} otra`, null],
    ['Bearer', null],
    ['Bearer <script>', null],
    ['', null],
  ])('de «%s» sale %j', (authorization, token) => {
    expect(bearerToken(new Headers({ authorization }))).toBe(token)
  })
})

describe('quién entra', () => {
  it('la persona conectada, con su token y todas sus sucursales', async () => {
    const gate = await knock()
    expect(gate).toMatchObject({
      kind: 'open',
      userId: USER,
      clientId: CLIENT,
      connectionId: CONNECTION,
      acting: { slug: 'hub', branch: 'todas' },
    })
    expect(bearerClient).toHaveBeenCalledWith(TOKEN)
    expect(rpc).toHaveBeenCalledWith('claude_session', { p_slug: 'hub' })
  })

  it('su rol ya no tiene el permiso o el bar lo apagó: se explica, no se pide entrar otra vez', async () => {
    for (const reason of ['forbidden', 'off'] as const) {
      rpc.mockResolvedValue({ data: { ok: false, reason }, error: null })
      expect(await knock()).toEqual({ kind: 'closed', reason, userId: USER })
    }
  })
})

describe('a quién se le pide conectarse', () => {
  it('a quien llega sin nada: con eso Claude abre el ingreso', async () => {
    const said = await refused(await knock(null))
    expect(said.status).toBe(401)
    expect(said.challenge).toBe(
      `Bearer resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp/hub", scope="email"`,
    )
    expect(bearerClient).not.toHaveBeenCalled()
  })

  it('a quien trae un token vencido, sin mirar la base', async () => {
    getClaims.mockResolvedValue({ data: null, error: { name: 'AuthInvalidJwtError', status: 401 } })
    const said = await refused(await knock())
    expect(said.status).toBe(401)
    expect(said.challenge).toContain('error="invalid_token"')
    expect(rpc).not.toHaveBeenCalled()
  })

  it('a quien trae la sesión del navegador: no es una conexión de Claude', async () => {
    getClaims.mockResolvedValue({ data: { claims: { sub: USER } }, error: null })
    expect((await refused(await knock())).status).toBe(401)
    expect(rpc).not.toHaveBeenCalled()
  })

  it('a quien se la cortaron', async () => {
    rpc.mockResolvedValue({ data: { ok: false, reason: 'disconnected' }, error: null })
    expect((await refused(await knock())).status).toBe(401)
  })

  it('a quien la base no le acepta el token', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: 'PGRST301' } })
    expect((await refused(await knock())).status).toBe(401)
  })
})

describe('si algo se cayó, se pide que reintente: no que vuelva a conectarse', () => {
  it.each([
    ['Auth no contesta', { name: 'AuthRetryableFetchError', status: 0 }, null],
    ['Auth falla', { name: 'AuthApiError', status: 502 }, null],
    ['la base falla', null, { data: null, error: { code: '57014' } }],
    ['la base no contesta', null, { data: null, error: { code: '' } }],
    ['la base contesta algo raro', null, { data: { ok: 'quizás' }, error: null }],
    ['la base no dice nada', null, { data: null, error: null }],
  ])('%s', async (_, authError, answer) => {
    if (authError) getClaims.mockResolvedValue({ data: null, error: authError })
    if (answer) rpc.mockResolvedValue(answer)
    const said = await refused(await knock())
    expect(said).toMatchObject({ status: 503, retry: '5' })
    expect(said.challenge).toBe('')
    expect(said.body).not.toContain(TOKEN)
  })
})
