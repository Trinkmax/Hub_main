/**
 * «¿Conectar Claude con HUB?» (`/oauth/consent`): a quién se le ofrece y que nada se conceda sin que la persona lo toque.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const {
  rpc,
  oauth,
  getClaims,
  withPassword,
  requireTenantAccess,
  credentialHolder,
  TenantNotFoundError,
} = vi.hoisted(() => ({
  rpc: vi.fn(),
  oauth: {
    getAuthorizationDetails: vi.fn(),
    approveAuthorization: vi.fn(),
    denyAuthorization: vi.fn(),
  },
  getClaims: vi.fn(),
  withPassword: vi.fn(),
  requireTenantAccess: vi.fn(),
  credentialHolder: vi.fn(),
  TenantNotFoundError: class TenantNotFoundError extends Error {},
}))
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({ rpc, auth: { oauth, getClaims } }),
}))
vi.mock('@/lib/auth/reauth', async (original) => ({
  ...(await original<typeof import('@/lib/auth/reauth')>()),
  withPassword,
}))
vi.mock('@/lib/tenant', () => ({ requireTenantAccess, TenantNotFoundError }))
vi.mock('@/lib/mcp/holder', () => ({ credentialHolder }))

import { allowConsent, denyConsent, readConsent } from '@/lib/mcp/consent'
import { CLAUDE_CALLBACK } from '@/lib/mcp/redirects'
import type { Permission } from '@/lib/tenant/permissions'
import { ORIGIN } from './mcp-kit'

const ID = 'pedido_de_prueba_1'
const BACK = `${CLAUDE_CALLBACK}?code=pase&state=abc`
const HOLDER = {
  name: 'Sofi',
  email: 'sofi@bar.test',
  opens: [{ key: 'reservas', label: 'Reservas', detail: '' }],
}
/** Cómo y cuándo entró esta sesión del navegador. */
const entered = (method: string, minutesAgo: number) =>
  getClaims.mockResolvedValue({
    data: {
      claims: {
        sub: 'sofi',
        amr: [{ method, timestamp: Math.floor(Date.now() / 1000) - minutesAgo * 60 }],
      },
    },
    error: null,
  })

const access = (permissions: Permission[], claude = true) => ({
  tenant: { name: 'El Bar', feature_flags: { claude } },
  permissions,
})
const request = (patch: Record<string, unknown> = {}) => ({
  redirect_uri: CLAUDE_CALLBACK,
  resource: `${ORIGIN}/mcp/bar`,
  open: true,
  ...patch,
})
/** Lo que contesta la base: el pedido y si dejó anotar la conexión. */
const database = (asked: unknown, connected: { code: string; message: string } | null = null) =>
  rpc.mockImplementation(async (name: string) =>
    name === 'claude_request'
      ? { data: asked, error: null }
      : { data: 'conexion', error: connected },
  )

