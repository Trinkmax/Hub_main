import type { Viewport } from 'next'
import { getPublicMeasure } from '@/lib/ticketing/queries'
import { viewerIsTeam } from '@/lib/ticketing/viewer'
import { Tracker } from '../_components/tracker'
import '../entradas.css'

/**
 * La sala: todas las páginas públicas de entradas van a oscuras, siempre (no
 * siguen el tema del panel). La barra del celular también: sin esto, en un
 * iPhone en modo claro quedaba una franja crema arriba de la pantalla negra.
 */
export const viewport: Viewport = {
  themeColor: '#090d0b',
  colorScheme: 'dark',
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
}

export default async function EntradasLayout({
  children,
  params,
}: {
  children: React.ReactNode
  params: Promise<{ tenantSlug: string }>
}) {
  const { tenantSlug } = await params
  // El equipo del bar mira estas páginas todo el día: no se lo cuenta. Con el píxel, los anuncios aprenderían de gente que no
  // compra; en Marketing › Píxel, las visitas serían del bar.
  const measure = (await viewerIsTeam()) ? null : await getPublicMeasure(tenantSlug)
  return (
    <div className="ent">
      {/* El rebote del scroll en iPhone deja ver el fondo del <body> (crema en
          el resto de la app): mientras se está en la sala, también es noche. */}
      <style>{'html,body{background-color:#090d0b}'}</style>
      <div className="ent-grain" aria-hidden />
      {/* Antes que la página: sus efectos corren primero. */}
      <Tracker pixelId={measure?.pixelId ?? null} tenantId={measure?.tenantId ?? null} />
      {children}
    </div>
  )
}
