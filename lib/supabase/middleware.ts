import { createServerClient } from '@supabase/ssr'
import type { SupabaseClient } from '@supabase/supabase-js'
import { type NextRequest, NextResponse } from 'next/server'
import { firstPasswordRedirect } from '@/lib/auth/first-password'
import { canonicalAppUrl, isLocalUrl } from '@/lib/canonical-url'
import { getSupabaseClientEnv } from '@/lib/env'
import { isLandingsHost } from '@/lib/landings/security'
import {
  claimForSlug,
  claimForTenantId,
  isConnectedAppToken,
  readActiveTenantId,
  readTenantClaims,
} from '@/lib/tenant/claims'
import {
  canOpenPanelPath,
  canOpenSalonPath,
  homePathFor,
  type PermissionViewer,
  readPermissions,
} from '@/lib/tenant/permissions'
// Fuente ÚNICA de slugs reservados (evitamos el set duplicado/divergente de antes).
import { isTenantRole, RESERVED_SLUGS, type TenantRole } from '@/lib/tenant/types'
import { routingViewer, VIEW_AS_COOKIE } from '@/lib/tenant/view-as'
import { BRANCH_PARAM_HEADER, branchParamOf, PATH_HEADER, WORKSPACE_HEADER } from '@/lib/workspace'

const PUBLIC_PATHS = new Set([
  '/login',
  '/auth/callback',
  '/manifest.webmanifest',
  '/sw.js',
  '/apple-touch-icon.png',
  '/robots.txt',
  '/forgot-password',
  '/api/version', // qué versión está publicada: la pregunta cada pantalla abierta para ponerse al día sola
])
const PUBLIC_PREFIXES = [
  '/capture/',
  '/subir/', // la foto del comprobante por QR: el celular sube sin sesión (capability por token)
  '/m/', // QR de mesa del servicio anterior (retirado): un QR viejo impreso lleva a la carta del bar
  '/c/',
  '/carta/', // carta read-only pública (QR de la carta)
  '/r/', // página pública de reseña
  '/v/', // QR de canje del socio: lo abre sin sesión para mostrárselo al mozo
  '/e/', // QR de una entrada: sin sesión lleva a la entrada del cliente
  '/l/', // link público del bar (bio de Instagram)
  '/p/', // páginas HTML que sube el bar (landings)
  '/entradas/', // cartelera, página de cada película y la entrada del cliente
  '/api/wallet/', // pulso de la billetera del socio (capability por qr_token, sin sesión)
  '/api/entradas/paso', // cada paso de una visita a la cartelera (Marketing › Píxel): lo manda la cartelera, pública
  '/api/webhooks/',
  '/api/cron/', // jobs de fondo: se auto-protegen con Bearer CRON_SECRET en cada route handler
  '/mcp/', // el conector de Claude: entra con el token de la persona, no con la cookie (lib/mcp/gate.ts)
  '/.well-known/oauth-protected-resource/', // le dice a Claude dónde se entra
  '/_next/',
  '/auth/',
  '/icons/',
  '/forgot-password',
]

/**
 * Endpoints máquina-a-máquina: nunca traen cookie de sesión de un humano
 * (pg_cron, Meta, el pulso de la billetera). Para estos ni instanciamos el
 * cliente de Supabase — cero trabajo en el proxy.
 */
const MACHINE_PREFIXES = [
  '/api/cron/',
  '/api/webhooks/',
  '/api/wallet/',
  '/api/version', // sin sesión y muy seguido (ver `proxy.ts`): si alguna vez pasa por acá, que no haga nada
  '/api/entradas/paso', // lo mismo: cada paso de una visita a la cartelera, sin sesión que refrescar
  '/mcp/', // Claude: trae su token en cada pedido
  '/.well-known/oauth-protected-resource/',
  // Las landings del bar son 100% anónimas: no hay sesión que refrescar y el
  // Route Handler no lee cookies. Saltear el cliente de Supabase le saca un
  // hop a cada visita que llega desde Instagram.
  '/p/',
  '/_next/',
  '/icons/',
]

export function isPublicPath(pathname: string) {
  if (PUBLIC_PATHS.has(pathname)) return true
  if (PUBLIC_PREFIXES.some((prefix) => pathname.startsWith(prefix))) return true
  if (pathname === '/favicon.ico' || pathname.startsWith('/static/')) return true
  // Cualquier asset estático con extensión común no requiere auth.
  if (
    /\.(?:png|jpg|jpeg|webp|svg|ico|gif|woff2?|ttf|otf|css|js|map|webmanifest)$/i.test(pathname)
  ) {
    return true
  }
  return false
}

