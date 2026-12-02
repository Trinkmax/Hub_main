import { redirect } from 'next/navigation'
import { claimForTenantId } from '@/lib/tenant/claims'
import { getCurrentUser, getTenantClaims } from '@/lib/tenant/current'
import { homePathFor } from '@/lib/tenant/permissions'

/**
 * `/` sólo decide a qué bar mandar al usuario. Todo sale del JWT (verificado
 * localmente): memberships + bar activo vienen en `app_metadata`. La query a
 * memberships queda como fallback para tokens emitidos antes del hook.
 */
export default async function HomePage() {
  const user = await getCurrentUser()
  if (!user) redirect('/login')

  const tenants = await getTenantClaims()
  if (tenants.length === 0) redirect('/onboarding')

  const active = user.activeTenantId ? claimForTenantId(tenants, user.activeTenantId) : null
  const target = active ?? tenants[0]
  if (!target) redirect('/onboarding')

  // Cada uno a su inicio, según lo que puede (el que atiende al salón, la contadora a Administración, Contenido a
  // la carta, la reservista a reservas; el dueño al panel): un rebote menos en el proxy.
  redirect(homePathFor(target, target.slug))
}
