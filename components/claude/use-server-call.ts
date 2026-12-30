'use client'

import { useState } from 'react'

/** Cuándo volver a empujar la página, por si quedó esperando. */
const NUDGES_MS = [800, 2500, 6000]

/**
 * Pedirle algo al servidor desde un botón, sin atarse a que la página se vuelva a armar. En Next 16.2 ese rearmado a
 * veces se queda esperando para siempre (BACKLOG.md) y, adentro de una transición, el botón quedaría en «Haciendo…»
 * aunque ya se guardó. Acá la respuesta se muestra apenas llega; después, un cambio de estado cualquiera destraba lo demás.
 */
export function useServerCall(): [
  busy: boolean,
  call: <T>(ask: () => Promise<T>, failed: T) => Promise<T>,
] {
  const [busy, setBusy] = useState(false)
  const [, nudge] = useState(0)

  const call = async <T>(ask: () => Promise<T>, failed: T): Promise<T> => {
    setBusy(true)
    const answer = await ask().catch(() => failed)
    setBusy(false)
    for (const wait of NUDGES_MS) setTimeout(() => nudge((count) => count + 1), wait)
    return answer
  }
  return [busy, call]
}
