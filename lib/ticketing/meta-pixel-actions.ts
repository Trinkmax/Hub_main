'use server'

import { randomUUID } from 'node:crypto'
import { isIP } from 'node:net'
import { revalidatePath } from 'next/cache'
import { after } from 'next/server'
import { getAppUrl } from '@/lib/app-url'
import { logAudit } from '@/lib/audit'
import { getRequestIp, getRequestUserAgent } from '@/lib/ip'
import { decryptToken, encryptToken } from '@/lib/meta/crypto'
import { MetaApiError } from '@/lib/meta/errors'
import { RateLimitedError, rateLimit } from '@/lib/rate-limit'
import { createServiceClient } from '@/lib/supabase/service'
import {
  RoleRequiredError,
  requireRole,
  requireTenantAccess,
  TenantNotFoundError,
  UnauthenticatedError,
} from '@/lib/tenant'
import type { TicketingActionState } from './actions'
import {
  countPendingMetaPurchases,
  metaEventError,
  metaTestError,
  postMetaEvent,
  retryMetaPurchases,
  testPurchaseEvent,
} from './meta-conversions'
import {
  type MetaPixelInput,
  type MetaTestInput,
  metaPixelSchema,
  metaTestSchema,
  tokenSavedMessage,
} from './meta-pixel'

/**
 * El píxel de Meta del bar (Marketing › Píxel). Es del dueño. El número es público (viaja en la página); el token de la API
 * de conversiones no sale nunca del server: se prueba contra Meta, se cifra y se guarda con service_role, igual que el de
 * Mercado Pago.
 */

const NO_ACCESS: TicketingActionState = {
  ok: false,
  message: 'Solo el dueño puede cambiar el píxel.',
}

async function authorizeOwner(slug: string) {
  try {
    const access = await requireTenantAccess(slug)
    requireRole(access.role, ['owner'])
    return access
  } catch (error) {
    if (
      error instanceof RoleRequiredError ||
      error instanceof TenantNotFoundError ||
      error instanceof UnauthenticatedError
    ) {
      return null
    }
    throw error
  }
}

function revalidate(slug: string): void {
  revalidatePath(`/${slug}/pixel`)
  revalidatePath(`/${slug}/entradas`)
  revalidatePath(`/${slug}/paginas`, 'layout')
  revalidatePath(`/entradas/${slug}`, 'layout')
}

