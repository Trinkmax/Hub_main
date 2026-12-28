'use client'

import { LoaderCircle, Printer, ReceiptText } from 'lucide-react'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetGrabber,
  SheetTitle,
} from '@/components/ui/sheet'
import { posFont } from '@/lib/pos/font'
import { cn } from '@/lib/utils'

/**
 * Qué imprime un socio de un turno cerrado. Son dos papeles distintos: el comprobante para firmar sale por la
 * comandera del bar; el resumen, con lo vendido y la diferencia, solo por el cuadro de imprimir de este equipo. Por el
 * canal de las comanderas pasa todo el salón: ahí no van los números que la caja les esconde a los demás.
 */
export function PrintSheet({
  open,
  branchName,
  sending,
  onComandera,
  onOther,
  onClose,
}: {
  open: boolean
  branchName: string
  /** Se está mandando a la comandera. */
  sending: boolean
  onComandera: () => void
  /** El cuadro de imprimir de este equipo. */
  onOther: () => void
  onClose: () => void
}) {
  return (
    <Sheet open={open} onOpenChange={(next) => !next && !sending && onClose()}>
      <SheetContent
        side="bottom"
        showClose={false}
        className={cn('pos pos-sheet caja-sheet', posFont.variable)}
        data-testid="imprimir-hoja"
      >
        <SheetGrabber />
        <div className="pos-sheet-body caja-sheet-body">
          <div className="caja-sheet-head">
            <SheetTitle className="pos-sheet-title caja-sheet-title">¿Qué imprimís?</SheetTitle>
            <SheetDescription className="caja-sheet-sub is-ink">
              El comprobante es para firmar; el resumen lleva todos los números.
            </SheetDescription>
          </div>
          <div className="caja-purposes">
            <button
              type="button"
              className="caja-purpose is-wide"
              onClick={onComandera}
              disabled={sending}
              data-testid="imprimir-comandera"
            >
              <span className="caja-purpose-icon" aria-hidden>
                {sending ? (
                  <LoaderCircle className="caja-spin" strokeWidth={2.2} />
                ) : (
                  <ReceiptText strokeWidth={2.2} />
                )}
              </span>
              <span className="caja-purpose-text">
                <b>{sending ? 'Mandando…' : 'El comprobante, en la comandera'}</b>
                <small>
                  Sale en {branchName}: lo cobrado por cada medio, lo contado y lo que se retira.
                </small>
              </span>
            </button>
            <button
              type="button"
              className="caja-purpose is-wide"
              onClick={onOther}
              disabled={sending}
              data-testid="imprimir-otra"
            >
              <span className="caja-purpose-icon" aria-hidden>
                <Printer strokeWidth={2.2} />
              </span>
              <span className="caja-purpose-text">
                <b>El resumen completo, acá</b>
                <small>Con la impresora de este equipo, o en PDF.</small>
              </span>
            </button>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  )
}
