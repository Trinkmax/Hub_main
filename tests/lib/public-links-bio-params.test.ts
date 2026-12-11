import { describe, expect, it } from 'vitest'
import { bioLinkUrl } from '@/lib/public-links/bio-params'

/**
 * Los botones del link de la bio que van a la cartelera dicen de dónde vienen (Marketing › Píxel). Lo que se fija: llevan
 * los parámetros con que llegó la persona o, sin ninguno, los del link de la bio; los de otros sitios y los que ya traen
 * parámetros no se tocan.
 */

const APP = 'https://www.hubbar.com.ar'
const CARTELERA = 'https://www.hubbar.com.ar/entradas/hub'

describe('bioLinkUrl', () => {
  it('sin parámetros, la cartelera dice que viene del link de la bio', () => {
    const url = new URL(bioLinkUrl(CARTELERA, { appUrl: APP, incoming: {} }))
    expect(Object.fromEntries(url.searchParams)).toEqual({
      utm_source: 'ig',
      utm_medium: 'social',
      utm_content: 'link_in_bio',
    })
  })

  it('con los de Instagram (o los de un anuncio), pasan esos', () => {
    const url = new URL(
      bioLinkUrl('https://hubbar.com.ar/entradas/hub', {
        appUrl: APP,
        incoming: {
          utm_source: 'meta',
          utm_medium: 'paid',
          utm_campaign: 'Navidad',
          fbclid: 'IwAR1',
          otro: 'x',
        },
      }),
    )
    expect(Object.fromEntries(url.searchParams)).toEqual({
      utm_source: 'meta',
      utm_medium: 'paid',
      utm_campaign: 'Navidad',
      fbclid: 'IwAR1',
    })
  })

  it('otro sitio, otra pantalla del bar o un link que ya dice de dónde viene: igual que antes', () => {
    for (const url of [
      'https://pedix.app/hub-bar-coffee',
      'https://api.whatsapp.com/send/?phone=5493516877882',
      'https://hubbar.com.ar/carta/hub?club=1',
      `${CARTELERA}?utm_source=bio-propia`,
      'no es un link',
    ]) {
      expect(bioLinkUrl(url, { appUrl: APP, incoming: { utm_source: 'ig' } })).toBe(url)
    }
  })

  it('un parámetro larguísimo no pasa', () => {
    const url = new URL(
      bioLinkUrl(CARTELERA, { appUrl: APP, incoming: { utm_source: 'x'.repeat(400) } }),
    )
    expect(url.searchParams.get('utm_source')).toBe('ig')
  })
})
