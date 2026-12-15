/**
 * El píxel de Meta en las páginas de entradas, del lado del navegador. Nada de esto puede frenar una compra: todo va en un
 * `try`, y sin píxel (el bar no lo cargó, o el navegador lo bloquea) las llamadas no hacen nada.
 *
 * `Purchase` se avisa dos veces, desde acá y desde el servidor (lib/ticketing/meta-conversions.ts), con el mismo id
 * (`purchaseEventId`): Meta cuenta una. Desde el navegador solo lo hace el que compró, una vez y recién pagado; si no, abrir
 * la entrada una semana después contaría otra compra.
 *
 * La pantalla de la entrada no lleva el programa de Meta. Su dirección es la llave de la entrada (abre el QR de la puerta) y el
 * píxel manda siempre la dirección entera: ahí la compra se avisa con una imagen, con la dirección de la película.
 */

type Fbq = ((...args: unknown[]) => void) & {
  callMethod?: (...args: unknown[]) => void
  queue: unknown[][]
  push: unknown
  loaded: boolean
  version: string
  disablePushState?: boolean
  allowDuplicatePageViews?: boolean
}

declare global {
  interface Window {
    fbq?: Fbq
    _fbq?: Fbq
  }
}

const SCRIPT = 'https://connect.facebook.net/en_US/fbevents.js'
const PIXEL_ID = /^\d{10,20}$/

let installed: string | null = null
/** Lo que se quiso contar antes de que el píxel estuviera puesto (los efectos de la página corren primero). */
let waiting: unknown[][] = []

/** Pone el píxel una sola vez por visita, aunque se pase de una pantalla a otra. */
export function installPixel(id: string): void {
  if (installed === id || !PIXEL_ID.test(id)) return
  try {
    if (!window.fbq) {
      const fbq = ((...args: unknown[]) => {
        if (fbq.callMethod) fbq.callMethod(...args)
        else fbq.queue.push(args)
      }) as Fbq
      fbq.push = fbq
      fbq.loaded = true
      fbq.version = '2.0'
      fbq.queue = []
      // Cada pantalla la contamos nosotros: si no, al pasar de una a otra la contaría dos veces.
      fbq.disablePushState = true
      // Y por eso hay que dejarlo: la librería de Meta tira el segundo PageView de la misma carga, así que al pasar de la
      // cartelera a una película esa pantalla no le llegaba (medido el 11/12/2026). Lo lee de `this` en cada `track`.
      fbq.allowDuplicatePageViews = true
      window.fbq = fbq
      window._fbq = fbq
      const script = document.createElement('script')
      script.async = true
      script.src = SCRIPT
      document.head.appendChild(script)
    }
    // Sin la configuración automática: no manda qué botones se tocan ni lo que dice la página. Va antes de `init`.
    window.fbq('set', 'autoConfig', false, id)
    window.fbq('init', id)
    installed = id
    for (const args of waiting) window.fbq(...args)
    waiting = []
  } catch {
    // Un bloqueador: se compra igual.
  }
}

export type PixelEvent = 'PageView' | 'ViewContent' | 'InitiateCheckout'

/**
 * Una entrada, como la quiere Meta: qué es, de qué tipo, cuánto vale y cuántas. Es lo mismo desde el navegador y desde el
 * servidor (lib/ticketing/meta-conversions.ts): con `content_name` y `content_ids` se arma en Meta una conversión por película,
 * y con `content_category` (la serie: «Cine y degustación») una para todas las de esa serie.
 */
export function ticketContent(input: {
  slug: string
  title: string
  priceCents: number
  people?: number
  /** La serie de la película (`event_experiences.series`). Vacía = no va. */
  category?: string | null
}): Record<string, unknown> {
  const people = input.people ?? 1
  const category = input.category?.trim()
  return {
    content_ids: [input.slug],
    content_name: input.title,
    content_type: 'product',
    ...(category ? { content_category: category } : {}),
    value: (input.priceCents * people) / 100,
    currency: 'ARS',
    ...(input.people ? { num_items: input.people } : {}),
  }
}

