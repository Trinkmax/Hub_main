import 'server-only'
import { cookies } from 'next/headers'
import { getCurrentUser, getMembershipsForUser } from '@/lib/tenant/current'

/**
 * ¿Quien mira las páginas públicas es dueño de este bar? Solo decide la VISTA
 * PREVIA (ver también lo no publicado): no da acceso a nada más. Sale del JWT
 * verificado localmente; con un token viejo sin claims, de la base.
 */
export async function viewerOwnsTenant(tenantSlug: string): Promise<boolean> {
  const user = await getCurrentUser()
  if (!user) return false
  if (user.tenants) return user.tenants.some((t) => t.slug === tenantSlug && t.role === 'owner')
  const memberships = await getMembershipsForUser()
  return memberships.some((m) => m.tenant.slug === tenantSlug && m.role === 'owner')
}

/**
 * ¿Quien mira tiene sesión en el sistema? Acá solo entra el equipo de un bar (los clientes no tienen cuenta), así que alcanza
 * con que esté la cookie: sin ir a la base. Decide nada más si se lo cuenta en el píxel.
 */
export async function viewerIsTeam(): Promise<boolean> {
  const jar = await cookies()
  return jar.getAll().some(({ name }) => /^sb-.+-auth-token(?:\.\d+)?$/.test(name))
}
