import { describe, expect, it } from 'vitest'
import { landingSellingSchema, landingSettingsSchema } from '@/lib/landings/schemas'
import {
  buyButtonHtml,
  buyPrompt,
  buyUrl,
  landingBar,
  parseBuyBar,
  reserveWhatsappUrl,
  type SellContext,
  type SellOption,
} from '@/lib/landings/selling'

const BASE = 'https://www.hubbar.com.ar/entradas/hub'
const context: SellContext = {
  entradasBase: BASE,
  tenantName: 'HUB',
  whatsapp: '+5493516877882',
  canSell: true,
}
const option: SellOption = {
  id: '6f1c2a54-1b2c-4d5e-8f90-1a2b3c4d5e6f',
  slug: 'noche-coreana',
  title: 'Noche Coreana',
  listed: false,
  published: true,
  priceCents: 3_000_000,
  depositCents: 1_000_000,
  accent: '#c0573e',
  sale: 'open',
  dates: ['2026-12-09'],
}
const page = { slug: 'noche-coreana-diciembre', buyBar: 'buy_whatsapp' as const }
const plain = (text: string | null) => (text ?? '').replace(/\s/g, ' ')

describe('el link de compra', () => {
  it('va derecho a la entrada y dice de qué página viene', () => {
    expect(buyUrl(BASE, 'noche-coreana', 'promo-dic')).toBe(
      `${BASE}/noche-coreana/comprar?desde=promo-dic`,
    )
    expect(buyUrl(BASE, 'noche-coreana')).toBe(`${BASE}/noche-coreana/comprar`)
  })

  it('el botón listo para pegar escapa lo que haga falta', () => {
    const html = buyButtonHtml(`${BASE}/x/comprar?desde=a&b="`, '#c0573e')
    expect(html).toContain(
      'href="https://www.hubbar.com.ar/entradas/hub/x/comprar?desde=a&amp;b=&quot;"',
    )
    expect(html).toContain('>Comprar mi entrada</a>')
    expect(html).not.toContain('target=')
  })

  it('el prompt lleva el link tal cual y pide lo que más veces sale mal', () => {
    const url = buyUrl(BASE, 'noche-coreana', 'promo-dic')
    const prompt = buyPrompt({ title: 'Noche Coreana', url, whatsappUrl: null })
    expect(prompt).toContain(url)
    expect(prompt).toContain('sin acortarlo')
    expect(prompt).toContain('sin target="_blank"')
    expect(prompt).toContain('archivo HTML completo')
    expect(prompt).toContain('Si la página ya tiene un botón de WhatsApp')
    const both = buyPrompt({
      title: 'Noche Coreana',
      url,
      whatsappUrl: reserveWhatsappUrl(context, 'Noche Coreana'),
    })
    expect(both).toContain('https://wa.me/5493516877882?text=')
  })
})

describe('landingBar — lo que se puede hacer hoy', () => {
  it('a la venta: comprar y WhatsApp, con la seña', () => {
    const bar = landingBar(option, context, page)
    expect(bar.buyUrl).toBe(`${BASE}/noche-coreana/comprar?desde=noche-coreana-diciembre`)
    expect(plain(bar.detail)).toBe('Seña de $ 10.000 c/u')
    expect(decodeURIComponent(bar.whatsappUrl ?? '')).toContain(
      '¡Hola HUB! Quiero reservar para Noche Coreana.',
    )
  })

  it('solo «Comprar» no lleva WhatsApp, aunque el bar lo tenga', () => {
    expect(landingBar(option, context, { ...page, buyBar: 'buy' }).whatsappUrl).toBeNull()
  })

  it('agotado: no manda a nadie a una pantalla donde no hay nada para comprar', () => {
    const bar = landingBar({ ...option, sale: 'sold_out' }, context, page)
    expect(bar.buyUrl).toBeNull()
    expect(bar.detail).toBe('Entradas agotadas')
    expect(bar.whatsappUrl).not.toBeNull()
  })

  it('apagado, sin fechas o sin Mercado Pago: sin comprar', () => {
    expect(landingBar({ ...option, published: false }, context, page).buyUrl).toBeNull()
    expect(landingBar({ ...option, sale: 'none' }, context, page).buyUrl).toBeNull()
    expect(landingBar(option, { ...context, canSell: false }, page).buyUrl).toBeNull()
  })

  it('sin seña, el precio', () => {
    expect(plain(landingBar({ ...option, depositCents: 0 }, context, page).detail)).toBe(
      '$ 30.000 c/u',
    )
  })
})

describe('los bordes', () => {
  it('sin nada enlazado no hay barra', () => {
    expect(
      landingSellingSchema.parse({ id: option.id, experience_id: null, buy_bar: 'buy' }),
    ).toEqual({ id: option.id, experience_id: null, buy_bar: 'off' })
    expect(
      landingSellingSchema.parse({ id: option.id, experience_id: option.id, buy_bar: 'buy' }),
    ).toMatchObject({ buy_bar: 'buy' })
    expect(
      landingSellingSchema.safeParse({ id: option.id, experience_id: option.id, buy_bar: 'x' })
        .success,
    ).toBe(false)
  })

  it('guardar los ajustes desde una pantalla sin píxel no lo toca', () => {
    const base = { id: option.id, title: 'Promo', slug: 'promo', indexable: false }
    expect(landingSettingsSchema.parse(base).meta_pixel).toBeUndefined()
    expect(landingSettingsSchema.parse({ ...base, meta_pixel: false }).meta_pixel).toBe(false)
  })

  it('una barra desconocida es ninguna', () => {
    expect(parseBuyBar('buy_whatsapp')).toBe('buy_whatsapp')
    expect(parseBuyBar('otra')).toBe('off')
    expect(parseBuyBar(null)).toBe('off')
  })
})
