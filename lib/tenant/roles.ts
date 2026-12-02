import { type AccountingAccess, isTenantRole, TENANT_ROLES, type TenantRole } from './types'

/**
 * Fuente ÚNICA de metadata y capacidades por rol. Antes cada página/action
 * hardcodeaba su array de roles y cada form duplicaba sus labels; agregar un
 * rol nuevo era una cacería. Ahora: el enum vive en la DB (tenant_role), los
 * labels y capacidades viven acá, y las RLS espejan estos mismos conjuntos
 * (migración 20260716120100).
 */

/**
 * Los nombres que se ven. Desde el 01/12/2026 el rol `cashier` se llama «Encargado» y `host`, «Reservista»
 * (pedido de Nacho: «quiero que los cajeros se llamen encargados, perfiles como el de Luz se llama reservista»).
 * El enum de la base no cambió: solo lo que se lee.
 */
export const ROLE_LABELS: Record<TenantRole, string> = {
  owner: 'Dueño',
  cashier: 'Encargado',
  waiter: 'Mozo',
  kitchen: 'Cocina',
  editor: 'Contenido',
  host: 'Reservista',
  accountant: 'Contabilidad',
}

export const ROLE_DESCRIPTIONS: Record<TenantRole, string> = {
  owner: 'Acceso total: configuración, estadísticas, equipo y todo lo demás.',
  cashier:
    'Opera el salón y la caja: cierra mesas, carga consumo y gestiona las reservas (la lista, el Operativo y el Calendario, con Tex). Con Administración, carga compras y pagos a proveedores y ve lo que se les debe; nada más de Administración.',
  waiter:
    'Atiende mesas y recepciona: carga y ve las reservas (la lista, el Operativo y el Calendario, con Tex), registra clientes y hace el check-in en eventos.',
  kitchen:
    'Cocina: cuenta el stock, recibe la mercadería y, si está prendida, avanza las comandas.',
  editor:
    'Edita la carta (fotos, videos, textos, precios y etiquetas) y trabaja las tareas de marketing. No ve el resto.',
  host: 'Gestiona reservas y eventos, ve las ventas online, confirma transferencias y cambia el cupo de las funciones, trabaja las tareas de marketing y ve sus propias comisiones.',
  accountant:
    'Ve y exporta Administración: libros, IVA, cuentas corrientes y cajas. No carga ni cambia nada y no ve el resto del panel.',
}

/**
 * Label para mostrar un rol que llega como texto (la vista previa de una
 * invitación, un prop `string`). Un valor que no conocemos se muestra tal cual
 * en vez de romper la pantalla.
 */
export function roleLabel(role: string): string {
  return isTenantRole(role) ? ROLE_LABELS[role] : role
}

/** Roles que operan desde el workspace mobile /salon (bottom tabs). */
export const SALON_ROLES: ReadonlyArray<TenantRole> = ['cashier', 'waiter', 'kitchen']

// ──────────────────────────────────────────────────────────
// Capacidades (importar SIEMPRE estos sets en requireRole,
// nunca arrays inline — las RLS asumen exactamente esto)
// ──────────────────────────────────────────────────────────

/** Edición de la carta: categorías, ítems, media, tags. */
export const MENU_EDIT_ROLES: ReadonlyArray<TenantRole> = ['owner', 'editor']

/**
 * Tareas de marketing (tablero estilo Monday, 15/11/2026): las ven y las trabajan
 * quienes el selector de personas ofrece — dueños, Contenido y la anfitriona —
 * (estado, personas, actualizaciones, archivos y la rutina de la semana). Los
 * grupos y las rutinas los arma el dueño. Espejan `marketing_member_tenant_ids()`
 * y `marketing_manager_tenant_ids()` de la base.
 */
export const MARKETING_TASK_ROLES: ReadonlyArray<TenantRole> = ['owner', 'editor', 'host']
export const MARKETING_GROUP_ROLES: ReadonlyArray<TenantRole> = ['owner']

/**
 * CRUD de reservas + eventos del calendario (instancias). El mozo también desde el 01/12/2026, por los socios: «no le
 * demos tanta vuelta a lo que es mozo, encargados… cargar una reserva, ver las reservas, son cosas que se tienen que
 * poder; lo único que no me interesa que vean es la administración, los números que ingresan, los sueldos». La base
 * lo espeja en `sr_staff_write`, `sev_staff_write`, `set_staff_insert` y `ensure_scheduled_event_for_template`
 * (migración `mozo_reservas`).
 */
export const RESERVATION_STAFF_ROLES: ReadonlyArray<TenantRole> = [
  'owner',
  'cashier',
  'host',
  'waiter',
]

