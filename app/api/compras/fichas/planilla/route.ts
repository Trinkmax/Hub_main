import { deflateRawSync } from 'node:zlib'
import { NextResponse } from 'next/server'
import { z } from 'zod'
import { getCostCatalog, getMenuProducts } from '@/lib/costs/queries'
import { recipesSheetFileName, recipesWorkbook } from '@/lib/costs/sheet'
import { formatDateTime } from '@/lib/dates/format'
import { todayInCordoba } from '@/lib/dates/zone'
import { isFeatureEnabled } from '@/lib/platform/features'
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
 * Bajar la planilla de fichas (Compras › Fichas técnicas › Planilla, `lib/costs/sheet.ts`): un `.xlsx` con todas las
 * fichas de hoy, para cambiarlas en Excel o Google Sheets y volver a subirlas. Es un GET con
 * `Content-Disposition: attachment` para que el botón sea un link común y ande igual en el celular.
 * Solo quien maneja Costos (permiso `costs`), con la función prendida (`/api` no pasa por el ruteo del proxy). No trae
 * precios ni datos de clientes: los ingredientes de cada ficha y con qué producto de la carta se vende.
 *
 * `GET /api/compras/fichas/planilla?slug=`
 */
export async function GET(request: Request) {
  const slug = slugSchema.safeParse(new URL(request.url).searchParams.get('slug'))
  if (!slug.success) return NextResponse.json({ error: 'missing_slug' }, { status: 400 })

  try {
    const access = await requireTenantAccess(slug.data)
    requirePermission(access, 'costs')
    if (!access.isPlatformAdmin && !isFeatureEnabled(access.tenant, 'costs')) {
      return NextResponse.json({ error: 'forbidden' }, { status: 403 })
    }

    const [catalog, menu] = await Promise.all([
      getCostCatalog(access.tenant.id),
      // La carta de todo el bar: las fichas no son de una sucursal.
      getMenuProducts(access.tenant.id, null),
    ])
    const now = new Date()
    const bytes = buildXlsx(
      recipesWorkbook({
        catalog,
        menu,
        barName: access.tenant.name,
        downloadedAt: formatDateTime(now),
      }),
      { deflateRaw: (data) => new Uint8Array(deflateRawSync(data)), at: now },
    )
    const filename = recipesSheetFileName(access.tenant.slug, todayInCordoba(now))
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
    console.error('[compras.fichas.planilla] no se pudo armar la planilla', {
      error: error instanceof Error ? error.message : String(error),
    })
    return NextResponse.json({ error: 'export_failed' }, { status: 500 })
  }
}
