import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { AdmHeader, AdmPage } from '@/components/administracion/kit/adm-page'
import { PanelError } from '@/components/administracion/kit/panel-states'
import { InvoicingPanel } from '@/components/pos/invoicing/invoicing-panel'
import { getAppUrl } from '@/lib/app-url'
import { isFeatureEnabled } from '@/lib/platform/features'
import { actsAsPlatformAdmin } from '@/lib/platform/is-admin'
import { POS_SETUP_ROLES } from '@/lib/pos/branches/authorize'
import { kitchenScreenUrl } from '@/lib/pos/branches/links'
import { getBranchBoard } from '@/lib/pos/branches/queries'
import type { BranchBoardSnapshot } from '@/lib/pos/branches/types'
import { invoicingPreviewHtml } from '@/lib/pos/invoice/preview'
import { getInvoicingSetup, type InvoicingSetup } from '@/lib/pos/invoice/setup'
import { renderQrSvg } from '@/lib/qr'
import {
  RoleRequiredError,
  requireRole,
  requireTenantAccess,
  TenantNotFoundError,
} from '@/lib/tenant'
import { SucursalesBoard } from './_components/sucursales-board'

export const metadata: Metadata = { title: 'Sucursales' }

/**
 * «Sucursales» (docs/features/sucursales.md): los locales del bar. Es del dueño y la tiene cualquier
 * bar: nombre, color, dirección, la principal y el orden. Con el punto de venta (docs/features/pos.md)
 * suma lo que le falta a cada uno para abrir y los ajustes de cobro.
 *
 * `?sucursal=<slug>` elige la sucursal; `?ver=ajustes` muestra los ajustes, que valen para
 * todo el bar. Lee todo de una vez (`getBranchBoard`).
 */
export default async function SucursalesPage({
  params,
  searchParams,
}: {
  params: Promise<{ tenantSlug: string }>
  searchParams: Promise<{ sucursal?: string | string[]; ver?: string | string[] }>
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
  // Como `requireFeature`: un superadmin ve la parte del punto de venta aunque esté apagado.
  const pos = isFeatureEnabled(access.tenant, 'pos') || (await actsAsPlatformAdmin())

  let snapshot: BranchBoardSnapshot
  try {
    snapshot = await getBranchBoard(access.tenant.id)
  } catch {
    // La lectura ya dejó el detalle en el log del servidor. La pantalla conserva su lugar.
    return (
      <AdmPage width="comfortable">
        <AdmHeader title="Sucursales" />
        <PanelError
          title="No pudimos leer las sucursales"
          message="No se cambió nada: tus sucursales están como estaban. Reintentá en un momento."
        />
      </AdmPage>
    )
  }

  // El link de la pantalla de cocina de cada sucursal, con su QR para escanearlo desde la tele.
  const origin = await getAppUrl()
  const tele: Record<string, { url: string; qr: string | null }> = {}
  await Promise.all(
    (pos ? snapshot.branches : []).map(async (branch) => {
      const url = kitchenScreenUrl(origin, tenantSlug, branch.slug)
      let qr: string | null = null
      try {
        qr = await renderQrSvg(url)
      } catch {
        // Sin QR queda el link para copiar.
      }
      tele[branch.id] = { url, qr }
    }),
  )

  // La factura electrónica (en los ajustes): qué falta para facturar solo y cómo sale el tique.
  const view = pos && query.ver === 'ajustes' ? 'ajustes' : 'sucursales'
  let invoicing: React.ReactNode = null
  if (view === 'ajustes') {
    let setup: InvoicingSetup | null = null
    try {
      setup = await getInvoicingSetup(access)
    } catch {
      setup = null
    }
    if (setup) {
      invoicing = (
        <InvoicingPanel
          slug={tenantSlug}
          setup={setup}
          previewHtml={invoicingPreviewHtml(setup, {
            tradeName: access.tenant.name,
            logoUrl: access.tenant.logo_url
              ? new URL(access.tenant.logo_url, origin).toString()
              : null,
            timeZone: access.tenant.timezone || 'America/Argentina/Cordoba',
          })}
        />
      )
    }
  }

  return (
    <SucursalesBoard
      tenantSlug={tenantSlug}
      snapshot={snapshot}
      selectedSlug={typeof query.sucursal === 'string' ? query.sucursal : null}
      view={view}
      pos={pos}
      timeZone={access.tenant.timezone || 'America/Argentina/Cordoba'}
      tele={tele}
      invoicing={invoicing}
    />
  )
}
