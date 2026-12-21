'use client'

import { Check, History, Loader2, Percent, Search, SlidersHorizontal } from 'lucide-react'
import Link from 'next/link'
import { useMemo, useRef, useState, useTransition } from 'react'
import { toast } from 'sonner'
import { MoneyInput } from '@/components/administracion/money-input'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { type PriceSaveSummary, raisePrices, saveItemCosts } from '@/lib/costs/actions'
import { baseCents } from '@/lib/costs/engine'
import { formatChange, formatCost, formatPricedOn, formatUnitCost } from '@/lib/costs/format'
import type { ItemCostRowInput } from '@/lib/costs/schemas'
import { labelKey } from '@/lib/costs/suggest'
import type { PriceChange, Unit } from '@/lib/costs/types'
import { baseOf, presentationText } from '@/lib/costs/units'
import type { PriceRow } from '@/lib/costs/view'
import { cn } from '@/lib/utils'
import { Pill, PillCount } from '../../purchasing/catalog/form-bits'
import { Eyebrow, QtyInput, UnitSelect } from '../shared'
import { HistorySheet } from './history-sheet'

type Filter = 'used' | 'all' | 'missing' | 'review' | 'stale'

/** Lo que se puede cambiar de un renglón. */
type Values = {
  priceCents: number | null
  packQty: number
  contentQty: number
  contentUnit: Unit
  yieldPct: number
  gPerU: number | null
  mlPerU: number | null
  kgPerL: number | null
}

function valuesOf(row: PriceRow): Values {
  return {
    priceCents: row.cost?.priceCents ?? null,
    packQty: row.presentation.packQty,
    contentQty: row.presentation.contentQty,
    contentUnit: row.presentation.contentUnit,
    yieldPct: row.cost?.yieldPct ?? 100,
    gPerU: row.cost?.equiv.gPerU ?? null,
    mlPerU: row.cost?.equiv.mlPerU ?? null,
    kgPerL: row.cost?.equiv.kgPerL ?? null,
  }
}

function sameValues(a: Values, b: Values): boolean {
  return (
    a.priceCents === b.priceCents &&
    a.packQty === b.packQty &&
    a.contentQty === b.contentQty &&
    a.contentUnit === b.contentUnit &&
    a.yieldPct === b.yieldPct &&
    a.gPerU === b.gPerU &&
    a.mlPerU === b.mlPerU &&
    a.kgPerL === b.kgPerL
  )
}

function baseOfValues(itemId: string, v: Values): number | null {
  return baseCents({
    itemId,
    priceCents: v.priceCents,
    packQty: v.packQty,
    contentQty: v.contentQty,
    contentUnit: v.contentUnit,
    yieldPct: v.yieldPct,
    equiv: { gPerU: v.gPerU, mlPerU: v.mlPerU, kgPerL: v.kgPerL },
    pricedOn: '',
    needsReview: false,
    source: 'manual',
    note: null,
  })
}

function toInput(itemId: string, v: Values): ItemCostRowInput {
  return { itemId, ...v }
}

function impactText(summary: PriceSaveSummary): string | null {
  if (summary.dishes === 0) return null
  const top = summary.top[0]
  const lead = `Cambia el costo de ${summary.dishes === 1 ? '1 plato' : `${summary.dishes} platos`}`
  if (!top) return `${lead}.`
  return `${lead}. ${top.name}: ${formatCost(top.old)} → ${formatCost(top.new)}.`
}

/**
 * La planilla de precios: un insumo por renglón, juntados por proveedor (como llega la lista de precios). Se escribe
 * lo que se paga por la presentación y al lado sale el costo por kilo, litro o unidad. Cada renglón se guarda solo al
 * salir del campo o con Enter, que además baja al siguiente.
 */
