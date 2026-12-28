import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { isPayMethod } from '@/lib/pos/cash/types'
import { neverSent } from '@/lib/pos/counter/board'
import { stationKind } from '@/lib/pos/kitchen/station-kind'
import { placeTitle } from '@/lib/pos/place'
import { promoLostByDiscount } from '@/lib/pos/unsold/report'
import { createClient } from '@/lib/supabase/server'
import { type NetDiscount, netOfDiscounts, type SessionTotal } from './net'
import { serviceDayWindow, shiftDay } from './summary'
import type {
  CompareLine,
  LineKind,
  SalesDay,
  TodayBill,
  TodayBranch,
  TodayData,
  TodayLine,
  TodayOpenTable,
  TodayPayment,
  TodayPerson,
  TodayShift,
  TodayStation,
} from './types'

/**
 * Lo que lee «Hoy en vivo». Va con el cliente de la persona (nunca con el de servicio): las tablas
 * de plata (`pos_payments`, `pos_closed_bills`, `pos_shifts`) solo se dejan leer a dueño y caja, y
 * mesas y comandas a quien trabaja en el bar. Además, cada consulta lleva el bar a la vista.
 *
 * Las tablas del punto de venta todavía no están en `types/database.ts`: cliente sin tipar, y se
 * tipa acá.
 */

async function untyped(): Promise<SupabaseClient> {
  return (await createClient()) as unknown as SupabaseClient
}

export class TodayReadError extends Error {
  constructor(what: string) {
    super(`No se pudo leer ${what}`)
    this.name = 'TodayReadError'
  }
}

/** La base devuelve de a mil filas: se piden de a tandas hasta que no haya más. */
const PAGE = 1000
/** Un tope de cordura: ningún día tiene más que esto. */
const MAX_PAGES = 10

type Result = { data: unknown; error: { code?: string; message: string } | null }

async function readAll<Row>(
  what: string,
  page: (from: number, to: number) => PromiseLike<Result>,
): Promise<Row[]> {
  const rows: Row[] = []
  for (let index = 0; index < MAX_PAGES; index++) {
    const { data, error } = await page(index * PAGE, index * PAGE + PAGE - 1)
    if (error) {
      console.error(`[pos.today.${what}]`, error.code, error.message)
      throw new TodayReadError(what)
    }
    const batch = (data ?? []) as Row[]
    rows.push(...batch)
    if (batch.length < PAGE) break
  }
  return rows
}

const num = (value: unknown): number => {
  const parsed = typeof value === 'number' ? value : Number(value ?? 0)
  return Number.isFinite(parsed) ? parsed : 0
}

