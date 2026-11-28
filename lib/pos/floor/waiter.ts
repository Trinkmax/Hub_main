/**
 * De quién es cada mesa — PURO y testeado (`tests/lib/pos-floor-prep.test.ts`).
 *
 * Cada mesa abierta tiene quién la atiende (`table_sessions.waiter_id`: el mozo que la abrió, el primer
 * mozo que le cargó un pedido, o quien se la tomó o se la pasaron). Sirve para dos cosas: a quién le llega
 * el aviso de «para retirar» y el filtro «Mis mesas».
 *
 * NO bloquea nada. El 26/11 la mesa de otro mozo se mostraba tomada (con candado); después de la primera
 * noche con el salón completo Nacho pidió lo contrario (28/11/2026): «No haya bloqueos operativos de mozo
 * cuando sientan a alguien en su mesa, o sea que cualquier mozo pueda atender cualquier mesa». Desde ahí:
 *   · cualquier mozo carga, sirve, pide la cuenta y cobra en cualquier mesa;
 *   · un mozo puede tomar una mesa que atiende otro (pasa a ser suya) y pasar la que atiende;
 *   · el encargado (dueño, caja, anfitriona) además la puede dejar sin nadie.
 */
import type { TenantRole } from '@/lib/tenant/types'

/** `mine` = la atiendo yo · `other` = la atiende otra persona · `none` = todavía nadie. */
export type TableOwner = 'mine' | 'other' | 'none'

export function tableOwner(
  waiterId: string | null | undefined,
  me: string | null | undefined,
): TableOwner {
  if (!waiterId) return 'none'
  return me && waiterId === me ? 'mine' : 'other'
}

/** Quién reparte las mesas: las pueden pasar a cualquiera o dejarlas sin nadie. */
const MANAGER_ROLES: ReadonlySet<string> = new Set(['owner', 'cashier', 'host'])

export function isFloorManager(role: TenantRole | string | null | undefined): boolean {
  return typeof role === 'string' && MANAGER_ROLES.has(role)
}

/**
 * Qué puede hacer esta persona con quién atiende una mesa (lo mismo que decide `pos_assign_waiter`):
 *   `take`   tomarla: pasa a atenderla ella (no es suya todavía, la atienda otro o nadie);
 *   `pass`   pasársela a alguien (es suya, o es quien reparte);
 *   `clear`  dejarla sin nadie (solo quien reparte).
 */
export function waiterMoves(
  role: TenantRole | string | null | undefined,
  owner: TableOwner,
): { take: boolean; pass: boolean; clear: boolean } {
  const manager = isFloorManager(role)
  if (manager) return { take: owner !== 'mine', pass: true, clear: owner !== 'none' }
  if (role === 'waiter') return { take: owner !== 'mine', pass: owner === 'mine', clear: false }
  return { take: false, pass: false, clear: false }
}

/** El nombre en corto, para una bandera chica: «Sofía Giménez» → «Sofía». */
export function shortName(name: string | null | undefined): string {
  const clean = (name ?? '').trim()
  if (!clean) return ''
  const first = clean.split(/\s+/)[0] ?? clean
  return first.length > 12 ? `${first.slice(0, 11)}…` : first
}
