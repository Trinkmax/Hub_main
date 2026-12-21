import { RecipesList } from '../_costos/recipes-list'

export const metadata = { title: 'Fichas técnicas · Compras' }
export const dynamic = 'force-dynamic'

/** Compras › Fichas técnicas: lo que se vende (platos y eventos), con lo que cuesta y lo que deja cada uno. */
export default async function FichasPage({ params }: { params: Promise<{ tenantSlug: string }> }) {
  const { tenantSlug } = await params
  return <RecipesList tenantSlug={tenantSlug} scope="sold" />
}
