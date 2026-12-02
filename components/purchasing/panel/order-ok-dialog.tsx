'use client'

import { Check, Copy, Loader2, MessageCircle, Plus } from 'lucide-react'
import Link from 'next/link'
import { useId, useMemo, useState, useTransition } from 'react'
import { toast } from 'sonner'
import { BranchTag } from '@/components/branches/branch-tag'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { onDayLabel, relativeDayLabel } from '@/lib/purchasing/dates'
import type { SupplierDeadline } from '@/lib/purchasing/deadlines'
import { draftOutcome } from '@/lib/purchasing/draft'
import type { DraftRow } from '@/lib/purchasing/draft-groups'
import type { PlannedEvent } from '@/lib/purchasing/events'
import { approveOrder, backToDraft } from '@/lib/purchasing/order-actions'
import type { PurOrder, PurSupplier } from '@/lib/purchasing/types'
import { whatsappLink } from '@/lib/purchasing/whatsapp'

export type EventRow = { event: PlannedEvent; row: SupplierDeadline }

/**
 * «Le doy el OK al proveedor y me aparece todo el pedido»: el mensaje tal como le va a llegar, para copiarlo o abrir su
 * WhatsApp. Al hacer cualquiera de las dos queda como enviado, con el mismo texto guardado.
 */
