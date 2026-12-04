/**
 * El encargado y las reservas (01/12/2026). Al pasar a los encargados de Dueño a Encargado, Alta Córdoba —que no usa
 * el punto de venta y trabaja las reservas desde el panel— se quedó sin el Operativo, el calendario, el buscador y
 * Tex. Lo que se fija: que el encargado vuelva a tener Reservas (la lista, el Operativo y el Calendario) en el panel,
 * en el menú, en las pestañas, en ⌘K y en el salón, y a Tex; y que no se le abra nada más.
 */

import { describe, expect, it } from 'vitest'
import { visibleCommandEntries } from '@/components/command-palette/command-entries'
import { resolveNavGroups } from '@/components/shell/nav-config'
import { visibleSalonTabs } from '@/components/shell/salon/salon-nav'
import { resolveSection } from '@/components/shell/section-tabs-config'
import { getTenantFeatures, type TenantFeatures } from '@/lib/platform/features'
import { roleSummary } from '@/lib/tenant/permissions'
import type { AccountingAccess, TenantRole } from '@/lib/tenant/types'
import { usesTex } from '@/lib/tex/enabled'
import { whoIsTalking } from '@/lib/tex/system-prompt'
import { viewerAs } from './_permissions'

const SLUG = 'hub'

const NONE: AccountingAccess = {
  enabled: false,
  setUp: false,
  read: false,
  write: false,
  admin: false,
  canSetUp: false,
}

const ENCARGADO: AccountingAccess = {
  ...NONE,
  enabled: true,
  setUp: true,
  buyRead: true,
  buyWrite: true,
  scope: 'purchases',
}

const HUB: TenantFeatures = {
  ...getTenantFeatures({ feature_flags: {} }),
  pos: true,
  accounting: true,
  purchasing: true,
  ticket_door: true,
}

const viewer = (role: TenantRole, accounting: AccountingAccess = NONE) => ({
  ...viewerAs(role),
  features: HUB,
  isPlatformAdmin: false,
  accounting,
})

describe('el menú del panel: Reservas para el encargado', () => {
  it('Reservas, la Carta, Administración (si la base le da compras y pagos) y la vuelta al Salón', () => {
    const items = resolveNavGroups('cashier', SLUG, HUB, false, ENCARGADO).flatMap((g) => g.items)
    expect(items.map((item) => [item.key, item.href])).toEqual([
      ['reservas', '/hub/reservas'],
      ['carta', '/hub/menu'],
      ['administracion', '/hub/administracion/compras'],
      ['salon', '/hub/salon'],
      // Abajo de todo, los videos de su rol (04/12/2026).
      ['tutoriales', '/hub/tutoriales'],
    ])
  })

  it('nada del dueño ni de la reservista', () => {
    const keys = resolveNavGroups('cashier', SLUG, HUB, false, ENCARGADO)
      .flatMap((g) => g.items)
      .map((item) => item.key)
    for (const key of ['resumen', 'clientes', 'mensajeria', 'mis-numeros', 'tareas', 'marketing']) {
      expect(keys, key).not.toContain(key)
    }
  })

  it('la cocina sigue sin panel; el mozo, Reservas y la vuelta al salón (sin Administración)', () => {
    expect(resolveNavGroups('kitchen', SLUG, HUB, false, NONE)).toEqual([])
    const waiter = resolveNavGroups('waiter', SLUG, HUB, false, ENCARGADO).flatMap((g) => g.items)
    expect(waiter.map((item) => [item.key, item.href])).toEqual([
      ['reservas', '/hub/reservas'],
      ['salon', '/hub/salon'],
      ['tutoriales', '/hub/tutoriales'],
    ])
  })
})

describe('las pestañas de Reservas', () => {
  it('el encargado: la lista, el Operativo y el Calendario; Ventas online no', () => {
    const tabs = resolveSection('reservas', SLUG, viewer('cashier', ENCARGADO)).tabs
    expect(tabs.map((tab) => tab.value)).toEqual(['reservas', 'operativo', 'calendario'])
  })

  it('la reservista y el dueño, las cuatro de siempre', () => {
    for (const role of ['host', 'owner'] as const) {
      const tabs = resolveSection('reservas', SLUG, viewer(role)).tabs
      expect(
        tabs.map((tab) => tab.value),
        role,
      ).toEqual(['reservas', 'operativo', 'calendario', 'ventas'])
    }
  })
})

