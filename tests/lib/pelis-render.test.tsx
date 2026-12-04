// @vitest-environment node
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { ManagerExtra } from '@/lib/commissions/event-extra'
import type { LandingSelling } from '@/lib/landings/sell-queries'
import type { CapacityFunction, PublicExperiencePage } from '@/lib/ticketing/queries'

/**
 * Las pantallas de la reunión con Nacho Badra (02/12/2026) en el primer dibujo del servidor: la compra directa, «Vender» de una
 * página, el píxel, la pauta de cada función y el extra explicado.
 */

vi.mock('next/navigation', () => ({
  usePathname: () => '/hub/entradas',
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('next/image', () => ({
  default: ({ src, alt }: { src: string; alt: string }) => createElement('img', { src, alt }),
}))
vi.mock('@/lib/ticketing/actions', () => ({
  setFunctionCapacity: vi.fn(),
  setFunctionSales: vi.fn(),
  setFunctionShowLeft: vi.fn(),
}))
vi.mock('@/lib/ticketing/checkout-actions', () => ({ startCheckout: vi.fn() }))
vi.mock('@/lib/ticketing/meta-pixel-actions', () => ({
  saveMetaPixel: vi.fn(),
  removeMetaPixel: vi.fn(),
}))
vi.mock('@/lib/commissions/event-extra-actions', () => ({ setEventAdvertised: vi.fn() }))
vi.mock('@/lib/landings/actions', () => ({ saveLandingSelling: vi.fn() }))

const { BuyView } = await import('@/app/entradas/[tenantSlug]/[slug]/comprar/_components/buy-view')
const { SellingPanel } = await import(
  '@/app/(manager)/[tenantSlug]/paginas/[pageId]/_components/selling-panel'
)
const { MetaPixelCard } = await import(
  '@/app/(manager)/[tenantSlug]/entradas/_components/meta-pixel-card'
)
const { CapacityList } = await import(
  '@/app/(manager)/[tenantSlug]/ventas-online/funciones/_components/capacity-list'
)
const { ExtraFunctions } = await import('@/components/commissions/extra-functions')

const text = (html: string) =>
  html
    .replace(/<!-- -->/g, '')
    .replace(/<style[\s\S]*?<\/style>/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')

const PAGE: PublicExperiencePage = {
  venue: {
    tenantId: 't1',
    tenantSlug: 'hub',
    tenantName: 'HUB',
    logoUrl: null,
    headline: null,
    intro: null,
    address: 'Fragueiro 2000',
    whatsapp: '+5493516877882',
    transfer: null,
    canSell: true,
    holdMinutes: 15,
    pixelId: null,
  },
  experience: {
    id: 'x1',
    slug: 'merienda-y-arte',
    title: 'Merienda y arte',
    series: null,
    tagline: 'Pintás tu taza y merendás.',
    synopsis: null,
    scheduleNote: 'De 17 a 20',
    posterUrl: null,
    heroUrl: null,
    cardUrl: null,
    videoUrl: null,
    accent: '#8a5a3c',
    steps: [],
    stepsNote: null,
    gallery: [],
    priceCents: 3_000_000,
    depositCents: 1_000_000,
    cashPriceCents: null,
    allowFullPayment: false,
    minPartySize: 1,
    maxPartySize: 10,
    priceNote: 'Incluye materiales.',
    terms: 'La seña no se devuelve.',
    listed: false,
    functions: [
      {
        eventId: 'e1',
        date: '2026-12-12',
        time: '17:00',
        capacity: 30,
        left: 12,
        state: 'available',
        branch: null,
      },
    ],
  },
  others: [],
  branches: [],
  today: '2026-12-04',
  preview: false,
}

describe('la compra directa', () => {
  const render = (page: PublicExperiencePage, backHref: string | null = null) =>
    renderToString(createElement(BuyView, { page, fecha: null, sucursal: null, backHref }))

  it('la entrada con su fecha, su precio y sus condiciones; nada de película ni de WhatsApp', () => {
    const html = render(PAGE, 'https://paginas.hubbar.com.ar/merienda-y-arte')
    const t = text(html)
    expect(t).toContain('Merienda y arte')
    expect(t).toContain('¿Qué día?')
    expect(t).toContain('¿Cuántos van?')
    expect(t).toContain('La seña no se devuelve.')
    expect(t).toContain('De 17 a 20')
    expect(t).not.toMatch(/pel[ií]cula|noche/i)
    expect(t).not.toContain('Consultas')
    // Vuelve a la página de la que vino, y la marca no lo saca de la compra.
    expect(html).toContain('href="https://paginas.hubbar.com.ar/merienda-y-arte"')
    expect(html).not.toContain('href="/entradas/hub"')
  })

  it('a la noche pregunta por la noche', () => {
    const [fn] = PAGE.experience.functions
    const page = {
      ...PAGE,
      experience: { ...PAGE.experience, functions: fn ? [{ ...fn, time: '21:00' }] : [] },
    }
    expect(text(render(page))).toContain('¿Qué noche?')
  })

  it('agotado: avisa y no lo manda a ver películas', () => {
    const [fn] = PAGE.experience.functions
    const page = {
      ...PAGE,
      experience: {
        ...PAGE.experience,
        functions: fn ? [{ ...fn, left: 0, state: 'sold_out' as const }] : [],
      },
    }
    const t = text(render(page))
    expect(t).toContain('Se agotaron todas las fechas.')
    expect(t).not.toContain('Ver otras películas')
  })
})

const SELLING: LandingSelling = {
  hasPixel: false,
  context: {
    entradasBase: 'https://www.hubbar.com.ar/entradas/hub',
    tenantName: 'HUB',
    whatsapp: '+5493516877882',
    canSell: true,
  },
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
      dates: ['2026-12-09', '2026-12-16'],
    },
  ],
}

describe('Páginas › Vender', () => {
  const render = (props: Partial<Parameters<typeof SellingPanel>[0]> = {}) =>
    renderToString(
      createElement(SellingPanel, {
        tenantSlug: 'hub',
        page: { id: 'p1', slug: 'coreana-dic', published: true },
        selling: SELLING,
        sales: { orders: 12, people: 34, paidCents: 34_000_000 },
        value: { experienceId: 'x1', buyBar: 'off' },
        onChange: vi.fn(),
        canEditSales: true,
        ...props,
      }),
    )

  it('cómo está a la venta, el botón, el prompt y lo que vendió', () => {
    const t = text(render())
    expect(t).toMatch(/A la venta, \$.30\.000 por persona con seña de \$.10\.000/)
    expect(t).toContain('Barra con «Comprar» y «WhatsApp»')
    expect(t).toContain('Copiar prompt')
    expect(t).toContain('hubbar.com.ar/entradas/hub/noche-coreana/comprar?desde=coreana-dic')
    expect(t).toMatch(/12 compras · 34 personas · \$.340\.000 cobrados online/)
  })

  it('apagado en Entradas: el botón no va a andar, y lo dice', () => {
    const [option] = SELLING.options
    const t = text(
      render({ selling: { ...SELLING, options: option ? [{ ...option, published: false }] : [] } }),
    )
    expect(t).toContain('Está apagado en Entradas')
  })

  it('quien no ve las ventas no ve la plata ni el camino a Entradas', () => {
    const html = render({ sales: null, canEditSales: false })
    expect(text(html)).not.toContain('Vendido desde esta página')
    expect(html).not.toContain('href="/hub/entradas/x1"')
  })

  it('sin nada cargado explica por dónde se empieza', () => {
    const t = text(
      render({
        selling: { ...SELLING, options: [] },
        value: { experienceId: null, buyBar: 'off' },
      }),
    )
    expect(t).toContain('Primero cargá el evento en Entradas')
  })
})

describe('Píxel de Meta', () => {
  const render = (pixel: Partial<Parameters<typeof MetaPixelCard>[0]['pixel']>) =>
    text(
      renderToString(
        createElement(MetaPixelCard, {
          tenantSlug: 'hub',
          pixel: {
            meta_pixel_id: null,
            meta_capi_connected_at: null,
            meta_capi_ok_at: null,
            meta_capi_error: null,
            ...pixel,
          },
        }),
      ),
    )

  it('sin cargar: el formulario y de dónde sale cada cosa', () => {
    const t = render({})
    expect(t).toContain('Identificador del píxel')
    expect(t).toContain('Administrador de eventos')
    expect(t).toContain('Generar token de acceso')
    expect(t).toContain('nunca el nombre ni el teléfono')
  })

  it('puesto, con el servidor andando, sin token o con un rechazo', () => {
    const id = { meta_pixel_id: '1234567890123456' }
    expect(render({ ...id, meta_capi_connected_at: '2026-12-04T10:00:00Z' })).toContain(
      'Cuenta cada compra',
    )
    expect(render(id)).toContain('sumale el token')
    expect(
      render({
        ...id,
        meta_capi_connected_at: '2026-12-04T10:00:00Z',
        meta_capi_error: 'El token venció o no es válido. Generá uno nuevo.',
      }),
    ).toContain('Meta rechazó el último aviso de compra: El token venció')
  })
})

const FN: CapacityFunction = {
  eventId: 'e1',
  date: '2026-12-13',
  time: '21:00',
  capacity: 54,
  reserved: 54,
  paying: 0,
  left: 0,
  slug: 'coraline',
  title: 'Coraline',
  accent: '#2f4f7f',
  published: true,
  paused: false,
  showLeft: false,
  branchId: null,
}
const EXTRA = {
  eventId: 'e1',
  ruled: true,
  capacity: 54,
  minParty: 2,
  sold: 54,
  direct: 41,
  isFull: true,
  advertised: true,
  requiresAds: true,
  maxDirectPct: 65,
  bonusPerGuestCents: 20_000,
  applies: false,
  reason: 'direct' as const,
  onlineManagerIds: [],
}

describe('Funciones y cupos con la pauta', () => {
  const render = (fn: CapacityFunction, canAdvertise: boolean) =>
    renderToString(
      createElement(CapacityList, {
        tenantSlug: 'hub',
        result: { ok: true, functions: [fn] },
        film: null,
        canAdvertise,
      }),
    )

  it('quien carga la pauta tiene su interruptor; quien cobra el extra ve cómo viene', () => {
    const owner = render({ ...FN, extra: EXTRA }, true)
    expect(owner).toContain('aria-label="Pauta de Coraline, Dom 13 dic · 21:00: sí"')
    expect(text(owner)).toContain('No hay extra: el 75 % compró solo')
    const host = render({ ...FN, extra: EXTRA }, false)
    expect(host).not.toContain('Pauta de Coraline')
    expect(text(host)).toContain('No hay extra: el 75 % compró solo')
  })

  it('un bar sin esas condiciones no ve nada nuevo', () => {
    const html = render(FN, true)
    expect(html).not.toContain('Pauta de')
    expect(text(html)).not.toContain('extra')
  })

  it('mirando una sucursal sin funciones, dice que ahí no hay', () => {
    const html = renderToString(
      createElement(CapacityList, {
        tenantSlug: 'hub',
        result: { ok: true, functions: [] },
        elsewhere: [{ branchId: 'b1', count: 12 }],
        film: null,
      }),
    )
    expect(text(html)).toContain('Acá no hay funciones')
  })
})

describe('el extra de cada función', () => {
  const row = (partial: Partial<ManagerExtra>): ManagerExtra => ({
    ...EXTRA,
    title: 'Coraline',
    date: '2026-12-06',
    time: '21:00',
    branchId: null,
    past: true,
    guests: 13,
    bonusCents: 0,
    potentialCents: 260_000,
    paid: false,
    ...partial,
  })
  const render = (functions: ManagerExtra[], canAdvertise: boolean) =>
    text(
      renderToString(
        createElement(ExtraFunctions, { tenantSlug: 'hub', functions, rule: null, canAdvertise }),
      ),
    )

  it('las tres condiciones con su resultado, iguales para quien cobra y para quien paga', () => {
    const t = render([row({})], false)
    expect(t).toContain('Extra por función llena')
    expect(t).toContain('Se cumple: Tuvo pauta')
    expect(t).toContain('No se cumple: Compró sola el 75 % (tiene que ser menos del 65 %)')
    expect(t).toContain('Se cumple: Se llenó (54 de 54)')
    expect(t).toContain('Sin extra')
    expect(t).not.toContain('¿Tuvo pauta?')
    expect(render([row({})], true)).toContain('¿Tuvo pauta?')
  })

  it('una que viene y se puede llenar dice cuánto suma', () => {
    const t = render(
      [row({ past: false, reason: 'not_full', isFull: false, sold: 30, direct: 6 })],
      false,
    )
    expect(t).toMatch(/Si se llena, \+\$.2\.600/)
  })

  it('sin funciones con condiciones no aparece nada', () => {
    expect(render([], true)).toBe('')
  })
})
