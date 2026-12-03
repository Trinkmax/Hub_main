import type { ReactNode } from 'react'
import { SectionTabsLayout } from '@/components/shell/section-tabs-server'

/** La Carta: los productos, las Promos (docs/features/promos.md), los Precios y Cocina y aclaraciones, como pestañas. */
export default async function CartaLayout({
  children,
  params,
}: {
  children: ReactNode
  params: Promise<{ tenantSlug: string }>
}) {
  const { tenantSlug } = await params
  return (
    <SectionTabsLayout section="carta" tenantSlug={tenantSlug}>
      {children}
    </SectionTabsLayout>
  )
}
