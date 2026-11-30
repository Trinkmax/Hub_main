import { redirect } from 'next/navigation'
import { NewCountForm } from '@/components/purchasing/kitchen/new-count-form'
import { todayInCordoba } from '@/lib/dates'
import { kitchenBranch, requirePurchasingPage, viewerFirstName } from '@/lib/purchasing/access'
import { getCatalog, getOpenCount } from '@/lib/purchasing/queries'
import { PURCHASING_KITCHEN_ROLES } from '@/lib/tenant/roles'

export const metadata = { title: 'Salón · Nuevo conteo' }
export const dynamic = 'force-dynamic'

export default async function NewCountPage({
  params,
}: {
  params: Promise<{ tenantSlug: string }>
}) {
  const { tenantSlug } = await params
  const { tenant } = await requirePurchasingPage(tenantSlug, PURCHASING_KITCHEN_ROLES)
  const { branch } = await kitchenBranch(tenantSlug)
  const [open, catalog, firstName] = await Promise.all([
    getOpenCount(tenant.id, branch.id),
    getCatalog(tenant.id),
    viewerFirstName(),
  ])
  // Hay uno solo abierto por sucursal: si alguien ya empezó, se sigue ese.
  if (open) redirect(`/${tenantSlug}/salon/stock/conteo/${open.id}`)
  const today = todayInCordoba()
  return (
    <NewCountForm
      slug={tenantSlug}
      today={today}
      schedule={{
        countWeekdays: catalog.settings.countWeekdays,
        countWindows: catalog.settings.countWindows,
        arriveDaysBefore: catalog.settings.arriveDaysBefore,
      }}
      defaultName={firstName}
    />
  )
}