beforeEach(() => {
  database(request())
  entered('password', 1)
  withPassword.mockReset()
  requireTenantAccess.mockReset().mockResolvedValue(access(['claude', 'reservations']))
  credentialHolder.mockReset().mockResolvedValue(HOLDER)
  for (const call of Object.values(oauth)) call.mockReset()
  oauth.getAuthorizationDetails.mockResolvedValue({ data: { client: {} }, error: null })
  oauth.approveAuthorization.mockResolvedValue({ data: { redirect_url: BACK }, error: null })
  oauth.denyAuthorization.mockResolvedValue({
    data: { redirect_url: `${CLAUDE_CALLBACK}?error=access_denied` },
    error: null,
  })
  rpc.mockClear()
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

const called = (name: string) => rpc.mock.calls.filter(([fn]) => fn === name)

describe('qué se le muestra', () => {
  it('la credencial de quien entró, y a dónde vuelve', async () => {
    expect(await readConsent(ID, ORIGIN)).toEqual({
      kind: 'ready',
      slug: 'bar',
      surface: 'claude',
      returnsTo: 'claude.ai',
      holder: HOLDER,
      asksPassword: false,
    })
    // Todavía no se le dijo nada a Auth: preguntarle los datos ya cuenta como aceptar para quien aceptó antes.
    for (const call of Object.values(oauth)) expect(call).not.toHaveBeenCalled()
  })

  it('un pedido vencido, usado, de otro o inventado ya no está', async () => {
    database(request({ open: false }))
    expect(await readConsent(ID, ORIGIN)).toEqual({ kind: 'gone' })
    database(null)
    expect(await readConsent(ID, ORIGIN)).toEqual({ kind: 'gone' })
    rpc.mockClear()
    for (const id of ['', 'x', '../../otro', "1' or '1'='1", 'a'.repeat(201)]) {
      expect(await readConsent(id, ORIGIN), id).toEqual({ kind: 'gone' })
    }
    expect(rpc).not.toHaveBeenCalled()
  })

  it('una app que no es Claude no recibe nada', async () => {
    database(request({ redirect_uri: 'https://claude.ai.evil.test/api/mcp/auth_callback' }))
    expect(await readConsent(ID, ORIGIN)).toEqual({
      kind: 'stranger',
      returnsTo: 'claude.ai.evil.test',
    })
  })

  it('la dirección de otro sitio, o sin dirección, está mal copiada', async () => {
    for (const resource of [null, 'https://otro.test/mcp/bar', `${ORIGIN}/bar`]) {
      database(request({ resource }))
      expect(await readConsent(ID, ORIGIN)).toEqual({ kind: 'misaddressed' })
    }
  })

  it('a quien no le toca se le dice por qué', async () => {
    requireTenantAccess.mockRejectedValue(new TenantNotFoundError())
    expect(await readConsent(ID, ORIGIN)).toEqual({ kind: 'outsider' })

    const closed = async () => {
      const consent = await readConsent(ID, ORIGIN)
      return consent.kind === 'closed' ? consent.reason : consent.kind
    }
    requireTenantAccess.mockResolvedValue(access(['claude'], false))
    expect(await closed()).toBe('off')
    requireTenantAccess.mockResolvedValue(access(['reservations']))
    expect(await closed()).toBe('forbidden')
    requireTenantAccess.mockResolvedValue(access(['claude']))
    credentialHolder.mockResolvedValue({ ...HOLDER, opens: [] })
    expect(await closed()).toBe('empty')
  })

  it('si la base no contesta es un error, no «ya venció»', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: '57014' } })
    await expect(readConsent(ID, ORIGIN)).rejects.toThrow('consent_unavailable')
  })
})

describe('permitir', () => {
  it('primero queda anotada la conexión y después Auth da el pase', async () => {
    const order: string[] = []
    rpc.mockImplementation(async (name: string) => {
      order.push(name)
      return { data: name === 'claude_request' ? request() : 'conexion', error: null }
    })
    oauth.approveAuthorization.mockImplementation(async () => {
      order.push('approve')
      return { data: { redirect_url: BACK }, error: null }
    })
    expect(await allowConsent(ID, ORIGIN)).toEqual({ ok: true, url: BACK })
    expect(order).toEqual(['claude_request', 'claude_connect', 'approve'])
    expect(called('claude_connect')[0]?.[1]).toEqual({
      p_slug: 'bar',
      p_authorization_id: ID,
      p_surface: 'claude',
    })
  })

  it('a quien ya había aceptado lo devuelve derecho', async () => {
    oauth.getAuthorizationDetails.mockResolvedValue({ data: { redirect_url: BACK }, error: null })
    expect(await allowConsent(ID, ORIGIN)).toEqual({ ok: true, url: BACK })
    expect(oauth.approveAuthorization).not.toHaveBeenCalled()
  })

  it('si la base no lo deja, Auth ni se entera', async () => {
    database(request(), { code: '42501', message: 'forbidden' })
    expect(await allowConsent(ID, ORIGIN)).toMatchObject({ ok: false })
    for (const call of Object.values(oauth)) expect(call).not.toHaveBeenCalled()
  })

  it('se vuelve a mirar todo: le sacaron el permiso con la pantalla abierta', async () => {
    requireTenantAccess.mockResolvedValue(access([]))
    expect(await allowConsent(ID, ORIGIN)).toMatchObject({ ok: false })
    expect(called('claude_connect')).toEqual([])
  })
})

