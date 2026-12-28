'use client'

import { ArrowDown, ArrowUp, Copy, Loader2, Plus, Zap } from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useMemo, useState, useTransition } from 'react'
import { toast } from 'sonner'
import { saveResaleRecipe } from '@/lib/costs/actions'
import { formatCost, formatPct } from '@/lib/costs/format'
import type { ProfitRow } from '@/lib/costs/profit'
import { costRoutes } from '@/lib/costs/routes'
import { cn } from '@/lib/utils'
import { CostBar } from '../shared'

type SortKey = 'name' | 'units' | 'revenue' | 'cost' | 'profit' | 'margin'

/**
 * El atajo para un producto que todavía no tiene costo: si se parece a una ficha que ya está (la «Triple» de una
 * «Doble»), se copia y se ajusta; si es un insumo tal cual (una gaseosa), se arma de un toque.
 */
export type ProductHint =
  | { kind: 'copy'; recipeId: string; name: string }
  | { kind: 'resale'; itemId: string; name: string }

function sortValue(row: ProfitRow, key: SortKey): number | string | null {
  if (key === 'name') return row.name
  if (key === 'units') return row.units
  if (key === 'revenue') return row.revenueCents
  if (key === 'cost') return row.costTotalCents
  if (key === 'profit') return row.contributionCents
  return row.costPct === null ? null : 1 - row.costPct
}

const GRID = 'md:grid-cols-[1.75rem_minmax(0,1.6fr)_4.5rem_6.5rem_6.5rem_6.5rem_minmax(7.5rem,1fr)]'

/** Cuántos renglones se ven antes de «Ver todos». */
const SHOWN = 12

/**
 * Producto por producto, como «Lo que más salió» de «En vivo» pero con las tres cosas: lo que vendió, lo que costó
 * hacerlo y lo que dejó. Se ordena tocando el título de la columna; tocar un renglón abre su ficha (o la arma, si el
 * producto todavía no tiene).
 */
export function ProfitProducts({
  slug,
  rows,
  targetCostPct,
  hints,
}: {
  slug: string
  rows: ReadonlyArray<ProfitRow>
  targetCostPct: number
  hints: ReadonlyMap<string, ProductHint>
}) {
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'units', dir: -1 })
  const [all, setAll] = useState(false)

  const sorted = useMemo(
    () =>
      [...rows].sort((a, b) => {
        const va = sortValue(a, sort.key)
        const vb = sortValue(b, sort.key)
        // Lo que no tiene dato va siempre al final.
        if (va === null && vb === null) return b.revenueCents - a.revenueCents
        if (va === null) return 1
        if (vb === null) return -1
        if (typeof va === 'string' || typeof vb === 'string')
          return String(va).localeCompare(String(vb), 'es') * sort.dir
        return (va - vb) * sort.dir || b.revenueCents - a.revenueCents
      }),
    [rows, sort],
  )
  const shown = all ? sorted : sorted.slice(0, SHOWN)

  const header = (
    key: SortKey,
    label: string,
    align: 'left' | 'right' = 'right',
    title?: string,
  ) => (
    <button
      type="button"
      title={title}
      onClick={() =>
        setSort((current) => ({
          key,
          dir: current.key === key ? (current.dir === 1 ? -1 : 1) : key === 'name' ? 1 : -1,
        }))
      }
      className={cn(
        'inline-flex items-center gap-1 rounded-sm uppercase outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring',
        align === 'right' ? 'flex-row-reverse justify-self-end text-right' : 'justify-self-start',
        sort.key === key ? 'text-foreground' : '',
      )}
    >
      {label}
      {sort.key === key ? (
        sort.dir === 1 ? (
          <ArrowUp className="size-3" aria-hidden />
        ) : (
          <ArrowDown className="size-3" aria-hidden />
        )
      ) : null}
    </button>
  )

  if (rows.length === 0) {
    return (
      <p className="py-8 text-center text-sm text-muted-foreground">No hay productos con eso.</p>
    )
  }

  return (
    <div>
      <div
        className={cn(
          'hidden items-center gap-3 border-b border-border/70 px-2 pb-2 text-[11px] font-semibold tracking-[0.12em] text-muted-foreground md:grid',
          GRID,
        )}
      >
        <span aria-hidden />
        {header('name', 'Producto', 'left')}
        {header('units', 'Vendidos')}
        {header(
          'revenue',
          'Vendió',
          'right',
          'Lo que se pidió de este producto, a precio de carta',
        )}
        {header('cost', 'Costó', 'right', 'La mercadería de todas las unidades vendidas')}
        {header('profit', 'Ganancia', 'right', 'Lo que vendió menos lo que costó')}
        {header(
          'margin',
          'Margen',
          'left',
          'Qué parte de lo vendido quedó. En la barra, lo pintado es la mercadería y la rayita, tu techo.',
        )}
      </div>
      <ol className="-mx-2 divide-y divide-border/50 md:mx-0">
        {shown.map((row, index) => (
          <li key={row.menuItemId}>
            <Row
              slug={slug}
              row={row}
              rank={index + 1}
              targetCostPct={targetCostPct}
              hint={row.recipeId ? undefined : hints.get(row.menuItemId)}
            />
          </li>
        ))}
      </ol>
      {sorted.length > SHOWN ? (
        <button
          type="button"
          onClick={() => setAll((value) => !value)}
          className="mt-3 rounded-md text-sm font-medium underline underline-offset-4 outline-none hover:no-underline focus-visible:ring-2 focus-visible:ring-ring"
        >
          {all ? 'Ver menos' : `Ver los ${sorted.length}`}
        </button>
      ) : null}
    </div>
  )
}