export function isMachinePath(pathname: string) {
  return MACHINE_PREFIXES.some((prefix) => pathname.startsWith(prefix))
}

/** La sesión de Supabase en el navegador, entera o en pedazos (`.0`, `.1`…). */
const SESSION_COOKIE = /^sb-.+-auth-token(\.\d+)?$/

type ViewerLookup = PermissionViewer & { slug: string }

// ── Fallbacks a la DB ───────────────────────────────────────────────────────
// Sólo se usan cuando el JWT todavía no trae `app_metadata.tenants` (token
// emitido antes del deploy del hook; expira en ≤1 h). Después de eso el proxy
// no toca la DB nunca.

/** Con lo que puede de verdad (su rol pudo haber cambiado); si no se puede leer, lo de fábrica. */
async function withPermissions(
  supabase: SupabaseClient,
  tenantId: unknown,
  role: TenantRole,
): Promise<PermissionViewer> {
  const { data } =
    typeof tenantId === 'string'
      ? await supabase.rpc('my_permissions', { p_tenant: tenantId })
      : { data: null }
  return { role, permissions: readPermissions(data, role) }
}

async function getViewerForSlug(
  supabase: SupabaseClient,
  userId: string,
  slug: string,
): Promise<PermissionViewer | null> {
  const { data, error } = await supabase
    .from('memberships')
    .select('role, tenant_id, tenants!inner(slug)')
    .eq('user_id', userId)
    .eq('tenants.slug', slug)
    .maybeSingle()

  const row = data as { role?: unknown; tenant_id?: unknown } | null
  if (error || !isTenantRole(row?.role)) return null
  return withPermissions(supabase, row.tenant_id, row.role)
}

async function getActiveViewer(
  supabase: SupabaseClient,
  userId: string,
  activeTenantId: string,
): Promise<ViewerLookup | null> {
  const { data, error } = await supabase
    .from('memberships')
    .select('role, tenants!inner(slug)')
    .eq('user_id', userId)
    .eq('tenant_id', activeTenantId)
    .maybeSingle()

  if (error || !data) return null
  const row = data as unknown as {
    role: string
    tenants: { slug: string } | { slug: string }[]
  }
  const slug = Array.isArray(row.tenants) ? row.tenants[0]?.slug : row.tenants.slug
  if (!slug || !isTenantRole(row.role)) return null
  return { ...(await withPermissions(supabase, activeTenantId, row.role)), slug }
}

/** `/{slug}/salon…` — el workspace mobile del staff, que es light-only. */
const SALON_PATH_RE = /^\/[^/]+\/salon(?:\/|$)/

export function isSalonWorkspacePath(pathname: string): boolean {
  const slug = pathname.split('/').filter(Boolean)[0]
  if (!slug || RESERVED_SLUGS.has(slug)) return false
  return SALON_PATH_RE.test(pathname)
}

/** El mismo formato de slug que valida el Route Handler de /p/[slug]. */
const LANDING_SLUG_RE = /^[a-z0-9][a-z0-9-]{1,39}$/

/**
 * El host dedicado a las landings (si está configurado) sirve SÓLO landings.
 *
 * Es la mitad de la protección del modo A: en ese origen el HTML del bar corre
 * sin sandbox, así que lo que garantiza que no haya nada que robar es que ahí
 * NUNCA se pueda iniciar sesión. Login, panel, API y salón no existen en ese
 * host: se rebotan al dominio principal.
 *
 * Además la URL queda corta y linda — `paginas.tudominio/halloween` — porque
 * `/[slug]` se reescribe internamente a `/p/[slug]`, que es donde vive el
 * Route Handler.
 */
