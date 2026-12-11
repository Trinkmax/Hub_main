import 'server-only'
import { z } from 'zod'
import { getRequestIp } from '@/lib/ip'
import { LANDINGS_HOST } from '@/lib/landings/security'
import { RateLimitedError, rateLimit } from '@/lib/rate-limit'
import { createServiceClient } from '@/lib/supabase/service'
import { viewerIsTeam } from './viewer'
import { classifyTouch, VISIT_STEPS, visitTouchSchema } from './visit-source'

/**
 * Lo que recibe `/api/entradas/paso`: un paso de una visita a la cartelera, mandado por el navegador (lib/ticketing/visit.ts).
 *
 * Es información, no parte de la venta: contesta siempre 204 y nunca dice por qué no guardó algo. Un paso no se guarda si es
 * de otro sitio, si llega demasiado seguido desde la misma conexión, si viene de un robot (las vistas previas de WhatsApp,
 * Google) o de alguien con sesión del equipo. Ni la IP ni el navegador se guardan: solo deciden si se cuenta.
 */

const MAX_BODY = 2_000

export const visitStepSchema = z.object({
  tenant: z.string().uuid(),
  visit: z.string().uuid(),
  step: z.enum(VISIT_STEPS),
  experience: z.string().uuid().nullish(),
  touch: visitTouchSchema,
})

export type VisitStepPayload = z.infer<typeof visitStepSchema>

/** Lo que manda el navegador, leído con cuidado. `null` si no es un paso. */
export function parseVisitStep(text: string): VisitStepPayload | null {
  if (!text || text.length > MAX_BODY) return null
  try {
    const parsed = visitStepSchema.safeParse(JSON.parse(text))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

/** Robots, vistas previas de links y navegadores sin cabeza: no son visitas. */
const BOT_AGENT =
  /bot\b|crawl|spider|slurp|preview|facebookexternalhit|facebookcatalog|meta-externalagent|whatsapp|telegram|headless|lighthouse|pagespeed|vercel|curl\/|wget|python|node-fetch|axios|go-http/i

export function isBotAgent(agent: string | null): boolean {
  if (!agent || agent.trim().length < 10) return true
  // «Cubot» es una marca de celulares, no un robot.
  return BOT_AGENT.test(agent.replace(/cubot/gi, ''))
}

const MOBILE_AGENT = /Mobi|Android|iPhone|iPad|iPod/i

/** Del mismo sitio: lo que manda la cartelera. Un navegador viejo sin el encabezado pasa. */
export function sameSiteRequest(headers: Headers): boolean {
  const site = headers.get('sec-fetch-site')
  return !site || site === 'same-origin'
}

// Los links de las páginas del bar no cambian a cada rato: se recuerdan unos minutos por instancia.
const LANDING_TTL_MS = 10 * 60_000
const landingIds = new Map<string, { id: string | null; at: number }>()

async function landingIdFor(
  service: ReturnType<typeof createServiceClient>,
  tenantId: string,
  slug: string,
  now: number,
): Promise<string | null> {
  const key = `${tenantId}|${slug}`
  const known = landingIds.get(key)
  if (known && now - known.at < LANDING_TTL_MS) return known.id
  const { data } = await service
    .from('landing_pages')
    .select('id')
    .eq('tenant_id', tenantId)
    .eq('slug', slug)
    .maybeSingle()
  const id = (data as { id: string } | null)?.id ?? null
  if (landingIds.size > 500) landingIds.clear()
  landingIds.set(key, { id, at: now })
  return id
}

/**
 * La clave del tope por conexión. Una IPv6 se agrupa por su red (/64): cada celular tiene una red entera y puede cambiar de
 * dirección en cada pedido.
 */
export function rateKeyForIp(ip: string): string {
  const clean = ip
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
  if (!clean.includes(':')) return clean
  const [head = '', tail = ''] = clean.split('::')
  const left = head ? head.split(':') : []
  const right = clean.includes('::') && tail ? tail.split(':') : []
  const missing = Math.max(0, 8 - left.length - right.length)
  const full = clean.includes('::') ? [...left, ...Array(missing).fill('0'), ...right] : left
  return `${full
    .slice(0, 4)
    .map((group) => group.replace(/^0+(?=.)/, ''))
    .join(':')}::/64`
}

/** El cuerpo, sin leer más de `max` bytes aunque no diga cuánto mide (un envío por partes). `null` si se pasa. */
export async function readLimited(request: Request, max: number): Promise<string | null> {
  const length = Number(request.headers.get('content-length') ?? '0')
  if (length > max) return null
  if (!request.body) return ''
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > max) {
      await reader.cancel().catch(() => {})
      return null
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(bytes)
}

const NOTHING = () => new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } })

export async function handleVisitStep(request: Request): Promise<Response> {
  try {
    if (!sameSiteRequest(request.headers)) return NOTHING()
    const agent = request.headers.get('user-agent')
    if (isBotAgent(agent)) return NOTHING()

    const ip = await getRequestIp()
    try {
      // Una persona hace unos pocos pasos por minuto. Techo alto: detrás de una red de celular hay mucha gente con la misma IP.
      rateLimit({ key: `visit-step:${rateKeyForIp(ip)}`, limit: 240, windowMs: 60_000 })
    } catch (error) {
      if (error instanceof RateLimitedError) return NOTHING()
      throw error
    }

    const text = await readLimited(request, MAX_BODY)
    const payload = text === null ? null : parseVisitStep(text)
    if (!payload) return NOTHING()
    try {
      // Y un techo por bar, por si llegan de muchas conexiones a la vez: ninguna noche de HUB se le acerca.
      rateLimit({ key: `visit-step-bar:${payload.tenant}`, limit: 3_000, windowMs: 60_000 })
    } catch (error) {
      if (error instanceof RateLimitedError) return NOTHING()
      throw error
    }
    // Lo mismo que el píxel: al equipo no se lo cuenta. La cartelera ya no lo manda; esto es por si la pestaña es de antes.
    if (await viewerIsTeam()) return NOTHING()

    const { channel, campaign, ad } = classifyTouch(payload.touch, { landingsHost: LANDINGS_HOST })
    const service = createServiceClient()
    const now = Date.now()
    const landingPageId = payload.touch.desde
      ? await landingIdFor(service, payload.tenant, payload.touch.desde, now)
      : null
    const { error } = await service.from('ticketing_visit_steps').insert({
      tenant_id: payload.tenant,
      visit_id: payload.visit,
      step: payload.step,
      experience_id: payload.experience ?? null,
      channel,
      campaign,
      ad,
      landing_page_id: landingPageId,
      mobile: agent ? MOBILE_AGENT.test(agent) : null,
    })
    if (error) {
      // 23503: un bar o una película que no existe (una pestaña vieja, o alguien probando). Sin datos de nadie en el log.
      console.warn('[ticketing.visitStep] no se guardó', { code: error.code, step: payload.step })
    }
  } catch (error) {
    console.error('[ticketing.visitStep] inesperado', {
      error: error instanceof Error ? error.name : 'unknown',
    })
  }
  return NOTHING()
}

/** Solo para pruebas. */
export function _resetVisitSteps(): void {
  landingIds.clear()
}
