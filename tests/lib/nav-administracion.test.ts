import { describe, expect, it } from 'vitest'
import { commandEntries } from '@/components/command-palette/command-config'
import { computeActiveHrefs } from '@/components/shell/nav-active'
import { type ResolvedNavGroup, resolveNavGroups } from '@/components/shell/nav-config'
import { getTenantFeatures, type TenantFeatures } from '@/lib/platform/features'
import type { AccountingAccess } from '@/lib/tenant/types'

const SLUG = 'hub'
const allOff: TenantFeatures = getTenantFeatures({ feature_flags: {} })
const accountingOn: TenantFeatures = { ...allOff, accounting: true }

const NONE: AccountingAccess = {
  enabled: false,
  setUp: false,
  read: false,
  write: false,
  admin: false,
  canSetUp: false,
}
const OWNER_WITH_ACCESS: AccountingAccess = {
  enabled: true,
  setUp: true,
  read: true,
  write: true,
  admin: true,
  canSetUp: false,
}
const ACCOUNTANT: AccountingAccess = { ...OWNER_WITH_ACCESS, write: false, admin: false }
const OWNER_CAN_SET_UP: AccountingAccess = { ...NONE, enabled: true, canSetUp: true }
const OWNER_WITHOUT_ACCESS: AccountingAccess = { ...NONE, enabled: true, setUp: true }

function adminEntries(groups: ResolvedNavGroup[]) {
  return groups
    .flatMap((g) => g.items)
    .filter((i) => i.href === '/hub/administracion' || i.href.startsWith('/hub/administracion/'))
}

/** La etiqueta de la entrada resaltada en `url` (con o sin query). */
function activeLabels(url: string, groups: ResolvedNavGroup[]): string[] {
  const [pathname = url, search = ''] = url.split('?')
  const active = computeActiveHrefs(pathname, search, groups)
  return groups
    .flatMap((g) => g.items)
    .filter((i) => active.has(i.href))
    .map((i) => i.label)
}

describe('menú: Administración es UNA entrada (H.0)', () => {
  it('dueño con acceso: una sola entrada, en la Gestión (después de Compras, si está)', () => {
    const groups = resolveNavGroups('owner', SLUG, accountingOn, false, OWNER_WITH_ACCESS)
    const admin = adminEntries(groups)
    expect(admin.map((i) => i.label)).toEqual(['Administración'])
    expect(admin[0]?.href).toBe('/hub/administracion')
    expect(admin[0]?.iconKey).toBe('Landmark')
    // No es exacta: resalta en todo /administracion/*.
    expect(admin[0]?.exact).toBeFalsy()
    // Desde el 15/11/2026 va con Compras en «Gestión» (el bloque después del Negocio).
    const gestion = groups.find((g) => g.label === 'Gestión')?.items.map((i) => i.label) ?? []
    expect(gestion.at(-1)).toBe('Administración')
    const labels = groups.map((g) => g.label)
    expect(labels.indexOf('Gestión')).toBe(labels.indexOf('Negocio') + 1)
  })

  it('antes de configurar, el que puede hacerlo también la ve (lo lleva al asistente)', () => {
    const groups = resolveNavGroups('owner', SLUG, accountingOn, false, OWNER_CAN_SET_UP)
    expect(adminEntries(groups).map((i) => i.label)).toEqual(['Administración'])
  })

  it('un dueño sin acceso no la ve', () => {
    expect(
      adminEntries(resolveNavGroups('owner', SLUG, accountingOn, false, OWNER_WITHOUT_ACCESS)),
    ).toEqual([])
  })

  it('flag apagado: nadie la ve, tampoco el superadmin', () => {
    expect(adminEntries(resolveNavGroups('owner', SLUG, allOff, true, OWNER_WITH_ACCESS))).toEqual(
      [],
    )
    expect(adminEntries(resolveNavGroups('owner', SLUG, allOff, true, NONE))).toEqual([])
  })

  it('sin el acceso (default), el menú del dueño queda como siempre', () => {
    expect(adminEntries(resolveNavGroups('owner', SLUG, accountingOn, false))).toEqual([])
  })

  it('la contadora ve SOLO esta entrada', () => {
    const groups = resolveNavGroups('accountant', SLUG, accountingOn, false, ACCOUNTANT)
    expect(groups.flatMap((g) => g.items.map((i) => i.label))).toEqual(['Administración'])
  })

  it('el encargado la ve por su rol, si la base le da compras y pagos (01/12/2026)', () => {
    const ENCARGADO: AccountingAccess = {
      ...NONE,
      enabled: true,
      setUp: true,
      buyRead: true,
      buyWrite: true,
      scope: 'purchases',
    }
    expect(
      adminEntries(resolveNavGroups('cashier', SLUG, accountingOn, false, ENCARGADO)).map(
        (item) => item.key,
      ),
    ).toEqual(['administracion'])
    // Sin lo que dice la base (el bar no la configuró), nada.
    expect(adminEntries(resolveNavGroups('cashier', SLUG, accountingOn, false, NONE))).toEqual([])
  })

  it('el resto de los roles no la ve aunque el objeto diga que sí', () => {
    for (const role of ['editor', 'host', 'waiter', 'kitchen'] as const) {
      expect(
        adminEntries(resolveNavGroups(role, SLUG, accountingOn, false, OWNER_WITH_ACCESS)),
      ).toEqual([])
    }
  })
})

