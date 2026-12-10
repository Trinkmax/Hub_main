import { Ticket } from 'lucide-react'
import { formatCentsShort } from '@/lib/money/format'
import { cn } from '@/lib/utils'

/**
 * «$ 35.000 c/u»: la reserva tiene pactado un precio por persona que no es el de siempre (el cine con el descuento de
 * quien ya vino a una función, ver `lib/salon/guest-price.ts`). Va donde se lee la reserva, para que en la puerta y en
 * la mesa se cobre eso. Sin precio pactado (el de siempre) no se dibuja.
 */
export function GuestPriceChip({
  cents,
  className,
}: {
  cents: number | null | undefined
  className?: string
}) {
  if (cents === null || cents === undefined) return null
  return (
    <span
      title="Precio por persona pactado al reservar: ya vino a una función (en efectivo)"
      className={cn(
        'inline-flex max-w-full items-center gap-1.5 rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-[11px] font-medium leading-tight text-foreground',
        className,
      )}
    >
      <Ticket className="size-3 shrink-0 text-primary" aria-hidden />
      <span className="font-mono tabular-nums">{formatCentsShort(cents)}</span>
      <span>c/u · ya vino</span>
    </span>
  )
}
