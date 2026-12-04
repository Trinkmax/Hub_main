import { notFound } from 'next/navigation'
import { TutorialsGallery } from '@/components/tutorials/tutorials-gallery'
import { getAppUrl } from '@/lib/app-url'
import { requireTenantAccess, TenantNotFoundError } from '@/lib/tenant'
import { loadTutorials } from '@/lib/tutorials/queries'

export const metadata = { title: 'Salón · Tutoriales' }
export const dynamic = 'force-dynamic'

/**
 * Los tutoriales en el celular de quien atiende: se abren desde «Tu cuenta». Los mismos del panel y en la misma pantalla,
 * sin la parte de cargarlos: eso lo hace un dueño desde el panel.
 */
export default async function SalonTutorialesPage({
  params,
}: {
  params: Promise<{ tenantSlug: string }>
}) {
  const { tenantSlug } = await params

  let access: Awaited<ReturnType<typeof requireTenantAccess>>
  try {
    access = await requireTenantAccess(tenantSlug)
  } catch (error) {
    if (error instanceof TenantNotFoundError) notFound()
    throw error
  }
  if (access.role === 'accountant') notFound()

  const [data, appUrl] = await Promise.all([loadTutorials(access), getAppUrl()])
  return (
    <TutorialsGallery
      slug={tenantSlug}
      data={data}
      shareBase={`${appUrl}/${tenantSlug}/tutoriales`}
      inSalon
    />
  )
}
