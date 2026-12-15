import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { purchaseEventId } from '@/lib/ticketing/purchase-id'

/**
 * El píxel en el navegador. Lo que se fija: se pone una sola vez, lo que se quiso contar antes no se pierde, la compra se
 * cuenta una vez y solo en el navegador desde donde se compró, sin la llave de la entrada, y sin píxel (o bloqueado) no pasa nada.
 */

const PIXEL = '1234567890123456'
const ORDER = '7c9e6679-7425-40de-944b-e07fc1f90ae7'

const store = new Map<string, string>()
let scripts: string[] = []

async function load() {
  vi.resetModules()
  return import('@/lib/ticketing/pixel')
}

const queue = () => (window as unknown as { fbq: { queue: unknown[][] } }).fbq.queue

beforeEach(() => {
  store.clear()
  scripts = []
  vi.stubGlobal('window', {
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
    },
  })
  vi.stubGlobal('document', {
    createElement: () => ({}),
    head: { appendChild: (node: { src: string }) => scripts.push(node.src) },
  })
})
afterEach(() => vi.unstubAllGlobals())

describe('installPixel', () => {
  it('carga el script una vez, aunque se pase de pantalla', async () => {
    const { installPixel, trackPixel } = await load()
    installPixel(PIXEL)
    trackPixel('PageView')
    installPixel(PIXEL)
    trackPixel('PageView')
    expect(scripts).toEqual(['https://connect.facebook.net/en_US/fbevents.js'])
    expect(queue()).toEqual([
      // Antes de `init`: que no mande los botones que se tocan ni lo que dice la página.
      ['set', 'autoConfig', false, PIXEL],
      ['init', PIXEL],
      ['track', 'PageView', {}],
      ['track', 'PageView', {}],
    ])
    // Las pantallas las contamos nosotros: sin esto, cada cambio se contaría dos veces.
    expect(window.fbq?.disablePushState).toBe(true)
    // Y por eso la librería de Meta tiene que dejar pasar el PageView de cada pantalla: sin esto tira todos menos el primero
    // (medido en producción el 11/12/2026: de la cartelera a una película, a Meta no le llegaba esa pantalla).
    expect(window.fbq?.allowDuplicatePageViews).toBe(true)
  })

  it('lo que se contó antes de ponerlo sale igual', async () => {
    const { installPixel, trackPixel } = await load()
    trackPixel('ViewContent', { value: 1 })
    installPixel(PIXEL)
    expect(queue()).toEqual([
      ['set', 'autoConfig', false, PIXEL],
      ['init', PIXEL],
      ['track', 'ViewContent', { value: 1 }],
    ])
  })

  it('un identificador raro no pone nada, y contar sin píxel no hace nada', async () => {
    const { installPixel, trackPixel } = await load()
    installPixel('abc')
    trackPixel('PageView')
    expect(scripts).toEqual([])
    expect((window as unknown as { fbq?: unknown }).fbq).toBeUndefined()
  })
})

