import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  gateAllows,
  type NavViewer,
  type ResolvedNavGroup,
  resolveNavGroups,
} from '@/components/shell/nav-config'
import {
  FEATURE_KEYS,
  type FeatureKey,
  getTenantFeatures,
  type TenantFeatures,
} from '@/lib/platform/features'
import { canAccessManagerPath, SCOPED_MANAGER_ROLES } from '@/lib/tenant/roles'
import type { AccountingAccess } from '@/lib/tenant/types'

const SLUG = 'hub'
const allOff: TenantFeatures = getTenantFeatures({ feature_flags: {} })
const withFeature = (key: FeatureKey): TenantFeatures => ({ ...allOff, [key]: true })
/** Lo que tiene prendido HUB hoy. */
const HUB: TenantFeatures = getTenantFeatures({ feature_flags: { reviews: true } })
const HUB_WITH_ACCOUNTING: TenantFeatures = { ...HUB, accounting: true }

const OWNER_WITH_ACCESS: AccountingAccess = {
  enabled: true,
  setUp: true,
  read: true,
  write: true,
  admin: true,
  canSetUp: false,
}
const ACCOUNTANT: AccountingAccess = { ...OWNER_WITH_ACCESS, write: false, admin: false }

function clusters(groups: ResolvedNavGroup[]): string[] {
  return groups.map((g) => g.label)
}
function cluster(groups: ResolvedNavGroup[], label: string) {
  return groups.find((g) => g.label === label)
}
function itemLabels(groups: ResolvedNavGroup[], groupLabel: string): string[] {
  return cluster(groups, groupLabel)?.items.map((i) => i.label) ?? []
}
/** Todas las entradas, en el orden en que se ven (la anclada al fondo, última). */
function entries(groups: ResolvedNavGroup[]): string[] {
  return groups.flatMap((g) => g.items.map((i) => i.label))
}
function entry(groups: ResolvedNavGroup[], label: string) {
  return groups.flatMap((g) => g.items).find((i) => i.label === label)
}

// 15/11/2026: Operativo, Calendario y Ventas online son pestañas de Reservas, y Club de Clientes.
const OWNER_ENTRIES = [
  'Resumen',
  'Reservas',
  'Clientes',
  'Mensajería',
  'Carta',
  'Marketing',
  'Estadísticas',
  'Configuración',
]

