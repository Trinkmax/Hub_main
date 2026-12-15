import 'server-only'
import { createHash } from 'node:crypto'
import { isIP } from 'node:net'
import { decryptToken } from '@/lib/meta/crypto'
import { graphUrl } from '@/lib/meta/env'
import { MetaApiError } from '@/lib/meta/errors'
import { metaFetch } from '@/lib/meta/http'
import { createServiceClient } from '@/lib/supabase/service'
import { ticketContent } from './pixel'
import { purchaseEventId } from './purchase-id'

/**
 * La compra, contada a Meta desde el servidor (API de conversiones), además del píxel del navegador.
 *
 * Por qué las dos: con el píxel solo se pierde a quien paga y cierra Mercado Pago sin volver, a quien paga por transferencia
 * y a quien tiene un bloqueador, y Nacho Badra necesita saber cuánto le cuesta cada compra (02/12/2026). Las dos llevan el
 * mismo id (`purchaseEventId`): Meta cuenta una.
 *
 * Qué se le manda: qué se compró (la película, con su nombre y su serie), cuánto vale y lo que el píxel ya ve (el navegador, la
 * IP y sus dos cookies). Ni el nombre ni el teléfono, ni el id del pedido, que abre la entrada. Nunca frena un pago: se llama
 * después de contestar, y lo que no salga lo reintenta la conciliación de cada 15 minutos.
 *
 * Una conversión por película (pedido de Nacho Badra, 14/12/2026: «cuando alguien compre Coraline, que Meta lo pueda tomar»):
 * la compra va con la dirección de la película, sin parámetros, igual que la del navegador. En Meta se arma con «URL contiene
 * /entradas/<bar>/<película>», antes de su primera venta (Marketing › Píxel da la dirección de cada una).
 */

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
    external_id?: string
  }
  custom_data?: Record<string, unknown>
}

