import { ArrowLeft } from 'lucide-react'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { BranchTag } from '@/components/branches/branch-tag'
import { ServiceAlertChips } from '@/components/reservations/service-alert-chips'
import { PageHeader } from '@/components/ui/page-header'
import { clampBranchFilter } from '@/lib/branches/filter'
import { getBranchScope } from '@/lib/branches/scope'
import type { BranchRef } from '@/lib/branches/types'
import { withEventExtras } from '@/lib/commissions/event-extra-queries'
import { resolveReservationAlerts } from '@/lib/salon/alerts'
import { singleBranchSegmentScope } from '@/lib/salon/branch-scope'
import { type ReservationReturnTo, reservationBackLink } from '@/lib/salon/calendar-links'
import { formatDayLabel, todayInCordoba } from '@/lib/salon/date-presets'
import { timeRangeLabel } from '@/lib/salon/format'
import { withEventPricing } from '@/lib/salon/guest-price-queries'
import {
  getBonusRule,
  getManagerForUser,
  getSalonReservation,
  listCakeOptions,
  listManagers,
  listRateTiers,
  listScheduledEventsForDate,
  listScheduledTemplates,
} from '@/lib/salon/queries'
import { sectorsOrEmpty } from '@/lib/salon/sector-queries'
import { getDaySegmentsSnapshot } from '@/lib/salon/segment-queries'
import { firstParams, reservationDetailParamsSchema } from '@/lib/salon/segment-schemas'
import type { DaySegmentsSnapshot } from '@/lib/salon/segments'
import {
  getCurrentUser,
  RoleRequiredError,
  requirePermission,
  requireTenantAccess,
  TenantNotFoundError,
} from '@/lib/tenant'
import { can } from '@/lib/tenant/permissions'
import {
  ReservationDetailSidebar,
  ReservationStatusBlock,
} from '../_components/reservation-detail-sidebar'
import { ReservationForm } from '../_components/reservation-form'

export const metadata = { title: 'Reserva' }
export const dynamic = 'force-dynamic'

/**
 * El cupo del día de la reserva para el medidor del form, el de SU sucursal. No
 * puede tirar la página: sin él el form lo vuelve a pedir y guardar sigue
 * andando (la confirmación de sobrecupo nunca bloquea).
 */
async function snapshotOrNull(
  tenantId: string,
  date: string,
  branch: BranchRef | null,
): Promise<DaySegmentsSnapshot | null> {
  if (!branch) return null
  try {
    return await getDaySegmentsSnapshot({ tenantId, date, scope: singleBranchSegmentScope(branch) })
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code
    console.error('[reservas.detalle.snapshot]', {
      tenantId,
      code: typeof code === 'string' ? code : undefined,
    })
    return null
  }
}

