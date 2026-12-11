import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CAMPAIGN_KEEP_MS, nextVisit, VISIT_IDLE_MS } from '@/lib/ticketing/visit'
import { EMPTY_TOUCH, type VisitTouch } from '@/lib/ticketing/visit-source'

/**
 * La visita en el navegador (Marketing › Píxel). Lo que se fija: una visita dura mientras no pasen 30 minutos sin moverse; un
 * link con otra campaña empieza otra; quien vuelve con el link pelado dentro de los 7 días es de la campaña por la que llegó; y
 * los pasos salen una vez, con el bar y la visita, y nunca con sesión del equipo.
 */

const AD: VisitTouch = {
  ...EMPTY_TOUCH,
  source: 'meta',
  medium: 'paid',
  campaign: 'Navidad',
  fbclid: true,
}
const OTHER_AD: VisitTouch = { ...AD, campaign: 'Reyes' }
const NOW = Date.parse('2026-12-11T15:00:00Z')
let ids = 0
const newId = () => `visita-${++ids}`

beforeEach(() => {
  ids = 0
})

describe('nextVisit', () => {
  it('la primera vez empieza una visita con lo que trae el link, y se recuerda la campaña', () => {
    const next = nextVisit({ stored: null, current: AD, campaign: null, now: NOW, newId })
    expect(next).toEqual({
      visit: { id: 'visita-1', at: NOW, touch: AD },
      fresh: true,
      remember: { at: NOW, touch: AD },
    })
  })

  it('pasar de pantalla sigue siendo la misma visita', () => {
    const stored = { id: 'v', at: NOW - 5 * 60_000, touch: AD }
    const next = nextVisit({ stored, current: EMPTY_TOUCH, campaign: null, now: NOW, newId })
    expect(next.visit).toEqual({ id: 'v', at: NOW, touch: AD })
    expect(next.fresh).toBe(false)
    expect(next.remember).toBeNull()
  })

  it('después de 30 minutos sin moverse es otra visita', () => {
    const stored = { id: 'v', at: NOW - VISIT_IDLE_MS - 1, touch: EMPTY_TOUCH }
    const next = nextVisit({ stored, current: EMPTY_TOUCH, campaign: null, now: NOW, newId })
    expect(next.visit.id).toBe('visita-1')
    expect(next.fresh).toBe(true)
  })

  it('un link con otra campaña empieza otra visita, aunque esté a mitad de una', () => {
    const stored = { id: 'v', at: NOW - 60_000, touch: AD }
    expect(nextVisit({ stored, current: OTHER_AD, campaign: null, now: NOW, newId }).visit).toEqual(
      {
        id: 'visita-1',
        at: NOW,
        touch: OTHER_AD,
      },
    )
    // El mismo link otra vez (recargar la página del anuncio) no.
    expect(nextVisit({ stored, current: AD, campaign: null, now: NOW, newId }).visit.id).toBe('v')
  })

  it('quien vuelve con el link pelado dentro de los 7 días vino por la campaña', () => {
    const campaign = { at: NOW - 3 * 24 * 60 * 60_000, touch: AD }
    const next = nextVisit({ stored: null, current: EMPTY_TOUCH, campaign, now: NOW, newId })
    expect(next.visit.touch).toEqual(AD)
    // Pasados los 7 días, no.
    const old = { at: NOW - CAMPAIGN_KEEP_MS - 1, touch: AD }
    expect(
      nextVisit({ stored: null, current: EMPTY_TOUCH, campaign: old, now: NOW, newId }).visit.touch,
    ).toEqual(EMPTY_TOUCH)
    // Si llega desde otro lado (no pelado), manda ese otro lado.
    const fromGoogle = { ...EMPTY_TOUCH, ref: 'google.com' }
    expect(
      nextVisit({ stored: null, current: fromGoogle, campaign, now: NOW, newId }).visit.touch,
    ).toEqual(fromGoogle)
  })

  it('si venció quieta en la misma carga (fue a preguntar por WhatsApp y volvió), sigue viniendo de lo mismo', () => {
    const stored = { id: 'v', at: NOW - VISIT_IDLE_MS - 60_000, touch: AD, load: 'carga-1' }
    // Con React la dirección ya perdió los parámetros; lo que queda es el sitio de donde venía.
    const fromInstagram = { ...EMPTY_TOUCH, ref: 'l.instagram.com' }
    const same = nextVisit({
      stored,
      current: fromInstagram,
      campaign: null,
      now: NOW,
      newId,
      load: 'carga-1',
    })
    expect(same.visit).toMatchObject({ id: 'visita-1', touch: AD, load: 'carga-1' })
    // En otra carga, sin campaña guardada, es lo que se ve.
    const other = nextVisit({
      stored,
      current: fromInstagram,
      campaign: null,
      now: NOW,
      newId,
      load: 'carga-2',
    })
    expect(other.visit.touch).toEqual(fromInstagram)
  })

  it('volver desde Instagram sin nada (atrás, recargar) después de un anuncio retoma el anuncio; desde Google, no', () => {
    const campaign = { at: NOW - 2 * 60 * 60_000, touch: AD }
    const back = nextVisit({
      stored: null,
      current: { ...EMPTY_TOUCH, ref: 'l.instagram.com' },
      campaign,
      now: NOW,
      newId,
      load: 'carga-9',
    })
    expect(back.visit.touch).toEqual(AD)
    const google = nextVisit({
      stored: null,
      current: { ...EMPTY_TOUCH, ref: 'google.com' },
      campaign,
      now: NOW,
      newId,
      load: 'carga-9',
    })
    expect(google.visit.touch).toMatchObject({ ref: 'google.com', source: null })
  })

  it('un reloj que va para atrás no deja una visita eterna', () => {
    const stored = { id: 'v', at: NOW + 60 * 60_000, touch: AD }
    expect(nextVisit({ stored, current: EMPTY_TOUCH, campaign: null, now: NOW, newId }).fresh).toBe(
      true,
    )
  })
})

