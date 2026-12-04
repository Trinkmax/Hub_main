import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * La compra contada a Meta desde el servidor. Lo que se fija: lleva el valor entero y un id que sale del pedido sin ser el pedido
 * (que abre la entrada), nunca el nombre ni el teléfono; sin token no sale nada; lo que Meta rechaza queda dicho para el dueño y se
 * reintenta; y nada de esto tira.
 */

type Row = Record<string, unknown>
const TENANT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const ORDER = '7c9e6679-7425-40de-944b-e07fc1f90ae7'
const NOW = Date.parse('2026-12-06T15:00:00Z')

const db = vi.hoisted(() => ({
  settings: [] as Row[],
  orders: [] as Row[],
  updates: [] as Array<{ table: string; values: Row; id: unknown }>,
}))

vi.mock('@/lib/meta/crypto', () => ({
  decryptToken: vi.fn(async (enc: string) => enc.replace('enc:', '')),
}))
vi.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => ({
    from: (table: string) => {
      const filters: Array<(row: Row) => boolean> = []
      const source = () => (table === 'ticketing_settings' ? db.settings : db.orders)
      const rows = () => source().filter((row) => filters.every((filter) => filter(row)))
      let update: Row | null = null
      const chain = {
        select: () => chain,
        order: () => chain,
        limit: () => chain,
        update: (values: Row) => {
          update = values
          return chain
        },
        eq: (column: string, value: unknown) => {
          filters.push((row) => row[column] === value)
          return chain
        },
        in: (column: string, values: unknown[]) => {
          filters.push((row) => values.includes(row[column]))
          return chain
        },
        is: (column: string, value: unknown) => {
          filters.push((row) => (row[column] ?? null) === value)
          return chain
        },
        not: (column: string, _op: string, value: unknown) => {
          filters.push((row) => (row[column] ?? null) !== value)
          return chain
        },
        gt: (column: string, value: string) => {
          filters.push((row) => String(row[column]) > value)
          return chain
        },
        lt: (column: string, value: string) => {
          filters.push((row) => String(row[column]) < value)
          return chain
        },
        maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
        // biome-ignore lint/suspicious/noThenProperty: imita el query builder de supabase-js
        then: (resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) => {
          const found = rows()
          if (update) {
            for (const row of found) {
              Object.assign(row, update)
              db.updates.push({ table, values: update, id: row.id ?? row.tenant_id })
            }
          }
          return Promise.resolve({ data: found, error: null }).then(resolve, reject)
        },
      }
      return chain
    },
  }),
}))

import { retryMetaPurchases, sendMetaPurchase } from '@/lib/ticketing/meta-conversions'
import { purchaseEventId } from '@/lib/ticketing/purchase-id'

const order = (extra: Row = {}): Row => ({
  id: ORDER,
  tenant_id: TENANT,
  title: 'Noche Coreana',
  status: 'approved',
  party_size: 3,
  full_price_cents: 3_000_000,
  paid_at: '2026-12-06T14:50:00.000Z',
  guest_name: 'Ana Pérez',
  guest_phone: '+5493515551234',
  client_ip: '190.1.2.3',
  client_user_agent: 'Mozilla/5.0 (iPhone)',
  source_url: 'https://www.hubbar.com.ar/entradas/hub/noche-coreana/comprar',
  meta_fbp: 'fb.1.1796300000000.1098115397',
  meta_fbc: null,
  meta_purchase_at: null,
  experience: { slug: 'noche-coreana' },
  ...extra,
})

const fetchMock = vi.fn()
const answer = (status: number, body: unknown) =>
  fetchMock.mockImplementation(async () => new Response(JSON.stringify(body), { status }))
const sent = () => JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as { data: Row[] }