const ACTION =
  'relative z-10 inline-flex max-w-full items-center gap-1 rounded-md text-sm font-medium text-primary outline-none hover:underline hover:underline-offset-4 focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11'

function Row({
  slug,
  row,
  rank,
  targetCostPct,
  hint,
}: {
  slug: string
  row: ProfitRow
  rank: number
  targetCostPct: number
  hint: ProductHint | undefined
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const hasCost = row.costTotalCents !== null
  const over = row.costPct !== null && row.costPct * 100 > targetCostPct + 1e-9
  const margin = row.costPct === null ? null : 1 - row.costPct
  const kind = row.posOnly ? 'event' : 'dish'
  const href = row.recipeId
    ? costRoutes.recipe(slug, row.recipeId)
    : costRoutes.newRecipe(slug, kind, row.menuItemId)
  const units = row.units.toLocaleString('es-AR', { maximumFractionDigits: 0 })
  const approx = hasCost && !row.complete ? '≥ ' : ''

  const resale = (itemId: string, itemName: string) =>
    startTransition(async () => {
      const result = await saveResaleRecipe({ slug, menuItemId: row.menuItemId, itemId })
      if (!result.ok) {
        toast.error(result.message)
        return
      }
      toast.success(`${row.name} quedó unido a ${itemName}.`)
      router.refresh()
    })

  // Lo que se le ofrece a un producto sin costo: el atajo, si hay uno claro, o armar la ficha.
  const action = hasCost ? null : hint?.kind === 'resale' ? (
    <button
      type="button"
      disabled={pending}
      onClick={() => resale(hint.itemId, hint.name)}
      title={`Es el insumo «${hint.name}» tal cual: se compra y se vende sin tocarlo`}
      className={ACTION}
    >
      {pending ? (
        <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden />
      ) : (
        <Zap className="size-3.5 shrink-0" aria-hidden />
      )}
      <span className="truncate">Es «{hint.name}»</span>
    </button>
  ) : hint?.kind === 'copy' ? (
    <Link
      href={`${costRoutes.newRecipe(slug, kind, row.menuItemId)}&desde=${hint.recipeId}`}
      title={`Partir de la ficha «${hint.name}» y ajustar lo que cambia`}
      className={ACTION}
    >
      <Copy className="size-3.5 shrink-0" aria-hidden />
      <span className="truncate">Copiar «{hint.name}»</span>
    </Link>
  ) : (
    <span className="inline-flex items-center gap-1 text-sm font-medium text-primary">
      <Plus className="size-3.5 shrink-0" aria-hidden />
      {row.recipeId ? 'Completar la ficha' : 'Armar la ficha'}
    </span>
  )

  return (
    <div
      className={cn(
        'relative grid grid-cols-[1.5rem_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 rounded-lg px-2 py-2.5 transition-colors focus-within:bg-cream-tint hover:bg-cream-tint md:py-2',
        GRID,
      )}
    >
      <span
        className={cn(
          'text-right text-xs tabular-nums',
          rank <= 3 ? 'font-semibold text-foreground' : 'text-muted-foreground',
        )}
      >
        {rank}
      </span>
      <div className="min-w-0">
        {/* Todo el renglón abre la ficha: el link del nombre se estira por encima (los atajos quedan arriba de él). */}
        <Link
          href={href}
          className="block truncate text-sm font-medium outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-ring"
        >
          {row.name}
        </Link>
        {/* En el celular, los números van en una línea abajo del nombre. */}
        <p className="truncate text-xs tabular-nums text-muted-foreground md:hidden">
          {units} u. · vendió {formatCost(row.revenueCents)}
          {hasCost ? ` · costó ${approx}${formatCost(row.costTotalCents)}` : ''}
        </p>
      </div>

      <div className="max-w-40 text-right text-sm font-semibold tabular-nums md:hidden">
        {hasCost ? formatCost(row.contributionCents) : action}
      </div>

      <p className="hidden text-right text-sm tabular-nums text-muted-foreground md:block">
        {units}
      </p>
      <p className="hidden text-right text-sm tabular-nums md:block">
        {formatCost(row.revenueCents)}
      </p>
      {hasCost ? (
        <>
          <p className="hidden text-right text-sm tabular-nums md:block">
            {approx ? <span className="text-muted-foreground">{approx}</span> : null}
            {formatCost(row.costTotalCents)}
          </p>
          <p className="hidden text-right text-sm font-semibold tabular-nums md:block">
            {formatCost(row.contributionCents)}
          </p>
          <div className="hidden min-w-0 items-center gap-2 md:flex">
            <CostBar costPct={row.costPct} targetPct={targetCostPct} incomplete={!row.complete} />
            <span
              className={cn(
                'w-9 shrink-0 text-right text-xs tabular-nums',
                over ? 'font-semibold text-destructive' : 'text-muted-foreground',
              )}
            >
              {formatPct(margin)}
            </span>
          </div>
        </>
      ) : (
        // Sin costo no hay nada que decir en las tres últimas columnas: ahí va el atajo para completarlo.
        <div className="hidden min-w-0 items-center justify-end gap-3 md:col-span-3 md:flex">
          <span className="shrink-0 text-xs text-muted-foreground">Sin costo</span>
          {action}
        </div>
      )}
    </div>
  )
}
