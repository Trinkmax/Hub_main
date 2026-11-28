import type { Metadata, Viewport } from 'next'
import { notFound } from 'next/navigation'
import { z } from 'zod'
import { FloorLive } from '@/components/pos/floor/floor-live'
import { BranchChooser } from '@/components/pos/ui/branch-chooser'
import { PosViewerProvider } from '@/components/pos/ui/pos-viewer'
import { AccountSheet } from '@/components/shell/salon/account-sheet'
import { signOutAction } from '@/components/shell/sign-out-action'
import { requireFeature } from '@/lib/platform/guards'
import { posFont } from '@/lib/pos/font'
import { getActiveBranch, getFloorSnapshot } from '@/lib/pos/queries'
import {
  FLOOR_PLAN_EDIT_ROLES,
  POS_FLOOR_ROLES,
  POS_VIEW_ROLES,
  RoleRequiredError,
  requireRole,
  requireTenantAccess,
  TenantNotFoundError,
} from '@/lib/tenant'
import { cn } from '@/lib/utils'

/**
 * En el mapa, el gesto de pellizcar NO agranda ni achica la página (27/11, inauguración del Cerro: «esto está
 * pasando mucho»): el mozo pellizca sobre el mapa, el navegador achica toda la página y el mapa queda angosto a
 * la izquierda con el resto en blanco. Solo acá: el resto del salón se sigue pudiendo agrandar (WCAG 1.4.4).
 * Con la escala fija, una página que ya había quedado achicada vuelve a la normal al recargar.
 */
export const viewport: Viewport = {
  themeColor: '#f5edd7',
  width: 'device-width',
  initialScale: 1,
  minimumScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: 'cover',
}

export const metadata: Metadata = { title: 'Salón' }

/**
 * El salón en vivo: la pantalla de inicio del punto de venta.
 * `?sucursal=<slug>` entra directo a una sucursal (links, tele); si no, la que eligió este dispositivo.
 * `?mover=<sesión>` llega desde la comanda («Cambiar de mesa») con esa mesa ya levantada.
 */
export default async function PosFloorPage({
  params,
  searchParams,
}: {
  params: Promise<{ tenantSlug: string }>
  searchParams: Promise<{ sucursal?: string; mover?: string }>
}) {
  const [{ tenantSlug }, { sucursal, mover }] = await Promise.all([params, searchParams])

  let access: Awaited<ReturnType<typeof requireTenantAccess>>
  try {
    access = await requireTenantAccess(tenantSlug)
    requireRole(access.role, POS_VIEW_ROLES)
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

  // Más de una sucursal y este dispositivo nunca eligió: se pregunta una vez, antes de mostrar nada.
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

  const snapshot = await getFloorSnapshot(active.id)
  if (!snapshot.ok) {
    if (snapshot.error.code === 'forbidden') notFound()
    throw new Error(`pos_floor_snapshot: ${snapshot.error.code}`)
  }

  return (
    <div className={cn('pos', posFont.variable)}>
      <PosViewerProvider userId={access.user.id}>
        <FloorLive
          slug={tenantSlug}
          initial={snapshot.data}
          branches={branches}
          timeZone={access.tenant.timezone || 'America/Argentina/Cordoba'}
          canEditPlan={FLOOR_PLAN_EDIT_ROLES.includes(access.role)}
          canOperate={POS_FLOOR_ROLES.includes(access.role)}
          role={access.role}
          initialMove={mover && z.uuid().safeParse(mover).success ? mover : null}
          brand={{ name: access.tenant.name, logoUrl: access.tenant.logo_url }}
          account={
            <AccountSheet
              email={access.user.email ?? ''}
              role={access.role}
              tenantName={access.tenant.name}
              tenantSlug={tenantSlug}
              signOut={signOutAction}
              posNotices={POS_FLOOR_ROLES.includes(access.role)}
            />
          }
        />
      </PosViewerProvider>
    </div>
  )
}
