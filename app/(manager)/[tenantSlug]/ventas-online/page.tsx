import { ArrowLeft } from 'lucide-react'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { PageHeader } from '@/components/ui/page-header'
import { PageShell } from '@/components/ui/page-shell'
import { getAppUrl } from '@/lib/app-url'
import { branchFilterOf } from '@/lib/branches/filter'
import { getBranchScope } from '@/lib/branches/scope'
import {
  RoleRequiredError,
  requireRole,
  requireTenantAccess,
  TenantNotFoundError,
} from '@/lib/tenant'
import { TICKET_SALES_ROLES } from '@/lib/tenant/roles'
import {
  hasTransferAlias,
  listOrdersBetween,
  listSalesMatching,
  loadMarkerNames,
  loadTriageFacts,
  type SalesOrder,
} from '@/lib/ticketing/queries'
import {
  groupSalesByDay,
  previousPageEnd,
  salesPage,
  salesPageLabel,
  salesPageRange,
} from '@/lib/ticketing/sales-days'
import {
  needsConfirmation,
  type OrderResolution,
  resolveOrder,
  salesSearch,
  salesView,
} from '@/lib/ticketing/sales-triage'
import {
  SalesList,
  type SalesListMode,
  type SalesResult,
  type SalesTriage,
} from './_components/sales-list'
import { SalesTabs } from './_components/sales-tabs'
import { SalesToolbar } from './_components/sales-toolbar'

export const metadata = { title: 'Ventas online' }

// Las compras cambian solas (Mercado Pago avisa cuando quiere): nada que prerenderizar.
export const dynamic = 'force-dynamic'

/**
 * Ventas online: las compras de la cartelera, día por día, aparte de Marketing para que entre
 * también la anfitriona y confirme las transferencias (pedido del 06/11/2026). Devolver y anular
 * quedan del dueño. La película, los precios y Mercado Pago siguen en Marketing › Entradas.
 *
 * Desde el 30/11/2026 (video de Nacho Badra del 27/11): `?ver=por-confirmar` muestra solo las
 * transferencias por confirmar, de todos los días; `?q=` busca por nombre o WhatsApp en todos los
 * días; y cada compra sin pagar dice si ya se resolvió por otro lado (lib/ticketing/sales-triage.ts).
 */
