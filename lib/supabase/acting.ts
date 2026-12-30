import 'server-only'

import { AsyncLocalStorage } from 'node:async_hooks'
import { createHmac } from 'node:crypto'
import {
  AuthInvalidJwtError,
  AuthSessionMissingError,
  createClient,
  type SupabaseClient,
  type UserResponse,
} from '@supabase/supabase-js'
import { getSupabaseClientEnv } from '@/lib/env'

/**
 * Un pedido que no trae la cookie del navegador sino el token de la persona: los que hace Claude (`/mcp/<bar>`,
 * docs/features/claude.md).
 *
 * Mientras corre `runActing`, `createClient()` devuelve un cliente con ESE token, así que todo lo de siempre (las
 * lecturas, las server actions, la RLS y las RPC) trabaja como esa persona sin enterarse de que del otro lado hay un
 * asistente. Nunca `service_role`: si la persona no puede, Claude tampoco.
 */
export type Acting = {
  client: SupabaseClient
  /** El bar de la conexión: con ella no se entra a otro, aunque la persona trabaje en los dos. */
  slug: string
  /** La sucursal con la que se trabaja, como en `?sucursal=`: su slug o `todas`. */
  branch: string
  /** Lo que ya se resolvió en este pedido. En un Route Handler `cache()` de React no guarda nada. */
  memo: Map<string, Promise<unknown>>
}

const storage = new AsyncLocalStorage<Acting>()

export function acting(): Acting | undefined {
  return storage.getStore()
}

export function runActing<T>(session: Acting, run: () => T): T {
  return storage.run(session, run)
}

/** Lo mismo, parado en otra sucursal: vale para lo que se haga adentro. */
export function actingInBranch<T>(branch: string, run: () => T): T {
  const session = storage.getStore()
  if (!session) throw new Error('actingInBranch: no hay una sesión de Claude')
  // Lo que se resolvió para otra sucursal no sirve; el acceso, sí.
  const memo = new Map([...session.memo].filter(([key]) => !key.startsWith('branch:')))
  return storage.run({ ...session, branch, memo }, run)
}

/** Una vez por pedido. Fuera de un pedido de Claude corre siempre: ahí ya está `cache()`. */
export function oncePerActing<T>(key: string, run: () => Promise<T>): Promise<T> {
  const session = storage.getStore()
  if (!session) return run()
  const known = session.memo.get(key) as Promise<T> | undefined
  if (known) return known
  const fresh = run()
  session.memo.set(key, fresh)
  return fresh
}

/**
 * Con esto la base sabe que el pedido lo manda el conector: el pase de Claude, por afuera de él, no abre nada
 * (`connected_app_allowed`, migración `conector_claude`). Sale de la clave de los trabajos programados, que la app y la
 * base ya comparten (`CRON_SECRET` y `cron_secret` en Vault): no hay otra para cuidar.
 */
function connectorHeader(): Record<string, string> {
  const secret = process.env.CRON_SECRET
  if (!secret) return {}
  return {
    'x-hub-connector': createHmac('sha256', secret).update('claude-connector').digest('hex'),
  }
}

/** El cliente de Supabase con el token de la persona, sin guardar nada. */
export function bearerClient(token: string): SupabaseClient {
  const { url, anonKey } = getSupabaseClientEnv()
  const client = createClient(url, anonKey, {
    global: { headers: { Authorization: `Bearer ${token}`, ...connectorHeader() } },
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  })
  const getClaims = client.auth.getClaims.bind(client.auth)
  const askAuth = client.auth.getUser.bind(client.auth)
  // `getClaims()` busca el token en la sesión guardada, y acá no hay: se le pasa el del pedido. Con uno vencido (el de
  // Claude dura una hora) o roto, la librería no devuelve el error: lo tira, y como un error común.
  client.auth.getClaims = async (jwt, options) => {
    try {
      return await getClaims(jwt ?? token, options)
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Invalid JWT'
      return { data: null, error: new AuthInvalidJwtError(message) }
    }
  }
  // Muchas acciones preguntan quién es con `getUser()`, que va hasta Auth. Acá lo dice el token, ya verificado: es un
  // viaje menos y no depende de que Auth le siga contestando a una app conectada.
  client.auth.getUser = async (jwt): Promise<UserResponse> => {
    // Con un token pregunta `getClaims()`, cuando no tiene la clave para verificar la firma: eso sí lo contesta Auth.
    // Devolvérselo a `getClaims()` los dejaría llamándose entre ellos para siempre.
    if (jwt) return askAuth(jwt)
    const { data, error } = await client.auth.getClaims()
    if (error || !data) {
      return { data: { user: null }, error: error ?? new AuthSessionMissingError() }
    }
    const { sub, email, aud, app_metadata, user_metadata } = data.claims
    return {
      data: {
        user: {
          id: sub,
          email,
          aud: Array.isArray(aud) ? (aud[0] ?? '') : (aud ?? ''),
          app_metadata: app_metadata ?? {},
          user_metadata: user_metadata ?? {},
          created_at: '',
        },
      },
      error: null,
    }
  }
  return client
}
