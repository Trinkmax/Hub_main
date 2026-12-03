'use client'

import { type ReactNode, useState } from 'react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import type { PromoKind } from '@/lib/promos/types'
import { cn } from '@/lib/utils'

/** De qué clase es la promo: cada una con un ejemplo de bar, para reconocerla sin leer una definición. */
const KINDS: ReadonlyArray<{ kind: PromoKind; hero: string; label: string; what: string }> = [
  {
    kind: 'combo',
    hero: '$',
    label: 'Varias cosas a un precio',
    what: 'Lomito + fernet libre a $ 27.000. La carga el mozo.',
  },
  {
    kind: 'nxm',
    hero: '2x1',
    label: '2x1, 3x2, la segunda al 50 %',
    what: '2x1 en hamburguesas. Se aplica sola en la cuenta.',
  },
  {
    kind: 'percent',
    hero: '%',
    label: 'Un porcentaje menos',
    what: '20 % pagando en efectivo. Se aplica sola.',
  },
  {
    kind: 'price',
    hero: '$↓',
    label: 'Un precio especial',
    what: 'Happy hour: tragos a $ 5.000 de 19 a 21. Se aplica sola.',
  },
]

export function KindPicker({
  onPick,
  inline = false,
  children,
}: {
  onPick: (kind: PromoKind) => void
  /** A la vista (cuando no hay ninguna), no colgando de un botón. */
  inline?: boolean
  children?: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const list = (
    <ul className={cn(inline ? 'grid gap-3 sm:grid-cols-2' : 'grid gap-1')}>
      {KINDS.map((each) => (
        <li key={each.kind}>
          <button
            type="button"
            onClick={() => {
              setOpen(false)
              onPick(each.kind)
            }}
            className={cn(
              'flex w-full items-center gap-3.5 text-left outline-none transition-colors duration-(--duration-fast) focus-visible:ring-[3px] focus-visible:ring-ring/50',
              inline
                ? 'min-h-20 rounded-2xl border bg-card p-4 shadow-xs hover:border-primary/40 hover:bg-(--cream-tint)'
                : 'min-h-14 rounded-lg p-2.5 hover:bg-(--cream-tint)',
            )}
            data-testid={`promo-kind-${each.kind}`}
          >
            <span
              aria-hidden
              className={cn(
                'grid shrink-0 place-items-center rounded-lg bg-[oklch(0.885_0.045_75)] font-serif font-semibold text-[oklch(0.25_0.035_165)]',
                inline ? 'size-14 text-xl' : 'size-11 text-base',
              )}
            >
              {each.hero}
            </span>
            <span className="min-w-0">
              <span className="block font-medium leading-snug">{each.label}</span>
              <span className="mt-0.5 block text-sm leading-snug text-muted-foreground text-pretty">
                {each.what}
              </span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  )
  if (inline) return list
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent align="end" sideOffset={8} className="w-[min(26rem,calc(100vw-2rem))] p-2">
        {list}
      </PopoverContent>
    </Popover>
  )
}
