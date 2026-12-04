import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * A qué dominio apunta un link a la app. El dominio de las páginas de marketing sirve solo páginas: hasta el 04/12/2026 un link armado
 * desde ahí (la barra «Comprar») apuntaba a ese mismo dominio, que en producción rebotaba a `localhost:3000`.
 */

const request = vi.hoisted(() => ({ host: null as string | null }))
vi.mock('next/headers', () => ({
  headers: async () => {
    if (request.host === null) throw new Error('fuera de un pedido')
    return new Headers({ host: request.host, 'x-forwarded-proto': 'https' })
  },
}))
vi.mock('@supabase/ssr', () => ({
  createServerClient: vi.fn(() => ({ auth: { getClaims: async () => ({ data: null }) } })),
}))
vi.mock('@/lib/env', () => ({
  getSupabaseClientEnv: () => ({ url: 'https://example.supabase.co', anonKey: 'anon' }),
}))

beforeEach(() => {
  vi.resetModules()
  request.host = null
  // Como está producción: la variable quedó en localhost y Vercel declara su dominio.
  vi.stubEnv('NEXT_PUBLIC_LANDINGS_HOST', 'paginas.bar.test')
  vi.stubEnv('NEXT_PUBLIC_APP_URL', 'http://localhost:3000')
  vi.stubEnv('NEXT_PUBLIC_VERCEL_PROJECT_PRODUCTION_URL', undefined)
  vi.stubEnv('VERCEL_PROJECT_PRODUCTION_URL', 'bar.test')
  vi.stubEnv('NEXT_PUBLIC_VERCEL_URL', undefined)
  vi.stubEnv('VERCEL_URL', 'bar-abc123.vercel.app')
})
afterEach(() => {
  vi.unstubAllEnvs()
})

const appUrl = async () => (await import('@/lib/app-url')).getAppUrl()

describe('getAppUrl', () => {
  it('es el dominio desde donde se entró', async () => {
    request.host = 'www.bar.test'
    expect(await appUrl()).toBe('https://www.bar.test')
  })

  it('nunca el de las páginas: desde ahí, el que declara Vercel', async () => {
    request.host = 'paginas.bar.test'
    expect(await appUrl()).toBe('https://bar.test')
  })

  it('una variable bien puesta manda; una en localhost o en el dominio de las páginas, no', async () => {
    request.host = 'paginas.bar.test'
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://app.bar.test/')
    expect(await appUrl()).toBe('https://app.bar.test')
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://paginas.bar.test')
    expect(await appUrl()).toBe('https://bar.test')
  })

  it('sin pedido (un proceso automático) y sin Vercel (esta compu)', async () => {
    expect(await appUrl()).toBe('https://bar.test')
    vi.stubEnv('VERCEL_PROJECT_PRODUCTION_URL', undefined)
    vi.stubEnv('VERCEL_URL', undefined)
    expect(await appUrl()).toBe('http://localhost:3000')
  })
})

describe('el dominio de las páginas', () => {
  const visit = async (path: string, host = 'paginas.bar.test') => {
    const { updateSession } = await import('@/lib/supabase/middleware')
    return updateSession(new NextRequest(`https://${host}${path}`, { headers: { host } }))
  }

  it('lo que no es una página va a la app, con la query entera', async () => {
    const response = await visit('/entradas/hub/shrek-2/comprar?desde=noche&fbclid=abc')
    expect(response.status).toBe(307)
    expect(response.headers.get('location')).toBe(
      'https://bar.test/entradas/hub/shrek-2/comprar?desde=noche&fbclid=abc',
    )
  })

  it('a localhost no manda a nadie: sin saber cuál es la app, «No encontrado»', async () => {
    vi.stubEnv('VERCEL_PROJECT_PRODUCTION_URL', undefined)
    vi.stubEnv('VERCEL_URL', undefined)
    const response = await visit('/entradas/hub')
    expect(response.status).toBe(404)
    expect(response.headers.get('location')).toBeNull()
  })

  it('las páginas se siguen sirviendo ahí', async () => {
    const response = await visit('/noche-coreana')
    expect(response.headers.get('x-middleware-rewrite')).toContain('/p/noche-coreana')
  })
})

describe('después de entrar se vuelve a lo mismo', () => {
  const login = async (path: string) => {
    const { updateSession } = await import('@/lib/supabase/middleware')
    const response = await updateSession(
      new NextRequest(`https://www.bar.test${path}`, { headers: { host: 'www.bar.test' } }),
    )
    const url = new URL(response.headers.get('location') ?? 'about:blank')
    return { path: url.pathname, query: Object.fromEntries(url.searchParams) }
  }

  it('el link de un tutorial conserva cuál era', async () => {
    expect(await login('/hub/salon/tutoriales?v=abc&_rsc=1x')).toEqual({
      path: '/login',
      query: { redirectTo: '/hub/salon/tutoriales?v=abc' },
    })
  })

  it('sin parámetros, la dirección sola', async () => {
    expect(await login('/hub/reservas')).toEqual({
      path: '/login',
      query: { redirectTo: '/hub/reservas' },
    })
  })
})
