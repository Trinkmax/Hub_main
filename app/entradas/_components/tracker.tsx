'use client'

import { usePathname } from 'next/navigation'
import { useEffect } from 'react'
import { parseSource, rememberSource } from '@/lib/ticketing/attribution'
import { installPixel, trackPixel } from '@/lib/ticketing/pixel'

/**
 * Lo que se cuenta en todas las páginas de entradas: de qué página de marketing llegó (`?desde=`) y, con píxel, cada pantalla
 * que se mira. Lo de cada pantalla (la película, la compra, el pago) lo cuenta cada una.
 *
 * Menos la de la entrada ya comprada: su dirección es la llave de la entrada y a Meta no le llega (`sendPurchase`).
 */
export function Tracker({ pixelId }: { pixelId: string | null }) {
  const pathname = usePathname()

  // Una vez por pantalla, no por cada cambio de ?fecha=.
  useEffect(() => {
    const source = parseSource(new URLSearchParams(window.location.search).get('desde'))
    if (source) rememberSource(source)
    if (!pixelId || /\/mi-entrada(?:\/|$)/.test(pathname)) return
    installPixel(pixelId)
    trackPixel('PageView')
  }, [pathname, pixelId])

  return null
}
