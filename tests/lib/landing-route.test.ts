import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * La página publicada, pedida como la pide un celular: por el dominio de las páginas. Lo que se fija es a dónde manda «Comprar». Con la
 * dirección del pedido daba «No encontrado», porque ese dominio sirve solo páginas (04/12/2026); en el editor, que vive en el otro,
 * se veía bien.
 */

const PAGE = {
  id: 'p1',
  tenant_id: 't1',
  slug: 'noche-coreana-dic',
  html: '<!doctype html><html><head></head><body><h1>Noche</h1></body></html>',
  indexable: false,
  experience_id: 'x1',
  buy_bar: 'buy_whatsapp',
  meta_pixel: true,
}
const HOST = 'paginas.bar.test'

vi.mock('next/headers', () => ({
  headers: async () => new Headers({ host: HOST, 'x-forwarded-proto': 'https' }),
}))
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }))
vi.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => {
    const chain = {
      select: () => chain,
      eq: () => chain,
      maybeSingle: async () => ({ data: PAGE, error: null }),
    }
    return { from: () => chain, rpc: async () => ({ error: null }) }
  },
}))
vi.mock('@/lib/ticketing/queries', () => ({
  listSellOptions: async () => ({
    options: [
      {
        id: 'x1',
        slug: 'noche-coreana',
        title: 'Noche Coreana',
        listed: false,
        published: true,
        priceCents: 3_000_000,
        depositCents: 1_000_000,
        accent: '#c0573e',
        sale: 'open',
        dates: ['2026-12-09'],
      },
    ],
    context: { tenantName: 'Bar', whatsapp: '+5493515551234', canSell: true },
    pixelId: '1234567890123456',
    tenantSlug: 'bar',
  }),
}))

beforeEach(() => {
  vi.resetModules()
  vi.stubEnv('NEXT_PUBLIC_LANDINGS_HOST', HOST)
  vi.stubEnv('NEXT_PUBLIC_APP_URL', 'http://localhost:3000')
  vi.stubEnv('NEXT_PUBLIC_VERCEL_PROJECT_PRODUCTION_URL', undefined)
  vi.stubEnv('VERCEL_PROJECT_PRODUCTION_URL', 'bar.test')
})
afterEach(() => vi.unstubAllEnvs())

describe('una página que vende, por su dominio', () => {
  const open = async () => {
    const { GET } = await import('@/app/p/[slug]/route')
    const response = await GET(
      new Request(`https://${HOST}/noche-coreana-dic`, { headers: { host: HOST } }),
      { params: Promise.resolve({ slug: 'noche-coreana-dic' }) },
    )
    return { response, html: await response.text() }
  }

  it('«Comprar» va a la app, con la página de la que salió', async () => {
    const { response, html } = await open()
    expect(response.status).toBe(200)
    expect(html).toContain(
      'https://bar.test/entradas/bar/noche-coreana/comprar?desde=noche-coreana-dic',
    )
    expect(html).not.toContain(`${HOST}/entradas`)
    expect(html).not.toContain('localhost')
  })

  it('ahí el HTML corre sin sandbox, así que el píxel mide', async () => {
    const { response, html } = await open()
    expect(response.headers.get('content-security-policy')).toBeNull()
    expect(html).toContain("fbq('init','1234567890123456')")
    expect(html).toContain('<h1>Noche</h1>')
  })
})
