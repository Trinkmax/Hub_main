'use client'

import { usePathname } from 'next/navigation'
import { useEffect } from 'react'
import { parseSource, rememberSource } from '@/lib/ticketing/attribution'
import { installPixel, trackPixel } from '@/lib/ticketing/pixel'
import { markStep, startVisits } from '@/lib/ticketing/visit'

/** Las pantallas que no se cuentan: la entrada ya comprada (su dirección es la llave de la entrada) y la de muestra. */
const NOT_COUNTED = /\/(?:mi-entrada|muestra)(?:\/|$)/

/**
 * Lo que se cuenta en todas las páginas de entradas: de qué página de marketing llegó (`?desde=`) y cada pantalla que se
 * mira, acá (Marketing › Píxel) y, si el bar lo cargó, en el píxel de Meta. Lo de cada pantalla (la película, la compra, el
 * pago) lo cuenta cada una.
 *
 * `tenantId` llega en null para quien tiene sesión del equipo: no se lo cuenta en ningún lado.
 */
export function Tracker({
  pixelId,
  tenantId,
}: {
  pixelId: string | null
  tenantId: string | null
}) {
  const pathname = usePathname()

  // Una vez por pantalla, no por cada cambio de ?fecha=.
  useEffect(() => {
    const source = parseSource(new URLSearchParams(window.location.search).get('desde'))
    if (source) rememberSource(source)
    startVisits({ tenantId, enabled: Boolean(tenantId) })
    if (NOT_COUNTED.test(pathname)) return
    markStep('view')
    if (!pixelId) return
    installPixel(pixelId)
    trackPixel('PageView')
  }, [pathname, pixelId, tenantId])

  return null
}
