import { type FeatureKey, getEffectiveFeatures } from '@/lib/platform/features'
import type { AccountingAccess, Tenant, TenantRole } from '@/lib/tenant/types'
import { type AccountingGate, gateAllows, type NavViewer } from './nav-config'
import type { NavIconKey } from './nav-icons'
import type { SectionTabItem } from './section-tabs'

/**
 * Las pestañas de sección del panel: las partes de cada sección, arriba de la página.
 *
 * El sidebar tiene UNA entrada por sección, sin desplegables ni sub-ítems (pedido del dueño,
 * 07/10/2026: «se presta mucho a confusión los desplegables… la idea siempre es que haya la
 * menor cantidad posible»). Lo que antes colgaba de cada entrada vive acá, como pestañas arriba
 * de la página. Club, Mensajería y Configuración ya tenían su navegación propia y no están.
 *
 * Datos puros (sin I/O): los layouts resuelven las pestañas con quién mira (`SectionViewer`) y
 * `SectionTabsBar` marca la activa con la URL. Las reglas de permiso son las mismas que tenían
 * las entradas del sidebar; la página y la base vuelven a decidir todo, esto solo muestra.
 */

export type SectionKey =
  | 'inicio'
  | 'reservas'
  | 'clientes'
  | 'marketing'
  | 'estadisticas'
  | 'administracion'
  | 'compras'

export type SectionTabDef = {
  value: string
  label: string
  /** Etiqueta corta para el celular. */
  shortLabel?: string
  /** Ruta después del slug, sin barra inicial (`clientes`, `administracion/compras`). */
  path: string
  /**
   * `true`: activa solo en esa ruta exacta. Si no, también en sus sub-rutas (la ficha de un
   * cliente queda en «Personas»).
   */
  exact?: boolean
  /** Otras rutas que también son de esta pestaña (pantallas suyas que viven bajo otra ruta). */
  alsoPaths?: readonly string[]
  /** Si está, solo la ven estos roles. */
  roles?: readonly TenantRole[]
  /** Si está, solo con la feature prendida (o si mira un superadmin, salvo `accounting`). */
  feature?: FeatureKey
  /**
   * Administración: el acceso por persona. `read` = quien puede ver los libros (contadora o
   * dueño habilitado); `read_or_setup` = también el dueño que puede hacer la puesta en marcha;
   * `buy` = también quien tiene el nivel «solo compras y pagos» (solo la pestaña de Compras).
   */
  accounting?: AccountingGate
  /**
   * Ícono de la pestaña cuando va suelta en la barra de abajo del celular (la de quien tiene una o dos
   * secciones, como la anfitriona: ahí las pestañas de Reservas son sus pestañas de la barra).
   */
  icon?: NavIconKey
}

export type SectionDef = {
  /** Nombre accesible de la barra: «Secciones de Clientes». */
  label: string
  tabs: readonly SectionTabDef[]
  /**
   * Mostrar la barra aunque la página no sea de ninguna pestaña (sin ninguna marcada). Si no, en
   * esas páginas la barra no aparece.
   */
  showWhenNoneActive?: boolean
  /**
   * `wide`: la barra mide lo que una página ancha (`max-w-screen-2xl`), porque la sección mezcla páginas
   * anchas (el Operativo, el Calendario) con normales; las normales se alinean a su borde izquierdo.
   */
  width?: 'wide'
}

const ACCOUNTING_ROLES: readonly TenantRole[] = ['owner', 'accountant']
/** Reservas (la lista, el Operativo y el Calendario): el dueño, la anfitriona y, desde el 01/12/2026, el encargado. */
const RESERVATION_TAB_ROLES: readonly TenantRole[] = ['owner', 'host', 'cashier']
/** El Operativo, además, el mozo, que también recepciona (01/12/2026). */
const OPERATIVO_TAB_ROLES: readonly TenantRole[] = [...RESERVATION_TAB_ROLES, 'waiter']
/** Compras y pagos: también el encargado, que entra por su rol (01/12/2026). */
const ACCOUNTING_BUY_ROLES: readonly TenantRole[] = ['owner', 'accountant', 'cashier']

