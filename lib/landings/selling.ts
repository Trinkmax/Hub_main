import { buildWaMeUrl } from '@/lib/phone'
import { formatPesos } from '@/lib/ticketing/pricing'
import type { LandingBar } from './decorate'

/**
 * Vender desde una página de marketing (reunión con Nacho Badra, 02/12/2026): «¿se puede hacer que en cada una de estas
 * páginas salga el botón de comprar y que compre directo? […] reservar por WhatsApp o pagalo directamente».
 *
 * Hay dos maneras, y ninguna se impone: el link para que marketing ponga el botón donde quiera en su diseño (con el texto
 * para pedírselo a ChatGPT o a Claude), o una barra que se agrega sola abajo de la página. Puro: lo usan el editor, el
 * server que sirve la página y las pruebas.
 */

export const BUY_BARS = ['off', 'buy', 'buy_whatsapp'] as const

/** La barra que se le agrega sola a la página: ninguna, «Comprar», o «Comprar» y «Reservar por WhatsApp». */
export type BuyBar = (typeof BUY_BARS)[number]

export function parseBuyBar(value: unknown): BuyBar {
  return BUY_BARS.includes(value as BuyBar) ? (value as BuyBar) : 'off'
}

/** Algo que se vende online (una película o un evento con su página), visto desde el editor de páginas. */
export type SellOption = {
  id: string
  slug: string
  title: string
  /** Está en la cartelera. En false, se vende solo con su link. */
  listed: boolean
  /** A la venta. Apagado, su link no abre. */
  published: boolean
  priceCents: number
  depositCents: number
  accent: string
  sale: 'open' | 'sold_out' | 'none'
  /** Las próximas fechas, YYYY-MM-DD. */
  dates: string[]
}

/** Lo que hace falta del bar para armar los links. */
export type SellContext = {
  /** `https://…/entradas/<bar>` */
  entradasBase: string
  tenantName: string
  whatsapp: string | null
  /** Hay cuenta de Mercado Pago conectada. */
  canSell: boolean
}

/** El link de compra: solo la entrada, sin vueltas. `desde` dice de qué página vino la venta. */
export function buyUrl(entradasBase: string, experienceSlug: string, pageSlug?: string | null) {
  const url = `${entradasBase}/${encodeURIComponent(experienceSlug)}/comprar`
  return pageSlug ? `${url}?desde=${encodeURIComponent(pageSlug)}` : url
}

/** «Reservar por WhatsApp», con el mensaje ya escrito. `null` si el bar no cargó su número. */
export function reserveWhatsappUrl(
  context: Pick<SellContext, 'tenantName' | 'whatsapp'>,
  title: string,
): string | null {
  return context.whatsapp
    ? buildWaMeUrl(context.whatsapp, `¡Hola ${context.tenantName}! Quiero reservar para ${title}.`)
    : null
}

/** «Seña de $ 10.000 c/u» / «$ 30.000 c/u»: corto, para que en un celular entre entero el nombre del evento. */
export function priceDetail(option: Pick<SellOption, 'priceCents' | 'depositCents'>): string {
  return option.depositCents > 0
    ? `Seña de ${formatPesos(option.depositCents)} c/u`
    : `${formatPesos(option.priceCents)} c/u`
}

/**
 * La barra, con lo que se puede hacer HOY: si se agotó o el bar frenó la venta, «Comprar» se va y queda WhatsApp, así la
 * página no manda a nadie a una pantalla donde no hay nada para comprar.
 */
export function landingBar(
  option: SellOption,
  context: SellContext,
  page: { slug: string; buyBar: 'buy' | 'buy_whatsapp' },
): LandingBar {
  const canBuy = option.published && context.canSell && option.sale === 'open'
  return {
    title: option.title,
    detail: canBuy ? priceDetail(option) : option.sale === 'sold_out' ? 'Entradas agotadas' : null,
    buyUrl: canBuy ? buyUrl(context.entradasBase, option.slug, page.slug) : null,
    whatsappUrl: page.buyBar === 'buy_whatsapp' ? reserveWhatsappUrl(context, option.title) : null,
    accent: option.accent,
  }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** El botón listo para pegar en el código, con un estilo que no depende del de la página. */
export function buyButtonHtml(url: string, accent: string, label = 'Comprar mi entrada'): string {
  return `<a href="${escapeHtml(url)}" style="display:block;max-width:22rem;margin:1.5rem auto;padding:1rem 1.5rem;border-radius:999px;background:${escapeHtml(accent)};color:#fff;font-weight:700;text-align:center;text-decoration:none">${escapeHtml(label)}</a>`
}

/**
 * «La partecita del prompt»: lo que se le pega a ChatGPT o a Claude junto con el HTML, para una página nueva o una que ya
 * existe. Lo que aclara es lo que más veces sale mal: que no acorten el link (se pierde de qué página vino), que no abra en
 * otra pestaña (adentro de Instagram no abre) y que devuelvan el archivo entero.
 */
export function buyPrompt(input: {
  title: string
  url: string
  whatsappUrl: string | null
}): string {
  return [
    `Agregale a esta página un botón para comprar la entrada de «${input.title}», sin cambiar nada más del diseño ni de los textos.`,
    '',
    `- El botón dice «Comprar mi entrada» y lleva a este link, tal cual, sin acortarlo ni sacarle nada: ${input.url}`,
    '- Que sea un <a href="…"> común, en la misma pestaña: sin target="_blank" y sin JavaScript.',
    '- Ponelo dos veces: una en la primera pantalla, que se vea sin bajar, y otra al final de la página.',
    '- Usá los colores y la letra que ya tiene la página. En el celular, de lado a lado y de 48 px de alto como mínimo.',
    input.whatsappUrl
      ? `- Al lado o debajo, más chico, una segunda opción que diga «Reservar por WhatsApp» con este link: ${input.whatsappUrl}`
      : '- Si la página ya tiene un botón de WhatsApp, dejalo como segunda opción, más chico.',
    '',
    'Devolveme el archivo HTML completo, listo para reemplazar el que tengo.',
  ].join('\n')
}
