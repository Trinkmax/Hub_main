'use client'

import { Loader2 } from 'lucide-react'
import { useTransition } from 'react'
import { toast } from 'sonner'
import { markTicketOrder } from '@/lib/ticketing/actions'
import type { OrderDismissReason } from '@/lib/ticketing/types'
import { cn } from '@/lib/utils'

const LINK =
  'inline-flex min-h-11 items-center gap-1 rounded-sm text-sm font-medium text-muted-foreground underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-60 md:min-h-0'

/**
 * Deshace una marca: la compra vuelve a «Por confirmar». Lo usa el aviso de «Listo» y el
 * «Deshacer» de la fila.
 */
async function undoMark(tenantSlug: string, orderId: string): Promise<void> {
  const result = await markTicketOrder(tenantSlug, { order_id: orderId, reason: null })
  if (result.ok) toast.success(result.message ?? 'Volvió a «Por confirmar».')
  else toast.error(result.message)
}

/**
 * «Ya pagó» · «No pagó», debajo de «Confirmar transferencia» (pedido de Nacho Badra, video del
 * 27/11/2026). Ninguna mueve plata ni toca la reserva: sacan la compra de «Por confirmar», así que
 * van sin diálogo y con «Deshacer» en el aviso.
 */
export function OrderMarkButtons({
  tenantSlug,
  orderId,
  guestName,
}: {
  tenantSlug: string
  orderId: string
  guestName: string
}) {
  const [pending, start] = useTransition()

  function mark(reason: OrderDismissReason) {
    start(async () => {
      const result = await markTicketOrder(tenantSlug, { order_id: orderId, reason })
      if (!result.ok) {
        toast.error(result.message)
        return
      }
      toast.success(result.message ?? 'Listo.', {
        action: { label: 'Deshacer', onClick: () => void undoMark(tenantSlug, orderId) },
      })
    })
  }

  return (
    <div className="flex items-center gap-2">
      {pending ? (
        <Loader2 className="size-3.5 animate-spin text-muted-foreground" aria-hidden />
      ) : null}
      <button
        type="button"
        className={LINK}
        disabled={pending}
        onClick={() => mark('paid_elsewhere')}
        title="Pagó de otra forma (otra compra, efectivo, otro número): no hay transferencia que confirmar."
      >
        Ya pagó
        <span className="sr-only">: {guestName}</span>
      </button>
      <span aria-hidden className="text-muted-foreground/60">
        ·
      </span>
      <button
        type="button"
        className={LINK}
        disabled={pending}
        onClick={() => mark('not_paid')}
        title="No transfirió: sale de «Por confirmar». Si después aparece la plata, «Deshacer» y confirmala."
      >
        No pagó
        <span className="sr-only">: {guestName}</span>
      </button>
    </div>
  )
}

/** «Deshacer» de una compra marcada «Ya pagó» o «No pagó». */
export function UndoMarkButton({
  tenantSlug,
  orderId,
  guestName,
  className,
}: {
  tenantSlug: string
  orderId: string
  guestName: string
  className?: string
}) {
  const [pending, start] = useTransition()
  return (
    <button
      type="button"
      className={cn(LINK, className)}
      disabled={pending}
      onClick={() => start(() => undoMark(tenantSlug, orderId))}
    >
      {pending ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
      Deshacer
      <span className="sr-only"> la marca de {guestName}</span>
    </button>
  )
}
