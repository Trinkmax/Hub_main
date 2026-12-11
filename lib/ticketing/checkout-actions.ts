'use server'

import { formatInTimeZone } from 'date-fns-tz'
import { cookies, headers } from 'next/headers'
import { getAppUrl } from '@/lib/app-url'
import { getRequestIp } from '@/lib/ip'
import { LANDINGS_HOST } from '@/lib/landings/security'
import { createPreference, mercadoPagoPhone, type PreferenceInput } from '@/lib/mercadopago/client'
import { RateLimitedError, rateLimit } from '@/lib/rate-limit'
import { mealTypeToSave } from '@/lib/salon/segments'
import { createServiceClient } from '@/lib/supabase/service'
import { metaAttribution } from './attribution'
import { partySizeError } from './availability'
import { type CheckoutResult, createOrderErrorMessage } from './checkout-errors'
import { getMercadoPagoCredentials } from './credentials'
import { DEFAULT_TZ, formatShortDate, formatTime } from './dates'
import { centsToMercadoPagoAmount, paymentOptions } from './pricing'
import { getOrderEntry, isOrderExpired, orderHasRoom } from './queries'
import { type CheckoutInput, checkoutSchema, orderIdSchema } from './schemas'
import { reconcileOrder, reconcilePaymentById } from './settle'
import type { OrderEntry, OrderStatus, TicketOrderRow } from './types'
import { viewerIsTeam } from './viewer'
import { classifyTouch, type VisitTouch } from './visit-source'

/**
 * Las acciones de la compra pública: las llama gente SIN cuenta desde
 * /entradas/<bar>/<película>.
 *
 * Usan service_role del lado del server, igual que el resto de lo público del
 * bar (carta, club, landings): validan todo con zod, tienen rate limit por IP
 * y cada escritura pasa por las funciones de la base, que vuelven a chequear
 * cupo, precio y fecha (ticketing_create_order). El navegador nunca ve ni el
 * token de Mercado Pago ni nada del pedido más allá de su id.
 */

// biome-ignore lint/suspicious/noExplicitAny: tablas nuevas, sin tipos generados todavía
type SBAny = any

const MP_DATE = "yyyy-MM-dd'T'HH:mm:ss.SSSxxx"

/**
 * De dónde vino la compra: la página de marketing, de dónde vino la visita (Marketing › Píxel) y, solo si el bar tiene píxel,
 * lo que Meta pide para reconocer el clic de su anuncio. Con sesión del equipo no: es una prueba o una venta hecha por alguien
 * del bar, y Meta aprendería de eso. Es información, no parte de la venta: si algo falla, se compra igual.
 */