export function PricesSheet({
  slug,
  rows,
  today,
  history,
}: {
  slug: string
  rows: ReadonlyArray<PriceRow>
  today: string
  history: ReadonlyArray<PriceChange>
}) {
  const anyUsed = rows.some((r) => r.uses > 0)
  const [filter, setFilter] = useState<Filter>(anyUsed ? 'used' : 'all')
  const [query, setQuery] = useState('')
  const [edits, setEdits] = useState<ReadonlyMap<string, Values>>(new Map())
  const [saving, setSaving] = useState<ReadonlySet<string>>(new Set())
  const [historyOpen, setHistoryOpen] = useState(false)
  const [, startTransition] = useTransition()
  const priceRefs = useRef(new Map<string, HTMLInputElement>())

  const counts = useMemo(
    () => ({
      used: rows.filter((r) => r.uses > 0).length,
      all: rows.length,
      missing: rows.filter((r) => r.status === 'missing' && r.uses > 0).length,
      review: rows.filter((r) => r.status === 'review').length,
      stale: rows.filter((r) => r.status === 'stale').length,
    }),
    [rows],
  )

  const groups = useMemo(() => {
    const q = labelKey(query)
    const visible = rows.filter((row) => {
      if (filter === 'used' && row.uses === 0) return false
      if (filter === 'missing' && !(row.status === 'missing' && row.uses > 0)) return false
      if (filter === 'review' && row.status !== 'review') return false
      if (filter === 'stale' && row.status !== 'stale') return false
      if (q === '') return true
      return labelKey(
        `${row.item.name} ${row.item.supplierName ?? ''} ${row.item.code ?? ''}`,
      ).includes(q)
    })
    const map = new Map<string, { name: string; rows: PriceRow[] }>()
    for (const row of visible) {
      const key = row.item.supplierId ?? ''
      const group = map.get(key) ?? { name: row.item.supplierName ?? 'Sin proveedor', rows: [] }
      group.rows.push(row)
      map.set(key, group)
    }
    return [...map.entries()]
      .map(([key, group]) => ({
        key,
        name: group.name,
        rows: group.rows.sort((a, b) => a.item.name.localeCompare(b.item.name, 'es')),
      }))
      .sort((a, b) => (a.key === '' ? 1 : b.key === '' ? -1 : a.name.localeCompare(b.name, 'es')))
  }, [rows, filter, query])
  const order = useMemo(() => groups.flatMap((g) => g.rows.map((r) => r.item.id)), [groups])

  const setEdit = (itemId: string, values: Values | null) =>
    setEdits((current) => {
      const next = new Map(current)
      if (values === null) next.delete(itemId)
      else next.set(itemId, values)
      return next
    })

  const markSaving = (ids: string[], on: boolean) =>
    setSaving((current) => {
      const next = new Set(current)
      for (const id of ids) {
        if (on) next.add(id)
        else next.delete(id)
      }
      return next
    })

  /** Guarda uno o varios renglones. Con `previous`, el aviso ofrece deshacer. */
  const commit = (
    entries: Array<{ row: PriceRow; values: Values }>,
    options: { undo?: boolean; label?: string } = {},
  ) => {
    const ids = entries.map((e) => e.row.item.id)
    if (entries.some((e) => e.values.priceCents === null && e.row.cost === null)) {
      // Sin precio y sin nada guardado antes: no hay nada que guardar.
      for (const id of ids) setEdit(id, null)
      return
    }
    markSaving(ids, true)
    startTransition(async () => {
      const result = await saveItemCosts({
        slug,
        rows: entries.map((e) => toInput(e.row.item.id, e.values)),
      })
      markSaving(ids, false)
      if (!result.ok) {
        toast.error(result.message)
        return
      }
      for (const id of ids) setEdit(id, null)
      const first = entries[0]
      const title =
        options.label ??
        (entries.length === 1 && first
          ? priceChangeTitle(first.row, first.values)
          : `${entries.length} precios guardados.`)
      const undoable =
        options.undo !== false &&
        entries.every((e) => e.row.cost !== null && e.row.cost.priceCents !== null)
      toast.success(title, {
        description: impactText(result.summary) ?? undefined,
        action: undoable
          ? {
              label: 'Deshacer',
              onClick: () =>
                commit(
                  entries.map((e) => ({ row: e.row, values: valuesOf(e.row) })),
                  { undo: false, label: 'Volvió al precio anterior.' },
                ),
            }
          : undefined,
      })
    })
  }

  const focusNext = (itemId: string) => {
    const index = order.indexOf(itemId)
    const next = order[index + 1]
    if (next) priceRefs.current.get(next)?.focus()
  }

  if (rows.length === 0) {
    return (
      <EmptyState
        icon={SlidersHorizontal}
        title="Todavía no hay insumos"
        description="Los insumos se cargan en Compras. Apenas haya, acá se les pone el precio de compra."
        action={
          <Button asChild className="h-11 md:h-9">
            <Link href={`/${slug}/compras/insumos`}>Ir a Compras › Insumos</Link>
          </Button>
        }
      />
    )
  }

  const pills: Array<[Filter, string, number]> = [
    ['used', 'Los que usan las fichas', counts.used],
    ['missing', 'Sin precio', counts.missing],
    ['review', 'A confirmar', counts.review],
    ['stale', 'Viejos', counts.stale],
    ['all', 'Todos', counts.all],
  ]

  return (
    <div className="space-y-4">
      <div className="sticky top-14 z-10 -mx-4 flex flex-col gap-3 border-b border-border/60 bg-background/90 px-4 py-3 backdrop-blur-md supports-[backdrop-filter]:bg-background/75 sm:-mx-6 sm:px-6 lg:-mx-8 lg:flex-row lg:items-center lg:px-8">
        <div className="relative lg:w-64">
          <Search
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden
          />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Buscar un insumo o un proveedor…"
            aria-label="Buscar un insumo o un proveedor"
            className="h-11 pl-9 md:h-9"
          />
        </div>
        <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-0.5 [scrollbar-width:none] lg:mx-0 lg:flex-1 lg:px-0">
          {pills
            .filter(([key, , count]) => key === 'all' || key === 'used' || count > 0)
            .map(([key, label, count]) => (
              <Pill key={key} pressed={filter === key} onClick={() => setFilter(key)}>
                {label}
                <PillCount value={count} pressed={filter === key} />
              </Pill>
            ))}
        </div>
        <Button
          type="button"
          variant="outline"
          className="h-11 gap-2 md:h-9"
          onClick={() => setHistoryOpen(true)}
        >
          <History className="size-4" aria-hidden />
          Historial
        </Button>
      </div>

      {groups.length === 0 ? (
        <p className="py-10 text-center text-sm text-muted-foreground">
          {filter === 'missing'
            ? 'Todos los insumos que usan las fichas tienen precio.'
            : 'No hay insumos con eso.'}
        </p>
      ) : (
        groups.map((group) => {
          const priced = group.rows.filter((r) => r.cost !== null && r.cost.priceCents !== null)
          const toConfirm = group.rows.filter((r) => r.status === 'review' || r.status === 'stale')
          return (
            <section key={group.key} aria-label={group.name} className="space-y-2">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-1">
                <h2 className="font-display text-lg font-semibold tracking-tight">{group.name}</h2>
                <span className="text-xs text-muted-foreground tabular-nums">
                  {group.rows.length} {group.rows.length === 1 ? 'insumo' : 'insumos'}
                </span>
                <div className="ml-auto flex items-center gap-1.5">
                  {toConfirm.length > 1 ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-9 gap-1.5 text-muted-foreground"
                      onClick={() =>
                        commit(
                          toConfirm.map((row) => ({
                            row,
                            values: edits.get(row.item.id) ?? valuesOf(row),
                          })),
                          {
                            undo: false,
                            label: `${toConfirm.length} precios de ${group.name} confirmados al día de hoy.`,
                          },
                        )
                      }
                    >
                      <Check className="size-4" aria-hidden />
                      Siguen igual los {toConfirm.length}
                    </Button>
                  ) : null}
                  {priced.length > 0 ? (
                    <RaiseButton
                      supplier={group.name}
                      count={priced.length}
                      onRaise={async (percent) => {
                        const result = await raisePrices({
                          slug,
                          itemIds: priced.map((r) => r.item.id),
                          percent,
                        })
                        if (!result.ok) {
                          toast.error(result.message)
                          return false
                        }
                        toast.success(
                          `${priced.length} precios de ${group.name}: ${formatChange(percent / 100)}.`,
                          { description: impactText(result.summary) ?? undefined },
                        )
                        return true
                      }}
                    />
                  ) : null}
                </div>
              </div>
              <div className="card-hairline overflow-hidden rounded-2xl border bg-card shadow-xs">
                <div className="hidden grid-cols-[minmax(0,1.5fr)_9rem_9.5rem_9rem_8.5rem] items-center gap-3 border-b border-border/70 bg-secondary/40 px-4 py-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-muted-foreground md:grid">
                  <span>Insumo</span>
                  <span>Lo comprás de a</span>
                  <span className="text-right">Pagás</span>
                  <span className="text-right">Te sale</span>
                  <span className="text-right">El precio es de</span>
                </div>
                <ul className="divide-y divide-border/60">
                  {group.rows.map((row) => (
                    <PriceLine
                      key={row.item.id}
                      row={row}
                      today={today}
                      values={edits.get(row.item.id) ?? valuesOf(row)}
                      dirty={
                        edits.has(row.item.id) &&
                        !sameValues(edits.get(row.item.id) ?? valuesOf(row), valuesOf(row))
                      }
                      saving={saving.has(row.item.id)}
                      registerPrice={(node) => {
                        if (node) priceRefs.current.set(row.item.id, node)
                        else priceRefs.current.delete(row.item.id)
                      }}
                      onEdit={(values) => setEdit(row.item.id, values)}
                      onCommit={(values) => commit([{ row, values }])}
                      onConfirm={() =>
                        commit([{ row, values: valuesOf(row) }], {
                          undo: false,
                          label: `${row.item.name}: sigue igual, confirmado hoy.`,
                        })
                      }
                      onEnter={() => focusNext(row.item.id)}
                    />
                  ))}
                </ul>
              </div>
            </section>
          )
        })
      )}

      <HistorySheet open={historyOpen} onOpenChange={setHistoryOpen} history={history} />
    </div>
  )
}