export async function postMetaEvent(
  pixelId: string,
  accessToken: string,
  event: ServerEvent,
  /** El código de «Eventos de prueba» de Meta: el evento aparece ahí al toque. Solo para probar. */
  testCode?: string,
): Promise<void> {
  const result = await metaFetch<{ events_received?: number }>(graphUrl(`${pixelId}/events`), {
    method: 'POST',
    accessToken,
    body: { data: [event], ...(testCode ? { test_event_code: testCode } : {}) },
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

/** Por qué Meta no aceptó la compra de prueba, en castellano. */
export function metaTestError(error: unknown): string {
  // Un código de prueba vencido o mal copiado Meta lo contesta como un parámetro inválido.
  if (error instanceof MetaApiError && error.code === 100) {
    return 'Meta no aceptó la prueba. Copiá de nuevo el código de «Eventos de prueba»: cambia cada vez que se abre.'
  }
  return metaEventError(error)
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
  experience: ExperienceRef | ExperienceRef[] | null
}

type ExperienceRef = { slug: string; series?: string | null }

const ORDER_COLUMNS =
  'id, title, status, party_size, full_price_cents, paid_at, client_ip, client_user_agent, source_url, meta_fbp, meta_fbc, meta_purchase_at, experience:event_experiences(slug, series)'

/**
 * La página de lo que se compró, sin parámetros: la fecha, el anuncio y el clic ya viajan aparte (`fbc`), y así una regla
 * «URL contiene /entradas/hub/coraline» en Meta agarra todas las compras de Coraline. `null` si no es una dirección.
 */
export function pageOf(url: string): string | null {
  try {
    const page = new URL(url)
    if (page.protocol !== 'https:' && page.protocol !== 'http:') return null
    page.search = ''
    page.hash = ''
    return page.href
  } catch {
    return null
  }
}

/**
 * ¿Con lo que se guardó del navegador, Meta puede usar esta compra? Hace falta la página y el navegador (los exige para una
 * compra hecha en un sitio) y algo más con qué reconocerla: la IP o una de las cookies del píxel. Con el navegador solo la da por
 * inválida. Puro: lo usan el envío y la cuenta por película de Marketing › Píxel.
 */
export function canSendPurchase(order: {
  client_user_agent: string | null
  source_url: string | null
  client_ip: string | null
  meta_fbp: string | null
  meta_fbc: string | null
}): boolean {
  if (!order.client_user_agent || !order.source_url || !pageOf(order.source_url)) return false
  return Boolean((order.client_ip && isIP(order.client_ip)) || order.meta_fbp || order.meta_fbc)
}

/** El evento de una compra. `null` si no se puede mandar (no se sabe desde qué navegador, o es muy vieja). Puro. */
export function purchaseEvent(order: OrderRow, now: number): ServerEvent | null {
  const paidAt = order.paid_at ? Date.parse(order.paid_at) : Number.NaN
  if (order.status !== 'approved' || !Number.isFinite(paidAt) || now - paidAt > MAX_AGE_MS) {
    return null
  }
  // Sin la página, el navegador y algo con qué reconocerla, Meta la rechaza o la da por inválida (y el reintento rebotaría).
  const page = order.source_url ? pageOf(order.source_url) : null
  if (!order.client_user_agent || !page || !canSendPurchase(order)) return null
  const ip = order.client_ip && isIP(order.client_ip) ? order.client_ip : null
  const experience = Array.isArray(order.experience) ? order.experience[0] : order.experience
  return {
    event_name: 'Purchase',
    // Nunca en el futuro: con el reloj de Mercado Pago un poco adelantado, Meta la rechazaría.
    event_time: Math.floor(Math.min(paidAt, now) / 1000),
    event_id: purchaseEventId(order.id),
    event_source_url: page,
    action_source: 'website',
    user_data: {
      client_user_agent: order.client_user_agent,
      ...(ip ? { client_ip_address: ip } : {}),
      ...(order.meta_fbp ? { fbp: order.meta_fbp } : {}),
      ...(order.meta_fbc ? { fbc: order.meta_fbc } : {}),
    },
    // Lo que vale la compra entera, no solo la seña de hoy: es lo que el anuncio trajo.
    custom_data: ticketContent({
      slug: experience?.slug ?? 'entrada',
      title: order.title,
      priceCents: Number(order.full_price_cents),
      people: Math.max(1, Number(order.party_size)),
      category: experience?.series ?? null,
    }),
  }
}

/**
 * Una compra de prueba, para verla llegar en «Eventos de prueba» de Meta (Marketing › Píxel › «Probar»). Va como una compra
 * de verdad (Meta no descarta las de prueba: las suma a sus totales), pero sin nada de nadie: ni IP ni cookies, así que no se
 * le puede atribuir a ningún anuncio. Con el navegador solo Meta la daría por inválida: lleva un `external_id` inventado para
 * la prueba, que no es de ninguna persona. Puro.
 */
export function testPurchaseEvent(input: {
  /** La página de la película, igual que en una compra de verdad. */
  pageUrl: string
  userAgent: string
  slug: string
  title: string
  category: string | null
  priceCents: number
  people: number
  id: string
  now: number
}): ServerEvent {
  return {
    event_name: 'Purchase',
    event_time: Math.floor(input.now / 1000),
    event_id: `prueba-${input.id}`,
    event_source_url: input.pageUrl,
    action_source: 'website',
    user_data: {
      client_user_agent: input.userAgent,
      external_id: createHash('sha256').update(`prueba:${input.id}`).digest('hex'),
    },
    custom_data: ticketContent({
      slug: input.slug,
      title: input.title,
      priceCents: input.priceCents,
      people: input.people,
      category: input.category,
    }),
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
    const service = createServiceClient()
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

    // Se la reserva antes de mandarla: el cobro, la conciliación de cada 15 minutos y el envío al conectar el token pueden
    // agarrar la misma compra a la vez, y Meta solo junta dos avisos iguales si uno es del navegador. Solo sigue quien la
    // reservó; si Meta no la acepta, se suelta para el reintento. (Si el proceso se cae justo en el medio, esa compra queda
    // como avisada sin haber salido: es preferible a contarla dos veces.)
    const sentAt = new Date(now).toISOString()
    const { data: claimed, error: claimError } = await service
      .from('ticket_orders')
      .update({ meta_purchase_at: sentAt })
      .eq('tenant_id', tenantId)
      .eq('id', orderId)
      .is('meta_purchase_at', null)
      .select('id')
    if (claimError) {
      console.error('[ticketing.metaPurchase] reservar', {
        tenantId,
        orderId,
        code: claimError.code,
      })
      return 'failed'
    }
    if (!claimed?.length) return 'skipped'

    try {
      await postMetaEvent(settings.meta_pixel_id, token, event)
    } catch (error) {
      console.error('[ticketing.metaPurchase]', {
        tenantId,
        orderId,
        error: error instanceof MetaApiError ? `${error.status}/${error.code ?? ''}` : 'network',
      })
      await Promise.all([
        service
          .from('ticket_orders')
          .update({ meta_purchase_at: null })
          .eq('tenant_id', tenantId)
          .eq('id', orderId)
          .eq('meta_purchase_at', sentAt),
        service
          .from('ticketing_settings')
          .update({ meta_capi_error: metaEventError(error) })
          .eq('tenant_id', tenantId),
      ])
      return 'failed'
    }

    await service
      .from('ticketing_settings')
      .update({ meta_capi_ok_at: sentAt, meta_capi_error: null })
      .eq('tenant_id', tenantId)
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

/** Hasta cuándo atrás se le manda a Meta una compra que quedó sin avisar: dentro de las 48 horas en que junta los dos avisos. */
export const RETRY_WINDOW_MS = 2 * 24 * 60 * 60_000

/** Las compras pagas de los bares que todavía no le llegaron a Meta, de las últimas 48 horas. */
function pendingOrders(
  service: ReturnType<typeof createServiceClient>,
  tenantIds: string[],
  now: number,
  options?: { count: 'exact'; head: true },
) {
  return service
    .from('ticket_orders')
    .select('id, tenant_id', options)
    .in('tenant_id', tenantIds)
    .eq('status', 'approved')
    .is('meta_purchase_at', null)
    .not('client_user_agent', 'is', null)
    .not('source_url', 'is', null)
    .gt('paid_at', new Date(now - RETRY_WINDOW_MS).toISOString())
}

/**
 * Las compras pagas que Meta todavía no aceptó (Meta caído, un token vencido que ya se cambió, o recién se conectó el token):
 * se reintentan con la conciliación de cada 15 minutos y apenas el dueño conecta el token (`tenantId`). El id sale del pedido,
 * así que mandarla dos veces no la cuenta dos veces.
 */
export async function retryMetaPurchases(
  limit = 30,
  now: number = Date.now(),
  tenantId?: string,
): Promise<{ checked: number; sent: number }> {
  const service = createServiceClient()
  let tenantIds = tenantId ? [tenantId] : []
  if (!tenantId) {
    const { data: tenants, error: tenantsError } = await service
      .from('ticketing_settings')
      .select('tenant_id')
      .not('meta_capi_token_enc', 'is', null)
    if (tenantsError || !tenants?.length) return { checked: 0, sent: 0 }
    tenantIds = (tenants as Array<{ tenant_id: string }>).map((row) => row.tenant_id)
  }
  const { data, error } = await pendingOrders(service, tenantIds, now)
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

/** Cuántas compras de un bar le faltan a Meta de las últimas 48 horas: las que salen al conectar el token. */
export async function countPendingMetaPurchases(
  tenantId: string,
  now: number = Date.now(),
): Promise<number> {
  const service = createServiceClient()
  const { count, error } = await pendingOrders(service, [tenantId], now, {
    count: 'exact',
    head: true,
  })
  if (error) {
    console.error('[ticketing.metaPurchase.pending]', { tenantId, code: error.code })
    return 0
  }
  return count ?? 0
}
