import { z } from 'zod'
import { parseSource } from './attribution'

/**
 * De dónde vino una visita a la cartelera (Marketing › Píxel, 11/12/2026).
 *
 * El navegador anota lo que ve al entrar —los parámetros del link y de qué sitio venía—, sin nada de la persona: es el
 * «toque». El servidor lo clasifica con `classifyTouch`, igual para cada paso de la visita y para la compra en la que termina.
 * Puro: lo usan el navegador, el servidor y las pruebas.
 *
 * Por qué «Instagram y Facebook» y «Anuncios de Meta» son dos cosas: Meta le pega `fbclid` a TODO link que sale de sus apps,
 * de un anuncio o de una publicación, así que solo con eso no se sabe si fue pago. Un anuncio se reconoce por sus parámetros
 * (`utm_medium=paid` y compañía): la pantalla le da a quien hace los anuncios el texto para pegar en el Administrador de
 * anuncios (`AD_URL_PARAMS`).
 */

export const VISIT_CHANNELS = [
  'meta_ads',
  'meta',
  'pages',
  'google',
  'whatsapp',
  'site',
  'direct',
  'other',
] as const

export type VisitChannel = (typeof VISIT_CHANNELS)[number]

export const VISIT_STEPS = ['view', 'content', 'checkout'] as const
export type VisitStep = (typeof VISIT_STEPS)[number]

/** Lo que pega quien hace los anuncios en «Parámetros de URL» de cada anuncio de Meta: así se separan de lo demás. */
export const AD_URL_PARAMS =
  'utm_source=meta&utm_medium=paid&utm_campaign={{campaign.name}}&utm_content={{ad.name}}'

/** Lo que el navegador ve al entrar. Ni nombre, ni teléfono, ni la dirección entera de donde venía: solo su sitio. */
export type VisitTouch = {
  /** utm_source */
  source: string | null
  /** utm_medium */
  medium: string | null
  /** utm_campaign */
  campaign: string | null
  /** utm_content: el anuncio. */
  content: string | null
  /** El link traía `fbclid` (salió de Instagram o de Facebook). */
  fbclid: boolean
  /** El link traía `gclid` (un anuncio de Google). */
  gclid: boolean
  /** El sitio de donde venía (`document.referrer`), sin `www.` ni camino. */
  ref: string | null
  /** Venía de otra pantalla del bar (la carta, el club). */
  self: boolean
  /** `?desde=`: la página de marketing del bar de la que salió. */
  desde: string | null
}

export const EMPTY_TOUCH: VisitTouch = {
  source: null,
  medium: null,
  campaign: null,
  content: null,
  fbclid: false,
  gclid: false,
  ref: null,
  self: false,
  desde: null,
}

const TEXT_MAX = 120

/** Caracteres de control (la base no acepta el NUL) y mitades sueltas de un emoji (tampoco). */
const UNSAFE_CHARS =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: se buscan a propósito, para sacarlos antes de guardar
  /[\u0000-\u001f\u007f]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g

/** Un parámetro del link, limpio: sin espacios de más y nunca más largo de lo que entra en la base. */
export function cleanParam(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const flat = value.replace(UNSAFE_CHARS, ' ').replace(/\s+/g, ' ').trim()
  // Por letra y no por unidad de código: cortar por la mitad un emoji deja un texto que la base rechaza.
  const text = Array.from(flat).slice(0, TEXT_MAX).join('').trim()
  return text.length > 0 ? text : null
}

const HOST_RE = /^[a-z0-9.-]{1,253}$/

/** El sitio de una dirección, sin `www.`. `null` si no es http(s). */
export function hostOf(url: string | null | undefined): string | null {
  if (!url) return null
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '')
    return HOST_RE.test(host) ? host : null
  } catch {
    return null
  }
}

