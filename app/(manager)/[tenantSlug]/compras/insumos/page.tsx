import { notFound } from 'next/navigation'
import { ItemsManager } from '@/components/purchasing/catalog/items-manager'
import { PageShell } from '@/components/ui/page-shell'
import { getBranchScope } from '@/lib/branches/scope'
import { isFeatureEnabled } from '@/lib/platform/features'
import { catalogAt, placeText } from '@/lib/purchasing/branch-catalog'
import { getCatalog } from '@/lib/purchasing/queries'
import type { PurRecipe } from '@/lib/purchasing/types'
import {
  RoleRequiredError,
  requirePermission,
  requireTenantAccess,
  TenantNotFoundError,
} from '@/lib/tenant'

export const metadata = { title: 'Insumos · Compras' }

// Lo que se edita acá lo usa la cocina al rato: nunca una versión cacheada.
export const dynamic = 'force-dynamic'

/**
 * Compras › Insumos (docs/features/compras.md): la lista maestra que antes vivía en la planilla.
 * Contrato de URL (otras pantallas linkean acá): `?editar=<id>` abre la ficha de ese insumo,
 * `?nuevo=1` una vacía y `?zonas=1` las zonas del recorrido; `?sucursal=<slug>`, la sucursal que se mira.
 *
 * La lista es de todo el bar; las zonas, dónde se guarda cada insumo y su objetivo son de cada sucursal (entrega 2,
 * 06/12/2026): se ve el recorrido de la sucursal elegida arriba. En «Todas», el de la principal, con el link a las otras.
 */
export default async function InsumosPage({ params }: { params: Promise<{ tenantSlug: string }> }) {
  const { tenantSlug } = await params

  let access: Awaited<ReturnType<typeof requireTenantAccess>>
  try {
    access = await requireTenantAccess(tenantSlug)
    requirePermission(access, 'purchasing')
  } catch (error) {
    if (error instanceof TenantNotFoundError) notFound()
    if (error instanceof RoleRequiredError) notFound()
    throw error
  }
  if (!access.isPlatformAdmin && !isFeatureEnabled(access.tenant, 'purchasing')) notFound()

  const [stored, scope] = await Promise.all([
    getCatalog(access.tenant.id),
    getBranchScope(tenantSlug),
  ])
  const several = scope.branches.length > 1
  const principal = scope.branches.find((b) => b.isDefault) ?? scope.branches[0] ?? null
  // La sucursal que se ve es la que se edita, también para quien ve una sola (revisión del 06/12/2026: con `null`,
  // alguien del Cerro escribía en la principal).
  const branch = scope.current ?? principal
  // Se nombra si hay más de una, o si la que ve no es la principal (quien tiene solo el Cerro).
  const showBranch = branch !== null && (several || !branch.isDefault)
  const catalog = catalogAt(stored, branch?.id ?? null)
  // Con varias sucursales, al lado de la ficha se ve dónde está en las otras.
  const others = several && branch ? scope.branches.filter((b) => b.id !== branch.id) : []
  const elsewhere: Record<string, string[]> = {}
  for (const item of stored.items) {
    elsewhere[item.id] = others.map((other) => placeText(item, other, stored.zones))
  }

  return (
    <PageShell>
      <ItemsManager
        tenantSlug={tenantSlug}
        items={catalog.items}
        zones={catalog.zones}
        suppliers={catalog.suppliers}
        usedIn={recipesByItem(catalog.recipes)}
        branch={branch ? { id: branch.id, name: branch.name } : null}
        showBranch={showBranch}
        elsewhere={elsewhere}
        otherRoutes={
          // En «Todas» se ve el de la principal: el link lleva al de cada una de las otras.
          scope.isAll && several
            ? others.map((other) => ({
                name: other.name,
                href: `/${tenantSlug}/compras/insumos?sucursal=${other.slug}`,
              }))
            : []
        }
      />
    </PageShell>
  )
}

/** Por insumo, las recetas activas que lo llevan: «Noche de Ramen · Cerdo». */
function recipesByItem(recipes: readonly PurRecipe[]): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  for (const recipe of recipes) {
    if (!recipe.active) continue
    const title =
      recipe.variant && recipe.variant !== 'Única'
        ? `${recipe.name} · ${recipe.variant}`
        : recipe.name
    for (const line of recipe.lines) {
      if (!line.itemId || line.inHouse) continue
      const list = out[line.itemId] ?? []
      if (!list.includes(title)) list.push(title)
      out[line.itemId] = list
    }
  }
  return out
}
