'use client'

import { type RefObject, useEffect, useEffectEvent, useRef, useSyncExternalStore } from 'react'
import type { Tutorial } from '@/lib/tutorials/types'
import { PLAYER_ORIGIN, playerUrl, thumbnailUrl, videoEnded } from '@/lib/tutorials/youtube'
import { cn } from '@/lib/utils'

/** Cada cuánto se le avisa al reproductor que lo escuchamos, hasta que conteste. */
const HELLO_EVERY_MS = 400
const HELLO_MAX = 30

/**
 * Avisa cuando el video llega al final, para que quede visto sin tocar nada. Es lo mismo que hace el IFrame API de
 * YouTube, sin cargar su código: se le dice «te escucho» al reproductor y él manda cómo va. Solo se le cree a ese iframe y
 * a su dominio. Si algún día YouTube lo cambia, queda el botón «Ya lo vi».
 */
function useVideoEnd(frame: RefObject<HTMLIFrameElement | null>, onEnd: () => void) {
  const ended = useEffectEvent(onEnd)
  useEffect(() => {
    let heard = false
    let hellos = 0
    const say = (message: Record<string, unknown>) =>
      frame.current?.contentWindow?.postMessage(
        JSON.stringify({ ...message, id: 'tutorial', channel: 'widget' }),
        PLAYER_ORIGIN,
      )
    const timer = window.setInterval(() => {
      hellos += 1
      if (heard || hellos > HELLO_MAX) {
        window.clearInterval(timer)
        return
      }
      say({ event: 'listening' })
      say({ event: 'command', func: 'addEventListener', args: ['onStateChange'] })
    }, HELLO_EVERY_MS)
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== PLAYER_ORIGIN) return
      if (event.source !== frame.current?.contentWindow) return
      heard = true
      if (videoEnded(event.data)) ended()
    }
    window.addEventListener('message', onMessage)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('message', onMessage)
    }
  }, [frame])
}

const noSubscribe = () => () => {}

/**
 * El video, en la misma pantalla: el reproductor sin cookies de YouTube, que arranca solo porque ya se tocó «ver» (en un
 * iPhone, Safari pide un toque más). Mientras carga se ve la miniatura. Va con `key` del video: cambiar de video arma otro.
 */
export function VideoPlayer({
  video,
  onEnd,
  className,
}: {
  video: Pick<Tutorial, 'videoId' | 'vertical' | 'title'>
  onEnd: () => void
  className?: string
}) {
  const frame = useRef<HTMLIFrameElement>(null)
  // El reproductor necesita saber el origen de la página, que en el servidor no se sabe: se arma en el navegador.
  const origin = useSyncExternalStore(
    noSubscribe,
    () => window.location.origin,
    () => null,
  )
  useVideoEnd(frame, onEnd)

  return (
    <div
      className={cn(
        'relative overflow-hidden bg-black',
        video.vertical ? 'aspect-[9/16]' : 'aspect-video',
        className,
      )}
    >
      {/* biome-ignore lint/performance/noImgElement: miniatura de YouTube (i.ytimg.com), fuera del cargador de Supabase */}
      <img
        src={thumbnailUrl(video.videoId)}
        alt=""
        decoding="async"
        className="absolute inset-0 size-full object-cover opacity-60"
      />
      {origin ? (
        <iframe
          ref={frame}
          src={playerUrl(video.videoId, origin)}
          title={video.title}
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; fullscreen; gyroscope; picture-in-picture; web-share"
          allowFullScreen
          // Sin el origen de la página, YouTube no reproduce (error 153).
          referrerPolicy="strict-origin-when-cross-origin"
          className="absolute inset-0 size-full"
        />
      ) : null}
    </div>
  )
}