function serveLandingsHost(request: NextRequest): NextResponse | null {
  const { pathname } = request.nextUrl
  if (!isLandingsHost(request.headers.get('host'))) return null

  // `/p/<slug>` → `/…` : una sola URL canónica por página.
  if (pathname.startsWith('/p/')) {
    const url = request.nextUrl.clone()
    url.pathname = pathname.slice(2)
    return NextResponse.redirect(url, 308)
  }

  const slug = pathname.slice(1)
  if (LANDING_SLUG_RE.test(slug)) {
    const url = request.nextUrl.clone()
    url.pathname = `/p/${slug}`
    return NextResponse.rewrite(url)
  }

  // Todo lo demás no vive acá: va al dominio de la app, con la query entera
  // (`?desde=` dice de qué página vino una compra). Nunca a localhost desde un
  // dominio de verdad: en producción la variable decía eso y un link a las
  // entradas puesto en una página terminaba en la nada. Si no sabemos cuál es,
  // 404 seco (mejor eso que servir el panel en un origen donde el HTML de
  // terceros corre suelto).
  const target = new URL(`${pathname}${request.nextUrl.search}`, canonicalAppUrl())
  // Guard anti-loop: si alguien configuró el host de landings igual al del
  // panel, redirigir acá sería un rebote infinito. Mejor 404 seco.
  // OJO AL PROBAR EN LOCAL: si usás `localhost` y `127.0.0.1` como los dos
  // hosts, el dev server los toma como el MISMO origen y devuelve el
  // `Location` relativo, con lo que parece un rebote infinito. Con dos hosts
  // de verdad (que es el caso en producción) el redirect sale absoluto.
  const strands = isLocalUrl(target.host) && !isLocalUrl(request.headers.get('host') ?? '')
  if (!isLandingsHost(target.host) && !strands) return NextResponse.redirect(target, 307)
  return new NextResponse('No encontrado', {
    status: 404,
    headers: { 'content-type': 'text/plain; charset=utf-8' },
  })
}

