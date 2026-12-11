import { describe, expect, it } from 'vitest'
import {
  AD_URL_PARAMS,
  adLabel,
  classifyTouch,
  cleanParam,
  EMPTY_TOUCH,
  hostOf,
  isBareMetaReferrer,
  isCampaignTouch,
  isDirectTouch,
  isMetaClick,
  sameTouch,
  touchFromLocation,
  type VisitTouch,
  visitTouchSchema,
} from '@/lib/ticketing/visit-source'

/**
 * De dónde vino una visita a la cartelera (Marketing › Píxel). Lo que se fija: lo que dice el link manda sobre de dónde
 * venía; `fbclid` solo no alcanza para decir «anuncio» (Meta se lo pone a todo); y nada de la persona viaja.
 */

const CARTELERA = 'https://www.hubbar.com.ar/entradas/hub'
const touch = (over: Partial<VisitTouch>): VisitTouch => ({ ...EMPTY_TOUCH, ...over })
const LANDINGS = { landingsHost: 'paginas.hubbar.com.ar' }

describe('lo que ve el navegador al entrar', () => {
  it('los parámetros del link y el sitio de donde venía, sin camino', () => {
    const t = touchFromLocation(
      `${CARTELERA}?utm_source=meta&utm_medium=paid&utm_campaign=Navidad%20cine&utm_content=Grinch%201&fbclid=IwAR123`,
      'https://l.instagram.com/?u=https%3A%2F%2Fhubbar.com.ar&e=AT0secreto',
    )
    expect(t).toEqual({
      source: 'meta',
      medium: 'paid',
      campaign: 'Navidad cine',
      content: 'Grinch 1',
      fbclid: true,
      gclid: false,
      ref: 'l.instagram.com',
      self: false,
      desde: null,
    })
  })

  it('venir de otra pantalla del bar no es «otro sitio»', () => {
    const t = touchFromLocation(`${CARTELERA}/coraline`, 'https://hubbar.com.ar/carta/hub')
    expect(t.self).toBe(true)
    expect(t.ref).toBeNull()
  })

  it('el ?desde= de una página del bar, validado', () => {
    expect(touchFromLocation(`${CARTELERA}?desde=noche-coreana`, '').desde).toBe('noche-coreana')
    expect(touchFromLocation(`${CARTELERA}?desde=<script>`, '').desde).toBeNull()
  })

  it('sin nada, es un link directo', () => {
    const t = touchFromLocation(CARTELERA, '')
    expect(isDirectTouch(t)).toBe(true)
    expect(isCampaignTouch(t)).toBe(false)
  })

  it('un parámetro larguísimo se recorta y uno vacío no cuenta', () => {
    const t = touchFromLocation(
      `${CARTELERA}?utm_campaign=${'x'.repeat(500)}&utm_content=%20%20`,
      '',
    )
    expect(t.campaign).toHaveLength(120)
    expect(t.content).toBeNull()
  })

  it('lo que la base no acepta no llega: el NUL, los controles y medio emoji', () => {
    expect(cleanParam('Navidad\u0000cine')).toBe('Navidad cine')
    expect(cleanParam('a\u0007b\u007fc')).toBe('a b c')
    expect(cleanParam('mitad \ud83c')).toBe('mitad')
    expect(cleanParam('\udfac suelto')).toBe('suelto')
    // Se corta por letra: 120 emojis enteros, ninguno por la mitad.
    const long = cleanParam('🎬'.repeat(200)) ?? ''
    expect(Array.from(long)).toHaveLength(120)
    expect(long).toBe('🎬'.repeat(120))
    expect(cleanParam('cine 🍿 y degustación')).toBe('cine 🍿 y degustación')
  })

  it('el sitio de origen: solo http(s), sin www', () => {
    expect(hostOf('https://www.google.com.ar/search?q=hub')).toBe('google.com.ar')
    expect(hostOf('android-app://com.instagram.android/')).toBeNull()
    expect(hostOf('')).toBeNull()
    expect(hostOf('no es una url')).toBeNull()
  })
})

