import 'server-only'
import { todayInCordoba } from './date-presets'
import { type EventMenu, parseEventMenu } from './event-menu'

/**
 * Lecturas del menú a elegir de un evento (ver `lib/salon/event-menu.ts`), con la sesión de quien carga: los formatos y
 * las reservas los lee cualquiera del equipo (`set_select_member`, `sr_select_member`).
 */

// biome-ignore lint/suspicious/noExplicitAny: <generated types pending>
type SBAny = any

export type EventMenuInfo = { eventId: string; templateId: string | null; menu: EventMenu | null }

/** El formato y el menú de cada evento pedido (los que no son de este bar no vuelven). */
export async function getEventMenus(
  supabase: SBAny,
  tenantId: string,
  eventIds: ReadonlyArray<string>,
): Promise<Map<string, EventMenuInfo>> {
  const ids = [...new Set(eventIds.filter(Boolean))]
  const out = new Map<string, EventMenuInfo>()
  if (ids.length === 0) return out
  const { data, error } = await supabase
    .from('scheduled_events')
    .select('id, template_id, template:scheduled_event_templates(menu)')
    .eq('tenant_id', tenantId)
    .in('id', ids)
  if (error) {
    console.error('[salon.getEventMenus]', { tenantId, code: error.code })
    throw new Error('No pudimos leer el menú del evento.')
  }
  for (const row of (data as Array<{
    id: string
    template_id: string | null
    template: { menu: unknown } | Array<{ menu: unknown }> | null
  }> | null) ?? []) {
    const template = Array.isArray(row.template) ? (row.template[0] ?? null) : row.template
    out.set(row.id, {
      eventId: row.id,
      templateId: row.template_id,
      menu: parseEventMenu(template?.menu ?? null),
    })
  }
  return out
}

/**
 * Lo que ya eligieron las reservas en pie de las fechas que vienen de un formato: lo que el editor no deja sacar del
 * menú. Las fechas pasadas no frenan nada (lo guardado conserva sus nombres).
 */
export async function listTemplateMenuChoices(
  supabase: SBAny,
  tenantId: string,
  templateId: string,
): Promise<Array<{ status: string; menu_choices: unknown }>> {
  const { data: events, error: eventsError } = await supabase
    .from('scheduled_events')
    .select('id')
    .eq('tenant_id', tenantId)
    .eq('template_id', templateId)
    .gte('event_date', todayInCordoba())
  if (eventsError) throw new Error('No pudimos leer las fechas del formato.')
  const ids = ((events ?? []) as Array<{ id: string }>).map((e) => e.id)
  if (ids.length === 0) return []
  const { data, error } = await supabase
    .from('salon_reservations')
    .select('status, menu_choices')
    .eq('tenant_id', tenantId)
    .in('scheduled_event_id', ids)
    .not('menu_choices', 'is', null)
  if (error) throw new Error('No pudimos leer lo que ya eligieron las reservas.')
  return (data ?? []) as Array<{ status: string; menu_choices: unknown }>
}
