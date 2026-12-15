'use client'

import { useEffect } from 'react'
import { ticketContent, trackPixel } from '@/lib/ticketing/pixel'
import { markStep } from '@/lib/ticketing/visit'

/** Le cuenta qué se está mirando al píxel (sin píxel, nada) y a Marketing › Píxel. */
export function ViewContent({
  experienceId,
  slug,
  title,
  priceCents,
  category = null,
}: {
  experienceId: string
  slug: string
  title: string
  priceCents: number
  /** La serie («Cine y degustación»). */
  category?: string | null
}) {
  useEffect(() => {
    markStep('content', experienceId)
    trackPixel('ViewContent', ticketContent({ slug, title, priceCents, category }))
  }, [experienceId, slug, title, priceCents, category])
  return null
}