function priceChangeTitle(row: PriceRow, values: Values): string {
  const before = row.baseCents
  const after = baseOfValues(row.item.id, values)
  const base = baseOf(values.contentUnit)
  if (after === null) return `${row.item.name}: quedó sin precio.`
  if (before === null) return `${row.item.name}: ${formatUnitCost(after, base)}.`
  if (Math.abs(after - before) < 0.5) return `${row.item.name}: guardado.`
  return `${row.item.name}: ${formatUnitCost(before, row.base)} → ${formatUnitCost(after, base)} (${formatChange((after - before) / before)}).`
}

function PriceLine({
  row,
  today,
  values,
  dirty,
  saving,
  registerPrice,
  onEdit,
  onCommit,
  onConfirm,
  onEnter,
}: {
  row: PriceRow
  today: string
  values: Values
  dirty: boolean
  saving: boolean
  registerPrice: (node: HTMLInputElement | null) => void
  onEdit: (values: Values) => void
  onCommit: (values: Values) => void
  onConfirm: () => void
  onEnter: () => void
}) {
  const base = baseOf(values.contentUnit)
  const unitCost = baseOfValues(row.item.id, values)
  const change =
    row.baseCents !== null && unitCost !== null && dirty
      ? (unitCost - row.baseCents) / row.baseCents
      : null
  const needsConfirm = row.status === 'review' || row.status === 'stale'

  return (
    <li className="grid grid-cols-[minmax(0,1fr)_8.5rem] items-center gap-x-3 gap-y-2 px-4 py-3 md:grid-cols-[minmax(0,1.5fr)_9rem_9.5rem_9rem_8.5rem] md:py-2">
      <div className="min-w-0">
        {/* Hasta dos renglones: en la barra el nombre se distingue al final («… lata 473 ml», «… Cabernet Sauvignon»). */}
        <p className="line-clamp-2 font-medium leading-snug" title={row.item.name}>
          {row.item.name}
        </p>
        <p className="truncate text-xs text-muted-foreground">
          {row.uses > 0
            ? `En ${row.uses} ${row.uses === 1 ? 'ficha' : 'fichas'}`
            : 'Ninguna ficha lo usa todavía'}
          {values.yieldPct < 100
            ? ` · se aprovecha el ${values.yieldPct.toLocaleString('es-AR')} %`
            : ''}
        </p>
      </div>

      <div className="order-3 col-span-2 md:order-none md:col-span-1">
        <PresentationButton
          name={row.item.name}
          hint={row.item.packLabel}
          values={values}
          onDone={(next) => {
            if (sameValues(next, values)) return
            onEdit(next)
            // Con precio, el cambio de presentación mueve el costo: se guarda ya. Sin precio, espera al precio.
            if (next.priceCents !== null || row.cost !== null) onCommit(next)
          }}
        />
      </div>

      <div className="relative">
        <MoneyInput
          value={values.priceCents}
          onValueChange={(cents) => onEdit({ ...values, priceCents: cents })}
          onBlur={() => {
            if (dirty) onCommit(values)
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              event.currentTarget.blur()
              onEnter()
            }
          }}
          inputRef={registerPrice}
          size="sm"
          align="end"
          decimals="auto"
          placeholder="Sin precio"
          aria-label={`Lo que pagás por ${presentationText(values.packQty, values.contentQty, values.contentUnit)} de ${row.item.name}`}
          className={cn(
            row.status === 'missing' && row.uses > 0 && values.priceCents === null
              ? 'border-warning'
              : '',
          )}
        />
        {saving ? (
          <Loader2
            className="absolute top-1/2 -left-5 size-4 -translate-y-1/2 animate-spin text-muted-foreground"
            aria-label="Guardando"
          />
        ) : null}
      </div>

      <div className="order-4 text-sm md:order-none md:text-right">
        <p
          className={cn(
            'font-semibold tabular-nums',
            unitCost === null ? 'text-muted-foreground' : '',
          )}
        >
          {formatUnitCost(unitCost, base)}
        </p>
        {change !== null && Math.abs(change) >= 0.0005 ? (
          <p
            className={cn(
              'text-xs font-medium tabular-nums',
              change > 0 ? 'text-destructive' : 'text-success',
            )}
          >
            {formatChange(change)}
          </p>
        ) : null}
      </div>

      <div className="order-5 flex items-center justify-end gap-1.5 text-right md:order-none">
        {row.cost && row.cost.priceCents !== null ? (
          <>
            <span
              className={cn(
                'text-xs tabular-nums',
                needsConfirm ? 'font-medium text-warning-text' : 'text-muted-foreground',
              )}
            >
              {row.cost.pricedOn === today ? 'hoy' : formatPricedOn(row.cost.pricedOn, today)}
              {row.status === 'review' ? ' · a confirmar' : ''}
            </span>
            {needsConfirm ? (
              <button
                type="button"
                disabled={saving || dirty}
                onClick={onConfirm}
                title="Sigue igual: confirmarlo con la fecha de hoy"
                aria-label={`${row.item.name} sigue igual: confirmarlo con la fecha de hoy`}
                className="flex size-8 shrink-0 items-center justify-center rounded-md border border-warning/60 text-warning-text outline-none transition-colors hover:bg-warning/12 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 pointer-coarse:size-10"
              >
                <Check className="size-4" aria-hidden />
              </button>
            ) : null}
          </>
        ) : (
          <span className="text-xs text-muted-foreground">—</span>
        )}
      </div>
    </li>
  )
}