/**
 * Bajar la planilla de reservas (con el teléfono y el mail de cada uno): los que la tenían antes del 01/12/2026. El mozo
 * carga y ve las reservas, pero no se lleva la lista de clientes (decisión de esa noche, cambiable).
 */
export const RESERVATION_EXPORT_ROLES: ReadonlyArray<TenantRole> = ['owner', 'cashier', 'host']

/**
 * Catálogo de formatos de evento (`scheduled_event_templates`): crear y editar.
 * El anfitrión arma la agenda del bar, así que también define los formatos —
 * poder crear un "Sushi Libre" pero no corregirle el nombre no es una capacidad
 * usable. Borrar queda del owner (policy `set_owner_write`). Espeja exactamente
 * las policies `set_staff_insert` + `set_host_update` de la DB.
 */
export const TEMPLATE_EDIT_ROLES: ReadonlyArray<TenantRole> = ['owner', 'host']

/** Transiciones de estado / cantidad real de personas (incluye mozos). */
export const RESERVATION_OPERATOR_ROLES: ReadonlyArray<TenantRole> = [
  'owner',
  'cashier',
  'waiter',
  'host',
]

/**
 * Validar entradas en la puerta: los mismos que pueden marcar «Llegó», porque es
 * la misma transición. Espeja `private.ticket_door_authorize` de la DB.
 */
export const TICKET_DOOR_ROLES: ReadonlyArray<TenantRole> = RESERVATION_OPERATOR_ROLES

/**
 * Ventas online (pedido del 06/11/2026): ver las compras de la cartelera, día por día, y
 * «Confirmar transferencia» cuando los socios ya vieron la plata. La anfitriona es quien recibe
 * el «ya transferí» y pregunta. Devolver y anular siguen siendo del dueño (es mover plata), y la
 * cartelera y Mercado Pago también. Espeja las policies `ticket_orders_owner_select` y
 * `ticket_orders_host_select`.
 *
 * Desde el 11/11/2026 también cambian el cupo de cada función (Ventas online › Funciones): los
 * socios pidieron que Luz lo pueda subir o bajar sola. Es la misma escritura que el calendario
 * (policy `sev_staff_write`).
 */
export const TICKET_SALES_ROLES: ReadonlyArray<TenantRole> = ['owner', 'host']

/** Lecturas operativas del día (capacidad, timeline, eventos del día). */
export const SALON_READ_ROLES: ReadonlyArray<TenantRole> = ['owner', 'cashier', 'waiter', 'host']

/**
 * Validar y entregar un canje del club (escanear el QR del socio, sellar tarjetas).
 * Espeja exactamente lo que enforcean `get_redemption_by_token`,
 * `deliver_reward_redemption` y `add_punch_stamp` en la DB. `host` queda afuera a
 * propósito (gestiona reservas, no la caja); `editor` y `kitchen` tampoco.
 */
export const REDEMPTION_STAFF_ROLES: ReadonlyArray<TenantRole> = ['owner', 'cashier', 'waiter']

/**
 * Punto de venta (docs/features/pos.md). Espejan las RPC `pos_*` de la base.
 *   · salón: abrir mesas, cargar tandas, servir, pedir la cuenta, cambiar de mesa;
 *   · cocina: avanzar comandas (el mozo también, para el bar sin pantalla de cocina);
 *   · ver: el mapa en vivo, que la cocina también mira.
 */
export const POS_FLOOR_ROLES: ReadonlyArray<TenantRole> = ['owner', 'cashier', 'waiter', 'host']
export const POS_KITCHEN_ROLES: ReadonlyArray<TenantRole> = [
  'owner',
  'kitchen',
  'cashier',
  'waiter',
]
/**
 * Quién tiene la pantalla de cocina entre sus pestañas del salón. Es menos gente que la que puede avanzar
 * comandas (`POS_KITCHEN_ROLES`): la pantalla es de la cocina, y a un mozo o a un cajero no les sirve
 * (pedido de Nacho, 25/11/2026: «solo debe de verse en la cocina»). El dueño la conserva para mirar.
 */
export const POS_KITCHEN_SCREEN_ROLES: ReadonlyArray<TenantRole> = ['owner', 'kitchen']
/**
 * Quién edita el plano del salón (mesas, sectores, números). Desde el 28/11/2026 también la caja, desde el
 * salón (`/salon/plano`): Nacho pidió que el cajero pueda acomodar el mapa en plena noche («Mapa editable
 * para el cajero»). La base lo espeja en las políticas de `floor_plan_*` y `physical_tables`.
 */