export async function saveMetaPixel(
  slug: string,
  input: MetaPixelInput,
): Promise<TicketingActionState> {
  const access = await authorizeOwner(slug)
  if (!access) return NO_ACCESS
  const parsed = metaPixelSchema.safeParse(input)
  if (!parsed.success) {
    const first = parsed.error.issues[0]
    return {
      ok: false,
      message: first?.message ?? 'Revisá los datos.',
      field: first?.path[0]?.toString(),
    }
  }
  const { pixel_id: pixelId, token } = parsed.data
  const tenantId = access.tenant.id

  if (token) {
    // Meta no tiene un «¿anda este token?»: se le cuenta una visita a la cartelera, que es lo que el dueño está haciendo.
    const [ip, agent, appUrl] = await Promise.all([
      getRequestIp(),
      getRequestUserAgent(),
      getAppUrl(),
    ])
    try {
      await postMetaEvent(pixelId, token, {
        event_name: 'PageView',
        event_time: Math.floor(Date.now() / 1000),
        event_id: randomUUID(),
        event_source_url: `${appUrl}/entradas/${slug}`,
        action_source: 'website',
        user_data: {
          client_user_agent: agent ?? 'Mozilla/5.0',
          ...(isIP(ip) ? { client_ip_address: ip } : {}),
        },
      })
    } catch (error) {
      console.error('[ticketing.saveMetaPixel] Meta', {
        tenantId,
        error: error instanceof MetaApiError ? `${error.status}/${error.code ?? ''}` : 'network',
      })
      return { ok: false, message: metaEventError(error), field: 'token' }
    }
  }

  const service = createServiceClient()
  const { data: current, error: readError } = await service
    .from('ticketing_settings')
    .select('meta_pixel_id, meta_capi_connected_at')
    .eq('tenant_id', tenantId)
    .maybeSingle()
  if (readError) {
    console.error('[ticketing.saveMetaPixel] leer', { tenantId, code: readError.code })
    return { ok: false, message: 'No pudimos guardar el píxel. Probá de nuevo.' }
  }
  // El token es de un píxel: si cambia el píxel y no vino uno nuevo, el viejo no sirve.
  const changed = current?.meta_pixel_id !== pixelId
  const now = new Date().toISOString()
  const server = token
    ? {
        meta_capi_token_enc: await encryptToken(token),
        meta_capi_connected_at: now,
        meta_capi_ok_at: now,
        meta_capi_error: null,
      }
    : changed
      ? {
          meta_capi_token_enc: null,
          meta_capi_connected_at: null,
          meta_capi_ok_at: null,
          meta_capi_error: null,
        }
      : {}
  const { error } = await service
    .from('ticketing_settings')
    .upsert(
      { tenant_id: tenantId, meta_pixel_id: pixelId, ...server, updated_by: access.user.id },
      { onConflict: 'tenant_id' },
    )
  if (error) {
    console.error('[ticketing.saveMetaPixel] guardar', { tenantId, code: error.code })
    return { ok: false, message: 'No pudimos guardar el píxel. Probá de nuevo.' }
  }

  await logAudit({
    tenantId,
    userId: access.user.id,
    action: 'ticketing.meta_pixel_saved',
    entity: 'ticketing_settings',
    payload: { pixel_id: pixelId, with_token: Boolean(token) },
  })
  revalidate(slug)
  if (token) {
    // Las compras de las últimas 48 horas que Meta no vio salen ya, no en la próxima conciliación: el dueño las quiere ver
    // llegar mientras está mirando. Después de contestar, para no hacerlo esperar.
    const pending = await countPendingMetaPurchases(tenantId)
    if (pending > 0) {
      try {
        after(() => retryMetaPurchases(60, Date.now(), tenantId))
      } catch {
        // Fuera de un pedido: las manda la conciliación de cada 15 minutos.
      }
    }
    return { ok: true, message: tokenSavedMessage(pending) }
  }
  const keeps = !changed && Boolean(current?.meta_capi_connected_at)
  return {
    ok: true,
    message: keeps
      ? 'Listo: Meta cuenta las visitas y cada compra.'
      : 'Listo. Para que no se pierda ninguna compra, sumale el token.',
  }
}

export async function removeMetaPixel(slug: string): Promise<TicketingActionState> {
  const access = await authorizeOwner(slug)
  if (!access) return NO_ACCESS
  const service = createServiceClient()
  const { error } = await service
    .from('ticketing_settings')
    .update({
      meta_capi_token_enc: null,
      meta_capi_connected_at: null,
      meta_capi_ok_at: null,
      meta_capi_error: null,
      meta_pixel_id: null,
      updated_by: access.user.id,
    })
    .eq('tenant_id', access.tenant.id)
  if (error) {
    console.error('[ticketing.removeMetaPixel]', { tenantId: access.tenant.id, code: error.code })
    return { ok: false, message: 'No pudimos sacar el píxel. Probá de nuevo.' }
  }
  await logAudit({
    tenantId: access.tenant.id,
    userId: access.user.id,
    action: 'ticketing.meta_pixel_removed',
    entity: 'ticketing_settings',
  })
  revalidate(slug)
  return { ok: true, message: 'Píxel sacado: Meta ya no cuenta nada de estas páginas.' }
}

/** Las pruebas por bar: 10 por hora. */
const TEST_LIMIT = 10
const TEST_WINDOW_MS = 60 * 60_000

/**
 * Una compra de prueba de una película, para verla llegar en «Eventos de prueba» de Meta (pedido de Nacho Badra, 14/12/2026:
 * «así yo lo controlo, hago testeo»). Va con el token del bar, desde el servidor, igual que una compra de verdad, pero sin nada
 * de nadie (ver `testPurchaseEvent`). Es del dueño, como el píxel.
 */
