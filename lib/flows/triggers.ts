import 'server-only'
import { formatInTimeZone, fromZonedTime } from 'date-fns-tz'
import { enqueueJob } from '@/lib/jobs/queue'
import { createServiceClient } from '@/lib/supabase/service'
import type { Database, FlowTriggerType } from '@/types/database'
import { BAR_TIMEZONE, canSendBirthdays } from './send-window'

type FlowRow = Database['public']['Tables']['flows']['Row']

const TZ = BAR_TIMEZONE

// Recorre flows activos por tipo y encola jobs `start_flow` para cada
// (flow, customer) que cumpla el criterio. Cada uno entra una vez por ocasión
// (un cumpleaños, cada vez que deja de venir, un evento): lo decide
// `flow_already_enrolled` en la base, tanto al elegir candidatos como en
// start_flow_for_customer.
export async function evaluateTimeTriggers(
  triggerTypes: FlowTriggerType[] = ['customer_inactive', 'birthday', 'event_starting'],
  now: Date = new Date(),
): Promise<{ enqueued: number }> {
  const service = createServiceClient()
  let enqueued = 0
  for (const type of triggerTypes) {
    const { data: flows } = await service
      .from('flows')
      .select('*')
      .eq('trigger_type', type)
      .eq('active', true)
    for (const flow of (flows ?? []) as FlowRow[]) {
      enqueued += await evaluateOneFlow(flow, now)
    }
  }
  return { enqueued }
}

async function evaluateOneFlow(flow: FlowRow, now: Date): Promise<number> {
  const service = createServiceClient()
  const config = flow.trigger_config as Record<string, unknown>
  let candidates: Array<{ customer_id: string; context?: EventStart['context'] }> = []

  if (flow.trigger_type === 'customer_inactive') {
    const days = Number(config.days ?? 0)
    if (!Number.isFinite(days) || days < 1) return 0
    const { data, error } = await service.rpc('customers_for_inactive_flow', {
      p_flow_id: flow.id,
      p_days: days,
    })
    if (error) console.error('[flows.triggers.inactive]', { flow: flow.id, code: error.code })
    candidates = data ?? []
  } else if (flow.trigger_type === 'birthday') {
    // Desde la hora que eligió el bar y nunca de noche. Quiénes son los de hoy lo dice la base, con el mismo reloj.
    const { data: tenant } = await service
      .from('tenants')
      .select('timezone')
      .eq('id', flow.tenant_id)
      .maybeSingle()
    if (!canSendBirthdays(config, now, tenant?.timezone)) return 0
    const { data, error } = await service.rpc('customers_for_birthday_flow', {
      p_flow_id: flow.id,
    })
    // Vuelve a preguntar en 15 minutos, hasta las 21: un tropiezo no le cuesta el día a nadie. Pero que quede dicho.
    if (error) console.error('[flows.triggers.birthday]', { flow: flow.id, code: error.code })
    candidates = data ?? []
  } else if (flow.trigger_type === 'event_starting') {
    const hoursBefore = Number(config.hours_before ?? 24)
    candidates = await customersForEventStarting(flow, hoursBefore)
  }

  for (const c of candidates) {
    await enqueueJob({
      tenantId: flow.tenant_id,
      kind: 'start_flow',
      // Con el evento en el contexto, la base sabe que ya le avisó de ese y no lo repite.
      payload: {
        flow_id: flow.id,
        customer_id: c.customer_id,
        ...(c.context ? { context: c.context } : {}),
      },
    })
  }
  return candidates.length
}

type EventStart = {
  customer_id: string
  /** `event_at`: cuándo empieza. El motor no manda un aviso con el evento empezado (`hold.ts`). */
  context: { scheduled_event_id: string; event_at?: string }
}

/**
 * Quiénes faltan avisar, una vez por cliente y por evento. `already` son los (cliente, evento) que ya entraron. Puro.
 */
export function pendingEventStarts(
  reservations: ReadonlyArray<{ customer_id: string | null; scheduled_event_id: string | null }>,
  already: ReadonlySet<string>,
  startsAt: ReadonlyMap<string, Date> = new Map(),
): EventStart[] {
  const seen = new Set<string>()
  const out: EventStart[] = []
  for (const r of reservations) {
    if (!r.customer_id || !r.scheduled_event_id) continue
    const key = `${r.customer_id}:${r.scheduled_event_id}`
    if (seen.has(key) || already.has(key)) continue
    seen.add(key)
    const starts = startsAt.get(r.scheduled_event_id)
    out.push({
      customer_id: r.customer_id,
      context: {
        scheduled_event_id: r.scheduled_event_id,
        ...(starts ? { event_at: starts.toISOString() } : {}),
      },
    })
  }
  return out
}

// Clientes con reserva (con CRM) para un evento del calendario que arranca en
// ~hoursBefore. Los scheduled_events guardan fecha + hora local, así que
// computamos el instante de inicio en el reloj del bar (TZ Córdoba).
async function customersForEventStarting(
  flow: FlowRow,
  hoursBefore: number,
): Promise<EventStart[]> {
  const service = createServiceClient()
  const now = Date.now()
  const lower = new Date(now + (hoursBefore - 1) * 3600_000)
  const upper = new Date(now + hoursBefore * 3600_000)

  // La ventana abarca a lo sumo 2 fechas locales.
  const dates = Array.from(
    new Set([formatInTimeZone(lower, TZ, 'yyyy-MM-dd'), formatInTimeZone(upper, TZ, 'yyyy-MM-dd')]),
  )
  const { data: scheduled } = await service
    .from('scheduled_events')
    .select('id, event_date, starts_at_local')
    .eq('tenant_id', flow.tenant_id)
    .in('event_date', dates)
  const startsAt = new Map<string, Date>()
  for (const e of scheduled ?? []) {
    const start = fromZonedTime(`${e.event_date}T${e.starts_at_local}`, TZ)
    if (start >= lower && start <= upper) startsAt.set(e.id, start)
  }
  const eventIds = [...startsAt.keys()]
  if (eventIds.length === 0) return []

  const { data } = await service
    .from('salon_reservations')
    .select('customer_id, scheduled_event_id')
    .eq('tenant_id', flow.tenant_id)
    .in('scheduled_event_id', eventIds)
    .not('customer_id', 'is', null)
    .in('status', ['pending', 'arrived', 'seated'])
    .limit(1000)
  const rows = data ?? []
  const customerIds = [
    ...new Set(rows.map((r) => r.customer_id).filter((id): id is string => !!id)),
  ]
  if (customerIds.length === 0) return []

  // El cron pasa varias veces por el mismo plazo: a quien ya se le avisó de ese evento no se le encola otra vez.
  const { data: started } = await service
    .from('flow_executions')
    .select('customer_id, context')
    .eq('tenant_id', flow.tenant_id)
    .eq('flow_id', flow.id)
    .in('customer_id', customerIds)
  const already = new Set<string>()
  for (const e of started ?? []) {
    const context = e.context as { scheduled_event_id?: unknown } | null
    if (typeof context?.scheduled_event_id === 'string') {
      already.add(`${e.customer_id}:${context.scheduled_event_id}`)
    }
  }
  return pendingEventStarts(rows, already, startsAt)
}
