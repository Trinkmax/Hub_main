import type { ReactNode } from 'react'
import { SectionTabsLayout } from '@/components/shell/section-tabs-server'

/**
 * Resumen › En vivo: las ventas del día en el salón, con las pestañas del Resumen arriba (el Resumen
 * es su otra pestaña).
 */
export default async function EnVivoLayout({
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