type PaymentRow = {
  id: string
  branch_id: string
  session_id: string
  shift_id: string | null
  method: string
  amount_cents: unknown
  surcharge_cents: unknown
  tip_cents: unknown
  invoice: boolean
  status: string
  created_at: string
  /** Lo que este cobro perdió de cada promo por pagarse con otro medio: `[{ d: descuento, c: centavos }]`. */
  promo_lost: unknown
  edits: Array<{ id: string }> | null
}
type TableLabelEmbed = { label: string } | Array<{ label: string }> | null
type Placed = {
  alias?: string | null
  kind?: string | null
  counter_number?: number | null
  physical_tables: TableLabelEmbed
}
type TableEmbed = Placed | Placed[] | null
type BillRow = {
  session_id: string
  branch_id: string
  /** La mesa, para decir de cuál fue lo que no se cobró. */
  session: TableEmbed
  party_size: number | null
  subtotal_cents: unknown
  discount_cents: unknown
  deposit_cents: unknown
  due_cents: unknown
  closed_at: string
  customer_id: string | null
  points_awarded: number | null
}
type ShiftRow = {
  id: string
  branch_id: string
  label: string | null
  status: string
  opened_at: string
  opened_by_name: string
  closed_at: string | null
  closed_by_name: string | null
  difference_cents: unknown
}
type OpenRow = {
  id: string
  branch_id: string
  alias: string | null
  kind: string | null
  counter_number: number | null
  physical_tables: TableLabelEmbed
  party_size: number | null
  total_cents: unknown
  opened_at: string
  bill_requested_at: string | null
}
/** La cuenta como quedó al cerrar la mesa; `null` si sigue abierta. */
type ClosedBillEmbed = { subtotal_cents: unknown; discount_cents: unknown }
type ClosedEmbed = { closed: ClosedBillEmbed | ClosedBillEmbed[] | null }
type TicketSession = Placed & ClosedEmbed & { branch_id: string }
type TicketRow = {
  id: string
  session_id: string
  submitted_at: string
  fired_at: string | null
  created_by_user_id: string | null
  session: TicketSession | TicketSession[] | null
  items: Array<{
    id: string
    menu_item_id: string
    quantity: number
    line_total_cents: unknown
    cancelled_at: string | null
    cancellation_reason: string | null
    prep_status: string | null
    station_id: string | null
    ready_at: string | null
    item: SoldItemRow | SoldItemRow[] | null
  }> | null
}
type SoldItemRow = {
  name: string
  category: { pos_only: boolean } | Array<{ pos_only: boolean }> | null
}
type StationRow = { id: string; name: string; kind: string | null }
type CompareSession = ClosedEmbed & { branch_id: string }
type CompareTicketRow = {
  session_id: string
  submitted_at: string
  session: CompareSession | CompareSession[] | null
  items: Array<{ id: string; line_total_cents: unknown; cancelled_at: string | null }> | null
}
type DiscountRow = {
  id: string
  session_id: string
  kind: string
  value: unknown
  reason: string
  created_by_name: string | null
  approved_by_name: string | null
  created_at: string
  /** Los renglones a los que va; null = toda la mesa. */
  item_ids: string[] | null
  /** El porcentaje de esos renglones (puntos básicos); null = 2x1. */
  item_bp: number | null
  /** La regla de la promo, si salió de una. `lines`: cuántos renglones arman el combo. */
  promo_rule: { lines?: unknown } | null
  /** De qué promo salió (docs/features/promos.md); null = lo puso alguien. */
  promo_id: string | null
}

/**
 * Una mesa que sigue abierta y viene de antes, entera: en la ventana del día no están todos sus renglones, ni sus
 * descuentos, ni sus cobros, y sin eso no se sabe cuánto baja su descuento.
 */
type OlderRow = {
  id: string
  tickets: Array<{
    status: string
    items: Array<{
      id: string
      quantity: number
      line_total_cents: unknown
      cancelled_at: string | null
    }> | null
  }> | null
  discounts: Array<Omit<NetDiscountRow, 'session_id'> & { status: string }> | null
  payments: Array<{ status: string; promo_lost: unknown }> | null
}
/** De un descuento, lo que hace falta para saber cuánto baja. */
type NetDiscountRow = Pick<
  DiscountRow,
  'id' | 'session_id' | 'kind' | 'value' | 'item_ids' | 'item_bp' | 'promo_rule'
>

/** Un descuento se pone antes de cerrar la mesa: se leen desde un día y medio antes de la ventana. */
const DISCOUNT_LOOKBACK_MS = 36 * 60 * 60 * 1000

const one = <T>(value: T | T[] | null | undefined): T | null =>
  Array.isArray(value) ? (value[0] ?? null) : (value ?? null)

/** Cómo se nombra la mesa de una cuenta: la etiqueta del plano, «Mostrador 205» o, si no, su alias. */
function tableLabelOf(session: Placed | null) {
  const label = one(session?.physical_tables)?.label?.trim()
  if (label) return label
  if (session?.kind === 'quick') return placeTitle(session)
  const alias = session?.alias?.trim()
  return alias ? alias : null
}

/** Las cuentas que ya cerraron, por mesa. */
function closedTotals(
  tickets: ReadonlyArray<{ session_id: string; session: ClosedEmbed | ClosedEmbed[] | null }>,
): Map<string, SessionTotal> {
  const out = new Map<string, SessionTotal>()
  for (const ticket of tickets) {
    const closed = one(one(ticket.session)?.closed)
    if (!closed) continue
    out.set(ticket.session_id, {
      subtotalCents: num(closed.subtotal_cents),
      discountCents: num(closed.discount_cents),
    })
  }
  return out
}

