import { addDays } from 'date-fns'
import { formatInTimeZone } from 'date-fns-tz'
import { notFound, redirect } from 'next/navigation'
import { getBranchScope } from '@/lib/branches/scope'
import { listItemTags } from '@/lib/item-tags/queries'
import { wholeBarBranch, wholeBarRows } from '@/lib/menu/availability-board'
import { hasManyBranches, listMenu, listMenuBranchSales } from '@/lib/menu/queries'
import { getMenuRevisionStatus } from '@/lib/menu/revision'
import { isFeatureEnabled } from '@/lib/platform/features'
import {
  can,
  RoleRequiredError,
  requirePermission,
  requireTenantAccess,
  TenantNotFoundError,
} from '@/lib/tenant'
import { AvailabilityView } from './_components/availability-view'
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
    requirePermission(access, 'menu', 'menu_availability')
  } catch (error) {
    if (error instanceof TenantNotFoundError) notFound()
    if (error instanceof RoleRequiredError) notFound()
    throw error
  }
  const tenantId = access.tenant.id

  // Quien solo prende y apaga productos (el encargado, de fábrica) tiene su versión: lo que hay y lo que no, en su sucursal.
  if (!can(access, 'menu')) {
    return <AvailabilityPage access={access} tenantSlug={tenantSlug} />
  }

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

/** Cuántos días atrás algo apagado sigue contando como «se terminó». */
const RECENT_DAYS = 3

async function AvailabilityPage({
  access,
  tenantSlug,
}: {
  access: Awaited<ReturnType<typeof requireTenantAccess>>
  tenantSlug: string
}) {
  const tenantId = access.tenant.id
  const timeZone = access.tenant.timezone || 'America/Argentina/Cordoba'
  const [menu, scope, many] = await Promise.all([
    listMenu({ tenantId }),
    getBranchScope(tenantSlug),
    hasManyBranches(tenantId),
  ])
  const now = new Date()
  const days = {
    today: formatInTimeZone(now, timeZone, 'yyyy-MM-dd'),
    yesterday: formatInTimeZone(addDays(now, -1), timeZone, 'yyyy-MM-dd'),
    recentFrom: addDays(now, -RECENT_DAYS).toISOString(),
  }
  if (!many || scope.branches.length === 0) {
    const bar = scope.branches[0] ?? wholeBarBranch(access.tenant.name, access.tenant.brand_accent)
    const rows = wholeBarRows(menu.items).map((row) => ({ ...row, branchId: bar.id }))
    return (
      <AvailabilityView
        tenantSlug={tenantSlug}
        timeZone={timeZone}
        menu={menu}
        {...days}
        branches={[bar]}
        currentId={bar.id}
        rows={rows}
        wholeBar
      />
    )
  }
  return (
    <AvailabilityView
      tenantSlug={tenantSlug}
      timeZone={timeZone}
      menu={menu}
      {...days}
      branches={scope.branches}
      currentId={scope.isAll ? null : (scope.current?.id ?? null)}
      rows={await listMenuBranchSales(tenantId)}
      wholeBar={false}
    />
  )
}