describe('resolveNavGroups — una entrada por sección, por rol', () => {
  it('dueño (flags de HUB): 8 entradas en bloques, Configuración anclada al fondo', () => {
    const groups = resolveNavGroups('owner', SLUG, HUB, false)
    expect(entries(groups)).toEqual(OWNER_ENTRIES)
    expect(clusters(groups)).toEqual(['Inicio', 'Agenda y clientes', 'Negocio', 'Ajustes'])
    expect(itemLabels(groups, 'Inicio')).toEqual(['Resumen'])
    expect(itemLabels(groups, 'Agenda y clientes')).toEqual(['Reservas', 'Clientes', 'Mensajería'])
    expect(itemLabels(groups, 'Negocio')).toEqual(['Carta', 'Marketing', 'Estadísticas'])
    expect(groups.filter((g) => g.pinned).map((g) => g.label)).toEqual(['Ajustes'])
    expect(itemLabels(groups, 'Ajustes')).toEqual(['Configuración'])
  })

  it('Reservas y Clientes llevan sus pestañas (las otras partes de la sección)', () => {
    const groups = resolveNavGroups('owner', SLUG, HUB, false)
    expect(entry(groups, 'Reservas')?.section).toBe('reservas')
    expect(entry(groups, 'Clientes')?.section).toBe('clientes')
    for (const gone of ['Operativo', 'Calendario', 'Ventas online', 'Club']) {
      expect(entries(groups)).not.toContain(gone)
    }
  })

  it('dueño sin Administración: ni con el flag apagado ni con el flag pero sin acceso', () => {
    expect(entries(resolveNavGroups('owner', SLUG, HUB, false, OWNER_WITH_ACCESS))).toEqual(
      OWNER_ENTRIES,
    )
    expect(entries(resolveNavGroups('owner', SLUG, HUB_WITH_ACCOUNTING, false))).toEqual(
      OWNER_ENTRIES,
    )
  })

  it('dueño con acceso a Administración: una sola entrada más, en la Gestión', () => {
    const groups = resolveNavGroups('owner', SLUG, HUB_WITH_ACCOUNTING, false, OWNER_WITH_ACCESS)
    expect(itemLabels(groups, 'Gestión')).toEqual(['Administración'])
    expect(entries(groups)).toHaveLength(OWNER_ENTRIES.length + 1)
  })

  it('host (anfitrión): Reservas (con sus cuatro pestañas), Mis números y Tareas — nada del dueño', () => {
    const groups = resolveNavGroups('host', SLUG, HUB, false)
    expect(entries(groups)).toEqual(['Reservas', 'Mis números', 'Tareas'])
    expect(clusters(groups)).toEqual(['Agenda y clientes', 'Negocio'])
    expect(entry(groups, 'Tareas')?.href).toBe('/hub/tareas')
    expect(entry(groups, 'Reservas')?.activePaths).toEqual([
      '/hub/operativo',
      '/hub/eventos/programados',
      '/hub/ventas-online',
    ])
    expect(entry(groups, 'Mis números')?.href).toBe('/hub/mis-numeros')
  })

  it('editor (contenido): Carta («Ver carta» vive en la página) y Tareas', () => {
    const groups = resolveNavGroups('editor', SLUG, HUB, false)
    expect(entries(groups)).toEqual(['Carta', 'Tareas'])
    expect(entry(groups, 'Tareas')?.href).toBe('/hub/tareas')
    expect(entry(groups, 'Carta')?.href).toBe('/hub/menu')
  })

  it('contadora: sólo Administración', () => {
    const groups = resolveNavGroups('accountant', SLUG, HUB_WITH_ACCOUNTING, false, ACCOUNTANT)
    expect(entries(groups)).toEqual(['Administración'])
  })

  it('la cocina no ve el workspace manager (el proxy la manda a /salon)', () => {
    expect(resolveNavGroups('kitchen', SLUG, HUB, true, OWNER_WITH_ACCESS)).toEqual([])
  })

  it('el mozo, solo el Operativo (para recepcionar) y la vuelta al salón (01/12/2026)', () => {
    const items = resolveNavGroups('waiter', SLUG, HUB, true, OWNER_WITH_ACCESS).flatMap(
      (g) => g.items,
    )
    expect(items.map((item) => [item.key, item.href])).toEqual([
      ['operativo', '/hub/operativo'],
      ['salon', '/hub/salon'],
    ])
  })

  it('el encargado, que entra a Compras y pagos, tiene a mano la vuelta al salón (01/12/2026)', () => {
    const groups = resolveNavGroups('cashier', SLUG, HUB, true, OWNER_WITH_ACCESS)
    expect(groups.flatMap((g) => g.items.map((item) => [item.key, item.href]))).toEqual(
      expect.arrayContaining([['salon', '/hub/salon']]),
    )
    // Ni el Resumen ni nada que sea del dueño.
    expect(groups.flatMap((g) => g.items.map((item) => item.key))).not.toContain('resumen')
  })
})

describe('resolveNavGroups — sin desplegables', () => {
  it('ni grupos plegables ni sub-ítems: sólo las claves de una entrada plana', () => {
    const groups = resolveNavGroups('owner', SLUG, HUB_WITH_ACCOUNTING, true, OWNER_WITH_ACCESS)
    for (const g of groups) {
      for (const key of Object.keys(g)) {
        expect(['label', 'items', 'pinned']).toContain(key)
      }
      for (const item of g.items) {
        for (const key of Object.keys(item)) {
          // `key` y `short` son de la barra de abajo del celular (la clave que guarda la cookie y el
          // nombre corto): datos de la misma entrada, no sub-ítems.
          expect([
            'key',
            'label',
            'short',
            'href',
            'iconKey',
            'exact',
            'newTab',
            'activePaths',
            'section',
          ]).toContain(key)
        }
      }
    }
  })

  it('las partes de cada sección ya no son entradas del menú (son pestañas de la página)', () => {
    const all = entries(
      resolveNavGroups('owner', SLUG, HUB_WITH_ACCOUNTING, true, OWNER_WITH_ACCESS),
    )
    for (const gone of [
      'Personas',
      'Todos',
      'Walk-in',
      'Acreditar',
      'QR del club',
      'Ver carta',
      'Club de beneficios',
      'Puntos y niveles',
      'Aliados',
      'Bienvenida',
      'Punch cards',
      'Tareas',
      'Link de Instagram',
      'Páginas',
      'Cómo nos fue',
      'Señas',
      'Comisiones',
      'Reseñas',
      'Documentación',
      'Compras y proveedores',
      'Compras y pagos',
      'Gastos fijos',
      'Ventas y clientes',
      'Cajas y bancos',
      'Libros',
      'Plan de cuentas',
    ]) {
      expect(all).not.toContain(gone)
    }
  })

  it('hrefs únicos y sin query: una entrada = una sección', () => {
    const groups = resolveNavGroups('owner', SLUG, HUB_WITH_ACCOUNTING, true, OWNER_WITH_ACCESS)
    const hrefs = groups.flatMap((g) => g.items.map((i) => i.href))
    expect(new Set(hrefs).size).toBe(hrefs.length)
    expect(hrefs.filter((h) => h.includes('?'))).toEqual([])
  })
})