/** «5 kg», «6 × 1,5 L»: de a cuánto se compra. Se cambia poco, así que vive en un globito. */
function PresentationButton({
  name,
  hint,
  values,
  onDone,
}: {
  name: string
  hint: string | null
  values: Values
  onDone: (values: Values) => void
}) {
  const [open, setOpen] = useState(false)
  const [local, setLocal] = useState(values)
  const valid =
    local.packQty > 0 && local.contentQty > 0 && local.yieldPct > 0 && local.yieldPct <= 100
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) setLocal(values)
        else if (valid) onDone(local)
        setOpen(next)
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`De a cuánto se compra ${name}: ${presentationText(values.packQty, values.contentQty, values.contentUnit)}`}
          className="inline-flex h-9 max-w-full items-center rounded-lg border border-transparent px-2 text-sm tabular-nums outline-none transition-colors hover:border-input hover:bg-background focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40 pointer-coarse:h-11"
        >
          <span className="truncate">
            {presentationText(values.packQty, values.contentQty, values.contentUnit)}
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 space-y-4">
        <div className="space-y-1">
          <p className="text-sm font-semibold">De a cuánto comprás {name}</p>
          {hint ? (
            <p className="text-xs text-muted-foreground">En Compras figura «{hint}».</p>
          ) : null}
        </div>
        <div className="flex items-end gap-2">
          <div className="w-16 space-y-1">
            <Eyebrow>Envases</Eyebrow>
            <QtyInput
              value={local.packQty}
              onValue={(packQty) => setLocal({ ...local, packQty: packQty ?? 0 })}
              aria-label="Cuántos envases trae la compra"
            />
          </div>
          <span className="pb-2 text-muted-foreground">×</span>
          <div className="flex-1 space-y-1">
            <Eyebrow>Cada uno trae</Eyebrow>
            <QtyInput
              value={local.contentQty}
              onValue={(contentQty) => setLocal({ ...local, contentQty: contentQty ?? 0 })}
              aria-label="Cuánto trae cada envase"
            />
          </div>
          <div className="w-16 space-y-1">
            <Eyebrow>Medida</Eyebrow>
            <UnitSelect
              value={local.contentUnit}
              onValue={(unit) => setLocal({ ...local, contentUnit: unit ?? local.contentUnit })}
              aria-label="Unidad del contenido"
            />
          </div>
        </div>
        <div className="block space-y-1">
          <Eyebrow>Cuánto se aprovecha (%)</Eyebrow>
          <QtyInput
            value={local.yieldPct}
            onValue={(yieldPct) => setLocal({ ...local, yieldPct: yieldPct ?? 0 })}
            aria-label="Qué porcentaje se aprovecha después de limpiar"
            className="w-24"
            invalid={local.yieldPct <= 0 || local.yieldPct > 100}
          />
          <span className="block text-xs text-muted-foreground text-pretty">
            100 si no se tira nada. Si de 5 kg de papa quedan 4,5 limpios, 90: el kilo que usás sale
            más caro.
          </span>
        </div>
        <div className="space-y-2 border-t border-border/60 pt-3">
          <Eyebrow>Equivalencias (solo si una ficha lo usa en otra medida)</Eyebrow>
          <EquivRow
            label="1 unidad pesa"
            unit="g"
            value={local.gPerU}
            onValue={(gPerU) => setLocal({ ...local, gPerU })}
          />
          <EquivRow
            label="1 unidad trae"
            unit="ml"
            value={local.mlPerU}
            onValue={(mlPerU) => setLocal({ ...local, mlPerU })}
          />
          <EquivRow
            label="1 litro pesa"
            unit="kg"
            value={local.kgPerL}
            onValue={(kgPerL) => setLocal({ ...local, kgPerL })}
          />
        </div>
        <div className="flex justify-end">
          <Button
            type="button"
            size="sm"
            className="h-9"
            disabled={!valid}
            onClick={() => {
              onDone(local)
              setOpen(false)
            }}
          >
            Listo
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}

