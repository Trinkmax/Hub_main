import 'server-only'

import type { SupabaseClient } from '@supabase/supabase-js'
import { z } from 'zod'
import { typedPasswordRecently, withPassword } from '@/lib/auth/reauth'
import { isFeatureEnabled } from '@/lib/platform/features'
import { createClient } from '@/lib/supabase/server'
import { requireTenantAccess, TenantNotFoundError } from '@/lib/tenant'
import { can } from '@/lib/tenant/permissions'
import { asInClaude } from './browser'
import type { ClosedReason } from './gate'
import { type CredentialHolder, credentialHolder } from './holder'
import { type ClaudeSurface, denialUrl, returnsTo, surfaceOf } from './redirects'
import { slugOfConnector } from './url'

/**
 * El permiso que Claude pide para entrar con el usuario de una persona (`/oauth/consent`, docs/features/claude.md).
 *
 * Supabase Auth manda acá con un número de pedido. Antes de avisarle nada se mira quién pide y a dónde vuelve
 * (`claude_request`): Auth da por aceptado al que ya aceptó una vez apenas se le preguntan los datos, y acá se pregunta
 * siempre. Las respuestas vuelven a mirar todo: entre que se abrió la pantalla y el toque pudo cambiar el rol.
 */

export type Consent =
  /** Venció, ya se usó o es de otra cuenta. */
  | { kind: 'gone' }
  /** No es Claude: la respuesta iría a otro lado. */
  | { kind: 'stranger'; returnsTo: string | null }
  /** Es Claude, pero lo que pide no es de este sitio: la dirección está mal copiada. */
  | { kind: 'misaddressed' }
  /** La cuenta con la que entró no es del equipo de ese bar. */
  | { kind: 'outsider' }
  | { kind: 'closed'; reason: ClosedReason; barName: string }
  | {
      kind: 'ready'
      slug: string
      surface: ClaudeSurface
      returnsTo: string
      holder: CredentialHolder
      /** Hace rato que entró, o entró con su PIN: para conectar tiene que poner la contraseña. */
      asksPassword: boolean
    }

const requestSchema = z.object({
  redirect_uri: z.string(),
  resource: z.string().nullable(),
  open: z.boolean(),
})

/** El número de pedido de Auth: letras y números. Cualquier otra cosa ni se busca. */
const AUTHORIZATION_ID = /^[A-Za-z0-9_-]{8,200}$/

export async function readConsent(authorizationId: string, origin: string): Promise<Consent> {
  if (!AUTHORIZATION_ID.test(authorizationId)) return { kind: 'gone' }
  const client = await createClient()
  const { data, error } = await client.rpc('claude_request', {
    p_authorization_id: authorizationId,
  })
  if (error) {
    console.error('[mcp.consent]', error.code || 'red')
    throw new Error('consent_unavailable')
  }
  const request = requestSchema.safeParse(data)
  if (!request.success || !request.data.open) return { kind: 'gone' }

  const surface = surfaceOf(request.data.redirect_uri)
  if (!surface) return { kind: 'stranger', returnsTo: returnsTo(request.data.redirect_uri) }
  const slug = slugOfConnector(request.data.resource, origin)
  if (!slug) return { kind: 'misaddressed' }

  return asInClaude(slug, async () => {
    try {
      const access = await requireTenantAccess(slug)
      const closed = (reason: ClosedReason): Consent => ({
        kind: 'closed',
        reason,
        barName: access.tenant.name,
      })
      if (!isFeatureEnabled(access.tenant, 'claude')) return closed('off')
      if (!can(access, 'claude')) return closed('forbidden')
      const [holder, session] = await Promise.all([credentialHolder(slug), client.auth.getClaims()])
      if (holder.opens.length === 0) return closed('empty')
      return {
        kind: 'ready',
        slug,
        surface,
        returnsTo: returnsTo(request.data.redirect_uri) ?? '',
        holder,
        asksPassword: !typedPasswordRecently(session.data?.claims),
      }
    } catch (error) {
      if (error instanceof TenantNotFoundError) return { kind: 'outsider' }
      throw error
    }
  })
}

