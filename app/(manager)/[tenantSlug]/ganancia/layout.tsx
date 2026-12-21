import type { ReactNode } from 'react'
import { SectionTabsLayout } from '@/components/shell/section-tabs-server'

/**
 * Resumen › Ganancia (docs/features/costos.md): lo vendido contra lo que costó hacerlo, con las pestañas del Resumen
 * arriba (el Resumen y «En vivo» son las otras dos).
 */
export default async function GananciaLayout({
  children,
  params,
}: {
  children: ReactNode
  params: Promise<{ tenantSlug: string }>
}) {
  const { tenantSlug } = await params
  return (
    <SectionTabsLayout section="inicio" tenantSlug={tenantSlug}>
      {children}
    </SectionTabsLayout>
  )
}
