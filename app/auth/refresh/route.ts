import { NextResponse } from 'next/server'
import { safeNext } from '@/lib/auth/pin'
import { createClient } from '@/lib/supabase/server'
import { SESSION_REFRESHED_COOKIE } from '@/lib/tenant/landing'

export const dynamic = 'force-dynamic'

/**
 * Pone al día la sesión y sigue. Acá llega, desde los layouts (`layoutRedirect`), alguien a quien le cambiaron el rol con la app
 * abierta: el token vuelve a pedirse con lo que hoy dice la base y recién entonces va a su inicio.
 */
export async function GET(request: Request) {
  const { searchParams, origin } = new URL(request.url)
  const next = new URL(safeNext(searchParams.get('next')), origin)
  // «/\otro.sitio» también arranca con una barra: solo direcciones de esta app.
  const target = next.origin === origin ? next : new URL('/', origin)

  const supabase = await createClient()
  const { error } = await supabase.auth.refreshSession()
  if (error) {
    console.error('[auth.refresh]', error.code ?? error.status, error.message)
    const login = new URL('/login', origin)
    login.searchParams.set('reason', 'session')
    login.searchParams.set('redirectTo', target.pathname)
    return NextResponse.redirect(login)
  }
  const response = NextResponse.redirect(target)
  response.cookies.set(SESSION_REFRESHED_COOKIE, '1', {
    path: '/',
    maxAge: 20,
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
  })
  return response
}