describe('menú: Administración queda resaltada en toda la sección', () => {
  const owner = resolveNavGroups('owner', SLUG, accountingOn, false, OWNER_WITH_ACCESS)
  const accountant = resolveNavGroups('accountant', SLUG, accountingOn, false, ACCOUNTANT)
  const PAGES = [
    '/hub/administracion',
    '/hub/administracion?accion=gasto',
    '/hub/administracion/compras?tab=proveedores',
    '/hub/administracion/compras/proveedores/abc',
    '/hub/administracion/gastos-fijos',
    // «Completar la planilla» (tanda 2): una sub-pantalla de Gastos fijos.
    '/hub/administracion/gastos-fijos/completar',
    '/hub/administracion/compras/gastos-fijos/nuevo',
    '/hub/administracion/ventas/cierre',
    '/hub/administracion/cajas/abc',
    '/hub/administracion/libros',
    '/hub/administracion/libros/diario',
    '/hub/administracion/libros/iva-compras',
    // «Fin de mes»: tiene su renglón en la barra de la sección, pero en el menú sigue siendo
    // la misma y única entrada.
    '/hub/administracion/libros/cierres',
    '/hub/administracion/libros/cierres?mes=2026-09',
    '/hub/administracion/plan-de-cuentas/importar',
    '/hub/administracion/comprobantes/abc',
    '/hub/administracion/asientos/abc',
    '/hub/administracion/ajustes',
    '/hub/administracion/configurar',
  ]

  it('para el dueño, cualquier pantalla de Administración resalta sólo Administración', () => {
    for (const url of PAGES) {
      expect(activeLabels(url, owner), url).toEqual(['Administración'])
    }
  })

  it('para la contadora, igual', () => {
    for (const url of PAGES) {
      expect(activeLabels(url, accountant), url).toEqual(['Administración'])
    }
  })

  it('matchea por segmento: /administracion-vieja no es la sección', () => {
    expect(activeLabels('/hub/administracion-vieja', owner)).toEqual([])
  })

  it('«Fin de mes» no suma una entrada al menú: es de la barra de la sección, no del sidebar', () => {
    for (const groups of [owner, accountant]) {
      const labels = groups.flatMap((g) => g.items.map((i) => i.label))
      expect(labels).not.toContain('Fin de mes')
      expect(adminEntries(groups)).toHaveLength(1)
    }
  })
})

describe('⌘K: los nombres nuevos de Administración', () => {
  const entries = commandEntries.filter((e) => e.group === 'Administración')
  const hrefOf = (label: string) => entries.find((e) => e.label === label)?.href('hub')

  it('cada cosa se busca con el nombre que tiene en pantalla', () => {
    expect(hrefOf('Compra')).toBe('/hub/administracion/compras/nueva')
    expect(hrefOf('Compra y pago')).toBe('/hub/administracion/compras/nueva?modo=pago')
    expect(hrefOf('Pago')).toBe('/hub/administracion?accion=pagar')
    expect(hrefOf('Plan de la semana')).toBe('/hub/administracion/compras/semana')
    expect(hrefOf('Sueldos')).toBe('/hub/administracion/sueldos')
    expect(hrefOf('Sumas y saldos')).toBe('/hub/administracion/libros/sumas-y-saldos')
    expect(hrefOf('Mayor')).toBe('/hub/administracion/libros/mayor')
    expect(hrefOf('Asiento manual')).toBe('/hub/administracion/libros/asiento-manual')
    expect(hrefOf('Impuestos')).toBe('/hub/administracion/ajustes?tab=impuestos')
    expect(hrefOf('Cierre de mes')).toBe('/hub/administracion/libros/cierres')
    expect(hrefOf('Puesta en marcha')).toBe('/hub/administracion/guias/como-arrancar')
  })

  it('no quedan los nombres de antes, pero se siguen encontrando por esas palabras', () => {
    const labels = entries.map((e) => e.label)
    for (const old of [
      'Nuevo gasto',
      'Pagar',
      'Registrar un cobro',
      'Mover plata',
      'Cargar una compra que debo',
      'Otro ingreso o egreso',
      'Cajas y bancos',
      'Cerrar el mes',
      'Paquete del mes',
      'Cómo arrancar con Administración',
    ]) {
      expect(labels, old).not.toContain(old)
    }
    const found = (id: string, word: string) =>
      expect(entries.find((e) => e.id === id)?.keywords, word).toContain(word)
    found('acc-transfer', 'mover plata')
    found('acc-new-expense', 'gasto')
    found('acc-month-closes', 'cerrar')
    found('acc-getting-started', 'cómo arrancar')
    found('acc-projection', 'proyeccion')
    found('acc-projection', 'objetivo')
  })

  it('la contadora encuentra el asiento manual: también lo graba', () => {
    const entry = entries.find((e) => e.id === 'acc-manual-entry')
    expect(entry?.roles).toEqual(['owner', 'accountant'])
    expect(entry?.accounting).toBe('read')
  })

  it('un id por entrada', () => {
    const ids = commandEntries.map((e) => e.id)
    expect(new Set(ids).size).toBe(ids.length)
  })
})
