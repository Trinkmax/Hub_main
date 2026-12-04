import { ArrowLeft } from 'lucide-react'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { PageHeader } from '@/components/ui/page-header'
import { visibleTemplates } from '@/lib/meta/template-visibility'
import { createClient } from '@/lib/supabase/server'
import {
  RoleRequiredError,
  requirePermission,
  requireTenantAccess,
  TenantNotFoundError,
} from '@/lib/tenant'
import { FlowGraphEditorClient } from '../_components/flow-graph-editor-client'

export const metadata = { title: 'Nueva automatización' }
export const dynamic = 'force-dynamic'

export default async function NewFlowPage({ params }: { params: Promise<{ tenantSlug: string }> }) {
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

  const supabase = await createClient()
  const [chRes, tplRes, tagsRes] = await Promise.all([
    supabase
      .from('channels')
      .select('id, type, display_name')
      .eq('tenant_id', access.tenant.id)
      .eq('status', 'connected'),
    supabase
      .from('message_templates')
      .select('id, name, language, channel_id, status, components, variable_hints')
      .eq('tenant_id', access.tenant.id)
      .eq('status', 'approved'),
    supabase.from('customer_tags').select('id, name').eq('tenant_id', access.tenant.id),
  ])

  return (
    <div className="flex h-[calc(100vh-4rem)] flex-col px-4 py-4 sm:px-6">
      <div className="mb-4 flex shrink-0 flex-col gap-3">
        <Link
          href={`/${tenantSlug}/mensajeria/flows`}
          className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="size-3" />
          Volver a automatizaciones
        </Link>
        <PageHeader
          eyebrow="Mensajería"
          title="Nueva automatización"
          description="Armá un mensaje que se manda solo. Elegí cuándo tiene que salir y qué decir."
        />
      </div>
      <FlowGraphEditorClient
        tenantSlug={tenantSlug}
        channels={chRes.data ?? []}
        templates={visibleTemplates(tplRes.data ?? [])}
        tags={tagsRes.data ?? []}
      />
    </div>
  )
}
