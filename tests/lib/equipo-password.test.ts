import { beforeEach, describe, expect, it, vi } from 'vitest'
import { factoryPermissions } from './_permissions'

/**
 * Cambiarle la contraseña a alguien del equipo es poder entrar como esa persona. La cuenta es suya, no del bar: si también
 * la usa en otro o maneja la plataforma, un dueño que la tiene en su equipo no se la cambia. (Al equipo se suma a cualquiera
 * con su mail: con un bar propio alcanzaba para quedarse con la cuenta de otro.)
 */

const ME = '11111111-1111-4111-8111-111111111111'
const TARGET = '22222222-2222-4222-8222-222222222222'
const MEMBERSHIP = '33333333-3333-4333-8333-333333333333'
const TENANT = '44444444-4444-4444-8444-444444444444'

const state = vi.hoisted(() => ({
  superadmin: false,
  target: '',
  otherBars: 0 as number | null,
  targetIsSuperadmin: false,
  protectedMember: false,
}))
const updateUserById = vi.hoisted(() => vi.fn(async () => ({ error: null })))

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/audit', () => ({ logAudit: vi.fn() }))
vi.mock('@/lib/auth/pin-server', () => ({ forgetPinsOf: vi.fn() }))
vi.mock('@/lib/auth/first-password-server', () => ({
  markMustChangePassword: vi.fn(async () => true),
}))
vi.mock('@/lib/email/send', () => ({ sendEmail: vi.fn() }))
vi.mock('@/lib/tenant', async (actual) => ({
  ...(await actual<typeof import('@/lib/tenant')>()),
  requireTenantAccess: vi.fn(async () => ({
    tenant: { id: TENANT, name: 'Bar', slug: 'bar' },
    role: 'owner',
    permissions: factoryPermissions('owner'),
    user: { id: ME, email: 'yo@hub.test', tenants: [] },
    isPlatformAdmin: state.superadmin,
    accounting: { enabled: false, setUp: false, admin: false, read: false, write: false },
  })),
}))
vi.mock('@/lib/supabase/server', () => ({
  createClient: vi.fn(async () => {
    const query = {
      select: () => query,
      eq: () => query,
      maybeSingle: async () => ({ data: { user_id: state.target, role: 'waiter' }, error: null }),
    }
    return {
      from: () => query,
      rpc: vi.fn(async () => ({ data: state.protectedMember, error: null })),
    }
  }),
}))
vi.mock('@/lib/supabase/service', () => ({
  createServiceClient: vi.fn(() => ({
    from: (table: string) => {
      const query = {
        select: () => query,
        eq: () => query,
        neq: async () =>
          state.otherBars === null
            ? { count: null, error: { message: 'sin conexión' } }
            : { count: state.otherBars, error: null },
        maybeSingle: async () => ({
          data: table === 'platform_admins' && state.targetIsSuperadmin ? { id: 'a' } : null,
          error: null,
        }),
      }
      return query
    },
    auth: {
      admin: {
        getUserById: vi.fn(async () => ({ data: { user: { email: 'x@hub.test' } }, error: null })),
        updateUserById,
      },
    },
  })),
}))

const change = async () => {
  const { setMemberPassword } = await import(
    '@/app/(manager)/[tenantSlug]/configuracion/equipo/actions'
  )
  return setMemberPassword('bar', MEMBERSHIP, 'UnaClaveNueva.2026')
}

beforeEach(() => {
  updateUserById.mockClear()
  Object.assign(state, {
    superadmin: false,
    target: TARGET,
    otherBars: 0,
    targetIsSuperadmin: false,
    protectedMember: false,
  })
})

describe('cambiarle la contraseña a alguien del equipo', () => {
  it('a quien trabaja solo acá, se puede (y va a tener que elegir la suya)', async () => {
    expect(await change()).toMatchObject({ ok: true })
    expect(updateUserById).toHaveBeenCalledWith(TARGET, { password: 'UnaClaveNueva.2026' })
  })

  it('a quien también está en otro bar, no', async () => {
    state.otherBars = 1
    expect(await change()).toMatchObject({
      ok: false,
      message: expect.stringContaining('también se usa fuera de este bar'),
    })
    expect(updateUserById).not.toHaveBeenCalled()
  })

  it('a quien maneja la plataforma, tampoco', async () => {
    state.targetIsSuperadmin = true
    expect(await change()).toMatchObject({ ok: false })
    expect(updateUserById).not.toHaveBeenCalled()
  })

  it('si no se puede saber, no se cambia', async () => {
    state.otherBars = null
    expect(await change()).toMatchObject({ ok: false })
    expect(updateUserById).not.toHaveBeenCalled()
  })

  it('la propia y la que cambia soporte (un superadmin), sí', async () => {
    state.otherBars = 2
    state.target = ME
    expect(await change()).toMatchObject({ ok: true })
    state.target = TARGET
    state.superadmin = true
    expect(await change()).toMatchObject({ ok: true })
  })
})
