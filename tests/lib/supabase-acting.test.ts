/** Trabajar con el token de una persona en vez de su cookie (lib/supabase/acting.ts). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  type Acting,
  acting,
  actingInBranch,
  bearerClient,
  oncePerActing,
  runActing,
} from '@/lib/supabase/acting'

const session = (patch: Partial<Acting> = {}): Acting => ({
  client: {} as Acting['client'],
  slug: 'hub',
  branch: 'todas',
  memo: new Map(),
  ...patch,
})

describe('de quién es el pedido', () => {
  it('se sabe adentro, también después de esperar, y nada se escapa afuera', async () => {
    const mine = session()
    expect(acting()).toBeUndefined()
    await runActing(mine, async () => {
      await Promise.resolve()
      expect(acting()).toBe(mine)
    })
    expect(acting()).toBeUndefined()
  })

  it('dos pedidos al mismo tiempo no se mezclan', async () => {
    const seen = (slug: string, wait: number) =>
      runActing(session({ slug }), async () => {
        await new Promise((done) => setTimeout(done, wait))
        return acting()?.slug
      })
    expect(await Promise.all([seen('uno', 8), seen('dos', 2)])).toEqual(['uno', 'dos'])
  })
})

describe('parado en otra sucursal', () => {
  it('vale adentro y conserva a la persona', async () => {
    const mine = session()
    await runActing(mine, async () => {
      const inside = await actingInBranch('cerro', async () => acting())
      expect(inside).toMatchObject({ branch: 'cerro', slug: 'hub' })
      expect(inside?.client).toBe(mine.client)
      expect(acting()?.branch).toBe('todas')
    })
  })

  it('lo que se leyó para una sucursal no sirve para otra; el acceso, sí', async () => {
    const read = vi.fn(async () => acting()?.branch)
    const access = vi.fn(async () => 'acceso')
    await runActing(session(), async () => {
      expect(await oncePerActing('branch:hub', read)).toBe('todas')
      await oncePerActing('access:hub', access)
      await actingInBranch('cerro', async () => {
        expect(await oncePerActing('branch:hub', read)).toBe('cerro')
        await oncePerActing('access:hub', access)
      })
      expect(await oncePerActing('branch:hub', read)).toBe('todas')
    })
    expect(read).toHaveBeenCalledTimes(2)
    expect(access).toHaveBeenCalledTimes(1)
  })

  it('sin una sesión de Claude es un error del programa', () => {
    expect(() => actingInBranch('cerro', () => null)).toThrow('no hay una sesión de Claude')
  })
})

describe('una vez por pedido', () => {
  it('adentro se guarda; en la web corre siempre (ahí ya está `cache()`)', async () => {
    const read = vi.fn(async () => 1)
    await oncePerActing('x', read)
    await oncePerActing('x', read)
    expect(read).toHaveBeenCalledTimes(2)
    await runActing(session(), () =>
      Promise.all([oncePerActing('x', read), oncePerActing('x', read)]),
    )
    expect(read).toHaveBeenCalledTimes(3)
  })
})

describe('el cliente con el token', () => {
  beforeEach(() => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://base.test')
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'publica')
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'secreta')
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('va con el de la persona y la clave pública: nunca con la de servicio', async () => {
    const fetched = vi.fn(async () => Response.json([]))
    vi.stubGlobal('fetch', fetched)
    await bearerClient('de-la-persona').from('tenants').select('id')
    const [, init] = fetched.mock.calls[0] as unknown as [string, RequestInit]
    const headers = new Headers(init.headers)
    expect(headers.get('authorization')).toBe('Bearer de-la-persona')
    expect(headers.get('apikey')).toBe('publica')
    expect(JSON.stringify([...headers])).not.toContain('secreta')
  })

  it('dice que viene del conector, sin mandar la clave de la que sale', async () => {
    const fetched = vi.fn(async (_url: string, _init: RequestInit) => Response.json([]))
    vi.stubGlobal('fetch', fetched)
    const sent = async () => {
      await bearerClient('de-la-persona').from('tenants').select('id')
      return new Headers(fetched.mock.lastCall?.[1].headers)
    }
    vi.stubEnv('CRON_SECRET', 'la clave de los trabajos')
    const headers = await sent()
    // La misma cuenta que hace la base: encode(hmac('claude-connector', clave, 'sha256'), 'hex').
    expect(headers.get('x-hub-connector')).toBe(
      'd6ca1239e037b0426a4b569746d5dd2471c72c6a2ba30f599a8c40c4a9f7fba1',
    )
    expect(JSON.stringify([...headers])).not.toContain('la clave de los trabajos')
    vi.stubEnv('CRON_SECRET', '')
    expect((await sent()).get('x-hub-connector')).toBeNull()
  })

  it('quién es lo dice el token ya verificado, sin ir hasta Auth', async () => {
    const fetched = vi.fn()
    vi.stubGlobal('fetch', fetched)
    const client = bearerClient('de-la-persona')
    client.auth.getClaims = vi.fn(async () => ({
      data: { claims: { sub: 'ana', email: 'ana@bar.test', aud: 'authenticated' } },
      error: null,
    })) as unknown as typeof client.auth.getClaims
    const { data } = await client.auth.getUser()
    expect(data.user).toMatchObject({ id: 'ana', email: 'ana@bar.test', app_metadata: {} })
    client.auth.getClaims = vi.fn(async () => ({
      data: null,
      error: null,
    })) as unknown as typeof client.auth.getClaims
    const nobody = await client.auth.getUser()
    expect(nobody.data.user).toBeNull()
    expect(nobody.error).not.toBeNull()
    expect(fetched).not.toHaveBeenCalled()
  })
})
