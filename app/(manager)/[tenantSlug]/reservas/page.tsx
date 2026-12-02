import {
  Cake,
  CalendarCheck,
  CalendarPlus,
  Download,
  MonitorSmartphone,
  PartyPopper,
} from 'lucide-react'
import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { z } from 'zod'
import { DayHighlights } from '@/components/reservations/day-highlights'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { PageHeader } from '@/components/ui/page-header'
import { PageShell } from '@/components/ui/page-shell'
import { type BranchFilter, branchFilterOf, clampBranchFilter } from '@/lib/branches/filter'
import { getBranchScope } from '@/lib/branches/scope'
import type { BranchRef } from '@/lib/branches/types'
import {
  type SegmentBranchScope,
  segmentScopeFromFilter,
  singleBranchSegmentScope,
} from '@/lib/salon/branch-scope'
import {
  editReservationHref,
  newReservationHref,
  reservasExportHref,
  reservasListHref,
} from '@/lib/salon/calendar-links'
import {
  detectPreset,
  formatDayLabel,
  thisMonth,
  thisWeek,
  todayInCordoba,
} from '@/lib/salon/date-presets'
import { activeDaySegments, counterDayLabel, eventUsedById } from '@/lib/salon/day-counter'
import { buildDayHighlights } from '@/lib/salon/day-highlights'
import { partySizeBucketSchema, tallyPartySizes, totalPartySizes } from '@/lib/salon/party-size'
import {
  getRangeReservationTotals,
  getSalonReservation,
  listDayCelebrations,
  listDayServiceRows,
  listManagers,
  listPartySizeRows,
  listSalonReservations,
  PageOutOfRangeError,
} from '@/lib/salon/queries'
import { mealTypeEnum, salonStatusEnum, salonZoneEnum } from '@/lib/salon/schemas'
import { sectorsOrEmpty } from '@/lib/salon/sector-queries'
import { parseSectorParam, sectorParamOf } from '@/lib/salon/sectors'
import { getDaySegmentsSnapshot } from '@/lib/salon/segment-queries'
import { isoDaySchema } from '@/lib/salon/segment-schemas'
import { computeDaySegments, type DaySegments, type SegmentEventInput } from '@/lib/salon/segments'
import { groupByService } from '@/lib/salon/services'
import {
  RESERVATION_EXPORT_ROLES,
  RESERVATION_OPERATOR_ROLES,
  RESERVATION_STAFF_ROLES,
  RoleRequiredError,
  requireRole,
  requireTenantAccess,
  TenantNotFoundError,
} from '@/lib/tenant'
import { CancelledSection } from './_components/cancelled-section'
import { DayNavigator } from './_components/day-navigator'
import { PartySizeFilter } from './_components/party-size-filter'
import { ReservationRangeChips } from './_components/range-chips'
import { ReservasTourButton } from './_components/reservas-tour'
import { ReservationsFilters } from './_components/reservations-filters'
import { ReservationsTable } from './_components/reservations-table'
import { RollCallDialog } from './_components/roll-call-dialog'
import { ServiceChips } from './_components/service-chips'

export const metadata = { title: 'Reservas' }
export const dynamic = 'force-dynamic'

// La lista de reservas: día (default), semana, mes o rango, con buscador,
// filtros, «Pasar lista», exportar y «Nueva reserva». Volvió al menú el
// 22/09/2026, un día después de haberse ocultado detrás del calendario: la
// anfitriona trabaja con la lista. Se reserva desde los dos lados y al guardar
// se vuelve a la pantalla de origen (ver lib/salon/calendar-links.ts).