export default async function VentasOnlinePage({
  params,
  searchParams,
}: {
  params: Promise<{ tenantSlug: string }>
  searchParams: Promise<{
    hasta?: string | string[]
    ver?: string | string[]
    q?: string | string[]
  }>
}) {
  const { tenantSlug } = await params
  const sp = await searchParams
  const { hasta } = sp
  const view = salesView(sp.ver)
  const q = salesSearch(sp.q)

  let access: Awaited<ReturnType<typeof requireTenantAccess>>
  try {
    access = await requireTenantAccess(tenantSlug)
    // El dueño y la anfitriona (la RLS dice lo mismo).
    requireRole(access.role, TICKET_SALES_ROLES)
  } catch (error) {
    if (error instanceof TenantNotFoundError) notFound()
    if (error instanceof RoleRequiredError) notFound()
    throw error
  }

  const now = new Date()
  const page = salesPage(hasta, now)
  const { fromIso, toIso } = salesPageRange(page)
  const tenantId = access.tenant.id
  // Las compras de la sucursal que se mira (la de su función); en «Todas», cada una dice la suya.
  const branch = branchFilterOf(await getBranchScope(tenantSlug))
  // Los «Deshacer» de la puerta salen de audit_log, que es del dueño: la anfitriona no los ve.
  const undos = access.role === 'owner'

  const [listed, candidates, transferEnabled, appUrl] = await Promise.all([
    // Lo que se mira: una búsqueda (de todos los días), «Por confirmar» o la semana de siempre.
    (q
      ? listSalesMatching(tenantId, {
          q,
          unpaidFrom: view === 'to_confirm' ? page.today : null,
          undos,
          branch,
        }).then(({ orders, more }) => ({ orders, more, previousTo: null as string | null }))
      : view === 'to_confirm'
        ? Promise.resolve(null)
        : listOrdersBetween(tenantId, fromIso, toIso, { undos, branch }).then(
            ({ orders, olderCreatedAt }) => ({
              orders,
              more: false,
              previousTo: previousPageEnd(olderCreatedAt),
            }),
          )
    ).catch(() => 'error' as const),
    // Las sin pagar de funciones que vienen: el número de «Por confirmar» (y su lista).
    listSalesMatching(tenantId, { unpaidFrom: page.today, undos: false, branch }).then(
      ({ orders }) => orders,
      (): SalesOrder[] => [],
    ),
    hasTransferAlias(tenantId),
    getAppUrl(),
  ])

  const shown: SalesOrder[] = listed === 'error' ? [] : listed === null ? candidates : listed.orders
  // Qué sin pagar ya se resolvieron por otro lado: una sola lectura para lo que se ve y el número.
  const facts = await loadTriageFacts(tenantId, [...shown, ...candidates])
  const resolutions = new Map<string, OrderResolution>()
  for (const order of [...shown, ...candidates]) {
    const resolution = resolveOrder(order, facts)
    if (resolution) resolutions.set(order.id, resolution)
  }
  const isToConfirm = (order: SalesOrder) =>
    transferEnabled && needsConfirmation(order, resolutions.get(order.id) ?? null, now)
  const toConfirm = candidates.filter(isToConfirm)
  const markers = await loadMarkerNames(
    tenantId,
    shown.flatMap((o) => (o.dismissed_by ? [o.dismissed_by] : [])),
  )
  const triage: SalesTriage = { resolutions, markers }

  const visible = view === 'to_confirm' ? shown.filter(isToConfirm) : shown
  const result: SalesResult =
    listed === 'error'
      ? { ok: false }
      : {
          ok: true,
          days: groupSalesByDay(visible, { isToConfirm }),
          previousTo: listed?.previousTo ?? null,
        }
  const mode: SalesListMode = q
    ? { kind: 'search', q, view, more: listed !== 'error' && listed !== null && listed.more }
    : view === 'to_confirm'
      ? {
          kind: 'to_confirm',
          hidden: {
            resolved: candidates.filter(
              (o) => !o.dismissed_reason && resolutions.has(o.id) && !isToConfirm(o),
            ).length,
            marked: candidates.filter((o) => o.dismissed_reason !== null).length,
          },
        }
      : { kind: 'week' }

  return (
    <PageShell width="comfortable">
      <PageHeader
        eyebrow="Entradas"
        title="Ventas online"
        description="Las compras de la cartelera, día por día. Si alguien pagó por transferencia, confirmala cuando la plata esté en la cuenta: se carga su reserva y la entrada pasa a tener el QR."
      />
      <SalesTabs
        tenantSlug={tenantSlug}
        active="ventas"
        aside={
          <SalesToolbar
            tenantSlug={tenantSlug}
            view={view}
            q={q}
            toConfirm={toConfirm.length}
            showFilter={transferEnabled}
          />
        }
      />

      {page.latest || mode.kind !== 'week' ? null : (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/70 bg-muted/40 px-4 py-2.5 text-sm">
          <span className="font-medium tabular-nums">{salesPageLabel(page)}</span>
          <Link
            href={`/${tenantSlug}/ventas-online`}
            className="inline-flex min-h-11 items-center gap-1 font-medium underline-offset-2 hover:underline sm:min-h-0"
          >
            <ArrowLeft className="size-3.5" aria-hidden />
            Volver a hoy
          </Link>
        </div>
      )}

      <SalesList
        tenantSlug={tenantSlug}
        appUrl={appUrl}
        result={result}
        page={page}
        now={now}
        transferEnabled={transferEnabled}
        canManageMoney={access.role === 'owner'}
        mode={mode}
        triage={triage}
      />
    </PageShell>
  )
}
