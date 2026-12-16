import { notFound, redirect } from 'next/navigation'
import { clampBranchFilter } from '@/lib/branches/filter'
import { getBranchScope } from '@/lib/branches/scope'
import { editEventHref } from '@/lib/salon/calendar-links'
import { formatDayLabel } from '@/lib/salon/date-presets'
import {
  kitchenTotals,
  menuHasChoices,
  parseEventMenu,
  parseMenuChoices,
  readReservationMenu,
} from '@/lib/salon/event-menu'
import { getScheduledEvent, listSalonReservations } from '@/lib/salon/queries'
import {
  RoleRequiredError,
  requirePermission,
  requireTenantAccess,
  TenantNotFoundError,
  UnauthenticatedError,
} from '@/lib/tenant'
import { PrintActions } from '../../../factura/[tenantSlug]/[documentId]/_components/print-actions'

export const metadata = { title: 'Menú de la noche · para la cocina' }
export const dynamic = 'force-dynamic'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** A4 con márgenes de 12 mm: lo que sale al imprimir o al guardar como PDF. */
const PRINT_CSS =
  '@page { size: A4; margin: 12mm; } @media print { html, body { background: #fff !important; } }'

/**
 * La hoja de la cocina para una noche con menú a elegir (Navidad, Año Nuevo): arriba el total de cada plato, abajo mesa
 * por mesa (hora, a nombre de quién, cuántos, la mesa si ya la tienen y qué come cada uno). La abre cualquiera que carga
 * reservas, desde «Lo que hay que preparar» en la ficha del evento. Blanco y negro: sale igual en cualquier impresora.
 */
