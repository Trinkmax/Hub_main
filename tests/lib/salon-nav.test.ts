import { describe, expect, it } from 'vitest'
import {
  SALON_TABBAR_SLOTS,
  salonTitleFor,
  splitSalonTabs,
  visibleSalonTabs,
} from '@/components/shell/salon/salon-nav'
import { getTenantFeatures, type TenantFeatures } from '@/lib/platform/features'
import type { TenantRole } from '@/lib/tenant/types'
import { factoryPermissions, viewerAs } from './_permissions'

const features = (on: Partial<TenantFeatures>): TenantFeatures => ({
  ...getTenantFeatures({ feature_flags: {} }),
  ...on,
})
const keys = (role: TenantRole, on: Partial<TenantFeatures>, isPlatformAdmin = false) =>
  visibleSalonTabs({ viewer: viewerAs(role), features: features(on), isPlatformAdmin }).map(
    (tab) => tab.key,
  )

describe('visibleSalonTabs — el orden de siempre, sin punto de venta', () => {
  it('HUB hoy: el dueño ve sus cinco, con sumar puntos primero', () => {
    expect(keys('owner', { ticket_door: true, purchasing: true })).toEqual([
      'escanear',
      'qr-club',
      'reservas',
      'puerta',
      'stock',
    ])
  })

  it('la cocina no ve reservas ni el club', () => {
    expect(keys('kitchen', { purchasing: true })).toEqual(['stock'])
  })

  it('sin nada prendido, el mozo ve el club y las reservas (las del Operativo del panel, 01/12/2026)', () => {
    expect(keys('waiter', {})).toEqual(['escanear', 'qr-club', 'operativo'])
  })
})

describe('visibleSalonTabs — con el punto de venta manda el salón en vivo', () => {
  const on = { pos: true, ticket_door: true, purchasing: true }

  it('el dueño: salón, caja, reservas y cocina primero; el club y lo de algunas noches después', () => {
    expect(keys('owner', on)).toEqual([
      'mapa',
      'caja',
      'reservas',
      'tele',
      'escanear',
      'qr-club',
      'puerta',
      'stock',
    ])
  })

  it('el mozo no ve la caja ni la pantalla de cocina', () => {
    const waiter = keys('waiter', on)
    // Sus reservas son el Operativo del panel (01/12/2026: el mozo también recepciona).
    expect(waiter.slice(0, 2)).toEqual(['mapa', 'operativo'])
    expect(waiter).not.toContain('caja')
    expect(waiter).not.toContain('tele')
    expect(waiter).not.toContain('stock')
  })

  it('el encargado ve el salón, la caja y sus reservas (las del panel), no la pantalla de cocina', () => {
    const cashier = keys('cashier', on)
    // Sus reservas son el Operativo del panel (01/12/2026), en el mismo lugar que «Reservas» para los demás.
    expect(cashier.slice(0, 3)).toEqual(['mapa', 'caja', 'operativo'])
    expect(cashier).not.toContain('reservas')
    expect(cashier).not.toContain('tele')
  })

  it('el encargado tiene la Carta a mano, para prender y apagar (02/12/2026); el mozo y la cocina, no', () => {
    const tab = visibleSalonTabs({
      viewer: viewerAs('cashier'),
      features: features(on),
      isPlatformAdmin: false,
    }).find((t) => t.key === 'carta')
    expect(tab?.href('hub')).toBe('/hub/menu')
    expect(tab?.match('/hub/menu', 'hub')).toBe(true)
    expect(keys('waiter', on)).not.toContain('carta')
    expect(keys('kitchen', on)).not.toContain('carta')
    // El dueño la tiene en el panel.
    expect(keys('owner', on)).not.toContain('carta')
  })

  it('un mozo con la cocina prendida ve las dos cosas', () => {
    const tabs = visibleSalonTabs({
      viewer: viewerAs('waiter', [...factoryPermissions('waiter'), 'kitchen', 'stock']),
      features: features(on),
      isPlatformAdmin: false,
    }).map((t) => t.key)
    expect(tabs).toEqual(['mapa', 'operativo', 'tele', 'escanear', 'qr-club', 'puerta', 'stock'])
  })

  it('al mozo le entran todas sus pestañas en la barra, sin «Más»', () => {
    const tabs = visibleSalonTabs({
      viewer: viewerAs('waiter'),
      features: features(on),
      isPlatformAdmin: false,
    })
    expect(splitSalonTabs(tabs).more).toEqual([])
  })

  it('la cocina entra a su pantalla y al stock, nada más', () => {
    expect(keys('kitchen', on)).toEqual(['tele', 'stock'])
  })

  it('la anfitriona ve el salón y las reservas, no la cocina ni la caja', () => {
    const host = keys('host', on)
    expect(host.slice(0, 2)).toEqual(['mapa', 'reservas'])
    expect(host).not.toContain('tele')
    expect(host).not.toContain('caja')
  })

  it('las pestañas del servicio de mesa anterior ya no existen para nadie', () => {
    // Retirado el 18/11/2026. Ni un superadmin (que ve lo apagado) las encuentra.
    const all = keys('owner', on, true)
    for (const gone of ['mesas', 'cocina', 'mi-turno']) expect(all).not.toContain(gone)
  })
})

describe('splitSalonTabs — cinco lugares; con más, cuatro y «Más»', () => {
  const tabsFor = (role: TenantRole, on: Partial<TenantFeatures>) =>
    visibleSalonTabs({ viewer: viewerAs(role), features: features(on), isPlatformAdmin: false })

  it('con cinco o menos van todas a la barra', () => {
    const { bar, more } = splitSalonTabs(tabsFor('owner', { ticket_door: true, purchasing: true }))
    expect(bar).toHaveLength(SALON_TABBAR_SLOTS)
    expect(more).toEqual([])
  })

  it('el dueño con punto de venta: cuatro en la barra y el resto detrás de «Más»', () => {
    const { bar, more } = splitSalonTabs(
      tabsFor('owner', { pos: true, ticket_door: true, purchasing: true }),
    )
    expect(bar.map((t) => t.key)).toEqual(['mapa', 'caja', 'reservas', 'tele'])
    expect(more.map((t) => t.key)).toEqual(['escanear', 'qr-club', 'puerta', 'stock'])
  })

  it('nunca pierde una pestaña', () => {
    const tabs = tabsFor('owner', { pos: true, ticket_door: true, purchasing: true })
    const { bar, more } = splitSalonTabs(tabs)
    expect([...bar, ...more]).toEqual(tabs)
    expect(bar.length).toBe(SALON_TABBAR_SLOTS - 1)
  })
})

describe('el título de la barra de arriba', () => {
  it('el de la pestaña, o el de una pantalla que se abre desde «Tu cuenta»', () => {
    expect(salonTitleFor('/hub/salon/escanear', 'hub')).toBe('Sumar puntos')
    expect(salonTitleFor('/hub/salon/tutoriales', 'hub')).toBe('Tutoriales')
    expect(salonTitleFor('/hub/salon/plano', 'hub')).toBeNull()
  })

  it('los tutoriales no son una pestaña: no le sacan lugar a lo del turno', () => {
    for (const role of ['owner', 'cashier', 'waiter', 'kitchen', 'host'] as const) {
      expect(keys(role, { pos: true, purchasing: true, ticket_door: true })).not.toContain(
        'tutoriales',
      )
    }
  })
})
