import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { cache } from 'react'
import { getAppUrl } from '@/lib/app-url'
import type { PurchaseMeasure } from '@/lib/ticketing/pixel'
import { purchaseEventId } from '@/lib/ticketing/purchase-id'
import { getPublicOrder } from '@/lib/ticketing/queries'
import { orderIdSchema } from '@/lib/ticketing/schemas'
import { viewerIsTeam } from '@/lib/ticketing/viewer'
import { TopBar } from '../../../_components/chrome'
import { OrderView } from './_components/order-view'

/**
 * La entrada del cliente: adonde vuelve desde Mercado Pago y el link que
 * guarda. Nunca se indexa (lleva su nombre).
 */
export const dynamic = 'force-dynamic'

const resolveOrder = cache(async (tenantSlug: string, orderId: string) => {
  if (!orderIdSchema.safeParse(orderId).success) return null
  return getPublicOrder(tenantSlug, orderId)
})

export async function generateMetadata({
  params,
}: {
  params: Promise<{ tenantSlug: string; orderId: string }>
}): Promise<Metadata> {
  const { tenantSlug, orderId } = await params
  const page = await resolveOrder(tenantSlug, orderId)
  return {
    title: { absolute: page ? `Tu entrada · ${page.order.title}` : 'Tu entrada' },
    robots: { index: false, follow: false },
    // La dirección de esta pantalla es la llave de la entrada: al pasar de acá a otra página no viaja entera.
    referrer: 'strict-origin',
  }
}

export default async function MiEntradaPage({
  params,
  searchParams,
}: {
  params: Promise<{ tenantSlug: string; orderId: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const [{ tenantSlug, orderId }, sp] = await Promise.all([params, searchParams])
  const page = await resolveOrder(tenantSlug, orderId)
  if (!page) notFound()

  // Mercado Pago vuelve con ?payment_id= (y collection_id, el mismo número
  // con el nombre viejo).
  const raw = sp.payment_id ?? sp.collection_id
  const paymentId = typeof raw === 'string' && /^\d{1,24}$/.test(raw) ? raw : null

  const { pixelId } = page.venue
  const measure: PurchaseMeasure | null =
    pixelId && !(await viewerIsTeam())
      ? {
          pixelId,
          eventId: purchaseEventId(page.order.id),
          pageUrl: `${await getAppUrl()}/entradas/${tenantSlug}/${page.order.experienceSlug ?? ''}`,
        }
      : null

  return (
    <>
      <TopBar venue={page.venue} />
      <main className="ent-hero -mt-[4.5rem] min-h-[100dvh] px-4 pt-28 pb-16">
        <div className="ent-beam" aria-hidden />
        <div
          className="ent-screen-glow"
          aria-hidden
          style={{ '--accent': page.order.accent } as React.CSSProperties}
        />
        <OrderView
          order={page.order}
          tenantSlug={tenantSlug}
          tenantName={page.venue.tenantName}
          // La de la sucursal de la función (o la del bar, si la sucursal no cargó una).
          address={page.address}
          whatsapp={page.venue.whatsapp}
          transfer={page.venue.transfer}
          paymentId={paymentId}
          measure={measure}
        />
      </main>
    </>
  )
}
