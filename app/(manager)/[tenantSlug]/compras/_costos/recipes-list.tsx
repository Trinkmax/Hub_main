import { RecipesBoard } from '@/components/costs/recipes/recipes-board'
import { PageShell } from '@/components/ui/page-shell'
import { rpcBranchId } from '@/lib/branches/filter'
import { getBranchScope } from '@/lib/branches/scope'
import { requireCostsPage } from '@/lib/costs/access'
import { evaluate } from '@/lib/costs/engine'
import { getCostCatalog, getMenuProducts } from '@/lib/costs/queries'
import { recipeCards } from '@/lib/costs/view'

/**
 * El fichero (docs/features/costos.md), en sus dos pestañas de Compras: «Fichas técnicas» (lo que se vende: platos y
 * eventos, con a cuánto se vende, cuánto cuesta y cuánto deja) y «Preparaciones» (los lotes que usan otras fichas).
 * Las fichas son de todo el bar; el precio de venta es el de la carta de la sucursal que se mira arriba.
 */
export async function RecipesList({
  tenantSlug,
  scope,
}: {
  tenantSlug: string
  scope: 'sold' | 'prep'
}) {
  const { tenant } = await requireCostsPage(tenantSlug)
  const branches = scope === 'sold' ? await getBranchScope(tenantSlug) : null
  const [catalog, menu] = await Promise.all([
    getCostCatalog(tenant.id),
    getMenuProducts(tenant.id, branches ? rpcBranchId(branches) : null),
  ])
  const cards = recipeCards(catalog, evaluate(catalog), menu).filter((card) =>
    scope === 'prep' ? card.kind === 'prep' : card.kind !== 'prep',
  )
  return (
    <PageShell className="space-y-4 py-4 sm:py-5">
      <h1 className="sr-only">{scope === 'prep' ? 'Preparaciones' : 'Fichas técnicas'}</h1>
      <RecipesBoard
        slug={tenantSlug}
        scope={scope}
        cards={cards}
        settings={catalog.settings}
        branchName={branches?.multi ? (branches.current?.name ?? null) : null}
        hasPrices={catalog.costs.some((cost) => cost.priceCents !== null)}
      />
    </PageShell>
  )
}
