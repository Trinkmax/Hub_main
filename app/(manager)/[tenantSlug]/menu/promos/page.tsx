import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { AdmHeader, AdmPage } from '@/components/administracion/kit/adm-page'
import { PanelError } from '@/components/administracion/kit/panel-states'
import { getBranchScope } from '@/lib/branches/scope'
import { requireFeature } from '@/lib/platform/guards'
import { getEditorMenu, getPromoStats, listPromos, type PromoRow } from '@/lib/promos/queries'
import type { PromoStat } from '@/lib/promos/stats'
import { PROMO_KINDS, type PromoKind } from '@/lib/promos/types'
import {
  can,
  RoleRequiredError,
  requirePermission,
  requireTenantAccess,
  TenantNotFoundError,
} from '@/lib/tenant'
import { PromosBoard } from './_components/promos-board'

export const metadata: Metadata = { title: 'Promos' }

/**
 * «Promos» (docs/features/promos.md): los socios arman una promo, dicen a cuánto, con qué se paga y cuándo corre, y ven cómo
 * viene. La comanda y la cuenta del salón las usan solas. `?promo=<id>` abre una y `?nueva=<clase>` empieza una.
 */
export default async function PromosPage({
  params,
  searchParams,
}: {
  params: Promise<{ tenantSlug: string }>
  searchParams: Promise<{ promo?: string | string[]; nueva?: string | string[] }>
}) {
  const [{ tenantSlug }, query] = await Promise.all([params, searchParams])

  let access: Awaited<ReturnType<typeof requireTenantAccess>>
  try {
    access = await requireTenantAccess(tenantSlug)
    requirePermission(access, 'promos')
  } catch (error) {
    if (error instanceof TenantNotFoundError || error instanceof RoleRequiredError) notFound()
    throw error
  }
  await requireFeature(access.tenant, 'pos')

  const timeZone = access.tenant.timezone || 'America/Argentina/Cordoba'
  const scope = await getBranchScope(tenantSlug)
  const branchId = scope.multi && !scope.isAll ? (scope.current?.id ?? null) : null

  let promos: PromoRow[]
  let stats: Map<string, PromoStat> | null
  let menu: Awaited<ReturnType<typeof getEditorMenu>>
  try {
    ;[promos, stats, menu] = await Promise.all([
      listPromos(access.tenant.id),
      getPromoStats(access.tenant.id, timeZone, branchId),
      getEditorMenu(access.tenant.id),
    ])
  } catch {
    // La lectura ya dejó el detalle en el log del servidor.
    return (
      <AdmPage width="comfortable">
        <AdmHeader title="Promos" />
        <PanelError
          title="No pudimos leer las promos"
          message="No se cambió nada: las que estaban prendidas siguen corriendo. Reintentá en un momento."
        />
      </AdmPage>
    )
  }

  return (
    <PromosBoard
      tenantSlug={tenantSlug}
      timeZone={timeZone}
      promos={promos}
      stats={stats ? Object.fromEntries(stats) : null}
      menu={menu}
      branches={access.branches.map(({ id, name }) => ({ id, name }))}
      branchId={branchId}
      canSeeCarta={can(access, 'menu', 'menu_availability')}
      openId={typeof query.promo === 'string' ? query.promo : null}
      startKind={
        typeof query.nueva === 'string' && (PROMO_KINDS as readonly string[]).includes(query.nueva)
          ? (query.nueva as PromoKind)
          : null
      }
    />
  )
}
