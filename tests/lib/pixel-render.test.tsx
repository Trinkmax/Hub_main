// @vitest-environment node
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { buildMosaic, type ChannelRow } from '@/lib/ticketing/visit-report-view'

/**
 * Marketing › Píxel en el primer dibujo del servidor: los orígenes sin palabras sueltas, el aviso de los parámetros solo
 * cuando hace falta, y el mosaico con su descripción para quien no lo ve.
 */

vi.mock('next/image', () => ({
  default: ({ src, alt }: { src: string; alt: string }) => createElement('img', { src, alt }),
}))

const { ChannelList } = await import('@/app/(manager)/[tenantSlug]/pixel/_components/channel-list')
const { PixelMosaic } = await import('@/app/(manager)/[tenantSlug]/pixel/_components/pixel-mosaic')

const text = (html: string) =>
  html
    .replace(/<!-- -->/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, ' ')

const ROW: ChannelRow = {
  channel: 'meta',
  label: 'Instagram y Facebook',
  hint: 'Una historia, la bio, una publicación o un anuncio sin parámetros.',
  visits: 0,
  orders: 2,
  tickets: 4,
  valueCents: 18_000_000,
  share: 0,
  sharePct: null,
  per100: null,
  details: [],
}

describe('De dónde vienen', () => {
  it('compras de una visita de antes del período: sin «de cada 100» suelto', () => {
    const t = text(
      renderToString(
        createElement(ChannelList, { rows: [ROW], adsTagged: false, metaUntagged: 0 }),
      ),
    )
    expect(t).toContain('2 compras')
    expect(t).toContain('$ 180.000')
    expect(t).not.toContain('de cada 100 ·')
    expect(t).not.toMatch(/\s de cada 100/)
  })

  it('sin anuncios con parámetros, el aviso abierto con cuántas visitas están mezcladas; con anuncios, plegado', () => {
    const open = text(
      renderToString(
        createElement(ChannelList, {
          rows: [{ ...ROW, visits: 300, sharePct: '100', share: 1, per100: '0,7' }],
          adsTagged: false,
          metaUntagged: 300,
        }),
      ),
    )
    expect(open).toContain('¿Cuánto traen los anuncios?')
    expect(open).toContain(
      'Las 300 visitas de «Instagram y Facebook» mezclan anuncios y publicaciones.',
    )
    expect(open).toContain('utm_source=meta&amp;utm_medium=paid')
    const folded = text(
      renderToString(createElement(ChannelList, { rows: [ROW], adsTagged: true, metaUntagged: 0 })),
    )
    expect(folded).toContain('Los parámetros para un anuncio nuevo')
    expect(folded).not.toContain('¿Cuánto traen los anuncios?')
  })
})

describe('el mosaico', () => {
  it('dice lo que muestra, para quien no lo ve', () => {
    const html = renderToString(
      createElement(PixelMosaic, {
        mosaic: buildMosaic({ visits: 10, content: 6, checkout: 3, orders: 1 }),
      }),
    )
    expect(html).toContain('Cada cuadradito es una visita')
    expect(html).toContain(
      'aria-label="Las visitas, según hasta dónde llegaron. compraron: 1, empezaron a comprar: 2, miraron una función: 3, solo la cartelera: 4."',
    )
    expect(html.match(/rounded-\[3px\]/g)).toHaveLength(10)
  })
})