export async function sendMetaTestPurchase(
  slug: string,
  input: MetaTestInput,
): Promise<TicketingActionState> {
  const access = await authorizeOwner(slug)
  if (!access) return NO_ACCESS
  const parsed = metaTestSchema.safeParse(input)
  if (!parsed.success) {
    const first = parsed.error.issues[0]
    return {
      ok: false,
      message: first?.message ?? 'Revisá los datos.',
      field: first?.path[0]?.toString(),
    }
  }
  const { experience_slug: experienceSlug, test_code: testCode } = parsed.data
  const tenantId = access.tenant.id
  // Cada prueba suma una compra en los totales de Meta: unas pocas alcanzan para ver que llega.
  try {
    rateLimit({ key: `meta-test:${tenantId}`, limit: TEST_LIMIT, windowMs: TEST_WINDOW_MS })
  } catch (error) {
    if (error instanceof RateLimitedError) {
      return {
        ok: false,
        message:
          'Ya mandaste varias pruebas seguidas. Esperá un rato: cada una suma una compra en los totales de Meta.',
      }
    }
    throw error
  }
  const service = createServiceClient()

  const [{ data: settings, error: settingsError }, { data: experience, error: experienceError }] =
    await Promise.all([
      service
        .from('ticketing_settings')
        .select('meta_pixel_id, meta_capi_token_enc')
        .eq('tenant_id', tenantId)
        .maybeSingle(),
      service
        .from('event_experiences')
        .select('slug, title, series, price_cents, min_party_size')
        .eq('tenant_id', tenantId)
        .eq('slug', experienceSlug)
        .maybeSingle(),
    ])
  if (settingsError || experienceError) {
    console.error('[ticketing.metaTest] leer', {
      tenantId,
      code: settingsError?.code ?? experienceError?.code,
    })
    return { ok: false, message: 'No pudimos mandar la prueba. Probá de nuevo.' }
  }
  if (!settings?.meta_pixel_id || !settings.meta_capi_token_enc) {
    return {
      ok: false,
      message: 'Primero conectá el token de la API de conversiones: la prueba sale por ahí.',
    }
  }
  if (!experience) {
    return { ok: false, message: 'No encontramos esa película.', field: 'experience_slug' }
  }

  const [agent, appUrl] = await Promise.all([getRequestUserAgent(), getAppUrl()])
  let token: string
  try {
    token = await decryptToken(settings.meta_capi_token_enc)
  } catch {
    console.error('[ticketing.metaTest] token ilegible', { tenantId })
    return {
      ok: false,
      message:
        'No pudimos leer el token guardado. Pegalo de nuevo en «Cambiar», en la tarjeta del píxel.',
    }
  }
  const event = testPurchaseEvent({
    pageUrl: `${appUrl}/entradas/${access.tenant.slug}/${experience.slug}`,
    userAgent: agent?.trim() || 'Mozilla/5.0',
    slug: experience.slug,
    title: experience.title,
    category: experience.series ?? null,
    priceCents: Number(experience.price_cents),
    people: Math.max(1, Number(experience.min_party_size ?? 1)),
    id: randomUUID(),
    now: Date.now(),
  })
  try {
    await postMetaEvent(settings.meta_pixel_id, token, event, testCode)
  } catch (error) {
    console.error('[ticketing.metaTest] Meta', {
      tenantId,
      error: error instanceof MetaApiError ? `${error.status}/${error.code ?? ''}` : 'network',
    })
    return { ok: false, message: metaTestError(error), field: 'test_code' }
  }

  await logAudit({
    tenantId,
    userId: access.user.id,
    action: 'ticketing.meta_test_sent',
    entity: 'event_experiences',
    payload: { experience: experience.slug },
  })
  return { ok: true, message: `Meta recibió la compra de prueba de ${experience.title}.` }
}
