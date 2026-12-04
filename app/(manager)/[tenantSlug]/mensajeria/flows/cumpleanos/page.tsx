import { ArrowLeft } from 'lucide-react'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { PageHeader } from '@/components/ui/page-header'
import { PageShell } from '@/components/ui/page-shell'
import {
  getBirthdayRecipeFacts,
  getBirthdayRecipeFlow,
  getWhatsAppChannel,
} from '@/lib/flows/recipe-queries'
import {
  RoleRequiredError,
  requirePermission,
  requireTenantAccess,
  TenantNotFoundError,
} from '@/lib/tenant'
import { BirthdayRecipeForm } from '../_components/birthday-recipe-form'
import { BirthdayRecipeProgress } from '../_components/birthday-recipe-progress'

export const metadata = { title: 'Cumpleaños: avisar antes' }
export const dynamic = 'force-dynamic'

/**
 * La receta de cumpleaños (`lib/flows/birthday-recipe.ts`): armar el mensaje la primera vez; después, en qué anda. Cambiarlo es
 * la misma pantalla del principio, con `?editar=1`.
 */
export default async function BirthdayRecipePage({
  params,
  searchParams,
}: {
  params: Promise<{ tenantSlug: string }>
  searchParams: Promise<{ editar?: string }>
}) {
  const { tenantSlug } = await params
  const { editar } = await searchParams
  let access: Awaited<ReturnType<typeof requireTenantAccess>>
  try {
    access = await requireTenantAccess(tenantSlug)
    requirePermission(access, 'messaging')
  } catch (error) {
    if (error instanceof TenantNotFoundError) notFound()
    if (error instanceof RoleRequiredError) notFound()
    throw error
  }

  const flow = await getBirthdayRecipeFlow(access.tenant.id)
  const [channel, facts] = await Promise.all([
    getWhatsAppChannel(access.tenant.id),
    getBirthdayRecipeFacts(access.tenant, flow?.daysBefore),
  ])
  const connected =
    channel?.status === 'connected' && channel.encrypted_access_token ? channel : null
  const editing = flow !== null && editar === '1'

  return (
    <PageShell width="comfortable">
      <div className="space-y-3">
        <Link
          href={
            editing
              ? `/${tenantSlug}/mensajeria/flows/cumpleanos`
              : `/${tenantSlug}/mensajeria/flows`
          }
          className="inline-flex min-h-8 items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground pointer-coarse:min-h-11"
        >
          <ArrowLeft className="size-3" aria-hidden />
          {editing ? 'Volver sin cambiar nada' : 'Volver a automatizaciones'}
        </Link>
        <PageHeader
          title="Cumpleaños: avisar antes"
          description={
            flow && !editing
              ? `Un WhatsApp antes del cumpleaños, para que lo festejen en ${access.tenant.name}.`
              : flow
                ? 'Si cambiás el texto, Meta lo revisa de nuevo. Cambiar solo la hora vale en el momento.'
                : `Un WhatsApp antes del cumpleaños, para que lo festejen en ${access.tenant.name}. Les llega a los que cargaron su fecha y aceptaron promos, una vez por año.`
          }
        />
      </div>

      {flow && !editing ? (
        <BirthdayRecipeProgress
          tenantSlug={tenantSlug}
          barName={access.tenant.name}
          flow={flow}
          facts={facts}
          channel={connected}
          isOwner={access.role === 'owner'}
        />
      ) : (
        <BirthdayRecipeForm
          tenantSlug={tenantSlug}
          barName={access.tenant.name}
          branchCount={facts.branchCount}
          phone={facts.phone}
          pages={facts.pages}
          suggestedPage={facts.suggestedPage}
          connected={connected !== null}
          initial={
            flow
              ? {
                  daysBefore: flow.daysBefore,
                  sendHour: flow.sendHour,
                  body: flow.template?.message.body ?? null,
                  pageUrl: flow.template?.message.button?.url ?? null,
                  pageLabel: flow.template?.message.button?.text ?? null,
                  active: flow.active,
                }
              : null
          }
        />
      )}
    </PageShell>
  )
}
