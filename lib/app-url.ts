import { headers } from 'next/headers'
import { canonicalAppUrl, isLocalUrl } from '@/lib/canonical-url'
import { isLandingsHost } from '@/lib/landings/security'

/**
 * Devuelve la base URL canónica de la app, sin trailing slash.
 *
 * Prioridad de resolución (de más confiable a menos):
 *   1. Host de la request actual (siempre correcto en server components),
 *      salvo que sea el de las páginas de marketing: un link a la app armado
 *      con ese host no abre nada (la barra «Comprar» de una página, 04/12/2026)
 *   2. Lo que dice la configuración (`canonicalAppUrl`): NEXT_PUBLIC_APP_URL si
 *      no es localhost, y si no el dominio de producción que inyecta Vercel
 *
 * Esto hace que los QRs impresos, links del panel cliente, etc. siempre
 * apunten al dominio real desde donde se accedió, sin depender de la env
 * var manual.
 */
export async function getAppUrl(): Promise<string> {
  try {
    const h = await headers()
    const host = h.get('host')
    if (host && !isLocalUrl(host) && !isLandingsHost(host)) {
      const proto = h.get('x-forwarded-proto') ?? 'https'
      return `${proto}://${host}`
    }
  } catch {
    // headers() no disponible (build time, edge non-request context, etc.)
  }
  return canonicalAppUrl()
}
