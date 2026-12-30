import 'server-only'

import type { SupabaseClient } from '@supabase/supabase-js'
import { applyBranchFilter, type BranchFilter } from '@/lib/branches/filter'
import { branchShortLabel } from '@/lib/branches/types'
import { cordobaDateTime } from '@/lib/dates/zone'
import { seesSalonNumbers } from '@/lib/pos/cash/blind'
import { serviceDayAt } from '@/lib/pos/cash/screen'
import { loadLiveDay } from '@/lib/pos/today/load'
import { getSalesDays } from '@/lib/pos/today/queries'
import { salesPeriod, shiftDay } from '@/lib/pos/today/summary'
import { listUpcomingEvents } from '@/lib/stats/pulse-queries'
import { createClient } from '@/lib/supabase/server'
import { requireTenantAccess } from '@/lib/tenant'
import { branchName, rowBranchTag } from '@/lib/tex/branch'
import type { TexToolContext } from '@/lib/tex/tools/types'
import type { EventToday, PeopleToday, TodayFacts } from './today-board'

/** Los días de la tira de abajo: una semana, para ver el de hoy contra el mismo de la vuelta. */
const WEEK_DAYS = 7

const TIME_ZONE = 'America/Argentina/Cordoba'
const CAME = new Set(['arrived', 'seated', 'closed'])

type ReservationRow = {
  status: string
  estimated_guests: number | null
  actual_guests: number | null
}

async function readPeople(
  tenantId: string,
  day: string,
  branch: BranchFilter,
  placeOf: (branchId: string) => Pick<EventToday, 'branch' | 'branchLabel'>,
): Promise<PeopleToday> {
  const supabase = (await createClient()) as unknown as SupabaseClient
  const rows = supabase
    .from('salon_reservations')
    .select('status, estimated_guests, actual_guests')
    .eq('tenant_id', tenantId)
    .eq('reservation_date', day)
    .neq('status', 'cancelled')
  const [reservations, events] = await Promise.all([
    applyBranchFilter(rows, branch),
    listUpcomingEvents({ tenantId, today: day, days: 1, branch }),
  ])
  if (reservations.error) throw new Error(`mcp.today.people: ${reservations.error.code || 'red'}`)
  const people: PeopleToday = {
    reservations: 0,
    guests: 0,
    pendingReservations: 0,
    pendingGuests: 0,
    cameGuests: 0,
    missedGuests: 0,
    events: events.map((event) => ({ ...event, ...placeOf(event.branchId) })),
  }
  for (const row of (reservations.data ?? []) as ReservationRow[]) {
    const guests = Math.max(0, row.actual_guests ?? row.estimated_guests ?? 0)
    if (row.status === 'no_show') {
      people.missedGuests += guests
      continue
    }
    people.reservations += 1
    people.guests += guests
    if (CAME.has(row.status)) people.cameGuests += guests
    else {
      people.pendingReservations += 1
      people.pendingGuests += guests
    }
  }
  return people
}

/** ¿Ve lo que se vendió? Los mismos que en Resumen › En vivo: los socios, en un bar con punto de venta. */
async function salesTenant(ctx: TexToolContext) {
  if (!ctx.features.pos) return null
  const access = await requireTenantAccess(ctx.slug)
  return seesSalonNumbers(access) ? access.tenant : null
}

/** El día de servicio que corre: hasta las 5 de la mañana sigue siendo la noche anterior. */
export function serviceToday(now = new Date()): string {
  return serviceDayAt(now.toISOString(), TIME_ZONE) ?? now.toISOString().slice(0, 10)
}

/**
 * Todo lo de «Hoy en el bar» en una ida: el día en vivo, la semana, las reservas y los eventos. Cada parte, con el mismo
 * permiso que su pantalla; la que no le toca queda en `null`. La sucursal es la del contexto.
 */
export async function readToday(
  ctx: TexToolContext,
  day: string,
  countWaiting: () => Promise<number>,
): Promise<TodayFacts> {
  const now = new Date()
  const today = serviceToday(now)
  const tenant = await salesTenant(ctx)
  const since = shiftDay(today, -(WEEK_DAYS - 1))
  const { currentId: branchId, branches, filter } = ctx.branch
  const slug = branches.find((branch) => branch.id === branchId)?.slug ?? null
  const tagOf = rowBranchTag(ctx.branch, ctx.branch.isAll)
  const placeOf = (id: string) => {
    const branch = tagOf(id)
    const own = branches.find((one) => one.id === id)
    return { branch, branchLabel: branch && own ? branchShortLabel(own) : branch }
  }

  const [live, days, people, waitingTickets] = await Promise.all([
    tenant ? loadLiveDay(tenant, { day, branch: slug }) : null,
    tenant ? getSalesDays(tenant.id, since, today, branchId) : null,
    ctx.permissions.includes('reservations')
      ? readPeople(ctx.tenantId, day, filter, placeOf)
      : null,
    countWaiting(),
  ])
  return {
    bar: ctx.tenantName,
    day,
    today,
    readAt: now.toISOString(),
    time: cordobaDateTime(now)?.time ?? '',
    // Quien no ve el bar entero también la lee con una sola: su número puede no ser el total.
    branch:
      branchId && (branches.length > 1 || ctx.role !== 'owner')
        ? branchName(ctx.branch, branchId)
        : null,
    live: live?.report ?? null,
    salesHidden: !tenant && ctx.role === 'owner' && ctx.features.pos,
    week: days ? salesPeriod(days, since, today).days : [],
    people,
    waiting: waitingTickets,
  }
}
