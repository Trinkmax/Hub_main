import type { FeatureKey } from '@/lib/platform/features'
import type { TenantRole } from './types'

/**
 * Roles y permisos (reunión con Tomás Burgos, 02/12/2026; docs/features/roles-y-permisos.md).
 *
 * Un permiso es una pantalla (o una parte de una) que el dueño le da a un rol. Cada bar edita lo que puede cada rol, arma
 * los suyos y le puede dar más de uno a una persona: lo que puede hacer es la suma.
 *
 * Acá vive el catálogo: qué permisos hay, cómo se llaman, qué trae cada rol de fábrica y qué pantallas abre cada uno. La
 * base lo espeja (`private.all_permissions`, `private.role_permissions` y `private.normalize_permissions`, migración
 * `roles_y_permisos`) y es la que manda: `tests/lib/permissions.test.ts` compara los dos.
 *
 * El dueño puede todo y no se edita. La contadora (`accountant`) va por su lado: solo Administración, en lectura.
 *
 * Módulo PURO: lo usan el proxy, el servidor, el navegador y las pruebas.
 */

export const PERMISSIONS = [
  // El salón
  'floor',
  'cash',
  'kitchen',
  'stock',
  'loyalty',
  'door',
  'floor_plan',
  // La agenda
  'reservations',
  'reservations_export',
  'event_formats',
  'online_sales',
  'own_numbers',
  // Los clientes
  'customers',
  'club',
  'messaging',
  // El negocio
  'menu',
  'menu_availability',
  'promos',
  'tasks',
  'publishing',
  'stats',
  'event_results',
  'reviews',
  // La gestión
  'purchasing',
  'accounting_purchases',
  // Las horas extra del equipo (audios de un socio, 14/12/2026): las carga el encargado al cerrar el turno.
  'overtime',
  // Las fichas técnicas, el precio de los insumos y lo que deja cada plato (docs/features/costos.md).
  'costs',
  // Usar HUB desde Claude, con su usuario y con lo mismo que ve acá (docs/features/claude.md).
  'claude',
] as const

export type Permission = (typeof PERMISSIONS)[number]

const PERMISSION_SET: ReadonlySet<string> = new Set(PERMISSIONS)

/** ¿Es un permiso que conocemos? Para lo que llega de la base o del JWT. */
export function isPermission(value: unknown): value is Permission {
  return typeof value === 'string' && PERMISSION_SET.has(value)
}

/** Los roles que un bar edita y combina. */
export const EDITABLE_BASES = [
  'cashier',
  'waiter',
  'kitchen',
  'host',
  'editor',
] as const satisfies ReadonlyArray<TenantRole>

export type EditableBase = (typeof EDITABLE_BASES)[number]

export function isEditableBase(value: unknown): value is EditableBase {
  return typeof value === 'string' && (EDITABLE_BASES as ReadonlyArray<string>).includes(value)
}

/**
 * Lo que trae cada rol de fábrica. Es lo que cada uno podía hasta el 02/12/2026 más lo que se pidió en la reunión: el
 * Encargado prende y apaga productos de la carta, y Contenido ve «la parte de marketing» entera (también el link de
 * Instagram y las páginas). Espejo de `private.role_permissions`.
 */
export const DEFAULT_PERMISSIONS: Readonly<Record<TenantRole, ReadonlyArray<Permission>>> = {
  owner: PERMISSIONS,
  cashier: [
    'floor',
    'cash',
    'stock',
    'loyalty',
    'door',
    'floor_plan',
    'reservations',
    'reservations_export',
    'menu_availability',
    'accounting_purchases',
    'overtime',
  ],
  waiter: ['floor', 'loyalty', 'door', 'reservations'],
  kitchen: ['kitchen', 'stock'],
  editor: ['menu', 'menu_availability', 'tasks', 'publishing'],
  host: [
    'floor',
    'door',
    'reservations',
    'reservations_export',
    'event_formats',
    'online_sales',
    'own_numbers',
    'tasks',
  ],
  accountant: [],
}

/**
 * Lo que un permiso necesita para andar. Al prenderlo se prende lo que necesita; al apagar eso, se apaga también. La caja
 * y el plano se abren desde el mapa de mesas; bajar la planilla y armar formatos no son nada sin las reservas.
 */
