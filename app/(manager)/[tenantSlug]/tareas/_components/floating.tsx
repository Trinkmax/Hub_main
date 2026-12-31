'use client'

import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef } from 'react'

/**
 * Algo que se abre pegado a un botón: un menú o la campanita. Se acomoda para entrar en la
 * ventana, se va con Escape o tocando afuera y le devuelve el foco al botón. En el celular el CSS
 * lo hace subir desde abajo, con un velo atrás.
 */
export function Floating({
  anchor,
  className,
  label,
  /** Cambia cuando el contenido pasa a ser otro: el foco va al primer botón. */
  step,
  below = false,
  onClose,
  children,
}: {
  anchor: HTMLElement
  className: string
  label: string
  step: string
  /** Siempre abajo del botón, con el alto que quede (y no arriba cuando no entra). */
  below?: boolean
  onClose: () => void
  children: ReactNode
}) {
  const box = useRef<HTMLDivElement>(null)
  const lastRect = useRef<DOMRect | null>(null)

  const place = useCallback(() => {
    const element = box.current
    if (!element) return
    // La fila puede haberse ido (la movieron): queda donde estaba.
    const rect = anchor.isConnected
      ? anchor.getBoundingClientRect()
      : (lastRect.current ?? anchor.getBoundingClientRect())
    lastRect.current = rect
    const { offsetWidth: width, offsetHeight: height } = element
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))
    const fitsBelow = rect.bottom + 4 + height <= window.innerHeight
    const top = below || fitsBelow ? rect.bottom + 4 : Math.max(8, rect.top - height - 4)
    // En variables: en el celular el CSS las ignora y lo pone abajo, a lo ancho.
    element.style.setProperty('--x', `${left}px`)
    element.style.setProperty('--y', `${top}px`)
    if (below) element.style.setProperty('--h', `${window.innerHeight - top - 12}px`)
  }, [anchor, below])

  // biome-ignore lint/correctness/useExhaustiveDependencies: al pasar a otro menú hay que volver a ubicarlo y enfocarlo
  useLayoutEffect(() => {
    place()
    const first = box.current?.querySelector<HTMLElement>('button, input')
    ;(first ?? box.current)?.focus({ preventScroll: true })
  }, [place, step])

  useEffect(() => {
    const element = box.current
    const resized = new ResizeObserver(place)
    if (element) resized.observe(element)
    const outside = (event: PointerEvent) => {
      const target = event.target as Element
      // Al velo del celular lo cierra su propio toque: si se fuera antes, el toque caería en lo de atrás.
      if (target.closest('.velo')) return
      if (!element?.contains(target) && !anchor.contains(target)) onClose()
    }
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, { capture: true, passive: true })
    document.addEventListener('pointerdown', outside)
    return () => {
      resized.disconnect()
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, { capture: true })
      document.removeEventListener('pointerdown', outside)
      // El foco vuelve al botón, salvo que ya se haya ido a otro lado (una ventana, un campo).
      const active = document.activeElement
      if (!active || active === document.body || element?.contains(active)) {
        anchor.focus({ preventScroll: true })
      }
    }
  }, [anchor, onClose, place])

  return (
    <>
      <button type="button" className="velo" aria-label="Cerrar" tabIndex={-1} onClick={onClose} />
      <div
        ref={box}
        className={className}
        role="dialog"
        aria-label={label}
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.stopPropagation()
            onClose()
            return
          }
          if (event.target instanceof HTMLInputElement) return
          // Los estados y las opciones se eligen también con su número.
          const option =
            box.current?.querySelectorAll<HTMLElement>('button.s')[Number(event.key) - 1]
          if (option) {
            event.preventDefault()
            option.click()
            return
          }
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
          const buttons = [...(box.current?.querySelectorAll('button') ?? [])]
          const current = buttons.indexOf(document.activeElement as HTMLButtonElement)
          const next = event.key === 'ArrowDown' ? current + 1 : current - 1
          event.preventDefault()
          buttons[(next + buttons.length) % buttons.length]?.focus()
        }}
      >
        {children}
      </div>
    </>
  )
}
