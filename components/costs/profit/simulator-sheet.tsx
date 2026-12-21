'use client'

import { Loader2, Plus, X } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { formatCost, formatPct } from '@/lib/costs/format'
import { simulateIncrease } from '@/lib/costs/impact'
import { loadSimulatorData, type SimulatorData } from '@/lib/costs/sim-actions'
import { formatCentsShort } from '@/lib/money'
import { cn } from '@/lib/utils'
import { CELL_INPUT, Eyebrow, Notice } from '../shared'

type Increase = {
  key: string
  kind: 'supplier' | 'item'
  id: string
  name: string
  percent: number
}

/**
 * «¿Y si aumenta…?»: se elige un proveedor (o un insumo) y un porcentaje, y se ve qué platos se encarecen, cuánto
 * se deja de ganar en un mes como el último y a cuánto habría que vender cada uno para no perder margen. No guarda
 * nada: es para probar antes de decidir.
 */
export function SimulatorSheet({
  slug,
  open,
  onOpenChange,
  branchId,
  from,
  to,
  days,
  targetCostPct,
}: {
  slug: string
  open: boolean
  onOpenChange: (open: boolean) => void
  branchId: string | null
  from: string
  to: string
  days: number
  targetCostPct: number
}) {
  const [data, setData] = useState<SimulatorData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [increases, setIncreases] = useState<Increase[]>([])
  const [who, setWho] = useState('')
  const [percentText, setPercentText] = useState('10')

  useEffect(() => {
    if (!open || data !== null) return
    let cancelled = false
    loadSimulatorData({ slug, branchId, from, to }).then((result) => {
      if (cancelled) return
      if (result.ok) setData(result)
      else setError(result.message)
    })
    return () => {
      cancelled = true
    }
  }, [open, data, slug, branchId, from, to])

  const choices = useMemo(() => {
    if (!data)
      return {
        suppliers: [] as Array<{ id: string; name: string; count: number }>,
        items: [] as Array<{ id: string; name: string }>,
      }
    const used = new Set<string>()
    for (const recipe of data.recipes)
      for (const line of recipe.lines) if (line.itemId) used.add(line.itemId)
    const priced = new Set(data.costs.filter((c) => c.priceCents !== null).map((c) => c.itemId))
    const relevant = data.items.filter((i) => used.has(i.id) && priced.has(i.id))
    const suppliers = new Map<string, { id: string; name: string; count: number }>()
    for (const item of relevant) {
      if (!item.supplierId || !item.supplierName) continue
      const entry = suppliers.get(item.supplierId) ?? {
        id: item.supplierId,
        name: item.supplierName,
        count: 0,
      }
      entry.count += 1
      suppliers.set(item.supplierId, entry)
    }
    return {
      suppliers: [...suppliers.values()].sort((a, b) => a.name.localeCompare(b.name, 'es')),
      items: relevant
        .map((i) => ({ id: i.id, name: i.name }))
        .sort((a, b) => a.name.localeCompare(b.name, 'es')),
    }
  }, [data])

  const percent = /^-?\d+([.,]\d+)?$/.test(percentText.trim())
    ? Number(percentText.trim().replace(',', '.'))
    : null
  const add = () => {
    if (!who || percent === null || percent === 0 || !data) return
    const [kind, id] = who.split(':') as ['supplier' | 'item', string]
    const name =
      kind === 'supplier'
        ? choices.suppliers.find((s) => s.id === id)?.name
        : choices.items.find((i) => i.id === id)?.name
    if (!name) return
    setIncreases((current) => [
      ...current.filter((i) => i.key !== who),
      { key: who, kind, id, name, percent },
    ])
    setWho('')
  }

  const simulation = useMemo(() => {
    if (!data || increases.length === 0) return null
    const byItem = new Map<string, number>()
    for (const inc of increases) {
      const ids =
        inc.kind === 'item'
          ? [inc.id]
          : data.items.filter((i) => i.supplierId === inc.id).map((i) => i.id)
      // Si un insumo entra dos veces (por su proveedor y por él mismo), manda el suyo.
      for (const id of ids)
        if (inc.kind === 'item' || !byItem.has(id)) byItem.set(id, inc.percent / 100)
    }
    return simulateIncrease({
      catalog: { items: data.items, costs: data.costs, recipes: data.recipes },
      recipes: data.recipes,
      menu: data.menu,
      products: data.products,
      sales: data.sales,
      increases: byItem,
      targetCostPct,
    })
  }, [data, increases, targetCostPct])

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full gap-0 sm:max-w-xl">
        <SheetHeader className="border-b border-border/60">
          <SheetTitle className="font-display text-xl">¿Y si aumenta…?</SheetTitle>
          <SheetDescription>
            Probá un aumento antes de que llegue. No guarda ni cambia ningún precio.
          </SheetDescription>
        </SheetHeader>
        <div className="flex-1 space-y-5 overflow-y-auto px-4 py-4">
          {error ? <Notice tone="danger">{error}</Notice> : null}
          {!data && !error ? (
            <p className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" aria-hidden />
              Trayendo las fichas…
            </p>
          ) : null}
          {data ? (
            <>
              <div className="space-y-2">
                <Eyebrow>Quién aumenta y cuánto</Eyebrow>
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={who}
                    onChange={(event) => setWho(event.target.value)}
                    aria-label="Proveedor o insumo que aumenta"
                    className={cn(
                      CELL_INPUT,
                      'h-10 min-w-0 flex-1 basis-56 cursor-pointer pointer-coarse:h-11',
                    )}
                  >
                    <option value="">Elegí un proveedor o un insumo…</option>
                    <optgroup label="Todo lo de un proveedor">
                      {choices.suppliers.map((s) => (
                        <option key={s.id} value={`supplier:${s.id}`}>
                          {s.name} ({s.count})
                        </option>
                      ))}
                    </optgroup>
                    <optgroup label="Un insumo">
                      {choices.items.map((i) => (
                        <option key={i.id} value={`item:${i.id}`}>
                          {i.name}
                        </option>
                      ))}
                    </optgroup>
                  </select>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={percentText}
                    onChange={(event) => setPercentText(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault()
                        add()
                      }
                    }}
                    aria-label="Porcentaje de aumento"
                    className={cn(CELL_INPUT, 'h-10 w-20 text-right pointer-coarse:h-11')}
                  />
                  <span className="text-sm text-muted-foreground">%</span>
                  <button
                    type="button"
                    onClick={add}
                    disabled={!who || percent === null || percent === 0}
                    className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-primary px-3.5 text-sm font-medium text-primary-foreground shadow-xs outline-none transition-colors hover:bg-primary/90 focus-visible:ring-[3px] focus-visible:ring-ring/40 disabled:opacity-50 pointer-coarse:h-11"
                  >
                    <Plus className="size-4" aria-hidden />
                    Sumar
                  </button>
                </div>
                {increases.length > 0 ? (
                  <ul className="flex flex-wrap gap-1.5 pt-1">
                    {increases.map((inc) => (
                      <li key={inc.key}>
                        <button
                          type="button"
                          onClick={() =>
                            setIncreases((current) => current.filter((i) => i.key !== inc.key))
                          }
                          className="inline-flex h-8 items-center gap-1.5 rounded-full bg-primary px-3 text-sm font-medium text-primary-foreground outline-none hover:bg-primary/90 focus-visible:ring-[3px] focus-visible:ring-ring/40 pointer-coarse:h-10"
                          aria-label={`Quitar ${inc.name} ${inc.percent} %`}
                        >
                          {inc.name} {inc.percent > 0 ? '+' : '−'}
                          {Math.abs(inc.percent).toLocaleString('es-AR')} %
                          <X className="size-3.5" aria-hidden />
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>

              {simulation === null ? (
                <p className="rounded-xl border border-dashed border-border/80 px-4 py-8 text-center text-sm text-muted-foreground text-pretty">
                  Elegí quién aumenta y cuánto: abajo aparecen los platos que se encarecen y a
                  cuánto habría que venderlos.
                </p>
              ) : simulation.products.length === 0 ? (
                <p className="rounded-xl border border-dashed border-border/80 px-4 py-8 text-center text-sm text-muted-foreground text-pretty">
                  Ese aumento no toca ningún producto de la carta que tenga ficha.
                </p>
              ) : (
                <>
                  <div className="rounded-2xl bg-secondary/60 px-4 py-3.5">
                    <p className="text-pretty">
                      {simulation.costPctBefore !== null && simulation.costPctAfter !== null ? (
                        <>
                          La mercadería pasa del{' '}
                          <span className="font-semibold">
                            {formatPct(simulation.costPctBefore, 1)}
                          </span>{' '}
                          al{' '}
                          <span className="font-semibold">
                            {formatPct(simulation.costPctAfter, 1)}
                          </span>{' '}
                          de la venta.{' '}
                        </>
                      ) : null}
                      Si no tocás ningún precio, en {days} días como los últimos{' '}
                      {simulation.lostCents >= 0 ? 'dejás de ganar' : 'ganás de más'}{' '}
                      <span className="font-display text-xl font-semibold tabular-nums">
                        {formatCost(Math.abs(simulation.lostCents))}
                      </span>
                      .
                    </p>
                  </div>
                  <div className="space-y-2">
                    <Eyebrow>
                      {simulation.products.length === 1
                        ? 'El plato que cambia'
                        : `Los ${simulation.products.length} platos que cambian`}
                    </Eyebrow>
                    <ul className="divide-y divide-border/60 rounded-xl border bg-card">
                      {simulation.products.map((p) => {
                        const keep = p.keepMarginPriceCents
                        const raise = keep !== null && keep > p.row.priceCents
                        return (
                          <li key={p.row.menuItemId} className="space-y-1 px-3.5 py-2.5">
                            <div className="flex items-baseline justify-between gap-3">
                              <p className="min-w-0 truncate font-medium">{p.row.name}</p>
                              <p className="shrink-0 text-sm tabular-nums text-muted-foreground">
                                {formatCost(p.row.costCents)} →{' '}
                                <span className="font-semibold text-foreground">
                                  {formatCost(p.newCostCents)}
                                </span>
                              </p>
                            </div>
                            <div className="flex items-baseline justify-between gap-3 text-xs text-muted-foreground">
                              <p className="tabular-nums">
                                Mercadería {formatPct(p.row.costPct)} → {formatPct(p.newCostPct)} ·
                                hoy a {formatCentsShort(p.row.priceCents)}
                              </p>
                              <p
                                className={cn(
                                  'shrink-0 tabular-nums',
                                  raise ? 'font-semibold text-foreground' : '',
                                )}
                              >
                                {raise
                                  ? `Para no perder: ${formatCentsShort(keep)}`
                                  : 'Aguanta el precio'}
                              </p>
                            </div>
                          </li>
                        )
                      })}
                    </ul>
                    <p className="text-xs text-muted-foreground text-pretty">
                      «Para no perder» es el precio que deja el mismo porcentaje de mercadería que
                      hoy, redondeado para arriba a los $ 100.
                    </p>
                  </div>
                </>
              )}
            </>
          ) : null}
        </div>
      </SheetContent>
    </Sheet>
  )
}
