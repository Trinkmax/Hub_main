import { OrdersPanel } from '@/components/purchasing/panel/orders-panel'
import { branchFilterOf } from '@/lib/branches/filter'
import { getBranchScope } from '@/lib/branches/scope'
import { requirePurchasingPage } from '@/lib/purchasing/access'
import { getPanelData } from '@/lib/purchasing/queries'

export const metadata = { title: 'Compras · Pedidos' }
// Lo mueven varios a la vez (la cocina manda, un socio aprueba): nunca una versión cacheada.
export const dynamic = 'force-dynamic'

export default async function ComprasPage({ params }: { params: Promise<{ tenantSlug: string }> }) {
  const { tenantSlug } = await params
  const { tenant } = await requirePurchasingPage(tenantSlug, 'purchasing')
  // Los pedidos de la sucursal que se mira arriba (en «Todas», todos, cada uno con su sucursal).
  const scope = await getBranchScope(tenantSlug)
  const data = await getPanelData(
    tenant.id,
    branchFilterOf(scope),
    scope.branches.map((branch) => branch.id),
  )
  return (
    <OrdersPanel
      slug={tenantSlug}
      tenantName={tenant.name}
      data={data}
      branches={scope.current ? [scope.current] : scope.branches}
    />
  )
}
