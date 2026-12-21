import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  activeSectionTab,
  CLIENTES_ORIGENES,
  type ResolvedSection,
  resolveSection,
  SECTION_TABS,
  type SectionKey,
  type SectionViewer,
  sectionBarVisible,
  sectionNeedsViewer,
  sectionViewer,
} from '@/components/shell/section-tabs-config'
import { getTenantFeatures, type TenantFeatures } from '@/lib/platform/features'
import { canOpenPanelPath } from '@/lib/tenant/permissions'
import { type AccountingAccess, TENANT_ROLES, type TenantRole } from '@/lib/tenant/types'
import { viewerAs } from './_permissions'

/**
 * Las pestañas de sección (07/10/2026): el sidebar quedó con una entrada por sección y las
 * partes de cada una pasaron a pestañas arriba de la página. Acá: qué ve cada uno, cuál queda
 * marcada en cada URL y que nada de lo que salió del menú se quedó sin camino.
 */

const SLUG = 'hub'
const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const TENANT_DIR = join(ROOT, 'app/(manager)/[tenantSlug]')

const allOff: TenantFeatures = getTenantFeatures({ feature_flags: {} })
const allOn: TenantFeatures = Object.fromEntries(
  Object.keys(allOff).map((key) => [key, true]),
) as TenantFeatures

