/**
 * El encargado y la reservista (pedido de Nacho, 01/12/2026): «quiero que los cajeros se llamen encargados,
 * perfiles como el de Luz se llama reservista» y que los encargados vean de Administración solo la cuenta
 * corriente de los proveedores y los comprobantes, y carguen compras y pagos, con el acceso por su rol.
 *
 * Lo que se fija acá (la base lo decide en `acc_buyer_tenant_ids()` / `acc_my_access()`, migración
 * `roles_encargado_compras_y_pagos`; esto es lo que la app rutea, muestra y pide):
 * - los nombres que se ven;
 * - el rol del encargado alcanza para Compras y pagos y para nada más de Administración;
 * - el proxy y el layout lo dejan abrir del panel solo lo suyo;
 * - el salón le suma «Proveedores» y ⌘K le ofrece solo lo de compras;
 * - con Administración prendida, al encargado lo maneja quien da accesos.
 */
import { describe, expect, it } from 'vitest'
import { visibleCommandEntries } from '@/components/command-palette/command-entries'
import { splitSalonTabs, visibleSalonTabs } from '@/components/shell/salon/salon-nav'
import { accountingCan, accountingRoleAllows } from '@/lib/accounting/access'
import { getTenantFeatures, type TenantFeatures } from '@/lib/platform/features'
import { canOpenPanelPath } from '@/lib/tenant/permissions'
import {
  canManageAccountant,
  canManagePurchasesAccess,
  ROLE_LABELS,
  roleLabel,
} from '@/lib/tenant/roles'
import { type AccountingAccess, TENANT_ROLES, type TenantRole } from '@/lib/tenant/types'
import { viewerAs } from './_permissions'

const NONE: AccountingAccess = {
  enabled: true,
  setUp: true,
  read: false,
  write: false,
  admin: false,
  canSetUp: false,
  buyRead: false,
  buyWrite: false,
  scope: null,
}
/** Lo que `acc_my_access` le contesta a un encargado de un bar con Administración. */
const ENCARGADO: AccountingAccess = {
  ...NONE,
  buyRead: true,
  buyWrite: true,
  scope: 'purchases',
}
const FULL: AccountingAccess = {
  ...NONE,
  read: true,
  write: true,
  admin: true,
  buyRead: true,
  buyWrite: true,
  scope: 'full',
}

const features = (on: Partial<TenantFeatures>): TenantFeatures => ({
  ...getTenantFeatures({ feature_flags: {} }),
  ...on,
})

describe('los nombres', () => {
  it('cajero → Encargado, anfitrión → Reservista (el enum de la base no cambia)', () => {
    expect(ROLE_LABELS.cashier).toBe('Encargado')
    expect(ROLE_LABELS.host).toBe('Reservista')
    expect(roleLabel('cashier')).toBe('Encargado')
    expect(roleLabel('host')).toBe('Reservista')
  })
})

describe('Administración: el rol del encargado alcanza para Compras y pagos', () => {
  it('ve y carga compras y pagos; no ve ni carga nada más', () => {
    const encargado = { ...viewerAs('cashier'), accounting: ENCARGADO }
    expect(accountingCan(encargado, 'buy_read')).toBe(true)
    expect(accountingCan(encargado, 'buy_write')).toBe(true)
    expect(accountingCan(encargado, 'read')).toBe(false)
    expect(accountingCan(encargado, 'write')).toBe(false)
    expect(accountingCan(encargado, 'admin')).toBe(false)
  })

  it('aunque el objeto diga que sí, el rol pone el techo: el encargado no lee todo y el mozo no compra', () => {
    expect(accountingCan({ ...viewerAs('cashier'), accounting: FULL }, 'read')).toBe(false)
    expect(accountingCan({ ...viewerAs('cashier'), accounting: FULL }, 'write')).toBe(false)
    expect(accountingCan({ ...viewerAs('waiter'), accounting: ENCARGADO }, 'buy_read')).toBe(false)
    expect(accountingCan({ ...viewerAs('host'), accounting: ENCARGADO }, 'buy_write')).toBe(false)
  })

  it('a los dueños y a la contadora no les cambia nada', () => {
    const rolesFor = (need: Parameters<typeof accountingRoleAllows>[1]) =>
      TENANT_ROLES.filter((role) => accountingRoleAllows(viewerAs(role), need)).sort()
    expect(rolesFor('read')).toEqual(['accountant', 'owner'])
    expect(rolesFor('write')).toEqual(['owner'])
    expect(rolesFor('admin')).toEqual(['owner'])
    expect(rolesFor('buy_read')).toEqual(['accountant', 'cashier', 'owner'])
    expect(rolesFor('buy_write')).toEqual(['cashier', 'owner'])
    expect(accountingCan({ ...viewerAs('owner'), accounting: FULL }, 'write')).toBe(true)
    // La contadora lee todo, pero no carga compras.
    expect(accountingCan({ ...viewerAs('accountant'), accounting: FULL }, 'buy_write')).toBe(false)
  })

  it('sin Administración prendida, nada', () => {
    expect(
      accountingCan(
        { ...viewerAs('cashier'), accounting: { ...ENCARGADO, enabled: false } },
        'buy_read',
      ),
    ).toBe(false)
  })
})