export const FLOOR_PLAN_EDIT_ROLES: ReadonlyArray<TenantRole> = ['owner', 'cashier']
export const POS_VIEW_ROLES: ReadonlyArray<TenantRole> = [
  'owner',
  'cashier',
  'waiter',
  'kitchen',
  'host',
]

/**
 * Administración: prerrequisito de ROL. No alcanza con el rol: además hace
 * falta el acceso por persona (`acc_access`, que llega en
 * `TenantAccess.accounting`) y el flag del bar. La contadora lee y exporta; no
 * escribe nada, tampoco por la base.
 */
export const ACCOUNTING_READ_ROLES: ReadonlyArray<TenantRole> = ['owner', 'accountant']
export const ACCOUNTING_WRITE_ROLES: ReadonlyArray<TenantRole> = ['owner']

/**
 * Compras y pagos (01/12/2026): además de los dueños con acceso y la contadora, el encargado (`cashier`), que entra
 * por su rol al nivel «solo compras y pagos»: ve los proveedores con su cuenta corriente y los comprobantes, y carga
 * compras, gastos y pagos. Nada más de Administración. La base lo decide en `acc_buyer_tenant_ids()` y
 * `acc_my_access()` (migración `roles_encargado_compras_y_pagos`); esto es el prerrequisito de rol.
 */
export const ACCOUNTING_BUY_READ_ROLES: ReadonlyArray<TenantRole> = [
  'owner',
  'accountant',
  'cashier',
]
export const ACCOUNTING_BUY_WRITE_ROLES: ReadonlyArray<TenantRole> = ['owner', 'cashier']

/**
 * Compras (docs/features/compras.md). La cocina —y la caja, donde la caja cuenta— cuenta el stock y
 * recibe la mercadería desde el salón (/salon/stock). El dueño revisa y manda los pedidos, y es el único
 * que edita insumos, recetas y proveedores. Espejan las policies `pur_*` y las RPC `pur_submit_count`,
 * `pur_receive_order` y `pur_events_between`.
 */
export const PURCHASING_KITCHEN_ROLES: ReadonlyArray<TenantRole> = ['owner', 'kitchen', 'cashier']
export const PURCHASING_MANAGE_ROLES: ReadonlyArray<TenantRole> = ['owner']

/**
 * ¿Puede sumar a alguien como «Contabilidad»? Solo quien administra los accesos
 * de Administración, con el módulo prendido. Lo usan las actions de Equipo
 * (antes de tocar nada con el cliente de servicio, que saltea los triggers) y
 * sus formularios, que esconden la opción si da `false`.
 */
export function canManageAccountant(accounting: Pick<AccountingAccess, 'enabled' | 'admin'>) {
  return accounting.enabled && accounting.admin
}

/**
 * ¿Puede sumar a alguien como encargado, sacarlo de encargado o cambiarle la contraseña? Con Administración
 * prendida el rol abre Compras y pagos, así que lo maneja quien administra los accesos (como a la contadora; la
 * base lo exige con `encargado_requires_acc_admin` y `protected_accounting_member`). Sin Administración, el
 * encargado es el cajero de siempre: cualquier dueño.
 */
export function canManageEncargado(accounting: Pick<AccountingAccess, 'enabled' | 'admin'>) {
  return !accounting.enabled || accounting.admin
}

/**
 * Roles que Equipo ofrece en sus selects, en el orden de `TENANT_ROLES`.
 * «Contabilidad» aparece solo para quien puede sumarla; `keep` lo mantiene
 * igual en la lista (el rol actual de una fila) para que el select no quede en
 * blanco.
 */
export function assignableRoles(canAddAccountant: boolean, keep?: TenantRole): TenantRole[] {
  return TENANT_ROLES.filter((role) => role !== 'accountant' || canAddAccountant || role === keep)
}

// ──────────────────────────────────────────────────────────
// Ruteo del workspace manager por rol
// ──────────────────────────────────────────────────────────

/** Roles acotados del manager: TODOS tienen que tener prefijos (lo chequea el compilador abajo). */
export const SCOPED_MANAGER_ROLES = [
  'editor',
  'host',
  'accountant',
] as const satisfies ReadonlyArray<TenantRole>

type ScopedManagerRole = (typeof SCOPED_MANAGER_ROLES)[number]

/** Home de cada rol al loguearse o al caer en una ruta que no le corresponde. */
export function homePathForRole(role: string, slug: string): string {
  switch (role) {
    case 'editor':
      return `/${slug}/menu`
    case 'host':
      // La anfitriona arranca en la lista de Reservas: es donde trabaja el día
      // (buscar, filtrar, pasar lista). El calendario queda a un toque.
      return `/${slug}/reservas`
    case 'accountant':
      // La contadora vive en Administración: no ve nada más del panel.
      return `/${slug}/administracion`
    case 'cashier':
    case 'waiter':
    case 'kitchen':
      return `/${slug}/salon`
    default:
      return `/${slug}`
  }
}

