import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * El píxel del bar (Marketing › Píxel). Lo que se fija: es del dueño; un token se prueba contra Meta antes de guardarlo y va
 * cifrado, nunca al log de auditoría; al conectarlo salen ya las compras de las últimas 48 horas; si cambia el píxel sin token
 * nuevo, el viejo no queda puesto; y la compra de prueba de una película llega a «Eventos de prueba» sin nada de nadie.
 */

type Row = Record<string, unknown>
const TENANT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const USER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const PIXEL = '1234567890123456'
const TOKEN = `EAA${'b'.repeat(80)}`

const state = vi.hoisted(() => ({
  role: 'owner',
  current: null as Row | null,
  experience: null as Row | null,
  pending: 0,
  upserts: [] as Row[],
  updates: [] as Row[],
  after: [] as Array<() => unknown>,
}))

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('next/server', () => ({
  after: vi.fn((task: () => unknown) => {
    state.after.push(task)
  }),
}))
vi.mock('@/lib/ticketing/meta-conversions', async (actual) => ({
  ...(await actual<typeof import('@/lib/ticketing/meta-conversions')>()),
  countPendingMetaPurchases: vi.fn(async () => state.pending),
  retryMetaPurchases: vi.fn(async () => ({ checked: 0, sent: 0 })),
}))
vi.mock('@/lib/audit', () => ({ logAudit: vi.fn(async () => undefined) }))
vi.mock('@/lib/app-url', () => ({ getAppUrl: async () => 'https://www.hubbar.com.ar' }))
vi.mock('@/lib/ip', () => ({
  getRequestIp: async () => '190.1.2.3',
  getRequestUserAgent: async () => 'Mozilla/5.0',
}))
vi.mock('@/lib/meta/crypto', () => ({
  encryptToken: vi.fn(async (plain: string) => `enc:${plain.length}`),
  decryptToken: vi.fn(async () => 'EAAtoken'),
}))
vi.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => ({
    from: (table: string) => {
      const chain = {
        select: () => chain,
        eq: () => chain,
        maybeSingle: async () => ({
          data: table === 'event_experiences' ? state.experience : state.current,
          error: null,
        }),
        upsert: async (values: Row) => {
          state.upserts.push(values)
          return { error: null }
        },
        update: (values: Row) => {
          state.updates.push(values)
          return { eq: async () => ({ error: null }) }
        },
      }
      return chain
    },
  }),
}))
vi.mock('@/lib/tenant', async (actual) => ({
  ...(await actual<typeof import('@/lib/tenant')>()),
  requireTenantAccess: vi.fn(async () => ({
    tenant: { id: TENANT, name: 'Bar', slug: 'bar', feature_flags: {} },
    role: state.role,
    permissions: [],
    isPlatformAdmin: false,
    user: { id: USER },
  })),
}))

import { logAudit } from '@/lib/audit'
import { decryptToken } from '@/lib/meta/crypto'
import { _resetRateLimit } from '@/lib/rate-limit'
import { retryMetaPurchases } from '@/lib/ticketing/meta-conversions'
import {
  removeMetaPixel,
  saveMetaPixel,
  sendMetaTestPurchase,
} from '@/lib/ticketing/meta-pixel-actions'

const fetchMock = vi.fn()