describe('el ruteo: del panel, el encargado abre Administración, Reservas y la Carta', () => {
  const opens = (role: TenantRole, rest: string[]) => canOpenPanelPath(viewerAs(role), rest)

  const rest = (path: string) => path.split('/').filter(Boolean).slice(1)

  it('Compras y pagos y sus fichas, sí', () => {
    for (const path of [
      '/hub/administracion',
      '/hub/administracion/compras',
      '/hub/administracion/compras/nueva',
      '/hub/administracion/compras/proveedores/abc',
      '/hub/administracion/comprobantes/abc',
    ]) {
      expect(opens('cashier', rest(path)), path).toBe(true)
    }
  })

  it('las reservas, como cuando entraba de dueño: la lista, el Operativo y el Calendario', () => {
    for (const path of [
      '/hub/reservas',
      '/hub/reservas/nuevo',
      '/hub/reservas/6f1c2a54-1b2c-4d5e-8f90-1a2b3c4d5e6f',
      '/hub/operativo',
      '/hub/eventos/programados',
      '/hub/eventos/programados/nuevo',
    ]) {
      expect(opens('cashier', rest(path)), path).toBe(true)
    }
  })

  it('el resto del panel, no (tampoco Ventas online, que es de la reservista)', () => {
    for (const path of [
      '/hub',
      '/hub/ventas-online',
      '/hub/mis-numeros',
      '/hub/clientes',
      '/hub/estadisticas',
      // La Carta, sí, para prender y apagar; los precios y la cocina son de quien la edita.
      '/hub/menu/precios',
      '/hub/configuracion/equipo',
    ]) {
      expect(opens('cashier', rest(path)), path).toBe(false)
    }
  })

  it('mozos y cocina: nada de Administración', () => {
    for (const role of ['waiter', 'kitchen'] as const) {
      expect(opens(role, ['administracion'])).toBe(false)
    }
  })

  it('el mozo, del panel, las reservas como el encargado (01/12/2026); la cocina, nada', () => {
    for (const rest of [
      ['operativo'],
      ['reservas'],
      ['reservas', 'nuevo'],
      ['eventos', 'programados'],
    ]) {
      expect(opens('waiter', rest), rest.join('/')).toBe(true)
    }
    for (const rest of [
      [],
      ['ventas-online'],
      ['clientes'],
      ['administracion'],
      ['estadisticas'],
    ]) {
      expect(opens('waiter', rest), rest.join('/')).toBe(false)
    }
    expect(opens('kitchen', ['operativo'])).toBe(false)
  })

  it('los roles acotados del panel siguen con lo suyo', () => {
    expect(opens('host', ['reservas'])).toBe(true)
    expect(opens('host', ['administracion'])).toBe(false)
  })
})

describe('el salón: «Proveedores» para el encargado que entra a Compras y pagos', () => {
  const keys = (role: TenantRole, canBuy: boolean) =>
    visibleSalonTabs({
      viewer: viewerAs(role),
      features: features({ pos: true, purchasing: true, ticket_door: true }),
      isPlatformAdmin: false,
      canBuy,
    }).map((tab) => tab.key)

  it('va cuarta, después del salón, la caja y las reservas', () => {
    const tabs = keys('cashier', true)
    // Las reservas del encargado son el Operativo del panel (`operativo`).
    expect(tabs.slice(0, 4)).toEqual(['mapa', 'caja', 'operativo', 'compras'])
    const { bar } = splitSalonTabs(
      visibleSalonTabs({
        viewer: viewerAs('cashier'),
        features: features({ pos: true, purchasing: true, ticket_door: true }),
        isPlatformAdmin: false,
        canBuy: true,
      }),
    )
    expect(bar.map((tab) => tab.key)).toContain('compras')
  })

  it('abre Compras y pagos en el panel', () => {
    const tab = visibleSalonTabs({
      viewer: viewerAs('cashier'),
      features: features({ pos: true }),
      isPlatformAdmin: false,
      canBuy: true,
    }).find((t) => t.key === 'compras')
    expect(tab?.label).toBe('Proveedores')
    expect(tab?.href('hub')).toBe('/hub/administracion/compras')
  })

  it('sin Compras y pagos (bar sin Administración) no aparece; al mozo y al dueño, nunca', () => {
    expect(keys('cashier', false)).not.toContain('compras')
    expect(keys('waiter', true)).not.toContain('compras')
    expect(keys('owner', true)).not.toContain('compras')
  })
})

describe('⌘K: de Administración, solo lo de compras', () => {
  it('el encargado: cargar compra, compra y pago, pago, proveedores y comprobantes', () => {
    const ids = visibleCommandEntries({
      ...viewerAs('cashier'),
      features: features({ accounting: true }),
      isPlatformAdmin: false,
      accounting: ENCARGADO,
    })
      .filter((entry) => entry.id.startsWith('acc-'))
      .map((entry) => entry.id)
    expect(ids.sort()).toEqual(
      ['acc-new-expense', 'acc-new-purchase', 'acc-pay', 'acc-suppliers', 'acc-vouchers'].sort(),
    )
  })

  it('el mozo: nada, aunque el objeto diga que sí', () => {
    expect(
      visibleCommandEntries({
        ...viewerAs('waiter'),
        features: features({ accounting: true }),
        isPlatformAdmin: false,
        accounting: ENCARGADO,
      }).filter((entry) => entry.id.startsWith('acc-')),
    ).toEqual([])
  })
})

describe('Equipo: con Administración, un rol con «Compras y pagos» lo maneja quien da accesos', () => {
  it('como a la contadora', () => {
    expect(canManagePurchasesAccess({ enabled: true, admin: true })).toBe(true)
    expect(canManagePurchasesAccess({ enabled: true, admin: false })).toBe(false)
    expect(canManageAccountant({ enabled: true, admin: false })).toBe(false)
  })

  it('sin Administración, el encargado es el cajero de siempre: cualquier dueño', () => {
    expect(canManagePurchasesAccess({ enabled: false, admin: false })).toBe(true)
    // La contadora, en cambio, sin el módulo no se suma.
    expect(canManageAccountant({ enabled: false, admin: true })).toBe(false)
  })
})