/** `field`: lo que falta es la contraseña, o no era esa. */
export type ConsentAnswer =
  | { ok: true; url: string }
  | { ok: false; message: string; field?: 'password' }

const TRY_AGAIN = 'No se pudo terminar. Volvé a Claude y tocá «Conectar» de nuevo.'
const ASK_PASSWORD: ConsentAnswer = {
  ok: false,
  field: 'password',
  message: 'Escribí tu contraseña de HUB para seguir.',
}

/**
 * Permitir: queda anotada la conexión y Auth da el pase. Devuelve a dónde volver.
 *
 * La conexión la anota alguien que acaba de poner su contraseña: la base lo mira en el token (`claude_connect`) y no le
 * cree a otra cosa. Con la sesión de un rato antes no alcanza.
 */
export async function allowConsent(
  authorizationId: string,
  origin: string,
  password = '',
): Promise<ConsentAnswer> {
  const consent = await readConsent(authorizationId, origin)
  if (consent.kind !== 'ready') return { ok: false, message: TRY_AGAIN }

  const client = await createClient()
  const connect = (who: SupabaseClient) =>
    who.rpc('claude_connect', {
      p_slug: consent.slug,
      p_authorization_id: authorizationId,
      p_surface: consent.surface,
    })
  // Primero la conexión: sin ella, el pase de Auth no abre nada (`claude_session`).
  let connected: Awaited<ReturnType<typeof connect>>
  if (consent.asksPassword) {
    if (!password) return ASK_PASSWORD
    const { data } = await client.auth.getClaims()
    const checked = await withPassword(
      { userId: data?.claims.sub ?? '', email: consent.holder.email, password },
      connect,
    )
    if (!checked.ok) return { ok: false, field: 'password', message: checked.message }
    connected = checked.value
  } else {
    connected = await connect(client)
  }
  if (connected.error) {
    if (connected.error.message.includes('claude_password_required')) return ASK_PASSWORD
    console.error('[mcp.consent.connect]', connected.error.code || 'red')
    return { ok: false, message: TRY_AGAIN }
  }

  const details = await client.auth.oauth.getAuthorizationDetails(authorizationId)
  if (details.error || !details.data) {
    console.error('[mcp.consent.details]', details.error?.code ?? 'red')
    return { ok: false, message: TRY_AGAIN }
  }
  // Quien ya había aceptado a este mismo Claude vuelve derecho.
  if ('redirect_url' in details.data) return { ok: true, url: details.data.redirect_url }

  const approved = await client.auth.oauth.approveAuthorization(authorizationId, {
    skipBrowserRedirect: true,
  })
  if (approved.error || !approved.data) {
    console.error('[mcp.consent.approve]', approved.error?.code ?? 'red')
    return { ok: false, message: TRY_AGAIN }
  }
  return { ok: true, url: approved.data.redirect_url }
}

/** «No, gracias»: Claude se entera y no espera. */
export async function denyConsent(authorizationId: string, origin: string): Promise<ConsentAnswer> {
  const consent = await readConsent(authorizationId, origin)
  if (consent.kind !== 'ready') return { ok: false, message: TRY_AGAIN }

  const client = await createClient()
  const details = await client.auth.oauth.getAuthorizationDetails(authorizationId)
  if (details.error || !details.data) return { ok: false, message: TRY_AGAIN }
  // Si ya había aceptado antes, Auth contesta con el pase listo: no se usa, se vuelve con el «no».
  if ('redirect_url' in details.data) {
    const url = denialUrl(details.data.redirect_url)
    return url ? { ok: true, url } : { ok: false, message: TRY_AGAIN }
  }
  const denied = await client.auth.oauth.denyAuthorization(authorizationId, {
    skipBrowserRedirect: true,
  })
  return denied.error || !denied.data
    ? { ok: false, message: TRY_AGAIN }
    : { ok: true, url: denied.data.redirect_url }
}
