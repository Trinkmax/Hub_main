import { notFound, redirect } from 'next/navigation'
import { TutorialsBoard } from '@/components/tutorials/tutorials-board'
import { TutorialsGallery } from '@/components/tutorials/tutorials-gallery'
import { PageShell } from '@/components/ui/page-shell'
import { getAppUrl } from '@/lib/app-url'
import { opensPanel, requireTenantAccess, TenantNotFoundError } from '@/lib/tenant'
import { loadTutorials } from '@/lib/tutorials/queries'

export const metadata = { title: 'Tutoriales' }

// Qué le falta a cada uno cambia mientras mira: nada que prerenderizar.
export const dynamic = 'force-dynamic'

/**
 * Tutoriales (docs/features/tutoriales.md): los videos de cómo se usa, cada uno los de su rol. Pedido de Nacho Badra del
 * 02/12/2026: «cuando te dicen "¿tenés un video de esto?", le decís: está en tutoriales, se llama tal». Un dueño además los
 * carga y ve quién falta. `?v=<id>` abre ese video: es el link que se manda.
 */
export default async function TutorialesPage({
  params,
  searchParams,
}: {
  params: Promise<{ tenantSlug: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const [{ tenantSlug }, sp] = await Promise.all([params, searchParams])

  let access: Awaited<ReturnType<typeof requireTenantAccess>>
  try {
    access = await requireTenantAccess(tenantSlug)
  } catch (error) {
    if (error instanceof TenantNotFoundError) notFound()
    throw error
  }
  // La contadora entra solo a Administración.
  if (access.role === 'accountant') notFound()
  // Quien no usa el panel (la cocina) los ve en el salón: el link que le mandan es el mismo para todos.
  if (!opensPanel(access)) {
    const query = typeof sp.v === 'string' ? `?v=${encodeURIComponent(sp.v)}` : ''
    redirect(`/${tenantSlug}/salon/tutoriales${query}`)
  }

  const [data, appUrl] = await Promise.all([loadTutorials(access, { manage: true }), getAppUrl()])
  const shareBase = `${appUrl}/${tenantSlug}/tutoriales`

  return (
    // Con menos aire arriba que el resto: abierto un video, lo que importa es el video.
    <PageShell width="comfortable" className="py-5 sm:py-6">
      {data.manage ? (
        <TutorialsBoard slug={tenantSlug} data={data} manage={data.manage} shareBase={shareBase} />
      ) : (
        <TutorialsGallery slug={tenantSlug} data={data} shareBase={shareBase} />
      )}
    </PageShell>
  )
}