export const PERMISSION_NEEDS: Partial<Record<Permission, Permission>> = {
  cash: 'floor',
  floor_plan: 'floor',
  reservations_export: 'reservations',
  event_formats: 'reservations',
  menu: 'menu_availability',
}

/**
 * Lo que se guarda de una lista: sin repetir, sin cosas que no existen y con lo que cada permiso necesita. El mismo
 * resultado que `private.normalize_permissions` (la planilla y los formatos no arrastran a Reservas: se van sin ella).
 */
export function normalizePermissions(list: Iterable<unknown>): Permission[] {
  const out = new Set<Permission>()
  for (const value of list) if (isPermission(value)) out.add(value)
  if (out.has('cash') || out.has('floor_plan')) out.add('floor')
  if (out.has('menu')) out.add('menu_availability')
  if (!out.has('reservations')) {
    out.delete('reservations_export')
    out.delete('event_formats')
  }
  return PERMISSIONS.filter((permission) => out.has(permission))
}

/** Prender o apagar uno en el editor: arrastra lo que necesita y apaga lo que dependía de él. */
export function togglePermission(
  current: Iterable<Permission>,
  permission: Permission,
  on: boolean,
): Permission[] {
  const next = new Set(current)
  if (on) {
    let needed: Permission | undefined = permission
    while (needed) {
      next.add(needed)
      needed = PERMISSION_NEEDS[needed]
    }
  } else {
    const drop = (target: Permission) => {
      next.delete(target)
      for (const dependent of PERMISSIONS) {
        if (PERMISSION_NEEDS[dependent] === target && next.has(dependent)) drop(dependent)
      }
    }
    drop(permission)
  }
  return PERMISSIONS.filter((item) => next.has(item))
}

export function samePermissions(a: Iterable<Permission>, b: Iterable<Permission>): boolean {
  const left = new Set(a)
  const right = new Set(b)
  return left.size === right.size && [...left].every((permission) => right.has(permission))
}

// ─── Quién mira ──────────────────────────────────────────────────────────────

/** Lo mínimo para decidir: quién es y qué puede. Sale de `requireTenantAccess` o de los claims del JWT. */
export type PermissionViewer = {
  role: TenantRole
  permissions: ReadonlyArray<Permission>
}

/** ¿Puede alguno de estos? El dueño puede todo. La base vuelve a decidir: esto muestra, rutea y corta antes. */
export function can(viewer: PermissionViewer, ...anyOf: ReadonlyArray<Permission>): boolean {
  if (viewer.role === 'owner') return true
  return anyOf.some((permission) => viewer.permissions.includes(permission))
}

/** Lo que pide una acción o una pantalla: un permiso, alguno de varios, o ser el dueño. */
export type AccessNeed = 'owner' | Permission | ReadonlyArray<Permission>

export function meetsNeed(viewer: PermissionViewer, need: AccessNeed): boolean {
  if (need === 'owner') return viewer.role === 'owner'
  return can(viewer, ...(typeof need === 'string' ? [need] : need))
}

/**
 * Los permisos que llegan de la base o del JWT. Si no vienen (el código puede salir antes que la migración, o el token es
 * viejo), los de fábrica del rol: nadie se queda afuera ni gana nada. La contadora nunca tiene ninguno.
 */
export function readPermissions(raw: unknown, role: TenantRole): ReadonlyArray<Permission> {
  if (role === 'owner') return PERMISSIONS
  if (role === 'accountant') return []
  if (!Array.isArray(raw)) return DEFAULT_PERMISSIONS[role]
  return PERMISSIONS.filter((permission) => raw.includes(permission))
}

// ─── Las pantallas ───────────────────────────────────────────────────────────

type Route = {
  /** Los primeros segmentos después del slug. Gana la regla más larga. */
  path: string
  /** Alcanza con uno. Vacío = solo el dueño. */
  anyOf: ReadonlyArray<Permission>
  /**
   * La abre cualquiera del equipo, sin permiso (menos la contadora): lo que ve cada uno adentro lo decide la base. No hace
   * que alguien «use el panel» (`opensPanel`): la cocina no tiene panel por tener tutoriales, los ve en el salón.
   */
  team?: boolean
}

