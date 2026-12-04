import 'server-only'
import { isIP } from 'node:net'
import { decryptToken } from '@/lib/meta/crypto'
import { graphUrl } from '@/lib/meta/env'
import { MetaApiError } from '@/lib/meta/errors'
import { metaFetch } from '@/lib/meta/http'
import { createServiceClient } from '@/lib/supabase/service'
import { purchaseEventId } from './purchase-id'

/**
 * La compra, contada a Meta desde el servidor (API de conversiones), además del píxel del navegador.
 *
 * Por qué las dos: con el píxel solo se pierde a quien paga y cierra Mercado Pago sin volver, a quien paga por transferencia
 * y a quien tiene un bloqueador, y Nacho Badra necesita saber cuánto le cuesta cada compra (02/12/2026). Las dos llevan el
 * mismo id (`purchaseEventId`): Meta cuenta una.
 *
 * Qué se le manda: qué se compró, cuánto vale y lo que el píxel ya ve (el navegador, la IP y sus dos cookies). Ni el nombre
 * ni el teléfono, ni el id del pedido, que abre la entrada. Nunca frena un pago: se llama después de contestar, y lo que no salga lo reintenta la conciliación de cada
 * 15 minutos.
 */

// biome-ignore lint/suspicious/noExplicitAny: columnas nuevas, sin tipos generados todavía
type SBAny = any

const TIMEOUT_MS = 8_000
/** Meta acepta eventos de hasta 7 días; pasado un margen, no se insiste. */
const MAX_AGE_MS = 6 * 24 * 60 * 60_000

type ServerEvent = {
  event_name: 'Purchase' | 'PageView'
  event_time: number
  event_id: string
  event_source_url: string
  action_source: 'website'
  user_data: {
    client_ip_address?: string
    client_user_agent: string
    fbp?: string
    fbc?: string
  }
  custom_data?: Record<string, unknown>
}

export async function postMetaEvent(
  pixelId: string,
  accessToken: string,
  event: ServerEvent,
): Promise<void> {
  const result = await metaFetch<{ events_received?: number }>(graphUrl(`${pixelId}/events`), {
    method: 'POST',
    accessToken,
    body: { data: [event] },
    timeoutMs: TIMEOUT_MS,
  })
  if (!result || Number(result.events_received ?? 0) < 1) {
    throw new Error('Meta no contó el evento.')
  }
}

/** Por qué Meta no quiso, en castellano y sin nada del token. */
export function metaEventError(error: unknown): string {
  if (error instanceof MetaApiError) {
    if (error.code === 190) return 'El token venció o no es válido. Generá uno nuevo.'
    if (error.code === 200 || error.code === 10) {
      return 'Ese token no tiene permiso para este píxel.'
    }
    if (error.code === 100) {
      return 'Meta no reconoce ese píxel con ese token. Revisá que los dos sean de la misma cuenta.'
    }
    return `Meta contestó un error (${error.code ?? error.status}).`
  }
  return 'Meta no contestó.'
}

type OrderRow = {
  id: string
  title: string
  status: string
  party_size: number
  full_price_cents: number | string
  paid_at: string | null
  client_ip: string | null
  client_user_agent: string | null
  source_url: string | null
  meta_fbp: string | null
  meta_fbc: string | null
  meta_purchase_at: string | null
  experience: { slug: string } | { slug: string }[] | null
}

const ORDER_COLUMNS =
  'id, title, status, party_size, full_price_cents, paid_at, client_ip, client_user_agent, source_url, meta_fbp, meta_fbc, meta_purchase_at, experience:event_experiences(slug)'

/** El evento de una compra. `null` si no se puede mandar (no se sabe desde qué navegador, o es muy vieja). Puro. */
export function purchaseEvent(order: OrderRow, now: number): ServerEvent | null {
  const paidAt = order.paid_at ? Date.parse(order.paid_at) : Number.NaN
  if (order.status !== 'approved' || !Number.isFinite(paidAt) || now - paidAt > MAX_AGE_MS) {
    return null
  }
  // Meta los exige para una compra hecha en un sitio: sin eso, la rechaza.
  if (!order.client_user_agent || !order.source_url) return null
  const experience = Array.isArray(order.experience) ? order.experience[0] : order.experience
  const people = Math.max(1, Number(order.party_size))
  return {
    event_name: 'Purchase',
    // Nunca en el futuro: con el reloj de Mercado Pago un poco adelantado, Meta la rechazaría.
    event_time: Math.floor(Math.min(paidAt, now) / 1000),
    event_id: purchaseEventId(order.id),
    event_source_url: order.source_url,
    action_source: 'website',
    user_data: {
      client_user_agent: order.client_user_agent,
      ...(order.client_ip && isIP(order.client_ip) ? { client_ip_address: order.client_ip } : {}),
      ...(order.meta_fbp ? { fbp: order.meta_fbp } : {}),
      ...(order.meta_fbc ? { fbc: order.meta_fbc } : {}),
    },
    custom_data: {
      currency: 'ARS',
      // Lo que vale la compra entera, no solo la seña de hoy: es lo que el anuncio trajo.
      value: (Number(order.full_price_cents) * people) / 100,
      content_ids: [experience?.slug ?? 'entrada'],
      content_name: order.title,
      content_type: 'product',
      num_items: people,
    },
  }
}

