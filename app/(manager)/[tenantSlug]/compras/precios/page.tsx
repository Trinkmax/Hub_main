import { PricesSheet } from '@/components/costs/prices/prices-sheet'
import { PageShell } from '@/components/ui/page-shell'
import { requireCostsPage } from '@/lib/costs/access'
import { getCostCatalog, getPriceChanges } from '@/lib/costs/queries'
import { priceRows } from '@/lib/costs/view'
import { todayInCordoba } from '@/lib/dates'

export const metadata = { title: 'Precios de los insumos · Compras' }
export const dynamic = 'force-dynamic'

/**
 * Compras › Precios: lo que se paga por cada insumo. La lista es la de Compras › Insumos (no se duplica ni se cambia);
 * acá solo se le pone el precio, que es lo que usan las fichas para calcular su costo.
 */
export default async function PreciosPage({ params }: { params: Promise<{ tenantSlug: string }> }) {
  const { tenantSlug } = await params
  const { tenant } = await requireCostsPage(tenantSlug)
  const [catalog, history] = await Promise.all([
    getCostCatalog(tenant.id),
    getPriceChanges(tenant.id),
  ])
  const today = todayInCordoba()
  return (
    <PageShell className="space-y-4 py-4 sm:py-5">
      <h1 className="sr-only">Precios de los insumos</h1>
      <PricesSheet
        slug={tenantSlug}
        rows={priceRows(catalog, today)}
        today={today}
        history={history}
      />
    </PageShell>
  )
}