describe('⌘K', () => {
  const ids = (role: TenantRole) =>
    visibleCommandEntries({
      ...viewerAs(role),
      features: HUB,
      isPlatformAdmin: false,
      accounting: role === 'cashier' ? ENCARGADO : NONE,
    }).map((entry) => entry.id)

  it('el encargado llega a las reservas, al Operativo y al calendario, y reserva', () => {
    const cashier = ids('cashier')
    for (const id of ['reservations', 'operativo', 'calendar', 'new-reservation', 'new-event']) {
      expect(cashier, id).toContain(id)
    }
    // Ventas online y Mis números son de la reservista; Clientes y el equipo, del dueño.
    for (const id of ['ticket-sales', 'my-numbers', 'people', 'new-customer', 'team']) {
      expect(cashier, id).not.toContain(id)
    }
  })

  it('el mozo, lo mismo de reservas que el encargado; nada de la plata ni de Administración', () => {
    const waiter = ids('waiter')
    for (const id of ['reservations', 'operativo', 'calendar', 'new-reservation', 'new-event']) {
      expect(waiter, id).toContain(id)
    }
    for (const id of ['ticket-sales', 'my-numbers', 'people', 'team', 'stats']) {
      expect(waiter, id).not.toContain(id)
    }
    expect(waiter.filter((id) => id.startsWith('acc-'))).toEqual([])
  })
})

describe('el salón: la pestaña «Reservas» del encargado abre el Operativo del panel', () => {
  const tabs = (role: TenantRole, pos = true) =>
    visibleSalonTabs({
      viewer: viewerAs(role),
      features: { ...HUB, pos },
      isPlatformAdmin: false,
      canBuy: role === 'cashier',
    })

  it('se llama «Reservas» y va al Operativo', () => {
    const tab = tabs('cashier').find((t) => t.key === 'operativo')
    expect(tab?.label).toBe('Reservas')
    expect(tab?.href('hub')).toBe('/hub/operativo')
    // Una sola «Reservas»: la del salón ya no le aparece.
    expect(tabs('cashier').filter((t) => t.label === 'Reservas')).toHaveLength(1)
  })

  it('sin el punto de venta, también', () => {
    expect(tabs('cashier', false).map((t) => t.key)).toContain('operativo')
    expect(tabs('cashier', false).map((t) => t.key)).not.toContain('reservas')
  })

  it('el mozo también (recepciona): su «Reservas» abre el Operativo', () => {
    const tab = tabs('waiter').find((t) => t.key === 'operativo')
    expect(tab?.label).toBe('Reservas')
    expect(tab?.href('hub')).toBe('/hub/operativo')
    expect(tabs('waiter').map((t) => t.key)).not.toContain('reservas')
  })

  it('la reservista sigue con «Reservas de hoy» del salón', () => {
    const keys = tabs('host').map((t) => t.key)
    expect(keys).toContain('reservas')
    expect(keys).not.toContain('operativo')
  })
})

describe('Tex', () => {
  it('el encargado y el mozo lo tienen; la cocina, no', () => {
    expect(usesTex(viewerAs('cashier'))).toBe(true)
    expect(usesTex(viewerAs('waiter'))).toBe(true)
    expect(usesTex(viewerAs('kitchen'))).toBe(false)
  })

  it('sabe con quién habla: las reservas son del encargado, Administración no', () => {
    const who = whoIsTalking('cashier', false)
    expect(who).toContain('Reservas (la lista, el operativo, el calendario')
    expect(who).toContain('no ves ni cargás nada de Administración')
  })

  it('Equipo y Roles lo cuentan en lo que ve', () => {
    const line = roleSummary(viewerAs('cashier').permissions).find((l) => l.label === 'Reservas')
    expect(line?.detail).toContain('el operativo')
  })
})