// Un día entero en una sola página: la agenda se lee cortada por SERVICIO
// (Desayuno / Almuerzo / Merienda / Cena) y un servicio partido entre la página
// 1 y la 2 rompe justo lo que el corte vino a arreglar — el encabezado diría
// "Cena · 62 cubiertos" arriba de 9 filas. El día más cargado del HUB tiene 33
// reservas; 200 deja margen de sobra sin traer una página gigante.
const PAGE_SIZE_DAY = 200
// Un mes entero no entra en 25 filas: paginar cada 25 arruina justo la vista
// que el dueño pidió ("ver todas las reservas juntas en orden de fechas").
const PAGE_SIZE_RANGE = 100
// El bloque de canceladas se abre a mano y es de consulta: con 30 alcanza para
// cualquier día y para casi cualquier mes. Si hay más, se dicen y se ofrece el
// filtro por estado en vez de paginar un bloque que casi nadie abre.
const CANCELLED_PREVIEW_SIZE = 30

/**
 * El día por servicio para el contador y los hitos, con el cupo de cada sucursal
 * (el cupo nunca se suma entre sucursales). Mirando una sucursal, una cuenta;
 * mirando «Todas», una por sucursal, cada una contra su cupo.
 */
async function loadDaySegments(opts: {
  tenantId: string
  date: string
  segmentScope: SegmentBranchScope
  branches: ReadonlyArray<BranchRef>
}): Promise<{
  /** En «Todas», cada evento lleva su sucursal: es la etiqueta de los hitos del día. */
  events: Array<SegmentEventInput & { branch_id?: string }>
  days: Array<{ branchId: string | null; day: DaySegments }>
}> {
  const compute = (snapshot: Awaited<ReturnType<typeof getDaySegmentsSnapshot>>) =>
    computeDaySegments({
      date: opts.date,
      reservations: snapshot.reservations,
      events: snapshot.events,
      caps: snapshot.caps,
    })
  if (opts.segmentScope.capacity || opts.branches.length <= 1) {
    const snapshot = await getDaySegmentsSnapshot({
      tenantId: opts.tenantId,
      date: opts.date,
      scope: opts.segmentScope,
    })
    return { events: snapshot.events, days: [{ branchId: null, day: compute(snapshot) }] }
  }
  const snapshots = await Promise.all(
    opts.branches.map((branch) =>
      getDaySegmentsSnapshot({
        tenantId: opts.tenantId,
        date: opts.date,
        scope: singleBranchSegmentScope(branch),
      }).then((snapshot) => ({ branchId: branch.id, snapshot })),
    ),
  )
  return {
    events: snapshots.flatMap((s) =>
      s.snapshot.events.map((event) => ({ ...event, branch_id: s.branchId })),
    ),
    days: snapshots.map((s) => ({ branchId: s.branchId, day: compute(s.snapshot) })),
  }
}

