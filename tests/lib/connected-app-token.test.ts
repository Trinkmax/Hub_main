/**
 * El pase que tiene Claude no es una sesión del navegador: puesto como cookie no abre ninguna pantalla ni corre ninguna
 * acción. Solo vale adentro del conector (`runActing`).
 */
import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { claims } = vi.hoisted(() => ({
  claims: { value: null as Record<string, unknown> | null },
}))
const auth = {
  getClaims: async () => ({ data: claims.value ? { claims: claims.value } : null, error: null }),
}
vi.mock('@/lib/env', () => ({
  getSupabaseClientEnv: () => ({ url: 'https://example.supabase.co', anonKey: 'anon' }),
}))
vi.mock('@supabase/ssr', () => ({
  createServerClient: () => ({
    auth,
    from: () => {
      throw new Error('no tenía que ir a la base')
    },
  }),
}))
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ auth }) }))

import { runActing } from '@/lib/supabase/acting'
import { updateSession } from '@/lib/supabase/middleware'
import { isConnectedAppToken } from '@/lib/tenant/claims'
import { getCurrentUser } from '@/lib/tenant/current'

const PERSON = {
  sub: '3924fd2f-4fc9-44f6-9cfd-352ac2972de9',
  email: 'ana@bar.test',
  app_metadata: { active_tenant_id: 't-1', tenants: [{ id: 't-1', slug: 'hub', role: 'owner' }] },
}
const PASS = { ...PERSON, client_id: '9a8b7c6d-5e4f-4a2b-8c0d-9e8f7a6b5c4d' }

const COOKIE = 'sb-example-auth-token.0=a; sb-example-auth-token.1=b; hub_branch=cerro'
const open = (path: string) =>
  updateSession(new NextRequest(`https://app.test${path}`, { headers: { cookie: COOKIE } }))
const sentTo = (response: Response) => {
  const location = response.headers.get('location')
  return location ? new URL(location).pathname : null
}

beforeEach(() => {
  claims.value = PASS
})

describe('en el navegador', () => {
  it('se reconoce por el `client_id` que le pone Supabase', () => {
    expect(isConnectedAppToken(PASS)).toBe(true)
    for (const other of [
      null,
      undefined,
      'x',
      {},
      PERSON,
      { client_id: null },
      { client_id: '' },
    ]) {
      expect(isConnectedAppToken(other)).toBe(false)
    }
  })

  it('no abre ninguna pantalla: hay que entrar', async () => {
    for (const path of ['/hub', '/hub/configuracion/equipo', '/hub/salon', '/oauth/consent', '/']) {
      expect(sentTo(await open(path)), path).toBe('/login')
    }
    claims.value = PERSON
    expect(sentTo(await open('/hub/clientes'))).toBeNull()
  })

  it('en lo público sigue como un visitante: nadie más adentro lo ve, y se borra', async () => {
    for (const path of ['/carta/hub', '/login', '/auth/update-password']) {
      const response = await open(path)
      expect(sentTo(response), path).toBeNull()
      // Lo que le llega a la pantalla y a las acciones: sin la sesión, con el resto como estaba.
      expect(response.headers.get('x-middleware-request-cookie'), path).toBe('hub_branch=cerro')
      const gone = response.headers.getSetCookie().map((cookie) => cookie.split('=')[0])
      expect(gone.sort(), path).toEqual(['sb-example-auth-token.0', 'sb-example-auth-token.1'])
    }
  })

  it('para la app no hay nadie; adentro del conector, es esa persona', async () => {
    expect(await getCurrentUser()).toBeNull()
    const acting = { client: { auth } as never, slug: 'hub', branch: 'todas', memo: new Map() }
    expect(await runActing(acting, () => getCurrentUser())).toMatchObject({ id: PERSON.sub })
  })
})
