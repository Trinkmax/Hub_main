import { ArrowLeft, CalendarPlus } from 'lucide-react'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { z } from 'zod'
import { BranchTag } from '@/components/branches/branch-tag'
import { Button } from '@/components/ui/button'
import { PageHeader } from '@/components/ui/page-header'
import { clampBranchFilter } from '@/lib/branches/filter'
import { getBranchScope } from '@/lib/branches/scope'
import { calendarHref, newReservationHref } from '@/lib/salon/calendar-links'
import { kitchenTotals, menuHasChoices, parseEventMenu } from '@/lib/salon/event-menu'
import {
  getScheduledEvent,
  listSalonReservations,
  listScheduledTemplates,
} from '@/lib/salon/queries'
import {
  RoleRequiredError,
  requirePermission,
  requireTenantAccess,
  TenantNotFoundError,
} from '@/lib/tenant'
import { can } from '@/lib/tenant/permissions'
import { EventMenuEditButton } from '../_components/event-menu-edit-button'
import { EventMenuSection } from '../_components/event-menu-section'
import { EventReservationsList } from '../_components/event-reservations-list'
import { ScheduledEventForm } from '../_components/scheduled-event-form'

export const metadata = { title: 'Evento programado' }
export const dynamic = 'force-dynamic'

export default async function ScheduledEventPage({
  params,
}: {
  params: Promise<{ tenantSlug: string; id: string }>
}) {
  const { tenantSlug, id } = await params

  let access: Awaited<ReturnType<typeof requireTenantAccess>>
  try {
    access = await requireTenantAccess(tenantSlug)
    requirePermission(access, 'reservations')
  } catch (e) {
    if (e instanceof TenantNotFoundError) notFound()
    if (e instanceof RoleRequiredError) notFound()
    throw e
  }

  // Un id que no es UUID no puede tumbar la página: getScheduledEvent
  // devuelve null ante error, pero listSalonReservations hace throw, y ahora
  // corren en paralelo (antes el 404 del evento cortaba antes).
  if (!z.string().uuid().safeParse(id).success) notFound()

  // Una fecha de una sucursal que la persona no ve no se abre (no hace falta
  // estar mirándola: un link del Cerro se abre igual mirando Alta Córdoba).
  const allowed = clampBranchFilter(null, await getBranchScope(tenantSlug))

  // Las reservas se filtran por `scheduled_event_id` directo en la query (antes
  // traía todo el día y filtraba en memoria), así no dependen de la fecha del
  // evento y los tres fetches salen en un solo round-trip en vez de dos.
  const [event, templates, { rows: reservations }] = await Promise.all([
    getScheduledEvent({ tenantId: access.tenant.id, id, branch: allowed }),
    listScheduledTemplates({ tenantId: access.tenant.id, onlyActive: true }),
    listSalonReservations({
      tenantId: access.tenant.id,
      branch: allowed,
      scheduledEventId: id,
      pageSize: 200,
    }),
  ])
  if (!event) notFound()

  const eventReservations = reservations.filter((r) => r.scheduled_event_id === event.id)
  // El menú a elegir de su formato (Navidad, Año Nuevo): lo que hay que preparar, sumando lo que eligió cada reserva.
  const menu = parseEventMenu(event.template?.menu ?? null)
  const hasMenu = menuHasChoices(menu)
  const canEditMenu =
    Boolean(event.template) &&
    can({ role: access.role, permissions: access.permissions }, 'event_formats')
  const totalGuests = eventReservations
    .filter((r) => r.status !== 'cancelled' && r.status !== 'no_show')
    .reduce((acc, r) => acc + (r.actual_guests ?? r.estimated_guests), 0)

  return (
    <div className="mx-auto w-full max-w-3xl space-y-6 px-4 py-8 sm:px-6 lg:px-8">
      <PageHeader
        eyebrow={
          // Vuelve al mes del evento con su día abierto (antes caía en el mes
          // de hoy y había que volver a buscar la fecha).
          <Link
            href={calendarHref(tenantSlug, { day: event.event_date })}
            className="inline-flex items-center gap-1.5 text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="size-3.5" />
            Volver al calendario
          </Link>
        }
        title={
          <span className="inline-flex flex-wrap items-center gap-2">
            {event.name_override ?? event.template?.name ?? 'Evento'}
            {/* Con más de una sucursal, siempre: es la ficha de UNA fecha. */}
            <BranchTag branchId={event.branch_id} when="always" />
          </span>
        }
        description={`${event.event_date} · ${event.starts_at_local.slice(0, 5)} · ${totalGuests}/${event.capacity} personas reservadas`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {/* Sin menú todavía: el atajo para armarlo (quien edita formatos). Con menú, se edita desde su bloque. */}
            {canEditMenu && !hasMenu && event.template ? (
              <EventMenuEditButton
                tenantSlug={tenantSlug}
                templateId={event.template.id}
                templateName={event.template.name}
                menu={null}
                label="Armar menú a elegir"
                variant="ghost"
              />
            ) : null}
            {/* Reservar desde el evento: llega al form con el evento, la fecha y
                la hora ya elegidos (antes había que volver a buscarlo en un combo).
                El evento es parte del calendario: al guardar se vuelve al día. */}
            <Button asChild className="gap-2">
              <Link
                href={newReservationHref(tenantSlug, {
                  date: event.event_date,
                  eventId: event.id,
                  from: 'calendario',
                })}
              >
                <CalendarPlus className="size-4" />
                Nueva reserva
              </Link>
            </Button>
          </div>
        }
      />

      {hasMenu && menu && event.template ? (
        <EventMenuSection
          tenantSlug={tenantSlug}
          eventId={event.id}
          templateId={event.template.id}
          templateName={event.template.name}
          menu={menu}
          totals={kitchenTotals(menu, eventReservations)}
          canEdit={canEditMenu}
        />
      ) : null}

      <ScheduledEventForm
        tenantSlug={tenantSlug}
        mode="edit"
        templates={templates}
        initialValues={{
          id: event.id,
          branch_id: event.branch_id,
          template_id: event.template_id,
          name_override: event.name_override ?? undefined,
          event_date: event.event_date,
          starts_at_local: event.starts_at_local.slice(0, 5),
          ends_at_local: event.ends_at_local?.slice(0, 5),
          capacity: event.capacity,
          meal_type: event.meal_type,
          full_bonus_active: event.full_bonus_active,
          attendance_points: event.attendance_points,
          notes: event.notes ?? undefined,
          private_group: event.private_group,
        }}
      />

      <section className="rounded-xl border bg-card/60 p-4">
        <h2 className="mb-3 font-serif text-lg font-semibold">
          Reservas asociadas ({eventReservations.length})
        </h2>
        <EventReservationsList tenantSlug={tenantSlug} reservations={eventReservations} />
      </section>
    </div>
  )
}
