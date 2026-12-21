import { notFound, redirect } from 'next/navigation'
import { z } from 'zod'
import type { DraftProduct } from '@/components/costs/recipes/draft'
import { RecipeEditor } from '@/components/costs/recipes/recipe-editor'
import type { MenuChoice } from '@/components/costs/recipes/recipe-ticket'
import { requireCostsPage } from '@/lib/costs/access'
import { costableKey, dependentsOf, evaluate, targetOf } from '@/lib/costs/engine'
import { getCostCatalog, getMenuProducts } from '@/lib/costs/queries'
import { costRoutes } from '@/lib/costs/routes'
import type { RecipeKind } from '@/lib/costs/types'
import { targetOptions } from '@/lib/costs/view'

const uuid = z.uuid()

/**
 * Una ficha técnica o una nueva (`…/nueva`). Vive en dos lugares según lo que es: `/compras/fichas/<id>` (plato o
 * evento; una nueva es un plato, o un evento con `?tipo=evento`, con `?producto=<id>` ya unida a ese producto de la
 * carta, y con `?desde=<id>` copiada de otra ficha para ajustarla: la «Triple» a partir de la «Doble») y
 * `/compras/preparaciones/<id>`. Si la ficha pedida es del otro lado, se manda a su lugar.
 */
export async function RecipeScreen({
  tenantSlug,
  recipeId,
  scope,
  query,
}: {
  tenantSlug: string
  recipeId: string
  scope: 'sold' | 'prep'
  query: { tipo?: string; producto?: string; desde?: string }
}) {
  const { tenant } = await requireCostsPage(tenantSlug)
  const isNew = recipeId === 'nueva'
  if (!isNew && !uuid.safeParse(recipeId).success) notFound()

  const [catalog, menu] = await Promise.all([
    getCostCatalog(tenant.id),
    getMenuProducts(tenant.id, null),
  ])
  const recipe = isNew ? null : (catalog.recipes.find((r) => r.id === recipeId) ?? null)
  if (!isNew && !recipe) notFound()
  if (recipe && (recipe.kind === 'prep') !== (scope === 'prep')) {
    redirect(costRoutes.recipe(tenantSlug, recipe.id, recipe.kind))
  }

  const evaluation = evaluate(catalog)
  const options = targetOptions(catalog, evaluation)
  // No puede llevarse a sí misma ni llevar a una que ya la lleva adentro.
  const blocked = recipe
    ? [
        costableKey({ kind: 'recipe', id: recipe.id }),
        ...[...dependentsOf({ kind: 'recipe', id: recipe.id }, catalog.recipes)].map((id) =>
          costableKey({ kind: 'recipe', id }),
        ),
      ]
    : []

  const recipeName = new Map(catalog.recipes.map((r) => [r.id, r.name]))
  const linkByItem = new Map(catalog.products.map((p) => [p.menuItemId, p]))
  const choice = (item: (typeof menu)[number]): MenuChoice => {
    const link = linkByItem.get(item.id)
    return {
      id: item.id,
      name: item.name,
      category: item.category,
      priceCents: item.priceCents,
      // Los rubros que solo existen para cobrar («E-Koreana») son con los que se vende un evento.
      posOnly: item.posOnly,
      recipeId: link?.recipeId ?? null,
      recipeName: link ? (recipeName.get(link.recipeId) ?? null) : null,
    }
  }
  const menuChoices: MenuChoice[] = menu.filter((item) => item.active).map(choice)
  // Un producto unido a esta ficha que hoy no está a la venta sigue en la lista, para no perderlo al guardar.
  const known = new Set(menuChoices.map((m) => m.id))
  for (const item of menu) {
    const link = linkByItem.get(item.id)
    if (recipe && link?.recipeId === recipe.id && !known.has(item.id))
      menuChoices.push(choice(item))
  }

  const fromProduct =
    isNew && query.producto && uuid.safeParse(query.producto).success
      ? menuChoices.find((m) => m.id === query.producto && m.recipeId === null)
      : undefined
  const initialProducts: DraftProduct[] = recipe
    ? catalog.products
        .filter((p) => p.recipeId === recipe.id)
        .map((p) => ({ menuItemId: p.menuItemId, portions: p.portions }))
    : fromProduct
      ? [{ menuItemId: fromProduct.id, portions: 1 }]
      : []
  // Una nueva puede partir de otra ficha de la misma pestaña (sus ingredientes, para ajustar lo que cambia).
  const template =
    isNew && query.desde && uuid.safeParse(query.desde).success
      ? (catalog.recipes.find(
          (r) => r.id === query.desde && (r.kind === 'prep') === (scope === 'prep'),
        ) ?? null)
      : null
  // Una nueva arranca del tipo de la pestaña; desde un producto «E-…», como evento.
  const initialKind: RecipeKind = template
    ? template.kind
    : scope === 'prep'
      ? 'prep'
      : query.tipo === 'evento' || fromProduct?.posOnly
        ? 'event'
        : 'dish'

  const usedIn = recipe
    ? catalog.recipes
        .filter((r) =>
          r.lines.some(
            (line) => targetOf(line)?.kind === 'recipe' && line.subRecipeId === recipe.id,
          ),
        )
        .map((r) => ({ id: r.id, name: r.name, kind: r.kind }))
    : []
  const categories = [
    ...new Set(catalog.recipes.map((r) => r.category).filter((c): c is string => c !== null)),
  ].sort((a, b) => a.localeCompare(b, 'es'))

  return (
    <RecipeEditor
      // Otra ficha (o la misma recién guardada) arranca con su propio borrador.
      key={
        recipe ? `${recipe.id}:${recipe.updatedAt}` : `nueva:${initialKind}:${template?.id ?? ''}`
      }
      slug={tenantSlug}
      recipe={recipe}
      template={template}
      initialKind={initialKind}
      initialName={fromProduct?.name ?? ''}
      initialProducts={initialProducts}
      options={options}
      blocked={blocked}
      menu={menuChoices}
      categories={categories}
      usedIn={usedIn}
      targetCostPct={catalog.settings.targetCostPct}
    />
  )
}
