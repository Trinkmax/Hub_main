import {
  DEFAULT_PERMISSIONS,
  type Permission,
  type PermissionViewer,
} from '@/lib/tenant/permissions'
import type { TenantRole } from '@/lib/tenant/types'

/**
 * Lo que puede un rol de fábrica, para los `requireTenantAccess` de mentira y para armar quién mira. Las pruebas de siempre
 * siguen valiendo así: lo que cada rol podía, lo puede sin que nadie haya editado nada.
 */
export function factoryPermissions(role: string): ReadonlyArray<Permission> {
  return DEFAULT_PERMISSIONS[role as TenantRole] ?? []
}

/** Alguien con ese rol, como viene de fábrica (o con otros permisos). */
export function viewerAs(
  role: TenantRole,
  permissions = factoryPermissions(role),
): PermissionViewer {
  return { role, permissions }
}
