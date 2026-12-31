import type { TenantFeatures } from '@/lib/platform/features'
import {
  canOpenPanelPath,
  DEFAULT_PERMISSIONS,
  opensPanel,
  type Permission,
  seesSalonLink,
} from '@/lib/tenant/permissions'
import type { AccountingAccess, TenantRole } from '@/lib/tenant/types'
import { gateAllows, type NavGate, type NavViewer, NO_ACCOUNTING } from './nav-gate'
import type { NavIconKey } from './nav-icons'
import { resolveSection, SECTION_TABS, type SectionKey } from './section-tabs-config'

export type { AccountingGate, NavGate, NavViewer } from './nav-gate'
export { gateAllows, NO_ACCOUNTING } from './nav-gate'

/**
 * Una entrada del menú. Con `section`, quién la ve sale de sus pestañas: aparece si esa persona tiene alguna, lleva a la
 * primera que tenga y, si tiene una sola, puede llamarse como ella (`solo` en section-tabs-config.ts). Sin `section`, de
 * su propia puerta (`need`, `when`, `feature`).
 */
export type NavItem = NavGate & {
  /** Identificador estable (la barra de abajo del celular lo guarda en una cookie). */
  key: string
  label: string
  /**
   * Nombre corto para la barra de abajo del celular, donde cada pestaña mide ~56 px. La grilla de «Más»
   * y el menú lateral usan `label`.
   */
  short?: string
  href: (slug: string) => string
  icon: NavIconKey
  /** Match exacto (true) o prefijo (false, default). Vale también para `activePaths`. */
  exact?: boolean
  /** Abre en nueva pestaña (p. ej. "Salón en vivo" desde el manager). Nunca queda resaltado. */
  newTab?: boolean
  /**
   * Otras rutas de la MISMA sección que también resaltan la entrada. Las
   * partes de una sección viven en pestañas arriba de la página, no en el
   * menú (p. ej. Clientes → /club). Matchean igual que
   * el href: por prefijo con borde de segmento.
   */
  activePaths?: (slug: string) => string[]
  /**
   * Sus pestañas (section-tabs-config.ts). La barra de abajo del celular las usa para «aplanar» la
   * sección cuando la persona tiene una o dos (la reservista: las pestañas de Reservas son su barra).
   */
  section?: SectionKey
  /**
   * De consulta, no de trabajo (los tutoriales): en el celular no ocupa un lugar en la barra de abajo ni cambia cómo se
   * arma. Va en «Más», si hay, y siempre está en la cuenta.
   */
  aside?: boolean
}

export type NavGroup = {
  /**
   * Nombre del bloque. NO se muestra (los bloques se separan sólo por aire,
   * sin títulos ni desplegables): queda como nombre accesible de su lista.
   */
  label: string
  items: NavItem[]
  /** Se ancla al fondo del sidebar (Tutoriales y Configuración). */
  pinned?: boolean
}

/** Versión "resuelta" — href ya evaluado, todo serializable para cruzar a Client Components. */
export type ResolvedNavItem = {
  key: string
  label: string
  short?: string
  href: string
  iconKey: NavIconKey
  exact?: boolean
  newTab?: boolean
  activePaths?: string[]
  section?: SectionKey
  aside?: boolean
}

export type ResolvedNavGroup = {
  label: string
  items: ResolvedNavItem[]
  pinned?: boolean
}

