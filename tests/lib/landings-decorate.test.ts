import { describe, expect, it } from 'vitest'
import {
  barScript,
  decorateLanding,
  hasOwnPixel,
  inkOn,
  type LandingBar,
  type LandingExtras,
  pixelScript,
  sourceScript,
} from '@/lib/landings/decorate'

/**
 * Lo que se le agrega a una página de marketing al servirla. Es HTML ajeno: lo que se fija es que sin nada pedido salga byte a
 * byte como lo subieron, que los bloques caigan en su lugar aunque el documento esté mal escrito, y que ningún texto cargado
 * por el bar pueda romper la página ni ejecutar nada.
 */

const NONE: LandingExtras = { pixel: null, bar: null, pageSlug: null }
const BAR: LandingBar = {
  title: 'Noche Coreana',
  detail: 'Seña de $ 10.000 por persona',
  buyUrl: 'https://hubbar.com.ar/entradas/hub/noche-coreana/comprar?desde=noche-coreana',
  whatsappUrl: 'https://wa.me/5493516877882?text=Hola',
  accent: '#c0573e',
}
const PAGE = '<!doctype html><html><head><title>Hola</title></head><body><p>Hola</p></body></html>'

describe('decorateLanding', () => {
  it('sin nada que agregar sale exactamente como la subieron', () => {
    for (const html of [PAGE, '', '<p>suelto</p>', `${PAGE}\n\n<!-- fin -->`]) {
      expect(decorateLanding(html, NONE)).toBe(html)
      expect(decorateLanding(html, { ...NONE, pageSlug: 'promo' })).toBe(html)
    }
  })

  it('el píxel va adentro del <head> y la barra al final del <body>, sin tocar el resto', () => {
    const out = decorateLanding(PAGE, {
      pixel: { id: '1234567890123456', content: null },
      bar: BAR,
      pageSlug: 'noche-coreana',
    })
    expect(out.indexOf("fbq('init','1234567890123456')")).toBeLessThan(out.indexOf('</head>'))
    expect(out.indexOf('hub-compra')).toBeGreaterThan(out.indexOf('<p>Hola</p>'))
    expect(out.indexOf('hub-compra')).toBeLessThan(out.lastIndexOf('</body>'))
    // Sacando lo agregado queda lo de ellos, igual.
    expect(out.replace(/<script>[\s\S]*?<\/script>/g, '')).toBe(PAGE)
  })

  it('el doctype sigue primero: si no, la página cambiaría de aspecto', () => {
    const loose = '<!DOCTYPE html>\n<p>Sin head ni body</p>'
    const out = decorateLanding(loose, {
      ...NONE,
      pixel: { id: '1234567890123456', content: null },
      bar: BAR,
    })
    expect(out.startsWith('<!DOCTYPE html><script>')).toBe(true)
    expect(out.trimEnd().endsWith('</script>')).toBe(true)
  })

  it('no se confunde con etiquetas adentro de un comentario, un script o un estilo', () => {
    const tricky = [
      '<html><head><!-- acá iba </head> -->',
      "<script>var s='</head><body>'</script>",
      '</head><body><script>document.write("</body>")</script><p>Fin</p></body></html>',
    ].join('')
    const out = decorateLanding(tricky, {
      ...NONE,
      pixel: { id: '1234567890123456', content: null },
      bar: BAR,
    })
    const head = out.indexOf("fbq('init'")
    expect(head).toBeGreaterThan(out.indexOf("var s='"))
    expect(head).toBeLessThan(out.indexOf('</head><body><script>document.write'))
    expect(out.indexOf('hub-compra')).toBeGreaterThan(out.indexOf('<p>Fin</p>'))
  })

  it('con un </body> de más, la barra va en el último', () => {
    const out = decorateLanding('<body><p>a</p></body><p>b</p></body>', { ...NONE, bar: BAR })
    expect(out.indexOf('hub-compra')).toBeGreaterThan(out.indexOf('<p>b</p>'))
  })

  it('si la página ya trae su píxel no se suma otro: contaría dos veces', () => {
    const own = PAGE.replace('</head>', "<script>fbq('init','999')</script></head>")
    expect(hasOwnPixel(own)).toBe(true)
    expect(
      decorateLanding(own, { ...NONE, pixel: { id: '1234567890123456', content: null } }),
    ).toBe(own)
    expect(hasOwnPixel(PAGE)).toBe(false)
  })

  it('marca de qué página salen los links a las entradas, solo si hay alguno', () => {
    const selling = PAGE.replace('<p>Hola</p>', '<a href="/entradas/hub/shrek">Comprar</a>')
    expect(decorateLanding(selling, { ...NONE, pageSlug: 'promo' })).toContain('var s="promo"')
    expect(decorateLanding(PAGE, { ...NONE, pageSlug: 'promo' })).toBe(PAGE)
  })

  it('sin compra ni WhatsApp no hay barra', () => {
    expect(
      decorateLanding(PAGE, { ...NONE, bar: { ...BAR, buyUrl: null, whatsappUrl: null } }),
    ).toBe(PAGE)
  })
})

