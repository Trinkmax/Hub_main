/**
 * De dónde vino una compra.
 *
 * `?desde=<página>` es el link de la página de marketing que mandó a comprar (Páginas › Vender). Se recuerda mientras dura la
 * pestaña: quien entra por la página, mira la cartelera y recién ahí compra, también vino de esa página.
 *
 * Y, si el bar tiene píxel, lo que Meta pide para reconocer el clic de su anuncio: el navegador, la dirección de la página y
 * las dos cookies que el propio píxel deja. Ni el nombre ni el teléfono de nadie.
 */

const KEY = 'hub-entradas-desde'
/** El mismo formato que el link de una página (lib/landings/schemas.ts). */
const SOURCE_RE = /^[a-z0-9][a-z0-9-]{1,39}$/

/** El `?desde=` de la URL, o null si no está o no es un link de página. */
export function parseSource(value: unknown): string | null {
  const text = typeof value === 'string' ? value.trim().toLowerCase() : ''
  return SOURCE_RE.test(text) ? text : null
}

export function rememberSource(source: string): void {
  try {
    window.sessionStorage.setItem(KEY, source)
  } catch {
    // Almacenamiento bloqueado: se pierde el dato, no la venta.
  }
}

export function readSource(): string | null {
  try {
    return parseSource(window.sessionStorage.getItem(KEY))
  } catch {
    return null
  }
}

// ─── Lo que pide Meta ────────────────────────────────────────────────────────

export type MetaAttribution = {
  source_url: string | null
  client_user_agent: string | null
  meta_fbp: string | null
  meta_fbc: string | null
}

const FBP_RE = /^fb\.\d\.\d{10,16}\.\d{1,20}$/
const FBC_RE = /^fb\.\d\.\d{10,16}\.[\w.-]{1,500}$/
const CLICK_RE = /^[\w.-]{10,500}$/

/** La URL de la página donde se compró. Solo http(s) y nunca más larga que lo que entra en la base. */
function cleanUrl(value: string | null): URL | null {
  if (!value) return null
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url : null
  } catch {
    return null
  }
}

export function metaAttribution(input: {
  fbp: string | undefined
  fbc: string | undefined
  referer: string | null
  userAgent: string | null
  now: number
}): MetaAttribution {
  const url = cleanUrl(input.referer)
  // Sin la cookie (el píxel no llegó a cargar) pero con el clic en la dirección, se arma igual que la arma el píxel.
  const click = url?.searchParams.get('fbclid') ?? null
  const built = click && CLICK_RE.test(click) ? `fb.1.${input.now}.${click}` : null
  const agent = input.userAgent?.trim().slice(0, 400) ?? ''
  const href = url ? url.href.slice(0, 600) : null
  return {
    source_url: href,
    client_user_agent: agent || null,
    meta_fbp: input.fbp && FBP_RE.test(input.fbp) ? input.fbp : null,
    meta_fbc: input.fbc && FBC_RE.test(input.fbc) ? input.fbc : built,
  }
}