export function trackPixel(event: PixelEvent, params?: Record<string, unknown>): void {
  const args: unknown[] = ['track', event, params ?? {}]
  try {
    if (installed && window.fbq) window.fbq(...args)
    else if (waiting.length < 20) waiting.push(args)
  } catch {
    // Un bloqueador: se compra igual.
  }
}

/** Lo que hace falta para avisar una compra desde la pantalla de la entrada. Lo arma el servidor. */
export type PurchaseMeasure = {
  pixelId: string
  eventId: string
  /** La página de lo que se compró: la de la entrada no sale de acá. */
  pageUrl: string
}

const META_COOKIE = /^fb\.\d\.\d{10,16}\.[\w.-]{1,500}$/

function metaCookie(name: '_fbp' | '_fbc'): string | null {
  const found = document.cookie.split('; ').find((pair) => pair.startsWith(`${name}=`))
  const value = found?.slice(name.length + 1) ?? ''
  return META_COOKIE.test(value) ? value : null
}

/** El aviso de una compra como imagen, la forma que Meta documenta para una página sin su programa. */
export function purchaseImageUrl(
  measure: PurchaseMeasure,
  params: Record<string, unknown>,
  cookies: { fbp: string | null; fbc: string | null },
): string | null {
  if (!PIXEL_ID.test(measure.pixelId)) return null
  const url = new URL('https://www.facebook.com/tr/')
  url.searchParams.set('id', measure.pixelId)
  url.searchParams.set('ev', 'Purchase')
  url.searchParams.set('eid', measure.eventId)
  url.searchParams.set('dl', measure.pageUrl)
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(`cd[${key}]`, Array.isArray(value) ? JSON.stringify(value) : String(value))
  }
  if (cookies.fbp) url.searchParams.set('fbp', cookies.fbp)
  if (cookies.fbc) url.searchParams.set('fbc', cookies.fbc)
  url.searchParams.set('noscript', '1')
  return url.href
}

export function sendPurchase(measure: PurchaseMeasure, params: Record<string, unknown>): void {
  try {
    const src = purchaseImageUrl(measure, params, {
      fbp: metaCookie('_fbp'),
      fbc: metaCookie('_fbc'),
    })
    if (!src) return
    const image = new Image(1, 1)
    // Sin esto el navegador le diría a Meta desde qué dirección se pidió.
    image.referrerPolicy = 'no-referrer'
    image.src = src
  } catch {
    // Un bloqueador: la compra la avisa el servidor.
  }
}

// ─── La compra, una sola vez y desde donde se compró ─────────────────────────

const BUYING_KEY = 'hub-entradas-comprando'
/**
 * Los pedidos que salieron a pagar desde este navegador. Menos de dos días a propósito: Meta junta los dos avisos de una
 * compra si llegan con menos de 48 horas entre uno y otro, y el del servidor sale apenas se confirma el pago.
 */
const BUYING_MAX_AGE_MS = 40 * 60 * 60_000

type Buying = Record<string, number>

function readBuying(now: number): Buying {
  try {
    const raw = JSON.parse(window.localStorage.getItem(BUYING_KEY) ?? '{}') as unknown
    if (!raw || typeof raw !== 'object') return {}
    return Object.fromEntries(
      Object.entries(raw as Record<string, unknown>).filter(
        (entry): entry is [string, number] =>
          typeof entry[1] === 'number' && now - entry[1] <= BUYING_MAX_AGE_MS,
      ),
    )
  } catch {
    return {}
  }
}

function writeBuying(buying: Buying): void {
  try {
    window.localStorage.setItem(BUYING_KEY, JSON.stringify(buying))
  } catch {
    // Almacenamiento bloqueado: lo avisa el servidor.
  }
}

/** Salió a pagar a Mercado Pago. */
export function markBuying(orderId: string, now: number = Date.now()): void {
  writeBuying({ ...readBuying(now), [orderId]: now })
}

/** ¿Esta compra salió de este navegador y todavía no se contó? Contesta que sí una sola vez. */
export function takeBuying(orderId: string, now: number = Date.now()): boolean {
  const { [orderId]: startedAt, ...rest } = readBuying(now)
  if (startedAt === undefined) return false
  writeBuying(rest)
  return true
}
