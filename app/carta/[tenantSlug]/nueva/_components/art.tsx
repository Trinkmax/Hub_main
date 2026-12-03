'use client'

import { type RefObject, useEffect, useRef, useState } from 'react'
import type { ArtKey } from '@/lib/menu/carta-art'
import { cn } from '@/lib/utils'
import { Drawing } from './drawings'

/**
 * - `in`: se arma, pieza por pieza.
 * - `waiting`: está más abajo en la página y todavía no se vio; espera vacío.
 * - `still`: ya está armado, sin moverse.
 */
export type ArtState = 'in' | 'waiting' | 'still'

/**
 * Cuándo se arma un dibujo: al llegar a él. Todos nacen armándose (si el JavaScript no llega, se ven igual);
 * al montar, los que quedaron debajo de la pantalla esperan y arrancan recién cuando se los alcanza.
 */
export function useArrival(ref: RefObject<HTMLElement | null>, play = true): ArtState {
  const [state, setState] = useState<ArtState>(play ? 'in' : 'still')

  useEffect(() => {
    const element = ref.current
    if (!element || !play) return
    if (element.getBoundingClientRect().top < window.innerHeight * 0.94) return
    setState('waiting')
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return
        setState('in')
        observer.disconnect()
      },
      { rootMargin: '0px 0px -8% 0px' },
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [ref, play])

  return state
}

/** Un dibujo de la carta. Va adentro de un fondo con `data-tone`, que es el que le da las tintas. */
export function Art({
  art,
  play = true,
  className,
}: {
  art: ArtKey
  /** `false`: aparece ya armado. */
  play?: boolean
  className?: string
}): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const state = useArrival(ref, play)
  return (
    <div ref={ref} aria-hidden data-art={state} className={cn('carta-art', className)}>
      <Drawing art={art} />
    </div>
  )
}