beforeEach(() => {
  db.settings = [
    { tenant_id: TENANT, meta_pixel_id: '1234567890123456', meta_capi_token_enc: 'enc:EAAtoken' },
  ]
  db.orders = [order()]
  db.updates = []
  fetchMock.mockReset()
  answer(200, { events_received: 1 })
  vi.stubGlobal('fetch', fetchMock)
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('sendMetaPurchase', () => {
  it('la compra entera, con un id que no abre la entrada', async () => {
    expect(await sendMetaPurchase(TENANT, ORDER, NOW)).toBe('sent')
    const [url, init] = fetchMock.mock.calls[0] ?? []
    expect(String(url)).toMatch(
      /^https:\/\/graph\.facebook\.com\/v[\d.]+\/1234567890123456\/events$/,
    )
    expect((init as RequestInit).headers).toMatchObject({ Authorization: 'Bearer EAAtoken' })
    expect(sent().data).toEqual([
      {
        event_name: 'Purchase',
        event_time: Math.floor(Date.parse('2026-12-06T14:50:00Z') / 1000),
        event_id: purchaseEventId(ORDER),
        event_source_url: 'https://www.hubbar.com.ar/entradas/hub/noche-coreana/comprar',
        action_source: 'website',
        user_data: {
          client_ip_address: '190.1.2.3',
          client_user_agent: 'Mozilla/5.0 (iPhone)',
          fbp: 'fb.1.1796300000000.1098115397',
        },
        custom_data: {
          currency: 'ARS',
          value: 90_000,
          content_ids: ['noche-coreana'],
          content_name: 'Noche Coreana',
          content_type: 'product',
          num_items: 3,
        },
      },
    ])
    expect(db.orders[0]?.meta_purchase_at).toBe(new Date(NOW).toISOString())
    expect(db.settings[0]).toMatchObject({ meta_capi_error: null })
  })

  it('ni el nombre ni el teléfono de nadie', async () => {
    await sendMetaPurchase(TENANT, ORDER, NOW)
    const body = String(fetchMock.mock.calls[0]?.[1]?.body)
    expect(body).not.toContain('Ana')
    expect(body).not.toContain('5551234')
  })

  it('sin token, sin pagar, ya avisada o sin saber desde dónde se compró: no sale nada', async () => {
    db.settings = [
      { tenant_id: TENANT, meta_pixel_id: '1234567890123456', meta_capi_token_enc: null },
    ]
    expect(await sendMetaPurchase(TENANT, ORDER, NOW)).toBe('skipped')
    db.settings = [
      { tenant_id: TENANT, meta_pixel_id: '1234567890123456', meta_capi_token_enc: 'enc:x' },
    ]
    for (const extra of [
      { status: 'pending' },
      { meta_purchase_at: '2026-12-06T14:51:00Z' },
      { client_user_agent: null },
      { source_url: null },
      { paid_at: '2026-11-20T10:00:00Z' },
    ]) {
      db.orders = [order(extra)]
      expect(await sendMetaPurchase(TENANT, ORDER, NOW)).toBe('skipped')
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('una IP que no se supo no se manda, y la hora nunca queda en el futuro', async () => {
    db.orders = [order({ client_ip: 'unknown', paid_at: '2026-12-06T15:03:00.000Z' })]
    await sendMetaPurchase(TENANT, ORDER, NOW)
    expect(sent().data[0]).toMatchObject({ event_time: NOW / 1000 })
    expect((sent().data[0]?.user_data as Row).client_ip_address).toBeUndefined()
  })

  it('si Meta la rechaza, el dueño lee por qué y queda para reintentar', async () => {
    answer(400, { error: { message: 'Invalid OAuth access token EAAtoken', code: 190 } })
    expect(await sendMetaPurchase(TENANT, ORDER, NOW)).toBe('failed')
    expect(db.settings[0]?.meta_capi_error).toBe(
      'El token venció o no es válido. Generá uno nuevo.',
    )
    expect(db.orders[0]?.meta_purchase_at).toBeNull()
  })

  it('Meta caída no tira nunca: el pago ya está aplicado', async () => {
    fetchMock.mockRejectedValue(new Error('ECONNRESET'))
    expect(await sendMetaPurchase(TENANT, ORDER, NOW)).toBe('failed')
    expect(db.settings[0]?.meta_capi_error).toBe('Meta no contestó.')
  })
})

describe('retryMetaPurchases', () => {
  it('manda las que quedaron, no las recién pagadas ni las viejas', async () => {
    db.orders = [
      order({ id: 'vieja', paid_at: '2026-12-01T10:00:00.000Z' }),
      order({ id: 'quedo', paid_at: '2026-12-06T10:00:00.000Z' }),
      order({ id: 'recien', paid_at: '2026-12-06T14:59:30.000Z' }),
      order({ id: 'ya', meta_purchase_at: '2026-12-06T10:01:00Z' }),
      order({ id: 'sin-navegador', client_user_agent: null }),
    ]
    expect(await retryMetaPurchases(30, NOW)).toEqual({ checked: 1, sent: 1 })
    expect(sent().data[0]?.event_id).toBe(purchaseEventId('quedo'))
  })

  it('si a un bar le rechaza una, no insiste con las demás en esa vuelta', async () => {
    db.orders = [
      order({ id: 'a', paid_at: '2026-12-06T10:00:00.000Z' }),
      order({ id: 'b', paid_at: '2026-12-06T11:00:00.000Z' }),
    ]
    answer(400, { error: { message: 'x', code: 190 } })
    expect(await retryMetaPurchases(30, NOW)).toEqual({ checked: 2, sent: 0 })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('sin ningún bar con token no mira los pedidos', async () => {
    db.settings = []
    expect(await retryMetaPurchases(30, NOW)).toEqual({ checked: 0, sent: 0 })
  })
})
