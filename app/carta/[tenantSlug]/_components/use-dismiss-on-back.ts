'use client'

import { useEffect, useRef } from 'react'
import { createBackStack } from '@/lib/menu/back-stack'

/** Una sola pila para toda la página: es la que sabe qué hoja está arriba. */
let stack: ReturnType<typeof createBackStack> | null = null

function pageStack(): ReturnType<typeof createBackStack> {
  if (!stack) {
    // Por la ventana y no por una referencia guardada: Next envuelve `pushState` para cuidar su propio estado.
    const created = createBackStack({
      pushState: (data, unused) => window.history.pushState(data, unused),
      back: () => window.history.back(),
    })
    window.addEventListener('popstate', () => created.pop())
    stack = created
  }
  return stack
}

/**
 * Cierra una hoja (la ficha, el buscador, el club) cuando se toca «atrás» en el teléfono, en lugar de
 * abandonar la carta. Con varias abiertas, cierra la de arriba (`lib/menu/back-stack.ts`).
 */
export function useDismissOnBack(open: boolean, onClose: () => void): void {
  const onCloseRef = useRef(onClose)
  useEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])

  useEffect(() => {
    if (!open) return
    return pageStack().open({ close: () => onCloseRef.current() })
  }, [open])
}