describe('los textos del bar no pueden romper nada', () => {
  const EVIL = `</script><img src=x onerror=alert(1)> "comillas" 'simples' & ${String.fromCharCode(0x2028)}`

  it('un título con </script> no cierra el bloque', () => {
    const script = barScript({ ...BAR, title: EVIL, detail: EVIL })
    expect(script.match(/<\/script>/g)).toHaveLength(1)
    expect(script).not.toContain('<img')
    expect(script).not.toContain(String.fromCharCode(0x2028))
    // Y sigue siendo el mismo texto para quien lo lee.
    const data = /var d=(\{.*?\});var go=/s.exec(script)?.[1] ?? '{}'
    expect(JSON.parse(data)).toMatchObject({ title: EVIL, detail: EVIL })
  })

  it('tampoco en el píxel ni en la marca de la página', () => {
    const pixel = pixelScript({
      id: '1234567890123456',
      content: { id: 'x', name: EVIL, value: 30_000 },
    })
    expect(pixel.match(/<\/script>/g)).toHaveLength(1)
    expect(sourceScript(EVIL).match(/<\/script>/g)).toHaveLength(1)
  })

  it('un identificador de píxel que no es un número no se escribe', () => {
    expect(pixelScript({ id: "1');alert(1)//", content: null })).toBe('')
  })

  it('un color raro cae en el de siempre', () => {
    expect(barScript({ ...BAR, accent: 'red;}' })).toContain('"accent":"#c0573e"')
  })

  it('los bloques son JavaScript que se puede leer', () => {
    for (const block of [
      barScript(BAR),
      barScript({ ...BAR, title: EVIL }, true),
      sourceScript('promo'),
      pixelScript({ id: '1234567890123456', content: { id: 'x', name: EVIL, value: 1 } }),
    ]) {
      const code = block.replace(/^<script>/, '').replace(/<\/script>$/, '')
      // new Function compila sin ejecutar: un error de sintaxis tira.
      expect(() => new Function(code)).not.toThrow()
    }
  })
})

describe('inkOn', () => {
  it('elige la tinta que se lee arriba del color del evento', () => {
    expect(inkOn('#1f5f4a')).toBe('#ffffff')
    expect(inkOn('#c0573e')).toBe('#ffffff')
    expect(inkOn('#f4d35e')).toBe('#1c1b19')
    expect(inkOn('#ffffff')).toBe('#1c1b19')
    expect(inkOn('nada')).toBe('#ffffff')
  })
})

