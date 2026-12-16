import { ArrowLeft } from 'lucide-react'
import { cookies } from 'next/headers'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { PageHeader } from '@/components/ui/page-header'
import { clampBranchFilter } from '@/lib/branches/filter'
import { getBranchScope } from '@/lib/branches/scope'
import type { BranchRef } from '@/lib/branches/types'
import { withEventExtras } from '@/lib/commissions/event-extra-queries'
import { branchHasFloors, singleBranchSegmentScope } from '@/lib/salon/branch-scope'
import { type ReservationReturnTo, reservationBackLink } from '@/lib/salon/calendar-links'
import { todayInCordoba } from '@/lib/salon/date-presets'
import { withEventPricing } from '@/lib/salon/guest-price-queries'
import { lastManagerCookieName } from '@/lib/salon/managers'
import { resolveNewReservationDefaults } from '@/lib/salon/new-reservation-defaults'
import {
  getBonusRule,
  getManagerForUser,
  getScheduledEvent,
  listCakeOptions,
  listManagers,
  listRateTiers,
  listScheduledEventsForDate,
  listScheduledTemplates,
  type ScheduledEventWithTemplate,
} from '@/lib/salon/queries'
import { sectorsOrEmpty } from '@/lib/salon/sector-queries'
import { getDaySegmentsSnapshot } from '@/lib/salon/segment-queries'
import { firstParams, newReservationParamsSchema } from '@/lib/salon/segment-schemas'
import {
  type DaySegmentsSnapshot,
  eventDisplayName,
  resolveSegmentSettings,
} from '@/lib/salon/segments'
import { SEGMENT_LABELS } from '@/lib/salon/segments-copy'
import {
  getCurrentUser,
  RoleRequiredError,
  requirePermission,
  requireTenantAccess,
  TenantNotFoundError,
} from '@/lib/tenant'
import { can } from '@/lib/tenant/permissions'
import { ReservationForm } from '../_components/reservation-form'

export const metadata = { title: 'Nueva reserva' }
export const dynamic = 'force-dynamic'