describe('de dónde vino', () => {
  it('un anuncio de Meta con los parámetros que da la pantalla', () => {
    const params = new URLSearchParams(
      AD_URL_PARAMS.replace('{{campaign.name}}', 'Navidad').replace('{{ad.name}}', 'Grinch 1'),
    )
    const t = touchFromLocation(`${CARTELERA}?${params}&fbclid=abc`, 'https://l.instagram.com/')
    expect(classifyTouch(t)).toEqual({ channel: 'meta_ads', campaign: 'Navidad', ad: 'Grinch 1' })
  })

  it('las formas comunes de marcar un anuncio pago', () => {
    for (const [source, medium] of [
      ['facebook', 'cpc'],
      ['ig', 'paid'],
      ['Instagram', 'Paid_Social'],
      ['fb', 'ads'],
      ['meta', 'pago'],
    ]) {
      expect(classifyTouch(touch({ source, medium })).channel).toBe('meta_ads')
    }
  })

  it('fbclid solo no es un anuncio: Meta se lo pone también a las historias y a la bio', () => {
    expect(classifyTouch(touch({ fbclid: true, ref: 'l.instagram.com' })).channel).toBe('meta')
    expect(classifyTouch(touch({ fbclid: true })).channel).toBe('meta')
    // La bio de Instagram trae sus propios utm, sin «paid».
    expect(
      classifyTouch(touch({ source: 'ig', medium: 'social', content: 'link_in_bio' })),
    ).toEqual({ channel: 'meta', campaign: null, ad: 'link_in_bio' })
  })

  it('desde Instagram o Facebook sin parámetros', () => {
    for (const ref of [
      'l.instagram.com',
      'instagram.com',
      'm.facebook.com',
      'lm.facebook.com',
      'threads.net',
    ]) {
      expect(classifyTouch(touch({ ref })).channel).toBe('meta')
    }
  })

  it('las páginas del bar, por ?desde= o por venir de su sitio', () => {
    expect(classifyTouch(touch({ desde: 'noche-coreana' }), LANDINGS).channel).toBe('pages')
    expect(classifyTouch(touch({ ref: 'paginas.hubbar.com.ar' }), LANDINGS).channel).toBe('pages')
    // Sin el host configurado, ese sitio es «otro».
    expect(classifyTouch(touch({ ref: 'paginas.hubbar.com.ar' })).channel).toBe('other')
  })

  it('un anuncio que pasó por una página del bar sigue siendo el anuncio', () => {
    const t = touch({ source: 'meta', medium: 'paid', campaign: 'Navidad', desde: 'el-grinch' })
    expect(classifyTouch(t, LANDINGS)).toEqual({
      channel: 'meta_ads',
      campaign: 'Navidad',
      ad: null,
    })
  })

  it('Google, WhatsApp, la carta, otro sitio y el link pelado', () => {
    expect(classifyTouch(touch({ ref: 'google.com.ar' })).channel).toBe('google')
    expect(classifyTouch(touch({ gclid: true })).channel).toBe('google')
    expect(classifyTouch(touch({ source: 'whatsapp', campaign: 'difusion-dic' })).channel).toBe(
      'whatsapp',
    )
    expect(classifyTouch(touch({ ref: 'web.whatsapp.com' })).channel).toBe('whatsapp')
    expect(classifyTouch(touch({ self: true })).channel).toBe('site')
    expect(classifyTouch(touch({ ref: 'tiktok.com' })).channel).toBe('other')
    expect(classifyTouch(touch({ source: 'newsletter' })).channel).toBe('other')
    expect(classifyTouch(EMPTY_TOUCH).channel).toBe('direct')
  })

  it('lo que dice el link manda sobre de dónde venía', () => {
    expect(classifyTouch(touch({ source: 'whatsapp', ref: 'l.instagram.com' })).channel).toBe(
      'whatsapp',
    )
  })
})

describe('el toque como llega al servidor', () => {
  it('limpia lo raro y no frena nada', () => {
    const parsed = visitTouchSchema.parse({
      source: '  meta ',
      medium: 42,
      campaign: 'a'.repeat(300),
      fbclid: true,
      ref: 'WWW.Instagram.com',
      desde: 'NO VALE',
      extra: 'se ignora',
    })
    expect(parsed).toEqual({
      source: 'meta',
      medium: null,
      campaign: 'a'.repeat(120),
      content: null,
      fbclid: true,
      gclid: false,
      ref: 'instagram.com',
      self: false,
      desde: null,
    })
    expect(visitTouchSchema.parse({}).fbclid).toBe(false)
    expect(visitTouchSchema.parse({ ref: 'https://evil.test/<x>' }).ref).toBeNull()
  })

  it('volver desde Instagram sin nada en el link, y un clic que salió de Meta', () => {
    expect(isBareMetaReferrer(touch({ ref: 'l.instagram.com' }))).toBe(true)
    expect(isBareMetaReferrer(touch({ ref: 'l.instagram.com', fbclid: true }))).toBe(false)
    expect(isBareMetaReferrer(touch({ ref: 'google.com' }))).toBe(false)
    expect(isMetaClick(touch({ fbclid: true }))).toBe(true)
    expect(isMetaClick(touch({ source: 'Facebook', medium: 'cpc' }))).toBe(true)
    expect(isMetaClick(touch({ source: 'google' }))).toBe(false)
  })

  it('dos toques iguales son la misma visita', () => {
    const a = touch({ source: 'meta', campaign: 'x' })
    expect(sameTouch(a, { ...a })).toBe(true)
    expect(sameTouch(a, { ...a, campaign: 'y' })).toBe(false)
  })

  it('el nombre de lo que Instagram pone solo, en castellano', () => {
    expect(adLabel('link_in_bio')).toBe('Link de la bio')
    expect(adLabel('Grinch 1')).toBe('Grinch 1')
    expect(adLabel(null)).toBeNull()
  })
})
