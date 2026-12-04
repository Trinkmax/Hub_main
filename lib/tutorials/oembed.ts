import 'server-only'
import { canonicalVideoUrl, type TutorialVideo } from './youtube'

/**
 * Cómo se llama un video en YouTube, por su oEmbed público (sin clave): solo viaja el id del video. Sirve para no
 * escribir el nombre dos veces y, sobre todo, para avisar en el momento que un video no se va a ver acá: subirlo como
 * «Privado» en vez de «No listado» es el error más fácil, y se enterarían los mozos.
 */
export type VideoLookup =
  | { status: 'ok'; title: string }
  /** YouTube no lo muestra en otras páginas: es privado, o tiene apagada la inserción. */
  | { status: 'hidden' }
  /** No hay un video con ese id. */
  | { status: 'missing' }
  /** No se pudo saber (YouTube no contestó a tiempo). Se carga igual, con el nombre a mano. */
  | { status: 'unknown' }

/** Es una ayuda mientras se completa el formulario: si tarda más que esto, estorba. */
const TIMEOUT_MS = 4000

export async function lookupVideo(video: TutorialVideo): Promise<VideoLookup> {
  const url = new URL('https://www.youtube.com/oembed')
  url.searchParams.set('format', 'json')
  url.searchParams.set('url', canonicalVideoUrl(video))
  try {
    const response = await fetch(url, {
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (response.status === 401 || response.status === 403) return { status: 'hidden' }
    if (response.status === 400 || response.status === 404) return { status: 'missing' }
    if (!response.ok) return { status: 'unknown' }
    const body: unknown = await response.json()
    const title =
      typeof body === 'object' && body !== null ? (body as { title?: unknown }).title : null
    return typeof title === 'string' && title.trim()
      ? { status: 'ok', title: title.trim() }
      : { status: 'unknown' }
  } catch {
    // Sin red, cortado por tiempo o una respuesta que no es JSON: el alta sigue, solo falta el nombre sugerido.
    return { status: 'unknown' }
  }
}
