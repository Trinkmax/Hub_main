'use client'

import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { formatChange, formatCost, formatUnitCost } from '@/lib/costs/format'
import type { PriceChange } from '@/lib/costs/types'
import { cn } from '@/lib/utils'

const DAY = new Intl.DateTimeFormat('es-AR', {
  timeZone: 'America/Argentina/Cordoba',
  day: '2-digit',
  month: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
})

const SOURCE: Record<PriceChange['source'], string | null> = {
  manual: null,
  bulk: 'aumento a todo el proveedor',
  import: 'de la planilla anterior',
}

/** Cada cambio de precio, del más nuevo al más viejo, con los platos que movió. */
export function HistorySheet({
  open,
  onOpenChange,
  history,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  history: ReadonlyArray<PriceChange>
}) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full gap-0 sm:max-w-md">
        <SheetHeader className="border-b border-border/60">
          <SheetTitle className="font-display text-xl">Historial de precios</SheetTitle>
          <SheetDescription>
            Cada vez que cambió lo que cuesta un insumo, y qué platos se movieron.
          </SheetDescription>
        </SheetHeader>
        <div className="flex-1 overflow-y-auto px-4 py-3">
          {history.length === 0 ? (
            <p className="py-10 text-center text-sm text-muted-foreground text-pretty">
              Todavía no hay cambios. Apenas se cargue o se cambie un precio, queda anotado acá.
            </p>
          ) : (
            <ul className="space-y-3">
              {history.map((change) => {
                const ratio =
                  change.oldBaseCents !== null &&
                  change.newBaseCents !== null &&
                  change.oldBaseCents > 0
                    ? (change.newBaseCents - change.oldBaseCents) / change.oldBaseCents
                    : null
                const source = SOURCE[change.source]
                return (
                  <li
                    key={change.id}
                    className="rounded-xl border border-border/70 bg-card px-3.5 py-3"
                  >
                    <div className="flex items-baseline justify-between gap-3">
                      <p className="min-w-0 truncate font-medium">{change.itemName}</p>
                      {ratio !== null ? (
                        <span
                          className={cn(
                            'shrink-0 text-sm font-semibold tabular-nums',
                            ratio > 0 ? 'text-destructive' : 'text-success',
                          )}
                        >
                          {formatChange(ratio)}
                        </span>
                      ) : null}
                    </div>
                    <p className="text-sm tabular-nums text-muted-foreground">
                      {change.oldBaseCents === null
                        ? `Primer precio: ${formatUnitCost(change.newBaseCents, change.baseUnit)}`
                        : change.newBaseCents === null
                          ? `Quedó sin precio (era ${formatUnitCost(change.oldBaseCents, change.baseUnit)})`
                          : `${formatUnitCost(change.oldBaseCents, change.baseUnit)} → ${formatUnitCost(change.newBaseCents, change.baseUnit)}`}
                    </p>
                    {change.impact.length > 0 ? (
                      <ul className="mt-2 space-y-0.5 border-t border-border/60 pt-2 text-xs text-muted-foreground">
                        {change.impact.slice(0, 4).map((dish) => (
                          <li key={dish.id} className="flex justify-between gap-3">
                            <span className="min-w-0 truncate">{dish.name}</span>
                            <span className="shrink-0 tabular-nums">
                              {formatCost(dish.old)} → {formatCost(dish.new)}
                            </span>
                          </li>
                        ))}
                        {change.impactCount > 4 ? (
                          <li>y {change.impactCount - 4} platos más</li>
                        ) : null}
                      </ul>
                    ) : null}
                    <p className="mt-2 text-xs text-muted-foreground/80">
                      {DAY.format(new Date(change.createdAt))}
                      {change.changedByName ? ` · ${change.changedByName}` : ''}
                      {source ? ` · ${source}` : ''}
                    </p>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}
