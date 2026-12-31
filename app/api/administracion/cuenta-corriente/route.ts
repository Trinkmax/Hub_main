import { deflateRawSync } from 'node:zlib'
import { NextResponse } from 'next/server'
import { z } from 'zod'
import {
  AccountingDisabledError,
  AccountingForbiddenError,
  requireAccountingAccess,
} from '@/lib/accounting/access'
import { isEmptyBranchFilter, rpcBranchIdOfFilter } from '@/lib/accounting/branch'
import { AccQueryError } from '@/lib/accounting/queries/shared'
import { getSupplierAccounts } from '@/lib/accounting/queries/supplier-accounts'
import {
  SUPPLIER_ACCOUNTS_FONT,
  supplierAccountsFileName,
  supplierAccountsSheets,
} from '@/lib/accounting/supplier-accounts-sheet'
import { logAudit } from '@/lib/audit'
import { clampBranchFilter } from '@/lib/branches/filter'
import { getBranchScope } from '@/lib/branches/scope'
import { isRealIsoDay } from '@/lib/dates/civil'
import { formatDateTime } from '@/lib/dates/format'
import { todayInCordoba } from '@/lib/dates/zone'
import { RoleRequiredError, TenantNotFoundError, UnauthenticatedError } from '@/lib/tenant'
import { buildXlsx } from '@/lib/xlsx/write'

/**
 * «Bajar Excel» de Compras y pagos › Cuenta corriente: el saldo de cada proveedor a una fecha, todos sus movimientos, los
 * saldos iniciales y las compras pagadas en el momento, en un solo `.xlsx` (`lib/accounting/supplier-accounts-sheet.ts`).
 *
 * Es del acceso completo, como la pantalla y los demás exportes: los dueños con acceso y la contadora (`/api` no pasa por
 * el ruteo del proxy). Queda anotado quién lo bajó, sin datos de los proveedores.
 *
 * `GET /api/administracion/cuenta-corriente?slug=&hasta=yyyy-MM-dd&desde=yyyy-MM-dd&branch=<id>`
 */

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const FAILED = 'No pudimos armar el archivo. Probá de nuevo en unos minutos.'

const isoDay = z.string().refine(isRealIsoDay, 'Esa fecha no existe.')
const paramsSchema = z
  .object({
    hasta: isoDay,
    desde: isoDay.nullable(),
    branch: z.uuid('Esa sucursal no existe.').nullable(),
  })
  .refine((v) => v.desde === null || v.desde <= v.hasta, {
    path: ['desde'],
    message: 'El «hasta» no puede ser anterior al «desde».',
  })

function param(url: URL, name: string): string | null {
  const value = url.searchParams.get(name)?.trim()
  return value ? value : null
}

function error(status: number, code: string, message: string): Response {
  return NextResponse.json(
    { error: code, message },
    { status, headers: { 'Cache-Control': 'no-store' } },
  )
}

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url)
  const slug = param(url, 'slug')
  if (!slug || slug.length > 80) return error(400, 'invalid_params', 'Falta el bar.')

  try {
    const access = await requireAccountingAccess(slug, 'read')
    const parsed = paramsSchema.safeParse({
      hasta: param(url, 'hasta'),
      desde: param(url, 'desde'),
      branch: param(url, 'branch'),
    })
    if (!parsed.success) {
      return error(400, 'invalid_params', parsed.error.issues[0]?.message ?? 'Elegí una fecha.')
    }
    const now = new Date()
    const { hasta, desde, branch } = parsed.data
    if (hasta > todayInCordoba(now)) {
      return error(400, 'invalid_params', 'Esa fecha todavía no llegó.')
    }

    // La sucursal que pidió el navegador, recortada a las que la persona ve hoy: con una ajena, nada.
    const scope = await getBranchScope(slug)
    const view = clampBranchFilter({ ids: branch ? [branch] : null }, scope)
    const branchId = rpcBranchIdOfFilter(view)
    // Sin ninguna sucursal a la vista no hay nada que bajar: nunca «ninguna» como si fuera «todas».
    if (isEmptyBranchFilter(view) || (branch !== null && branchId !== branch)) {
      return error(403, 'forbidden', 'No tenés acceso a esa sucursal.')
    }
    const current = scope.branches.find((candidate) => candidate.id === branchId) ?? null

    const accounts = await getSupplierAccounts(access.tenant.id, {
      to: hasta,
      from: desde,
      branchId,
      movements: true,
    })
    if (accounts.suppliers.length === 0) {
      return error(404, 'not_found', 'Hasta esa fecha no hay nada cargado.')
    }

    const sheets = supplierAccountsSheets({
      accounts,
      barName: access.tenant.name,
      branchName: current?.name ?? null,
      branchNames: new Map(scope.branches.map((candidate) => [candidate.id, candidate.name])),
      downloadedAt: formatDateTime(now),
    })
    const bytes = buildXlsx(sheets, {
      deflateRaw: (data) => new Uint8Array(deflateRawSync(data)),
      at: now,
      font: SUPPLIER_ACCOUNTS_FONT,
    })

    await logAudit({
      tenantId: access.tenant.id,
      userId: access.user.id,
      action: 'acc_export.downloaded',
      entity: 'acc_export',
      payload: {
        libro: 'cuenta-corriente-proveedores',
        desde,
        hasta,
        filas: accounts.suppliers.reduce(
          (sum, supplier) => sum + supplier.movements.length + supplier.spot.length,
          0,
        ),
      },
    })

    const filename = supplierAccountsFileName({
      slug: access.tenant.slug,
      to: hasta,
      from: desde,
      branchSlug: current?.slug ?? null,
    })
    return new NextResponse(new Blob([bytes as Uint8Array<ArrayBuffer>]), {
      status: 200,
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  } catch (e) {
    if (e instanceof UnauthenticatedError) {
      return error(401, 'unauthenticated', 'Tu sesión venció. Volvé a entrar.')
    }
    if (
      e instanceof TenantNotFoundError ||
      e instanceof RoleRequiredError ||
      e instanceof AccountingForbiddenError ||
      e instanceof AccountingDisabledError
    ) {
      return error(403, 'forbidden', 'No tenés acceso a Administración en este bar.')
    }
    if (e instanceof AccQueryError) {
      if (e.key === 'function_unavailable') return error(503, 'function_unavailable', e.message)
      if (e.code === 'invalid') return error(400, 'invalid_params', e.message)
      if (e.code === 'forbidden') return error(403, 'forbidden', e.message)
    }
    // Sin datos personales en el log: la operación y el tipo de error.
    console.error('[acc.cuenta-corriente]', e instanceof Error ? e.name : 'desconocido')
    return error(500, 'export_failed', FAILED)
  }
}
