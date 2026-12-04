import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { cache } from 'react'
import { getAppUrl } from '@/lib/app-url'
import { getPublishedLandingLink } from '@/lib/landings/sell-queries'
import { parseSource } from '@/lib/ticketing/attribution'
import { parseBranchParam } from '@/lib/ticketing/branches'
import { formatPesos } from '@/lib/ticketing/pricing'
import { getPublicExperience } from '@/lib/ticketing/queries'
import { viewerOwnsTenant } from '@/lib/ticketing/viewer'
import { BuyView } from './_components/buy-view'

/**
 * La compra directa: solo la entrada, sin la película contada alrededor. Es el link de los botones «Comprar» de las páginas de
 * marketing (Páginas › Vender): quien llega ya leyó de qué se trata en la página de la que viene (`?desde=`), y acá elige
 * fecha, cuántos van y paga. Sirve igual para un evento que no está en la cartelera y para una película.
 */
export const dynamic = 'force-dynamic'

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

const resolvePage = cache(async (tenantSlug: string, slug: string) => {
  const page = await getPublicExperience(tenantSlug, slug)
  if (page) return page
  if (!(await viewerOwnsTenant(tenantSlug))) return null
  return getPublicExperience(tenantSlug, slug, { allowUnpublished: true })
})

export async function generateMetadata({
  params,
}: {
  params: Promise<{ tenantSlug: string; slug: string }>
}): Promise<Metadata> {
  const { tenantSlug, slug } = await params
  const page = await resolvePage(tenantSlug, slug)
  if (!page) return { title: 'Reservá tu lugar' }
  const { experience, venue } = page
  const title = `${experience.title} · ${venue.tenantName}`
  const from = experience.depositCents > 0 ? experience.depositCents : experience.priceCents
  const description =
    experience.tagline ?? `Reservá tu lugar desde ${formatPesos(from)} por persona.`
  const image = experience.heroUrl ?? experience.cardUrl ?? experience.posterUrl
  const url = `${await getAppUrl()}/entradas/${tenantSlug}/${experience.slug}/comprar`
  return {
    title: { absolute: title },
    description,
    // Es un paso de compra, no una página para encontrar en Google.
    robots: { index: false, follow: false },
    openGraph: {
      title,
      description,
      url,
      siteName: venue.tenantName,
      type: 'website',
      images: image ? [{ url: image, alt: experience.title }] : undefined,
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
      images: image ? [image] : undefined,
    },
  }
}

export default async function ComprarPage({
  params,
  searchParams,
}: {
  params: Promise<{ tenantSlug: string; slug: string }>
  searchParams: Promise<{
    fecha?: string | string[]
    sucursal?: string | string[]
    desde?: string | string[]
  }>
}) {
  const [{ tenantSlug, slug }, sp] = await Promise.all([params, searchParams])
  const page = await resolvePage(tenantSlug, slug)
  if (!page) notFound()
  const source = parseSource(sp.desde)
  // Solo una página publicada de ESTE bar: la flecha no puede llevar a cualquier lado.
  const landing = source ? await getPublishedLandingLink(page.venue.tenantId, source) : null
  return (
    <BuyView
      page={page}
      fecha={typeof sp.fecha === 'string' && DATE_RE.test(sp.fecha) ? sp.fecha : null}
      sucursal={parseBranchParam(sp.sucursal)}
      backHref={
        landing ??
        (page.experience.listed ? `/entradas/${tenantSlug}/${page.experience.slug}` : null)
      }
    />
  )
}
