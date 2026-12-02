import { DoorClosed } from 'lucide-react'
import { notFound, redirect } from 'next/navigation'
import { EmptyState } from '@/components/ui/empty-state'
import { isFeatureEnabled } from '@/lib/platform/features'
import { can, homePathFor, requireTenantAccess, TenantNotFoundError } from '@/lib/tenant'

/**
 * La raíz del salón reparte: cada uno a lo que más usa, según lo que puede (su rol, como lo editó el dueño) y lo que el bar
 * tiene prendido.
 */
export default async function SalonRootPage({
  params,
}: {
  params: Promise<{ tenantSlug: string }>
}) {
  const { tenantSlug } = await params

  let access: Awaited<ReturnType<typeof requireTenantAccess>>
  try {
    access = await requireTenantAccess(tenantSlug)
  } catch (error) {
    if (error instanceof TenantNotFoundError) notFound()
    throw error
  }
  const salon = `/${tenantSlug}/salon`

  // Con el punto de venta prendido, el inicio del salón es el mapa en vivo; la cocina entra a su pantalla.
  if (isFeatureEnabled(access.tenant, 'pos')) {
    if (can(access, 'floor') && access.role !== 'kitchen') redirect(`${salon}/mapa`)
    if (can(access, 'kitchen')) redirect(`${salon}/tele`)
  }
  // Sin punto de venta: lo que más hace el staff en el turno es escanear el
  // QR del socio para acreditarle el consumo. Ese es el home.
  if (can(access, 'loyalty')) redirect(`${salon}/escanear`)
  // La cocina no ve las reservas: sin punto de venta, lo suyo es el stock (Compras).
  if (can(access, 'stock') && isFeatureEnabled(access.tenant, 'purchasing')) {
    redirect(`${salon}/stock`)
  }
  if (can(access, 'reservations')) redirect(`${salon}/reservas-operativo`)
  if (can(access, 'door') && isFeatureEnabled(access.tenant, 'ticket_door')) {
    redirect(`${salon}/puerta`)
  }
  // Nada del salón: si tiene algo del panel, va ahí.
  const home = homePathFor(access, tenantSlug)
  if (home !== salon) redirect(home)
  return (
    <EmptyState
      icon={DoorClosed}
      title="Tu rol todavía no tiene nada para ver acá"
      description="Pedile a un dueño que revise tu rol en Equipo › Roles."
    />
  )
}
