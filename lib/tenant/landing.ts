import { claimForSlug, claimMatches, type TenantClaim } from './claims'
import {
  canOpenPanelPath,
  canOpenSalonPath,
  homePathFor,
  type PermissionViewer,
} from './permissions'

/**
 * A dónde va quien no puede abrir lo que pidió, según la BASE. PURO: lo usan los layouts del panel y del salón y lo prueba
 * `tests/lib/stale-session.test.ts`.
 *
 * El proxy rutea con el token, que puede quedar viejo hasta 1 h; el layout, con la base. Si a alguien le cambian el rol con la
 * app abierta, cada uno lo manda a un inicio distinto: de Mozo a Contenido iba del salón a la carta y de la carta al salón sin
 * parar. Por eso, con la sesión vieja, primero se la pone al día (`app/auth/refresh`) y recién después va a su inicio.
 */

/** Quien abre una pantalla: lo que dice la base (`PermissionViewer`) y lo que dice su sesión. */
export type WithSession = PermissionViewer & {
  user: { tenants: ReadonlyArray<TenantClaim> | null }
  viewAs: unknown
}

/** Pone al día la sesión y sigue a `?next=`. */
export const SESSION_REFRESH_PATH = '/auth/refresh'
/** Recién se puso al día: si todavía no alcanza, no se insiste. */
export const SESSION_REFRESHED_COOKIE = 'hub_session_refreshed'

/**
 * ¿La sesión todavía dice lo de antes? Sin la lista en el token no hay qué comparar; mirando como otro rol, lo que se muestra
 * es otro a propósito.
 */
export function claimsAreStale(access: WithSession, slug: string): boolean {
  return (
    access.user.tenants !== null &&
    access.viewAs === null &&
    !claimMatches(claimForSlug(access.user.tenants, slug), access)
  )
}

/**
 * `null`: se queda donde está (puede abrirlo, es el dueño, o no se sabe qué pidió: nunca rebotar a ciegas). También si la
 * sesión se puso al día recién y sigue distinta: no se dan vueltas, la página contesta lo que corresponda.
 */
export function layoutRedirect(
  access: WithSession,
  slug: string,
  path: string | null,
  justRefreshed: boolean,
): string | null {
  if (access.role === 'owner' || !path) return null
  const rest = path.split('/').filter(Boolean).slice(1)
  const allowed =
    rest[0] === 'salon' ? canOpenSalonPath(access, rest.slice(1)) : canOpenPanelPath(access, rest)
  if (allowed) return null
  const home = homePathFor(access, slug)
  if (claimsAreStale(access, slug)) {
    return justRefreshed ? null : `${SESSION_REFRESH_PATH}?next=${encodeURIComponent(home)}`
  }
  return home === path ? null : home
}