async function saveAttribution(
  service: SBAny,
  input: { tenantId: string; orderId: string; source: string | null; touch: VisitTouch | null },
): Promise<void> {
  try {
    const [{ data: landing }, { data: settings }, jar, head, team] = await Promise.all([
      input.source
        ? service
            .from('landing_pages')
            .select('id')
            .eq('tenant_id', input.tenantId)
            .eq('slug', input.source)
            .maybeSingle()
        : Promise.resolve({ data: null }),
      service
        .from('ticketing_settings')
        .select('meta_pixel_id')
        .eq('tenant_id', input.tenantId)
        .maybeSingle(),
      cookies(),
      headers(),
      viewerIsTeam(),
    ])
    const values = {
      ...(landing ? { landing_page_id: landing.id as string } : {}),
      ...(settings?.meta_pixel_id && !team
        ? metaAttribution({
            fbp: jar.get('_fbp')?.value,
            fbc: jar.get('_fbc')?.value,
            referer: head.get('referer'),
            userAgent: head.get('user-agent'),
            now: Date.now(),
          })
        : {}),
    }
    // De dónde vino la visita que terminó en esta compra (Marketing › Píxel). Va en una escritura aparte a propósito: si la
    // base no la acepta, no se pierde lo de arriba, que es lo que usa Meta.
    const visit =
      input.touch && !team ? classifyTouch(input.touch, { landingsHost: LANDINGS_HOST }) : null
    const writes: Array<{ what: string; values: Record<string, unknown> }> = [
      ...(Object.keys(values).length > 0 ? [{ what: 'origen', values }] : []),
      ...(visit
        ? [
            {
              what: 'visita',
              values: {
                visit_channel: visit.channel,
                visit_campaign: visit.campaign,
                visit_ad: visit.ad,
              },
            },
          ]
        : []),
    ]
    const results = await Promise.all(
      writes.map(async (write) => {
        const { error } = await service
          .from('ticket_orders')
          .update(write.values)
          .eq('tenant_id', input.tenantId)
          .eq('id', input.orderId)
        return { what: write.what, error }
      }),
    )
    for (const { what, error } of results) {
      if (error) {
        console.error('[ticketing.checkout] no se guardó de dónde vino', {
          tenantId: input.tenantId,
          orderId: input.orderId,
          what,
          code: error.code,
        })
      }
    }
  } catch (error) {
    console.error('[ticketing.checkout] no se guardó de dónde vino', {
      tenantId: input.tenantId,
      orderId: input.orderId,
      error: error instanceof Error ? error.name : 'unknown',
    })
  }
}