export const SECTION_TABS: Readonly<Record<SectionKey, SectionDef>> = {
  // El inicio del dueño (28/11/2026, pedido del dueño: «esto ponlo anidado en Resumen»): el Resumen y,
  // con el punto de venta, las ventas del día en vivo. El Resumen es la raíz del bar (`path: ''`).
  inicio: {
    label: 'Secciones del Resumen',
    tabs: [
      {
        value: 'resumen',
        label: 'Resumen',
        path: '',
        exact: true,
        roles: ['owner'],
        icon: 'LayoutDashboard',
      },
      {
        value: 'en-vivo',
        label: 'En vivo',
        path: 'local/hoy',
        roles: ['owner'],
        feature: 'pos',
        icon: 'Activity',
      },
    ],
  },
  // Quién viene y cuándo (15/11/2026, pedido del dueño: «anidarlas para reducir el ruido visual»):
  // lo que eran cuatro entradas del menú (Reservas, Operativo, Calendario, Ventas online) es una
  // sección. Son las mismas puertas que tenían en el sidebar: dueño y anfitriona. Desde el 01/12/2026 también el
  // encargado (lista, Operativo y Calendario; «Ventas online» no: confirmar transferencias es de la anfitriona).
  reservas: {
    label: 'Secciones de Reservas',
    width: 'wide',
    tabs: [
      // Exacta: el alta (/reservas/nuevo) y la ficha (/reservas/[id]) son formularios con su barra
      // de guardado; las pestañas de arriba no van ahí.
      {
        value: 'reservas',
        label: 'Reservas',
        path: 'reservas',
        exact: true,
        roles: RESERVATION_TAB_ROLES,
        icon: 'CalendarCheck',
      },
      // El tablero de la noche (marcar «Llegó», mesas).
      {
        value: 'operativo',
        label: 'Operativo',
        path: 'operativo',
        roles: OPERATIVO_TAB_ROLES,
        icon: 'MonitorSmartphone',
      },
      // Los eventos del mes; los formatos viven en su propia pestaña adentro de la página
      // (`?tab=eventos`).
      {
        value: 'calendario',
        label: 'Calendario',
        path: 'eventos/programados',
        roles: RESERVATION_TAB_ROLES,
        icon: 'CalendarDays',
      },
      // Las compras de la cartelera, día por día (y «Funciones y cupos»).
      {
        value: 'ventas',
        label: 'Ventas online',
        shortLabel: 'Ventas',
        path: 'ventas-online',
        roles: ['owner', 'host'],
        icon: 'Ticket',
      },
    ],
  },
  // Toda la sección es del dueño (el proxy, el layout del panel y cada página lo exigen).
  // Dos pestañas (18/11/2026): «Acreditar» y «QR del club» eran pantallas enteras para una sola
  // acción cada una. Ahora son botones donde se usan: «Sumar puntos» en Personas (y en cada ficha)
  // y «QR del club» en el Club.
  clientes: {
    label: 'Secciones de Clientes',
    tabs: [
      // Por prefijo: la ficha (/clientes/[id]), el alta y el canje quedan en Personas.
      { value: 'personas', label: 'Personas', path: 'clientes' },
      // El programa (puntos, niveles, aliados, bienvenida, tarjetas de sellos): era su propia entrada
      // del menú hasta el 15/11/2026. Por prefijo: sus pantallas (/club/simular…) quedan acá.
      { value: 'club', label: 'Club', path: 'club' },
    ],
  },
  // La mesa de los socios. Tareas también la trabajan Contenido y la anfitriona (15/11/2026): para
  // ellos queda una sola pestaña y la barra no se dibuja (entran por su entrada «Tareas» del menú).
  marketing: {
    label: 'Secciones de Marketing',
    tabs: [
      { value: 'tareas', label: 'Tareas', path: 'tareas', roles: ['owner', 'editor', 'host'] },
      { value: 'enlaces', label: 'Link de Instagram', path: 'enlaces', roles: ['owner'] },
      // Exacta a propósito: el editor de una página (/paginas/[id]) se queda sin la barra. Ocupa
      // la pantalla con sus propias alturas y su «Volver» pregunta antes de perder cambios sin
      // guardar; tres links más arriba se los saltearían.
      { value: 'paginas', label: 'Páginas', path: 'paginas', exact: true, roles: ['owner'] },
      // Entradas online (26/10/2026): la cartelera, Mercado Pago y las ventas. Exacta por lo mismo
      // que Páginas: el editor de cada película (/entradas/[id]) tiene su barra de guardado y su
      // «Volver» pregunta antes de perder cambios; las pestañas de arriba se lo saltearían.
      { value: 'entradas', label: 'Entradas', path: 'entradas', exact: true, roles: ['owner'] },
    ],
  },
  // Owner-only, como antes en el sidebar.
  estadisticas: {
    label: 'Secciones de Estadísticas',
    tabs: [
      { value: 'resumen', label: 'Resumen', path: 'estadisticas', exact: true },
      // Los que más consumen y los que dejaron de venir: era una solapa adentro de «Resumen».
      { value: 'clientes', label: 'Clientes', path: 'estadisticas/clientes' },
      { value: 'como-nos-fue', label: 'Cómo nos fue', path: 'estadisticas/como-nos-fue' },
      { value: 'senas', label: 'Señas', path: 'estadisticas/senas' },
      // Por prefijo: la liquidación de cada gestor (/comisiones/[id]) queda en Comisiones.
      { value: 'comisiones', label: 'Comisiones', path: 'estadisticas/comisiones' },
      // La misma puerta que tenía «Reseñas» en el sidebar: dueño + feature (o superadmin).
      { value: 'resenas', label: 'Reseñas', path: 'reviews', roles: ['owner'], feature: 'reviews' },
    ],
  },
  // Compras: del dueño, con la feature. La ficha de una receta (/compras/recetas/[id]) queda en
  // «Recetas» por prefijo.
  compras: {
    label: 'Secciones de Compras',
    tabs: [
      {
        value: 'pedidos',
        label: 'Pedidos',
        path: 'compras',
        exact: true,
        roles: ['owner'],
        feature: 'purchasing',
      },
      {
        value: 'insumos',
        label: 'Insumos',
        path: 'compras/insumos',
        roles: ['owner'],
        feature: 'purchasing',
      },
      {
        value: 'recetas',
        label: 'Recetas',
        path: 'compras/recetas',
        roles: ['owner'],
        feature: 'purchasing',
      },
      {
        value: 'proveedores',
        label: 'Proveedores',
        path: 'compras/proveedores',
        roles: ['owner'],
        feature: 'purchasing',
      },
    ],
  },
  // Las mismas puertas que tenían los seis ítems del sidebar, más «Importar» y «Gastos fijos».
  // Las fichas (comprobantes/[id], asientos/[id]), Ajustes y Configurar no son de ninguna
  // pestaña: la barra queda sin marca.
  administracion: {
    label: 'Secciones de Administración',
    showWhenNoneActive: true,
    tabs: [
      {
        value: 'resumen',
        label: 'Resumen',
        path: 'administracion',
        exact: true,
        roles: ACCOUNTING_ROLES,
        feature: 'accounting',
        accounting: 'read_or_setup',
      },
      {
        value: 'compras',
        label: 'Compras y pagos',
        shortLabel: 'Compras',
        path: 'administracion/compras',
        roles: ACCOUNTING_BUY_ROLES,
        feature: 'accounting',
        // La única pestaña que ve quien tiene «solo compras y pagos» (y el encargado).
        accounting: 'buy',
      },
      // Pestaña propia desde el 12/10/2026 (pedido de los socios: aparte de «Compras y pagos»).
      // La lista vive acá; el alta y la edición siguen en /compras/gastos-fijos/[id] y también
      // marcan esta pestaña (`alsoPaths`).
      {
        value: 'gastos-fijos',
        label: 'Gastos y sueldos',
        shortLabel: 'Gastos',
        path: 'administracion/gastos-fijos',
        alsoPaths: ['administracion/compras/gastos-fijos', 'administracion/sueldos'],
        roles: ACCOUNTING_ROLES,
        feature: 'accounting',
        accounting: 'read',
      },
      {
        value: 'ventas',
        label: 'Ventas',
        path: 'administracion/ventas',
        roles: ACCOUNTING_ROLES,
        feature: 'accounting',
        accounting: 'read',
      },
      {
        value: 'cajas',
        label: 'Caja',
        path: 'administracion/cajas',
        roles: ACCOUNTING_ROLES,
        feature: 'accounting',
        accounting: 'read',
      },
      // Subir lo de ARCA, Mercado Pago y el banco (08/10/2026). La contadora ve el historial y
      // cada importación en solo lectura; la revisión de un lote (/importar/[id]) queda acá.
      {
        value: 'importar',
        label: 'Importar',
        path: 'administracion/importar',
        roles: ACCOUNTING_ROLES,
        feature: 'accounting',
        accounting: 'read',
      },
      {
        value: 'libros',
        label: 'Contabilidad',
        path: 'administracion/libros',
        roles: ACCOUNTING_ROLES,
        feature: 'accounting',
        accounting: 'read',
      },
      {
        value: 'plan-de-cuentas',
        label: 'Plan de cuentas',
        path: 'administracion/plan-de-cuentas',
        roles: ACCOUNTING_ROLES,
        feature: 'accounting',
        accounting: 'read',
      },
    ],
  },
}

