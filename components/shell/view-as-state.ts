import type { TenantAccess } from '@/lib/tenant'
import { ROLE_LABELS } from '@/lib/tenant/roles'
import type { ViewAsState } from './view-as'

/**
 * Lo que el menú de usuario necesita de «Ver como». `null`: esta persona no lo usa y no se muestra nada. Un dueño entra
 * desde Equipo › Roles («Verlo como este rol») y el menú le muestra cómo volver; los superadmins, que graban los
 * tutoriales, tienen además la lista de roles en el menú.
 */
export function viewAsState(
  slug: string,
  access: Pick<TenantAccess, 'canViewAs' | 'viewAs' | 'isSuperAdmin'>,
): ViewAsState | null {
  if (!access.canViewAs || (!access.viewAs && !access.isSuperAdmin)) return null
  return {
    slug,
    viewAs: access.viewAs
      ? { key: access.viewAs.key, name: access.viewAs.name || ROLE_LABELS[access.viewAs.role] }
      : null,
    canPick: access.isSuperAdmin,
  }
}
