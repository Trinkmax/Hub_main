import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Qué se le agrega a una página al servirla. Lo que se fija: una página que no vende ni se mide no pregunta nada; una que solo
 * se mide hace una consulta; y si algo falla, la página sale igual.
 */

const state = vi.hoisted(() => ({
  pixel: '1234567890123456' as string | null,
  fails: false,
  queries: 0,
  sell: vi.fn(),
}))
vi.mock('@/lib/app-url', () => ({ getAppUrl: async () => 'https://www.hubbar.com.ar' }))
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }))
vi.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => ({
    from: () => {
      const chain = {
        select: () => chain,
        eq: () => chain,
        maybeSingle: async () => {
          state.queries += 1
          if (state.fails) throw new Error('la base no contesta')
          return { data: { meta_pixel_id: state.pixel }, error: null }
        },
      }
      return chain
    },
  }),
}))
vi.mock('@/lib/ticketing/queries', () => ({ listSellOptions: state.sell }))

import type { PublishedLanding } from '@/lib/landings/queries'
import { getLandingExtras } from '@/lib/landings/sell-queries'

const page = (extra: Partial<PublishedLanding> = {}): PublishedLanding => ({
  id: 'p1',
  tenantId: 't1',
  slug: 'noche-coreana',
  html: '<p>Hola</p>',
  indexable: false,
  experienceId: null,
  buyBar: 'off',
  metaPixel: true,
  ...extra,
})
const option = {
  id: 'x1',
  slug: 'noche-coreana',
  title: 'Noche Coreana',
  listed: false,
  published: true,
  priceCents: 3_000_000,
  depositCents: 1_000_000,
  accent: '#c0573e',
  sale: 'open',
  dates: [],
}

beforeEach(() => {
  state.pixel = '1234567890123456'
  state.fails = false
  state.queries = 0
  state.sell.mockReset()
  state.sell.mockResolvedValue({
    options: [option],
    context: { tenantName: 'HUB', whatsapp: '+5493516877882', canSell: true },
    pixelId: state.pixel,
    tenantSlug: 'hub',
  })
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('getLandingExtras', () => {
  it('ni vende ni se mide: no se pregunta nada', async () => {
    const extras = await getLandingExtras(page({ metaPixel: false }), { measured: true })
    expect(extras).toEqual({ pixel: null, bar: null, pageSlug: 'noche-coreana' })
    // Con sandbox la página no tiene cookies: el píxel no mediría nada.
    await getLandingExtras(page(), { measured: false })
    expect(state.queries).toBe(0)
    expect(state.sell).not.toHaveBeenCalled()
  })

  it('solo se mide: una consulta, y sin píxel cargado sale como siempre', async () => {
    expect(await getLandingExtras(page(), { measured: true })).toMatchObject({
      pixel: { id: '1234567890123456', content: null },
      bar: null,
    })
    state.pixel = null
    expect((await getLandingExtras(page(), { measured: true })).pixel).toBeNull()
    expect(state.queries).toBe(2)
    expect(state.sell).not.toHaveBeenCalled()
  })

  it('vende con la barra: el link dice de qué página viene', async () => {
    const extras = await getLandingExtras(page({ experienceId: 'x1', buyBar: 'buy_whatsapp' }), {
      measured: true,
    })
    expect(extras.bar).toMatchObject({
      title: 'Noche Coreana',
      buyUrl: 'https://www.hubbar.com.ar/entradas/hub/noche-coreana/comprar?desde=noche-coreana',
    })
    expect(extras.pixel?.content).toEqual({
      id: 'noche-coreana',
      name: 'Noche Coreana',
      value: 30_000,
    })
  })

  it('con el botón adentro del diseño no hay barra, pero se sabe qué vende', async () => {
    const extras = await getLandingExtras(page({ experienceId: 'x1' }), { measured: true })
    expect(extras.bar).toBeNull()
    expect(extras.pixel?.content?.name).toBe('Noche Coreana')
  })

  it('la barra también va en el modo con sandbox, sin píxel', async () => {
    const extras = await getLandingExtras(page({ experienceId: 'x1', buyBar: 'buy' }), {
      measured: false,
    })
    expect(extras.pixel).toBeNull()
    expect(extras.bar?.buyUrl).toContain('/comprar?desde=')
  })

  it('si la base no contesta, la página sale sin agregados', async () => {
    state.fails = true
    expect(await getLandingExtras(page(), { measured: true })).toEqual({
      pixel: null,
      bar: null,
      pageSlug: 'noche-coreana',
    })
    state.sell.mockRejectedValue(new Error('la base no contesta'))
    expect(
      (await getLandingExtras(page({ experienceId: 'x1', buyBar: 'buy' }), { measured: true })).bar,
    ).toBeNull()
  })
})

describe('listSalesByPage', () => {
  it('junta de a mil: un bar con más compras no las pierde', async () => {
    const orders = Array.from({ length: 2300 }, (_, index) => ({
      landing_page_id: index % 2 ? 'a' : 'b',
      party_size: 2,
      paid_cents: 1000,
    }))
    const asked: Array<[number, number]> = []
    const { createClient } = await import('@/lib/supabase/server')
    vi.mocked(createClient).mockResolvedValue({
      from: () => {
        const chain = {
          select: () => chain,
          eq: () => chain,
          not: () => chain,
          order: () => chain,
          // La base nunca devuelve más de mil, se pida lo que se pida.
          range: async (from: number, to: number) => {
            asked.push([from, to])
            return { data: orders.slice(from, Math.min(to + 1, from + 1000)), error: null }
          },
        }
        return chain
      },
    } as never)
    const { listSalesByPage } = await import('@/lib/landings/sell-queries')
    const sales = await listSalesByPage('t1')
    expect(asked).toEqual([
      [0, 999],
      [1000, 1999],
      [2000, 2999],
    ])
    expect(sales).toEqual({
      a: { orders: 1150, people: 2300, paidCents: 1_150_000 },
      b: { orders: 1150, people: 2300, paidCents: 1_150_000 },
    })
  })
})
