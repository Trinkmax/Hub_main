import 'server-only'

import { z } from 'zod'
import { type Acting, bearerClient } from '@/lib/supabase/acting'
import { connectorUrl, resourceMetadataUrl } from './url'

/**
 * La puerta de `/mcp/<bar>`: quién llama y si puede seguir. Se pregunta en CADA pedido, porque el token de Claude vale
 * una hora y cortar la conexión tiene que valer en el acto (`claude_session`, migración `conector_claude`).
 */

/** `empty`: tiene el permiso, pero su rol es solo del salón y en Claude no hay nada para mostrarle. */
export type ClosedReason = 'forbidden' | 'off' | 'empty'

export type Gate =
  | { kind: 'open'; acting: Acting; userId: string; clientId: string; connectionId: string }
  /** Entró, pero hoy no le toca: su rol no tiene el permiso o el bar lo apagó. Se le explica; no se le pide entrar otra vez. */
  | { kind: 'closed'; reason: ClosedReason; userId: string }
  | { kind: 'response'; response: Response }

/** Lo mínimo que se pide: saber quién es. Lo que puede hacer lo dicen su rol y la base, no el token. */
export const CONNECTOR_SCOPES = ['email'] as const

const sessionSchema = z.union([
  z.object({ ok: z.literal(true), connection_id: z.uuid(), tenant_id: z.uuid() }),
  z.object({ ok: z.literal(false), reason: z.enum(['disconnected', 'forbidden', 'off']) }),
])

const claimsSchema = z.object({
  sub: z.uuid(),
  // Solo lo llevan los tokens que dio el servidor de ingreso: la sesión del navegador no sirve acá.
  client_id: z.uuid(),
})

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers },
  })
}

/** «Hay que conectarse»: con esto Claude abre el ingreso solo y después repite el pedido. */
export function signInResponse(origin: string, slug: string, expired: boolean): Response {
  const parts = [
    `resource_metadata="${resourceMetadataUrl(origin, slug)}"`,
    `scope="${CONNECTOR_SCOPES.join(' ')}"`,
    ...(expired
      ? ['error="invalid_token"', 'error_description="Hay que volver a conectar HUB"']
      : []),
  ]
  return json(
    401,
    { error: expired ? 'invalid_token' : 'unauthorized', resource: connectorUrl(origin, slug) },
    { 'www-authenticate': `Bearer ${parts.join(', ')}` },
  )
}

const busy = (): Response => json(503, { error: 'temporarily_unavailable' }, { 'retry-after': '5' })

export function bearerToken(headers: Headers): string | null {
  const match = /^Bearer ([A-Za-z0-9\-._~+/]+=*)$/i.exec(headers.get('authorization')?.trim() ?? '')
  return match?.[1] ?? null
}

/** Sin respuesta de Supabase no se sabe si puede: se pide que reintente, no que vuelva a entrar. */
function isOutage(error: { name?: string; status?: number } | null): boolean {
  return error?.name === 'AuthRetryableFetchError' || (error?.status ?? 0) >= 500
}

export async function openGate(headers: Headers, origin: string, slug: string): Promise<Gate> {
  const deny = (expired: boolean): Gate => ({
    kind: 'response',
    response: signInResponse(origin, slug, expired),
  })
  const token = bearerToken(headers)
  if (!token) return deny(false)

  const client = bearerClient(token)
  // La firma se verifica acá mismo, con la clave pública de Supabase: no cuesta un viaje.
  const { data, error } = await client.auth.getClaims()
  if (error) return isOutage(error) ? { kind: 'response', response: busy() } : deny(true)
  const claims = claimsSchema.safeParse(data?.claims)
  if (!claims.success) return deny(true)

  const { data: raw, error: rpcError } = await client.rpc('claude_session', { p_slug: slug })
  if (rpcError) {
    // PGRST3xx: la base no aceptó el token.
    if (rpcError.code?.startsWith('PGRST3')) return deny(true)
    console.error('[mcp.gate]', rpcError.code || 'red')
    return { kind: 'response', response: busy() }
  }
  const session = sessionSchema.safeParse(raw)
  if (!session.success) return { kind: 'response', response: busy() }
  const userId = claims.data.sub
  if (!session.data.ok) {
    const { reason } = session.data
    return reason === 'disconnected' ? deny(true) : { kind: 'closed', reason, userId }
  }

  return {
    kind: 'open',
    userId,
    clientId: claims.data.client_id,
    connectionId: session.data.connection_id,
    // Sin decir nada, todas las sucursales: el pedido o la herramienta dicen otra cosa.
    acting: { client, slug, branch: 'todas', memo: new Map() },
  }
}
