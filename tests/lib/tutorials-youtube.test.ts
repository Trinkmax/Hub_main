import { describe, expect, it } from 'vitest'
import {
  canonicalVideoUrl,
  PLAYER_ORIGIN,
  parseVideoLink,
  playerUrl,
  sameVideo,
  thumbnailUrl,
  videoEnded,
} from '@/lib/tutorials/youtube'

/**
 * El link de un tutorial, como lo pega quien subió el video: con la app, con la barra de direcciones, desde YouTube Studio o
 * adentro de un mensaje. Lo que no es de YouTube no entra.
 */

const ID = 'dQw4w9WgXcQ'
const normal = { id: ID, vertical: false }
const short = { id: ID, vertical: true }

describe('parseVideoLink', () => {
  it.each([
    ['la barra de direcciones', `https://www.youtube.com/watch?v=${ID}`],
    ['con el minuto en que se dejó de mirar', `https://www.youtube.com/watch?v=${ID}&t=132s`],
    [
      'con el video en otro lugar de la URL',
      `https://www.youtube.com/watch?app=desktop&v=${ID}&ab_channel=x`,
    ],
    ['en una lista', `https://www.youtube.com/watch?v=${ID}&list=PL123&index=2`],
    ['el de «Compartir»', `https://youtu.be/${ID}?si=AbCdEf123`],
    ['el de «Compartir» con el minuto', `https://youtu.be/${ID}?t=95`],
    ['el celular', `https://m.youtube.com/watch?v=${ID}`],
    ['sin https', `youtu.be/${ID}`],
    ['un vivo', `https://www.youtube.com/live/${ID}?feature=share`],
    ['el de insertar', `https://www.youtube.com/embed/${ID}?start=30`],
    ['el de insertar sin cookies', `https://www.youtube-nocookie.com/embed/${ID}`],
    ['YouTube Studio, recién subido', `https://studio.youtube.com/video/${ID}/edit`],
    ['YouTube Studio sin nada más', `https://studio.youtube.com/video/${ID}`],
    ['con espacios alrededor', `   https://youtu.be/${ID}  `],
    ['adentro de un mensaje', `Mirá este: https://youtu.be/${ID}?si=x cuando puedas`],
    ['al final de una oración', `Está acá (https://youtu.be/${ID}).`],
  ])('%s', (_name, link) => {
    expect(parseVideoLink(link)).toEqual(normal)
  })

  it('un Short es parado', () => {
    expect(parseVideoLink(`https://www.youtube.com/shorts/${ID}?feature=share`)).toEqual(short)
    expect(parseVideoLink(`https://youtube.com/shorts/${ID}`)).toEqual(short)
  })

  it.each([
    '',
    '   ',
    'hola',
    ID,
    'https://vimeo.com/76979871',
    'https://www.youtube.com/@hubbar',
    'https://www.youtube.com/playlist?list=PL123',
    'https://www.youtube.com/watch?v=corto',
    `https://youtube.com.evil.test/watch?v=${ID}`,
    `https://studio.youtube.com.evil.test/video/${ID}/edit`,
    `https://evil.test/?u=youtu.be/${ID}`,
    `javascript:alert('https-youtu.be/${ID}')`,
    `ftp://youtu.be/${ID}`,
  ])('no es un video: %j', (link) => {
    expect(parseVideoLink(link)).toBeNull()
  })

  it('nada tampoco', () => {
    expect(parseVideoLink(null)).toBeNull()
    expect(parseVideoLink(undefined)).toBeNull()
  })
})

describe('lo que se guarda', () => {
  it('el número del video va al final: la base lo mira para saber si es otro', () => {
    for (const video of [normal, short]) expect(canonicalVideoUrl(video).slice(-11)).toBe(ID)
  })

  it('un Short sigue siéndolo si es el mismo video; otro video, no', () => {
    const before = `https://www.youtube.com/shorts/${ID}`
    expect(canonicalVideoUrl(normal, before)).toBe(before)
    expect(canonicalVideoUrl({ id: 'aaaaaaaaaaa', vertical: false }, before)).toBe(
      'https://www.youtube.com/watch?v=aaaaaaaaaaa',
    )
    expect(sameVideo(before, `https://youtu.be/${ID}`)).toBe(true)
    expect(sameVideo(before, 'https://youtu.be/aaaaaaaaaaa')).toBe(false)
    expect(sameVideo('x', 'x')).toBe(false)
  })

  it('el mismo video pegado de cualquier forma queda escrito igual', () => {
    const links = [
      `https://youtu.be/${ID}?t=95`,
      `https://www.youtube.com/watch?v=${ID}&t=132s`,
      `https://studio.youtube.com/video/${ID}/edit`,
    ]
    const saved = links.map((link) => canonicalVideoUrl(parseVideoLink(link) ?? short))
    // La base mira si el link cambió para volver a dejarlo pendiente: no puede cambiar por cómo se lo pegó.
    expect(new Set(saved)).toEqual(new Set([`https://www.youtube.com/watch?v=${ID}`]))
  })

  it('ida y vuelta, también un Short', () => {
    for (const video of [normal, short]) {
      expect(parseVideoLink(canonicalVideoUrl(video))).toEqual(video)
    }
  })

  it('cumple lo que pide la base: https y hasta 300 letras', () => {
    expect(canonicalVideoUrl(short)).toMatch(/^https:\/\//)
    expect(canonicalVideoUrl(short).length).toBeLessThan(300)
  })
})

describe('el reproductor', () => {
  it('sin cookies de seguimiento, en la misma pantalla y avisando cómo va', () => {
    const url = new URL(playerUrl(ID, 'https://www.hubbar.com.ar'))
    expect(url.origin).toBe(PLAYER_ORIGIN)
    expect(url.pathname).toBe(`/embed/${ID}`)
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      autoplay: '1',
      playsinline: '1',
      rel: '0',
      enablejsapi: '1',
      origin: 'https://www.hubbar.com.ar',
    })
  })

  it('la miniatura que está siempre', () => {
    expect(thumbnailUrl(ID)).toBe(`https://i.ytimg.com/vi/${ID}/hqdefault.jpg`)
  })

  it('entiende «terminó», de las dos formas en que lo dice', () => {
    expect(videoEnded(JSON.stringify({ event: 'onStateChange', info: 0, id: 'tutorial' }))).toBe(
      true,
    )
    expect(
      videoEnded(
        JSON.stringify({ event: 'infoDelivery', info: { playerState: 0, currentTime: 61.2 } }),
      ),
    ).toBe(true)
    expect(videoEnded({ event: 'onStateChange', info: 0 })).toBe(true)
  })

  it.each([
    JSON.stringify({ event: 'onStateChange', info: 1 }),
    JSON.stringify({ event: 'onStateChange', info: 2 }),
    JSON.stringify({ event: 'infoDelivery', info: { playerState: 1 } }),
    JSON.stringify({ event: 'infoDelivery', info: { currentTime: 0 } }),
    JSON.stringify({ event: 'infoDelivery', info: null }),
    JSON.stringify({ event: 'onReady', info: null }),
    JSON.stringify(0),
    'no es json',
    '',
    null,
    undefined,
    42,
  ])('y nada más es «terminó»: %j', (message) => {
    expect(videoEnded(message)).toBe(false)
  })
})