/**
 * Qué permiso abre cada pantalla del panel de gestión. Lo que no figura es solo del dueño (el Resumen, las ventas en
 * vivo, Configuración, las entradas con Mercado Pago): falla cerrado.
 */
const PANEL_ROUTES: ReadonlyArray<Route> = [
  { path: 'reservas', anyOf: ['reservations'] },
  { path: 'operativo', anyOf: ['reservations'] },
  { path: 'eventos', anyOf: ['reservations'] },
  { path: 'eventos/programados/importar', anyOf: ['event_formats'] },
  { path: 'ventas-online', anyOf: ['online_sales'] },
  { path: 'mis-numeros', anyOf: ['own_numbers'] },
  { path: 'clientes', anyOf: ['customers'] },
  { path: 'club', anyOf: ['club'] },
  { path: 'mensajeria', anyOf: ['messaging'] },
  { path: 'mensajeria/canales', anyOf: [] },
  { path: 'menu', anyOf: ['menu', 'menu_availability'] },
  { path: 'menu/precios', anyOf: ['menu'] },
  { path: 'menu/cocina', anyOf: ['menu'] },
  { path: 'menu/promos', anyOf: ['promos'] },
  { path: 'tareas', anyOf: ['tasks'] },
  { path: 'enlaces', anyOf: ['publishing'] },
  { path: 'paginas', anyOf: ['publishing'] },
  { path: 'estadisticas', anyOf: ['stats'] },
  { path: 'estadisticas/como-nos-fue', anyOf: ['event_results'] },
  { path: 'reviews', anyOf: ['reviews'] },
  { path: 'compras', anyOf: ['purchasing'] },
  // Costos vive adentro de Compras (docs/features/costos.md): quien lo tiene entra a sus tres pestañas, compre o no.
  { path: 'compras/precios', anyOf: ['costs'] },
  { path: 'compras/preparaciones', anyOf: ['costs'] },
  { path: 'compras/fichas', anyOf: ['costs'] },
  // Adentro, la sección lo deja solo en Compras y pagos o en las Horas extra (la página y la base deciden el resto).
  { path: 'administracion', anyOf: ['accounting_purchases', 'overtime'] },
  { path: 'administracion/horas-extra', anyOf: ['overtime'] },
  // Conectar su Claude y lo que le quedó por confirmar (docs/features/claude.md).
  { path: 'claude', anyOf: ['claude'] },
  // Los videos de cómo se usa: cada uno ve los de su rol (docs/features/tutoriales.md).
  { path: 'tutoriales', anyOf: [], team: true },
]

/** Lo mismo para el salón (segmentos después de `salon/`). La raíz reparte a cada uno a su pantalla. */
const SALON_ROUTES: ReadonlyArray<Route> = [
  { path: 'mapa', anyOf: ['floor', 'kitchen'] },
  // Vender sin mesa, desde la barra: lo mismo que atender una (docs/features/pos.md).
  { path: 'mostrador', anyOf: ['floor'] },
  { path: 'mesa', anyOf: ['floor', 'kitchen'] },
  { path: 'caja', anyOf: ['cash'] },
  { path: 'plano', anyOf: ['floor_plan'] },
  { path: 'tele', anyOf: ['kitchen', 'floor'] },
  { path: 'stock', anyOf: ['stock'] },
  { path: 'escanear', anyOf: ['loyalty'] },
  { path: 'qr-club', anyOf: ['loyalty'] },
  { path: 'puerta', anyOf: ['door'] },
  { path: 'reservas-operativo', anyOf: ['reservations'] },
  { path: 'tutoriales', anyOf: [], team: true },
]

/** Los permisos que se usan en el salón. */
export const SALON_PERMISSIONS: ReadonlyArray<Permission> = [
  'floor',
  'cash',
  'kitchen',
  'stock',
  'loyalty',
  'door',
  'floor_plan',
]