describe('resolveNavGroups — hrefs, íconos y rutas de cada sección', () => {
  const groups = resolveNavGroups('owner', SLUG, HUB_WITH_ACCOUNTING, false, OWNER_WITH_ACCESS)

  it('resuelve los hrefs con el slug', () => {
    expect(entry(groups, 'Resumen')?.href).toBe('/hub')
    expect(entry(groups, 'Resumen')?.exact).toBe(true)
    expect(entry(groups, 'Mensajería')?.href).toBe('/hub/mensajeria')
    expect(entry(groups, 'Reservas')?.href).toBe('/hub/reservas')
    expect(entry(groups, 'Clientes')?.href).toBe('/hub/clientes')
    expect(entry(groups, 'Carta')?.href).toBe('/hub/menu')
    expect(entry(groups, 'Marketing')?.href).toBe('/hub/tareas')
    expect(entry(groups, 'Estadísticas')?.href).toBe('/hub/estadisticas')
    expect(entry(groups, 'Administración')?.href).toBe('/hub/administracion')
    expect(entry(groups, 'Configuración')?.href).toBe('/hub/configuracion')
  })

  it('las otras rutas de cada sección también la resaltan (activePaths con el slug)', () => {
    expect(entry(groups, 'Reservas')?.activePaths).toEqual([
      '/hub/operativo',
      '/hub/eventos/programados',
      '/hub/ventas-online',
    ])
    expect(entry(groups, 'Clientes')?.activePaths).toEqual(['/hub/club'])
    expect(entry(groups, 'Marketing')?.activePaths).toEqual([
      '/hub/enlaces',
      '/hub/paginas',
      '/hub/entradas',
    ])
    expect(entry(groups, 'Estadísticas')?.activePaths).toEqual(['/hub/reviews'])
    // «Hoy en vivo» es el detalle del Resumen; Sucursales y el Plano se abren desde Configuración.
    expect(entry(groups, 'Resumen')?.activePaths).toEqual(['/hub/local/hoy'])
    expect(entry(groups, 'Configuración')?.activePaths).toEqual([
      '/hub/local/sucursales',
      '/hub/local/mesas',
    ])
  })

  it('cada entrada conserva el ícono de siempre', () => {
    const icons = Object.fromEntries(
      groups.flatMap((g) => g.items).map((i) => [i.label, i.iconKey]),
    )
    expect(icons).toEqual({
      Resumen: 'LayoutDashboard',
      Mensajería: 'MessageCircle',
      Reservas: 'CalendarCheck',
      Clientes: 'Users',
      Carta: 'UtensilsCrossed',
      Marketing: 'ListChecks',
      Estadísticas: 'BarChart3',
      Administración: 'Landmark',
      Configuración: 'Settings2',
    })
  })
})

describe('resolveNavGroups — bloque Salón (el punto de venta)', () => {
  it('el dueño sin punto de venta NO ve el bloque Salón', () => {
    expect(cluster(resolveNavGroups('owner', SLUG, allOff, false), 'Salón')).toBeUndefined()
  })

  it('con el punto de venta: una sola entrada, que abre el salón en otra pestaña', () => {
    const groups = resolveNavGroups('owner', SLUG, withFeature('pos'), false)
    expect(itemLabels(groups, 'Salón')).toEqual(['Salón en vivo'])
    expect(entry(groups, 'Salón en vivo')?.href).toBe('/hub/salon')
    expect(entry(groups, 'Salón en vivo')?.newTab).toBe(true)
  })

  it('el superadmin la ve aunque esté apagado, antes de Configuración', () => {
    const groups = resolveNavGroups('owner', SLUG, allOff, true)
    expect(itemLabels(groups, 'Salón')).toEqual(['Salón en vivo'])
    // Compras (con su feature) también la ve el superadmin: va en la Gestión, antes del Salón.
    expect(clusters(groups)).toEqual([
      'Inicio',
      'Agenda y clientes',
      'Negocio',
      'Gestión',
      'Salón',
      'Ajustes',
    ])
  })

  it('lo que tenía el servicio de mesa anterior ya no está en el menú de nadie', () => {
    // Retirado el 18/11/2026. Sucursales, Plano y «Hoy en vivo» siguen existiendo, pero se llega
    // desde Configuración y desde el Resumen: no son entradas del menú.
    const all = entries(resolveNavGroups('owner', SLUG, withFeature('pos'), true))
    for (const gone of [
      'Cocina',
      'Hoy en vivo',
      'Sucursales',
      'Plano y QRs de mesa',
      'Auto-aceptación',
    ]) {
      expect(all).not.toContain(gone)
    }
  })

  it('ningún rol acotado ve el bloque Salón ni las secciones del dueño', () => {
    for (const role of ['editor', 'host'] as const) {
      const all = entries(resolveNavGroups(role, SLUG, allOff, true))
      for (const ownerOnly of ['Mensajería', 'Clientes', 'Club', 'Marketing', 'Estadísticas']) {
        expect(all).not.toContain(ownerOnly)
      }
      expect(all).not.toContain('Salón en vivo')
      expect(all).not.toContain('Configuración')
    }
  })
})

