import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { z } from 'zod'
import { CounterScreen } from '@/components/pos/counter/counter-screen'
import { BranchChooser } from '@/components/pos/ui/branch-chooser'
import { PosViewerProvider } from '@/components/pos/ui/pos-viewer'
import { AccountSheet } from '@/components/shell/salon/account-sheet'
import { signOutAction } from '@/components/shell/sign-out-action'
import { requireFeature } from '@/lib/platform/guards'
import { getBill } from '@/lib/pos/cash/queries'
import { posFont } from '@/lib/pos/font'
import { getActiveBranch, getCounterBoard, getPosMenu } from '@/lib/pos/queries'
import {
  can,
  RoleRequiredError,
  requirePermission,
  requireTenantAccess,
  TenantNotFoundError,
} from '@/lib/tenant'
import { cn } from '@/lib/utils'

export const metadata: Metadata = { title: 'Mostrador' }

/**
 * Vender sin mesa, desde la barra (docs/features/pos.md).
 * `?sucursal=<slug>` entra directo a una sucursal; si no, la que eligió este dispositivo.
 * `?cobrar=<venta>` es la que se estaba cobrando: recargar la página no la pierde.
 * `?venta=<venta>` abre esa (a donde lleva el aviso de «para retirar»).
 */
export default async function PosCounterPage({
  params,
  searchParams,
}: {
  params: Promise<{ tenantSlug: string }>
  searchParams: Promise<{ sucursal?: string; cobrar?: string; venta?: string }>
}) {
  const [{ tenantSlug }, { sucursal, cobrar, venta }] = await Promise.all([params, searchParams])

  let access: Awaited<ReturnType<typeof requireTenantAccess>>
  try {
    access = await requireTenantAccess(tenantSlug)
    requirePermission(access, 'floor')
  } catch (error) {
    if (error instanceof TenantNotFoundError || error instanceof RoleRequiredError) notFound()
    throw error
  }
  await requireFeature(access.tenant, 'pos')

  const { branches, active, chosen } = await getActiveBranch(
    access.tenant.id,
    sucursal,
    access.branches.map((branch) => branch.id),
  )
  if (!active) notFound()
  if (!chosen) {
    return (
      <div className={cn('pos', posFont.variable)}>
        <BranchChooser
          slug={tenantSlug}
          branches={branches.map(({ id, name, color, address }) => ({ id, name, color, address }))}
        />
      </div>
    )
  }

  const chargingId = cobrar && z.uuid().safeParse(cobrar).success ? cobrar : null
  const [board, menu, bill] = await Promise.all([
    getCounterBoard(active.id),
    getPosMenu(active.id),
    chargingId ? getBill(chargingId) : null,
  ])
  if (!board.ok) {
    if (board.error.code === 'forbidden') notFound()
    throw new Error(`pos_counter_board: ${board.error.code}`)
  }
  if (!menu.ok) {
    if (menu.error.code === 'forbidden') notFound()
    throw new Error(`pos_menu: ${menu.error.code}`)
  }

  return (
    <div className={cn('pos', posFont.variable)}>
      <PosViewerProvider userId={access.user.id}>
        <CounterScreen
          // Otra sucursal es otro mostrador: se arma de nuevo.
          key={active.id}
          slug={tenantSlug}
          initial={board.data}
          initialMenu={menu.data}
          // Solo una venta de ESTA sucursal: el resto, la pantalla la vuelve a pedir y dice qué pasó.
          initialBill={bill?.ok && bill.data.session.branch_id === active.id ? bill.data : null}
          initialOpenId={venta ?? null}
          timeZone={access.tenant.timezone || 'America/Argentina/Cordoba'}
          place={
            branches.length > 1 ? `${access.tenant.name} · ${active.name}` : access.tenant.name
          }
          canCash={can(access, 'cash')}
          canOpenShift={can(access, 'cash')}
          account={
            <AccountSheet
              email={access.user.email ?? ''}
              role={access.role}
              tenantName={access.tenant.name}
              tenantSlug={tenantSlug}
              signOut={signOutAction}
              posNotices
            />
          }
        />
      </PosViewerProvider>
    </div>
  )
}