beforeEach(() => {
  state.role = 'owner'
  state.current = null
  state.experience = null
  state.pending = 0
  state.upserts = []
  state.updates = []
  state.after = []
  vi.mocked(logAudit).mockClear()
  vi.mocked(retryMetaPurchases).mockClear()
  _resetRateLimit()
  fetchMock.mockReset()
  fetchMock.mockImplementation(
    async () => new Response(JSON.stringify({ events_received: 1 }), { status: 200 }),
  )
  vi.stubGlobal('fetch', fetchMock)
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('saveMetaPixel', () => {
  it('con el número alcanza: no se le pregunta nada a Meta', async () => {
    const result = await saveMetaPixel('bar', { pixel_id: ' 1234 5678 9012 3456 ', token: '' })
    expect(result).toMatchObject({ ok: true })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(state.upserts).toEqual([
      {
        tenant_id: TENANT,
        meta_pixel_id: PIXEL,
        meta_capi_token_enc: null,
        meta_capi_connected_at: null,
        meta_capi_ok_at: null,
        meta_capi_error: null,
        updated_by: USER,
      },
    ])
  })

  it('el token se prueba, se cifra y no queda en la auditoría', async () => {
    const result = await saveMetaPixel('bar', { pixel_id: PIXEL, token: TOKEN })
    expect(result).toEqual({
      ok: true,
      message: 'Listo: Meta recibe cada compra, con el nombre de la película.',
    })
    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as { data: Row[] }
    expect(body.data[0]).toMatchObject({
      event_name: 'PageView',
      event_source_url: 'https://www.hubbar.com.ar/entradas/bar',
    })
    expect(state.upserts[0]).toMatchObject({
      meta_pixel_id: PIXEL,
      meta_capi_token_enc: `enc:${TOKEN.length}`,
    })
    expect(logAudit).toHaveBeenCalledWith(
      expect.objectContaining({ payload: { pixel_id: PIXEL, with_token: true } }),
    )
    expect(JSON.stringify(vi.mocked(logAudit).mock.calls)).not.toContain(TOKEN)
  })

  it('al conectar el token salen ya las compras de las últimas 48 horas, después de contestar', async () => {
    state.pending = 18
    const result = await saveMetaPixel('bar', { pixel_id: PIXEL, token: TOKEN })
    expect(result).toEqual({
      ok: true,
      message:
        'Listo: Meta recibe cada compra, con el nombre de la película. Le estamos mandando las 18 de las últimas 48 horas.',
    })
    expect(retryMetaPurchases).not.toHaveBeenCalled()
    expect(state.after).toHaveLength(1)
    await state.after[0]?.()
    expect(retryMetaPurchases).toHaveBeenCalledWith(60, expect.any(Number), TENANT)
  })

  it('sin compras pendientes no se agenda nada', async () => {
    await saveMetaPixel('bar', { pixel_id: PIXEL, token: TOKEN })
    expect(state.after).toEqual([])
  })

  it('si Meta no lo acepta no se guarda nada, y dice por qué al lado del campo', async () => {
    fetchMock.mockImplementation(
      async () =>
        new Response(JSON.stringify({ error: { message: 'x', code: 190 } }), { status: 400 }),
    )
    expect(await saveMetaPixel('bar', { pixel_id: PIXEL, token: TOKEN })).toEqual({
      ok: false,
      message: 'El token venció o no es válido. Generá uno nuevo.',
      field: 'token',
    })
    expect(state.upserts).toEqual([])
  })

  it('guardar el mismo píxel sin token deja el que estaba; con otro píxel, lo saca', async () => {
    state.current = { meta_pixel_id: PIXEL, meta_capi_connected_at: '2026-12-01T00:00:00Z' }
    await saveMetaPixel('bar', { pixel_id: PIXEL, token: null })
    expect(state.upserts[0]).toEqual({
      tenant_id: TENANT,
      meta_pixel_id: PIXEL,
      updated_by: USER,
    })
    const other = await saveMetaPixel('bar', { pixel_id: '9999999999999999', token: null })
    expect(state.upserts[1]).toMatchObject({ meta_capi_token_enc: null })
    expect(other).toMatchObject({
      message: 'Listo. Para que no se pierda ninguna compra, sumale el token.',
    })
  })

  it('un número que no es un píxel, un token que no es un token', async () => {
    expect(await saveMetaPixel('bar', { pixel_id: 'hola', token: '' })).toMatchObject({
      ok: false,
      field: 'pixel_id',
    })
    expect(await saveMetaPixel('bar', { pixel_id: PIXEL, token: 'corto' })).toMatchObject({
      ok: false,
      field: 'token',
    })
  })

  it('solo el dueño', async () => {
    state.role = 'editor'
    expect(await saveMetaPixel('bar', { pixel_id: PIXEL, token: '' })).toMatchObject({ ok: false })
    expect(await removeMetaPixel('bar')).toMatchObject({ ok: false })
    expect(state.upserts).toEqual([])
    expect(state.updates).toEqual([])
  })
})

describe('removeMetaPixel', () => {
  it('saca todo junto: el token nunca queda sin su píxel', async () => {
    expect(await removeMetaPixel('bar')).toMatchObject({ ok: true })
    expect(state.updates).toEqual([
      {
        meta_capi_token_enc: null,
        meta_capi_connected_at: null,
        meta_capi_ok_at: null,
        meta_capi_error: null,
        meta_pixel_id: null,
        updated_by: USER,
      },
    ])
  })
})

describe('sendMetaTestPurchase', () => {
  const ready = () => {
    state.current = { meta_pixel_id: PIXEL, meta_capi_token_enc: 'enc:x' }
    state.experience = {
      slug: 'ratatouille',
      title: 'Ratatouille',
      series: 'Cine y degustación',
      price_cents: 4_500_000,
      min_party_size: 2,
    }
  }

  it('una compra de la película, a «Eventos de prueba», sin nada de nadie', async () => {
    ready()
    const result = await sendMetaTestPurchase('bar', {
      experience_slug: 'ratatouille',
      test_code: ' test 4821 ',
    })
    expect(result).toEqual({
      ok: true,
      message: 'Meta recibió la compra de prueba de Ratatouille.',
    })
    const [url, init] = fetchMock.mock.calls[0] ?? []
    expect(String(url)).toMatch(/\/1234567890123456\/events$/)
    const body = JSON.parse(String((init as RequestInit).body)) as {
      data: Row[]
      test_event_code: string
    }
    expect(body.test_event_code).toBe('TEST4821')
    expect(body.data[0]).toMatchObject({
      event_name: 'Purchase',
      event_source_url: 'https://www.hubbar.com.ar/entradas/bar/ratatouille',
      action_source: 'website',
      user_data: { client_user_agent: 'Mozilla/5.0' },
      custom_data: {
        content_ids: ['ratatouille'],
        content_name: 'Ratatouille',
        content_type: 'product',
        content_category: 'Cine y degustación',
        value: 90_000,
        currency: 'ARS',
        num_items: 2,
      },
    })
    expect(String(body.data[0]?.event_id)).toMatch(/^prueba-/)
    // Ni IP ni cookies: no se le puede atribuir a ningún anuncio. Y un id inventado, que no es de nadie, para que Meta no la
    // dé por inválida (con el navegador solo, lo es).
    const userData = body.data[0]?.user_data as Row
    expect(Object.keys(userData).sort()).toEqual(['client_user_agent', 'external_id'])
    expect(userData.external_id).toMatch(/^[0-9a-f]{64}$/)
    expect(logAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'ticketing.meta_test_sent',
        payload: { experience: 'ratatouille' },
      }),
    )
  })

  it('un código que no es de Meta no sale', async () => {
    ready()
    expect(
      await sendMetaTestPurchase('bar', { experience_slug: 'ratatouille', test_code: '1234' }),
    ).toMatchObject({ ok: false, field: 'test_code' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('sin token no hay por dónde mandarla', async () => {
    ready()
    state.current = { meta_pixel_id: PIXEL, meta_capi_token_enc: null }
    expect(
      await sendMetaTestPurchase('bar', { experience_slug: 'ratatouille', test_code: 'TEST1' }),
    ).toMatchObject({ ok: false, message: expect.stringContaining('conectá el token') })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('una película que no es del bar', async () => {
    ready()
    state.experience = null
    expect(
      await sendMetaTestPurchase('bar', { experience_slug: 'otra', test_code: 'TEST1' }),
    ).toMatchObject({ ok: false, field: 'experience_slug' })
  })

  it('si Meta no acepta el código, dice qué hacer', async () => {
    ready()
    fetchMock.mockImplementation(
      async () =>
        new Response(JSON.stringify({ error: { message: 'Invalid parameter', code: 100 } }), {
          status: 400,
        }),
    )
    expect(
      await sendMetaTestPurchase('bar', { experience_slug: 'ratatouille', test_code: 'TEST1' }),
    ).toMatchObject({
      ok: false,
      field: 'test_code',
      message: expect.stringContaining('Copiá de nuevo el código'),
    })
    expect(logAudit).not.toHaveBeenCalled()
  })

  it('un token guardado que no se puede leer dice qué hacer, sin culpar a la conexión', async () => {
    ready()
    vi.mocked(decryptToken).mockRejectedValueOnce(new Error('bad key'))
    expect(
      await sendMetaTestPurchase('bar', { experience_slug: 'ratatouille', test_code: 'TEST1' }),
    ).toMatchObject({ ok: false, message: expect.stringContaining('Pegalo de nuevo') })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('cada prueba suma en Meta: hay un tope por bar', async () => {
    ready()
    for (let i = 0; i < 10; i += 1) {
      expect(
        await sendMetaTestPurchase('bar', { experience_slug: 'ratatouille', test_code: 'TEST1' }),
      ).toMatchObject({ ok: true })
    }
    expect(
      await sendMetaTestPurchase('bar', { experience_slug: 'ratatouille', test_code: 'TEST1' }),
    ).toMatchObject({ ok: false, message: expect.stringContaining('varias pruebas seguidas') })
    expect(fetchMock).toHaveBeenCalledTimes(10)
  })

  it('solo el dueño', async () => {
    ready()
    state.role = 'editor'
    expect(
      await sendMetaTestPurchase('bar', { experience_slug: 'ratatouille', test_code: 'TEST1' }),
    ).toMatchObject({ ok: false })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
