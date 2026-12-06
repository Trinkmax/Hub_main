import { deflateRawSync } from 'node:zlib'
import { NextResponse } from 'next/server'
import { z } from 'zod'
import { getBranchScope } from '@/lib/branches/scope'
import { formatDateTime } from '@/lib/dates/format'
import { todayInCordoba } from '@/lib/dates/zone'
import { isFeatureEnabled } from '@/lib/platform/features'
import { catalogAt } from '@/lib/purchasing/branch-catalog'
import { getCatalog } from '@/lib/purchasing/queries'
import { itemsSheetFileName, itemsWorkbook } from '@/lib/purchasing/sheet'
import {
  RoleRequiredError,
  requirePermission,
  requireTenantAccess,
  TenantNotFoundError,
  UnauthenticatedError,
} from '@/lib/tenant'
import { buildXlsx } from '@/lib/xlsx/write'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const slugSchema = z.string().trim().min(1).max(80)

/**
 * Bajar la planilla de insumos (Compras › Insumos › Planilla, `lib/purchasing/sheet.ts`): un `.xlsx` con la
 * lista entera, para cambiarla en Excel o Google Sheets y volver a subirla. Es un GET con
 * `Content-Disposition: attachment` para que el botón sea un link común y ande igual en el celular.
 * Solo el dueño, con Compras prendido (`/api` no pasa por el ruteo del proxy). No trae datos de clientes.
 *
 * `GET /api/compras/insumos/planilla?slug=&branch=<id>` (la sucursal: su zona y su objetivo; sin ella, los de la
 * principal).
 */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams
  const slug = slugSchema.safeParse(params.get('slug'))
  if (!slug.success) return NextResponse.json({ error: 'missing_slug' }, { status: 400 })
  // La sucursal de la planilla (06/12/2026): la zona y el objetivo son los de ella.
  const branchParam = z.uuid().safeParse(params.get('branch'))

  try {
    const access = await requireTenantAccess(slug.data)
    requirePermission(access, 'purchasing')
    if (!access.isPlatformAdmin && !isFeatureEnabled(access.tenant, 'purchasing')) {
      return NextResponse.json({ error: 'forbidden' }, { status: 403 })
    }

    const [stored, scope] = await Promise.all([
      getCatalog(access.tenant.id),
      getBranchScope(slug.data),
    ])
    const branch = branchParam.success
      ? (scope.branches.find((b) => b.id === branchParam.data) ?? null)
      : null
    if (branchParam.success && !branch) {
      return NextResponse.json({ error: 'forbidden' }, { status: 403 })
    }
    const several = scope.branches.length > 1
    // El nombre en los títulos, si hace falta (con varias, o si no es la principal).
    const showBranch = branch !== null && (several || !branch.isDefault)
    const catalog = catalogAt(stored, branch?.id ?? null)
    const now = new Date()
    const bytes = buildXlsx(
      itemsWorkbook({
        items: catalog.items,
        zones: catalog.zones,
        suppliers: catalog.suppliers,
        barName: access.tenant.name,
        downloadedAt: formatDateTime(now),
        branchName: showBranch && branch ? branch.name : null,
      }),
      { deflateRaw: (data) => new Uint8Array(deflateRawSync(data)), at: now },
    )
    const filename = itemsSheetFileName(
      showBranch && branch ? `${access.tenant.slug}-${branch.slug}` : access.tenant.slug,
      todayInCordoba(now),
    )
    return new NextResponse(new Blob([bytes as Uint8Array<ArrayBuffer>]), {
      status: 200,
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'no-store',
      },
    })
  } catch (error) {
    if (error instanceof UnauthenticatedError) {
      return NextResponse.json({ error: 'unauthenticated' }, { status: 401 })
    }
    if (error instanceof TenantNotFoundError || error instanceof RoleRequiredError) {
      return NextResponse.json({ error: 'forbidden' }, { status: 403 })
    }
    console.error('[compras.planilla] no se pudo armar la planilla', {
      error: error instanceof Error ? error.message : String(error),
    })
    return NextResponse.json({ error: 'export_failed' }, { status: 500 })
  }
}