/** Lo comandado el día con el que se compara, sin los descuentos con los que cerró cada cuenta. */
function compareLines(tickets: ReadonlyArray<CompareTicketRow>): CompareLine[] {
  const { lines } = netOfDiscounts({
    lines: tickets.flatMap((ticket) => {
      const branchId = one(ticket.session)?.branch_id
      if (!branchId) return []
      return (ticket.items ?? []).map((item) => ({
        id: item.id,
        sessionId: ticket.session_id,
        branchId,
        at: ticket.submitted_at,
        quantity: 1,
        totalCents: num(item.line_total_cents),
        cancelled: item.cancelled_at !== null,
      }))
    }),
    discounts: [],
    closed: closedTotals(tickets),
    openTotals: new Map(),
  })
  return lines.flatMap((line) =>
    line.cancelled ? [] : [{ branchId: line.branchId, at: line.at, cents: line.netCents }],
  )
}

/**
 * Quién es quién en el equipo de cada sucursal (`pos_floor_team`: el nombre como lo ve el salón). Si
 * no se puede leer, la pantalla sigue: cada uno queda como «Alguien del equipo».
 */
async function readTeam(supabase: SupabaseClient, branchIds: string[]): Promise<TodayPerson[]> {
  const results = await Promise.all(
    branchIds.map((branchId) => supabase.rpc('pos_floor_team', { p_branch_id: branchId })),
  )
  const byId = new Map<string, TodayPerson>()
  for (const { data, error } of results) {
    if (error) {
      console.error('[pos.today.team]', error.code, error.message)
      continue
    }
    for (const row of (Array.isArray(data) ? data : []) as Array<{
      id?: unknown
      name?: unknown
    }>) {
      if (typeof row.id === 'string' && typeof row.name === 'string' && !byId.has(row.id)) {
        byId.set(row.id, { id: row.id, name: row.name })
      }
    }
  }
  return [...byId.values()]
}

/**
 * Todo lo de un día de servicio, en una ida (las lecturas van en paralelo). El día es su ventana de
 * tiempo, de 5 a 5: cuenta lo que se cobró, se cerró y se pidió adentro. `isToday` suma las mesas que
 * siguen abiertas y los turnos de caja abiertos aunque hayan arrancado otro día.
 *
 * También lee el mismo día de la semana anterior (solo lo comandado, renglón por renglón con su hora),
 * para comparar el ritmo.
 */
