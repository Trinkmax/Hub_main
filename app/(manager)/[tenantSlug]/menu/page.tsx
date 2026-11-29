import { notFound, redirect } from 'next/navigation'
import { getBranchScope } from '@/lib/branches/scope'
import { listItemTags } from '@/lib/item-tags/queries'
import { listMenu, listMenuBranchSales } from '@/lib/menu/queries'
import { getMenuRevisionStatus } from '@/lib/menu/revision'
import { isFeatureEnabled } from '@/lib/platform/features'
import {
  MENU_EDIT_ROLES,
  RoleRequiredError,
  requireRole,
  requireTenantAccess,
  TenantNotFoundError,
} from '@/lib/tenant'
import { MenuHub } from './_components/menu-hub'

export const metadata = { title: 'Carta' }

// Tabs válidos del viejo mundo Club (compat de deep-links ?world=club&tab=…).
const CLUB_TABS = new Set(['programa', 'aliados', 'bienvenida', 'punch'])

export default async function MenuPage({
  params,
  searchParams,
}: {
  params: Promise<{ tenantSlug: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const { tenantSlug } = await params
  const sp = await searchParams

  // El Club ya no vive acá: /menu?world=club era el editor unificado previo al
  // split. Redirigimos para no romper links guardados.
  if (sp.world === 'club') {
    const tab = typeof sp.tab === 'string' && CLUB_TABS.has(sp.tab) ? sp.tab : 'programa'
    redirect(`/${tenantSlug}/club?tab=${tab}`)
  }

  let access: Awaited<ReturnType<typeof requireTenantAccess>>
  try {
    access = await requireTenantAccess(tenantSlug)
    requireRole(access.role, MENU_EDIT_ROLES)
  } catch (error) {
    if (error instanceof TenantNotFoundError) notFound()
    if (error instanceof RoleRequiredError) notFound()
    throw error
  }
  const tenantId = access.tenant.id
  // Con varias sucursales, la carta se mira por sucursal con el selector de arriba: qué se vende en cada una
  // (docs/features/carta-por-sucursal.md › En el panel). Con una sola, la carta es una y no se lee nada más.
  const multiBranch = access.branches.length > 1

  const [menu, tags, cartaStatus, scope, branchSales] = await Promise.all([
    listMenu({ tenantId }),
    listItemTags(tenantId),
    getMenuRevisionStatus(tenantId),
    getBranchScope(tenantSlug),
    multiBranch ? listMenuBranchSales(tenantId) : Promise.resolve([]),
  ])

  return (
    <MenuHub
      tenantSlug={tenantSlug}
      tenantId={tenantId}
      timeZone={access.tenant.timezone}
      role={access.role}
      menu={menu}
      tags={tags}
      // `?etiquetas=1`: así llegan el buscador ⌘K y Tex al diálogo de etiquetas (antes era la
      // pantalla aparte /menu/tags).
      openTags={sp.etiquetas === '1'}
      // «Precios» viene con el punto de venta (mismo criterio que la página: prendido o superadmin).
      // `access.isPlatformAdmin` ya viene sin el superadmin cuando mira el panel con otro rol.
      showPrices={isFeatureEnabled(access.tenant, 'pos') || access.isPlatformAdmin}
      cartaStatus={cartaStatus}
      branch={
        scope.multi
          ? {
              branches: scope.branches,
              currentId: scope.isAll ? null : (scope.current?.id ?? null),
              rows: branchSales,
            }
          : null
      }
    />
  )
}
