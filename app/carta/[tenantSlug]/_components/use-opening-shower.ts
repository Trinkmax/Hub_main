'use client'

import { useEffect } from 'react'
import { type CartaBranchView, celebrationSeenKey } from '@/lib/menu/carta-branch'
import { confettiShower } from './confetti'

/**
 * El día que abre una sucursal, su carta recibe con papel picado una vez por pestaña
 * (docs/features/carta-por-sucursal.md). Quien cortó la cinta en el selector ya tuvo el suyo (y le sigue
 * cayendo encima mientras abre esto).
 */
export function useOpeningShower(branch: CartaBranchView | null): void {
  const slug = branch?.celebration === 'opening' ? branch.slug : null
  useEffect(() => {
    if (!slug) return
    const key = celebrationSeenKey(slug)
    try {
      if (sessionStorage.getItem(key)) return
    } catch {
      // Sin almacenamiento: festeja igual.
    }
    // La marca va cuando sale el papel y no antes: si el efecto se desarma antes de tiempo, la próxima vez festeja.
    const timer = window.setTimeout(() => {
      try {
        sessionStorage.setItem(key, '1')
      } catch {
        // Sin almacenamiento: a lo sumo, otra lluvia al recargar.
      }
      confettiShower()
    }, 350)
    return () => window.clearTimeout(timer)
  }, [slug])
}