function routeFor(
  routes: ReadonlyArray<Route>,
  segments: ReadonlyArray<string>,
): Route | undefined {
  let best: Route | undefined
  for (const route of routes) {
    const parts = route.path.split('/')
    if (!parts.every((part, index) => segments[index] === part)) continue
    if (!best || parts.length > best.path.split('/').length) best = route
  }
  return best
}

/** Lo que no figura, y lo que no pide nada ni es de todo el equipo, es solo del dueño. */
function routeAllows(route: Route | undefined, viewer: PermissionViewer): boolean {
  if (!route) return false
  return route.team === true || (route.anyOf.length > 0 && can(viewer, ...route.anyOf))
}

/** ¿Puede abrir esta pantalla del panel? `rest` son los segmentos después del slug. */
export function canOpenPanelPath(viewer: PermissionViewer, rest: ReadonlyArray<string>): boolean {
  if (viewer.role === 'owner') return true
  if (viewer.role === 'accountant') return rest[0] === 'administracion'
  return routeAllows(routeFor(PANEL_ROUTES, rest), viewer)
}

/** ¿Tiene algo en el panel de gestión? Quien no (la cocina, de fábrica) trabaja solo en la app del salón. */
export function opensPanel(viewer: PermissionViewer): boolean {
  if (viewer.role === 'owner' || viewer.role === 'accountant') return true
  return PANEL_ROUTES.some((route) => route.anyOf.length > 0 && can(viewer, ...route.anyOf))
}

/** ¿Puede abrir esta pantalla del salón? `rest` son los segmentos después de `salon/` (vacío: la raíz). */
export function canOpenSalonPath(viewer: PermissionViewer, rest: ReadonlyArray<string>): boolean {
  if (viewer.role === 'owner') return true
  if (viewer.role === 'accountant') return false
  if (rest.length === 0) return can(viewer, ...SALON_PERMISSIONS, 'reservations')
  return routeAllows(routeFor(SALON_ROUTES, rest), viewer)
}

/** Las bases que trabajan en el salón: el celular o la tele son su casa y el panel, una visita. */
const SALON_BASES: ReadonlyArray<TenantRole> = ['cashier', 'waiter', 'kitchen']

/** ¿Su casa es el salón? Quien atiende, cobra o cocina, si tiene algo que hacer ahí. */
export function livesInSalon(viewer: PermissionViewer): boolean {
  return SALON_BASES.includes(viewer.role) && can(viewer, ...SALON_PERMISSIONS)
}

/**
 * ¿Le aparece «Salón» en el menú del panel? A quien vive en el salón y entra al panel por algo, para volver; y a quien tiene algo del salón que no
 * es solo recibir gente (la reservista sienta y valida entradas desde el Operativo: no le hace falta otra puerta).
 */
export function seesSalonLink(viewer: PermissionViewer): boolean {
  if (viewer.role === 'owner' || viewer.role === 'accountant' || !opensPanel(viewer)) return false
  return livesInSalon(viewer) || can(viewer, 'cash', 'kitchen', 'stock', 'loyalty', 'floor_plan')
}

/** Por dónde arranca en el panel quien no vive en el salón: lo primero que tenga, en el orden en que se usa. */
const PANEL_HOMES: ReadonlyArray<readonly [Permission, string]> = [
  ['reservations', 'reservas'],
  ['menu', 'menu'],
  ['tasks', 'tareas'],
  ['messaging', 'mensajeria'],
  ['customers', 'clientes'],
  ['club', 'club'],
  ['online_sales', 'ventas-online'],
  ['purchasing', 'compras'],
  ['costs', 'compras/fichas'],
  ['publishing', 'enlaces'],
  ['event_results', 'estadisticas/como-nos-fue'],
  ['stats', 'estadisticas'],
  ['reviews', 'reviews'],
  ['own_numbers', 'mis-numeros'],
  ['menu_availability', 'menu'],
  ['promos', 'menu/promos'],
  ['accounting_purchases', 'administracion/compras'],
  ['overtime', 'administracion/horas-extra'],
  ['claude', 'claude'],
]

/**
 * Adónde entra cada uno al loguearse o al caer en una pantalla que no le toca. La reservista arranca en la lista de
 * Reservas (donde trabaja el día), Contenido en la Carta, quien atiende en el salón. Un rol sin nada prendido no existe
 * (la base no lo deja guardar), pero si pasara va al salón, que le dice que no hay nada para ver.
 */
