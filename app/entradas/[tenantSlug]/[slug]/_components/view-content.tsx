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
}: {
  experienceId: string
  slug: string
  title: string
  priceCents: number
}) {
  useEffect(() => {
    markStep('content', experienceId)
    trackPixel('ViewContent', ticketContent({ slug, title, priceCents }))
  }, [experienceId, slug, title, priceCents])
  return null
}
