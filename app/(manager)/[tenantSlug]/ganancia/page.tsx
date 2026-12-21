import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { AdmHeader, AdmPage } from '@/components/administracion/kit/adm-page'
import { Panel } from '@/components/administracion/kit/panel'
import { ProfitView } from '@/components/costs/profit/profit-view'
import { rpcBranchId } from '@/lib/branches/filter'
import { getBranchScope } from '@/lib/branches/scope'
import { evaluate } from '@/lib/costs/engine'
import { buildPending } from '@/lib/costs/pending'
import { buildProfit, resolveProfitPeriod } from '@/lib/costs/profit'
import { getCostCatalog, getMenuProducts, getSalesByDay } from '@/lib/costs/queries'
import { targetOptions } from '@/lib/costs/view'
import { serviceDayInCordoba, todayInCordoba } from '@/lib/dates'
import { isFeatureEnabled } from '@/lib/platform/features'
import { seesSalonNumbers } from '@/lib/pos/cash/blind'
import {
  RoleRequiredError,
  requirePermission,
  requireRole,
  requireTenantAccess,
  TenantNotFoundError,
} from '@/lib/tenant'

export const metadata: Metadata = { title: 'Ganancia' }
export const dynamic = 'force-dynamic'

const one = (value: string | string[] | undefined) => (typeof value === 'string' ? value : null)

/**
 * «Ganancia» (Resumen › Ganancia; docs/features/costos.md): de lo que se vendió, cuánto se fue en mercadería y cuánto
 * quedó. Lo pidió un socio: «que yo pueda saber cuánto estamos ganando y no solo cuánto estamos facturando», en una
 * pestaña aparte al lado de «En vivo», que queda como está.
 *
 * El período va en la dirección: sin nada es hoy; `?dia=AAAA-MM-DD` un día; `?ver=ayer|7|30|mes|mes-pasado` un atajo;
 * `?desde=&hasta=` un rango. El día es el de servicio (hasta las 5 de la mañana sigue siendo la noche anterior) y la
 * sucursal, la del selector de arriba. Es de los socios, como «En vivo».
 */
export default async function GananciaPage({
  params,
  searchParams,
}: {
  params: Promise<{ tenantSlug: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const [{ tenantSlug }, query] = await Promise.all([params, searchParams])

  let access: Awaited<ReturnType<typeof requireTenantAccess>>
  try {
    access = await requireTenantAccess(tenantSlug)
    requireRole(access.role, ['owner'])
    requirePermission(access, 'costs')
  } catch (error) {
    if (error instanceof TenantNotFoundError || error instanceof RoleRequiredError) notFound()
    throw error
  }
  if (!access.isPlatformAdmin && !isFeatureEnabled(access.tenant, 'costs')) notFound()

  // Cuánto se vendió es de los socios (quienes tienen acceso completo a Administración), igual que «En vivo».
  if (!seesSalonNumbers(access)) {
    return (
      <AdmPage width="comfortable">
        <AdmHeader title="Ganancia" />
        <Panel title="Esta pantalla es de los socios">
          <p className="max-w-prose text-sm text-muted-foreground text-pretty">
            Lo vendido y lo que deja lo ven quienes tienen acceso completo a Administración. Si te
            corresponde, pedile a un socio que te lo dé desde Administración › Ajustes › Accesos.
          </p>
        </Panel>
      </AdmPage>
    )
  }

  const scope = await getBranchScope(tenantSlug)
  const branchId = rpcBranchId(scope)
  const today = serviceDayInCordoba()
  const period = resolveProfitPeriod(
    { ver: one(query.ver), dia: one(query.dia), desde: one(query.desde), hasta: one(query.hasta) },
    today,
  )

  const [catalog, menu, sales] = await Promise.all([
    getCostCatalog(access.tenant.id),
    // La carta entera (también lo que hoy está apagado): de acá salen los nombres de lo que se vendió.
    getMenuProducts(access.tenant.id, null),
    getSalesByDay(access.tenant.id, period.from, period.to, branchId),
  ])
  const evaluation = evaluate(catalog)
  const report = buildProfit({
    sales: sales.ok ? sales.sales : { rows: [], discounts: [] },
    menu,
    products: catalog.products,
    recipes: catalog.recipes,
    evaluation,
    from: period.from,
    to: period.to,
  })

  return (
    <ProfitView
      slug={tenantSlug}
      period={period}
      today={today}
      report={report}
      salesIssue={sales.ok ? null : sales.issue}
      pending={buildPending(catalog, evaluation, todayInCordoba())}
      options={targetOptions(catalog, evaluation)}
      settings={catalog.settings}
      branchId={branchId}
      branchName={scope.multi ? (scope.current?.name ?? null) : null}
      recipeCount={catalog.recipes.length}
    />
  )
}