export async function getToday(
  tenantId: string,
  day: string,
  isToday: boolean,
  /** Otro cliente (solo para pruebas y guiones). Por defecto, el de la persona que mira. */
  client?: SupabaseClient,
): Promise<TodayData> {
  const loadedAt = Date.now()
  const supabase = client ?? (await untyped())
  // El día es una ventana de tiempo (de 5 a 5): una mesa abierta ayer y cobrada hoy es venta de hoy.
  const { from: since, to: until } = serviceDayWindow(day)
  const compareDay = shiftDay(day, -7)
  const compareWindow = serviceDayWindow(compareDay)

  const discountsSince = new Date(Date.parse(since) - DISCOUNT_LOOKBACK_MS).toISOString()

  const [
    branchRows,
    paymentRows,
    billRows,
    shiftRows,
    openRows,
    olderRows,
    ticketRows,
    discountRows,
    stationRows,
    compareRows,
  ] = await Promise.all([
    readAll<{
      id: string
      name: string
      short_name: string | null
      slug: string
      color: string
      position: number
      is_default: boolean
    }>('branches', (from, to) =>
      supabase
        .from('branches')
        .select('id, name, short_name, slug, color, position, is_default')
        .eq('tenant_id', tenantId)
        .eq('active', true)
        .order('position')
        .order('id')
        .range(from, to),
    ),
    readAll<PaymentRow>('payments', (from, to) =>
      supabase
        .from('pos_payments')
        .select(
          'id, branch_id, session_id, shift_id, method, amount_cents, surcharge_cents, tip_cents, invoice, status, created_at, promo_lost, edits:pos_payment_edits(id)',
        )
        .eq('tenant_id', tenantId)
        .gte('created_at', since)
        .lt('created_at', until)
        .eq('is_practice', false)
        .order('created_at')
        .order('id')
        .range(from, to),
    ),
    readAll<BillRow>('bills', (from, to) =>
      supabase
        .from('pos_closed_bills')
        .select(
          'session_id, branch_id, party_size, subtotal_cents, discount_cents, deposit_cents, due_cents, closed_at, customer_id, points_awarded, session:table_sessions(alias, kind, counter_number, physical_tables(label))',
        )
        .eq('tenant_id', tenantId)
        .gte('closed_at', since)
        .lt('closed_at', until)
        .eq('is_practice', false)
        .order('closed_at')
        .order('session_id')
        .range(from, to),
    ),
    readAll<ShiftRow>('shifts', (from, to) => {
      const query = supabase
        .from('pos_shifts')
        .select(
          'id, branch_id, label, status, opened_at, opened_by_name, closed_at, closed_by_name, difference_cents',
        )
        .eq('tenant_id', tenantId)
        .eq('is_practice', false)
      return (
        isToday
          ? query.or(`and(opened_at.gte."${since}",opened_at.lt."${until}"),status.eq.open`)
          : query.gte('opened_at', since).lt('opened_at', until)
      )
        .order('opened_at')
        .order('id')
        .range(from, to)
    }),
    // Las mesas que siguen abiertas, de cualquier día: lo comandado en este día en una mesa que sigue
    // abierta es lo que falta cobrar (también mirando un día que ya pasó), y hoy, una que viene de otro
    // día sin moverse es una mesa olvidada.
    readAll<OpenRow>('open tables', (from, to) =>
      supabase
        .from('table_sessions')
        .select(
          'id, branch_id, alias, kind, counter_number, party_size, total_cents, opened_at, bill_requested_at, physical_tables(label)',
        )
        .eq('tenant_id', tenantId)
        .eq('status', 'open')
        .eq('is_practice', false)
        .order('opened_at')
        .order('id')
        .range(from, to),
    ),
    // De esas, las que vienen de antes, enteras (casi siempre ninguna). En un día que ya pasó, todas las que ya estaban
    // abiertas: el descuento se les pudo poner después.
    readAll<OlderRow>('older tables', (from, to) =>
      supabase
        .from('table_sessions')
        .select(
          'id, tickets!tickets_session_id_fkey(status, items:ticket_items!ticket_items_ticket_id_fkey(id, quantity, line_total_cents, cancelled_at)), discounts:pos_discounts!pos_discounts_session_id_fkey(id, status, kind, value, item_ids, item_bp, promo_rule), payments:pos_payments!pos_payments_session_id_fkey(status, promo_lost)',
        )
        .eq('tenant_id', tenantId)
        .eq('status', 'open')
        .eq('is_practice', false)
        .lt('opened_at', isToday ? since : until)
        .order('id')
        .range(from, to),
    ),
    readAll<TicketRow>('tickets', (from, to) =>
      supabase
        .from('tickets')
        .select(
          'id, session_id, submitted_at, fired_at, created_by_user_id, session:table_sessions!inner(branch_id, alias, kind, counter_number, physical_tables(label), closed:pos_closed_bills!pos_closed_bills_session_id_fkey(subtotal_cents, discount_cents)), items:ticket_items(id, menu_item_id, quantity, line_total_cents, cancelled_at, cancellation_reason, prep_status, station_id, ready_at, item:menu_items(name, category:menu_categories(pos_only)))',
        )
        .eq('tenant_id', tenantId)
        .eq('is_practice', false)
        .gte('submitted_at', since)
        .lt('submitted_at', until)
        .order('submitted_at')
        .order('id')
        .range(from, to),
    ),
    // Los descuentos vigentes de las mesas del día, cerradas o abiertas (se cruzan abajo por mesa).
    readAll<DiscountRow>('discounts', (from, to) =>
      supabase
        .from('pos_discounts')
        .select(
          'id, session_id, kind, value, reason, created_by_name, approved_by_name, created_at, item_ids, item_bp, promo_id, promo_rule',
        )
        .eq('tenant_id', tenantId)
        .eq('status', 'active')
        .gte('created_at', discountsSince)
        .lt('created_at', until)
        .order('created_at')
        .order('id')
        .range(from, to),
    ),
    readAll<StationRow>('stations', (from, to) =>
      supabase
        .from('kitchen_stations')
        .select('id, name, kind')
        .eq('tenant_id', tenantId)
        .order('position')
        .order('id')
        .range(from, to),
    ),
    // El mismo día de la semana anterior: solo hace falta lo comandado (con el descuento de cada cuenta) y su hora.
    // Si no se puede leer, la pantalla va sin comparación (no es motivo para no mostrar el día).
    readAll<CompareTicketRow>('compare', (from, to) =>
      supabase
        .from('tickets')
        .select(
          'session_id, submitted_at, session:table_sessions!inner(branch_id, closed:pos_closed_bills!pos_closed_bills_session_id_fkey(subtotal_cents, discount_cents)), items:ticket_items(id, line_total_cents, cancelled_at)',
        )
        .eq('tenant_id', tenantId)
        .eq('is_practice', false)
        .gte('submitted_at', compareWindow.from)
        .lt('submitted_at', compareWindow.to)
        .order('submitted_at')
        .order('id')
        .range(from, to),
    ).catch(() => null),
  ])

  const branches: TodayBranch[] = [...branchRows]
    .sort(
      (a, b) =>
        Number(b.is_default) - Number(a.is_default) ||
        a.position - b.position ||
        a.name.localeCompare(b.name, 'es'),
    )
    .map((row) => ({
      id: row.id,
      name: row.name,
      shortName: row.short_name,
      slug: row.slug,
      color: row.color,
    }))

  // Los nombres del equipo dependen de las sucursales: van en una segunda vuelta, cortita.
  const team = await readTeam(
    supabase,
    branches.map((branch) => branch.id),
  )

  const payments: TodayPayment[] = paymentRows.flatMap((row) =>
    isPayMethod(row.method)
      ? [
          {
            id: row.id,
            branchId: row.branch_id,
            sessionId: row.session_id,
            shiftId: row.shift_id,
            method: row.method,
            amountCents: num(row.amount_cents),
            surchargeCents: num(row.surcharge_cents),
            tipCents: num(row.tip_cents),
            invoice: row.invoice === true,
            status: row.status === 'voided' ? ('voided' as const) : ('ok' as const),
            createdAt: row.created_at,
            edits: row.edits?.length ?? 0,
          },
        ]
      : [],
  )

  const bills: TodayBill[] = billRows.map((row) => ({
    sessionId: row.session_id,
    branchId: row.branch_id,
    partySize: row.party_size,
    counter: one(row.session)?.kind === 'quick',
    subtotalCents: num(row.subtotal_cents),
    discountCents: num(row.discount_cents),
    depositCents: num(row.deposit_cents),
    dueCents: num(row.due_cents),
    closedAt: row.closed_at,
    hasCustomer: row.customer_id !== null,
    pointsAwarded: row.points_awarded ?? 0,
  }))

  const shifts: TodayShift[] = shiftRows.map((row) => ({
    id: row.id,
    branchId: row.branch_id,
    label: row.label,
    status: row.status === 'closed' ? 'closed' : 'open',
    openedAt: row.opened_at,
    openedByName: row.opened_by_name,
    closedAt: row.closed_at,
    closedByName: row.closed_by_name,
    differenceCents: row.difference_cents === null ? null : num(row.difference_cents),
  }))

  // Lo ya cobrado de cada mesa (una parte de la cuenta), para saber cuánto falta en las abiertas.
  const paidBySession = new Map<string, number>()
  for (const payment of payments) {
    if (payment.status !== 'ok') continue
    paidBySession.set(
      payment.sessionId,
      (paidBySession.get(payment.sessionId) ?? 0) + payment.amountCents,
    )
  }

  const armed = neverSent(
    ticketRows.map((ticket) => ({
      sessionId: ticket.session_id,
      counter: one(ticket.session)?.kind === 'quick',
      fired: ticket.fired_at !== null,
    })),
    paidBySession,
  )
  const openNow = openRows.filter((row) => !armed.has(row.id))

  const stations: TodayStation[] = stationRows.map((row) => ({
    id: row.id,
    name: row.name,
    kind: stationKind(row.kind),
  }))
  const kindOf = new Map<string, LineKind>(stations.map((station) => [station.id, station.kind]))

  const listed = ticketRows.flatMap((ticket): Array<Omit<TodayLine, 'netCents'>> => {
    const branchId = one(ticket.session)?.branch_id
    if (!branchId || armed.has(ticket.session_id)) return []
    return (ticket.items ?? []).map((item) => ({
      id: item.id,
      branchId,
      sessionId: ticket.session_id,
      counter: one(ticket.session)?.kind === 'quick',
      ticketId: ticket.id,
      menuItemId: item.menu_item_id,
      name: one(item.item)?.name ?? 'Producto',
      quantity: item.quantity,
      totalCents: num(item.line_total_cents),
      cancelled: item.cancelled_at !== null,
      at: ticket.submitted_at,
      firedAt: ticket.fired_at ?? ticket.submitted_at,
      kind: item.station_id ? (kindOf.get(item.station_id) ?? 'other') : 'other',
      stationId: item.station_id,
      byUserId: ticket.created_by_user_id,
      prepStatus: item.prep_status,
      readyAt: item.ready_at,
    }))
  })

  // Lo que se perdió de una promo por pagar con otro medio no bajó nada: se resta de lo que decía su regla.
  const older = olderRows.filter((row) => !armed.has(row.id))
  const isOlder = new Set(older.map((row) => row.id))
  const lostByDiscount = promoLostByDiscount([
    ...paymentRows.filter((row) => !isOlder.has(row.session_id)),
    ...older.flatMap((row) => row.payments ?? []),
  ])
  const ofTheDay = new Set(listed.map((line) => line.id))
  const inForce: NetDiscountRow[] = [
    ...discountRows.filter((row) => !isOlder.has(row.session_id)),
    ...older.flatMap((row) =>
      (row.discounts ?? [])
        .filter((discount) => discount.status === 'active')
        .map((discount) => ({ ...discount, session_id: row.id })),
    ),
  ]
  const { lines, openDiscounts } = netOfDiscounts({
    lines: listed,
    otherDays: older.flatMap((row) =>
      (row.tickets ?? [])
        .filter((ticket) => ticket.status !== 'cancelled')
        .flatMap((ticket) => ticket.items ?? [])
        .filter((item) => !ofTheDay.has(item.id))
        .map((item) => ({
          id: item.id,
          sessionId: row.id,
          quantity: item.quantity,
          totalCents: num(item.line_total_cents),
          cancelled: item.cancelled_at !== null,
        })),
    ),
    discounts: inForce.flatMap((row): NetDiscount[] =>
      row.kind === 'percent' || row.kind === 'amount'
        ? [
            {
              sessionId: row.session_id,
              kind: row.kind,
              value: num(row.value),
              itemIds: row.item_ids,
              itemBp: row.item_bp,
              promo: row.promo_rule
                ? { lines: typeof row.promo_rule.lines === 'number' ? row.promo_rule.lines : null }
                : null,
              lostCents: lostByDiscount.get(row.id) ?? 0,
            },
          ]
        : [],
    ),
    closed: closedTotals(ticketRows),
    openTotals: new Map(openNow.map((row) => [row.id, num(row.total_cents)])),
  })

  const openTables: TodayOpenTable[] = openNow.map((row) => ({
    sessionId: row.id,
    branchId: row.branch_id,
    label: tableLabelOf(row) ?? 'Mesa',
    counter: row.kind === 'quick',
    partySize: row.party_size,
    totalCents: num(row.total_cents),
    discountCents: openDiscounts.get(row.id) ?? 0,
    paidCents: paidBySession.get(row.id) ?? 0,
    openedAt: row.opened_at,
    billRequestedAt: row.bill_requested_at,
  }))

  const tableLabels: Record<string, string> = {}
  for (const ticket of ticketRows) {
    const label = tableLabelOf(one(ticket.session))
    if (label) tableLabels[ticket.session_id] = label
  }
  for (const row of billRows) {
    const label = tableLabelOf(one(row.session))
    if (label) tableLabels[row.session_id] = label
  }
  for (const table of openTables) tableLabels[table.sessionId] = table.label

  const compare: TodayData['compare'] =
    compareRows === null
      ? null
      : {
          day: compareDay,
          lines: compareLines(compareRows),
        }

  // Lo que salió sin venderse: las cuentas cerradas, sus descuentos y los renglones con su motivo.
  const closedSessions = new Set(billRows.map((row) => row.session_id))
  const unsold: TodayData['unsold'] = {
    bills: billRows.map((row) => ({
      sessionId: row.session_id,
      branchId: row.branch_id,
      tableLabel: tableLabelOf(one(row.session)),
      subtotalCents: num(row.subtotal_cents),
      discountCents: num(row.discount_cents),
      depositCents: num(row.deposit_cents),
      dueCents: num(row.due_cents),
      closedAt: row.closed_at,
    })),
    discounts: discountRows.flatMap((row) =>
      closedSessions.has(row.session_id) && (row.kind === 'percent' || row.kind === 'amount')
        ? [
            {
              id: row.id,
              sessionId: row.session_id,
              kind: row.kind,
              value: Math.max(0, num(row.value) - (lostByDiscount.get(row.id) ?? 0)),
              reason: row.reason,
              // Una promo se aplica sola: no la puso nadie.
              byName: row.promo_id ? null : row.created_by_name,
              approvedByName: row.approved_by_name,
              createdAt: row.created_at,
              onItems: row.item_ids !== null,
            },
          ]
        : [],
    ),
    lines: ticketRows.flatMap((ticket) => {
      const session = one(ticket.session)
      if (!session?.branch_id) return []
      const tableLabel = tableLabelOf(session)
      return (ticket.items ?? []).map((item) => ({
        sessionId: ticket.session_id,
        branchId: session.branch_id,
        tableLabel,
        name: one(item.item)?.name ?? 'Producto',
        quantity: item.quantity,
        totalCents: num(item.line_total_cents),
        cancelledAt: item.cancelled_at,
        cancellationReason: item.cancellation_reason,
        // Un evento por persona nace «entregado» sin que nadie haya preparado nada: sacarlo no es merma.
        started:
          item.prep_status !== null &&
          item.prep_status !== 'queued' &&
          one(one(item.item)?.category)?.pos_only !== true,
      }))
    }),
  }

  return {
    day,
    isToday,
    loadedAt,
    branches,
    payments,
    bills,
    shifts,
    openTables,
    lines,
    stations,
    team,
    tableLabels,
    compare,
    unsold,
  }
}

