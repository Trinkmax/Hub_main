import {
  DEFAULT_PERMISSIONS,
  type Permission,
  type PermissionViewer,
  readPermissions,
} from './permissions'
import { type AccountingAccess, isTenantRole, TENANT_ROLES, type TenantRole } from './types'

/**
 * «Ver como»: un dueño mira el panel con el rol de otra persona del equipo. Nació para grabar tutoriales (pedido de
 * Ignacio Baldovino del 13/11/2026) y desde el 02/12/2026 sirve también para probar un rol que se acaba de editar
 * (Equipo › Roles › «Verlo como este rol»). Ver docs/features/ver-como.md.
 *
 * Vive en la app, no en la base, y SOLO BAJA permisos:
 *   · `requireTenantAccess` devuelve el rol elegido con lo que puede, así el menú, las pantallas y cada
 *     `requirePermission` de las actions se comportan como para esa persona;
 *   · el proxy rutea con ese rol (al salón, a la carta, a Reservas…);
 *   · la sesión de Supabase sigue siendo la del dueño, así que la RLS lo deja hacer todo lo
 *     que hace un dueño: lo que la app ya no le muestra, la base igual se lo permitiría.
 *
 * Módulo PURO (sin `server-only`): lo usan el proxy, el server y los tests.
 */

/**
 * La cookie: `<id del usuario>:<rol>:<nombre>:<permisos>:<clave>`. httpOnly; la escribe y la borra `setViewAs`. Lleva los permisos
 * que tenía el rol al elegirlo: así el proxy rutea y las páginas deciden sin ir a la base. No hace falta confiar en ella:
 * quien la usa es dueño, y lo que dice solo le saca cosas.
 */
export const VIEW_AS_COOKIE = 'hub_view_as'

/** 12 horas: alcanza para una tarde de grabación y no queda prendida días. */
export const VIEW_AS_MAX_AGE_SECONDS = 12 * 60 * 60

/** El rol que se está mirando. */
export type ViewAsTarget = PermissionViewer & {
  /** Con qué se eligió: un rol de fábrica (`waiter`) o el id de uno del bar. */
  key: string
  /** Cómo se llama en este bar («Mozo», «Encargada de marketing»). */
  name: string
}

/** Los roles que se pueden mirar. «Dueño» no está: volver a dueño es salir del modo. */
export const VIEW_AS_ROLES: ReadonlyArray<TenantRole> = TENANT_ROLES.filter(
  (role) => role !== 'owner',
)

/**
 * Las opciones del selector, en el orden en que se muestran, con adónde lleva cada una: primero
 * los que trabajan en el panel y después los del salón. Dueño va primero: es volver a ver todo.
 */
export const VIEW_AS_CHOICES: ReadonlyArray<{ role: TenantRole; lands: string }> = [
  { role: 'owner', lands: 'Todo el panel' },
  { role: 'host', lands: 'Reservas' },
  { role: 'editor', lands: 'Carta' },
  { role: 'accountant', lands: 'Administración' },
  { role: 'cashier', lands: 'Salón' },
  { role: 'waiter', lands: 'Salón' },
  { role: 'kitchen', lands: 'Cocina' },
]

export function encodeViewAs(userId: string, target: ViewAsTarget): string {
  return [
    userId,
    target.role,
    encodeURIComponent(target.name),
    target.permissions.join('.'),
    target.key,
  ].join(':')
}

/**
 * El rol que la cookie pide mirar, o `null`. Solo vale para el usuario que la pidió: si en la
 * misma compu después entra otra persona, no la hereda. Un rol que no existe, o «dueño», no
 * cuenta.
 */
export function readViewAs(
  raw: string | null | undefined,
  userId: string | null | undefined,
): ViewAsTarget | null {
  if (!raw || !userId) return null
  const [owner, role, name, list, key] = raw.split(':')
  if (owner !== userId || !isTenantRole(role) || role === 'owner') return null
  let label = ''
  try {
    label = decodeURIComponent(name ?? '').slice(0, 40)
  } catch {
    // Un nombre roto no vale la pena: se muestra el del rol.
  }
  const permissions: ReadonlyArray<Permission> =
    list === undefined ? DEFAULT_PERMISSIONS[role] : readPermissions(list.split('.'), role)
  return { role, key: key || role, name: label, permissions }
}

/**
 * ¿Puede usar «Ver como» en este bar? El dueño de ESE bar: así el rol que mira siempre tiene menos permisos que el suyo.
 */
export function canViewAs(realRole: TenantRole): boolean {
  return realRole === 'owner'
}

/**
 * Administración como la ve ese rol. La contadora lee (si el dueño lee) pero no carga, no
 * cierra meses ni da accesos; quien tiene «Compras y pagos» por su rol entra ahí (si el dueño carga compras); el
 * resto del equipo no la ve.
 */
export function accountingAs(real: AccountingAccess, viewer: PermissionViewer): AccountingAccess {
  if (viewer.role === 'owner') return real
  const none: AccountingAccess = {
    enabled: real.enabled,
    setUp: real.setUp,
    read: false,
    write: false,
    admin: false,
    canSetUp: false,
    buyRead: false,
    buyWrite: false,
    scope: null,
  }
  if (viewer.role === 'accountant') return { ...none, read: real.read, buyRead: real.read }
  const buys =
    viewer.permissions.includes('accounting_purchases') &&
    real.enabled &&
    real.setUp &&
    (real.write || real.buyWrite === true)
  return buys ? { ...none, buyRead: true, buyWrite: true, scope: 'purchases' } : none
}

export type ViewAsResolution = PermissionViewer & {
  /** El rol de verdad en el bar. */
  realRole: TenantRole
  /** «Ver como»: el rol que se está mirando, o null. */
  viewAs: ViewAsTarget | null
  /** Puede usar el selector en este bar. */
  canViewAs: boolean
  /** Mirando otro rol no es superadmin: no se le abren los paneles ocultos del bar. */
  isPlatformAdmin: boolean
  accounting: AccountingAccess
}

/** Lo que devuelve la base + la cookie → con qué rol se ve el panel. */
export function resolveViewAs(input: {
  realRole: TenantRole
  permissions: ReadonlyArray<Permission>
  isPlatformAdmin: boolean
  accounting: AccountingAccess
  cookie: string | null | undefined
  userId: string
}): ViewAsResolution {
  const allowed = canViewAs(input.realRole)
  const viewAs = allowed ? readViewAs(input.cookie, input.userId) : null
  if (!viewAs) {
    return {
      role: input.realRole,
      permissions: input.permissions,
      realRole: input.realRole,
      viewAs: null,
      canViewAs: allowed,
      isPlatformAdmin: input.isPlatformAdmin,
      accounting: input.accounting,
    }
  }
  return {
    role: viewAs.role,
    permissions: viewAs.permissions,
    realRole: input.realRole,
    viewAs,
    canViewAs: true,
    isPlatformAdmin: false,
    accounting: accountingAs(input.accounting, viewAs),
  }
}

/**
 * Con quién rutea el PROXY. Acepta la cookie de cualquier dueño: como solo baja permisos, alguien que se la fabrique
 * solo se manda a sí mismo a una pantalla menor.
 */
export function routingViewer<V extends PermissionViewer>(
  claim: V | null,
  cookie: string | null | undefined,
  userId: string,
): V | PermissionViewer | null {
  if (claim?.role !== 'owner') return claim
  return readViewAs(cookie, userId) ?? claim
}
