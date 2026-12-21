import 'server-only'
import { notFound } from 'next/navigation'
import { isFeatureEnabled } from '@/lib/platform/features'
import { createClient } from '@/lib/supabase/server'
import {
  RoleRequiredError,
  requirePermission,
  requireTenantAccess,
  TenantNotFoundError,
} from '@/lib/tenant'

/**
 * La puerta de cada página de Costos: el permiso `costs` y la función prendida en el bar. Si falta algo, 404: no se
 * muestra que la sección existe. El superadmin la ve aunque el bar la tenga apagada (para probarla), como Compras.
 */
export async function requireCostsPage(tenantSlug: string) {
  let access: Awaited<ReturnType<typeof requireTenantAccess>>
  try {
    access = await requireTenantAccess(tenantSlug)
    requirePermission(access, 'costs')
  } catch (error) {
    if (error instanceof TenantNotFoundError || error instanceof RoleRequiredError) notFound()
    throw error
  }
  if (!access.isPlatformAdmin && !isFeatureEnabled(access.tenant, 'costs')) notFound()
  return access
}

/** El nombre de pila de quien mira, para firmar los cambios de precio. Sale del JWT (sin viaje). */
export async function actorName(): Promise<string | null> {
  const supabase = await createClient()
  const { data } = await supabase.auth.getClaims()
  const meta: unknown = data?.claims?.user_metadata
  if (!meta || typeof meta !== 'object') return null
  const raw = (meta as Record<string, unknown>).full_name ?? (meta as Record<string, unknown>).name
  if (typeof raw !== 'string') return null
  const first = raw.trim().split(/\s+/)[0] ?? ''
  return first ? first.slice(0, 40) : null
}