/**
 * Information architecture del Manager Workspace (loyalty-first).
 *
 * UNA entrada por sección: sin desplegables, sin flechitas, sin sub-ítems.
 * Pedido del dueño (07/10/2026): «se presta mucho a confusión los
 * desplegables, no se nota cuándo está plegado… la idea siempre es que haya
 * la menor cantidad posible». Las partes de cada sección son pestañas arriba
 * de la página (`section`, ver section-tabs-config.ts) o la navegación interna
 * que ya tenían (Mensajería, Administración, Configuración), y `activePaths`
 * deja la entrada resaltada en todas ellas.
 *
 * 15/11/2026 (pedido del dueño: «anidarlas para reducir el ruido visual y jugar
 * con las pestañas dentro de las secciones»): de 14 entradas a 10. Reservas
 * junta Operativo, Calendario y Ventas online (quién viene y cuándo) y Clientes
 * suma el Club (todo lo de fidelización junto). Las URLs no cambiaron.
 *
 * Bloques separados por aire (en «Más», en el celular, sus nombres son los
 * títulos de cada grupo de íconos), por el trabajo del dueño: el inicio; la
 * agenda y los clientes (reservas, clientes, mensajería); el negocio (carta,
 * marketing, números); la gestión (compras, administración) y, anclados abajo,
 * los tutoriales y la configuración. El punto de venta suma una sola entrada, «Salón en vivo»
 * (18/11/2026: eran seis; el servicio de mesa anterior se retiró).
 *
 * Qué ve cada uno sale de lo que puede su rol, que edita cada bar (Equipo › Roles; lib/tenant/permissions.ts). De fábrica:
 *   editor     → Carta, Tareas y Marketing (Link de Instagram y Páginas)
 *   host       → Reservas (con sus cuatro pestañas), Mis números y Tareas
 *   accountant → sólo Administración
 *   cashier    → (vive en el salón) Reservas sin «Ventas online», Carta (prender y apagar), Administración (Compras y
 *                pagos) y la vuelta al Salón
 *   waiter     → (vive en el salón) Reservas sin «Ventas online» y la vuelta al Salón
 * Y todos, menos la contadora, Tutoriales: los videos de su rol.
 */