/** Quién mira: lo mismo que usa el sidebar, salido de `requireTenantAccess`. */
export type SectionViewer = NavViewer

export function sectionViewer(access: {
  tenant: Pick<Tenant, 'feature_flags'>
  role: TenantRole
  isPlatformAdmin: boolean
  accounting: AccountingAccess
}): SectionViewer {
  return {
    role: access.role,
    features: getEffectiveFeatures(access.tenant),
    isPlatformAdmin: access.isPlatformAdmin,
    accounting: access.accounting,
  }
}

function isGated(tab: SectionTabDef): boolean {
  return Boolean(tab.roles || tab.feature || tab.accounting)
}

/** ¿Hace falta saber quién mira? Solo si alguna pestaña de la sección tiene permiso. */
export function sectionNeedsViewer(section: SectionKey): boolean {
  return SECTION_TABS[section].tabs.some(isGated)
}

/**
 * ¿Ve esta pestaña? La MISMA regla que las entradas del sidebar (`gateAllows`, nav-config.ts):
 * rol, feature (el superadmin la saltea, salvo `accounting`, que decide la base) y acceso a
 * Administración. Sin `viewer`, las pestañas con alguna puerta no se muestran (falla cerrado).
 */
export function tabVisible(tab: SectionTabDef, viewer?: SectionViewer | null): boolean {
  if (!isGated(tab)) return true
  if (!viewer) return false
  return gateAllows(tab, viewer)
}

