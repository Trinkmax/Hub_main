/**
 * La cuenta y los datos del bar, del lado de HUB Impresoras.
 *
 * Entra con la cuenta de la cocina (`pos_kitchen_queue` la deja leer: cocina, caja, mozo y dueño) con la
 * clave pública del proyecto, la misma que viaja en cada página de la app. Nunca la clave de servicio:
 * lo que puede ver o hacer el programa lo deciden las políticas de la base, como en la pantalla de cocina.
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { KitchenQueue } from '@/lib/pos/types'

/** Dónde guarda la sesión la librería (la app la guarda cifrada en el disco). */
export type AuthStorage = {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
  removeItem: (key: string) => void
}

/** `fetch` con un límite: un pedido que no vuelve no puede dejar al programa esperando para siempre. */
export const timedFetch: typeof fetch = (input, init) => {
  const controller = new AbortController()
  // El límite cubre también leer la respuesta: no se cancela al llegar los encabezados.
  const timer = setTimeout(() => controller.abort(new Error('el servidor no contesta')), 20_000)
  timer.unref()
  const outer = init?.signal
  if (outer) {
    if (outer.aborted) controller.abort(outer.reason)
    else outer.addEventListener('abort', () => controller.abort(outer.reason), { once: true })
  }
  return fetch(input, { ...init, signal: controller.signal })
}

export function createAgentClient(url: string, anonKey: string, storage: AuthStorage) {
  return createClient(url, anonKey, {
    global: { fetch: timedFetch },
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: false,
      storage,
    },
  })
}

/**
 * De quién es la sesión guardada en esta compu. La librería la borra sola cuando la cuenta deja de servir
 * (le cambiaron la contraseña), así que si está guardada, la cuenta sigue valiendo aunque ahora no haya
 * internet para renovarla. `null` si no hay ninguna.
 */
export function storedAccount(
  record: Readonly<Record<string, string>>,
): { id: string; email: string | null } | null {
  for (const [key, value] of Object.entries(record)) {
    if (!key.endsWith('-auth-token')) continue
    try {
      const saved = JSON.parse(value) as {
        refresh_token?: unknown
        user?: { id?: unknown; email?: unknown } | null
      } | null
      if (typeof saved?.refresh_token !== 'string' || typeof saved.user?.id !== 'string') continue
      return {
        id: saved.user.id,
        email: typeof saved.user.email === 'string' ? saved.user.email : null,
      }
    } catch {
      // guardada a medias: es como no tenerla
    }
  }
  return null
}

export async function readQueue(supabase: SupabaseClient, branchId: string): Promise<KitchenQueue> {
  const { data, error } = await supabase.rpc('pos_kitchen_queue', { p_branch_id: branchId })
  if (error) throw new Error(error.message || error.code || 'error')
  if (!data || typeof data !== 'object') throw new Error('respuesta vacía')
  const queue = data as KitchenQueue
  if (!Array.isArray(queue.tickets) || !Array.isArray(queue.stations)) {
    throw new Error('respuesta inesperada')
  }
  return queue
}

/** ¿Es un problema de la cuenta (vencida, contraseña cambiada) y no de internet? */
export function isAuthError(message: string): boolean {
  return /jwt|token|auth|401|refresh|session|not authenticated|invalid claim/i.test(message)
}

/** ¿Es un problema de internet o del servidor? */
export function isNetworkError(message: string): boolean {
  return /fetch failed|network|ENOTFOUND|EAI_AGAIN|ECONN|ETIMEDOUT|no contesta|aborted|socket/i.test(
    message,
  )
}

/** El error de entrar, en castellano. */
export function loginError(message: string): string {
  if (/invalid login credentials|invalid_credentials/i.test(message)) {
    return 'El mail o la contraseña no coinciden.'
  }
  if (/email not confirmed/i.test(message)) return 'Esa cuenta todavía no confirmó el mail.'
  if (/rate limit|too many/i.test(message)) {
    return 'Muchos intentos seguidos. Esperá un minuto y probá de nuevo.'
  }
  if (isNetworkError(message)) return 'No hay internet o el servidor no contesta. Probá de nuevo.'
  return 'No pude entrar con esos datos. Probá de nuevo.'
}

export type PlaceBranch = { id: string; name: string }
export type Place = {
  id: string
  slug: string
  name: string
  logoUrl: string | null
  timeZone: string
  role: string
  branches: PlaceBranch[]
}

type TenantRow = {
  id: string
  slug: string
  name: string
  logo_url: string | null
  timezone: string | null
}

/** Los bares de la cuenta, cada uno con sus sucursales (la principal primero). */
export async function listPlaces(supabase: SupabaseClient, userId: string): Promise<Place[]> {
  const { data: memberships, error } = await supabase
    .from('memberships')
    .select('role, tenants(id, slug, name, logo_url, timezone)')
    .eq('user_id', userId)
  if (error) throw new Error(`No pude leer los bares de la cuenta: ${error.message}`)
  const places: Place[] = []
  for (const row of memberships ?? []) {
    const raw = (row as { tenants: TenantRow | TenantRow[] | null; role: string }).tenants
    const tenant = Array.isArray(raw) ? raw[0] : raw
    if (!tenant || places.some((place) => place.id === tenant.id)) continue
    const { data: branches, error: branchError } = await supabase
      .from('branches')
      .select('id, name, is_default')
      .eq('tenant_id', tenant.id)
      .order('is_default', { ascending: false })
      .order('name', { ascending: true })
    if (branchError) throw new Error(`No pude leer las sucursales: ${branchError.message}`)
    places.push({
      id: tenant.id,
      slug: tenant.slug,
      name: tenant.name,
      logoUrl: tenant.logo_url,
      timeZone: tenant.timezone || 'America/Argentina/Cordoba',
      role: (row as { role: string }).role,
      branches: ((branches ?? []) as { id: string; name: string }[]).map((branch) => ({
        id: branch.id,
        name: branch.name,
      })),
    })
  }
  return places.sort((a, b) => a.name.localeCompare(b.name, 'es'))
}
