import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { AdmHeader, AdmPage } from '@/components/administracion/kit/adm-page'
import { Panel } from '@/components/administracion/kit/panel'
import { PanelError } from '@/components/administracion/kit/panel-states'
import { getBranchScope } from '@/lib/branches/scope'
import { requireFeature } from '@/lib/platform/guards'
import { POS_SETUP_ROLES } from '@/lib/pos/branches/authorize'
import { seesSalonNumbers } from '@/lib/pos/cash/blind'
import { type LiveDay, loadLiveDay, loadRecentDays } from '@/lib/pos/today/load'
import {
  RoleRequiredError,
  requireRole,
  requireTenantAccess,
  TenantNotFoundError,
} from '@/lib/tenant'
import { LiveBoard } from './_components/live-board'

export const metadata: Metadata = { title: 'En vivo' }

/**
 * «En vivo» (Resumen › En vivo; docs/features/pos.md): cómo va el día en el salón, para los socios.
 * Sale todo de lo que el salón ya cargó. `?dia=AAAA-MM-DD` mira un día anterior; la sucursal es la
 * del selector de arriba o la del link (`?sucursal=<slug>` o `todas`). Mientras es hoy, la pantalla se
 * actualiza sola con el canal en vivo del salón.
 *
 * El día es el de servicio: hasta las 5 de la mañana sigue siendo la noche anterior.
 */
export default async function HoyPage({
  params,
  searchParams,
}: {
  params: Promise<{ tenantSlug: string }>
  searchParams: Promise<{ dia?: string | string[]; sucursal?: string | string[] }>
}) {
  const [{ tenantSlug }, query] = await Promise.all([params, searchParams])

  let access: Awaited<ReturnType<typeof requireTenantAccess>>
  try {
    access = await requireTenantAccess(tenantSlug)
    requireRole(access.role, POS_SETUP_ROLES)
  } catch (error) {
    if (error instanceof TenantNotFoundError || error instanceof RoleRequiredError) notFound()
    throw error
  }
  await requireFeature(access.tenant, 'pos')

  // Las ventas del salón son de los socios (quienes tienen acceso completo a Administración). Un
  // encargado con usuario de dueño opera el salón y la caja, pero no ve cuánto se vendió.
  if (!seesSalonNumbers(access)) {
    return (
      <AdmPage width="comfortable">
        <AdmHeader title="En vivo" />
        <Panel title="Esta pantalla es de los socios">
          <p className="max-w-prose text-sm text-muted-foreground text-pretty">
            Las ventas del salón las ven quienes tienen acceso completo a Administración. Si te
            corresponde, pedile a un socio que te lo dé desde Administración › Ajustes › Accesos.
          </p>
        </Panel>
      </AdmPage>
    )
  }

  // La sucursal es la que se mira en todo el panel (el selector de arriba), salvo que el link traiga
  // otra (`?sucursal=cerro`, o `todas`).
  const scope = await getBranchScope(tenantSlug)
  let live: LiveDay
  try {
    live = await loadLiveDay(access.tenant, {
      day: typeof query.dia === 'string' ? query.dia : null,
      branch: scope.isAll ? null : (scope.current?.slug ?? null),
    })
  } catch {
    // La lectura ya dejó el detalle en el log del servidor. La pantalla conserva su lugar.
    return (
      <AdmPage width="comfortable">
        <AdmHeader title="En vivo" />
        <PanelError
          title="No pudimos leer cómo va el día"
          message="Los cobros están a salvo: es solo esta pantalla la que no cargó. Reintentá en un momento."
        />
      </AdmPage>
    )
  }

  // Los últimos catorce días, para ver este en contexto. Si no se puede leer, la pantalla va sin la tira.
  const recent = await loadRecentDays(access.tenant.id, live.today, live.report.branchId)

  return (
    <LiveBoard
      tenantSlug={tenantSlug}
      initial={live.report}
      recent={recent}
      today={live.today}
      branchSlug={live.branchSlug}
    />
  )
}