/** El toque de quien entra a `href` viniendo de `referrer` (vacío = no se sabe de dónde). */
export function touchFromLocation(href: string, referrer: string): VisitTouch {
  let params: URLSearchParams
  let ownHost: string | null = null
  try {
    const url = new URL(href)
    params = url.searchParams
    ownHost = url.hostname.toLowerCase().replace(/^www\./, '')
  } catch {
    params = new URLSearchParams()
  }
  const ref = hostOf(referrer)
  const self = Boolean(ref && ownHost && ref === ownHost)
  return {
    source: cleanParam(params.get('utm_source')),
    medium: cleanParam(params.get('utm_medium')),
    campaign: cleanParam(params.get('utm_campaign')),
    content: cleanParam(params.get('utm_content')),
    fbclid: (params.get('fbclid') ?? '').trim().length > 0,
    gclid: (params.get('gclid') ?? '').trim().length > 0,
    ref: self ? null : ref,
    self,
    desde: parseSource(params.get('desde')),
  }
}

/** Sin ningún dato: entró con el link pelado (WhatsApp, guardado, escrito). */
export function isDirectTouch(touch: VisitTouch): boolean {
  return (
    !touch.source &&
    !touch.campaign &&
    !touch.content &&
    !touch.fbclid &&
    !touch.gclid &&
    !touch.ref &&
    !touch.self &&
    !touch.desde
  )
}

/** Trae algo de una campaña (parámetros, el clic de un anuncio o una página del bar): vale recordarlo unos días. */
export function isCampaignTouch(touch: VisitTouch): boolean {
  return Boolean(
    touch.source || touch.campaign || touch.content || touch.fbclid || touch.gclid || touch.desde,
  )
}

/** Dos toques iguales: la misma visita sigue. */
export function sameTouch(a: VisitTouch, b: VisitTouch): boolean {
  return (
    a.source === b.source &&
    a.medium === b.medium &&
    a.campaign === b.campaign &&
    a.content === b.content &&
    a.fbclid === b.fbclid &&
    a.gclid === b.gclid &&
    a.ref === b.ref &&
    a.self === b.self &&
    a.desde === b.desde
  )
}

// ─── Clasificar ──────────────────────────────────────────────────────────────

const META_SOURCE =
  /^(?:meta|facebook|fb|instagram|ig|insta|messenger|msg|threads|an|audience[ _-]?network)$/
const GOOGLE_SOURCE = /^(?:google|gads|adwords|youtube|yt)$/
const WHATSAPP_SOURCE = /^(?:whatsapp|wa|wpp|whats)$/
/** Lo que se pone en `utm_medium` cuando el link es de un anuncio pago. */
const PAID_MEDIUM =
  /^(?:paid|pago|cpc|ppc|cpm|cpv|cpa|ads?|anuncios?|paid[ _-]?social|social[ _-]?paid|paidsocial|sponsored|patrocinado)$/

const META_HOST =
  /(?:^|\.)(?:instagram\.com|facebook\.com|fb\.com|fb\.me|messenger\.com|threads\.net|threads\.com)$/
const GOOGLE_HOST = /(?:^|\.)google\.[a-z.]{2,8}$/
const WHATSAPP_HOST = /(?:^|\.)(?:whatsapp\.com|whatsapp\.net|wa\.me)$/

/** Llegó desde Instagram o Facebook sin nada en el link: volver atrás o recargar después de un clic de Meta. */
export function isBareMetaReferrer(touch: VisitTouch): boolean {
  return (
    Boolean(touch.ref && META_HOST.test(touch.ref)) &&
    !touch.source &&
    !touch.campaign &&
    !touch.content &&
    !touch.fbclid &&
    !touch.gclid &&
    !touch.desde
  )
}

/** Un clic que salió de Meta: por sus parámetros o por su `fbclid`. */
export function isMetaClick(touch: VisitTouch): boolean {
  return touch.fbclid || META_SOURCE.test((touch.source ?? '').trim().toLowerCase())
}

export type ClassifiedTouch = {
  channel: VisitChannel
  campaign: string | null
  ad: string | null
}

/**
 * El origen de una visita. El orden importa: lo que dice el link (los utm) manda sobre de dónde venía, porque quien armó el
 * link sabe lo que hizo; después, la página del bar (`?desde=`), el clic de Meta o de Google, el sitio de origen y, sin nada,
 * el link directo.
 *
 * `landingsHost`: el host de las páginas de marketing del bar (paginas.hubbar.com.ar), que también es «Tus páginas».
 */
