import 'server-only'
import { createServerClient } from '@supabase/ssr'
import type { SupabaseClient } from '@supabase/supabase-js'
import { cookies } from 'next/headers'
import { getSupabaseClientEnv } from '@/lib/env'
import { acting } from './acting'

export async function createClient(): Promise<SupabaseClient> {
  // Un pedido de Claude no trae la cookie: trabaja con el token de la persona (lib/supabase/acting.ts).
  const session = acting()
  if (session) return session.client

  const cookieStore = await cookies()
  const { url, anonKey } = getSupabaseClientEnv()

  return createServerClient(url, anonKey, {
    cookies: {
      getAll() {
        return cookieStore.getAll()
      },
      setAll(cookiesToSet) {
        try {
          for (const { name, value, options } of cookiesToSet) {
            cookieStore.set(name, value, options)
          }
        } catch {
          // Server Component context: cookies are read-only.
          // The proxy/middleware refreshes the session, so this is safe to ignore here.
        }
      },
    },
  })
}
