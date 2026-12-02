import { ArrowLeft } from 'lucide-react'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { PageHeader } from '@/components/ui/page-header'
import { audiencesReachToday } from '@/lib/audiences/reach'
import { visibleTemplates } from '@/lib/meta/template-visibility'
import { listScheduledEventsForDateRange } from '@/lib/salon/queries'
import { createClient } from '@/lib/supabase/server'
import {
  RoleRequiredError,
  requirePermission,
  requireTenantAccess,
  TenantNotFoundError,
} from '@/lib/tenant'
import { BroadcastForm } from '../_components/broadcast-form'

const TZ = 'America/Argentina/Cordoba'

function ymdInTz(d: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d)
}

export const metadata = { title: 'Nueva difusión' }
export const dynamic = 'force-dynamic'

export default async function NuevaDifusionPage({
  params,
  searchParams,
}: {
  params: Promise<{ tenantSlug: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const { tenantSlug } = await params
  const sp = await searchParams
  const prefillName = typeof sp.prefillName === 'string' ? sp.prefillName.slice(0, 80) : ''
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
  const now = new Date()
  const fromYmd = ymdInTz(now)
  const toYmd = ymdInTz(new Date(now.getTime() + 90 * 24 * 60 * 60 * 1000))
  const [channelsRes, templatesRes, audiencesRes, scheduled] = await Promise.all([
    supabase
      .from('channels')
      .select('id, type, display_name, status')
      .eq('tenant_id', access.tenant.id)
      .eq('status', 'connected'),
    supabase
      .from('message_templates')
      .select('id, name, language, channel_id, status, components, variable_hints')
      .eq('tenant_id', access.tenant.id)
      .eq('status', 'approved')
      .order('name'),
    supabase
      .from('audiences')
      .select('id, name, customer_count_cached, filters')
      .eq('tenant_id', access.tenant.id)
      .order('updated_at', { ascending: false }),
    listScheduledEventsForDateRange({ tenantId: access.tenant.id, from: fromYmd, to: toYmd }),
  ])

  // Cuántos son hoy y a cuántos les llega: el conteo guardado puede ser de hace meses.
  const audienceRows = audiencesRes.data ?? []
  const live = await audiencesReachToday(access.tenant.id, audienceRows)
  const audiences = audienceRows.map((a) => {
    const today = live.get(a.id)
    return {
      id: a.id,
      name: a.name,
      total: today?.total ?? a.customer_count_cached,
      reach: today?.reach ?? null,
    }
  })

  // Próximos eventos del calendario para el dropdown "anunciar un evento".
  const events = scheduled.map((e) => ({
    id: e.id,
    name: e.name_override ?? e.template?.name ?? 'Evento',
    date: e.event_date,
    time: e.starts_at_local.slice(0, 5),
  }))

  return (
    <div className="mx-auto w-full max-w-3xl space-y-6 px-4 py-8 sm:px-6 lg:px-8">
      <Link
        href={`/${tenantSlug}/mensajeria/difusiones`}
        className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-3" />
        Volver a difusiones
      </Link>
      <PageHeader
        eyebrow="Mensajería"
        title="Nueva difusión"
        description="Elegís el mensaje, a quién se lo mandás y cuándo. Antes de que salga, ves un resumen para confirmar."
      />
      <BroadcastForm
        tenantSlug={tenantSlug}
        channels={channelsRes.data ?? []}
        templates={visibleTemplates(templatesRes.data ?? [])}
        audiences={audiences}
        events={events}
        initialName={prefillName}
      />
    </div>
  )
}
