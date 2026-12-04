import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * El píxel del bar (Entradas). Lo que se fija: es del dueño; un token se prueba contra Meta antes de guardarlo y va cifrado,
 * nunca al log de auditoría; y si cambia el píxel sin token nuevo, el viejo no queda puesto.
 */

type Row = Record<string, unknown>
const TENANT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const USER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const PIXEL = '1234567890123456'
const TOKEN = `EAA${'b'.repeat(80)}`

const state = vi.hoisted(() => ({
  role: 'owner',
  current: null as Row | null,
  upserts: [] as Row[],
  updates: [] as Row[],
}))

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/audit', () => ({ logAudit: vi.fn(async () => undefined) }))
vi.mock('@/lib/app-url', () => ({ getAppUrl: async () => 'https://www.hubbar.com.ar' }))
vi.mock('@/lib/ip', () => ({
  getRequestIp: async () => '190.1.2.3',
  getRequestUserAgent: async () => 'Mozilla/5.0',
}))
vi.mock('@/lib/meta/crypto', () => ({
  encryptToken: vi.fn(async (plain: string) => `enc:${plain.length}`),
  decryptToken: vi.fn(),
}))
vi.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => ({
    from: () => {
      const chain = {
        select: () => chain,
        eq: () => chain,
        maybeSingle: async () => ({ data: state.current, error: null }),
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
import { removeMetaPixel, saveMetaPixel } from '@/lib/ticketing/meta-pixel-actions'

const fetchMock = vi.fn()

beforeEach(() => {
  state.role = 'owner'
  state.current = null
  state.upserts = []
  state.updates = []
  vi.mocked(logAudit).mockClear()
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
    expect(result).toEqual({ ok: true, message: 'Listo: Meta cuenta las visitas y cada compra.' })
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
