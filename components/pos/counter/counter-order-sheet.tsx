'use client'

import {
  Armchair,
  Check,
  Clock3,
  Flame,
  HandCoins,
  PackageCheck,
  Plus,
  Receipt,
} from 'lucide-react'
import Link from 'next/link'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetGrabber,
  SheetTitle,
} from '@/components/ui/sheet'
import { formatCentsShort } from '@/lib/money/format'
import { counterState, counterWord } from '@/lib/pos/counter/board'
import type { CounterItem, CounterOrder } from '@/lib/pos/counter/types'
import { posFont } from '@/lib/pos/font'
import { placeTitle } from '@/lib/pos/place'
import { formatMinutes } from '@/lib/pos/table-state'
import { cn } from '@/lib/utils'
import { useLast } from '../order/use-last'

/**
 * Una venta que ya salió a preparar: qué lleva, cómo viene y lo que falta. Una cosa manda: entregarla si está lista,
 * cobrarla si la debe. (Las que no salieron se abren derecho en su cuenta.)
 */

const ITEM_STATE: Record<CounterItem['prep_status'], { word: string; icon: typeof Check }> = {
  queued: { word: 'En cola', icon: Clock3 },
  preparing: { word: 'En preparación', icon: Flame },
  ready: { word: 'Listo', icon: Check },
  served: { word: 'Entregado', icon: PackageCheck },
}

export function CounterOrderSheet({
  order,
  slug,
  branchSlug,
  nowMs,
  busy,
  onClose,
  onCharge,
  onDeliver,
}: {
  order: CounterOrder | null
  slug: string
  branchSlug: string
  nowMs: number
  busy: boolean
  onClose: () => void
  onCharge: (order: CounterOrder) => void
  onDeliver: (order: CounterOrder) => void
}) {
  const shown = useLast(order)
  const state = shown ? counterState(shown, nowMs) : null
  const owes = state !== null && state.owesCents > 0
  const pending = shown?.items.some((item) => item.prep_status !== 'served') ?? false
  // Sin cobrar, manda cobrar; cobrada, manda entregar.
  return (
    <Sheet open={order !== null} onOpenChange={(next) => !next && onClose()}>
      <SheetContent
        side="bottom"
        showClose={false}
        className={cn('pos pos-sheet cmd-sheet', posFont.variable)}
        data-testid="counter-order-sheet"
      >
        <SheetGrabber />
        {shown && state ? (
          <div className="pos-sheet-body cmd-sheet-body">
            <div className="cmd-sheet-head">
              <SheetTitle className="pos-sheet-title cmd-sheet-title">
                {placeTitle({ kind: 'quick', counter_number: shown.number })}
                {shown.alias ? ` · ${shown.alias}` : ''}
              </SheetTitle>
              <SheetDescription className="cmd-sheet-sub is-ink">
                {counterWord(state)}
                {state.minutes ? ` hace ${formatMinutes(state.minutes)}` : ''}
                {owes
                  ? ` · falta cobrar ${formatCentsShort(state.owesCents)}`
                  : shown.status === 'paid'
                    ? ' · ya está cobrado'
                    : ''}
              </SheetDescription>
            </div>

            <ul className="ctr-lines">
              {shown.items.map((item) => {
                const { word, icon: Icon } = ITEM_STATE[item.prep_status]
                const asks = [
                  ...item.modifiers.map((modifier) => modifier.label),
                  ...(item.notes ? [`«${item.notes}»`] : []),
                ]
                return (
                  <li key={item.id} data-state={item.prep_status}>
                    <b>{item.quantity}</b>
                    <span>
                      {item.name}
                      {asks.length > 0 ? <small>{asks.join(' · ')}</small> : null}
                    </span>
                    <em>
                      <Icon aria-hidden strokeWidth={2.5} />
                      {word}
                    </em>
                  </li>
                )
              })}
            </ul>

            <div className="cmd-sheet-foot ctr-foot">
              {owes ? (
                <button
                  type="button"
                  className="pos-btn pos-btn-primary"
                  onClick={() => onCharge(shown)}
                  disabled={busy}
                  data-testid="counter-sheet-charge"
                >
                  <HandCoins className="size-5" aria-hidden />
                  Cobrar {formatCentsShort(state.owesCents)}
                </button>
              ) : null}
              {pending ? (
                <button
                  type="button"
                  className={cn('pos-btn', owes ? 'pos-btn-quiet' : 'pos-btn-primary')}
                  onClick={() => onDeliver(shown)}
                  disabled={busy}
                  data-testid="counter-sheet-deliver"
                >
                  <PackageCheck className="size-5" aria-hidden />
                  Entregado
                </button>
              ) : null}
              {shown.status === 'open' ? (
                <>
                  <Link
                    href={`/${slug}/salon/mesa/${shown.id}?nueva=1`}
                    className="pos-btn pos-btn-quiet"
                    data-testid="counter-sheet-add"
                  >
                    <Plus className="size-5" aria-hidden />
                    Agregarle algo
                  </Link>
                  <Link
                    href={`/${slug}/salon/mapa?sucursal=${encodeURIComponent(branchSlug)}&mover=${shown.id}`}
                    className="pos-btn pos-btn-quiet"
                    data-testid="counter-sheet-seat"
                  >
                    <Armchair className="size-5" aria-hidden />
                    Se sientan en una mesa
                  </Link>
                </>
              ) : (
                <Link
                  href={`/${slug}/salon/mesa/${shown.id}/cuenta`}
                  className="pos-btn pos-btn-quiet"
                  data-testid="counter-sheet-bill"
                >
                  <Receipt className="size-5" aria-hidden />
                  Ver la cuenta
                </Link>
              )}
            </div>
          </div>
        ) : null}
      </SheetContent>
    </Sheet>
  )
}
