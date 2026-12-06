import { ArrowLeft } from 'lucide-react'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { PageHeader } from '@/components/ui/page-header'
import { PageShell } from '@/components/ui/page-shell'
import { getBranchScope } from '@/lib/branches/scope'
import { isFeatureEnabled } from '@/lib/platform/features'
import { createClient } from '@/lib/supabase/server'
import {
  RoleRequiredError,
  requirePermission,
  requireTenantAccess,
  TenantNotFoundError,
} from '@/lib/tenant'
import { ItemsSheetImport } from './_components/items-sheet-import'

export const metadata = { title: 'Planilla de insumos · Compras' }

// Lo que se guarda acá lo usa la cocina al rato: nunca una versión cacheada.
export const dynamic = 'force-dynamic'

/**
 * Compras › Insumos › Planilla (pedido de Tomás, 09/11/2026): bajar la lista de insumos en Excel, cambiarla y
 * subirla. Leer, comparar y guardar lo hacen `lib/purchasing/sheet-actions`; el archivo sale de
 * `/api/compras/insumos/planilla`. Ver docs/features/compras.md › Planilla de insumos.
 */
export default async function PlanillaInsumosPage({
  params,
}: {
  params: Promise<{ tenantSlug: string }>
}) {
  const { tenantSlug } = await params

  let access: Awaited<ReturnType<typeof requireTenantAccess>>
  try {
    access = await requireTenantAccess(tenantSlug)
    requirePermission(access, 'purchasing')
  } catch (error) {
    if (error instanceof TenantNotFoundError) notFound()
    if (error instanceof RoleRequiredError) notFound()
    throw error
  }
  if (!access.isPlatformAdmin && !isFeatureEnabled(access.tenant, 'purchasing')) notFound()

  const db = await createClient()
  const [{ count }, scope] = await Promise.all([
    db
      .from('pur_items')
      .select('id', { count: 'exact', head: true })
      .eq('tenant_id', access.tenant.id),
    getBranchScope(tenantSlug),
  ])
  // La zona y el objetivo son de cada sucursal (06/12/2026): la planilla es la de la que se mira arriba. En «Todas», la
  // de la principal, con el link a las otras.
  const several = scope.branches.length > 1
  const principal = scope.branches.find((b) => b.isDefault) ?? scope.branches[0] ?? null
  // La de la sucursal que se ve, también para quien ve una sola (si no, escribía en la principal).
  const branch = scope.current ?? principal
  const showBranch = branch !== null && (several || !branch.isDefault)
  const others = scope.isAll && branch ? scope.branches.filter((b) => b.id !== branch.id) : []

  return (
    <PageShell width="compact">
      <PageHeader
        eyebrow={
          <Link
            href={`/${tenantSlug}/compras/insumos`}
            className="inline-flex items-center gap-1.5 text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="size-3.5" aria-hidden />
            Volver a Insumos
          </Link>
        }
        title={
          branch && showBranch
            ? `Editar con una planilla · ${branch.name}`
            : 'Editar con una planilla'
        }
        description="Bajá la lista de insumos, cambiala en Excel o en Google Sheets y subila: antes de guardar te mostramos qué cambia."
      />
      {others.length && branch ? (
        <p className="rounded-xl border border-border/70 bg-card px-4 py-3 text-sm text-muted-foreground text-pretty">
          Es la planilla de <span className="font-medium text-foreground">{branch.name}</span>: la
          zona y el objetivo de cada sucursal van en la suya. Para{' '}
          {others.map((other, index) => (
            <span key={other.id}>
              {index > 0 ? ', ' : null}
              <Link
                href={`/${tenantSlug}/compras/insumos/planilla?sucursal=${other.slug}`}
                className="font-medium text-foreground underline underline-offset-4"
              >
                {other.name}
              </Link>
            </span>
          ))}
          , elegila arriba.
        </p>
      ) : null}
      <ItemsSheetImport
        tenantSlug={tenantSlug}
        itemCount={count ?? 0}
        branch={branch ? { id: branch.id, name: branch.name } : null}
        showBranch={showBranch}
      />
    </PageShell>
  )
}
