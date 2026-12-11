import type { ReactNode } from 'react'
import { SectionTabsLayout } from '@/components/shell/section-tabs-server'

/** Marketing › Píxel, con las pestañas de Marketing arriba. */
export default async function PixelLayout({
  children,
  params,
}: {
  children: ReactNode
  params: Promise<{ tenantSlug: string }>
}) {
  const { tenantSlug } = await params
  return (
    <SectionTabsLayout section="marketing" tenantSlug={tenantSlug}>
      {children}
    </SectionTabsLayout>
  )
}
