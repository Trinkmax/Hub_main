import { ChevronRight, History, Plus, Workflow, Zap } from 'lucide-react'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  DataTableBody,
  DataTableCell,
  DataTableHead,
  DataTableHeader,
  DataTableRoot,
  DataTableScroll,
  DataTableShell,
} from '@/components/ui/data-table'
import { EmptyState } from '@/components/ui/empty-state'
import { PageHeader } from '@/components/ui/page-header'
import { PageShell } from '@/components/ui/page-shell'
import { BIRTHDAY_RECIPE } from '@/lib/flows/birthday-recipe'
import { type FlowListRow, listFlows } from '@/lib/flows/queries'
import { getBirthdayRecipeFlow } from '@/lib/flows/recipe-queries'
import {
  RoleRequiredError,
  requirePermission,
  requireTenantAccess,
  TenantNotFoundError,
} from '@/lib/tenant'
import { BirthdayRecipeCard } from './_components/birthday-recipe-card'
// Misma fuente de labels que el editor, para que la lista y el canvas
// digan exactamente lo mismo sobre cada disparador.
import { TRIGGER_TYPE_LABEL } from './_components/step-meta'

export const metadata = { title: 'Automatizaciones' }
export const dynamic = 'force-dynamic'

/** La de la receta se abre en su pantalla, que dice en qué anda; el editor está ahí adentro. */
function flowHref(tenantSlug: string, flow: FlowListRow): string {
  const base = `/${tenantSlug}/mensajeria/flows`
  return flow.recipe === BIRTHDAY_RECIPE ? `${base}/cumpleanos` : `${base}/${flow.id}`
}

export default async function FlowsPage({ params }: { params: Promise<{ tenantSlug: string }> }) {
  const { tenantSlug } = await params
  let access: Awaited<ReturnType<typeof requireTenantAccess>>
  try {
    access = await requireTenantAccess(tenantSlug)
    requirePermission(access, 'messaging')
  } catch (error) {
    if (error instanceof TenantNotFoundError) notFound()
    if (error instanceof RoleRequiredError) notFound()
    throw error
  }

  const flows = await listFlows(access.tenant.id)
  // La receta se lee aparte solo si el bar la armó: si no, la tarjeta la ofrece.
  const birthday = flows.some((flow) => flow.recipe === BIRTHDAY_RECIPE)
    ? await getBirthdayRecipeFlow(access.tenant.id)
    : null

  return (
    <PageShell width="comfortable">
      <PageHeader
        eyebrow="Mensajería"
        title="Automatizaciones"
        description="Mensajes que se mandan solos cuando pasa algo: un cumpleaños, una visita, un evento."
        actions={
          <Button asChild className="gap-2">
            <Link href={`/${tenantSlug}/mensajeria/flows/nuevo`}>
              <Plus className="size-4" />
              Nueva automatización
            </Link>
          </Button>
        }
      />

      <BirthdayRecipeCard tenantSlug={tenantSlug} flow={birthday} />

      {flows.length === 0 ? (
        <EmptyState
          icon={Workflow}
          title="Todavía no tenés automatizaciones"
          description="Trabajan solas: cuando un cliente cumple años, hace rato que no viene, o se acerca un evento, se manda el mensaje que definas. Lo armás una vez."
          action={
            <Button asChild className="gap-2">
              <Link href={`/${tenantSlug}/mensajeria/flows/nuevo`}>
                <Plus className="size-4" />
                Crear tu primera automatización
              </Link>
            </Button>
          }
        />
      ) : (
        <DataTableShell>
          <DataTableScroll>
            <DataTableRoot>
              <DataTableHead>
                <tr>
                  <DataTableHeader>Nombre</DataTableHeader>
                  <DataTableHeader>Se activa cuando</DataTableHeader>
                  <DataTableHeader>Pasos</DataTableHeader>
                  <DataTableHeader>Estado</DataTableHeader>
                  <DataTableHeader className="w-28" />
                  <DataTableHeader className="w-8" />
                </tr>
              </DataTableHead>
              <DataTableBody>
                {flows.map((f) => (
                  <tr key={f.id} className="group transition-colors hover:bg-secondary/40">
                    <DataTableCell>
                      <Link
                        href={flowHref(tenantSlug, f)}
                        className="font-medium group-hover:text-primary"
                      >
                        {f.name}
                      </Link>
                    </DataTableCell>
                    <DataTableCell className="text-sm text-muted-foreground">
                      <span className="inline-flex items-center gap-1.5">
                        <Zap className="size-3.5 shrink-0 text-primary/70" aria-hidden="true" />
                        {TRIGGER_TYPE_LABEL[f.trigger_type]}
                      </span>
                    </DataTableCell>
                    <DataTableCell className="tabular-nums">{f.step_count}</DataTableCell>
                    <DataTableCell>
                      {f.active ? (
                        <Badge variant="success" className="gap-1">
                          <span className="size-1.5 rounded-full bg-current" />
                          Activa
                        </Badge>
                      ) : (
                        <Badge variant="outline">En pausa</Badge>
                      )}
                    </DataTableCell>
                    {/* Atajo directo a "¿qué hizo?", que es la pregunta que
                        aparece apenas la automatización está prendida. */}
                    <DataTableCell>
                      <Link
                        href={`/${tenantSlug}/mensajeria/flows/${f.id}/registros`}
                        className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-primary"
                      >
                        <History className="size-3.5" aria-hidden="true" />
                        Registros
                      </Link>
                    </DataTableCell>
                    <DataTableCell className="text-muted-foreground/40 group-hover:text-muted-foreground">
                      <ChevronRight className="size-4" />
                    </DataTableCell>
                  </tr>
                ))}
              </DataTableBody>
            </DataTableRoot>
          </DataTableScroll>
        </DataTableShell>
      )}
    </PageShell>
  )
}
