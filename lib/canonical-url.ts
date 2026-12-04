import { isLandingsHost } from '@/lib/landings/security'

export const isLocalUrl = (url: string): boolean => /^(?:https?:\/\/)?(?:localhost|127\.)/.test(url)

/** El dominio de las páginas de marketing sirve solo páginas: ahí no hay ni entradas, ni carta, ni panel. */
const servesTheApp = (url: string): boolean => {
  try {
    return !isLandingsHost(new URL(url).host)
  } catch {
    return false
  }
}

/**
 * La dirección de la app sin mirar el pedido: lo que dice la configuración, sin barra al final. Para cuando no hay pedido (un proceso
 * automático) o llegó por un dominio que no es el de la app. En producción `NEXT_PUBLIC_APP_URL` quedó en `localhost`, así que manda el
 * dominio que declara Vercel.
 */
export function canonicalAppUrl(): string {
  const explicit = process.env.NEXT_PUBLIC_APP_URL?.trim().replace(/\/$/, '')
  if (explicit && !isLocalUrl(explicit) && servesTheApp(explicit)) return explicit

  for (const host of [
    process.env.NEXT_PUBLIC_VERCEL_PROJECT_PRODUCTION_URL ??
      process.env.VERCEL_PROJECT_PRODUCTION_URL,
    process.env.NEXT_PUBLIC_VERCEL_URL ?? process.env.VERCEL_URL,
  ]) {
    if (host && servesTheApp(`https://${host}`)) return `https://${host}`
  }
  return explicit || 'http://localhost:3000'
}