export function homePathFor(viewer: PermissionViewer, slug: string): string {
  if (viewer.role === 'owner') return `/${slug}`
  if (viewer.role === 'accountant') return `/${slug}/administracion`
  if (livesInSalon(viewer)) return `/${slug}/salon`
  const home = PANEL_HOMES.find(([permission]) => can(viewer, permission))
  return home ? `/${slug}/${home[1]}` : `/${slug}/salon`
}

// ─── Cómo se cuentan (Roles, Equipo, el resumen) ─────────────────────────────

export type PermissionInfo = {
  /** El nombre, como está en el menú. */
  label: string
  /** Qué hace con eso, en una línea. */
  what: string
  /** Solo tiene sentido con esta función prendida en el bar. */
  feature?: FeatureKey
}

export const PERMISSION_INFO: Readonly<Record<Permission, PermissionInfo>> = {
  floor: {
    label: 'Mesas',
    what: 'El mapa del salón: abrir mesas, cargar pedidos, llevar la cuenta y cobrar.',
    feature: 'pos',
  },
  cash: {
    label: 'Caja',
    what: 'Abrir y cerrar el turno, anotar retiros, y corregir o anular un cobro.',
    feature: 'pos',
  },
  kitchen: {
    label: 'Cocina',
    what: 'La pantalla de las comandas: ver lo que hay que hacer y avanzarlo.',
    feature: 'pos',
  },
  stock: {
    label: 'Stock y mercadería',
    what: 'Contar el stock y recibir lo que traen los proveedores.',
    feature: 'purchasing',
  },
  loyalty: {
    label: 'Puntos y canjes',
    what: 'Sumar puntos, sellar tarjetas, entregar canjes y mostrar el QR del club.',
  },
  door: {
    label: 'Puerta',
    what: 'Validar las entradas con QR las noches de función.',
    feature: 'ticket_door',
  },
  floor_plan: {
    label: 'Editar el plano',
    what: 'Mover mesas, cambiarles el número y los lugares, y guardar plantillas.',
    feature: 'pos',
  },
  reservations: {
    label: 'Reservas',
    what: 'La lista, el Operativo y el Calendario: cargar, cambiar y recibir a la gente.',
  },
  reservations_export: {
    label: 'Bajar la planilla',
    what: 'El Excel de reservas, con el teléfono y el mail de cada cliente.',
  },
  event_formats: {
    label: 'Armar formatos de eventos',
    what: 'Crear y editar los formatos del calendario, y cargar fechas con un Excel.',
  },
  online_sales: {
    label: 'Ventas online',
    what: 'Ver las compras de la cartelera, confirmar transferencias y cambiar cupos.',
  },
  own_numbers: {
    label: 'Mis números',
    what: 'Ver las comisiones propias por las reservas que tomó.',
  },
  customers: {
    label: 'Clientes',
    what: 'Todas las personas: su ficha, sus visitas, sus puntos y sus notas.',
  },
  club: {
    label: 'Club',
    what: 'Puntos, niveles, premios, aliados y tarjetas de sellos.',
  },
  messaging: {
    label: 'Mensajería',
    what: 'WhatsApp e Instagram: la bandeja, las difusiones, las plantillas y los flows.',
  },
  menu: {
    label: 'Editar la carta',
    what: 'Productos, precios, fotos, textos, horarios y a qué estación va cada cosa.',
  },
  menu_availability: {
    label: 'Prender y apagar productos',
    what: 'Sacar de la carta lo que no hay y volver a ponerlo. No cambia precios ni textos.',
  },
  promos: {
    label: 'Promos',
    what: 'Armar promos (precio, 2x1, porcentaje), decir cuándo corren y con qué se pagan, y prenderlas o apagarlas.',
    feature: 'pos',
  },
  tasks: {
    label: 'Tareas',
    what: 'El tablero con lo que tiene que hacer el equipo: las suyas y las de los demás. Los grupos que son solo de los socios no los ve.',
  },
  publishing: {
    label: 'Link de Instagram y páginas',
    what: 'Los botones del link de la bio y las páginas que publica el bar.',
  },
  stats: {
    label: 'Estadísticas',
    what: 'Los números del bar: clientes, consumo, señas y comisiones del equipo.',
  },
  event_results: {
    label: 'Cómo nos fue',
    what: 'Cuánta gente vino a cada evento y cuánto se puso de pauta.',
  },
  reviews: {
    label: 'Reseñas',
    what: 'Las opiniones de los clientes y cuántas fueron a Google.',
    feature: 'reviews',
  },
  purchasing: {
    label: 'Compras',
    what: 'Los pedidos a proveedores, los insumos, las recetas y los días de entrega.',
    feature: 'purchasing',
  },
  accounting_purchases: {
    label: 'Compras y pagos',
    what: 'La cuenta corriente de cada proveedor y cargar compras y pagos. Nada más de Administración: ni ventas, ni sueldos, ni cajas.',
    feature: 'accounting',
  },
  overtime: {
    label: 'Horas extra',
    what: 'Cargar al cerrar el turno quién hizo horas extra, cuántas y cuánto se le pagó, y ver las del mes de su sucursal. No ve los sueldos.',
    feature: 'accounting',
  },
  costs: {
    label: 'Costos',
    what: 'Las fichas técnicas, las preparaciones y el precio de compra de cada insumo, en Compras: cuánto cuesta y cuánto deja cada plato. Lo vendido (Resumen › Ganancia) es de los socios.',
    feature: 'costs',
  },
  claude: {
    label: 'HUB en Claude',
    what: 'Preguntarle a Claude por el bar y pedirle que cargue cosas, con su usuario. No le suma nada: Claude ve y hace lo mismo que esa persona acá.',
    feature: 'claude',
  },
}