function EquivRow({
  label,
  unit,
  value,
  onValue,
}: {
  label: string
  unit: string
  value: number | null
  onValue: (value: number | null) => void
}) {
  return (
    <div className="flex items-center gap-2 text-sm">
      <span className="w-28 text-muted-foreground">{label}</span>
      <QtyInput
        value={value}
        onValue={(v) => onValue(v !== null && v > 0 ? v : null)}
        aria-label={`${label} (${unit})`}
        className="h-8 w-24 pointer-coarse:h-10"
      />
      <span className="text-muted-foreground">{unit}</span>
    </div>
  )
}

/** «Me aumentó un 8 %»: el mismo porcentaje a todos los precios del proveedor. */
function RaiseButton({
  supplier,
  count,
  onRaise,
}: {
  supplier: string
  count: number
  onRaise: (percent: number) => Promise<boolean>
}) {
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [pending, startTransition] = useTransition()
  // «8», «8,5», «-3»: lo que se escribe se lee recién al aplicar.
  const parsed = /^-?\d+([.,]\d+)?$/.test(text.trim())
    ? Number(text.trim().replace(',', '.'))
    : null
  const percent = parsed !== null && Number.isFinite(parsed) && parsed !== 0 ? parsed : null
  const apply = () => {
    if (percent === null) return
    startTransition(async () => {
      if (await onRaise(percent)) {
        setOpen(false)
        setText('')
      }
    })
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-9 gap-1.5 text-muted-foreground"
        >
          <Percent className="size-4" aria-hidden />
          Aumentó todo
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 space-y-3">
        <p className="text-sm font-semibold text-pretty">¿Cuánto aumentó {supplier}?</p>
        <p className="text-xs text-muted-foreground text-pretty">
          Se aplica a {count === 1 ? 'su precio cargado' : `sus ${count} precios cargados`} y quedan
          con la fecha de hoy. Para una baja, poné el número en negativo.
        </p>
        <div className="flex items-center gap-2">
          <input
            type="text"
            inputMode="decimal"
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                apply()
              }
            }}
            aria-label={`Porcentaje de aumento de ${supplier}`}
            placeholder="8"
            className="h-9 w-20 rounded-lg border border-input bg-background px-2.5 text-right text-base tabular-nums outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40 pointer-coarse:h-11 md:text-sm"
          />
          <span className="text-sm text-muted-foreground">%</span>
          <Button
            type="button"
            size="sm"
            className="ml-auto h-9 gap-1.5"
            disabled={pending || percent === null}
            onClick={apply}
          >
            {pending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
            Aplicar
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}
