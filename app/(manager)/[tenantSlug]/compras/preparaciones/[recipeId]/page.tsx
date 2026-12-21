import { RecipeScreen } from '../../_costos/recipe-screen'

export const metadata = { title: 'Preparación · Compras' }
export const dynamic = 'force-dynamic'

export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ tenantSlug: string; recipeId: string }>
  searchParams: Promise<{ tipo?: string; producto?: string; desde?: string }>
}) {
  const [{ tenantSlug, recipeId }, query] = await Promise.all([params, searchParams])
  return <RecipeScreen tenantSlug={tenantSlug} recipeId={recipeId} scope="prep" query={query} />
}