/**
 * El cupo del día para el medidor del form, de UNA sucursal (el cupo no se suma
 * entre sucursales). No puede tirar la página: sin él el form arranca con el
 * skeleton, lo vuelve a pedir y guardar sigue andando (la confirmación de
 * sobrecupo nunca bloquea). Sin sucursal (mirando «Todas») no hay cupo hasta
 * que se elija una.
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
    console.error('[reservas.nuevo.snapshot]', {
      tenantId,
      code: typeof code === 'string' ? code : undefined,
    })
    return null
  }
}

export default async function NuevaReservaPage({
  params,
  searchParams,
}: {
  params: Promise<{ tenantSlug: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const { tenantSlug } = await params
  const sp = await searchParams

  let access: Awaited<ReturnType<typeof requireTenantAccess>>
  try {
    access = await requireTenantAccess(tenantSlug)
    requirePermission(access, 'reservations')
  } catch (e) {
    if (e instanceof TenantNotFoundError) notFound()
    if (e instanceof RoleRequiredError) notFound()
    throw e
  }
  const tenantId = access.tenant.id

  // La sucursal (docs/features/sucursales.md): la que se mira, o la del evento si
  // se reserva adentro de uno. Mirando «Todas» el form pide elegirla.
  const branchScope = await getBranchScope(tenantSlug)
  const [onlyBranch] = branchScope.branches
  const viewBranch =
    branchScope.current ?? (branchScope.branches.length === 1 && onlyBranch ? onlyBranch : null)
  const branchOf = (id: string | null | undefined) =>
    id ? (branchScope.branches.find((b) => b.id === id) ?? null) : null

  // ?date, ?event (alta adentro de un evento), ?meal (servicio), ?time (hora
  // puntual), ?guest_name y ?volver. Cada param tiene su .catch: uno roto se
  // ignora y la página abre igual con sus defaults, en vez de tirar un 500 por
  // un link viejo.
  const parsed = newReservationParamsSchema.safeParse(firstParams(sp))
  const query = parsed.success ? parsed.data : {}
  // Se vuelve a la pantalla desde la que se entró: el calendario manda
  // ?volver=calendario; sin él (la lista, el operativo, ⌘K), a la lista.
  const returnTo: ReservationReturnTo = query.volver === 'calendario' ? 'calendario' : 'reservas'
  const today = todayInCordoba()
  const date0 = query.date ?? today

  const user = await getCurrentUser()

  // Último gestor usado en este dispositivo. Se lee acá (no en el cliente) para
  // que el combo llegue ya resuelto desde el server.
  const cookieStore = await cookies()
  const lastManagerId = cookieStore.get(lastManagerCookieName(tenantSlug))?.value ?? null

  const [
    managers,
    templates,
    tiers,
    bonus,
    linkedManager,
    cakeOptions,
    requestedEvent,
    eventsForDate0,
    snapshot0,
    sectorsByBranch,
  ] = await Promise.all([
    listManagers({ tenantId, onlyActive: true }),
    listScheduledTemplates({ tenantId, onlyActive: true }),
    listRateTiers({ tenantId }),
    getBonusRule({ tenantId }),
    // "El gestor sos vos": default del select de gestor = el gestor de reservas
    // vinculado a la cuenta que está cargando la reserva (si existe).
    user ? getManagerForUser({ tenantId, userId: user.id }) : Promise.resolve(null),
    // El menú de tortas viaja en el mismo round-trip: el desplegable tiene que
    // estar listo apenas se marca el cumpleaños, sin un fetch extra al tocarlo.
    listCakeOptions({ tenantId, onlyActive: true }),
    // Un evento de una sucursal que la persona no ve no se abre (queda como alta común).
    query.event
      ? getScheduledEvent({
          tenantId,
          id: query.event,
          branch: clampBranchFilter(null, branchScope),
        })
      : Promise.resolve(null),
    viewBranch
      ? listScheduledEventsForDate({ tenantId, date: date0, branch: { ids: [viewBranch.id] } })
      : Promise.resolve([]),
    snapshotOrNull(tenantId, date0, viewBranch),
    // Los sectores del plano de las sucursales sin plantas (el Cerro), con sus lugares: «Dónde se sienta» los ofrece.
    sectorsOrEmpty(tenantId, branchScope.branches),
  ])

  // Reservar adentro de un evento es reservar en SU fecha y en SU sucursal. Si
  // el link no traía ?date (o traía otra), o el evento es de otra sucursal que
  // la que se mira, se vuelven a pedir los eventos y el cupo de ese día y esa
  // sucursal. Es el camino raro: el calendario siempre manda ?date junto con ?event.
  const branch = branchOf(requestedEvent?.branch_id) ?? viewBranch
  let eventsForDate: ScheduledEventWithTemplate[] = eventsForDate0
  let snapshot = snapshot0
  if (
    requestedEvent &&
    (requestedEvent.event_date !== date0 || (branch?.id ?? null) !== (viewBranch?.id ?? null))
  ) {
    ;[eventsForDate, snapshot] = await Promise.all([
      branch
        ? listScheduledEventsForDate({
            tenantId,
            date: requestedEvent.event_date,
            branch: { ids: [branch.id] },
          })
        : Promise.resolve([]),
      snapshotOrNull(tenantId, requestedEvent.event_date, branch),
    ])
  }
  // La comisión estimada de abajo necesita saber si ese evento da extra,
  // y el precio del cine, si la película tiene descuento para quien vuelve.
  eventsForDate = await withEventPricing(tenantId, await withEventExtras(tenantId, eventsForDate))

  const resolved = resolveNewReservationDefaults({
    params: query,
    today,
    event: requestedEvent,
    settings: snapshot?.settings ?? resolveSegmentSettings([]),
  })
  // Sin plantas (una sucursal como el Cerro) la reserva de evento tampoco lleva planta.
  const defaults =
    branch && !branchHasFloors(branch) && resolved.initialValues.zone
      ? { ...resolved, initialValues: { ...resolved.initialValues, zone: null } }
      : resolved
  const { initialDate, segment } = defaults
  const targetEvent = requestedEvent && defaults.targetEventId ? requestedEvent : null
  const [, mm, dd] = initialDate.split('-')
  // Al calendario abierto en ese día y en ese servicio (desde ahí se veía cómo
  // venía el día), o a la lista parada en ese día.
  const back = reservationBackLink(tenantSlug, { returnTo, date: initialDate, segment })

  return (
    <div className="mx-auto w-full max-w-3xl space-y-6 px-4 py-8 sm:px-6 lg:px-8">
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
        title={targetEvent ? `Reserva para ${eventDisplayName(targetEvent)}` : 'Nueva reserva'}
        // Sin evento, la descripción no nombra el día ni el servicio de la URL:
        // el header se arma en el server y no se entera de lo que cambia el form,
        // así que después de tocar «Mañana» o «Cena» seguiría diciendo
        // «Merienda del jue 25/09». El día y el servicio vigentes ya se ven
        // marcados en el form. Con evento sí van: el servicio lo fija el evento.
        description={
          targetEvent
            ? `${dd}/${mm} · ${targetEvent.starts_at_local.slice(0, 5)} · ${SEGMENT_LABELS[segment]} · el evento ya queda elegido abajo`
            : 'Cargá los datos del cliente. El día, el servicio y la hora se pueden cambiar abajo.'
        }
      />
      <ReservationForm
        mode="create"
        tenantSlug={tenantSlug}
        returnTo={returnTo}
        initialDate={initialDate}
        today={today}
        initialSnapshot={snapshot}
        initialBranchId={branch?.id ?? null}
        initialValues={defaults.initialValues}
        managers={managers}
        templates={templates}
        initialEventsForDate={eventsForDate}
        sectorsByBranch={sectorsByBranch}
        cakeOptions={cakeOptions}
        canManageCakes={access.role === 'owner'}
        canManageMenus={can(
          { role: access.role, permissions: access.permissions },
          'event_formats',
        )}
        rateTiers={tiers}
        bonusPerGuestCents={bonus?.bonus_per_guest_cents ?? 0}
        linkedManagerId={linkedManager?.id ?? null}
        lastManagerId={lastManagerId}
        canManageManagers={access.role === 'owner'}
      />
    </div>
  )
}
