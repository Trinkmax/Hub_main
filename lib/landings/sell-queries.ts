import 'server-only'
import { getAppUrl } from '@/lib/app-url'
import { createClient } from '@/lib/supabase/server'
import { createServiceClient } from '@/lib/supabase/service'
import { listSellOptions } from '@/lib/ticketing/queries'
import type { LandingExtras } from './decorate'
import type { PublishedLanding } from './queries'
import { landingBar, type SellContext, type SellOption } from './selling'
import { getLandingsBase } from './urls'

/** Lecturas de la venta desde las páginas: qué se puede enlazar, qué se le agrega a la página y cuánto vendió. */

// biome-ignore lint/suspicious/noExplicitAny: columnas nuevas, sin tipos generados todavía
type SBAny = any

export type LandingSelling = { options: SellOption[]; context: SellContext; hasPixel: boolean }

/** Para el editor: todo lo que se vende online en el bar. `null` si no se pudo leer. */
export async function getLandingSelling(tenantId: string): Promise<LandingSelling | null> {
  const [found, appUrl] = await Promise.all([listSellOptions(tenantId), getAppUrl()])
  if (!found) return null
  return {
    options: found.options,
    context: { ...found.context, entradasBase: `${appUrl}/entradas/${found.tenantSlug}` },
    hasPixel: found.pixelId !== null,
  }
}

/** Solo el píxel del bar: es lo único que hace falta para la mayoría de las páginas, que no venden nada. */
async function tenantPixelId(tenantId: string): Promise<string | null> {
  const { data, error } = await (createServiceClient() as SBAny)
    .from('ticketing_settings')
    .select('meta_pixel_id')
    .eq('tenant_id', tenantId)
    .maybeSingle()
  if (error) {
    console.error('[landings.pixel]', { tenantId, code: error.code })
    return null
  }
  return (data as { meta_pixel_id: string | null } | null)?.meta_pixel_id ?? null
}

/**
 * Lo que se le agrega a una página publicada. Solo pregunta lo que hace falta: una página sin nada para vender y sin píxel
 * se sirve igual que siempre. Si algo falla, la página sale sin agregados: nunca se cae por esto.
 */
export async function getLandingExtras(
  page: PublishedLanding,
  opts: { measured: boolean },
): Promise<LandingExtras> {
  const none: LandingExtras = { pixel: null, bar: null, pageSlug: page.slug }
  const wantsPixel = page.metaPixel && opts.measured
  const sells = page.experienceId !== null && (page.buyBar !== 'off' || wantsPixel)
  if (!sells && !wantsPixel) return none
  try {
    if (!page.experienceId || !sells) {
      const id = await tenantPixelId(page.tenantId)
      return id ? { ...none, pixel: { id, content: null } } : none
    }
    const [found, appUrl] = await Promise.all([
      listSellOptions(page.tenantId, page.experienceId),
      getAppUrl(),
    ])
    const option = found?.options[0] ?? null
    if (!found) return none
    const context: SellContext = {
      ...found.context,
      entradasBase: `${appUrl}/entradas/${found.tenantSlug}`,
    }
    return {
      pageSlug: page.slug,
      pixel:
        wantsPixel && found.pixelId
          ? {
              id: found.pixelId,
              content: option
                ? { id: option.slug, name: option.title, value: option.priceCents / 100 }
                : null,
            }
          : null,
      bar:
        option && page.buyBar !== 'off'
          ? landingBar(option, context, { slug: page.slug, buyBar: page.buyBar })
          : null,
    }
  } catch (error) {
    console.error('[landings.extras]', {
      pageId: page.id,
      error: error instanceof Error ? error.message : 'unknown',
    })
    return none
  }
}

export type LandingSales = { orders: number; people: number; paidCents: number }

const NO_SALES: LandingSales = { orders: 0, people: 0, paidCents: 0 }
const SALES_PAGE = 1000

type SaleRow = { landing_page_id: string; party_size: number; paid_cents: number | null }

/**
 * Lo que se vendió desde cada página del bar (compras pagas que llegaron con su `?desde=`). Con la sesión de quien mira: las
 * ven quienes ven las ventas online; para el resto vuelve vacío.
 */
export async function listSalesByPage(
  tenantId: string,
  pageId?: string,
): Promise<Record<string, LandingSales>> {
  const supabase = (await createClient()) as SBAny
  const sales: Record<string, LandingSales> = {}
  // De a mil, que es lo más que devuelve la base por pedido: pedir diez mil devolvía mil, sin avisar.
  for (let from = 0; from < 20 * SALES_PAGE; from += SALES_PAGE) {
    let query = supabase
      .from('ticket_orders')
      .select('landing_page_id, party_size, paid_cents')
      .eq('tenant_id', tenantId)
      .eq('status', 'approved')
      .not('landing_page_id', 'is', null)
    if (pageId) query = query.eq('landing_page_id', pageId)
    const { data, error } = await query
      .order('id', { ascending: true })
      .range(from, from + SALES_PAGE - 1)
    if (error) {
      console.error('[landings.sales]', { tenantId, code: error.code })
      return {}
    }
    const rows = (data as SaleRow[] | null) ?? []
    for (const row of rows) {
      const current = sales[row.landing_page_id] ?? NO_SALES
      sales[row.landing_page_id] = {
        orders: current.orders + 1,
        people: current.people + Number(row.party_size ?? 0),
        paidCents: current.paidCents + Number(row.paid_cents ?? 0),
      }
    }
    if (rows.length < SALES_PAGE) break
  }
  return sales
}

/** El link de una página publicada de este bar, para volver a ella desde la compra. `null` si no existe o está apagada. */
export async function getPublishedLandingLink(
  tenantId: string,
  pageSlug: string,
): Promise<string | null> {
  const service = createServiceClient()
  const { data, error } = await service
    .from('landing_pages')
    .select('slug')
    .eq('tenant_id', tenantId)
    .eq('slug', pageSlug)
    .eq('published', true)
    .maybeSingle()
  if (error) {
    console.error('[landings.link]', { tenantId, code: error.code })
    return null
  }
  return data ? `${await getLandingsBase()}/${data.slug as string}` : null
}

/** Las páginas que venden cada cosa, para el editor de Entradas («Páginas que lo venden»). */
export async function listPagesSelling(
  tenantId: string,
  experienceId: string,
): Promise<Array<{ id: string; title: string }>> {
  const supabase = (await createClient()) as SBAny
  const { data, error } = await supabase
    .from('landing_pages')
    .select('id, title')
    .eq('tenant_id', tenantId)
    .eq('experience_id', experienceId)
    .order('title', { ascending: true })
    .limit(50)
  if (error) {
    console.error('[landings.pagesSelling]', { tenantId, code: error.code })
    return []
  }
  return (data as Array<{ id: string; title: string }> | null) ?? []
}
