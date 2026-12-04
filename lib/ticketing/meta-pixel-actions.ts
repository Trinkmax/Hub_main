'use server'

import { randomUUID } from 'node:crypto'
import { isIP } from 'node:net'
import { revalidatePath } from 'next/cache'
import { getAppUrl } from '@/lib/app-url'
import { logAudit } from '@/lib/audit'
import { getRequestIp, getRequestUserAgent } from '@/lib/ip'
import { encryptToken } from '@/lib/meta/crypto'
import { MetaApiError } from '@/lib/meta/errors'
import { createServiceClient } from '@/lib/supabase/service'
import {
  RoleRequiredError,
  requireRole,
  requireTenantAccess,
  TenantNotFoundError,
  UnauthenticatedError,
} from '@/lib/tenant'
import type { TicketingActionState } from './actions'
import { metaEventError, postMetaEvent } from './meta-conversions'
import { type MetaPixelInput, metaPixelSchema } from './meta-pixel'

/**
 * El píxel de Meta del bar (Marketing › Entradas). Es del dueño. El número es público (viaja en la página); el token de la API
 * de conversiones no sale nunca del server: se prueba contra Meta, se cifra y se guarda con service_role, igual que el de
 * Mercado Pago.
 */

// biome-ignore lint/suspicious/noExplicitAny: columnas nuevas, sin tipos generados todavía
type SBAny = any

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

  const service = createServiceClient() as SBAny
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
  const keeps = !changed && Boolean(current?.meta_capi_connected_at)
  return {
    ok: true,
    message:
      token || keeps
        ? 'Listo: Meta cuenta las visitas y cada compra.'
        : 'Listo. Para que no se pierda ninguna compra, sumale el token.',
  }
}

export async function removeMetaPixel(slug: string): Promise<TicketingActionState> {
  const access = await authorizeOwner(slug)
  if (!access) return NO_ACCESS
  const service = createServiceClient() as SBAny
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
