import { can, type PermissionViewer } from '@/lib/tenant/permissions'
import type { AccountingAccess } from '@/lib/tenant/types'

/**
 * Qué puede cada uno con las horas extra (audios de un socio, 14/12/2026). Espejo de `private.acc_overtime_level`: la
 * base vuelve a decidir todo en cada lectura y en cada carga; esto decide qué se muestra y corta temprano. Puro: lo usan
 * el layout de Administración, el menú, las páginas, las acciones y las pruebas.
 *
 * - `full`: un socio (acceso completo a Administración). Todo el bar: carga, corrige y pasa a los libros.
 * - `staff`: un rol con «Horas extra» (el Encargado, de fábrica) o un dueño con «solo compras y pagos». Carga y corrige en
 *   sus sucursales; ve las horas extra del mes de ahí. No ve sueldos ni libros.
 * - `read`: la contadora. Mira.
 * - `null`: nada (un dueño sin acceso a Administración tampoco: Administración se da persona por persona).
 *
 * Sin Administración prendida y en marcha no hay a quién pagarle: el equipo sale de Sueldos.
 */
export type OvertimeAccess = 'full' | 'staff' | 'read' | null

export function overtimeAccess(
  viewer: PermissionViewer & { accounting: AccountingAccess },
): OvertimeAccess {
  const acc = viewer.accounting
  if (!acc.enabled || !acc.setUp) return null
  if (viewer.role === 'owner') {
    if (acc.write) return 'full'
    if (acc.scope === 'purchases' || (acc.buyWrite === true && !acc.read)) return 'staff'
    return acc.read ? 'read' : null
  }
  if (viewer.role === 'accountant') return acc.read ? 'read' : null
  return can(viewer, 'overtime') ? 'staff' : null
}

/** ¿Carga horas extra? Un socio o alguien del equipo con el permiso. */
export function loadsOvertime(access: OvertimeAccess): access is 'full' | 'staff' {
  return access === 'full' || access === 'staff'
}
