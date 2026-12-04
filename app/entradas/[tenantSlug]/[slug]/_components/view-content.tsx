'use client'

import { useEffect } from 'react'
import { ticketContent, trackPixel } from '@/lib/ticketing/pixel'

/** Le cuenta al píxel qué se está mirando. Sin píxel no hace nada. */
export function ViewContent({
  slug,
  title,
  priceCents,
}: {
  slug: string
  title: string
  priceCents: number
}) {
  useEffect(() => {
    trackPixel('ViewContent', ticketContent({ slug, title, priceCents }))
  }, [slug, title, priceCents])
  return null
}