export function OrderOkDialog({
  slug,
  today,
  order,
  supplier,
  rows,
  senderName,
  deliverTo,
  lateFor,
  sendToday,
  onSent,
  onClose,
}: {
  slug: string
  today: string
  order: PurOrder
  supplier: PurSupplier
  /** Los renglones del pedido, con lo último que se tocó. */
  rows: readonly DraftRow[]
  senderName: string
  deliverTo: string | null
  lateFor: readonly EventRow[]
  sendToday: readonly EventRow[]
  /** Quedó enviado: lo que se venía escribiendo en esos renglones ya está guardado. */
  onSent: () => void
  onClose: () => void
}) {
  const noteId = useId()
  const [note, setNote] = useState(order.supplierNote ?? '')
  const [noting, setNoting] = useState(Boolean(order.supplierNote))
  const [done, setDone] = useState(false)
  const [pending, start] = useTransition()

  // La misma cuenta que hace la base al mandarlo: lo que se copia es lo que queda guardado.
  const outcome = useMemo(
    () =>
      draftOutcome({
        order,
        supplier,
        edit: {
          packs: new Map(rows.map((row) => [row.line.id, row.packs])),
          added: [],
          note: note.trim() || null,
        },
        senderName,
        deliverTo,
        today,
      }),
    [order, supplier, rows, note, senderName, deliverTo, today],
  )
  const waUrl = whatsappLink(supplier.whatsapp, outcome.message)

  const approve = () =>
    start(async () => {
      let res: Awaited<ReturnType<typeof approveOrder>>
      try {
        res = await approveOrder({
          slug,
          orderId: order.id,
          lines: rows.map((row) => ({ id: row.line.id, orderedPacks: row.packs })),
          added: [],
          supplierNote: note.trim() || null,
          supplierId: null,
          rememberSupplier: false,
        })
      } catch {
        res = { ok: false, message: 'se cortó la conexión. Actualizá la página y fijate.' }
      }
      if (!res.ok) {
        toast.error(`No quedó como enviado: ${res.message}`)
        return
      }
      setDone(true)
      onSent()
      if (res.message !== outcome.message) {
        // Alguien lo cambió en el medio: lo que vale es lo que se guardó.
        toast.warning('El pedido había cambiado: copiá el mensaje de nuevo desde «Enviados».')
      }
    })

  const copy = () => {
    void navigator.clipboard
      ?.writeText(outcome.message)
      .then(() => approve())
      .catch(() => toast.error('No se pudo copiar. Seleccioná el mensaje y copialo a mano.'))
  }

  const undo = () =>
    start(async () => {
      const res = await backToDraft({ slug, orderId: order.id })
      if (!res.ok) {
        toast.error(res.message)
        return
      }
      toast.success(`El pedido a ${supplier.name} volvió a la planilla.`)
      onClose()
    })

  return (
    <Dialog open onOpenChange={(open) => (open || pending ? undefined : onClose())}>
      <DialogContent className="flex max-h-[calc(100dvh-2rem)] flex-col gap-4 sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-2 pr-6 font-serif text-xl tracking-tight">
            Pedido a {supplier.name}
            <BranchTag branchId={order.branchId} />
          </DialogTitle>
          <DialogDescription>
            {done
              ? 'Quedó como enviado. Cuando te conteste, confirmalo en «Enviados».'
              : outcome.expectedDate
                ? `Entrega ${relativeDayLabel(outcome.expectedDate, today)}.`
                : 'Sin días de entrega cargados: el mensaje le pregunta cuándo puede.'}
            {!supplier.whatsapp && !done ? (
              <>
                {' '}
                No tiene WhatsApp cargado:{' '}
                <Link
                  href={`/${slug}/compras/proveedores?editar=${supplier.id}`}
                  className="font-medium text-foreground underline underline-offset-4"
                >
                  cargarlo
                </Link>
                .
              </>
            ) : null}
          </DialogDescription>
        </DialogHeader>

        <div className="-mx-1 min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-1">
          {lateFor.length || sendToday.length ? (
            <ul className="space-y-1 rounded-xl bg-pur-event-soft px-4 py-3 text-sm text-pur-event">
              {lateFor.map(({ event, row }) => (
                <li key={event.event.id}>
                  Para <span className="font-semibold">{event.event.name}</span> (
                  {relativeDayLabel(event.event.date, today)}) tiene que llegar hasta{' '}
                  {onDayLabel(row.mustArriveBy, today)} y llega{' '}
                  {outcome.expectedDate ? onDayLabel(outcome.expectedDate, today) : 'después'}:
                  pedile que lo traiga antes.
                </li>
              ))}
              {sendToday.map(({ event }) => (
                <li key={event.event.id}>
                  Lleva lo de <span className="font-semibold">{event.event.name}</span> (
                  {relativeDayLabel(event.event.date, today)}): mandalo hoy para que llegue{' '}
                  {outcome.expectedDate ? onDayLabel(outcome.expectedDate, today) : 'a tiempo'}.
                </li>
              ))}
            </ul>
          ) : null}

          {noting && !done ? (
            <div className="space-y-1.5">
              <Label htmlFor={noteId}>Una nota para el proveedor</Label>
              <Textarea
                id={noteId}
                value={note}
                onChange={(event) => setNote(event.target.value)}
                maxLength={500}
                rows={2}
                autoFocus={!order.supplierNote}
                placeholder="Ej.: entregar antes de las 11"
              />
            </div>
          ) : null}

          {/* El mensaje como le va a llegar: el globo verde de WhatsApp. */}
          <div className="rounded-xl bg-[#efe7dc] p-4 dark:bg-[#0c1a17]">
            <p className="ml-auto w-fit max-w-full rounded-xl rounded-tr-sm bg-[#d9fdd3] px-3.5 py-2.5 text-[0.95rem] leading-relaxed whitespace-pre-wrap text-[#111b21] shadow-xs wrap-break-word select-text dark:bg-[#144d37] dark:text-[#e9edef]">
              {outcome.message}
            </p>
          </div>
        </div>

        <DialogFooter className="sm:items-center">
          {done ? (
            <>
              <Button type="button" variant="ghost" onClick={undo} disabled={pending}>
                No lo mandé
              </Button>
              <Button type="button" onClick={onClose} disabled={pending}>
                <Check className="size-4" aria-hidden />
                Listo
              </Button>
            </>
          ) : (
            <>
              {noting ? null : (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => setNoting(true)}
                  className="text-muted-foreground sm:mr-auto"
                >
                  <Plus className="size-4" aria-hidden />
                  Sumarle una nota
                </Button>
              )}
              <Button
                type="button"
                variant={waUrl ? 'outline' : 'default'}
                onClick={copy}
                disabled={pending}
              >
                {pending ? (
                  <Loader2 className="size-4 animate-spin" aria-hidden />
                ) : (
                  <Copy className="size-4" aria-hidden />
                )}
                Copiar el mensaje
              </Button>
              {waUrl ? (
                <Button asChild>
                  {/* El link se abre en el mismo toque: si no, los celulares bloquean la ventana. */}
                  <a
                    href={waUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-disabled={pending}
                    onClick={(event) => {
                      if (pending) event.preventDefault()
                      else approve()
                    }}
                  >
                    <MessageCircle className="size-4" aria-hidden />
                    Abrir su WhatsApp
                  </a>
                </Button>
              ) : null}
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