/** Una pestaña lista para la barra: href resuelto y cómo se marca activa. Serializable. */
export type ResolvedSectionTab = SectionTabItem & {
  exact?: boolean
  alsoHrefs?: string[]
  iconKey?: NavIconKey
}

export type ResolvedSection = {
  /** Qué sección es (no `key`: React se lo queda al desparramar las props). */
  id: SectionKey
  label: string
  tabs: ResolvedSectionTab[]
  showWhenNoneActive: boolean
  width?: 'wide'
}

/** Las pestañas que ve `viewer` en la sección, con el href del bar (`slug`). */
export function resolveSection(
  section: SectionKey,
  slug: string,
  viewer?: SectionViewer | null,
): ResolvedSection {
  const def = SECTION_TABS[section]
  return {
    id: section,
    label: def.label,
    showWhenNoneActive: def.showWhenNoneActive ?? false,
    ...(def.width ? { width: def.width } : {}),
    tabs: def.tabs
      .filter((tab) => tabVisible(tab, viewer))
      .map((tab) => ({
        value: tab.value,
        label: tab.label,
        ...(tab.shortLabel ? { shortLabel: tab.shortLabel } : {}),
        // La raíz del bar (el Resumen) va sin barra final: `/hub`, no `/hub/`.
        href: tab.path ? `/${slug}/${tab.path}` : `/${slug}`,
        ...(tab.exact ? { exact: true } : {}),
        ...(tab.alsoPaths ? { alsoHrefs: tab.alsoPaths.map((path) => `/${slug}/${path}`) } : {}),
        ...(tab.icon ? { iconKey: tab.icon } : {}),
      })),
  }
}

function normalizePath(pathname: string): string {
  const path = pathname.split(/[?#]/)[0] ?? pathname
  return path.length > 1 ? path.replace(/\/+$/, '') : path
}

/**
 * La pestaña de la página abierta: la que matchea la URL, por igualdad o por prefijo con borde
 * de segmento (`/x/clientes` no matchea `/x/clientes-viejos`); las `exact`, solo por igualdad.
 * Si matchean varias, gana la más larga (la más específica). `null` si no es de ninguna.
 */
export function activeSectionTab(
  tabs: readonly Pick<ResolvedSectionTab, 'value' | 'href' | 'exact' | 'alsoHrefs'>[],
  pathname: string,
): string | null {
  const current = normalizePath(pathname)
  let best: { value: string; length: number } | null = null
  for (const tab of tabs) {
    // Las rutas extra de una pestaña valen siempre con sus sub-rutas.
    const candidates = [
      { path: normalizePath(tab.href), exact: tab.exact === true },
      ...(tab.alsoHrefs ?? []).map((href) => ({ path: normalizePath(href), exact: false })),
    ]
    for (const { path, exact } of candidates) {
      const hit = exact ? current === path : current === path || current.startsWith(`${path}/`)
      if (hit && (!best || path.length > best.length)) {
        best = { value: tab.value, length: path.length }
      }
    }
  }
  return best?.value ?? null
}

/** ¿Va la barra en esta página? Con menos de dos pestañas no tiene sentido. */
export function sectionBarVisible(
  section: Pick<ResolvedSection, 'tabs' | 'showWhenNoneActive'>,
  active: string | null,
): boolean {
  if (section.tabs.length < 2) return false
  return active !== null || section.showWhenNoneActive
}

// ─── Clientes › Personas: el origen, como filtro de la lista ──────────────────

/**
 * Lo que eran los hijos de «Personas» en el sidebar (Todos / Reservas / Walk-in). Va como el
 * filtro «Origen» de la lista, al lado de Etiqueta y Última visita: una fila de pestañas más
 * encima de «Todos · Con puntos · Solo contacto» era un tercer nivel de navegación.
 */
export const CLIENTES_ORIGENES = [
  { value: 'todos', label: 'Todos los orígenes', segment: null },
  { value: 'reserva', label: 'Reservas', segment: 'reserva' },
  { value: 'walkin', label: 'Walk-in', segment: 'walkin' },
] as const
