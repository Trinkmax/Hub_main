import { ArrowLeft } from 'lucide-react'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ExtraFunctions } from '@/components/commissions/extra-functions'
import { PageHeader } from '@/components/ui/page-header'
import { branchFilterOf } from '@/lib/branches/filter'
import { getBranchScope } from '@/lib/branches/scope'
import { extraRuleText } from '@/lib/commissions/event-extra'
import { listManagerExtras } from '@/lib/commissions/event-extra-queries'
import { resolveCommissionPeriod } from '@/lib/commissions/period'
import { todayInCordoba } from '@/lib/salon/date-presets'
import { getBonusRule, listCommissionBreakdown, listManagers } from '@/lib/salon/queries'
import {
  can,
  RoleRequiredError,
  requirePermission,
  requireTenantAccess,
  TenantNotFoundError,
} from '@/lib/tenant'
import { ManagerCommissionsBreakdown } from './_components/manager-breakdown'

export const metadata = { title: 'Comisiones del gestor' }
export const dynamic = 'force-dynamic'

export default async function ManagerCommissionsPage({
  params,
  searchParams,
}: {
  params: Promise<{ tenantSlug: string; managerId: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const { tenantSlug, managerId } = await params
  const sp = await searchParams
  // El calendario del bar, resuelto una sola vez y compartido con el breakdown:
  // es el mismo "hoy" con el que el server topea qué se puede liquidar, así que
  // la pantalla no puede quedar contando un día distinto.
  const today = todayInCordoba()
  // Mismo resolvedor que la liquidación: el detalle tiene que abarcar
  // exactamente el rango del que se viene, porque desde acá se marca el pago.
  const period = resolveCommissionPeriod(
    {
      from: typeof sp.from === 'string' ? sp.from : undefined,
      to: typeof sp.to === 'string' ? sp.to : undefined,
      month: typeof sp.month === 'string' ? sp.month : undefined,
    },
    today,
  )

  let access: Awaited<ReturnType<typeof requireTenantAccess>>
  try {
    access = await requireTenantAccess(tenantSlug)
    requirePermission(access, 'stats')
  } catch (e) {
    if (e instanceof TenantNotFoundError) notFound()
    if (e instanceof RoleRequiredError) notFound()
    throw e
  }

  // Por la sucursal de cada reserva: lo que se ve es lo que se liquida (el botón
  // de pagar manda este mismo filtro).
  const branch = branchFilterOf(await getBranchScope(tenantSlug))
  const [breakdown, managers, bonusRule] = await Promise.all([
    listCommissionBreakdown({
      tenantId: access.tenant.id,
      managerId,
      from: period.from,
      to: period.to,
      branch,
    }),
    listManagers({ tenantId: access.tenant.id, onlyActive: false }),
    getBonusRule({ tenantId: access.tenant.id }),
  ])
  const manager = managers.find((m) => m.id === managerId)
  if (!manager) notFound()
  const extras = await listManagerExtras({
    tenantId: access.tenant.id,
    entries: breakdown.entries,
    today,
  })

  return (
    <div className="mx-auto w-full max-w-5xl space-y-6 px-4 py-8 sm:px-6 lg:px-8">
      <PageHeader
        eyebrow={
          <Link
            href={`/${tenantSlug}/estadisticas/comisiones?from=${period.from}&to=${period.to}`}
            className="inline-flex items-center gap-1.5 text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="size-3.5" />
            Liquidación
          </Link>
        }
        title={manager.display_name}
        description={`Comisiones de ${period.label}`}
      />
      <ExtraFunctions
        tenantSlug={tenantSlug}
        functions={extras}
        rule={extraRuleText(bonusRule)}
        canAdvertise={can(access, 'event_results')}
      />
      <ManagerCommissionsBreakdown
        tenantSlug={tenantSlug}
        managerId={managerId}
        period={period}
        entries={breakdown.entries}
        truncated={breakdown.truncated}
        today={today}
      />
    </div>
  )
}