describe('de qué página salió la compra', () => {
  /** Corre el script como lo corre el navegador y toca un link. */
  const click = (page: string, href: string) => {
    const code = /<script>([\s\S]*)<\/script>/.exec(sourceScript(page))?.[1] ?? ''
    let listener: (event: unknown) => void = () => {}
    const run = new Function('document', 'location', 'URL', code)
    run(
      { addEventListener: (_: string, fn: typeof listener) => (listener = fn) },
      { href: 'https://paginas.bar.test/noche' },
      URL,
    )
    const link = { href }
    listener({ target: { closest: () => link } })
    return link.href
  }
  const BUY = 'https://bar.test/entradas/bar/noche/comprar'

  it('se le suma a un link a las entradas que no lo trae', () => {
    expect(click('noche-dic', BUY)).toBe(`${BUY}?desde=noche-dic`)
    expect(click('noche-dic', `${BUY}?fecha=2026-12-09`)).toBe(
      `${BUY}?fecha=2026-12-09&desde=noche-dic`,
    )
  })

  it('en una página duplicada manda la que se está viendo, no la que quedó pegada en el botón', () => {
    expect(click('noche-enero', `${BUY}?desde=noche-dic`)).toBe(`${BUY}?desde=noche-enero`)
  })

  it('los demás links no se tocan', () => {
    for (const href of ['https://wa.me/549351', 'https://bar.test/carta/bar', 'mailto:a@b.test']) {
      expect(click('noche', href)).toBe(href)
    }
  })
})

describe('el anuncio que trajo a la persona llega a la compra (Marketing › Píxel)', () => {
  const BUY = 'https://bar.test/entradas/bar/noche/comprar'
  const AD =
    'utm_source=meta&utm_medium=paid&utm_campaign=Navidad&utm_content=Grinch+1&fbclid=IwAR1'

  /** Corre un script de la página como lo corre el navegador, con la página abierta desde `pageUrl`. */
  const clickFrom = (pageUrl: string, href: string) => {
    const code = /<script>([\s\S]*)<\/script>/.exec(sourceScript('noche'))?.[1] ?? ''
    let listener: (event: unknown) => void = () => {}
    new Function('document', 'location', 'URL', code)(
      { addEventListener: (_: string, fn: typeof listener) => (listener = fn) },
      { href: pageUrl },
      URL,
    )
    const link = { href }
    listener({ target: { closest: () => link } })
    return new URL(link.href)
  }

  it('los parámetros del link de la página pasan al de la cartelera', () => {
    const url = clickFrom(`https://paginas.bar.test/noche?${AD}`, BUY)
    expect(Object.fromEntries(url.searchParams)).toEqual({
      desde: 'noche',
      utm_source: 'meta',
      utm_medium: 'paid',
      utm_campaign: 'Navidad',
      utm_content: 'Grinch 1',
      fbclid: 'IwAR1',
    })
  })

  it('lo que el botón ya trae no se pisa', () => {
    const url = clickFrom(`https://paginas.bar.test/noche?${AD}`, `${BUY}?utm_campaign=Boton`)
    expect(url.searchParams.get('utm_campaign')).toBe('Boton')
    expect(url.searchParams.get('utm_source')).toBe('meta')
  })

  it('la barra de compra también los lleva', () => {
    const script = barScript(BAR)
    const code = /<script>([\s\S]*)<\/script>/.exec(script)?.[1] ?? ''
    expect(code).toContain('link(fw(d.buy)')
    // El mismo `fw` que la otra: compilado y corrido aparte.
    const fw = new Function(
      'location',
      'URL',
      `${/var fw=function\(u\)\{[\s\S]*?\};/.exec(code)?.[0] ?? ''}return fw`,
    )({ href: `https://paginas.bar.test/noche?${AD}` }, URL) as (u: string) => string
    expect(new URL(fw(BAR.buyUrl ?? '')).searchParams.get('utm_content')).toBe('Grinch 1')
    expect(new URL(fw(BAR.buyUrl ?? '')).searchParams.get('desde')).toBe('noche-coreana')
  })
})
