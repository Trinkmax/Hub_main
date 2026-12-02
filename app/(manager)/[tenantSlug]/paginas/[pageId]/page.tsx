import { notFound } from 'next/navigation'
import {
  countExamResultsByPage,
  getLandingPage,
  getLandingViewSeries,
  listLandingVersions,
} from '@/lib/landings/queries'
import { getLandingsBase } from '@/lib/landings/urls'
import {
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

  const [versions, views, landingsBase, resultCounts] = await Promise.all([
    listLandingVersions(access.tenant.id, page.id),
    getLandingViewSeries(access.tenant.id, page.id),
    getLandingsBase(),
    countExamResultsByPage(access.tenant.id),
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
    />
  )
}
