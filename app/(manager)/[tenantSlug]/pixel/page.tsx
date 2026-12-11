import { Activity } from 'lucide-react'
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { AdmHeader, AdmPage } from '@/components/administracion/kit/adm-page'
import { EmptyTeach } from '@/components/administracion/kit/empty-teach'
import { PanelError } from '@/components/administracion/kit/panel-states'
import { StatusPill } from '@/components/administracion/kit/status-pill'
import { ViewPills } from '@/components/administracion/kit/view-pills'
import {
  RoleRequiredError,
  requireRole,
  requireTenantAccess,
  TenantNotFoundError,
} from '@/lib/tenant'
import { DEFAULT_TZ } from '@/lib/ticketing/dates'
import { getTicketingSettings } from '@/lib/ticketing/queries'
import type { TicketingSettingsView } from '@/lib/ticketing/types'
import { loadVisitReport } from '@/lib/ticketing/visit-report'
import {
  buildPixelView,
  PERIOD_PILL,
  PIXEL_PERIODS,
  type PixelView,
  parsePeriod,
  periodRange,
} from '@/lib/ticketing/visit-report-view'
import { ChannelList } from './_components/channel-list'
import { ExperienceList } from './_components/experience-list'
import { FunnelSteps } from './_components/funnel-steps'
import { MetaPixelCard } from './_components/meta-pixel-card'
import { PixelHero } from './_components/pixel-hero'

export const metadata: Metadata = { title: 'Píxel de Meta' }

// Las visitas cambian a cada minuto: nada que prerenderizar.
export const dynamic = 'force-dynamic'

/**
 * Marketing › Píxel (11/12/2026): el píxel de Meta del bar y lo que mide. Meta no le devuelve al bar lo que recibe, así que
 * la cartelera cuenta cada paso también acá (lib/ticketing/visit.ts): cuántos entran, miran una función, empiezan a comprar
 * y compran, de dónde vienen y qué miran. `?periodo=hoy|semana|mes`. Es del dueño, como Entradas.
 */
export default async function PixelPage({
  params,
  searchParams,
}: {
  params: Promise<{ tenantSlug: string }>
  searchParams: Promise<{ periodo?: string | string[] }>
}) {
  const [{ tenantSlug }, query] = await Promise.all([params, searchParams])

  let access: Awaited<ReturnType<typeof requireTenantAccess>>
  try {
    access = await requireTenantAccess(tenantSlug)
    // Lo que se vende online y cuánto vale: del dueño (la base dice lo mismo).
    requireRole(access.role, ['owner'])
  } catch (error) {
    if (error instanceof TenantNotFoundError || error instanceof RoleRequiredError) notFound()
    throw error
  }

  const tenantId = access.tenant.id
  const tz = access.tenant.timezone || DEFAULT_TZ
  const period = parsePeriod(typeof query.periodo === 'string' ? query.periodo : undefined)
  const now = new Date()
  const range = periodRange(period, now, tz)

  const [settings, report] = await Promise.all([
    getTicketingSettings(tenantId),
    loadVisitReport({ tenantId, range, tz }).then(
      (data) => ({ ok: true as const, data }),
      () => ({ ok: false as const }),
    ),
  ])
  const view: PixelView | null = report.ok
    ? buildPixelView({ ...report.data, period, range, now, tz })
    : null
  const pixel = {
    meta_pixel_id: settings.meta_pixel_id,
    meta_capi_connected_at: settings.meta_capi_connected_at,
    meta_capi_ok_at: settings.meta_capi_ok_at,
    meta_capi_error: settings.meta_capi_error,
  }
  const card = <MetaPixelCard tenantSlug={tenantSlug} pixel={pixel} />

  return (
    <AdmPage width="comfortable">
      <AdmHeader
        title="Píxel de Meta"
        description={
          <>
            Quién entra a la cartelera, quién empieza a comprar y quién compra: lo mismo que recibe
            Meta, contado acá.
            {view?.since ? ` Se mide ${view.since}.` : null}
          </>
        }
        badge={<PixelStatus settings={settings} />}
        // El período va arriba, al lado del título: una franja menos antes de los números.
        actions={
          <ViewPills
            label="Período"
            items={PIXEL_PERIODS.map((key) => ({
              key,
              label: PERIOD_PILL[key],
              href:
                key === 'semana' ? `/${tenantSlug}/pixel` : `/${tenantSlug}/pixel?periodo=${key}`,
              active: key === period,
              scroll: false,
            }))}
          />
        }
      />

      {/* Sin píxel, ponerlo es lo primero: lo de abajo se cuenta igual. */}
      {settings.meta_pixel_id ? null : card}

      {!view ? (
        <PanelError
          title="Lo que mide el píxel"
          message="No pudimos leer las visitas. Las compras y el píxel siguen andando: es solo esta pantalla. Reintentá en un momento."
        />
      ) : view.empty ? (
        <EmptyTeach
          icon={Activity}
          title="Todavía no se midió ninguna visita"
          secondary={
            <span className="text-xs text-muted-foreground">
              Para probar, abrí la cartelera en una ventana de incógnito: con tu sesión no se
              cuenta.
            </span>
          }
        >
          Desde ahora, cada vez que alguien entra a la cartelera, abre una función, empieza a
          comprar o compra, queda contado acá: cuántos, de dónde vinieron y qué miraron.
        </EmptyTeach>
      ) : (
        <>
          <PixelHero view={view} />
          <FunnelSteps steps={view.funnel} worstHint={view.worstHint} />
          <ChannelList
            rows={view.channels}
            adsTagged={view.adsTagged}
            metaUntagged={view.metaUntagged}
          />
          <ExperienceList rows={view.experiences} />
        </>
      )}

      {settings.meta_pixel_id ? card : null}
    </AdmPage>
  )
}

/** Al lado del título: si el píxel está puesto y si avisa las compras desde el servidor. */
function PixelStatus({
  settings,
}: {
  settings: Pick<
    TicketingSettingsView,
    'meta_pixel_id' | 'meta_capi_connected_at' | 'meta_capi_error'
  >
}) {
  if (!settings.meta_pixel_id) return <StatusPill tone="warn">Sin píxel</StatusPill>
  if (settings.meta_capi_connected_at && settings.meta_capi_error) {
    return <StatusPill tone="warn">Meta rechazó un aviso</StatusPill>
  }
  return (
    <StatusPill tone="ok">
      {settings.meta_capi_connected_at ? 'Píxel y servidor' : 'Píxel puesto'}
    </StatusPill>
  )
}