describe('la contraseña', () => {
  const asks = async () => {
    const consent = await readConsent(ID, ORIGIN)
    return consent.kind === 'ready' && consent.asksPassword
  }

  it('no se le pide a quien la acaba de poner para entrar', async () => {
    entered('password', 9)
    expect(await asks()).toBe(false)
    expect(await allowConsent(ID, ORIGIN)).toEqual({ ok: true, url: BACK })
    expect(withPassword).not.toHaveBeenCalled()
  })

  it('se le pide a quien entró hace rato o con su PIN', async () => {
    entered('password', 11)
    expect(await asks()).toBe(true)
    entered('otp', 0)
    expect(await asks()).toBe(true)
    getClaims.mockResolvedValue({ data: null, error: null })
    expect(await asks()).toBe(true)
  })

  it('sin escribirla no se anota nada ni se entera Auth', async () => {
    entered('otp', 0)
    expect(await allowConsent(ID, ORIGIN)).toMatchObject({ ok: false, field: 'password' })
    expect(called('claude_connect')).toEqual([])
    for (const call of Object.values(oauth)) expect(call).not.toHaveBeenCalled()
  })

  it('con otra, tampoco: se le dice y puede probar de nuevo', async () => {
    entered('otp', 0)
    withPassword.mockResolvedValue({ ok: false, message: 'Esa no es tu contraseña de HUB.' })
    expect(await allowConsent(ID, ORIGIN, 'cualquiera')).toEqual({
      ok: false,
      field: 'password',
      message: 'Esa no es tu contraseña de HUB.',
    })
    expect(called('claude_connect')).toEqual([])
    expect(oauth.approveAuthorization).not.toHaveBeenCalled()
  })

  it('con la suya, la conexión la anota ese ingreso recién hecho y no la sesión de antes', async () => {
    entered('password', 600)
    const fresh = vi.fn(async () => ({ data: 'conexion', error: null }))
    withPassword.mockImplementation(async (_person, run) => ({
      ok: true,
      value: await run({ rpc: fresh }),
    }))
    expect(await allowConsent(ID, ORIGIN, 'la suya')).toEqual({ ok: true, url: BACK })
    expect(withPassword.mock.calls[0]?.[0]).toEqual({
      userId: 'sofi',
      email: 'sofi@bar.test',
      password: 'la suya',
    })
    expect(fresh).toHaveBeenCalledWith('claude_connect', {
      p_slug: 'bar',
      p_authorization_id: ID,
      p_surface: 'claude',
    })
    expect(called('claude_connect')).toEqual([])
  })

  it('si la base la quiere más reciente, se la pide', async () => {
    database(request(), { code: 'P0001', message: 'claude_password_required' })
    expect(await allowConsent(ID, ORIGIN)).toMatchObject({ ok: false, field: 'password' })
    expect(oauth.approveAuthorization).not.toHaveBeenCalled()
  })

  it('para decir que no, no hace falta', async () => {
    entered('otp', 0)
    expect((await denyConsent(ID, ORIGIN)).ok).toBe(true)
  })
})

describe('no, gracias', () => {
  it('Claude se entera y no queda nada anotado', async () => {
    const said = await denyConsent(ID, ORIGIN)
    expect(said).toEqual({ ok: true, url: `${CLAUDE_CALLBACK}?error=access_denied` })
    expect(called('claude_connect')).toEqual([])
    expect(oauth.approveAuthorization).not.toHaveBeenCalled()
  })

  it('si Auth contesta con el pase listo, no se usa', async () => {
    oauth.getAuthorizationDetails.mockResolvedValue({ data: { redirect_url: BACK }, error: null })
    const said = await denyConsent(ID, ORIGIN)
    const url = new URL(said.ok ? said.url : '')
    expect(url.searchParams.get('code')).toBeNull()
    expect(url.searchParams.get('error')).toBe('access_denied')
  })
})
