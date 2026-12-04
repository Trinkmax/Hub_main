import type { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'
import { z } from 'zod'
import { OrderScreen } from '@/components/pos/order/order-screen'
import { PosViewerProvider } from '@/components/pos/ui/pos-viewer'
import { AccountSheet } from '@/components/shell/salon/account-sheet'
import { signOutAction } from '@/components/shell/sign-out-action'
import { requireFeature } from '@/lib/platform/guards'
import { posFont } from '@/lib/pos/font'
import { isCounterSale } from '@/lib/pos/place'
import { getPosMenu, getSessionDetail, listBranches } from '@/lib/pos/queries'
import {
  can,
  RoleRequiredError,
  requirePermission,
  requireTenantAccess,
  TenantNotFoundError,
} from '@/lib/tenant'
import { cn } from '@/lib/utils'

export const metadata: Metadata = { title: 'Mesa' }

/**
 * La comanda de una mesa abierta: lo que pidió, en tandas, y la carta para seguir cargando.
 * `?nueva=1` llega desde el mapa al abrir una mesa: entra derecho a cargar.
 */
export default async function PosOrderPage({
  params,
  searchParams,
}: {
  params: Promise<{ tenantSlug: string; sessionId: string }>
  searchParams: Promise<{ nueva?: string }>
}) {
  const [{ tenantSlug, sessionId }, { nueva }] = await Promise.all([params, searchParams])

  let access: Awaited<ReturnType<typeof requireTenantAccess>>
  try {
    access = await requireTenantAccess(tenantSlug)
    requirePermission(access, 'floor', 'kitchen')
  } catch (error) {
    if (error instanceof TenantNotFoundError || error instanceof RoleRequiredError) notFound()
    throw error
  }
  await requireFeature(access.tenant, 'pos')
  if (!z.uuid().safeParse(sessionId).success) notFound()

  // La RPC chequea el rol contra el bar DE LA MESA. Que además sea una mesa de ESTE bar (el de la
  // URL) se confirma con sus sucursales: quien trabaja en dos bares no ve una mesa del otro acá.
  const [detail, branches] = await Promise.all([
    getSessionDetail(sessionId),
    listBranches(access.tenant.id),
  ])
  if (!detail.ok) {
    if (detail.error.code === 'session_not_found' || detail.error.code === 'forbidden') notFound()
    throw new Error(`pos_session_detail: ${detail.error.code}`)
  }
  const { session, tickets } = detail.data
  const branch = branches.find((each) => each.id === session.branch_id)
  if (!branch) notFound()

  // El aviso de «para retirar» de una venta de mostrador que ya se cobró: se entrega desde el mostrador.
  if (
    session.status === 'paid' &&
    isCounterSale({ table_label: detail.data.table?.label, kind: session.kind }) &&
    can(access, 'floor')
  ) {
    redirect(
      `/${tenantSlug}/salon/mostrador?sucursal=${encodeURIComponent(branch.slug)}&venta=${session.id}`,
    )
  }

  const menu = await getPosMenu(session.branch_id)
  if (!menu.ok) {
    if (menu.error.code === 'forbidden') notFound()
    throw new Error(`pos_menu: ${menu.error.code}`)
  }

  return (
    <div className={cn('pos', posFont.variable)}>
      <PosViewerProvider userId={access.user.id}>
        <OrderScreen
          slug={tenantSlug}
          initial={detail.data}
          initialMenu={menu.data}
          timeZone={access.tenant.timezone || 'America/Argentina/Cordoba'}
          startAdding={session.status === 'open' && (nueva === '1' || tickets.length === 0)}
          canCash={can(access, 'cash')}
          branchSlug={branch.slug}
          account={
            <AccountSheet
              email={access.user.email ?? ''}
              role={access.role}
              tenantName={access.tenant.name}
              tenantSlug={tenantSlug}
              signOut={signOutAction}
              posNotices={can(access, 'floor')}
            />
          }
        />
      </PosViewerProvider>
    </div>
  )
}