export function classifyTouch(
  touch: VisitTouch,
  opts: { landingsHost?: string | null } = {},
): ClassifiedTouch {
  const campaign = cleanParam(touch.campaign)
  const ad = cleanParam(touch.content)
  const source = (touch.source ?? '').trim().toLowerCase()
  const medium = (touch.medium ?? '').trim().toLowerCase()
  const landings = (opts.landingsHost ?? '')
    .trim()
    .toLowerCase()
    .replace(/^www\./, '')
    .split(':')[0]

  const pick = (channel: VisitChannel): ClassifiedTouch => ({ channel, campaign, ad })

  if (source) {
    if (META_SOURCE.test(source)) return pick(PAID_MEDIUM.test(medium) ? 'meta_ads' : 'meta')
    if (GOOGLE_SOURCE.test(source)) return pick('google')
    if (WHATSAPP_SOURCE.test(source)) return pick('whatsapp')
    return pick('other')
  }
  if (touch.desde) return pick('pages')
  if (touch.fbclid) return pick('meta')
  if (touch.gclid) return pick('google')
  const ref = touch.ref
  if (ref) {
    if (META_HOST.test(ref)) return pick('meta')
    if (landings && (ref === landings || ref.endsWith(`.${landings}`))) return pick('pages')
    if (GOOGLE_HOST.test(ref)) return pick('google')
    if (WHATSAPP_HOST.test(ref)) return pick('whatsapp')
    return pick('other')
  }
  if (touch.self) return pick('site')
  return pick('direct')
}

// ─── Lo que manda el navegador ───────────────────────────────────────────────

const textField = z.unknown().optional().transform(cleanParam)

/** El toque como llega del navegador. Todo opcional y limpio: un dato raro se descarta, la visita se cuenta igual. */
export const visitTouchSchema = z
  .object({
    source: textField,
    medium: textField,
    campaign: textField,
    content: textField,
    fbclid: z.boolean().optional().default(false),
    gclid: z.boolean().optional().default(false),
    ref: z
      .unknown()
      .optional()
      .transform((value) =>
        typeof value === 'string' && HOST_RE.test(value.trim().toLowerCase())
          ? value
              .trim()
              .toLowerCase()
              .replace(/^www\./, '')
          : null,
      ),
    self: z.boolean().optional().default(false),
    desde: z.unknown().optional().transform(parseSource),
  })
  .transform((value): VisitTouch => value)

export type VisitTouchInput = z.input<typeof visitTouchSchema>

// ─── Cómo se dice ────────────────────────────────────────────────────────────

export const CHANNEL_LABEL: Record<VisitChannel, string> = {
  meta_ads: 'Anuncios de Meta',
  meta: 'Instagram y Facebook',
  pages: 'Tus páginas',
  google: 'Google',
  whatsapp: 'WhatsApp',
  site: 'Tu carta y tu web',
  direct: 'Link directo',
  other: 'Otros sitios',
}

/** La aclaración de cada origen, para quien no sabe de qué se trata. */
export const CHANNEL_HINT: Record<VisitChannel, string> = {
  meta_ads: 'Anuncios con los parámetros puestos.',
  meta: 'Una historia, la bio, una publicación o un anuncio sin parámetros.',
  pages: 'Desde una de tus páginas de marketing.',
  google: 'Buscando en Google.',
  whatsapp: 'Un link de WhatsApp con parámetros.',
  site: 'Desde la carta, el club u otra pantalla del bar.',
  direct: 'Compartido por WhatsApp, guardado o escrito a mano.',
  other: 'Desde otro sitio.',
}

/** Lo que Instagram le pone solo a algunos links. */
const KNOWN_CONTENT: Record<string, string> = {
  link_in_bio: 'Link de la bio',
}

/** El nombre de un anuncio o una campaña como se lee: lo conocido en castellano, lo demás como lo escribieron. */
export function adLabel(value: string | null): string | null {
  if (!value) return null
  return KNOWN_CONTENT[value.toLowerCase()] ?? value
}
