import 'server-only'

import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { getSupabaseClientEnv } from '@/lib/env'
import { RateLimitedError, rateLimit } from '@/lib/rate-limit'
import { passwordLoginAt } from './first-password'

/**
 * Volver a pedir la contraseña antes de algo que deja una puerta abierta (hoy, conectar Claude): en una compu del bar
 * puede estar la sesión de otro, y un PIN lo puede saber más de uno.
 */

/** Hasta cuándo vale la que puso al entrar. La base da un poco más (`claude_connect`), por si tarda en tocar. */
const RECENT_MS = 10 * 60_000

export function typedPasswordRecently(claims: unknown, now = Date.now()): boolean {
  const at = passwordLoginAt(claims)
  return at !== null && at * 1000 > now - RECENT_MS
}

export type PasswordCheck<T> = { ok: true; value: T } | { ok: false; message: string }

/**
 * Corre `run` con un ingreso recién hecho con esa contraseña. Va aparte de la sesión del navegador, que queda como
 * estaba, y se cierra al terminar.
 */
export async function withPassword<T>(
  person: { userId: string; email: string; password: string },
  run: (client: SupabaseClient) => PromiseLike<T>,
): Promise<PasswordCheck<T>> {
  try {
    rateLimit({ key: `reauth:${person.userId}`, limit: 8, windowMs: 10 * 60_000 })
  } catch (error) {
    if (!(error instanceof RateLimitedError)) throw error
    return { ok: false, message: 'Demasiados intentos. Probá en unos minutos.' }
  }
  const { url, anonKey } = getSupabaseClientEnv()
  const client = createClient(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  })
  const { error } = await client.auth.signInWithPassword({
    email: person.email,
    password: person.password,
  })
  if (error) {
    if (error.status === 429) {
      return { ok: false, message: 'Demasiados intentos. Esperá un minuto.' }
    }
    if (error.code === 'invalid_credentials' || error.status === 400) {
      return { ok: false, message: 'Esa no es tu contraseña de HUB.' }
    }
    console.error('[auth.reauth]', error.code ?? error.status ?? 'red')
    return { ok: false, message: 'No pudimos comprobar tu contraseña. Probá de nuevo.' }
  }
  try {
    return { ok: true, value: await run(client) }
  } finally {
    const { error: left } = await client.auth.signOut({ scope: 'local' })
    if (left) console.error('[auth.reauth.close]', left.code ?? left.status ?? 'red')
  }
}