export default async function ReservaDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ tenantSlug: string; id: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const [{ tenantSlug, id }, sp] = await Promise.all([params, searchParams])
  // ?volver=calendario si se entró desde el calendario; si no (la lista, el
  // operativo, las comisiones), se vuelve a la lista. Un valor roto se ignora.
  const parsedParams = reservationDetailParamsSchema.safeParse(firstParams(sp))
  const returnTo: ReservationReturnTo =
    parsedParams.success && parsedParams.data.volver === 'calendario' ? 'calendario' : 'reservas'

  let access: Awaited<ReturnType<typeof requireTenantAccess>>
  try {
    access = await requireTenantAccess(tenantSlug)
    requirePermission(access, 'reservations')
  } catch (e) {
    if (e instanceof TenantNotFoundError) notFound()
    if (e instanceof RoleRequiredError) notFound()
    throw e
  }

  const user = await getCurrentUser()

  // La reserva se abre si es de una sucursal que la persona ve (no hace falta
  // estar mirándola: un link del Cerro se abre igual mirando Alta Córdoba).
  const branchScope = await getBranchScope(tenantSlug)
  const branchOf = (branchId: string) => branchScope.branches.find((b) => b.id === branchId) ?? null

  // La reserva se pide en paralelo con los catálogos (no dependen de ella);
  // solo los eventos y el cupo del día se encadenan a su fecha (y su sucursal).
  // Antes eran 2 hops secuenciales (reserva → todo lo demás); ahora el camino
  // crítico es reserva → eventos/cupo y el resto viaja junto.
  const reservationPromise = getSalonReservation({
    tenantId: access.tenant.id,
    id,
    branch: clampBranchFilter(null, branchScope),
  })
  const [
    reservation,
    managers,
    templates,
    eventsForDate,
    snapshot,
    tiers,
    bonus,
    linkedManager,
    cakeOptions,
    sectorsByBranch,
  ] = await Promise.all([
    reservationPromise,
    listManagers({ tenantId: access.tenant.id, onlyActive: true }),
    listScheduledTemplates({ tenantId: access.tenant.id, onlyActive: true }),
    reservationPromise.then((r) =>
      r
        ? listScheduledEventsForDate({
            tenantId: access.tenant.id,
            date: r.reservation_date,
            branch: { ids: [r.branch_id] },
          })
            .then((events) => withEventExtras(access.tenant.id, events))
            .then((events) => withEventPricing(access.tenant.id, events))
        : [],
    ),
    reservationPromise.then((r) =>
      r ? snapshotOrNull(access.tenant.id, r.reservation_date, branchOf(r.branch_id)) : null,
    ),
    listRateTiers({ tenantId: access.tenant.id }),
    getBonusRule({ tenantId: access.tenant.id }),
    // Solo para marcar "Vos" en el combo de gestores; en edit el default lo
    // manda la reserva guardada.
    user
      ? getManagerForUser({ tenantId: access.tenant.id, userId: user.id })
      : Promise.resolve(null),
    // El catálogo COMPLETO (no solo las activas): si esta reserva eligió una
    // torta que después se dio de baja, tiene que seguir viéndose elegida en
    // vez de aparecer en blanco como si nadie hubiera decidido nada.
    listCakeOptions({ tenantId: access.tenant.id }),
    // Los sectores del plano de las sucursales sin plantas (el Cerro): la ficha deja cambiar el sector.
    sectorsOrEmpty(access.tenant.id, branchScope.branches),
  ])
  if (!reservation) notFound()

  // Vuelve a la pantalla de origen abierta en el día DE ESTA reserva (y, en el
  // calendario, con su fila resaltada), no a hoy: si no, salir del detalle de
  // una reserva del 31/07 devolvía una pantalla donde no estaba.
  const back = reservationBackLink(tenantSlug, {
    returnTo,
    date: reservation.reservation_date,
    focusId: id,
  })

  return (
    <div className="mx-auto w-full max-w-6xl space-y-6 px-4 py-8 sm:px-6 lg:px-8">
      <PageHeader
        eyebrow={
          <Link
            href={back.href}
            className="inline-flex items-center gap-1.5 text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="size-3.5" />
            {back.label}
          </Link>
        }
        title={
          <span className="inline-flex flex-wrap items-center gap-2">
            {reservation.guest_name}
            {/* Con más de una sucursal, siempre: es la ficha de UNA reserva. */}
            <BranchTag branchId={reservation.branch_id} when="always" />
          </span>
        }
        description={`${formatDayLabel(reservation.reservation_date)} · ${timeRangeLabel(reservation.reservation_time_local, reservation.reservation_end_time_local)} · ${reservation.estimated_guests} personas`}
      />

      {/* Avisos arriba del fold: es la pantalla donde el encargado confirma la
          reserva por teléfono, y no puede tener que bajar para enterarse. */}
      {(() => {
        const alerts = resolveReservationAlerts(
          reservation.service_alerts,
          reservation.customer?.service_alerts,
        )
        if (alerts.length === 0 && !(reservation.highlight_comment && reservation.comments)) {
          return null
        }
        return (
          <div className="space-y-2">
            <ServiceAlertChips alerts={alerts} />
            {reservation.highlight_comment && reservation.comments ? (
              <p className="rounded-lg border border-warning/50 bg-warning/10 px-3 py-2 text-sm leading-snug text-foreground">
                {reservation.comments}
              </p>
            ) : null}
          </div>
        )
      })()}

      {/* En el celular: el estado, el formulario y después lo demás. En la compu el formulario va a
          la izquierda (ocupa las dos filas) y el estado arriba de la columna derecha, como siempre. */}
      <div className="grid gap-6 lg:grid-cols-[1fr_320px] lg:grid-rows-[auto_1fr] lg:gap-y-4">
        <ReservationStatusBlock
          tenantSlug={tenantSlug}
          reservation={reservation}
          className="lg:col-start-2 lg:row-start-1"
        />
        <div className="min-w-0 lg:col-start-1 lg:row-span-2 lg:row-start-1">
          <ReservationForm
            mode="edit"
            tenantSlug={tenantSlug}
            returnTo={returnTo}
            initialDate={reservation.reservation_date}
            today={todayInCordoba()}
            initialSnapshot={snapshot}
            initialBranchId={reservation.branch_id}
            reservationStatus={reservation.status}
            managers={managers}
            templates={templates}
            initialEventsForDate={eventsForDate}
            sectorsByBranch={sectorsByBranch}
            cakeOptions={cakeOptions.filter(
              (c) => c.active || c.id === reservation?.cake_option_id,
            )}
            canManageCakes={access.role === 'owner'}
            // Lo que ya eligió del menú de su evento (Navidad, Año Nuevo), y si puede armar ese menú.
            initialMenuChoices={reservation.menu_choices ?? null}
            canManageMenus={can(
              { role: access.role, permissions: access.permissions },
              'event_formats',
            )}
            rateTiers={tiers}
            bonusPerGuestCents={bonus?.bonus_per_guest_cents ?? 0}
            linkedManagerId={linkedManager?.id ?? null}
            canManageManagers={access.role === 'owner'}
            reservationId={reservation.id}
            customerServiceAlerts={reservation.customer?.service_alerts ?? []}
            initialValues={{
              customer_id: reservation.customer_id ?? undefined,
              guest_name: reservation.guest_name,
              guest_phone: reservation.guest_phone ?? undefined,
              guest_email: reservation.guest_email ?? undefined,
              guest_instagram: reservation.guest_instagram ?? '',
              kind: reservation.kind,
              meal_type: reservation.meal_type,
              reservation_date: reservation.reservation_date,
              reservation_time_local: reservation.reservation_time_local,
              reservation_end_time_local: reservation.reservation_end_time_local?.slice(0, 5) ?? '',
              zone: reservation.zone,
              area_id: reservation.area_id ?? null,
              scheduled_event_id: reservation.scheduled_event_id ?? undefined,
              estimated_guests: reservation.estimated_guests,
              cake_count: reservation.cake_count,
              cake_option_id: reservation.cake_option_id,
              champagne_count: reservation.champagne_count,
              deposit_cents: reservation.deposit_cents,
              // Sin medio anotado no viaja nada: guardar otra cosa no toca la columna.
              deposit_method: reservation.deposit_method ?? undefined,
              // El precio pactado del cine (null = el de siempre).
              guest_price_cents: reservation.guest_price_cents ?? null,
              origin: reservation.origin,
              primary_manager_id: reservation.primary_manager_id,
              assistant_manager_id: reservation.assistant_manager_id ?? undefined,
              comments: reservation.comments ?? undefined,
              actual_guests: reservation.actual_guests,
              service_alerts: reservation.service_alerts,
              highlight_comment: reservation.highlight_comment,
            }}
          />
        </div>
        <ReservationDetailSidebar
          reservation={reservation}
          className="lg:col-start-2 lg:row-start-2"
        />
      </div>
    </div>
  )
}
