/**
 * Los botones del link de la bio que llevan a la cartelera del bar (Marketing › Píxel, 11/12/2026).
 *
 * La página se abre desde la bio de Instagram y sus botones abren la cartelera en otra pestaña, sin decir de dónde vienen
 * (`noreferrer`): esas visitas aparecían como «Link directo». Ahora el botón lleva los parámetros con que llegó la persona
 * (Instagram suele poner `utm_source=ig&utm_medium=social&utm_content=link_in_bio`) y, si no trae ninguno, esos mismos: la
 * página es la del link de la bio. Un botón que ya trae sus parámetros no se toca, ni uno a otro sitio. Puro.
 */

const FORWARDED = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'fbclid']

const BIO_DEFAULT: Record<string, string> = {
  utm_source: 'ig',
  utm_medium: 'social',
  utm_content: 'link_in_bio',
}

const bareHost = (host: string) => host.toLowerCase().replace(/^www\./, '')

export function bioLinkUrl(
  url: string,
  opts: { appUrl: string; incoming: Record<string, string | string[] | undefined> },
): string {
  let target: URL
  let app: URL
  try {
    app = new URL(opts.appUrl)
    target = new URL(url, app)
  } catch {
    return url
  }
  if (bareHost(target.hostname) !== bareHost(app.hostname)) return url
  if (!target.pathname.startsWith('/entradas/')) return url
  if ([...target.searchParams.keys()].some((key) => key.startsWith('utm_'))) return url

  const forwarded: Array<[string, string]> = []
  for (const key of FORWARDED) {
    const raw = opts.incoming[key]
    const value = (Array.isArray(raw) ? raw[0] : raw)?.trim()
    if (value && value.length <= 300) forwarded.push([key, value])
  }
  const params = forwarded.some(([key]) => key.startsWith('utm_'))
    ? forwarded
    : [...Object.entries(BIO_DEFAULT), ...forwarded]
  for (const [key, value] of params) {
    if (!target.searchParams.has(key)) target.searchParams.set(key, value)
  }
  return target.href
}
