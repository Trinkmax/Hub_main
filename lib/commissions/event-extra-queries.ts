import 'server-only'
import type { CommissionBreakdownEntry, ScheduledEventWithTemplate } from '@/lib/salon/queries'
import { createClient } from '@/lib/supabase/server'
import { formatTime } from '@/lib/ticketing/dates'
import {
  type EventExtra,
  type ExtraFunction,
  groupManagerExtras,
  type ManagerExtra,
  parseEventExtra,
} from './event-extra'

/**
 * Lecturas del extra por función llena, con la sesión de quien mira: `public.event_extras` deja pasar a quien vende
 * online, a quien ve sus propias comisiones o las de todos y a quien carga la pauta.
 */

// biome-ignore lint/suspicious/noExplicitAny: función nueva, sin tipos generados todavía
type SBAny = any

/**
 * El extra de varias funciones, por id. Si no se puede leer, vacío: las pantallas que lo usan siguen andando sin esa
 * línea, que es una explicación y no la plata.
 */
export async function listEventExtras(
  tenantId: string,
  eventIds: ReadonlyArray<string>,
): Promise<Map<string, EventExtra>> {
  const ids = [...new Set(eventIds)]
  if (ids.length === 0) return new Map()
  const supabase = (await createClient()) as SBAny
  const { data, error } = await supabase.rpc('event_extras', {
    p_tenant_id: tenantId,
    p_event_ids: ids,
  })
  if (error) {
    // 42501: quien carga reservas puede no tener ninguno de esos permisos. No es una falla.
    if (error.code !== '42501') {
      console.error('[commissions.listEventExtras]', { tenantId, code: error.code })
    }
    return new Map()
  }
  return new Map(
    ((data as Array<Record<string, unknown>> | null) ?? []).map((row) => {
      const extra = parseEventExtra(row)
      return [extra.eventId, extra]
    }),
  )
}

/**
 * Los mismos eventos con su extra por función llena, para que la comisión estimada de una reserva no prometa un extra que
 * después no se paga. Quien no puede ver esos números los recibe como estaban.
 */
export async function withEventExtras(
  tenantId: string,
  events: ScheduledEventWithTemplate[],
): Promise<ScheduledEventWithTemplate[]> {
  const extras = await listEventExtras(
    tenantId,
    events.map((event) => event.id),
  )
  return extras.size === 0
    ? events
    : events.map((event) => ({ ...event, extra: extras.get(event.id) ?? null }))
}

/**
 * Las funciones con condiciones en las que este gestor tiene comisiones en el período: qué se cumplió, qué no y cuánto
 * sumó. Son pocas (las películas del mes), y responden la pregunta que traen las dos partes: «¿por qué acá hay extra y
 * acá no?».
 */
export async function listManagerExtras(opts: {
  tenantId: string
  entries: ReadonlyArray<CommissionBreakdownEntry>
  /** Hoy en el bar, YYYY-MM-DD. */
  today: string
}): Promise<ManagerExtra[]> {
  const ids = [
    ...new Set(
      opts.entries.flatMap((e) =>
        e.reservation.scheduled_event_id ? [e.reservation.scheduled_event_id] : [],
      ),
    ),
  ]
  const extras = await listEventExtras(opts.tenantId, ids)
  const ruled = ids.filter((id) => extras.get(id)?.ruled)
  if (ruled.length === 0) return []

  const supabase = (await createClient()) as SBAny
  const { data, error } = await supabase
    .from('scheduled_events')
    .select(
      'id, event_date, starts_at_local, branch_id, name_override, template:scheduled_event_templates(name)',
    )
    .eq('tenant_id', opts.tenantId)
    .in('id', ruled)
  if (error) {
    console.error('[commissions.listManagerExtras]', { tenantId: opts.tenantId, code: error.code })
    return []
  }
  const functions = ((data as Array<Record<string, unknown>> | null) ?? []).map(
    (row): ExtraFunction => {
      const template = (Array.isArray(row.template) ? row.template[0] : row.template) as {
        name?: string
      } | null
      return {
        eventId: String(row.id),
        title: String(row.name_override ?? template?.name ?? 'Evento'),
        date: String(row.event_date),
        time: formatTime(String(row.starts_at_local)),
        branchId: (row.branch_id as string | null) ?? null,
      }
    },
  )
  return groupManagerExtras({ functions, extras, entries: opts.entries, today: opts.today })
}