export const NAV_GROUPS: NavGroup[] = [
  {
    label: 'Inicio',
    items: [
      {
        // El inicio del dueño. «En vivo» (las ventas del día del punto de venta) es su segunda pestaña
        // (28/11/2026) y «Ganancia» (lo vendido contra lo que costó, 21/12/2026) la tercera: se llega desde acá, sin
        // entrada propia.
        key: 'resumen',
        label: 'Resumen',
        href: (s) => `/${s}`,
        icon: 'LayoutDashboard',
        exact: true,
        activePaths: (s) => [`/${s}/local/hoy`, `/${s}/ganancia`],
        section: 'inicio',
      },
    ],
  },
  {
    label: 'Agenda y clientes',
    items: [
      {
        // Quién viene y cuándo: la lista (alta y ficha por prefijo), el Operativo (el tablero de la
        // noche), el Calendario y las Ventas online son pestañas arriba de la página.
        key: 'reservas',
        label: 'Reservas',
        href: (s) => `/${s}/reservas`,
        icon: 'CalendarCheck',
        section: 'reservas',
        activePaths: (s) => [`/${s}/operativo`, `/${s}/eventos/programados`, `/${s}/ventas-online`],
      },
      {
        // Personas (con sus segmentos Reservas / Walk-in) y el Club: pestañas arriba de la página.
        // «Sumar puntos» y «QR del club» son botones de esas dos pantallas.
        key: 'clientes',
        label: 'Clientes',
        href: (s) => `/${s}/clientes`,
        icon: 'Users',
        section: 'clientes',
        activePaths: (s) => [`/${s}/club`],
      },
      {
        // Hub de comunicación con el cliente. Su navegación interna
        // (Inbox/Difusiones/Flows/Audiencias/Config) vive en su propio riel.
        key: 'mensajeria',
        label: 'Mensajería',
        short: 'Mensajes',
        href: (s) => `/${s}/mensajeria`,
        icon: 'MessageCircle',
        need: 'messaging',
      },
      {
        // Lo que va ganando quien gestiona reservas (comisiones propias).
        key: 'mis-numeros',
        label: 'Mis números',
        short: 'Números',
        href: (s) => `/${s}/mis-numeros`,
        icon: 'Coins',
        need: 'own_numbers',
        // El dueño ve las de todos en Estadísticas › Comisiones.
        when: (viewer) => viewer.role !== 'owner',
      },
    ],
  },
  {
    label: 'Negocio',
    items: [
      {
        // El menú público: lo edita quien tiene la carta, y quien solo prende y apaga productos (el encargado) ve esa
        // versión. «Ver carta» (como la ve el cliente) es un botón de la página. Promos, Precios y Cocina y aclaraciones son
        // pestañas arriba (03/12/2026).
        key: 'carta',
        label: 'Carta',
        href: (s) => `/${s}/menu`,
        icon: 'UtensilsCrossed',
        section: 'carta',
      },
      {
        // Con qué se organizan los socios (31/12/2026): cocina, salón, compras, administración… Era la primera
        // pestaña de Marketing hasta que dejó de ser solo de marketing.
        key: 'tareas',
        label: 'Tareas',
        href: (s) => `/${s}/tareas`,
        icon: 'ListChecks',
        need: 'tasks',
      },
      {
        // Lo que el bar muestra puertas afuera: Link de Instagram, Páginas, Entradas y Píxel son pestañas.
        key: 'marketing',
        label: 'Marketing',
        href: (s) => `/${s}/enlaces`,
        icon: 'Megaphone',
        section: 'marketing',
        activePaths: (s) => [`/${s}/paginas`, `/${s}/entradas`, `/${s}/pixel`],
      },
      {
        // Resumen, Clientes, Cómo nos fue, Señas, Comisiones y Reseñas (con su flag) son
        // pestañas arriba de la página.
        key: 'estadisticas',
        label: 'Estadísticas',
        short: 'Números',
        href: (s) => `/${s}/estadisticas`,
        icon: 'BarChart3',
        section: 'estadisticas',
        activePaths: (s) => [`/${s}/reviews`],
      },
    ],
  },
  {
    label: 'Gestión',
    items: [
      {
        // Compras (docs/features/compras.md): los pedidos a proveedores que arma el conteo de la
        // cocina. Insumos, Recetas y Proveedores son pestañas. La cocina cuenta y recibe desde el
        // salón (/salon/stock). Con Costos prendido (docs/features/costos.md) suma Precios, Preparaciones y Fichas
        // técnicas: quien tiene solo ese permiso entra a Compras por ahí.
        key: 'compras',
        label: 'Compras',
        href: (s) => `/${s}/compras`,
        icon: 'ShoppingBasket',
        section: 'compras',
      },
      {
        // Contabilidad de la SAS (Sprint 1). Solo con el flag `accounting` y el
        // acceso por persona; la contadora ve SOLO esta entrada. Quien tiene «Compras y pagos» por su rol (el
        // encargado) entra directo ahí. Las seis palabras
        // (Resumen, Compras y pagos, Gastos y sueldos, Ventas, Caja, Contabilidad)
        // las dibuja la sección, así que resalta en cualquier /administracion/*.
        key: 'administracion',
        label: 'Administración',
        short: 'Admin',
        href: (s) => `/${s}/administracion`,
        icon: 'Landmark',
        section: 'administracion',
        activePaths: (s) => [`/${s}/administracion`],
      },
    ],
  },
  {
    // El punto de venta (docs/features/pos.md). Una sola entrada: abre el espacio del salón (mapa en
    // vivo, comanda, caja y cocina) en otra pestaña. Lo que se prepara una vez (sucursales, plano)
    // vive en Configuración; las ventas del día, en el Resumen y en el Operativo.
    label: 'Salón',
    items: [
      {
        key: 'salon-en-vivo',
        label: 'Salón en vivo',
        short: 'Salón',
        href: (s) => `/${s}/salon`,
        icon: 'LayoutGrid',
        need: 'owner',
        newTab: true,
        feature: 'pos',
      },
      {
        // Quien trabaja en el salón y vino al panel (a Reservas, a la Carta, a Compras y pagos) vuelve por acá (misma
        // pestaña: el salón es su casa).
        key: 'salon',
        label: 'Salón',
        short: 'Salón',
        href: (s) => `/${s}/salon`,
        icon: 'LayoutGrid',
        when: seesSalonLink,
      },
    ],
  },
  {
    // Anclado al fondo: siempre a un toque, nunca en el medio.
    label: 'Ayuda y ajustes',
    pinned: true,
    items: [
      {
        // Los videos de cómo se usa, cada uno los de su rol (docs/features/tutoriales.md). La ve cualquiera que use el
        // panel; quien trabaja solo en el salón los abre desde «Tu cuenta».
        key: 'tutoriales',
        label: 'Tutoriales',
        href: (s) => `/${s}/tutoriales`,
        icon: 'CirclePlay',
        when: (viewer) => viewer.role !== 'accountant' && opensPanel(viewer),
        aside: true,
      },
      {
        key: 'configuracion',
        label: 'Configuración',
        short: 'Ajustes',
        href: (s) => `/${s}/configuracion`,
        icon: 'Settings2',
        need: 'owner',
        // Sucursales y el Plano del salón (punto de venta) se abren desde Configuración.
        activePaths: (s) => [`/${s}/local/sucursales`, `/${s}/local/mesas`],
      },
    ],
  },
]