describe('la compra', () => {
  const measure = {
    pixelId: PIXEL,
    eventId: purchaseEventId(ORDER),
    pageUrl: 'https://www.bar.test/entradas/bar/shrek-2',
  }
  const bought = async () => {
    const { ticketContent } = await load()
    return ticketContent({ slug: 'shrek-2', title: 'Shrek 2', priceCents: 4_500_000, people: 2 })
  }

  it('lleva qué se compró, cuánto vale y el id con el que Meta la junta con la del servidor', async () => {
    const { purchaseImageUrl } = await load()
    const url = new URL(
      purchaseImageUrl(measure, await bought(), {
        fbp: 'fb.2.1700000000000.123',
        fbc: null,
      }) ?? '',
    )
    expect(`${url.origin}${url.pathname}`).toBe('https://www.facebook.com/tr/')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      id: PIXEL,
      ev: 'Purchase',
      eid: measure.eventId,
      dl: 'https://www.bar.test/entradas/bar/shrek-2',
      'cd[content_ids]': '["shrek-2"]',
      'cd[content_name]': 'Shrek 2',
      'cd[content_type]': 'product',
      // La compra entera, no la seña.
      'cd[value]': '90000',
      'cd[currency]': 'ARS',
      'cd[num_items]': '2',
      fbp: 'fb.2.1700000000000.123',
      noscript: '1',
    })
  })

  it('con la serie, Meta puede juntar todas las de «Cine y degustación»; sin serie no va', async () => {
    const { ticketContent } = await load()
    expect(
      ticketContent({
        slug: 'coraline',
        title: 'Coraline',
        priceCents: 4_500_000,
        people: 2,
        category: ' Cine y degustación ',
      }),
    ).toEqual({
      content_ids: ['coraline'],
      content_name: 'Coraline',
      content_type: 'product',
      content_category: 'Cine y degustación',
      value: 90_000,
      currency: 'ARS',
      num_items: 2,
    })
    expect(
      ticketContent({ slug: 'coraline', title: 'Coraline', priceCents: 1, category: '  ' }),
    ).not.toHaveProperty('content_category')
  })

  it('el id del pedido, que abre la entrada, no sale de acá', async () => {
    expect(measure.eventId).toMatch(/^[0-9a-f]{32}$/)
    expect(measure.eventId).not.toContain(ORDER.slice(0, 8))
    expect(purchaseEventId(ORDER)).toBe(measure.eventId)
    expect(purchaseEventId(`${ORDER.slice(0, -1)}8`)).not.toBe(measure.eventId)
    const images: Array<{ src: string; referrerPolicy: string }> = []
    vi.stubGlobal(
      'Image',
      class {
        src = ''
        referrerPolicy = ''
        constructor() {
          images.push(this)
        }
      },
    )
    Object.assign(document, { cookie: 'a=1; _fbp=fb.2.1700000000000.123; _fbc=<script>' })
    const { sendPurchase } = await load()
    sendPurchase(measure, await bought())
    expect(images).toHaveLength(1)
    expect(images[0]?.referrerPolicy).toBe('no-referrer')
    expect(decodeURIComponent(images[0]?.src ?? '')).not.toContain(ORDER)
    expect(images[0]?.src).toContain('fbp=fb.2.1700000000000.123')
    expect(images[0]?.src).not.toContain('fbc=')
    // Y sin cargar el programa de Meta en esa pantalla.
    expect(scripts).toEqual([])
  })

  it('con un identificador raro o un bloqueador no pasa nada', async () => {
    const { purchaseImageUrl, sendPurchase } = await load()
    const params = await bought()
    expect(
      purchaseImageUrl({ ...measure, pixelId: 'x' }, params, { fbp: null, fbc: null }),
    ).toBeNull()
    vi.stubGlobal(
      'Image',
      class {
        constructor() {
          throw new Error('bloqueado')
        }
      },
    )
    expect(() => sendPurchase(measure, params)).not.toThrow()
  })

  it('se cuenta una sola vez, y solo donde se compró', async () => {
    const { markBuying, takeBuying } = await load()
    expect(takeBuying(ORDER, 1000)).toBe(false)
    markBuying(ORDER, 1000)
    expect(takeBuying(ORDER, 2000)).toBe(true)
    expect(takeBuying(ORDER, 3000)).toBe(false)
  })

  it('pasadas 40 horas ya no: Meta no la juntaría con la del servidor y contaría dos', async () => {
    const { markBuying, takeBuying } = await load()
    const hour = 60 * 60_000
    markBuying(ORDER, 0)
    expect(takeBuying(ORDER, 39 * hour)).toBe(true)
    markBuying(ORDER, 0)
    expect(takeBuying(ORDER, 41 * hour)).toBe(false)
  })

  it('dos compras a la vez no se pisan', async () => {
    const { markBuying, takeBuying } = await load()
    markBuying('a', 1)
    markBuying('b', 2)
    expect(takeBuying('a', 3)).toBe(true)
    expect(takeBuying('b', 4)).toBe(true)
  })

  it('con algo roto guardado, arranca de cero', async () => {
    store.set('hub-entradas-comprando', '{no es json')
    const { markBuying, takeBuying } = await load()
    expect(takeBuying(ORDER, 1)).toBe(false)
    markBuying(ORDER, 1)
    expect(takeBuying(ORDER, 2)).toBe(true)
  })
})
