import 'server-only'
import { createClient } from '@/lib/supabase/server'
import { canSendPurchase, RETRY_WINDOW_MS } from './meta-conversions'
import { buildMetaMovies, type MetaMoviesView } from './meta-movies-view'
import type { PixelRange } from './visit-report-view'

/**
 * Lo que lee «Cada película, su conversión» (Marketing › Píxel): las películas del bar y las compras aprobadas del período,
 * con la sesión de quien mira (la RLS deja ver solo los bares de los que es dueño). El período es el de la pantalla, por la
 * hora en que se aprobó el pago, que es la que recibe Meta.
 */

export class MetaMoviesError extends Error {
  constructor(readonly code: string | null) {
    super('No se pudieron leer las compras por película.')
    this.name = 'MetaMoviesError'
  }
}

/**
 * Un mes de compras de un bar entra holgado (HUB vendió 344 en 30 días al 15/12/2026). Es el tope de filas de la API de Supabase:
 * si llega, la pantalla lo dice.
 */
const MAX_ORDERS = 1000

export async function loadMetaMovies(input: {
  tenantId: string
  tenantSlug: string
  range: PixelRange
  connectedAt: string | null
}): Promise<
  MetaMoviesView & {
    truncated: boolean
    /** Lo que dice la compra de prueba de cada película (por slug): su mínimo de personas, a su precio. */
    testValues: Record<string, { people: number; priceCents: number }>
  }
> {
  const supabase = await createClient()
  const [experiences, orders] = await Promise.all([
    supabase
      .from('event_experiences')
      .select(
        'id, slug, title, published, sort_order, poster_url, card_image_url, accent_hex, price_cents, min_party_size',
      )
      .eq('tenant_id', input.tenantId),
    supabase
      .from('ticket_orders')
      // Lo del navegador se lee solo para saber si la compra todavía puede salir: no pasa de acá.
      .select(
        'experience_id, paid_at, meta_purchase_at, client_user_agent, source_url, client_ip, meta_fbp, meta_fbc',
      )
      .eq('tenant_id', input.tenantId)
      .eq('status', 'approved')
      .gte('paid_at', input.range.from.toISOString())
      .lt('paid_at', input.range.to.toISOString())
      .limit(MAX_ORDERS),
  ])
  const error = experiences.error ?? orders.error
  if (error) {
    console.error('[ticketing.metaMovies]', { tenantId: input.tenantId, code: error.code })
    throw new MetaMoviesError(error.code ?? null)
  }

  const orderRows = orders.data ?? []
  const now = Date.now()
  const view = buildMetaMovies({
    tenantSlug: input.tenantSlug,
    connectedAt: input.connectedAt,
    experiences: (experiences.data ?? []).map((row) => ({
      id: row.id,
      slug: row.slug,
      title: row.title,
      published: row.published,
      sortOrder: row.sort_order,
      posterUrl: row.poster_url ?? row.card_image_url ?? null,
      accent: row.accent_hex ?? null,
    })),
    orders: orderRows.flatMap((row) =>
      row.paid_at
        ? [
            {
              experienceId: row.experience_id,
              paidAt: row.paid_at,
              metaAt: row.meta_purchase_at,
              retryable: canSendPurchase(row) && now - Date.parse(row.paid_at) <= RETRY_WINDOW_MS,
            },
          ]
        : [],
    ),
  })
  const testValues = Object.fromEntries(
    (experiences.data ?? []).map((row) => [
      row.slug,
      { people: Math.max(1, row.min_party_size ?? 1), priceCents: Number(row.price_cents) },
    ]),
  )
  return { ...view, truncated: orderRows.length >= MAX_ORDERS, testValues }
}