/**
 * ¿La ve? Una sección, si tiene alguna de sus pestañas; una entrada suelta, si pasa su puerta. La entrada de
 * Administración va con las pestañas de la sección, así que también la ve el dueño que tiene que hacer la puesta en marcha.
 */
function itemVisible(item: NavItem, viewer: NavViewer): boolean {
  if (!gateAllows(item, viewer)) return false
  if (!item.section) return true
  return SECTION_TABS[item.section].tabs.some((tab) => gateAllows(tab, viewer))
}

/** Filtra los grupos para quien mira. Un grupo sin entradas visibles desaparece. */
export function visibleGroups(viewer: NavViewer): NavGroup[] {
  return NAV_GROUPS.map((group) => ({
    ...group,
    items: group.items.filter((item) => itemVisible(item, viewer)),
  })).filter((group) => group.items.length > 0)
}

/**
 * El menú de una persona, en estructuras serializables (href y `activePaths` ejecutados con el slug, icon como key).
 *
 * Una sección lleva a la primera pestaña que esa persona tiene (a quien solo ve «Cómo nos fue», Estadísticas lo deja ahí);
 * si tiene una sola y esa pestaña sabe presentarse sola (`solo`), la entrada se llama como ella.
 *
 * `permissions` son los de la persona (`access.permissions`); sin ellos, los de fábrica del rol.
 */
export function resolveNavGroups(
  role: TenantRole,
  slug: string,
  features: TenantFeatures,
  isPlatformAdmin: boolean,
  accounting: AccountingAccess = NO_ACCOUNTING,
  permissions: ReadonlyArray<Permission> = DEFAULT_PERMISSIONS[role],
): ResolvedNavGroup[] {
  const viewer: NavViewer = { role, permissions, features, isPlatformAdmin, accounting }
  return visibleGroups(viewer).map((group) => ({
    label: group.label,
    pinned: group.pinned,
    items: group.items.map((item) => resolveItem(item, slug, viewer)),
  }))
}

function resolveItem(item: NavItem, slug: string, viewer: NavViewer): ResolvedNavItem {
  const base: ResolvedNavItem = {
    key: item.key,
    label: item.label,
    short: item.short,
    href: item.href(slug),
    iconKey: item.icon,
    exact: item.exact,
    newTab: item.newTab,
    aside: item.aside,
    // Solo las que esa persona puede abrir.
    activePaths: item
      .activePaths?.(slug)
      .filter((href) => canOpenPanelPath(viewer, href.split('/').filter(Boolean).slice(1))),
    section: item.section,
  }
  if (!item.section) return base
  const tabs = resolveSection(item.section, slug, viewer).tabs
  const first = tabs[0]
  if (!first) return base
  const solo = tabs.length === 1 ? first.solo : undefined
  return {
    ...base,
    href: first.href,
    ...(solo
      ? { label: solo.label, short: solo.short, iconKey: solo.icon, key: solo.key ?? item.key }
      : {}),
  }
}
