'use client'

import { MessageCircle } from 'lucide-react'
import { toast } from 'sonner'
import { useBranchScope } from '@/components/branches/branch-scope-provider'
import { Button } from '@/components/ui/button'
import { CopyButton } from '@/components/ui/copy-button'
import { cn } from '@/lib/utils'
import { type PurchaseMessageFacts, purchaseMessage } from '../_lib/purchase-message'

/** Sin permiso para copiar (un navegador adentro de otra app), queda el otro camino. */
const COPY_FAILED = 'No se pudo copiar. Mandalo con el botón de WhatsApp.'

/** El nombre de la sucursal para el mensaje; `null` si el bar tiene una sola. */
export function useMessageBranch(branchId: string | null): string | null {
  const context = useBranchScope()
  if (!context?.scope.multi || branchId === null) return null
  return context.byId.get(branchId)?.name ?? null
}

/** Copiar el mensaje desde un aviso que se va solo: la confirmación es otro aviso. */
export async function copyPurchaseMessage(message: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(message)
    toast.success('Mensaje copiado: ya lo podés pegar en WhatsApp.')
  } catch {
    toast.error('No se pudo copiar. Abrí la compra y mandalo con el botón de WhatsApp.')
  }
}

/** «Copiar mensaje» y «WhatsApp» (abre la app con el texto ya escrito; a quién, lo elige la persona). */
export function PurchaseMessageButtons({
  message,
  className,
}: {
  message: string
  className?: string
}) {
  return (
    <div className={cn('flex flex-wrap items-center gap-2', className)}>
      <CopyButton
        value={message}
        label="Copiar mensaje"
        failedMessage={COPY_FAILED}
        className="h-11 gap-1.5 md:pointer-fine:h-8"
      />
      <Button asChild variant="outline" size="sm" className="h-11 gap-1.5 md:pointer-fine:h-8">
        <a
          href={`https://wa.me/?text=${encodeURIComponent(message)}`}
          target="_blank"
          rel="noopener noreferrer"
        >
          <MessageCircle className="size-4" aria-hidden />
          WhatsApp
          <span className="sr-only"> (se abre en otra pestaña con el mensaje escrito)</span>
        </a>
      </Button>
    </div>
  )
}

/** Los mismos botones, en la ficha de un comprobante ya guardado. */
export function DocumentMessageButtons({
  facts,
  branchId,
}: {
  facts: PurchaseMessageFacts
  branchId: string | null
}) {
  const branch = useMessageBranch(branchId)
  return <PurchaseMessageButtons message={purchaseMessage(facts, branch)} />
}