export type PermissionGroup = {
  key:
    | 'salon'
    | 'agenda'
    | 'clientes'
    | 'carta'
    | 'tareas'
    | 'marketing'
    | 'numeros'
    | 'gestion'
    | 'asistentes'
  label: string
  /** Dónde se usa: el salón es la app del celular; el resto, el panel de gestión. */
  where: 'salon' | 'panel'
  permissions: ReadonlyArray<Permission>
}

/** En el orden en que se ven en el editor y en los resúmenes: el de un turno y después el del menú. */
export const PERMISSION_GROUPS: ReadonlyArray<PermissionGroup> = [
  {
    key: 'salon',
    label: 'Salón',
    where: 'salon',
    permissions: ['floor', 'cash', 'floor_plan', 'kitchen', 'stock', 'loyalty', 'door'],
  },
  {
    key: 'agenda',
    label: 'Reservas',
    where: 'panel',
    permissions: [
      'reservations',
      'reservations_export',
      'event_formats',
      'online_sales',
      'own_numbers',
    ],
  },
  {
    key: 'clientes',
    label: 'Clientes y Mensajería',
    where: 'panel',
    permissions: ['customers', 'club', 'messaging'],
  },
  {
    key: 'carta',
    label: 'Carta',
    where: 'panel',
    permissions: ['menu_availability', 'menu', 'promos'],
  },
  {
    key: 'tareas',
    label: 'Tareas',
    where: 'panel',
    permissions: ['tasks'],
  },
  {
    key: 'marketing',
    label: 'Marketing',
    where: 'panel',
    permissions: ['publishing'],
  },
  {
    key: 'numeros',
    label: 'Estadísticas',
    where: 'panel',
    permissions: ['event_results', 'stats', 'reviews'],
  },
  {
    key: 'gestion',
    label: 'Compras y Administración',
    where: 'panel',
    permissions: ['purchasing', 'accounting_purchases', 'overtime', 'costs'],
  },
  {
    key: 'asistentes',
    label: 'Claude',
    where: 'panel',
    permissions: ['claude'],
  },
]

/** Los permisos que tienen sentido en este bar: sin los de funciones que no tiene prendidas. */
export function permissionsForFeatures(
  features: Readonly<Partial<Record<FeatureKey, boolean>>>,
): Permission[] {
  return PERMISSIONS.filter((permission) => {
    const feature = PERMISSION_INFO[permission].feature
    return !feature || features[feature] === true
  })
}

