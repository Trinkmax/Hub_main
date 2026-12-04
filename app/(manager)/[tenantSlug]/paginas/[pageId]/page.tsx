import { notFound } from 'next/navigation'
import {
  countExamResultsByPage,
  getLandingPage,
  getLandingViewSeries,
  listLandingVersions,
} from '@/lib/landings/queries'
import { getLandingSelling, listSalesByPage } from '@/lib/landings/sell-queries'
import { getLandingsBase } from '@/lib/landings/urls'
import {
  can,
  RoleRequiredError,
  requirePermission,
  requireTenantAccess,
  TenantNotFoundError,
} from '@/lib/tenant'
import { LandingEditor } from './_components/landing-editor'

export const metadata = { title: 'Editar página' }

// El editor arranca con lo último guardado, siempre.
export const dynamic = 'force-dynamic'

export default async function EditarPaginaPage({
  params,
}: {
  params: Promise<{ tenantSlug: string; pageId: string }>
}) {
  const { tenantSlug, pageId } = await params

  let access: Awaited<ReturnType<typeof requireTenantAccess>>
  try {
    access = await requireTenantAccess(tenantSlug)
    requirePermission(access, 'publishing')
  } catch (error) {
    if (error instanceof TenantNotFoundError) notFound()
    if (error instanceof RoleRequiredError) notFound()
    throw error
  }

  const page = await getLandingPage(access.tenant.id, pageId)
  if (!page) notFound()

  const seesSales = can(access, 'online_sales')
  const [versions, views, landingsBase, resultCounts, selling, sales] = await Promise.all([
    listLandingVersions(access.tenant.id, page.id),
    getLandingViewSeries(access.tenant.id, page.id),
    getLandingsBase(),
    countExamResultsByPage(access.tenant.id),
    getLandingSelling(access.tenant.id),
    seesSales ? listSalesByPage(access.tenant.id, page.id) : null,
  ])

  return (
    <LandingEditor
      tenantSlug={tenantSlug}
      tenantId={access.tenant.id}
      page={page}
      versions={versions}
      views={views}
      landingsBase={landingsBase}
      resultsCount={resultCounts[page.id] ?? 0}
      selling={selling}
      sales={sales ? (sales[page.id] ?? { orders: 0, people: 0, paidCents: 0 }) : null}
      // Las películas y sus precios son del dueño.
      canEditSales={access.role === 'owner'}
    />
  )
}