/**
 * Prefijos (primer segmento después del slug) permitidos en el workspace
 * manager para los roles acotados. El proxy redirige cualquier otra ruta al
 * home del rol; el layout del panel repite el chequeo con el rol real de la
 * base (el JWT puede traer un rol viejo hasta 1 h), y las páginas + RLS siguen
 * siendo la defensa en profundidad. `owner` no aparece: navega libre. Los roles
 * de salón tampoco: viven en /salon.
 *
 * `canAccessManagerPath` mira solo el primer segmento: 'reservas' abre para el
 * host la lista (su home), el alta (/reservas/nuevo) y la ficha
 * (/reservas/[id]); 'eventos', el calendario, desde donde también reserva;
 * 'ventas-online', las compras de la cartelera (TICKET_SALES_ROLES).
 */
export const MANAGER_SCOPED_PREFIXES: Partial<Record<TenantRole, ReadonlyArray<string>>> = {
  // 'tareas' (15/11/2026): el tablero de marketing es también de Contenido y de la anfitriona.
  editor: ['menu', 'tareas'],
  host: ['reservas', 'eventos', 'operativo', 'ventas-online', 'mis-numeros', 'tareas'],
  accountant: ['administracion'],
} satisfies Record<ScopedManagerRole, ReadonlyArray<string>>

/**
 * Lo del panel de gestión que puede abrir un rol del salón. Su casa sigue siendo /salon.
 *   · El encargado (01/12/2026) entra a Administración, donde la sección lo deja solo en Compras y pagos (la base y
 *     la página deciden el resto).
 *   · Y a Reservas: la lista con el buscador, el Operativo y el Calendario, con Tex. Hasta ese día los encargados
 *     entraban como dueños y trabajaban las reservas desde ahí; al pasarlos a Encargado, Alta Córdoba —que no usa el
 *     punto de venta— se quedó sin el Operativo, el calendario, el buscador y Tex. Las páginas y la base ya los
 *     dejaban (`RESERVATION_STAFF_ROLES`); «Ventas online» no (`TICKET_SALES_ROLES`).
 */
export const STAFF_MANAGER_PREFIXES: Partial<Record<TenantRole, ReadonlyArray<string>>> = {
  cashier: ['administracion', 'reservas', 'operativo', 'eventos'],
  // El mozo también recepciona y carga reservas (01/12/2026: «los mozos también hacen de recepcionista»; los socios,
  // «no le demos tanta vuelta a lo que es mozo, encargados»): las mismas reservas que el encargado. Administración no.
  waiter: ['reservas', 'operativo', 'eventos'],
}

/** ¿Este rol del salón puede abrir esta ruta del panel? (rest = segmentos post-slug) */
export function canStaffAccessManagerPath(role: string, rest: ReadonlyArray<string>): boolean {
  const allowed = STAFF_MANAGER_PREFIXES[role as TenantRole]
  const head = rest[0]
  return Boolean(allowed && head && allowed.includes(head))
}

/** ¿Puede este rol ver esta ruta del workspace manager? (rest = segmentos post-slug) */
export function canAccessManagerPath(role: string, rest: ReadonlyArray<string>): boolean {
  const scoped = MANAGER_SCOPED_PREFIXES[role as TenantRole]
  if (!scoped) return true
  const head = rest[0]
  if (!head) return false // el home "/" del manager es del owner; los acotados van al suyo
  return scoped.includes(head)
}

/**
 * Sub-rutas de /salon accesibles para roles que NO viven en el salón. El host
 * usa el panel operativo (vista en vivo de reservas) durante el servicio —
 * misma capacidad de lectura que SALON_READ_ROLES — y la puerta, porque quien
 * recibe a la gente es quien valida las entradas. Con el punto de venta suma el
 * mapa del salón y la mesa.
 */
export function canAccessSalonPath(role: string, rest: ReadonlyArray<string>): boolean {
  if (role === 'host') {
    // Con el punto de venta, la anfitriona también sienta a la gente: el mapa y la mesa (POS_FLOOR_ROLES).
    // Si el bar no lo tiene prendido, la página misma responde que no existe.
    return (
      rest[1] === 'reservas-operativo' ||
      rest[1] === 'puerta' ||
      rest[1] === 'mapa' ||
      rest[1] === 'mesa'
    )
  }
  return false
}
