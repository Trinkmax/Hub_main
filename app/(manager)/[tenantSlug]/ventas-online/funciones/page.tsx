import { notFound } from 'next/navigation'
import { PageHeader } from '@/components/ui/page-header'
import { PageShell } from '@/components/ui/page-shell'
import { branchFilterOf } from '@/lib/branches/filter'
import { getBranchScope } from '@/lib/branches/scope'
import {
  RoleRequiredError,
  requireRole,
  requireTenantAccess,
  TenantNotFoundError,
} from '@/lib/tenant'
import { TICKET_SALES_ROLES } from '@/lib/tenant/roles'
import { listCapacityFunctions } from '@/lib/ticketing/queries'
import { SalesTabs } from '../_components/sales-tabs'
import { CapacityList, type CapacityResult } from './_components/capacity-list'

export const metadata = { title: 'Funciones y cupos' }

// Los lugares cambian con cada venta y cada reserva: nada que prerenderizar.
export const dynamic = 'force-dynamic'

/**
 * Las funciones que vienen, con cuántos entran y cómo van. Pedido de los socios del
 * 11/11/2026: el cupo del cine es 54, pero a veces van a 100 y a veces a menos, y lo tiene que
 * poder cambiar Luz. Entran el dueño y la anfitriona, igual que a las ventas.
 *
 * Desde el 26/11/2026 cada fecha tiene además su interruptor de venta (pedido de Nacho Badra):
 * frenada, sigue en la cartelera como «Agotado» y no se puede comprar, para llenar primero la
 * función más cercana. Desde el 30/11, «Avisar»: la cartelera dice cuántos lugares quedan (el
 * número real) aunque no sean los últimos 10.
 */
export default async function FuncionesPage({
  params,
  searchParams,
}: {
  params: Promise<{ tenantSlug: string }>
  searchParams: Promise<{ pelicula?: string | string[] }>
}) {
  const { tenantSlug } = await params
  const { pelicula } = await searchParams

  let access: Awaited<ReturnType<typeof requireTenantAccess>>
  try {
    access = await requireTenantAccess(tenantSlug)
    requireRole(access.role, TICKET_SALES_ROLES)
  } catch (error) {
    if (error instanceof TenantNotFoundError) notFound()
    if (error instanceof RoleRequiredError) notFound()
    throw error
  }

  // Las funciones de la sucursal que se mira: el cupo es de cada sala y nunca se suma entre dos.
  const branch = branchFilterOf(await getBranchScope(tenantSlug))
  const result: CapacityResult = await listCapacityFunctions(access.tenant.id, branch).then(
    (functions): CapacityResult => ({ ok: true, functions }),
    (): CapacityResult => ({ ok: false }),
  )

  return (
    <PageShell width="comfortable">
      <PageHeader
        eyebrow="Entradas"
        title="Ventas online"
        description="Cuántas personas entran en cada función y cuáles están a la venta. Si cambiás un cupo, frenás una fecha o prendés «Avisar» (la cartelera dice cuántos lugares quedan), se actualiza sola, y lo que queda se recalcula con cada venta y con cada reserva que se carga a mano."
      />
      <SalesTabs tenantSlug={tenantSlug} active="funciones" />
      <CapacityList
        tenantSlug={tenantSlug}
        result={result}
        film={typeof pelicula === 'string' ? pelicula : null}
      />
    </PageShell>
  )
}
