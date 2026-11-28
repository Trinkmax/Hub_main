import { ChevronLeft } from 'lucide-react'
import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { FloorPlanEditor } from '@/app/(manager)/[tenantSlug]/local/mesas/_components/floor-plan-editor'
import { FloorPlanErrorBoundary } from '@/app/(manager)/[tenantSlug]/local/mesas/_components/floor-plan-error-boundary'
import { PAPEL } from '@/app/(manager)/[tenantSlug]/local/mesas/_components/papel'
import { TablesListFallback } from '@/app/(manager)/[tenantSlug]/local/mesas/_components/tables-list-fallback'
import { canUseFloorPlan } from '@/lib/floor-plan/access'
import type { PlanBranch } from '@/lib/floor-plan/branches'
import { listTables } from '@/lib/floor-plan/model'
import { getFloorPlan } from '@/lib/floor-plan/queries'
import { getActiveBranch } from '@/lib/pos/queries'
import {
  FLOOR_PLAN_EDIT_ROLES,
  RoleRequiredError,
  requireRole,
  requireTenantAccess,
  TenantNotFoundError,
} from '@/lib/tenant'
import './plano.css'

export const metadata: Metadata = { title: 'Editar el plano' }

/**
 * El editor del plano, desde el salón (28/11/2026). Nacho: «Mapa editable para el cajero, que él pueda desde
 * salón poder modificarlo». La caja no entra al panel: acá tiene el mismo editor que el dueño (mesas,
 * números, lugares, sectores), para la sucursal en la que trabaja. Se entra con «Editar plano» desde el
 * mapa y se vuelve con la flecha; lo que se cambia se guarda solo, igual que en el panel.
 *
 * `?sucursal=<slug>` elige la sucursal; sin eso, la de este dispositivo. Solo las sucursales de la persona.
 */
export default async function SalonPlanPage({
  params,
  searchParams,
}: {
  params: Promise<{ tenantSlug: string }>
  searchParams: Promise<{ sucursal?: string | string[] }>
}) {
  const [{ tenantSlug }, query] = await Promise.all([params, searchParams])
  const wantedBranch = typeof query.sucursal === 'string' ? query.sucursal : null

  let access: Awaited<ReturnType<typeof requireTenantAccess>>
  try {
    access = await requireTenantAccess(tenantSlug)
    requireRole(access.role, FLOOR_PLAN_EDIT_ROLES)
  } catch (error) {
    if (error instanceof TenantNotFoundError || error instanceof RoleRequiredError) notFound()
    throw error
  }
  const tenant = access.tenant
  if (!canUseFloorPlan(tenant, access.isPlatformAdmin)) notFound()

  const { branches, active } = await getActiveBranch(
    tenant.id,
    wantedBranch,
    access.branches.map((branch) => branch.id),
  )
  if (!active) notFound()
  const data = await getFloorPlan(tenant.id, active.id)

  const toBranch = (b: (typeof branches)[number]): PlanBranch => ({
    id: b.id,
    name: b.name,
    short_name: b.short_name,
    slug: b.slug,
    color: b.color,
    is_default: b.is_default,
  })
  const mapHref = `/${tenantSlug}/salon/mapa?sucursal=${encodeURIComponent(active.slug)}`

  return (
    <div className={PAPEL}>
      <header className="salon-plan-bar">
        <Link href={mapHref} className="salon-plan-back" data-testid="salon-plan-back">
          <ChevronLeft aria-hidden strokeWidth={2.4} />
          <span>Volver al salón</span>
        </Link>
        <h1>
          Editando el plano{branches.length > 1 ? ` · ${active.name}` : ''}
          <small>Lo que cambies se guarda solo y lo ven todos al instante.</small>
        </h1>
      </header>
      <FloorPlanErrorBoundary
        fallback={<TablesListFallback slug={tenantSlug} tables={listTables(data)} />}
      >
        <FloorPlanEditor
          key={active.id}
          slug={tenantSlug}
          branch={toBranch(active)}
          branches={branches.map(toBranch)}
          branchHref={(slug) => `/${tenantSlug}/salon/plano?sucursal=${encodeURIComponent(slug)}`}
          initial={data}
          timeZone={tenant.timezone || 'America/Argentina/Cordoba'}
        />
      </FloorPlanErrorBoundary>
    </div>
  )
}