type SalesDayRow = {
  day: string
  sales_cents: unknown
  surcharge_cents: unknown
  tip_cents: unknown
  payments: unknown
  tables: unknown
  people: unknown
  consumption_cents: unknown
  counter?: unknown
  counter_cents?: unknown
  discount_cents: unknown
  deposit_cents: unknown
}

/**
 * Lo vendido día por día entre dos fechas (la función `pos_sales_days`, solo para dueños). Devuelve
 * solo los días que tuvieron algo. Si no se puede leer, `null`: la pantalla sigue sin la tira.
 */
export async function getSalesDays(
  tenantId: string,
  from: string,
  to: string,
  branchId: string | null,
): Promise<SalesDay[] | null> {
  const supabase = await untyped()
  const { data, error } = await supabase.rpc('pos_sales_days', {
    p_tenant_id: tenantId,
    p_from: from,
    p_to: to,
    p_branch_id: branchId,
  })
  if (error) {
    console.error('[pos.today.sales_days]', error.code, error.message)
    return null
  }
  const rows = ((data as { days?: SalesDayRow[] } | null)?.days ?? []) as SalesDayRow[]
  return rows.map((row) => ({
    day: row.day,
    salesCents: num(row.sales_cents),
    surchargeCents: num(row.surcharge_cents),
    tipCents: num(row.tip_cents),
    payments: num(row.payments),
    tables: num(row.tables),
    people: num(row.people),
    consumptionCents: num(row.consumption_cents),
    counterSales: num(row.counter ?? 0),
    counterCents: num(row.counter_cents ?? 0),
    discountCents: num(row.discount_cents),
    depositCents: num(row.deposit_cents),
  }))
}
