import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * La compra guarda de dónde vino la visita (Marketing › Píxel): el origen ya clasificado, la campaña y el anuncio, nunca el
 * toque crudo. Con sesión del equipo no se guarda nada de eso, y un toque roto no frena la compra.
 */

const TENANT = { id: 't-1', slug: 'hub', name: 'HUB', timezone: 'America/Argentina/Cordoba' }
const ORDER = {
  id: 'o-1',
  event_date: '2026-12-13',
  event_time: '21:00:00',
  payment_option: 'deposit',
  party_size: 2,
  unit_price_cents: 2_000_000,
  hold_expires_at: '2026-12-11T15:20:00Z',
}

let team = false
const updates: Array<Record<string, unknown>> = []
/** La base rechaza las escrituras que tocan estas columnas (como si faltara la migración). */
let rejects: string | null = null
let pixel: string | null = null

function query(result: unknown) {
  const chain: Record<string, unknown> = {}
  for (const method of ['select', 'eq', 'is', 'not', 'in', 'order', 'limit']) {
    chain[method] = () => chain
  }
  chain.maybeSingle = async () => ({ data: result, error: null })
  // Las dos escrituras de la compra filtran por dos columnas y se esperan: `.update().eq().eq()`.
  chain.update = (values: Record<string, unknown>) => {
    const refused = rejects !== null && rejects in values
    if (!refused) updates.push(values)
    return {
      eq: () => ({ eq: async () => ({ error: refused ? { code: 'PGRST204' } : null }) }),
    }
  }
  return chain
}

vi.mock('next/headers', () => ({
  headers: async () =>
    new Headers({
      host: 'www.hubbar.com.ar',
      referer: 'https://www.hubbar.com.ar/entradas/hub/coraline',
    }),
  cookies: async () => ({ get: () => undefined, getAll: () => [] }),
}))
vi.mock('@/lib/ip', () => ({ getRequestIp: async () => '200.1.2.3' }))
vi.mock('@/lib/app-url', () => ({ getAppUrl: async () => 'https://www.hubbar.com.ar' }))
vi.mock('@/lib/ticketing/viewer', () => ({ viewerIsTeam: async () => team }))
vi.mock('@/lib/ticketing/credentials', () => ({
  getMercadoPagoCredentials: async () => ({ accessToken: 'x', live: true }),
}))
vi.mock('@/lib/mercadopago/client', () => ({
  createPreference: async () => ({ id: 'pref-1', init_point: 'https://mp.test/pagar' }),
  mercadoPagoPhone: () => undefined,
}))
vi.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => ({
    from: (table: string) => {
      if (table === 'tenants') return query(TENANT)
      if (table === 'event_experiences') {
        return query({
          id: 'e-1',
          title: 'Coraline',
          poster_url: null,
          published: true,
          price_cents: 4_500_000,
          deposit_cents: 2_000_000,
          allow_full_payment: false,
          min_party_size: 2,
          max_party_size: 10,
        })
      }
      if (table === 'scheduled_events') {
        return query({
          id: '11111111-1111-4111-8111-111111111111',
          starts_at_local: '21:00:00',
          event_date: '2026-12-13',
        })
      }
      if (table === 'ticketing_settings') return query({ meta_pixel_id: pixel })
      return query(null)
    },
    rpc: async () => ({ data: ORDER, error: null }),
  }),
}))

const INPUT = {
  tenant_slug: 'hub',
  experience_slug: 'coraline',
  event_id: '11111111-1111-4111-8111-111111111111',
  party_size: 2,
  option: 'deposit' as const,
  guest_name: 'Ana Pérez',
  guest_phone: '+5493515551234',
  website: '',
}

beforeEach(() => {
  team = false
  rejects = null
  pixel = null
  updates.length = 0
})

async function load() {
  vi.resetModules()
  const { _resetRateLimit } = await import('@/lib/rate-limit')
  _resetRateLimit()
  return import('@/lib/ticketing/checkout-actions')
}

describe('startCheckout y de dónde vino la visita', () => {
  it('guarda el origen clasificado, la campaña y el anuncio', async () => {
    const { startCheckout } = await load()
    const result = await startCheckout({
      ...INPUT,
      touch: {
        source: 'meta',
        medium: 'paid',
        campaign: 'Navidad',
        content: 'Coraline 1',
        fbclid: true,
      },
    })
    expect(result).toMatchObject({ ok: true, orderId: 'o-1' })
    expect(updates).toContainEqual({
      visit_channel: 'meta_ads',
      visit_campaign: 'Navidad',
      visit_ad: 'Coraline 1',
    })
    // Lo crudo del toque no se guarda.
    expect(JSON.stringify(updates)).not.toContain('fbclid')
  })

  it('si la base no acepta lo de la visita, lo que usa Meta se guarda igual', async () => {
    pixel = '1234567890123456'
    rejects = 'visit_channel'
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { startCheckout } = await load()
    const result = await startCheckout({
      ...INPUT,
      touch: { source: 'meta', medium: 'paid', campaign: 'Navidad' },
    })
    expect(result).toMatchObject({ ok: true })
    // La atribución de Meta (el navegador y la página donde se compró) quedó guardada.
    expect(updates).toContainEqual(
      expect.objectContaining({ source_url: 'https://www.hubbar.com.ar/entradas/hub/coraline' }),
    )
    expect(error).toHaveBeenCalledWith(
      '[ticketing.checkout] no se guardó de dónde vino',
      expect.objectContaining({ what: 'visita', code: 'PGRST204' }),
    )
    error.mockRestore()
  })

  it('con sesión del equipo no se guarda de dónde vino', async () => {
    team = true
    const { startCheckout } = await load()
    await startCheckout({ ...INPUT, touch: { source: 'meta', medium: 'paid' } })
    expect(updates.some((row) => 'visit_channel' in row)).toBe(false)
  })

  it('sin toque (una pestaña de antes) o con uno roto, se compra igual', async () => {
    const { startCheckout } = await load()
    expect(await startCheckout(INPUT)).toMatchObject({ ok: true })
    expect(
      await startCheckout({ ...INPUT, touch: 'roto' as unknown as Record<string, unknown> }),
    ).toMatchObject({ ok: true })
    expect(updates.some((row) => 'visit_channel' in row)).toBe(false)
  })
})