export default async function PrintEventMenuPage({
  params,
}: {
  params: Promise<{ tenantSlug: string; eventId: string }>
}) {
  const { tenantSlug, eventId } = await params
  if (!UUID_RE.test(eventId)) notFound()

  let access: Awaited<ReturnType<typeof requireTenantAccess>>
  try {
    access = await requireTenantAccess(tenantSlug)
    requirePermission(access, 'reservations')
  } catch (error) {
    if (error instanceof UnauthenticatedError) {
      redirect(
        `/login?reason=session&redirectTo=${encodeURIComponent(`/print/menu-evento/${tenantSlug}/${eventId}`)}`,
      )
    }
    if (error instanceof TenantNotFoundError || error instanceof RoleRequiredError) notFound()
    throw error
  }

  const scope = await getBranchScope(tenantSlug)
  const allowed = clampBranchFilter(null, scope)
  const [event, { rows }] = await Promise.all([
    getScheduledEvent({ tenantId: access.tenant.id, id: eventId, branch: allowed }),
    listSalonReservations({
      tenantId: access.tenant.id,
      branch: allowed,
      scheduledEventId: eventId,
      pageSize: 200,
    }),
  ])
  if (!event) notFound()
  const menu = parseEventMenu(event.template?.menu ?? null)
  if (!menuHasChoices(menu)) notFound()

  const reservations = rows.filter((r) => r.scheduled_event_id === event.id)
  const totals = kitchenTotals(menu, reservations)
  const lines = reservations
    .filter((r) => r.status !== 'cancelled' && r.status !== 'no_show')
    .sort(
      (a, b) =>
        a.reservation_time_local.localeCompare(b.reservation_time_local) ||
        a.guest_name.localeCompare(b.guest_name, 'es-AR'),
    )
    .map((r) => ({
      id: r.id,
      time: r.reservation_time_local.slice(0, 5),
      name: r.guest_name,
      guests: r.estimated_guests,
      table: r.table_label,
      reading: readReservationMenu({
        menu,
        picks: parseMenuChoices(r.menu_choices),
        guests: r.estimated_guests,
      }),
    }))
  const branchName = scope.branches.find((b) => b.id === event.branch_id)?.name ?? null
  const eventName = event.name_override ?? event.template?.name ?? 'Evento'
  const printedAt = new Intl.DateTimeFormat('es-AR', {
    timeZone: 'America/Argentina/Cordoba',
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date())

  return (
    <main className="min-h-screen bg-white text-black">
      <style>{PRINT_CSS}</style>
      <div className="mx-auto max-w-[190mm] space-y-5 px-4 py-6 print:max-w-none print:p-0">
        <PrintActions
          backHref={`${editEventHref(tenantSlug, event.id)}#menu`}
          backLabel="Volver al evento"
        />

        <header className="flex flex-wrap items-end justify-between gap-2 border-b-2 border-black pb-2">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-neutral-600">
              {access.tenant.name}
              {branchName ? ` · ${branchName}` : ''} · para la cocina
            </p>
            <h1 className="font-serif text-2xl font-semibold leading-tight">{eventName}</h1>
            <p className="text-sm text-neutral-700">
              {formatDayLabel(event.event_date)} · {event.starts_at_local.slice(0, 5)} hs
            </p>
          </div>
          <p className="text-right text-sm">
            <span className="font-serif text-3xl font-semibold tabular-nums">{totals.people}</span>{' '}
            {totals.people === 1 ? 'persona' : 'personas'}
            <br />
            <span className="text-neutral-600">
              {totals.reservations} {totals.reservations === 1 ? 'reserva' : 'reservas'}
            </span>
          </p>
        </header>

        <section className="grid grid-cols-2 gap-4 break-inside-avoid">
          {totals.courses.map((course) => (
            <div key={course.id} className="rounded border border-black p-3">
              <h2 className="text-[11px] font-bold uppercase tracking-[0.16em]">{course.name}</h2>
              <table className="mt-1 w-full text-sm">
                <tbody>
                  {course.dishes.map((dish) => (
                    <tr key={dish.id} className="border-b border-neutral-300 last:border-0">
                      <td className="py-1 pr-2">
                        <span className="mr-1.5 font-mono text-[11px] text-neutral-500">
                          {dish.index + 1}
                        </span>
                        {dish.name}
                      </td>
                      <td className="py-1 text-right font-serif text-xl font-semibold tabular-nums">
                        {dish.qty}
                      </td>
                    </tr>
                  ))}
                  {course.missing > 0 ? (
                    <tr>
                      <td className="py-1 pr-2 italic text-neutral-600">Sin elegir todavía</td>
                      <td className="py-1 text-right font-serif text-xl font-semibold tabular-nums text-neutral-600">
                        {course.missing}
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          ))}
        </section>

        {totals.included.length > 0 ? (
          <p className="text-sm">
            <span className="font-bold uppercase tracking-[0.12em]">Para todos:</span>{' '}
            {totals.included
              .map((i) => `${i.name}${i.detail ? ` (${i.detail})` : ''} × ${i.qty}`)
              .join(' · ')}
          </p>
        ) : null}

        <section>
          <h2 className="mb-1 text-[11px] font-bold uppercase tracking-[0.16em]">Mesa por mesa</h2>
          <table className="w-full border-collapse text-[12px] leading-snug">
            <thead>
              <tr className="border-b-2 border-black text-left">
                <th className="py-1 pr-2 font-semibold">Hora</th>
                <th className="py-1 pr-2 font-semibold">Reserva</th>
                <th className="py-1 pr-2 text-right font-semibold">Pers.</th>
                <th className="py-1 pr-2 font-semibold">Mesa</th>
                {menu.courses.map((c) => (
                  <th key={c.id} className="py-1 pr-2 font-semibold">
                    {c.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {lines.map((line) => (
                <tr
                  key={line.id}
                  className="break-inside-avoid border-b border-neutral-300 align-top"
                >
                  <td className="py-1 pr-2 font-mono tabular-nums">{line.time}</td>
                  <td className="py-1 pr-2 font-medium">{line.name}</td>
                  <td className="py-1 pr-2 text-right font-mono tabular-nums">{line.guests}</td>
                  <td className="py-1 pr-2">{line.table ?? '—'}</td>
                  {menu.courses.map((c) => {
                    const read = line.reading.courses.find((x) => x.id === c.id)
                    return (
                      <td key={c.id} className="py-1 pr-2">
                        {read && read.dishes.length > 0
                          ? read.dishes.map((d) => `${d.qty} ${d.name}`).join(', ')
                          : null}
                        {read && read.missing > 0 ? (
                          <span className="italic text-neutral-600">
                            {read.dishes.length > 0 ? ` · faltan ${read.missing}` : 'sin elegir'}
                          </span>
                        ) : null}
                        {read && read.extra > 0 ? (
                          <span className="font-semibold"> · sobran {read.extra}</span>
                        ) : null}
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          {lines.length === 0 ? (
            <p className="py-3 text-sm text-neutral-600">Todavía no hay reservas.</p>
          ) : null}
        </section>

        <p className="text-[10px] text-neutral-500">Impreso el {printedAt}.</p>
      </div>
    </main>
  )
}
