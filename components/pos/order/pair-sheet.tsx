'use client'

import { Plus } from 'lucide-react'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetGrabber,
  SheetTitle,
} from '@/components/ui/sheet'
import { formatCentsShort } from '@/lib/money/format'
import { posFont } from '@/lib/pos/font'
import { countedName } from '@/lib/pos/order/tickets'
import type { MenuItem } from '@/lib/pos/types'
import { type PairGap, pairWords } from '@/lib/promos/pairs'
import { methodsSuffix } from '@/lib/promos/words'
import { cn } from '@/lib/utils'
import { useLast } from './use-last'

/**
 * Cargaron una de un 2x1: cuál es la otra (docs/features/promos.md). Un toque para dos iguales, uno para completar con otra
 * cosa. Los números son los que va a leer la cocina.
 */
export function PairSheet({
  gap,
  sending,
  onClose,
  onSame,
  onOther,
  onAlone,
}: {
  gap: PairGap | null
  /** Se abrió al tocar «Enviar»: dejarlo así lo manda. */
  sending: boolean
  onClose: () => void
  onSame: (gap: PairGap) => void
  onOther: (gap: PairGap, item: MenuItem) => void
  onAlone: (gap: PairGap) => void
}) {
  const shown = useLast(gap)
  return (
    <Sheet open={gap !== null} onOpenChange={(next) => !next && onClose()}>
      <SheetContent
        side="bottom"
        showClose={false}
        className={cn('pos pos-sheet cmd-sheet', posFont.variable)}
        data-testid="pair-sheet"
      >
        <SheetGrabber />
        {shown ? (
          <>
            <div className="pos-sheet-body cmd-sheet-body has-foot">
              <div className="cmd-sheet-head">
                <SheetTitle className="pos-sheet-title cmd-sheet-title">
                  {shown.missing === 1 ? 'Falta 1' : `Faltan ${shown.missing}`} para el{' '}
                  {shown.promo.take ?? 2}x{(shown.promo.take ?? 2) - 1}
                </SheetTitle>
                <SheetDescription className="cmd-sheet-sub is-ink">
                  {shown.promo.name}
                  {methodsSuffix(shown.promo)}. {pairWords(shown.promo)}
                </SheetDescription>
              </div>

              <div className="cmd-ask">
                <button
                  type="button"
                  className="cmd-opt is-free"
                  onClick={() => onSame(shown)}
                  data-testid="pair-same"
                >
                  <span>
                    {countedName(shown.itemUnits + shown.missing, shown.item.name)}
                    <small>Iguales</small>
                  </span>
                  <Plus aria-hidden strokeWidth={2.6} />
                </button>
              </div>

              {shown.others.length > 0 ? (
                <div className="cmd-group">
                  <p className="pos-sheet-q">O completalo con</p>
                  <ul className="cmd-choose">
                    {shown.others.map((item) => (
                      <li key={item.id}>
                        <button
                          type="button"
                          className="cmd-choose-name is-row"
                          onClick={() => onOther(shown, item)}
                          data-testid={`pair-other-${item.id}`}
                        >
                          <span>{item.name}</span>
                          <small>{formatCentsShort(item.price_cents)}</small>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
            <div className="cmd-sheet-foot">
              <button
                type="button"
                className="pos-btn pos-btn-quiet"
                onClick={() => onAlone(shown)}
                data-testid="pair-alone"
              >
                {sending ? 'Enviar así' : 'Dejarlo así'}: cocina hace{' '}
                {shown.units === shown.itemUnits
                  ? countedName(shown.units, shown.item.name)
                  : shown.units}
              </button>
            </div>
          </>
        ) : null}
      </SheetContent>
    </Sheet>
  )
}
