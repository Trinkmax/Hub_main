import 'server-only'
import { createClient } from '@/lib/supabase/server'
import { type EventPriceOption, priceOptionFrom } from './guest-price'
import type { ScheduledEventWithTemplate } from './queries'

/**
 * Lecturas del precio del cine para cargar una reserva (ver `lib/salon/guest-price.ts`), con la sesión de quien carga:
 * la política `event_experiences_reservations_select` deja leer las películas a quien tiene el permiso de reservas.
 */

// biome-ignore lint/suspicious/noExplicitAny: <generated types pending>
type SBAny = any

/**
 * Las películas con descuento para quien vuelve, por formato del calendario. Si no se pueden leer, vacío: el
 * formulario sigue andando sin ofrecer el precio (el de siempre).
 */
export async function listPriceOptionsByTemplate(
  supabase: SBAny,
  tenantId: string,
  templateIds: ReadonlyArray<string>,
): Promise<Map<string, EventPriceOption>> {
  const ids = [...new Set(templateIds)]
  if (ids.length === 0) return new Map()
  const { data, error } = await supabase
    .from('event_experiences')
    .select('template_id, price_cents, return_discount_cents')
    .eq('tenant_id', tenantId)
    .in('template_id', ids)
    .not('return_discount_cents', 'is', null)
  if (error) {
    console.error('[salon.listPriceOptionsByTemplate]', { tenantId, code: error.code })
    return new Map()
  }
  const options = new Map<string, EventPriceOption>()
  for (const row of (data as Array<{
    template_id: string
    price_cents: number | string
    return_discount_cents: number | string | null
  }> | null) ?? []) {
    const option = priceOptionFrom(row)
    if (option) options.set(row.template_id, option)
  }
  return options
}

/** Los mismos eventos con el precio de su película, para el formulario de reserva. */
export async function withEventPricing(
  tenantId: string,
  events: ScheduledEventWithTemplate[],
): Promise<ScheduledEventWithTemplate[]> {
  const templateIds = events.flatMap((event) => (event.template_id ? [event.template_id] : []))
  if (templateIds.length === 0) return events
  const options = await listPriceOptionsByTemplate(await createClient(), tenantId, templateIds)
  if (options.size === 0) return events
  return events.map((event) => ({
    ...event,
    price_option: event.template_id ? (options.get(event.template_id) ?? null) : null,
  }))
}

/** El precio de la película de una función (para validar lo que manda el formulario). */
export async function getEventPriceOption(
  supabase: SBAny,
  tenantId: string,
  eventId: string,
): Promise<EventPriceOption | null> {
  const { data: event } = await supabase
    .from('scheduled_events')
    .select('template_id')
    .eq('tenant_id', tenantId)
    .eq('id', eventId)
    .maybeSingle()
  const templateId = (event as { template_id: string | null } | null)?.template_id ?? null
  if (!templateId) return null
  const options = await listPriceOptionsByTemplate(supabase, tenantId, [templateId])
  return options.get(templateId) ?? null
}