export async function startCheckout(input: CheckoutInput): Promise<CheckoutResult> {
  const ip = await getRequestIp()
  try {
    // Cada intento guarda lugares unos minutos: sin techo, alguien podría
    // vaciar una función a fuerza de pedidos sin pagar.
    rateLimit({ key: `ticket-checkout:${ip}`, limit: 8, windowMs: 10 * 60_000 })
  } catch (e) {
    if (e instanceof RateLimitedError) {
      return { ok: false, message: 'Hiciste muchos intentos seguidos. Esperá unos minutos.' }
    }
    throw e
  }

  const parsed = checkoutSchema.safeParse(input)
  if (!parsed.success) {
    const first = parsed.error.issues[0]
    // Sin los datos (son de la persona): solo qué campo frenó la compra, para
    // ver en los logs si algún campo está trabando ventas.
    console.warn('[ticketing.checkout] datos rechazados', {
      field: first?.path[0]?.toString() ?? null,
    })
    return {
      ok: false,
      message: first?.message ?? 'Revisá los datos.',
      field: first?.path[0]?.toString(),
    }
  }
  const data = parsed.data

  const service = createServiceClient() as SBAny
  const { data: tenant } = await service
    .from('tenants')
    .select('id, slug, name, timezone')
    .eq('slug', data.tenant_slug)
    .maybeSingle()
  if (!tenant) return { ok: false, message: 'No encontramos este bar.' }
  const tz: string = tenant.timezone ?? DEFAULT_TZ

  const [{ data: experience }, { data: event }, creds] = await Promise.all([
    service
      .from('event_experiences')
      .select(
        'id, title, poster_url, published, price_cents, deposit_cents, allow_full_payment, min_party_size, max_party_size',
      )
      .eq('tenant_id', tenant.id)
      .eq('slug', data.experience_slug)
      .maybeSingle(),
    service
      .from('scheduled_events')
      .select('id, starts_at_local, event_date')
      .eq('tenant_id', tenant.id)
      .eq('id', data.event_id)
      .maybeSingle(),
    getMercadoPagoCredentials(tenant.id),
  ])
  if (!experience?.published || !event) {
    return { ok: false, message: 'Esta función ya no está a la venta.', field: 'event_id' }
  }
  if (!creds) {
    return {
      ok: false,
      message: 'Este bar todavía no cobra online. Escribinos por WhatsApp y te reservamos.',
    }
  }
  // La base lo vuelve a controlar (ticketing_create_order); acá es para decir
  // el porqué con los números de la película.
  const partyError = partySizeError(
    data.party_size,
    Number(experience.min_party_size ?? 1),
    Number(experience.max_party_size ?? 30),
  )
  if (partyError) return { ok: false, message: partyError, field: 'party_size' }
  // Película que se reserva solo con seña: también lo controla la base.
  const options = paymentOptions({
    priceCents: Number(experience.price_cents),
    depositCents: Number(experience.deposit_cents),
    allowFullPayment: experience.allow_full_payment !== false,
  })
  if (data.option === 'full' && !options.full) {
    return { ok: false, message: 'Se reserva con seña.', field: 'option' }
  }

  const { data: created, error: createError } = await service.rpc('ticketing_create_order', {
    p_tenant_id: tenant.id,
    p_experience_id: experience.id,
    p_event_id: event.id,
    p_party_size: data.party_size,
    p_option: data.option,
    p_guest_name: data.guest_name,
    p_guest_phone: data.guest_phone,
    p_marketing_opt_in: data.marketing_opt_in,
    p_client_ip: ip,
    // El servicio sale de la hora del evento (R2 de docs/reservas.md): Cine
    // y degustación a las 21:00 es cena y cobra la tarifa de cena.
    p_meal_type: mealTypeToSave('dinner', { starts_at_local: event.starts_at_local }),
  })
  if (createError) {
    const result = createOrderErrorMessage(createError.message ?? '', createError.details ?? null)
    if (!result.ok && result.unexpected) {
      // El mensaje de Postgres no trae la fila (eso va en details, con el
      // nombre y el teléfono): se puede loguear.
      console.error('[ticketing.checkout] no se pudo guardar el lugar', {
        tenantId: tenant.id,
        eventId: event.id,
        code: createError.code ?? null,
        message: createError.message ?? null,
      })
    }
    return result
  }
  const order = created as TicketOrderRow

  // A la par de lo que sigue y terminado antes de mandarlo a pagar: el aviso del pago ya lo encuentra.
  const attributed = saveAttribution(service, {
    tenantId: tenant.id,
    orderId: order.id,
    source: data.source,
    touch: data.touch ?? null,
  })
  const appUrl = await getAppUrl()
  const secure = appUrl.startsWith('https://')
  const ticketUrl = `${appUrl}/entradas/${tenant.slug}/mi-entrada/${order.id}`
  const [firstName, ...rest] = data.guest_name.split(/\s+/)

  const preference: PreferenceInput = {
    items: [
      {
        id: experience.id,
        title: `${experience.title} · ${formatShortDate(order.event_date)} ${formatTime(order.event_time)}`,
        description:
          order.payment_option === 'deposit'
            ? `Seña por persona · ${tenant.name}`
            : `Entrada por persona · ${tenant.name}`,
        picture_url:
          typeof experience.poster_url === 'string' && experience.poster_url.startsWith('https://')
            ? experience.poster_url
            : undefined,
        category_id: 'entertainment',
        quantity: order.party_size,
        currency_id: 'ARS',
        unit_price: centsToMercadoPagoAmount(order.unit_price_cents),
      },
    ],
    payer: {
      name: firstName,
      surname: rest.join(' ') || undefined,
      phone: mercadoPagoPhone(data.guest_phone),
    },
    back_urls: { success: ticketUrl, pending: ticketUrl, failure: ticketUrl },
    // Mercado Pago solo vuelve solo a una URL https; en local se vuelve con el
    // botón «Volver al sitio».
    auto_return: secure ? 'approved' : undefined,
    // source_news=webhooks: que lleguen solo avisos en formato Webhooks (los
    // que vienen firmados), no los IPN viejos sin firma.
    notification_url: secure
      ? `${appUrl}/api/webhooks/mercadopago?source_news=webhooks&t=${tenant.id}`
      : undefined,
    external_reference: order.id,
    // La preferencia vence junto con el lugar guardado: nadie puede pagar un
    // lugar que ya se liberó.
    // Sin expiration_date_from: con el reloj del server un poco adelantado,
    // la preferencia recién creada podía nacer «todavía no vigente».
    expires: true,
    expiration_date_to: formatInTimeZone(new Date(order.hold_expires_at), tz, MP_DATE),
    // Aprobado o rechazado al instante: sin pagos «en revisión» que tengan el
    // lugar colgado. Y sin efectivo en Rapipago/Pago Fácil, que se acredita
    // días después (el lugar no se puede guardar tanto).
    binary_mode: true,
    payment_methods: { excluded_payment_types: [{ id: 'ticket' }, { id: 'atm' }] },
    metadata: { tenant_id: tenant.id, order_id: order.id },
  }

  try {
    const pref = await createPreference(creds.accessToken, preference, order.id)
    const { error: prefError } = await service
      .from('ticket_orders')
      .update({ mp_preference_id: pref.id })
      .eq('id', order.id)
      .eq('tenant_id', tenant.id)
    if (prefError) {
      // El pago igual anda (la preferencia existe); solo se pierde el
      // «Volver a Mercado Pago» de la entrada.
      console.error('[ticketing.checkout] no se guardó la preferencia', {
        tenantId: tenant.id,
        orderId: order.id,
        code: prefError.code,
      })
    }
    await attributed
    const redirectUrl = creds.live ? pref.init_point : (pref.sandbox_init_point ?? pref.init_point)
    return { ok: true, redirectUrl, orderId: order.id }
  } catch (error) {
    // Sin preferencia no hay pago posible: se libera el lugar ya mismo.
    const { error: releaseError } = await service
      .from('ticket_orders')
      .update({ hold_expires_at: new Date().toISOString() })
      .eq('id', order.id)
      .eq('tenant_id', tenant.id)
    if (releaseError) {
      console.error('[ticketing.checkout] no se pudo liberar el lugar', {
        tenantId: tenant.id,
        orderId: order.id,
        code: releaseError.code,
      })
    }
    console.error('[ticketing.checkout] no se pudo crear la preferencia', {
      tenantId: tenant.id,
      orderId: order.id,
      error: error instanceof Error ? error.message : 'unknown',
    })
    return {
      ok: false,
      message:
        'No pudimos abrir Mercado Pago. Probá de nuevo en un ratito o escribinos y te lo reservamos.',
      unexpected: true,
    }
  }
}