export type SummaryLine = {
  key: string
  /** La sección, como se llama en el menú. */
  label: string
  /** Qué tiene de esa sección: «mesas, caja y puntos». */
  detail: string
}

function joinWords(words: ReadonlyArray<string>): string {
  if (words.length < 2) return words.join('')
  return `${words.slice(0, -1).join(', ')} y ${words[words.length - 1]}`
}

/** Cada sección con sus partes, para contar un rol. Una parte puede ser más de una palabra («la lista», «el calendario»). */
const SUMMARY: ReadonlyArray<{
  key: string
  label: string
  parts: ReadonlyArray<readonly [Permission, ...string[]]>
}> = [
  {
    key: 'salon',
    label: 'Salón',
    parts: [
      ['floor', 'mesas'],
      ['cash', 'caja'],
      ['floor_plan', 'el plano'],
      ['kitchen', 'las comandas'],
      ['stock', 'stock'],
      ['loyalty', 'puntos'],
      ['door', 'puerta'],
    ],
  },
  {
    key: 'agenda',
    label: 'Reservas',
    parts: [
      ['reservations', 'la lista', 'el operativo', 'el calendario'],
      ['reservations_export', 'la planilla para bajar'],
      ['event_formats', 'los formatos de eventos'],
      ['online_sales', 'las ventas online'],
      ['own_numbers', 'sus comisiones'],
    ],
  },
  {
    key: 'clientes',
    label: 'Clientes',
    parts: [
      ['customers', 'las personas y sus fichas'],
      ['club', 'el club'],
    ],
  },
  { key: 'mensajeria', label: 'Mensajería', parts: [['messaging', 'WhatsApp e Instagram']] },
  {
    key: 'carta',
    label: 'Carta',
    parts: [
      ['menu', 'la edita entera'],
      ['menu_availability', 'prende y apaga productos'],
      ['promos', 'las promos'],
    ],
  },
  { key: 'tareas', label: 'Tareas', parts: [['tasks', 'el tablero del equipo']] },
  {
    key: 'marketing',
    label: 'Marketing',
    parts: [['publishing', 'el link de Instagram', 'las páginas']],
  },
  {
    key: 'estadisticas',
    label: 'Estadísticas',
    parts: [
      ['stats', 'el resumen', 'los clientes', 'las señas', 'las comisiones de todos'],
      ['event_results', 'cómo nos fue en cada evento'],
      ['reviews', 'las reseñas'],
    ],
  },
  { key: 'compras', label: 'Compras', parts: [['purchasing', 'los pedidos a proveedores']] },
  {
    key: 'costos',
    label: 'Costos',
    parts: [['costs', 'las fichas técnicas, las preparaciones y los precios de los insumos']],
  },
  {
    key: 'administracion',
    label: 'Administración',
    parts: [
      ['accounting_purchases', 'solo compras y pagos a proveedores'],
      ['overtime', 'las horas extra'],
    ],
  },
  { key: 'claude', label: 'Claude', parts: [['claude', 'lo que ve en el panel, preguntándole']] },
]

/**
 * Qué ve un rol, en renglones para leer: lo que pidió Tomás («el rol este ve todo esto, el rol este ve esto», para
 * asignarlos bien). Lo usan las tarjetas de Roles, Equipo, el resumen para mandar y Tex.
 *
 * `available`: los permisos que tienen sentido en ese bar (sin los de funciones apagadas).
 */
export function roleSummary(
  permissions: Iterable<Permission>,
  available: Iterable<Permission> = PERMISSIONS,
): SummaryLine[] {
  const has = new Set(permissions)
  const usable = new Set(available)
  return SUMMARY.flatMap(({ key, label, parts }) => {
    const mine = parts.filter(([permission]) => has.has(permission) && usable.has(permission))
    if (mine.length === 0) return []
    // La carta completa ya incluye prender y apagar.
    const told =
      key === 'carta' && has.has('menu')
        ? mine.filter(([permission]) => permission !== 'menu_availability')
        : mine
    return [{ key, label, detail: joinWords(told.flatMap(([, ...words]) => words)) }]
  })
}
