import Link from 'next/link'
import { Suspense } from 'react'
import { Planilla, SimplePage } from '@/components/administracion/planilla'
import { Button } from '@/components/ui/button'
import { settleQuery } from '@/lib/accounting/queries'
import { getSupplierAccounts } from '@/lib/accounting/queries/supplier-accounts'
import {
  type AccountPeriod,
  accountCountText,
  accountSpanOptions,
  groupAccounts,
  resolveAccountPeriod,
} from '@/lib/accounting/supplier-accounts'
import { supplierAccountsFileName } from '@/lib/accounting/supplier-accounts-sheet'
import { todayInCordoba } from '@/lib/dates'
import { SheetEmpty, SheetError } from '../_components/planilla-bits'
import { firstParam, isUuidLike, newPurchaseHref, supplierAccountsHref } from '../_lib/links'
import { requireComprasAccess } from '../_lib/page-access'
import { AccountBoard } from './_components/account-board'
import { AccountSheet } from './_components/account-sheet'
import { AccountSkeleton } from './_components/account-skeleton'

export const metadata = { title: 'Cuenta corriente' }

/**
 * Cuenta corriente (`?hasta=yyyy-MM-dd`, sin él hoy): cuánto se le debía a cada proveedor ese día y cómo se llega a ese
 * saldo. `?desde=mes|anio|yyyy-MM-dd` cuenta solo los movimientos desde ahí; lo de antes queda en la primera columna.
 *
 * La puerta es la del acceso completo (como el Plan de la semana): los dueños con acceso y la contadora, que mira y baja
 * el Excel. Las solapas las dibuja `AdmNav`.
 */
export default async function SupplierAccountsPage({
  params,
  searchParams,
}: {
  params: Promise<{ tenantSlug: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const { tenantSlug } = await params
  const sp = await searchParams
  const { access, canWrite, branch } = await requireComprasAccess(
    tenantSlug,
    supplierAccountsHref(tenantSlug),
  )
  const today = todayInCordoba()
  const desde = firstParam(sp.desde)
  const period = resolveAccountPeriod({ hasta: firstParam(sp.hasta), desde }, today)
  const openId = firstParam(sp.id)

  return (
    <SimplePage>
      <h1 className="sr-only">Cuenta corriente de los proveedores</h1>
      {/* Sin `key`: al cambiar de fecha queda la cuenta de antes, atenuada, hasta que llega la nueva. */}
      <Suspense fallback={<AccountSkeleton />}>
        <AccountBody
          tenantId={access.tenant.id}
          tenantSlug={tenantSlug}
          today={today}
          period={period}
          // La sucursal que se mira (en «Todas», `null`: todo el bar).
          branchId={branch.id}
          canWrite={canWrite}
          openId={isUuidLike(openId) ? openId : null}
        />
      </Suspense>
    </SimplePage>
  )
}

async function AccountBody({
  tenantId,
  tenantSlug,
  today,
  period,
  branchId,
  canWrite,
  openId,
}: {
  tenantId: string
  tenantSlug: string
  today: string
  period: AccountPeriod
  branchId: string | null
  canWrite: boolean
  openId: string | null
}) {
  const outcome = await settleQuery(
    getSupplierAccounts(tenantId, { to: period.to, from: period.from, branchId }),
  )
  if (!outcome.ok) {
    return (
      <Planilla>
        <SheetError message={outcome.message} />
      </Planilla>
    )
  }
  const accounts = outcome.data
  if (accounts.firstOn === null) {
    return (
      <Planilla>
        <SheetEmpty
          action={
            canWrite ? (
              <Button asChild>
                <Link href={newPurchaseHref(tenantSlug)}>Cargar una compra</Link>
              </Button>
            ) : null
          }
        >
          Todavía no hay nada a cuenta con los proveedores. Cuando cargues una compra a pagar o un
          saldo inicial, acá vas a ver cuánto le debés a cada uno, hoy o en la fecha que elijas.
        </SheetEmpty>
      </Planilla>
    )
  }

  const spanOptions = accountSpanOptions(period, accounts.firstOn)
  const exportQuery = new URLSearchParams({ slug: tenantSlug, hasta: period.to })
  if (period.from) exportQuery.set('desde', period.from)
  if (branchId) exportQuery.set('branch', branchId)

  return (
    <AccountBoard
      today={today}
      to={period.to}
      desde={spanOptions.find((option) => option.span === period.span)?.param ?? null}
      days={accounts.days}
      firstOn={accounts.firstOn}
      countText={accountCountText(groupAccounts(accounts.suppliers))}
    >
      <AccountSheet
        tenantSlug={tenantSlug}
        today={today}
        to={period.to}
        from={period.from}
        firstOn={accounts.firstOn}
        suppliers={accounts.suppliers}
        spanOptions={spanOptions}
        openId={openId}
        exportHref={`/api/administracion/cuenta-corriente?${exportQuery.toString()}`}
        exportFileName={supplierAccountsFileName({
          slug: tenantSlug,
          to: period.to,
          from: period.from,
        })}
      />
    </AccountBoard>
  )
}