describe('los pasos que salen del navegador', () => {
  const session = new Map<string, string>()
  const local = new Map<string, string>()
  let beacons: Array<{ url: string; body: unknown }> = []
  const storage = (map: Map<string, string>) => ({
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => map.set(key, value),
  })

  async function load(
    href = 'https://www.hubbar.com.ar/entradas/hub?utm_source=meta&utm_medium=paid&utm_campaign=Navidad',
  ) {
    vi.resetModules()
    vi.stubGlobal('window', {
      sessionStorage: storage(session),
      localStorage: storage(local),
      location: { href, pathname: new URL(href).pathname },
    })
    vi.stubGlobal('document', { referrer: 'https://l.instagram.com/' })
    vi.stubGlobal('navigator', {
      sendBeacon: (url: string, body: string) => {
        beacons.push({ url, body: JSON.parse(body) })
        return true
      },
    })
    vi.stubGlobal('crypto', { randomUUID: () => '0b1f2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d' })
    return import('@/lib/ticketing/visit')
  }

  beforeEach(() => {
    session.clear()
    local.clear()
    beacons = []
  })
  afterEach(() => vi.unstubAllGlobals())

  it('lo que se contó antes de saber de qué bar es sale después, con el bar y la visita', async () => {
    const visit = await load()
    // La película avisa primero (sus efectos corren antes que los del layout).
    visit.markStep('content', 'exp-1')
    expect(beacons).toEqual([])
    visit.startVisits({ tenantId: 'bar-1', enabled: true })
    visit.markStep('view')
    expect(beacons.map((b) => b.url)).toEqual(['/api/entradas/paso', '/api/entradas/paso'])
    expect(beacons[0]?.body).toMatchObject({
      tenant: 'bar-1',
      visit: '0b1f2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d',
      step: 'content',
      experience: 'exp-1',
      touch: { source: 'meta', medium: 'paid', campaign: 'Navidad', ref: 'l.instagram.com' },
    })
    expect(beacons[1]?.body).toMatchObject({ step: 'view', experience: null })
    // Y la campaña queda recordada para los próximos días.
    expect(JSON.parse(local.get('hub-entradas-campana') ?? '{}').touch.campaign).toBe('Navidad')
  })

  it('con sesión del equipo no sale nada, ni lo de antes', async () => {
    const visit = await load()
    visit.markStep('content', 'exp-1')
    visit.startVisits({ tenantId: null, enabled: false })
    visit.markStep('view')
    visit.markStep('checkout', 'exp-1')
    expect(beacons).toEqual([])
    expect(visit.visitTouch()).toBeNull()
  })

  it('el mismo paso dos veces seguidas sale una (React en desarrollo corre los efectos dos veces)', async () => {
    const visit = await load()
    visit.startVisits({ tenantId: 'bar-1', enabled: true })
    visit.markStep('view')
    visit.markStep('view')
    expect(beacons).toHaveLength(1)
  })

  it('el origen se toma una vez por carga: pasar de pantalla sin los parámetros no lo cambia', async () => {
    const visit = await load()
    visit.startVisits({ tenantId: 'bar-1', enabled: true })
    visit.markStep('view')
    // React pasa a la película: la dirección ya no trae el anuncio.
    ;(window as unknown as { location: { href: string; pathname: string } }).location = {
      href: 'https://www.hubbar.com.ar/entradas/hub/coraline',
      pathname: '/entradas/hub/coraline',
    }
    visit.markStep('content', 'exp-1')
    expect(beacons.map((b) => (b.body as { touch: { campaign: string } }).touch.campaign)).toEqual([
      'Navidad',
      'Navidad',
    ])
    expect(visit.visitTouch()).toMatchObject({ campaign: 'Navidad' })
  })

  it('la compra se lleva el mismo toque que los pasos', async () => {
    const visit = await load()
    visit.startVisits({ tenantId: 'bar-1', enabled: true })
    visit.markStep('view')
    expect(visit.visitTouch()).toMatchObject({ source: 'meta', campaign: 'Navidad' })
  })

  it('sin almacenamiento se cuenta igual', async () => {
    vi.resetModules()
    vi.stubGlobal('window', {
      get sessionStorage(): Storage {
        throw new Error('bloqueado')
      },
      get localStorage(): Storage {
        throw new Error('bloqueado')
      },
      location: { href: 'https://www.hubbar.com.ar/entradas/hub', pathname: '/entradas/hub' },
    })
    vi.stubGlobal('document', { referrer: '' })
    vi.stubGlobal('navigator', {
      sendBeacon: (url: string, body: string) => {
        beacons.push({ url, body: JSON.parse(body) })
        return true
      },
    })
    const visit = await import('@/lib/ticketing/visit')
    visit.startVisits({ tenantId: 'bar-1', enabled: true })
    visit.markStep('view')
    expect(beacons).toHaveLength(1)
    expect(beacons[0]?.body).toMatchObject({ touch: { source: null, ref: null, self: false } })
  })
})