export type MetaPurchaseOutcome = 'sent' | 'skipped' | 'failed'

/** Le avisa a Meta de una compra paga. Nunca tira: lo que falla queda anotado para el dueño y se reintenta. */
export async function sendMetaPurchase(
  tenantId: string,
  orderId: string,
  now: number = Date.now(),
): Promise<MetaPurchaseOutcome> {
  try {
    const service = createServiceClient() as SBAny
    const { data: settings } = await service
      .from('ticketing_settings')
      .select('meta_pixel_id, meta_capi_token_enc')
      .eq('tenant_id', tenantId)
      .maybeSingle()
    if (!settings?.meta_pixel_id || !settings.meta_capi_token_enc) return 'skipped'

    const { data: order } = await service
      .from('ticket_orders')
      .select(ORDER_COLUMNS)
      .eq('tenant_id', tenantId)
      .eq('id', orderId)
      .maybeSingle()
    if (!order || (order as OrderRow).meta_purchase_at) return 'skipped'
    const event = purchaseEvent(order as OrderRow, now)
    if (!event) return 'skipped'

    const token = await decryptToken(settings.meta_capi_token_enc)
    try {
      await postMetaEvent(settings.meta_pixel_id, token, event)
    } catch (error) {
      console.error('[ticketing.metaPurchase]', {
        tenantId,
        orderId,
        error: error instanceof MetaApiError ? `${error.status}/${error.code ?? ''}` : 'network',
      })
      await service
        .from('ticketing_settings')
        .update({ meta_capi_error: metaEventError(error) })
        .eq('tenant_id', tenantId)
      return 'failed'
    }

    const sentAt = new Date(now).toISOString()
    await Promise.all([
      service
        .from('ticket_orders')
        .update({ meta_purchase_at: sentAt })
        .eq('tenant_id', tenantId)
        .eq('id', orderId),
      service
        .from('ticketing_settings')
        .update({ meta_capi_ok_at: sentAt, meta_capi_error: null })
        .eq('tenant_id', tenantId),
    ])
    return 'sent'
  } catch (error) {
    console.error('[ticketing.metaPurchase] inesperado', {
      tenantId,
      orderId,
      error: error instanceof Error ? error.name : 'unknown',
    })
    return 'failed'
  }
}

/**
 * Las compras pagas que Meta todavía no aceptó (Meta caído, un token vencido que ya se cambió): se reintentan con la
 * conciliación de cada 15 minutos. El id sale del pedido, así que mandarla dos veces no la cuenta dos veces.
 */
export async function retryMetaPurchases(
  limit = 30,
  now: number = Date.now(),
): Promise<{ checked: number; sent: number }> {
  const service = createServiceClient() as SBAny
  const { data: tenants, error: tenantsError } = await service
    .from('ticketing_settings')
    .select('tenant_id')
    .not('meta_capi_token_enc', 'is', null)
  if (tenantsError || !tenants?.length) return { checked: 0, sent: 0 }
  const { data, error } = await service
    .from('ticket_orders')
    .select('id, tenant_id')
    .in(
      'tenant_id',
      (tenants as Array<{ tenant_id: string }>).map((row) => row.tenant_id),
    )
    .eq('status', 'approved')
    .is('meta_purchase_at', null)
    .not('client_user_agent', 'is', null)
    .gt('paid_at', new Date(now - 2 * 24 * 60 * 60_000).toISOString())
    // La recién pagada la está mandando quien la cobró.
    .lt('paid_at', new Date(now - 2 * 60_000).toISOString())
    .order('paid_at', { ascending: true })
    .limit(limit)
  if (error) {
    console.error('[ticketing.metaPurchase.retry]', { code: error.code })
    return { checked: 0, sent: 0 }
  }
  const rows = (data as Array<{ id: string; tenant_id: string }> | null) ?? []
  let sent = 0
  const broken = new Set<string>()
  for (const row of rows) {
    // Si Meta le rechaza una a un bar, las demás van a fallar por lo mismo: hasta la próxima vuelta.
    if (broken.has(row.tenant_id)) continue
    const outcome = await sendMetaPurchase(row.tenant_id, row.id, now)
    if (outcome === 'sent') sent += 1
    if (outcome === 'failed') broken.add(row.tenant_id)
  }
  return { checked: rows.length, sent }
}
