import { type AccountingAccess, isTenantRole, TENANT_ROLES, type TenantRole } from './types'

/**
 * Los roles como identidad: cómo se llaman y quién puede darlos. Lo que cada uno PUEDE hacer son permisos que edita cada
 * bar (`permissions.ts`): acá no hay listas de «qué roles pueden tal cosa».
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

/** Quién es cada uno, en una línea. Lo que ve cada rol sale de sus permisos (`roleSummary`), que el bar puede cambiar. */
export const ROLE_DESCRIPTIONS: Record<TenantRole, string> = {
  owner: 'Ve todo y decide todo: el equipo, los roles y la configuración.',
  cashier: 'Lleva el turno: el salón, la caja y lo que pasa con los proveedores.',
  waiter: 'Atiende las mesas y recibe a la gente.',
  kitchen: 'Cocina lo que entra y cuenta el stock.',
  editor: 'Hace la carta y el contenido del bar.',
  host: 'Toma las reservas y arma la agenda.',
  accountant:
    'Ve y exporta Administración entera: libros, IVA, cuentas corrientes y cajas. No carga ni cambia nada, y no ve el resto del panel.',
}

/** El color de cada rol de fábrica (los propios eligen el suyo). Para reconocerlos de un vistazo en Equipo y Roles. */
export const ROLE_COLORS: Record<TenantRole, string> = {
  owner: '#2f5d50',
  cashier: '#b4632b',
  waiter: '#3d6ea8',
  kitchen: '#9a3f38',
  editor: '#7a5aa6',
  host: '#4c8a57',
  accountant: '#5f6b76',
}

/**
 * Label para mostrar un rol que llega como texto (la vista previa de una
 * invitación, un prop `string`). Un valor que no conocemos se muestra tal cual
 * en vez de romper la pantalla.
 */
export function roleLabel(role: string): string {
  return isTenantRole(role) ? ROLE_LABELS[role] : role
}

/** «Encargado», o «Encargado · Contenido» si tiene más de uno. `names` son los de la base (vacío: el de fábrica). */
export function roleNamesLabel(role: TenantRole, names?: ReadonlyArray<string> | null): string {
  return names && names.length > 0 ? names.join(' · ') : ROLE_LABELS[role]
}

/**
 * Administración: prerrequisito de ROL. No alcanza con el rol: además hace
 * falta el acceso por persona (`acc_access`, que llega en
 * `TenantAccess.accounting`) y el flag del bar. La contadora lee y exporta; no
 * escribe nada, tampoco por la base. «Compras y pagos» es un permiso que se le
 * da a un rol (`accounting_purchases`): ver `lib/accounting/access.ts`.
 */
export const ACCOUNTING_READ_ROLES: ReadonlyArray<TenantRole> = ['owner', 'accountant']
export const ACCOUNTING_WRITE_ROLES: ReadonlyArray<TenantRole> = ['owner']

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
 * ¿Puede darle (o sacarle) a alguien un rol que entra a Compras y pagos, o cambiar ese permiso en un rol? Con
 * Administración prendida eso abre Administración, así que lo maneja quien da los accesos (como a la contadora; la base
 * lo exige con `encargado_requires_acc_admin` y `protected_accounting_member`). Sin Administración no abre nada:
 * cualquier dueño.
 */
export function canManagePurchasesAccess(accounting: Pick<AccountingAccess, 'enabled' | 'admin'>) {
  return !accounting.enabled || accounting.admin
}

/**
 * Los roles de fábrica en el orden de `TENANT_ROLES`. «Contabilidad» aparece solo para quien puede sumarla; `keep` la
 * mantiene igual en la lista (el rol actual de una fila) para que el selector no quede en blanco.
 */
export function assignableRoles(canAddAccountant: boolean, keep?: TenantRole): TenantRole[] {
  return TENANT_ROLES.filter((role) => role !== 'accountant' || canAddAccountant || role === keep)
}
