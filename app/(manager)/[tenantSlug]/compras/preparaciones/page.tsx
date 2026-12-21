import { RecipesList } from '../_costos/recipes-list'

export const metadata = { title: 'Preparaciones · Compras' }
export const dynamic = 'force-dynamic'

/** Compras › Preparaciones: lo que se hace en la casa y va adentro de otras fichas (salsas, aderezos, masas). */
export default async function PreparacionesPage({
  params,
}: {
  params: Promise<{ tenantSlug: string }>
}) {
  const { tenantSlug } = await params
  return <RecipesList tenantSlug={tenantSlug} scope="prep" />
}