// ──────────────────────────────────────────────
// La entrada pregunta por su pedido
// ──────────────────────────────────────────────

export type OrderRefreshResult =
  | {
      ok: true
      status: OrderStatus
      expired: boolean
      /** Pago rechazado con el lugar vencido: la función todavía tiene lugar (ver PublicOrder). */
      roomLeft: boolean
      paidCents: number | null
      statusDetail: string | null
      /** Quiénes ya entraron, si la entrada está paga. */
      entry: OrderEntry | null
    }
  | { ok: false }

/**
 * Para no ir a Mercado Pago en cada vuelta del polling (por instancia). La
 * clave incluye el payment_id que mande el navegador: un id inventado no
 * saltea la espera, y el mapa se poda para que no crezca sin techo.
 */
const lastRemoteCheck = new Map<string, number>()
const REMOTE_CHECK_EVERY_MS = 6_000
const REMOTE_CHECK_MAX_KEYS = 5_000

function remoteCheckAllowed(key: string, now: number): boolean {
  const last = lastRemoteCheck.get(key) ?? 0
  if (now - last <= REMOTE_CHECK_EVERY_MS) return false
  if (lastRemoteCheck.size >= REMOTE_CHECK_MAX_KEYS) {
    for (const [k, t] of lastRemoteCheck) {
      if (now - t > REMOTE_CHECK_EVERY_MS) lastRemoteCheck.delete(k)
    }
    if (lastRemoteCheck.size >= REMOTE_CHECK_MAX_KEYS) lastRemoteCheck.clear()
  }
  lastRemoteCheck.set(key, now)
  return true
}

