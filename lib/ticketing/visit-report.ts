import 'server-only'
import { z } from 'zod'
import { createClient } from '@/lib/supabase/server'
import type { ExperienceMeta, LandingMeta, PixelRange, VisitReportRaw } from './visit-report-view'
import { VISIT_CHANNELS } from './visit-source'

/**
 * Lo que lee Marketing › Píxel: el resumen del período (`ticketing_visit_report`, con la sesión de quien mira: la RLS deja
 * ver solo los bares de los que es dueño) y el nombre y el afiche de lo que aparece ahí.
 */

// biome-ignore lint/suspicious/noExplicitAny: la función es nueva y los tipos generados todavía no la traen
type SBAny = any

const n = z.coerce.number().catch(0)
const counts = { orders: n, tickets: n, value_cents: n }
const channel = z.enum(VISIT_CHANNELS)
const text = z.string().nullable().catch(null)

const reportSchema = z.object({
  first_at: text,
  last_at: text,
  visits: n,
  content: n,
  checkout: n,
  mobile: n,
  ...counts,
  channels: z.array(z.object({ channel, visits: n, content: n, checkout: n, ...counts })).catch([]),
  campaigns: z
    .array(z.object({ channel, campaign: text, ad: text, visits: n, checkout: n, ...counts }))
    .catch([]),
  experiences: z
    .array(z.object({ experience_id: z.string(), content: n, checkout: n, ...counts }))
    .catch([]),
  landings: z.array(z.object({ landing_page_id: z.string(), visits: n, ...counts })).catch([]),
  days: z.array(z.object({ day: z.string(), visits: n, orders: n, tickets: n })).catch([]),
})

export class VisitReportError extends Error {
  constructor(readonly code: string | null) {
    super('No se pudo leer el resumen de las visitas.')
    this.name = 'VisitReportError'
  }
}

export async function loadVisitReport(input: {
  tenantId: string
  range: PixelRange
  tz: string
}): Promise<{ raw: VisitReportRaw; experiences: ExperienceMeta[]; landings: LandingMeta[] }> {
  const supabase = (await createClient()) as SBAny
  const { data, error } = await supabase.rpc('ticketing_visit_report', {
    p_tenant_id: input.tenantId,
    p_from: input.range.from.toISOString(),
    p_to: input.range.to.toISOString(),
    p_tz: input.tz,
  })
  if (error) {
    console.error('[ticketing.visitReport]', { tenantId: input.tenantId, code: error.code })
    throw new VisitReportError(error.code ?? null)
  }
  const raw = reportSchema.parse(data ?? {}) as VisitReportRaw

  const experienceIds = raw.experiences.map((row) => row.experience_id)
  const landingIds = raw.landings.map((row) => row.landing_page_id)
  const [experiences, landings] = await Promise.all([
    experienceIds.length
      ? supabase
          .from('event_experiences')
          .select('id, slug, title, poster_url, card_image_url, accent_hex')
          .eq('tenant_id', input.tenantId)
          .in('id', experienceIds)
      : Promise.resolve({ data: [] }),
    landingIds.length
      ? supabase
          .from('landing_pages')
          .select('id, slug, title')
          .eq('tenant_id', input.tenantId)
          .in('id', landingIds)
      : Promise.resolve({ data: [] }),
  ])

  type ExperienceRow = {
    id: string
    slug: string
    title: string
    poster_url: string | null
    card_image_url: string | null
    accent_hex: string | null
  }
  return {
    raw,
    experiences: ((experiences.data ?? []) as ExperienceRow[]).map((row) => ({
      id: row.id,
      slug: row.slug,
      title: row.title,
      posterUrl: row.poster_url ?? row.card_image_url ?? null,
      accent: row.accent_hex ?? null,
    })),
    landings: ((landings.data ?? []) as LandingMeta[]).map((row) => ({
      id: row.id,
      slug: row.slug,
      title: row.title,
    })),
  }
}
