import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  metaAttribution,
  parseSource,
  readSource,
  rememberSource,
} from '@/lib/ticketing/attribution'

/** De qué página vino una compra y lo que pide Meta para reconocer el clic. Nada de esto puede frenar la venta. */

const NOW = 1_796_400_000_000

describe('parseSource', () => {
  it('solo el link de una página', () => {
    expect(parseSource('noche-coreana')).toBe('noche-coreana')
    expect(parseSource(' Noche-Coreana ')).toBe('noche-coreana')
    for (const bad of [
      '',
      'a',
      '-x',
      'con espacio',
      '../etc',
      'https://otro.sitio',
      'x'.repeat(41),
    ]) {
      expect(parseSource(bad)).toBeNull()
    }
    expect(parseSource(undefined)).toBeNull()
    expect(parseSource(['a', 'b'])).toBeNull()
  })
})

describe('recordar de dónde vino', () => {
  const store = new Map<string, string>()
  beforeEach(() => {
    store.clear()
    vi.stubGlobal('window', {
      sessionStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => store.set(key, value),
      },
    })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('lo recuerda mientras dura la pestaña', () => {
    expect(readSource()).toBeNull()
    rememberSource('tapeo-y-malbec')
    expect(readSource()).toBe('tapeo-y-malbec')
  })

  it('con el almacenamiento bloqueado no rompe nada', () => {
    vi.stubGlobal('window', {
      get sessionStorage() {
        throw new Error('bloqueado')
      },
    })
    expect(() => rememberSource('x-y')).not.toThrow()
    expect(readSource()).toBeNull()
  })
})

describe('metaAttribution', () => {
  const base = {
    fbp: 'fb.1.1796300000000.1098115397',
    fbc: 'fb.1.1796300000000.IwAR0abc_DEF-123',
    referer: 'https://www.hubbar.com.ar/entradas/hub/noche-coreana/comprar?desde=noche-coreana',
    userAgent: 'Mozilla/5.0 (iPhone)',
    now: NOW,
  }

  it('lo que ya ve el píxel, tal cual', () => {
    expect(metaAttribution(base)).toEqual({
      source_url: base.referer,
      client_user_agent: 'Mozilla/5.0 (iPhone)',
      meta_fbp: base.fbp,
      meta_fbc: base.fbc,
    })
  })

  it('sin la cookie del clic pero con el clic en la dirección, la arma', () => {
    expect(
      metaAttribution({
        ...base,
        fbc: undefined,
        referer: 'https://www.hubbar.com.ar/entradas/hub/x/comprar?fbclid=IwAR0abcDEF123',
      }).meta_fbc,
    ).toBe(`fb.1.${NOW}.IwAR0abcDEF123`)
  })

  it('una cookie inventada o una dirección rara no se guardan', () => {
    expect(
      metaAttribution({
        fbp: 'cualquiera',
        fbc: "fb.1.1796300000000.'; drop table",
        referer: 'javascript:alert(1)',
        userAgent: null,
        now: NOW,
      }),
    ).toEqual({ source_url: null, client_user_agent: null, meta_fbp: null, meta_fbc: null })
    expect(metaAttribution({ ...base, referer: 'no es una url' }).source_url).toBeNull()
  })

  it('nunca más largo que lo que entra en la base', () => {
    const long = metaAttribution({
      ...base,
      referer: `https://www.hubbar.com.ar/entradas/hub?x=${'a'.repeat(2000)}`,
      userAgent: 'u'.repeat(2000),
    })
    expect(long.source_url).toHaveLength(600)
    expect(long.client_user_agent).toHaveLength(400)
  })
})