// ── Lo que el menú muestra se puede abrir ──────────────────────────────────

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const ALL_ON = Object.fromEntries(FEATURE_KEYS.map((key) => [key, true])) as TenantFeatures
/** Los segmentos después del slug (`/hub/eventos/programados` → ['eventos', 'programados']). */
const rest = (href: string) => (href.split('?')[0] ?? href).split('/').filter(Boolean).slice(1)

describe('resolveNavGroups — cada entrada lleva a una página que ese rol puede abrir', () => {
  it('host, editor y contadora: el proxy les abre todo lo que ven (nunca rebotan a su home)', () => {
    for (const role of SCOPED_MANAGER_ROLES) {
      // El peor caso: todo prendido, superadmin y acceso total a Administración.
      const items = resolveNavGroups(role, SLUG, ALL_ON, true, OWNER_WITH_ACCESS).flatMap(
        (g) => g.items,
      )
      expect(items.length, role).toBeGreaterThan(0)
      for (const item of items) {
        for (const href of [item.href, ...(item.activePaths ?? [])]) {
          expect(canAccessManagerPath(role, rest(href)), `${role} → ${href}`).toBe(true)
        }
      }
    }
  })

  it('ningún href ni activePath apunta a una ruta que no existe', () => {
    const groups = resolveNavGroups('owner', SLUG, ALL_ON, true, OWNER_WITH_ACCESS)
    const missing: string[] = []
    for (const item of groups.flatMap((g) => g.items)) {
      for (const href of [item.href, ...(item.activePaths ?? [])]) {
        const page = (group: string) =>
          join(ROOT, 'app', group, '[tenantSlug]', ...rest(href), 'page.tsx')
        if (!existsSync(page('(manager)')) && !existsSync(page('(salon)'))) missing.push(href)
      }
    }
    expect(missing).toEqual([])
  })
})

describe('gateAllows — la puerta que comparten el menú y las pestañas de sección', () => {
  const v = (over: Partial<NavViewer> = {}): NavViewer => ({
    role: 'owner',
    features: allOff,
    isPlatformAdmin: false,
    accounting: { ...OWNER_WITH_ACCESS, enabled: false, read: false },
    ...over,
  })

  it('sin puertas pasa siempre; con roles (también readonly) mira el rol', () => {
    expect(gateAllows({}, v({ role: 'kitchen' }))).toBe(true)
    const roles: readonly ('owner' | 'host')[] = ['owner', 'host']
    expect(gateAllows({ roles }, v({ role: 'host' }))).toBe(true)
    expect(gateAllows({ roles }, v({ role: 'editor' }))).toBe(false)
  })

  it('el superadmin saltea las features, salvo Administración', () => {
    expect(gateAllows({ feature: 'reviews' }, v())).toBe(false)
    expect(gateAllows({ feature: 'reviews' }, v({ isPlatformAdmin: true }))).toBe(true)
    expect(gateAllows({ feature: 'accounting' }, v({ isPlatformAdmin: true }))).toBe(false)
  })

  it('Administración: `read` pide lectura; `read_or_setup` también deja pasar al que configura', () => {
    const features = { ...allOff, accounting: true }
    const setUp = { ...OWNER_WITH_ACCESS, setUp: false, read: false, canSetUp: true }
    expect(gateAllows({ accounting: 'read' }, v({ features, accounting: setUp }))).toBe(false)
    expect(gateAllows({ accounting: 'read_or_setup' }, v({ features, accounting: setUp }))).toBe(
      true,
    )
    // Falla cerrado si el objeto viene armado a mano sin `enabled`.
    expect(
      gateAllows(
        { accounting: 'read' },
        v({ features, accounting: { ...OWNER_WITH_ACCESS, enabled: false } }),
      ),
    ).toBe(false)
  })
})