export default async function ReservasPage({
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
    requireRole(access.role, RESERVATION_STAFF_ROLES)
  } catch (error) {
    if (error instanceof TenantNotFoundError) notFound()
    if (error instanceof RoleRequiredError) notFound()
    throw error
  }

  // La sucursal que se mira (docs/features/sucursales.md): cada lectura de la
  // pantalla va con el mismo filtro; la reserva recién creada se busca en todas
  // las que la persona ve (puede haberse cargado en otra).
  const branchScope = await getBranchScope(tenantSlug)
  const branch: BranchFilter = branchFilterOf(branchScope)
  const segmentScope = segmentScopeFromFilter(branch, branchScope.branches)

  const q = typeof sp.q === 'string' ? sp.q : undefined
  const status =
    typeof sp.status === 'string' && salonStatusEnum.safeParse(sp.status).success
      ? salonStatusEnum.parse(sp.status)
      : undefined
  const zone =
    typeof sp.zone === 'string' && salonZoneEnum.safeParse(sp.zone).success
      ? salonZoneEnum.parse(sp.zone)
      : undefined
  // El sector del plano (`?sector=<id>` o `?sector=sin`): solo tiene sentido mirando una sucursal sin plantas (el
  // Cerro). Las sucursales con plantas filtran por zona.
  const sectorBranch =
    segmentScope.capacity && segmentScope.floors === null ? segmentScope.capacity : null
  const area = sectorBranch ? parseSectorParam(sp.sector) : undefined
  // Un uuid y nada más: el id va adentro de un `or()` de PostgREST.
  const managerId =
    typeof sp.manager === 'string' && z.uuid().safeParse(sp.manager).success
      ? sp.manager
      : undefined
  // Filtro por servicio. Va en `?servicio=` (no `?meal=`) porque es lo que el
  // dueño ve escrito en la URL cuando comparte un link con un socio.
  const mealType =
    typeof sp.servicio === 'string' && mealTypeEnum.safeParse(sp.servicio).success
      ? mealTypeEnum.parse(sp.servicio)
      : undefined
  // Filtro por TAMAÑO DE MESA (`?mesa=4`, `?mesa=7mas`). Lo pidieron los
  // encargados: "cuántas mesas de 5 hay, cuántas de 4, cuántas de 3". Va en
  // castellano en la URL por lo mismo que `?servicio=`: se comparte por
  // WhatsApp entre los socios.
  const mesaParam = partySizeBucketSchema.safeParse(sp.mesa)
  const partySize = mesaParam.success ? mesaParam.data : undefined

  // Modo rango (chips "Esta semana" / "Este mes" / rango libre) vs modo día
  // (default). El rango tiene prioridad. Una fecha rota (tipeada a mano, un
  // link viejo) se ignora: el día cae en hoy en vez de tirar la página.
  const isoDayOrUndefined = (value: unknown) =>
    typeof value === 'string' && isoDaySchema.safeParse(value).success ? value : undefined
  const fromParam = isoDayOrUndefined(sp.from)
  const toParam = isoDayOrUndefined(sp.to)
  const rangeMode = Boolean(fromParam || toParam)
  const today = todayInCordoba()
  const day = rangeMode ? undefined : (isoDayOrUndefined(sp.day) ?? today)
  const dateFrom = rangeMode ? fromParam : day
  const dateTo = rangeMode ? toParam : day

  const week = thisWeek()
  const month = thisMonth()
  const activePreset = detectPreset(fromParam, toParam)

  const pageSize = rangeMode ? PAGE_SIZE_RANGE : PAGE_SIZE_DAY
  const page = Math.max(1, Number(sp.page ?? 1) || 1)

  const nuevaId = typeof sp.nueva === 'string' ? sp.nueva : undefined

  // Misma vista pero desde la primera página: se usa cuando el `page` de la URL
  // quedó apuntando a una página que ya no existe.
  const firstPageQs = new URLSearchParams()
  for (const [key, value] of Object.entries(sp)) {
    if (key === 'page') continue
    if (typeof value === 'string' && value) firstPageQs.set(key, value)
  }
  const firstPageHref = `/${tenantSlug}/reservas${
    firstPageQs.toString() ? `?${firstPageQs.toString()}` : ''
  }`

  // Todo lo que depende solo de los searchParams sale en un único round-trip:
  // el contador por servicio y la reserva "nueva" no necesitan el listado,
  // así que esperarlas después sumaba 1–2 hops secuenciales a Supabase.
  let loaded: [
    Awaited<ReturnType<typeof listSalonReservations>>,
    Awaited<ReturnType<typeof listManagers>>,
    Awaited<ReturnType<typeof loadDaySegments>> | null,
    Awaited<ReturnType<typeof getRangeReservationTotals>> | null,
    Awaited<ReturnType<typeof getSalonReservation>> | null,
    Awaited<ReturnType<typeof listSalonReservations>> | null,
    Awaited<ReturnType<typeof listDayServiceRows>> | null,
    Awaited<ReturnType<typeof listDayCelebrations>> | null,
    Awaited<ReturnType<typeof listPartySizeRows>> | null,
    Awaited<ReturnType<typeof sectorsOrEmpty>> | null,
  ]
  try {
    loaded = await Promise.all([
      listSalonReservations({
        tenantId: access.tenant.id,
        branch,
        q,
        status,
        zone,
        area,
        mealType,
        partySize,
        managerId,
        dateFrom,
        dateTo,
        page,
        pageSize,
        // Las canceladas salen de la agenda de trabajo: mezcladas con las activas
        // alguien termina armando la mesa igual. Van en su propio bloque al pie.
        // Si el usuario filtró por estado, manda su filtro.
        excludeStatus: ['cancelled'],
        // Una agenda a futuro se lee de la fecha más cercana en adelante.
        sort: rangeMode ? 'asc' : 'desc',
      }),
      listManagers({ tenantId: access.tenant.id, onlyActive: true }),
      // Contador del día POR SERVICIO: el día entero (sin los filtros de la
      // pantalla), sus eventos y los cupos resueltos, en una sola lectura. Es
      // lo mismo que usa el calendario, así la cena dice lo mismo en los dos
      // lados. Sus eventos alimentan también el renglón de hitos. En modo
      // rango, el volumen del período (un cupo no significa nada sumando días).
      day
        ? loadDaySegments({
            tenantId: access.tenant.id,
            date: day,
            segmentScope,
            branches: branchScope.branches,
          })
        : null,
      !day && (dateFrom || dateTo)
        ? getRangeReservationTotals({
            tenantId: access.tenant.id,
            from: dateFrom ?? dateTo ?? today,
            to: dateTo ?? dateFrom ?? today,
            branch,
          })
        : null,
      // Reserva recién creada: venimos redirigidos a SU día con ?nueva=<id>. Es la
      // otra mitad del "cargo una reserva y no la veo" — antes la lista quedaba
      // clavada en hoy y la reserva del 31/07 no aparecía por ningún lado.
      // Se pide puntual en paralelo (aunque suela venir en la página cargada) para
      // no pagar un hop extra justo el día más cargado del mes o con un filtro
      // activo que la deja afuera: si no, ese es el único caso sin aviso.
      nuevaId
        ? getSalonReservation({
            tenantId: access.tenant.id,
            id: nuevaId,
            branch: clampBranchFilter(null, branchScope),
          })
        : null,
      // Canceladas del mismo período. Va en el Promise.all para no sumar un hop
      // secuencial. Solo en la vista por defecto: si el usuario eligió un estado
      // está haciendo una búsqueda puntual, no trabajando la agenda — y si eligió
      // "Cancelada", el listado principal ya se las muestra.
      // El tamaño de mesa NO se le pasa a propósito: una cancelada no ocupa
      // mesa, así que con `?mesa=4` el bloque quedaría siempre vacío y el
      // "¿esta no había reservado?" —para lo que existe— dejaría de responderse.
      status
        ? null
        : listSalonReservations({
            tenantId: access.tenant.id,
            branch,
            q,
            zone,
            area,
            mealType,
            managerId,
            dateFrom,
            dateTo,
            status: 'cancelled',
            page: 1,
            pageSize: CANCELLED_PREVIEW_SIZE,
            sort: rangeMode ? 'asc' : 'desc',
          }),
      // Los chips de servicio cuentan el DÍA ENTERO, no la página filtrada: si
      // no, elegir "Cena" dejaría "Merienda" en 0 y no habría cómo volver.
      day
        ? listDayServiceRows({
            tenantId: access.tenant.id,
            date: day,
            branch,
            // Todo menos el servicio: el chip cuenta lo que vas a ver si lo tocás.
            zone,
            area,
            status,
            managerId,
            q,
          })
        : null,
      // Los festejos del día, con su propia query: los hitos hablan del DÍA, no de la
      // página filtrada (si no, filtrar por zona escondía el cumple y dejaba el
      // evento — el moco original de vuelta).
      day ? listDayCelebrations({ tenantId: access.tenant.id, date: day, branch }) : null,
      // Los tamaños de mesa del PERÍODO (modo rango). En modo día los mismos
      // números salen de `dayServiceRows`, que ya se pide acá al lado: pedirlos
      // de nuevo sería un hop al pedo. Van todos los filtros de la pantalla
      // menos el de tamaño, porque el chip cuenta lo que vas a ver si lo tocás.
      !day && (dateFrom || dateTo)
        ? listPartySizeRows({
            tenantId: access.tenant.id,
            branch,
            dateFrom,
            dateTo,
            zone,
            area,
            status,
            mealType,
            managerId,
            q,
          })
        : null,
      // Los sectores del plano de la sucursal que se mira (sin plantas): las opciones del filtro de sector.
      sectorBranch ? sectorsOrEmpty(access.tenant.id, [sectorBranch]) : null,
    ])
  } catch (error) {
    // Cancelar una reserva achica el listado; si el usuario estaba en la última
    // página, esa página deja de existir y PostgREST responde 416. Volvemos a la
    // primera con los mismos filtros en vez de mostrarle una pantalla de error
    // (el workspace del manager no tiene error.tsx).
    if (error instanceof PageOutOfRangeError) redirect(firstPageHref)
    throw error
  }

  const [
    { rows, total },
    managers,
    dayLoad,
    rangeTotals,
    nuevaPuntual,
    cancelled,
    dayServiceRows,
    dayCelebrations,
    rangePartySizeRows,
    sectorsOfView,
  ] = loaded
  // Las opciones del filtro de sector (la sucursal sin plantas que se mira), en el orden del plano.
  const sectorOptions = sectorBranch ? (sectorsOfView?.[sectorBranch.id] ?? []) : []

  // El borde exacto `offset === total` no da 416: devuelve una página vacía. Sin
  // esto el usuario ve "Sin resultados" cuando en realidad hay reservas, en la
  // página anterior.
  if (page > 1 && rows.length === 0 && total > 0) redirect(firstPageHref)

  // El día cortado por servicio con la cuenta única (lib/salon/segments.ts):
  // cada servicio contra su cupo, nunca el total del día contra PA + PB. Mirando
  // «Todas», una cuenta por sucursal (cada una contra el suyo).
  const dayBranches = dayLoad?.days ?? []
  // La gente de cada evento: los eventos son de una sucursal, así que se juntan sin pisarse.
  const usedByEvent = new Map(dayBranches.flatMap(({ day: d }) => [...eventUsedById(d)]))

  // Registrar asistencia es una operación de servicio: mismo conjunto que
  // enforcean `updateActualGuests` y `transitionStatus` (incluye al mozo).
  const canRecordAttendance = (RESERVATION_OPERATOR_ROLES as ReadonlyArray<string>).includes(
    access.role,
  )

  const totalPages = Math.max(1, Math.ceil(total / pageSize))
  const hasFilters = Boolean(q || status || zone || area || managerId || mealType || partySize)

  // Corte por servicio del día entero: alimenta los chips de filtro (contadores
  // que no mienten cuando hay un servicio elegido).
  const dayServices = dayServiceRows ? groupByService(dayServiceRows) : []
  // El chip cuenta lo que el usuario va a VER listado, no lo que ocupa mesa: el
  // listado saca las canceladas (`excludeStatus`) pero deja las no-show, así que
  // contar `activeCount` daba "Todo el día 16" al lado de un header que decía
  // "22 reservas activas" — tres números para la misma pregunta. Si el usuario
  // eligió un estado, manda su filtro y se cuentan todas las filas del bucket.
  const listedCountOf = (b: (typeof dayServices)[number]) =>
    status ? b.rows.length : b.rows.length - b.cancelledCount
  const serviceChips = dayServices
    .filter((b) => listedCountOf(b) > 0)
    .map((b) => ({
      mealType: b.mealType,
      label: b.label,
      count: listedCountOf(b),
      covers: b.covers,
      cakes: b.cakes,
    }))
  const dayActiveCount = dayServices.reduce((acc, b) => acc + listedCountOf(b), 0)

  // Cuántas mesas de cada tamaño hay — 1, 2, 3, 4, 5, 6 y 7 o más. El conteo
  // NO sale de la página cargada (en un mes hay más reservas que filas) sino
  // del día entero o del período entero, con los mismos filtros de la pantalla
  // menos el de tamaño: el número del chip es exactamente lo que se lista al
  // tocarlo. En modo día reusa las filas que ya trajeron los chips de servicio
  // (cero queries extra) y les aplica el servicio elegido acá, en memoria.
  const partySizeRows =
    dayServiceRows !== null
      ? mealType
        ? dayServiceRows.filter((r) => r.meal_type === mealType)
        : dayServiceRows
      : (rangePartySizeRows ?? [])
  const partySizeTally = tallyPartySizes(partySizeRows)
  const partySizeTotal = totalPartySizes(partySizeTally)

  // Eventos + cumpleaños del día, al mismo nivel: es lo que hay que PREPARAR.
  // La gente de cada evento sale de la misma cuenta que el calendario.
  const dayHighlights =
    day && dayLoad
      ? buildDayHighlights({
          events: dayLoad.events,
          reservations: dayCelebrations ?? [],
          usedByEvent,
        })
      : []

  // Prioriza la fila de la página cargada (misma referencia que resalta la tabla).
  const nuevaEnPagina = nuevaId ? rows.find((r) => r.id === nuevaId) : undefined
  const nueva = nuevaEnPagina ?? nuevaPuntual ?? undefined
  const dismissNuevaQs = new URLSearchParams()
  for (const [key, value] of Object.entries(sp)) {
    if (key === 'nueva') continue
    if (typeof value === 'string' && value) dismissNuevaQs.set(key, value)
  }
  const dismissNuevaHref = `/${tenantSlug}/reservas${
    dismissNuevaQs.toString() ? `?${dismissNuevaQs.toString()}` : ''
  }`

  // Exportar = lo que se está viendo (día o rango + filtros), entero, sin
  // paginar. Con los valores YA validados de arriba, no los crudos de `sp`:
  // una fecha rota que la lista descartó no puede cambiar el modo del export.
  const exportHref = reservasExportHref(tenantSlug, {
    day,
    from: fromParam,
    to: toParam,
    q,
    status,
    zone,
    sector: sectorParamOf(area),
    mealType,
    partySize,
    managerId,
    branch,
  })

  return (
    <PageShell>
      <PageHeader
        eyebrow="Operaciones"
        title="Reservas"
        description={`${total.toLocaleString('es-AR')} ${total === 1 ? 'reserva activa' : 'reservas activas'}${
          cancelled && cancelled.total > 0
            ? ` · ${cancelled.total} cancelada${cancelled.total === 1 ? '' : 's'}`
            : ''
        } · página ${page} de ${totalPages}`}
        actions={
          <div className="flex flex-wrap gap-2">
            <ReservasTourButton role={access.role} />
            {/* Solo en modo día: "pasar lista" de un mes entero no es un cierre
                de noche, es una migración de datos. */}
            {day && canRecordAttendance ? (
              <RollCallDialog tenantSlug={tenantSlug} day={day} dayLabel={formatDayLabel(day)} />
            ) : null}
            {/* La planilla lleva teléfono y mail: el mozo no se la lleva (RESERVATION_EXPORT_ROLES). */}
            {(RESERVATION_EXPORT_ROLES as ReadonlyArray<string>).includes(access.role) ? (
              <Button asChild variant="outline" className="gap-2">
                {/* <a> pelado y no <Link>: es una descarga, no una navegación. */}
                <a href={exportHref} download title="Descargar planilla (Excel / Sheets)">
                  <Download className="size-4" />
                  Exportar
                </a>
              </Button>
            ) : null}
            <Button asChild variant="outline" className="gap-2">
              <Link
                href={`/${tenantSlug}/salon/reservas-operativo`}
                target="_blank"
                rel="noopener"
                data-tour="reservas-operativo-link"
              >
                <MonitorSmartphone className="size-4" />
                Panel operativo
              </Link>
            </Button>
            <Button asChild className="gap-2">
              {/* Sin ?volver: al guardar vuelve a esta lista, en el día de la reserva. */}
              <Link href={newReservationHref(tenantSlug)} data-tour="reservas-nueva">
                <CalendarPlus className="size-4" />
                Nueva reserva
              </Link>
            </Button>
          </div>
        }
      />

      <div className="space-y-3" data-tour="reservas-dia">
        <ReservationRangeChips
          tenantSlug={tenantSlug}
          active={activePreset}
          week={week}
          month={month}
          from={fromParam}
          to={toParam}
        />

        {rangeMode ? (
          <div className="card-hairline flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-border/70 bg-card/60 px-4 py-2.5 text-sm">
            <span className="font-medium">
              {fromParam ? formatDayLabel(fromParam) : '…'} →{' '}
              {toParam ? formatDayLabel(toParam) : '…'}
            </span>
            {rangeTotals ? (
              <span className="font-mono text-sm tabular-nums text-muted-foreground">
                {/* "activas" no es adorno: el header de arriba cuenta TODAS las filas
                    de la lista (incluidas canceladas y no_show) y este total las
                    excluye. Sin la palabra, el dueño lee dos totales de reservas
                    distintos en la misma pantalla y no sabe cuál creer. */}
                {rangeTotals.reservations}{' '}
                {rangeTotals.reservations === 1 ? 'reserva activa' : 'reservas activas'} ·{' '}
                {rangeTotals.guests} cubiertos
                {rangeTotals.eventos > 0
                  ? ` (${rangeTotals.salon} salón · ${rangeTotals.eventos} eventos)`
                  : null}
              </span>
            ) : null}
            {/* Lo que hay que PRODUCIR en el período. Una torta se encarga con
                días: verla recién al abrir el día correcto llega tarde. */}
            {rangeTotals && (rangeTotals.cakes > 0 || rangeTotals.birthdays > 0) ? (
              <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
                {rangeTotals.birthdays > 0 ? (
                  <span className="inline-flex items-center gap-1 rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-[11px] font-medium leading-tight text-primary">
                    <PartyPopper className="size-3" aria-hidden />
                    {/* "cumpleaños" es invariable en singular y plural. */}
                    {rangeTotals.birthdays} cumpleaños
                  </span>
                ) : null}
                {rangeTotals.cakes > 0 ? (
                  <span className="inline-flex items-center gap-1 rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-[11px] font-medium leading-tight text-primary">
                    <Cake className="size-3" aria-hidden />
                    {rangeTotals.cakes} {rangeTotals.cakes === 1 ? 'torta' : 'tortas'}
                  </span>
                ) : null}
              </span>
            ) : null}
            <Button asChild variant="ghost" size="sm" className="ml-auto">
              <Link href={reservasListHref(tenantSlug)}>Volver a vista por día</Link>
            </Button>
          </div>
        ) : day ? (
          <DayNavigator
            tenantSlug={tenantSlug}
            day={day}
            today={today}
            segments={dayBranches.map(({ branchId, day: d }) => ({
              branchId,
              segments: activeDaySegments(d),
            }))}
            dayLabel={counterDayLabel(day)}
          />
        ) : null}

        {/* El corte del día por servicio, pegado al navegador de día: son la
            misma decisión ("qué día miro" → "qué servicio de ese día"). */}
        {day && (serviceChips.length > 0 || mealType) ? (
          <ServiceChips
            tenantSlug={tenantSlug}
            chips={serviceChips}
            active={mealType}
            totalCount={dayActiveCount}
          />
        ) : null}

        {/* Y adentro del servicio, de qué tamaño son las mesas. Pedido de los
            encargados: armar el salón es decidir cuántas mesas de 2 se juntan
            y cuántas de 6 quedan enteras. Si no hay una sola mesa (un día
            vacío, todo cancelado) no se dibuja nada — salvo que el filtro esté
            puesto, para poder sacarlo. */}
        {partySizeTotal.reservations > 0 || partySize ? (
          <PartySizeFilter
            tenantSlug={tenantSlug}
            tally={partySizeTally}
            active={partySize ?? null}
          />
        ) : null}
      </div>

      {day && dayHighlights.length > 0 ? (
        <DayHighlights
          tenantSlug={tenantSlug}
          date={day}
          highlights={dayHighlights}
          canBook={canRecordAttendance}
        />
      ) : null}

      {nueva ? (
        // Tokens de la casa (success) y no emerald crudo: respetan el tema
        // oscuro y la marca.
        <div
          role="status"
          className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-success/30 bg-success/10 px-4 py-3 text-sm"
        >
          <PartyPopper className="size-4 shrink-0 text-success" aria-hidden />
          <span className="text-foreground">
            Reserva de <strong>{nueva.guest_name}</strong> creada para el{' '}
            {formatDayLabel(nueva.reservation_date)}.
          </span>
          <div className="ml-auto flex gap-2">
            <Button asChild variant="outline" size="sm">
              <Link href={editReservationHref(tenantSlug, nueva.id)}>Abrir reserva</Link>
            </Button>
            <Button asChild variant="ghost" size="sm">
              <Link href={dismissNuevaHref}>Listo</Link>
            </Button>
          </div>
        </div>
      ) : null}

      <div data-tour="reservas-filtros">
        <ReservationsFilters
          tenantSlug={tenantSlug}
          // Las zonas son las plantas de la principal: sin ella en lo que se mira, no hay zona.
          showZone={segmentScope.floors !== null}
          // Mirando una sucursal sin plantas (el Cerro): sus sectores del plano.
          sectors={sectorOptions.map((sector) => ({ id: sector.id, name: sector.name }))}
          managers={managers.map((m) => ({ id: m.id, display_name: m.display_name }))}
          defaults={{
            q,
            status,
            zone,
            sector: sectorParamOf(area),
            mealType,
            partySize,
            managerId,
            dateFrom: fromParam,
            dateTo: toParam,
          }}
        />
      </div>

      {rows.length === 0 ? (
        <EmptyState
          icon={CalendarCheck}
          title={
            hasFilters
              ? 'Sin resultados'
              : rangeMode
                ? 'No hay reservas activas en este período'
                : cancelled && cancelled.total > 0
                  ? 'Todas canceladas'
                  : 'No hay reservas este día'
          }
          description={
            hasFilters
              ? 'Probá cambiar los filtros o limpiar todo para ver toda la lista.'
              : rangeMode
                ? 'Probá con otro período (Este mes) o cargá una reserva nueva.'
                : cancelled && cancelled.total > 0
                  ? // Hay reservas, pero todas canceladas: decir "no hay
                    // ninguna" sería mentira y mandaría a buscar un bug.
                    'Las reservas de este día están todas canceladas — las ves abajo. Movete de día con las flechas o cargá una nueva.'
                  : 'No hay reservas cargadas para esta fecha. Movete de día con las flechas, mirá la semana completa arriba, o cargá una nueva.'
          }
          action={
            <Button asChild className="gap-2">
              <Link href={newReservationHref(tenantSlug, day ? { date: day } : {})}>
                <CalendarPlus className="size-4" />
                Crear reserva
              </Link>
            </Button>
          }
        />
      ) : (
        <div data-tour="reservas-lista">
          <ReservationsTable
            tenantSlug={tenantSlug}
            rows={rows}
            canRecordAttendance={canRecordAttendance}
            today={today}
            page={page}
            totalPages={totalPages}
            totalCount={total}
            searchParams={sp}
            groupByDay={rangeMode}
            highlightId={nueva?.id}
            splitBranches={
              branchScope.multi && branchScope.isAll ? branchScope.branches : undefined
            }
          />
        </div>
      )}

      {/* Al pie y colapsado: existe (alguien va a preguntar "¿esta no había
          reservado?") pero cuesta un toque llegar, así que ya no se confunde
          con la agenda de trabajo. */}
      {cancelled ? (
        <CancelledSection
          tenantSlug={tenantSlug}
          rows={cancelled.rows}
          totalCount={cancelled.total}
          showDate={rangeMode}
        />
      ) : null}
    </PageShell>
  )
}
