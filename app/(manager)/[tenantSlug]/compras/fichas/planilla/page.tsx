import type { SupabaseClient } from '@supabase/supabase-js'
import { ArrowLeft } from 'lucide-react'
import Link from 'next/link'
import { PageHeader } from '@/components/ui/page-header'
import { PageShell } from '@/components/ui/page-shell'
import { requireCostsPage } from '@/lib/costs/access'
import { costRoutes } from '@/lib/costs/routes'
import { createClient } from '@/lib/supabase/server'
import { RecipesSheetImport } from './_components/recipes-sheet-import'

export const metadata = { title: 'Planilla de fichas · Compras' }

// Lo que se guarda acá mueve los costos al rato: nunca una versión cacheada.
export const dynamic = 'force-dynamic'

/**
 * Compras › Fichas técnicas › Planilla (pedido de un socio: «subir un Excel con todas las fichas técnicas, para que
 * sea más fácil»): bajar las fichas en Excel, cambiarlas y subirlas. Leer, comparar y guardar lo hacen
 * `lib/costs/sheet-actions`; el archivo sale de `/api/compras/fichas/planilla`. Ver docs/features/costos.md.
 */
export default async function PlanillaFichasPage({
  params,
}: {
  params: Promise<{ tenantSlug: string }>
}) {
  const { tenantSlug } = await params
  const { tenant } = await requireCostsPage(tenantSlug)

  // Cuántas fichas hay, para decir qué trae la planilla. Las tablas `cst_*` todavía no están en los tipos generados.
  const db = (await createClient()) as unknown as SupabaseClient
  const { count } = await db
    .from('cst_recipes')
    .select('id', { count: 'exact', head: true })
    .eq('tenant_id', tenant.id)
    .eq('active', true)

  return (
    <PageShell width="compact">
      <PageHeader
        eyebrow={
          <Link
            href={costRoutes.recipes(tenantSlug)}
            className="inline-flex items-center gap-1.5 text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="size-3.5" aria-hidden />
            Volver a Fichas técnicas
          </Link>
        }
        title="Cargar con una planilla"
        description="Bajá las fichas, cambialas en Excel o en Google Sheets y subilas: antes de guardar te mostramos qué cambia."
      />
      <RecipesSheetImport tenantSlug={tenantSlug} recipeCount={count ?? 0} />
    </PageShell>
  )
}
