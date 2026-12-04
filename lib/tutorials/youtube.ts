import { youtubeThumbnailUrl, youtubeVideoId } from '@/lib/ticketing/video'

/**
 * El video de un tutorial: un link de YouTube como lo pega quien lo subió. Puro: lo usan el formulario (para mostrar la
 * miniatura al toque), la action (para validar) y la pantalla (para reproducirlo).
 */

export type TutorialVideo = {
  id: string
  /** Un Short: filmado con el celular parado. Cambia la forma del reproductor. */
  vertical: boolean
}

/** El reproductor sin cookies de seguimiento. Lo que él avisa («terminó») se acepta solo si viene de acá. */
export const PLAYER_ORIGIN = 'https://www.youtube-nocookie.com'

/** La página de YouTube Studio de un video: `studio.youtube.com/video/<id>/edit`. Es la que queda abierta al subirlo. */
const STUDIO = /^https?:\/\/studio\.youtube\.com\/video\/([A-Za-z0-9_-]{11})(?:[/?#]|$)/i

/**
 * El video de un link, o `null` si no es de YouTube. Entiende `watch?v=`, `youtu.be`, `shorts`, `live`, `embed` y la de
 * YouTube Studio, con los parámetros que traigan, y también un mensaje entero con el link adentro (pegado de WhatsApp).
 *
 * El `t=` se descarta a propósito: la barra de direcciones de YouTube lo agrega sola cuando uno ya miró una parte, y el
 * tutorial arrancaría por la mitad para todos.
 */
export function parseVideoLink(raw: string | null | undefined): TutorialVideo | null {
  const text = (raw ?? '').trim()
  if (!text) return null
  // En un mensaje, el link puede terminar pegado a un punto o a un paréntesis.
  const link = (/https?:\/\/\S+/i.exec(text)?.[0] ?? text).replace(/[)\].,;:!?"'»]+$/, '')
  const studio = STUDIO.exec(link)?.[1]
  if (studio) return { id: studio, vertical: false }
  const id = youtubeVideoId(link)
  return id ? { id, vertical: /\/shorts\//i.test(link) } : null
}

/**
 * Lo que se guarda: siempre escrito igual y con el número del video al final, que es lo que mira la base para saber si es otro
 * (`tg_tutorial_new_video`).
 *
 * `current`: el que tenía. Un Short pegado de nuevo como `youtu.be/…` no dice que es un Short; si es el mismo video, sigue
 * siéndolo.
 */
export function canonicalVideoUrl(video: TutorialVideo, current?: string | null): string {
  const before = current ? parseVideoLink(current) : null
  const vertical = video.vertical || (before?.id === video.id && before.vertical)
  return vertical
    ? `https://www.youtube.com/shorts/${video.id}`
    : `https://www.youtube.com/watch?v=${video.id}`
}

/** ¿Es el mismo video, aunque el link esté escrito de otra forma? */
export function sameVideo(a: string, b: string): boolean {
  const [first, second] = [parseVideoLink(a), parseVideoLink(b)]
  return first !== null && first.id === second?.id
}

/**
 * El reproductor, que arranca solo: ya se tocó «ver». `origin` es el del panel; con él, el reproductor avisa cuando
 * terminó (`useVideoEnd`) y el tutorial queda visto sin tocar nada.
 */
export function playerUrl(videoId: string, origin: string): string {
  const params = new URLSearchParams({
    autoplay: '1',
    playsinline: '1',
    rel: '0',
    modestbranding: '1',
    hl: 'es-419',
    enablejsapi: '1',
    origin,
  })
  return `${PLAYER_ORIGIN}/embed/${videoId}?${params}`
}

/** La miniatura: la de 480 px está siempre (la grande falta en los videos de poca calidad). */
export function thumbnailUrl(videoId: string): string {
  return youtubeThumbnailUrl(videoId, 'hq')
}

/**
 * ¿Este mensaje del reproductor dice que el video terminó? Es el protocolo del IFrame API de YouTube (estado 0 = `ended`),
 * que manda texto JSON. Lo que no se entiende, no es: queda el botón «Ya lo vi».
 */
export function videoEnded(data: unknown): boolean {
  let message: unknown = data
  if (typeof data === 'string') {
    try {
      message = JSON.parse(data)
    } catch {
      return false
    }
  }
  if (typeof message !== 'object' || message === null) return false
  const { event, info } = message as { event?: unknown; info?: unknown }
  if (event === 'onStateChange') return info === 0
  if (event !== 'infoDelivery' || typeof info !== 'object' || info === null) return false
  return (info as { playerState?: unknown }).playerState === 0
}