/**
 * La entrada del cliente pregunta cómo va su pedido. Si vuelve de Mercado Pago
 * con ?payment_id= se aplica ese pago (camino rápido: no espera al webhook);
 * si sigue pendiente, cada tanto busca los pagos del pedido en Mercado Pago.
 */
export async function refreshOrder(input: {
  tenantSlug: string
  orderId: string
  paymentId?: string | null
}): Promise<OrderRefreshResult> {
  const orderId = orderIdSchema.safeParse(input.orderId)
  if (!orderId.success) return { ok: false }
  const paymentId = input.paymentId && /^\d{1,24}$/.test(input.paymentId) ? input.paymentId : null

  const ip = await getRequestIp()
  try {
    // Por IP alto (todo el bar sale por el mismo Wi-Fi la noche de la función) y por
    // pedido el que cuida de verdad: alcanza para el polling de pago y el de la puerta.
    rateLimit({ key: `ticket-refresh:${ip}`, limit: 300, windowMs: 60_000 })
    rateLimit({ key: `ticket-refresh-order:${orderId.data}`, limit: 40, windowMs: 60_000 })
  } catch (e) {
    if (e instanceof RateLimitedError) return { ok: false }
    throw e
  }

  const service = createServiceClient() as SBAny
  const { data: tenant } = await service
    .from('tenants')
    .select('id, timezone')
    .eq('slug', input.tenantSlug)
    .maybeSingle()
  if (!tenant) return { ok: false }

  const read = async () => {
    const { data } = await service
      .from('ticket_orders')
      .select(
        'status, hold_expires_at, paid_cents, mp_status_detail, created_at, reservation_id, scheduled_event_id, party_size',
      )
      .eq('tenant_id', tenant.id)
      .eq('id', orderId.data)
      .maybeSingle()
    return data as Pick<
      TicketOrderRow,
      | 'status'
      | 'hold_expires_at'
      | 'paid_cents'
      | 'mp_status_detail'
      | 'created_at'
      | 'reservation_id'
      | 'scheduled_event_id'
      | 'party_size'
    > | null
  }

  let order = await read()
  if (!order) return { ok: false }

  if (order.status === 'pending' || order.status === 'rejected') {
    const key = paymentId ? `${orderId.data}:${paymentId}` : orderId.data
    if (remoteCheckAllowed(key, Date.now())) {
      try {
        if (paymentId) {
          await reconcilePaymentById({
            tenantId: tenant.id,
            paymentId,
            expectOrderId: orderId.data,
            source: 'return',
          })
        } else {
          await reconcileOrder({ tenantId: tenant.id, orderId: orderId.data, source: 'poll' })
        }
        order = (await read()) ?? order
      } catch (error) {
        // Si Mercado Pago no contesta, la entrada sigue esperando: el webhook
        // también va a llegar.
        console.error('[ticketing.refreshOrder] no pudimos consultar Mercado Pago', {
          tenantId: tenant.id,
          orderId: orderId.data,
          error: error instanceof Error ? error.message : 'unknown',
        })
      }
    }
  }

  const tz = tenant.timezone ?? DEFAULT_TZ
  const expired = isOrderExpired(order.status, order.hold_expires_at)
  return {
    ok: true,
    status: order.status,
    expired,
    // Se le acaba de vencer el lugar con la cuenta para transferir a la vista: si la
    // función todavía tiene lugar, la cuenta no desaparece.
    roomLeft:
      order.status === 'rejected' && expired
        ? await orderHasRoom(service, tenant.id, order.scheduled_event_id, order.party_size, tz)
        : false,
    paidCents: order.paid_cents === null ? null : Number(order.paid_cents),
    statusDetail: order.mp_status_detail,
    entry:
      order.status === 'approved'
        ? await getOrderEntry(service, tenant.id, order.reservation_id, order.party_size, tz)
        : null,
  }
}