const NO_ACCESS: AccountingAccess = {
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
const ACCOUNTANT_ACCESS: AccountingAccess = { ...OWNER_WITH_ACCESS, write: false, admin: false }
const OWNER_CAN_SET_UP: AccountingAccess = { ...NO_ACCESS, enabled: true, canSetUp: true }
const OWNER_WITHOUT_ACCESS: AccountingAccess = { ...NO_ACCESS, enabled: true, setUp: true }

/** Quién mira, con lo que trae de fábrica su rol (si no se le pasan otros permisos). */
function viewer(over: Partial<SectionViewer> = {}): SectionViewer {
  return {
    ...viewerAs(over.role ?? 'owner'),
    features: allOff,
    isPlatformAdmin: false,
    accounting: NO_ACCESS,
    ...over,
  }
}

const labels = (section: ResolvedSection) => section.tabs.map((t) => t.label)
const hrefs = (section: ResolvedSection) => section.tabs.map((t) => t.href)

describe('pestañas de sección: qué ve cada uno', () => {
  it('Clientes: Personas y Club, cada una con su permiso', () => {
    // «Acreditar» y «QR del club» dejaron de ser pestañas (18/11/2026): son botones de Personas
    // («Sumar puntos») y del Club («QR del club»).
    expect(sectionNeedsViewer('clientes')).toBe(true)
    expect(resolveSection('clientes', SLUG).tabs).toEqual([])
    expect(labels(resolveSection('clientes', SLUG, viewer({ role: 'host' })))).toEqual([])
    expect(labels(resolveSection('clientes', SLUG, viewer(viewerAs('host', ['club']))))).toEqual([
      'Club',
    ])
    const section = resolveSection('clientes', SLUG, viewer())
    expect(section.label).toBe('Secciones de Clientes')
    expect(labels(section)).toEqual(['Personas', 'Club'])
    expect(hrefs(section)).toEqual(['/hub/clientes', '/hub/club'])
    expect(section.showWhenNoneActive).toBe(false)
  })

  it('Reservas: la lista, el Operativo, el Calendario y las Ventas online (dueño y anfitriona)', () => {
    expect(sectionNeedsViewer('reservas')).toBe(true)
    for (const role of ['owner', 'host'] as const) {
      const section = resolveSection('reservas', SLUG, viewer({ role }))
      expect(section.label).toBe('Secciones de Reservas')
      expect(section.width).toBe('wide')
      expect(labels(section)).toEqual(['Reservas', 'Operativo', 'Calendario', 'Ventas online'])
      expect(hrefs(section)).toEqual([
        '/hub/reservas',
        '/hub/operativo',
        '/hub/eventos/programados',
        '/hub/ventas-online',
      ])
    }
    // Sin saber quién mira, nada (falla cerrado), y el editor no ve ninguna.
    expect(resolveSection('reservas', SLUG).tabs).toEqual([])
    expect(resolveSection('reservas', SLUG, viewer({ role: 'editor' })).tabs).toEqual([])
  })

  it('Reservas: el alta y la ficha de una reserva van sin barra; el Operativo y sus días, con', () => {
    const tabs = resolveSection('reservas', SLUG, viewer({ role: 'owner' })).tabs
    expect(activeSectionTab(tabs, '/hub/reservas')).toBe('reservas')
    expect(activeSectionTab(tabs, '/hub/reservas/nuevo')).toBeNull()
    expect(activeSectionTab(tabs, '/hub/reservas/abc')).toBeNull()
    expect(activeSectionTab(tabs, '/hub/operativo')).toBe('operativo')
    expect(activeSectionTab(tabs, '/hub/eventos/programados/abc')).toBe('calendario')
    expect(activeSectionTab(tabs, '/hub/ventas-online/funciones')).toBe('ventas')
  })

  describe('Costos: una pestaña en el Resumen y tres en Compras (pedido de un socio, 17/12/2026)', () => {
    const on = (keys: Array<keyof TenantFeatures>): TenantFeatures => ({
      ...allOff,
      ...Object.fromEntries(keys.map((key) => [key, true])),
    })

    it('Resumen: «En vivo» con el punto de venta y «Ganancia» con Costos; las dos son del dueño', () => {
      expect(labels(resolveSection('inicio', SLUG, viewer()))).toEqual(['Resumen'])
      expect(labels(resolveSection('inicio', SLUG, viewer({ features: on(['pos']) })))).toEqual([
        'Resumen',
        'En vivo',
      ])
      const full = resolveSection('inicio', SLUG, viewer({ features: on(['pos', 'costs']) }))
      expect(labels(full)).toEqual(['Resumen', 'En vivo', 'Ganancia'])
      expect(hrefs(full)).toEqual(['/hub', '/hub/local/hoy', '/hub/ganancia'])
      // Lo vendido y lo que deja no es de quien lleva las fichas: aunque tenga el permiso, no ve la pestaña.
      const chef = viewer({
        ...viewerAs('editor', ['costs']),
        features: on(['pos', 'costs']),
      })
      expect(labels(resolveSection('inicio', SLUG, chef))).toEqual([])
    })

    it('Compras: con Costos prendido se suman Precios, Preparaciones y Fichas técnicas, en ese orden', () => {
      const before = resolveSection('compras', SLUG, viewer({ features: on(['purchasing']) }))
      expect(labels(before)).toEqual(['Pedidos', 'Insumos', 'Recetas', 'Proveedores'])
      const after = resolveSection(
        'compras',
        SLUG,
        viewer({ features: on(['purchasing', 'costs']) }),
      )
      expect(labels(after)).toEqual([
        'Pedidos',
        'Insumos',
        'Recetas',
        'Proveedores',
        'Precios',
        'Preparaciones',
        'Fichas técnicas',
      ])
      expect(hrefs(after).slice(4)).toEqual([
        '/hub/compras/precios',
        '/hub/compras/preparaciones',
        '/hub/compras/fichas',
      ])
    })

    it('quien tiene solo el permiso de Costos ve sus tres pestañas, sin lo de comprar', () => {
      const chef = viewer({
        ...viewerAs('editor', ['costs']),
        features: on(['purchasing', 'costs']),
      })
      const section = resolveSection('compras', SLUG, chef)
      expect(labels(section)).toEqual(['Precios', 'Preparaciones', 'Fichas técnicas'])
      const rest = (href: string) => href.split('/').filter(Boolean).slice(1)
      for (const tab of section.tabs)
        expect(canOpenPanelPath(chef, rest(tab.href)), tab.href).toBe(true)
      // …y no entra a lo que es de Compras ni a lo vendido.
      expect(canOpenPanelPath(chef, ['compras'])).toBe(false)
      expect(canOpenPanelPath(chef, ['compras', 'insumos'])).toBe(false)
      expect(canOpenPanelPath(chef, ['ganancia'])).toBe(false)
      // El encargado, que compra de fábrica, no ve los costos.
      const buyer = viewer({ ...viewerAs('cashier'), features: on(['purchasing', 'costs']) })
      expect(labels(resolveSection('compras', SLUG, buyer))).not.toContain('Fichas técnicas')
      expect(canOpenPanelPath(buyer, ['compras', 'fichas'])).toBe(false)
    })

    it('la ficha, la planilla y la preparación quedan en su pestaña', () => {
      const all = viewer({ features: on(['purchasing', 'costs', 'pos']) })
      const active = (section: SectionKey, pathname: string) =>
        activeSectionTab(resolveSection(section, SLUG, all).tabs, pathname)
      expect(active('compras', '/hub/compras')).toBe('pedidos')
      expect(active('compras', '/hub/compras/fichas')).toBe('fichas')
      expect(active('compras', '/hub/compras/fichas/nueva')).toBe('fichas')
      expect(active('compras', '/hub/compras/fichas/planilla')).toBe('fichas')
      expect(
        active('compras', '/hub/compras/preparaciones/0b5f0b1e-0000-4000-8000-000000000001'),
      ).toBe('preparaciones')
      expect(active('compras', '/hub/compras/precios')).toBe('precios')
      expect(active('inicio', '/hub/ganancia')).toBe('ganancia')
      expect(active('inicio', '/hub/local/hoy')).toBe('en-vivo')
      expect(active('inicio', '/hub')).toBe('resumen')
    })
  })

  it('Marketing: Tareas, Link de Instagram, Páginas, Entradas y Píxel (los editores van sin barra)', () => {
    // Desde el 15/11/2026 Tareas también es de Contenido y de la anfitriona: la barra pregunta quién mira.
    expect(sectionNeedsViewer('marketing')).toBe(true)
    const section = resolveSection('marketing', SLUG, viewer({ role: 'owner' }))
    expect(labels(section)).toEqual(['Tareas', 'Link de Instagram', 'Páginas', 'Entradas', 'Píxel'])
    expect(hrefs(section)).toEqual([
      '/hub/tareas',
      '/hub/enlaces',
      '/hub/paginas',
      '/hub/entradas',
      '/hub/pixel',
    ])
    expect(section.tabs.find((t) => t.value === 'paginas')?.exact).toBe(true)
    expect(section.tabs.find((t) => t.value === 'entradas')?.exact).toBe(true)
    expect(section.tabs.find((t) => t.value === 'pixel')?.exact).toBe(true)
  })

  describe('Estadísticas: Reseñas con la misma regla que tenía el menú', () => {
    // «Clientes» era una solapa adentro de «Resumen» hasta el 18/11/2026.
    const BASE = ['Resumen', 'Clientes', 'Cómo nos fue', 'Señas', 'Comisiones']

    it('las cinco de siempre, en orden y con sus rutas', () => {
      expect(sectionNeedsViewer('estadisticas')).toBe(true)
      const section = resolveSection('estadisticas', SLUG, viewer())
      expect(labels(section)).toEqual(BASE)
      expect(hrefs(section)).toEqual([
        '/hub/estadisticas',
        '/hub/estadisticas/clientes',
        '/hub/estadisticas/como-nos-fue',
        '/hub/estadisticas/senas',
        '/hub/estadisticas/comisiones',
      ])
      expect(section.tabs[0]?.exact).toBe(true)
    })

    it('con «reviews» prendida aparece Reseñas al final', () => {
      const section = resolveSection(
        'estadisticas',
        SLUG,
        viewer({ features: { ...allOff, reviews: true } }),
      )
      expect(labels(section)).toEqual([...BASE, 'Reseñas'])
      expect(section.tabs.at(-1)?.href).toBe('/hub/reviews')
    })

    it('el superadmin la ve aunque la feature esté apagada', () => {
      const section = resolveSection('estadisticas', SLUG, viewer({ isPlatformAdmin: true }))
      expect(labels(section)).toContain('Reseñas')
    })

    it('de fábrica es toda del dueño; a un rol se le puede dar solo «Cómo nos fue»', () => {
      const features = { ...allOff, reviews: true }
      expect(
        labels(resolveSection('estadisticas', SLUG, viewer({ role: 'host', features }))),
      ).toEqual([])
      expect(
        labels(
          resolveSection(
            'estadisticas',
            SLUG,
            viewer({ ...viewerAs('cashier', ['event_results']), features }),
          ),
        ),
      ).toEqual(['Cómo nos fue'])
    })

    it('sin saber quién mira no sale nada (falla cerrado)', () => {
      expect(labels(resolveSection('estadisticas', SLUG))).toEqual([])
      expect(labels(resolveSection('estadisticas', SLUG, null))).toEqual([])
    })
  })

  describe('Administración: las puertas de los seis ítems que tenía el menú, más «Importar» y «Gastos fijos»', () => {
    const ALL = [
      'Resumen',
      'Compras y pagos',
      'Gastos y sueldos',
      'Ventas',
      'Caja',
      'Importar',
      'Contabilidad',
      'Plan de cuentas',
    ]
    const accountingOn: TenantFeatures = { ...allOff, accounting: true, books: true }

    it('dueño con acceso: las ocho, con sus rutas; Resumen exacta', () => {
      const section = resolveSection(
        'administracion',
        SLUG,
        viewer({ features: accountingOn, accounting: OWNER_WITH_ACCESS }),
      )
      expect(section.label).toBe('Secciones de Administración')
      expect(labels(section)).toEqual(ALL)
      expect(hrefs(section)).toEqual([
        '/hub/administracion',
        '/hub/administracion/compras',
        '/hub/administracion/gastos-fijos',
        '/hub/administracion/ventas',
        '/hub/administracion/cajas',
        '/hub/administracion/importar',
        '/hub/administracion/libros',
        '/hub/administracion/plan-de-cuentas',
      ])
      // «Gastos y sueldos» va justo después de «Compras y pagos» y, en el celular, se acorta.
      expect(section.tabs[1]).toMatchObject({ value: 'compras', shortLabel: 'Compras' })
      expect(section.tabs[2]).toMatchObject({ value: 'gastos-fijos', shortLabel: 'Gastos' })
      expect(section.tabs[0]?.exact).toBe(true)
      expect(section.tabs.slice(1).every((t) => !t.exact)).toBe(true)
      expect(section.showWhenNoneActive).toBe(true)
    })

    it('la contadora ve las mismas ocho (Importar, en solo lectura)', () => {
      const section = resolveSection(
        'administracion',
        SLUG,
        viewer({ role: 'accountant', features: accountingOn, accounting: ACCOUNTANT_ACCESS }),
      )
      expect(labels(section)).toEqual(ALL)
    })

    it('sin contabilidad en el bar (18/12/2026): las mismas, menos los libros y el plan', () => {
      const noBooks: TenantFeatures = { ...accountingOn, books: false }
      const plain = ALL.filter((label) => label !== 'Contabilidad' && label !== 'Plan de cuentas')
      const owner = resolveSection(
        'administracion',
        SLUG,
        viewer({ features: noBooks, accounting: OWNER_WITH_ACCESS }),
      )
      expect(labels(owner)).toEqual(plain)
      expect(hrefs(owner).join(' ')).not.toMatch(/libros|plan-de-cuentas/)
      expect(
        labels(
          resolveSection(
            'administracion',
            SLUG,
            viewer({ role: 'accountant', features: noBooks, accounting: ACCOUNTANT_ACCESS }),
          ),
        ),
      ).toEqual(plain)
    })

    it('el superadmin tampoco ve Contabilidad si el bar la tiene apagada: mira lo mismo que sus dueños', () => {
      const section = resolveSection(
        'administracion',
        SLUG,
        viewer({
          features: { ...accountingOn, books: false },
          accounting: OWNER_WITH_ACCESS,
          isPlatformAdmin: true,
        }),
      )
      expect(labels(section)).not.toContain('Contabilidad')
    })

    it('antes de configurar, quien puede hacerlo solo tiene «Resumen» (la barra no se muestra)', () => {
      const section = resolveSection(
        'administracion',
        SLUG,
        viewer({ features: accountingOn, accounting: OWNER_CAN_SET_UP }),
      )
      expect(labels(section)).toEqual(['Resumen'])
      expect(sectionBarVisible(section, 'resumen')).toBe(false)
    })

    it('sin acceso, con el flag apagado o con otro rol: nada', () => {
      expect(
        resolveSection(
          'administracion',
          SLUG,
          viewer({ features: accountingOn, accounting: OWNER_WITHOUT_ACCESS }),
        ).tabs,
      ).toEqual([])
      expect(
        resolveSection('administracion', SLUG, viewer({ accounting: OWNER_WITH_ACCESS })).tabs,
      ).toEqual([])
      expect(
        resolveSection(
          'administracion',
          SLUG,
          viewer({ role: 'host', features: accountingOn, accounting: OWNER_WITH_ACCESS }),
        ).tabs,
      ).toEqual([])
      expect(resolveSection('administracion', SLUG).tabs).toEqual([])
    })

    it('el superadmin NO saltea el flag de Administración (lo decide la base)', () => {
      const section = resolveSection(
        'administracion',
        SLUG,
        viewer({ isPlatformAdmin: true, accounting: OWNER_WITH_ACCESS }),
      )
      expect(section.tabs).toEqual([])
    })

    it('falla cerrado si el acceso viene armado a mano sin `enabled`', () => {
      const section = resolveSection(
        'administracion',
        SLUG,
        viewer({ features: accountingOn, accounting: { ...OWNER_WITH_ACCESS, enabled: false } }),
      )
      expect(section.tabs).toEqual([])
    })
  })

  it('sectionViewer arma quién mira desde lo que trae requireTenantAccess', () => {
    const v = sectionViewer({
      tenant: { feature_flags: { reviews: true } },
      ...viewerAs('owner'),
      isPlatformAdmin: false,
      accounting: OWNER_WITH_ACCESS,
    })
    expect(v.features.reviews).toBe(true)
    expect(v.features.accounting).toBe(false)
    expect(v.role).toBe('owner')
    expect(v.accounting).toBe(OWNER_WITH_ACCESS)
  })
})

describe('pestaña activa según la URL', () => {
  const full = viewer({ features: allOn, accounting: OWNER_WITH_ACCESS })
  const active = (section: SectionKey, pathname: string) =>
    activeSectionTab(resolveSection(section, SLUG, full).tabs, pathname)

  it('Administración: por prefijo, Resumen exacta; fichas, Ajustes y Configurar sin marca', () => {
    expect(active('administracion', '/hub/administracion')).toBe('resumen')
    expect(active('administracion', '/hub/administracion/')).toBe('resumen')
    expect(active('administracion', '/hub/administracion/compras')).toBe('compras')
    expect(active('administracion', '/hub/administracion/compras/proveedores/p1')).toBe('compras')
    expect(active('administracion', '/hub/administracion/compras/nueva')).toBe('compras')
    // La lista de gastos fijos es pestaña propia; su formulario conserva la ruta de Compras y
    // marca igual «Gastos fijos».
    expect(active('administracion', '/hub/administracion/gastos-fijos')).toBe('gastos-fijos')
    expect(active('administracion', '/hub/administracion/compras/gastos-fijos/nuevo')).toBe(
      'gastos-fijos',
    )
    expect(active('administracion', '/hub/administracion/ventas/clientes/c1')).toBe('ventas')
    expect(active('administracion', '/hub/administracion/ventas/cierre')).toBe('ventas')
    expect(active('administracion', '/hub/administracion/cajas/gasto-bancario')).toBe('cajas')
    expect(active('administracion', '/hub/administracion/importar')).toBe('importar')
    expect(active('administracion', '/hub/administracion/importar/arca')).toBe('importar')
    expect(active('administracion', '/hub/administracion/importar/b1')).toBe('importar')
    expect(active('administracion', '/hub/administracion/libros/subdiarios')).toBe('libros')
    expect(active('administracion', '/hub/administracion/plan-de-cuentas/importar')).toBe(
      'plan-de-cuentas',
    )
    expect(active('administracion', '/hub/administracion/comprobantes/d1')).toBeNull()
    expect(active('administracion', '/hub/administracion/asientos/e1')).toBeNull()
    expect(active('administracion', '/hub/administracion/ajustes')).toBeNull()
    expect(active('administracion', '/hub/administracion/configurar')).toBeNull()
  })

  it('Estadísticas: cada sub-ruta y Reseñas en /reviews', () => {
    expect(active('estadisticas', '/hub/estadisticas')).toBe('resumen')
    expect(active('estadisticas', '/hub/estadisticas/como-nos-fue')).toBe('como-nos-fue')
    expect(active('estadisticas', '/hub/estadisticas/senas')).toBe('senas')
    expect(active('estadisticas', '/hub/estadisticas/comisiones')).toBe('comisiones')
    expect(active('estadisticas', '/hub/estadisticas/comisiones/m1')).toBe('comisiones')
    expect(active('estadisticas', '/hub/reviews')).toBe('resenas')
  })

  it('Clientes: la ficha, el alta y el canje quedan en Personas', () => {
    expect(active('clientes', '/hub/clientes')).toBe('personas')
    expect(active('clientes', '/hub/clientes/c1')).toBe('personas')
    expect(active('clientes', '/hub/clientes/nuevo')).toBe('personas')
    expect(active('clientes', '/hub/clientes/c1/canjear')).toBe('personas')
    expect(active('clientes', '/hub/club')).toBe('club')
    expect(active('clientes', '/hub/club/simular')).toBe('club')
    // Lo del punto de venta vive bajo /local y no es de Clientes.
    expect(active('clientes', '/hub/local/mesas')).toBeNull()
  })

  it('Marketing: el editor de una página o de una película no marca nada', () => {
    expect(active('marketing', '/hub/tareas')).toBe('tareas')
    expect(active('marketing', '/hub/enlaces')).toBe('enlaces')
    expect(active('marketing', '/hub/paginas')).toBe('paginas')
    expect(active('marketing', '/hub/paginas/pg1')).toBeNull()
    expect(active('marketing', '/hub/entradas')).toBe('entradas')
    expect(active('marketing', '/hub/entradas/')).toBe('entradas')
    expect(active('marketing', '/hub/entradas/6f1c2a54-1b2c-4d5e-8f90-1a2b3c4d5e6f')).toBeNull()
  })

  it('prefijo con borde de segmento, sin query ni hash', () => {
    expect(active('clientes', '/hub/clientes-viejos')).toBeNull()
    expect(active('estadisticas', '/hub/estadisticas-2025')).toBeNull()
    expect(active('estadisticas', '/hub/estadisticas/senas?month=2026-10')).toBe('senas')
    expect(active('marketing', '/hub/tareas#semana')).toBe('tareas')
    expect(active('clientes', '/otro/clientes')).toBeNull()
  })

  it('si matchean dos, gana la más específica (no la primera)', () => {
    const tabs = [
      { value: 'padre', href: '/hub/x' },
      { value: 'hija', href: '/hub/x/y' },
    ]
    expect(activeSectionTab(tabs, '/hub/x/y/z')).toBe('hija')
    expect(activeSectionTab(tabs, '/hub/x/w')).toBe('padre')
  })

  it('la barra: Administración se queda sin marca; Marketing se esconde en el editor', () => {
    const admin = resolveSection('administracion', SLUG, full)
    expect(sectionBarVisible(admin, null)).toBe(true)
    const marketing = resolveSection('marketing', SLUG, viewer({ role: 'owner' }))
    expect(sectionBarVisible(marketing, null)).toBe(false)
    expect(sectionBarVisible(marketing, 'paginas')).toBe(true)
    expect(sectionBarVisible(marketing, 'entradas')).toBe(true)
  })
})

describe('Clientes › Personas: el origen es un filtro de la lista', () => {
  it('Todos los orígenes, Reservas y Walk-in, con el segmento que lee la página', () => {
    expect(CLIENTES_ORIGENES.map((o) => o.label)).toEqual([
      'Todos los orígenes',
      'Reservas',
      'Walk-in',
    ])
    expect(CLIENTES_ORIGENES.map((o) => o.segment)).toEqual([null, 'reserva', 'walkin'])
  })
})

describe('nada de lo que salió del menú se quedó sin camino', () => {
  /** Lo que el sidebar tenía como sub-ítems o entradas sueltas hasta el 07/10/2026. */
  const OLD_SIDEBAR_DESTINATIONS = [
    // Clientes › Personas (Todos / Reservas / Walk-in). «Acreditar» y «QR del club» ya no son
    // pantallas: son botones de Personas y del Club.
    '/hub/clientes',
    '/hub/clientes?segment=reserva',
    '/hub/clientes?segment=walkin',
    // Marketing
    '/hub/tareas',
    '/hub/enlaces',
    '/hub/paginas',
    // Negocio › Estadísticas (+ hijos) y Reseñas
    '/hub/estadisticas',
    '/hub/estadisticas/como-nos-fue',
    '/hub/estadisticas/senas',
    '/hub/estadisticas/comisiones',
    '/hub/reviews',
    // Administración (seis ítems)
    '/hub/administracion',
    '/hub/administracion/compras',
    '/hub/administracion/ventas',
    '/hub/administracion/cajas',
    '/hub/administracion/libros',
    '/hub/administracion/plan-de-cuentas',
  ]

  it('cada destino viejo es una pestaña de sección o el filtro de origen de Clientes', () => {
    const full = viewer({ features: allOn, accounting: OWNER_WITH_ACCESS })
    const reachable = new Set<string>([
      ...(Object.keys(SECTION_TABS) as SectionKey[]).flatMap((key) =>
        hrefs(resolveSection(key, SLUG, full)),
      ),
      // Reservas / Walk-in: el filtro «Origen» de la lista arma esta misma URL.
      ...CLIENTES_ORIGENES.map(
        (o) => `/${SLUG}/clientes${o.segment ? `?segment=${o.segment}` : ''}`,
      ),
    ])
    const missing = OLD_SIDEBAR_DESTINATIONS.filter((href) => !reachable.has(href))
    expect(missing).toEqual([])
  })

  it('cada pestaña apunta a una página que existe', () => {
    const missing: string[] = []
    for (const [key, def] of Object.entries(SECTION_TABS)) {
      for (const tab of def.tabs) {
        if (!existsSync(join(TENANT_DIR, tab.path, 'page.tsx'))) missing.push(`${key}: ${tab.path}`)
      }
    }
    expect(missing).toEqual([])
  })

  it('cada página de una pestaña tiene arriba un layout que dibuja la barra de su sección', () => {
    const marker = (key: string) =>
      key === 'administracion' ? "resolveSection('administracion'" : `section="${key}"`
    const unwired: string[] = []
    for (const [key, def] of Object.entries(SECTION_TABS)) {
      for (const tab of def.tabs) {
        // La raíz del bar (el Resumen) no tiene carpeta propia: la barra la dibuja su página.
        if (tab.path === '') {
          const page = join(TENANT_DIR, 'page.tsx')
          if (!readFileSync(page, 'utf8').includes(`resolveSection('${key}'`)) {
            unwired.push(`${key}: (raíz)`)
          }
          continue
        }
        const parts = tab.path.split('/')
        const wired = parts.some((_, i) => {
          const layout = join(TENANT_DIR, ...parts.slice(0, i + 1), 'layout.tsx')
          return existsSync(layout) && readFileSync(layout, 'utf8').includes(marker(key))
        })
        if (!wired) unwired.push(`${key}: ${tab.path}`)
      }
    }
    expect(unwired).toEqual([])
  })
})

describe('pestañas de sección: el proxy deja abrir todo lo que la barra muestra', () => {
  /** Los segmentos después del slug (`/hub/local/captura` → ['local', 'captura']). */
  const rest = (href: string) => href.split('/').filter(Boolean).slice(1)

  it('si un rol llega a alguna página de la sección, puede abrir cada pestaña que ve', () => {
    for (const role of TENANT_ROLES) {
      // El peor caso: todo prendido, superadmin y acceso total a Administración.
      const full = viewer({
        role,
        features: allOn,
        isPlatformAdmin: true,
        accounting: OWNER_WITH_ACCESS,
      })
      for (const key of Object.keys(SECTION_TABS) as SectionKey[]) {
        const tabs = resolveSection(key, SLUG, full).tabs
        const open = tabs.filter((tab) => canOpenPanelPath(full, rest(tab.href)))
        // Ninguna página de la sección le abre: nunca llega a ver la barra.
        if (open.length === 0) continue
        expect(
          open.map((t) => t.value),
          `${role} · ${key}`,
        ).toEqual(tabs.map((t) => t.value))
      }
    }
  })

  it('la contadora solo llega a Administración, la reservista a Reservas y Tareas, Contenido a la Carta y Marketing', () => {
    const reachableSections = (role: TenantRole, accounting: AccountingAccess) =>
      (Object.keys(SECTION_TABS) as SectionKey[]).filter((key) =>
        resolveSection(key, SLUG, viewer({ role, features: allOn, accounting })).tabs.some((tab) =>
          canOpenPanelPath(viewerAs(role), rest(tab.href)),
        ),
      )
    expect(reachableSections('accountant', ACCOUNTANT_ACCESS)).toEqual(['administracion'])
    // La anfitriona llega a Reservas (sus cuatro pestañas son suyas desde siempre).
    expect(reachableSections('host', NO_ACCESS)).toEqual(['reservas', 'marketing'])
    // Tareas de marketing (15/11/2026): Contenido y la anfitriona trabajan el tablero.
    expect(reachableSections('editor', NO_ACCESS)).toEqual(['carta', 'marketing'])
  })

  it('en la Carta: el dueño las cuatro, Contenido sin Promos, y el encargado solo la suya (una pestaña: sin barra)', () => {
    const tabsOf = (role: TenantRole, features?: TenantFeatures) =>
      resolveSection('carta', SLUG, viewer({ role, ...(features ? { features } : {}) }))
    expect(labels(tabsOf('owner', allOn))).toEqual([
      'Carta',
      'Promos',
      'Precios',
      'Cocina y aclaraciones',
    ])
    expect(labels(tabsOf('editor', allOn))).toEqual(['Carta', 'Precios', 'Cocina y aclaraciones'])
    const cashier = tabsOf('cashier', allOn)
    expect(labels(cashier)).toEqual(['Carta'])
    expect(sectionBarVisible(cashier, 'productos')).toBe(false)
    // Sin punto de venta no hay quien aplique una promo ni a dónde mandar un plato: queda la Carta sola.
    expect(labels(tabsOf('owner', { ...allOn, pos: false }))).toEqual(['Carta'])
  })

  it('en Marketing, la reservista ve solo Tareas (una pestaña: sin barra); Contenido, también lo que publica', () => {
    const host = resolveSection('marketing', SLUG, viewer({ role: 'host' }))
    expect(labels(host)).toEqual(['Tareas'])
    expect(sectionBarVisible(host, 'tareas')).toBe(false)
    // 02/12/2026: «contenido, que vea la parte de marketing». Entradas (Mercado Pago) sigue siendo del dueño.
    const editor = resolveSection('marketing', SLUG, viewer({ role: 'editor' }))
    expect(labels(editor)).toEqual(['Tareas', 'Link de Instagram', 'Páginas'])
    expect(sectionBarVisible(editor, 'tareas')).toBe(true)
  })
})