export async function updateSession(request: NextRequest) {
  const { pathname } = request.nextUrl

  // ANTES que nada: si el request llegó al host de las landings, ni siquiera
  // instanciamos el cliente de Supabase. Es tráfico anónimo por definición.
  const landingsResponse = serveLandingsHost(request)
  if (landingsResponse) return landingsResponse

  // El panel del salón se sirve SIEMPRE en modo claro (lo usa el mozo con el
  // celular a plena luz, y el dueño lo pidió explícito). Marcamos el request
  // acá para que el root layout emita el `<html>` claro DESDE EL SERVER y no
  // haya flash oscuro. Se setea sobre `request.headers` — no sobre la response —
  // porque `NextResponse.next({ request })` es lo que reenvía los headers al
  // render, y `response` se reasigna adentro de `setAll` en cada refresh de
  // cookies (setearlo ahí se perdería).
  if (isSalonWorkspacePath(pathname)) {
    try {
      request.headers.set(WORKSPACE_HEADER, 'salon')
    } catch {
      // Headers inmutables en algún runtime: el script no-flash del <head> es
      // la red de seguridad y corre igual antes del primer paint.
    }
  }

  // El path para el backstop de ruteo del layout del panel (roles acotados con
  // un JWT viejo). Mismo mecanismo que el de arriba; se pisa siempre, así que
  // un valor que mande el navegador no llega al render.
  try {
    request.headers.set(PATH_HEADER, pathname)
  } catch {
    // Sin el header el layout no hace el backstop (nunca rebota sin saber el
    // path): quedan este proxy, las páginas y la RLS.
  }

  // La sucursal del link (`?sucursal=cerro`): el layout no recibe los parámetros de la URL y tiene que dibujar la
  // misma sucursal que la página. Se pisa siempre (vacío si no hay), así que un valor del navegador no pasa.
  try {
    request.headers.set(BRANCH_PARAM_HEADER, branchParamOf(request.nextUrl.searchParams))
  } catch {
    // Sin el header se usa lo que eligió el dispositivo: el link directo pierde la sucursal, nada más.
  }

  let response = NextResponse.next({ request })

  if (isMachinePath(pathname)) return response

  const { url, anonKey } = getSupabaseClientEnv()

  const supabase = createServerClient(url, anonKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll()
      },
      setAll(cookiesToSet) {
        for (const { name, value } of cookiesToSet) {
          request.cookies.set(name, value)
        }
        response = NextResponse.next({ request })
        for (const { name, value, options } of cookiesToSet) {
          response.cookies.set(name, value, options)
        }
      },
    },
  })

  // getClaims() = refresh de la sesión si venció (y reenvío de las cookies
  // nuevas al render + al browser) + verificación LOCAL de la firma del JWT
  // (ES256 contra el JWKS del proyecto, cacheado en memoria por auth-js).
  // Cero round-trips a Supabase Auth en el camino feliz. NO reemplazar por
  // getUser(): ese endpoint era el cuello de botella (p50 100–200 ms desde
  // Vercel, cola de hasta 157 s en producción).
  const { data: claimsData } = await supabase.auth.getClaims()
  let claims = claimsData?.claims ?? null
  if (isConnectedAppToken(claims)) {
    // El pase de Claude puesto como cookie no es una sesión: se saca acá, así ninguna pantalla ni acción lo ve.
    claims = null
    const names = request.cookies.getAll().map(({ name }) => name)
    const session = names.filter((name) => SESSION_COOKIE.test(name))
    for (const name of session) request.cookies.delete(name)
    response = NextResponse.next({ request })
    for (const name of session) response.cookies.delete(name)
  }
  const userId = typeof claims?.sub === 'string' ? claims.sub : null

  if (!userId && !isPublicPath(pathname)) {
    const loginUrl = request.nextUrl.clone()
    loginUrl.pathname = '/login'
    loginUrl.search = ''
    // Con sus parámetros: el link de un tutorial (`?v=`) o el de una reserva vuelve a lo mismo después de entrar.
    const asked = new URLSearchParams(request.nextUrl.search)
    asked.delete('_rsc')
    const query = asked.toString()
    loginUrl.searchParams.set('redirectTo', query ? `${pathname}?${query}` : pathname)
    return NextResponse.redirect(loginUrl)
  }

  if (!userId || !claims) return response

  // La contraseña que le puso otra persona es para arrancar: hasta que elija la suya no pasa a ninguna
  // otra pantalla (`lib/auth/first-password.ts`). La marca viaja en el JWT: no cuesta un viaje a la base.
  const firstPassword = firstPasswordRedirect(claims.app_metadata, pathname, isPublicPath(pathname))
  if (firstPassword) {
    return NextResponse.redirect(new URL(firstPassword, request.url))
  }

  // Memberships desde el JWT (null = token viejo sin el claim → fallback a DB).
  const tenantClaims = readTenantClaims(claims.app_metadata)

  // Logged-in user landing on /login → bounce by role. Excepción: si un layout
  // nos mandó con ?reason=session es porque PostgREST rechazó el JWT que
  // getClaims() dio por bueno (clave revocada, skew de reloj) — rebotar a home
  // sería un loop; dejamos que el login re-emita la sesión.
  if (pathname === '/login') {
    if (request.nextUrl.searchParams.get('reason') === 'session') return response
    const activeTenantId = readActiveTenantId(claims.app_metadata)
    if (activeTenantId) {
      const lookup: ViewerLookup | null = tenantClaims
        ? claimForTenantId(tenantClaims, activeTenantId)
        : await getActiveViewer(supabase, userId, activeTenantId)
      if (lookup) {
        const viewer = routingViewer(lookup, request.cookies.get(VIEW_AS_COOKIE)?.value, userId)
        return NextResponse.redirect(
          new URL(homePathFor(viewer ?? lookup, lookup.slug), request.url),
        )
      }
    }
    return NextResponse.redirect(new URL('/', request.url))
  }

  // Ruteo por permisos dentro del tenant: cada uno abre las pantallas que su rol (como lo editó el dueño) le da, en el
  // panel y en el salón; cualquier otra lo lleva a su inicio. El dueño navega libre, salvo con «Ver como».
  // Es SOLO ruteo: la autorización real la hace cada layout/page contra la DB
  // (get_tenant_access bajo RLS) y cada Server Action con requirePermission.
  const segments = pathname.split('/').filter(Boolean)
  const slug = segments[0]
  const rest = segments.slice(1)

  if (slug && !RESERVED_SLUGS.has(slug)) {
    const claim = tenantClaims
      ? claimForSlug(tenantClaims, slug)
      : await getViewerForSlug(supabase, userId, slug)
    // «Ver como» (lib/tenant/view-as.ts): el dueño que mira el panel con otro rol se rutea como
    // ese rol. Solo baja permisos; las páginas vuelven a decidir con la base.
    const viewer = routingViewer(claim, request.cookies.get(VIEW_AS_COOKIE)?.value, userId)
    if (viewer) {
      const allowed =
        rest[0] === 'salon'
          ? canOpenSalonPath(viewer, rest.slice(1))
          : canOpenPanelPath(viewer, rest)
      const home = homePathFor(viewer, slug)
      // Nunca a la misma dirección: alguien sin nada prendido se queda en su inicio, que se lo dice.
      if (!allowed && home !== pathname) {
        return NextResponse.redirect(new URL(home, request.url))
      }
    }
  }

  return response
}
