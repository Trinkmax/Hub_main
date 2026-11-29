'use client'

import { UtensilsCrossed } from 'lucide-react'
import { StorageImage } from '@/components/media/storage-image'
import type { ItemTag } from '@/lib/item-tags/queries'
import { isStorageUrl, thumbUrlFor } from '@/lib/menu/media-urls'
import { cn } from '@/lib/utils'
import { monogram, pickContrastText } from './format'

/** Fallback elegante: monograma sobre degradé sutil con glyph de cubiertos. */
function ItemMonogram({ name }: { name: string }): React.JSX.Element {
  return (
    <div
      aria-hidden
      className="flex h-full w-full flex-col items-center justify-center gap-1 bg-gradient-to-br from-secondary/60 via-secondary/30 to-accent/30 text-muted-foreground/60"
    >
      <span className="font-serif text-lg font-semibold tracking-tight">{monogram(name)}</span>
      <UtensilsCrossed className="size-4 opacity-50" />
    </div>
  )
}

/**
 * Imagen del ítem servida directo de Storage (variantes pregeneradas vía
 * StorageImage — el optimizer de Vercel está agotado). Si no hay `src` o la
 * carga falla dos veces, cae al monograma.
 *
 * Mientras la foto baja (StorageImage la muestra recién al terminar) no queda un hueco: debajo va el monograma
 * y, en la ficha (`preview`), la miniatura que ya bajó la lista, difuminada. Nacho, 28/11, desde el celular en el
 * local: la ficha del Lomito Explosivo se veía en blanco hasta que terminaba de bajar la foto grande.
 */
export function ItemImage({
  src,
  name,
  className,
  sizes,
  priority = false,
  preview = false,
}: {
  src: string | null
  name: string
  className?: string
  sizes: string
  priority?: boolean
  /** Debajo, la miniatura difuminada (ya está en caché si se abrió desde la lista): la foto grande aparece encima. */
  preview?: boolean
}): React.JSX.Element {
  if (src) {
    const thumb = preview && isStorageUrl(src) ? thumbUrlFor(src) : null
    return (
      <>
        <div aria-hidden className="absolute inset-0">
          <ItemMonogram name={name} />
        </div>
        {thumb && thumb !== src ? (
          // biome-ignore lint/performance/noImgElement: la miniatura de Storage, sin el optimizer de Vercel (agotado)
          <img
            src={thumb}
            alt=""
            aria-hidden
            decoding="async"
            className="absolute inset-0 h-full w-full scale-110 object-cover blur-xl"
          />
        ) : null}
        <StorageImage src={src} sizes={sizes} className={className} priority={priority}>
          <ItemMonogram name={name} />
        </StorageImage>
      </>
    )
  }
  return <ItemMonogram name={name} />
}

/** Chip de tag tintado con el color del tag y texto de contraste legible. */
export function TagChip({
  tag,
  className,
}: {
  tag: ItemTag
  className?: string
}): React.JSX.Element {
  const tone = pickContrastText(tag.color)
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-full px-2 py-px text-[10px] font-medium leading-tight shadow-2xs',
        tone === 'light' ? 'text-white' : 'text-foreground',
        className,
      )}
      style={{ backgroundColor: tag.color }}
    >
      {tag.name}
    </span>
  )
}
