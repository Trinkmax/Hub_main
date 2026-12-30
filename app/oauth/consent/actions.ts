'use server'

import { cookies, headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { canonicalAppUrl } from '@/lib/canonical-url'
import { allowConsent, type ConsentAnswer, denyConsent } from '@/lib/mcp/consent'
import { requestOrigin } from '@/lib/mcp/url'
import { createClient } from '@/lib/supabase/server'
import { VIEW_AS_COOKIE } from '@/lib/tenant/view-as'

/** Las tres respuestas a «Claude quiere entrar». `lib/mcp/consent.ts` vuelve a mirar todo antes de cada una. */

async function origin(): Promise<string> {
  return requestOrigin(await headers(), canonicalAppUrl())
}

export async function allowAction(
  authorizationId: string,
  password?: string,
): Promise<ConsentAnswer> {
  const typed = typeof password === 'string' ? password.slice(0, 200) : ''
  return allowConsent(String(authorizationId), await origin(), typed)
}

export async function denyAction(authorizationId: string): Promise<ConsentAnswer> {
  return denyConsent(String(authorizationId), await origin())
}

/** «¿No sos vos?»: sale de esta cuenta en este equipo y, con la otra, vuelve al mismo pedido. */
export async function switchAccountAction(authorizationId: string): Promise<void> {
  const supabase = await createClient()
  await supabase.auth.signOut({ scope: 'local' })
  // «Ver como» no sobrevive al cambio de cuenta (como al cerrar sesión).
  ;(await cookies()).delete(VIEW_AS_COOKIE)
  const back = `/oauth/consent?authorization_id=${encodeURIComponent(String(authorizationId))}`
  redirect(`/login?redirectTo=${encodeURIComponent(back)}`)
}
