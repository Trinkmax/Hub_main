'use client'

import { LayoutList, ListChecks, ScatterChart, Search, TrendingUp } from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useMemo, useState } from 'react'
import { AdmPage } from '@/components/administracion/kit/adm-page'
import { EmptyTeach } from '@/components/administracion/kit/empty-teach'
import { Panel } from '@/components/administracion/kit/panel'
import { Pill } from '@/components/administracion/kit/pill'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import type { Pending } from '@/lib/costs/pending'
import {
  type ProfitPeriod,
  type ProfitReport,
  periodPhrase,
  periodTitle,
  rangeWords,
} from '@/lib/costs/profit'
import type { SalesIssue } from '@/lib/costs/queries'
import { costRoutes } from '@/lib/costs/routes'
import { labelKey, suggestTargets } from '@/lib/costs/suggest'
import type { CostSettings, SaleKind } from '@/lib/costs/types'
import type { TargetOption } from '@/lib/costs/view'
import { addDays } from '@/lib/dates'
import { formatCentsShort } from '@/lib/money'
import { useVisibleInterval } from '@/lib/realtime/use-visible-interval'
import { cn } from '@/lib/utils'
import { TargetButton } from '../target-button'
import { MenuMap } from './menu-map'
import { PendingSheet } from './pending-sheet'
import { DayStepper, PeriodNav, profitHref } from './period-nav'
import { ProfitDays } from './profit-days'
import { ProfitHero } from './profit-hero'
import { type ProductHint, ProfitProducts } from './profit-products'
import { SimulatorSheet } from './simulator-sheet'

type Filter = 'all' | SaleKind | 'none'

const KIND_NAME: Record<SaleKind, string> = { food: 'Comida', drink: 'Bebida', other: 'Eventos' }

const ISSUE_TEXT: Record<SalesIssue, { title: string; body: string }> = {
  no_pos: {
    title: 'Lo vendido sale del punto de venta',
    body: 'Esta pantalla cruza lo que se comanda en el salón con las fichas técnicas. Este bar todavía no tiene el punto de venta prendido, así que no hay ventas para mostrar. Las fichas y sus costos se pueden cargar igual, en Compras.',
  },
  forbidden: {
    title: 'Esta pantalla es de los socios',
    body: 'Cuánto se vendió lo ven los dueños, como en «En vivo».',
  },
  failed: {
    title: 'No pudimos leer lo vendido',
    body: 'Las ventas están a salvo: es solo esta pantalla la que no cargó. Reintentá en un momento.',
  },
}

/**
 * «Ganancia» (Resumen › Ganancia): lo mismo que «En vivo» dice de lo vendido, más lo que costó y lo que quedó. Arriba
 * el número del período; después, día por día (si son varios) y producto por producto.
 */
export function ProfitView({
  slug,
  period,
  today,
  report,
  salesIssue,
  pending,
  options,
  settings,
  branchId,
  branchName,
  recipeCount,
}: {
  slug: string
  period: ProfitPeriod
  /** El día de servicio en curso. */
  today: string
  report: ProfitReport
  /** Por qué no hay ventas (`null`: se leyeron bien). */
  salesIssue: SalesIssue | null
  pending: Pending
  options: ReadonlyArray<TargetOption>
  settings: CostSettings
  branchId: string | null
  branchName: string | null
  recipeCount: number
}) {
  const router = useRouter()
  const [filter, setFilter] = useState<Filter>('all')
  const [query, setQuery] = useState('')
  const [view, setView] = useState<'list' | 'map'>('list')
  const [pendingOpen, setPendingOpen] = useState(false)
  const [simOpen, setSimOpen] = useState(false)

  // Mientras se mira hoy, los números se ponen al día solos (cada minuto, si la pestaña está a la vista).
  useVisibleInterval(() => {
    if (period.live) router.refresh()
  }, 60_000)

  const { rows, totals, byKind } = report
  const counts = useMemo(
    () => ({
      all: rows.length,
      food: byKind.food.products,
      drink: byKind.drink.products,
      other: byKind.other.products,
      none: rows.filter((r) => r.costTotalCents === null).length,
    }),
    [rows, byKind],
  )
  // Lo que no pasa por una estación son los eventos; si además hay otra cosa suelta, se dice.
  const otherName = rows.some((r) => r.kind === 'other' && !r.posOnly)
    ? 'Eventos y otros'
    : KIND_NAME.other

  // El atajo de cada producto vendido que todavía no tiene ficha: copiar una que se le parece (la «Triple» de la
  // «Doble») o, si es un insumo tal cual que se cuenta por unidad (una gaseosa), unirlo de un toque.
  const hints = useMemo(() => {
    const recipes = options
      .filter((o) => o.kind === 'recipe' && o.recipeKind !== 'prep' && !o.empty)
      .map((o) => ({ target: { kind: 'recipe' as const, id: o.id }, name: o.name }))
    const items = options
      .filter((o) => o.kind === 'item' && o.base === 'u')
      .map((o) => ({ target: { kind: 'item' as const, id: o.id }, name: o.name }))
    const map = new Map<string, ProductHint>()
    for (const row of rows) {
      if (row.recipeId !== null) continue
      const item = suggestTargets(row.name, items, 1, 0.72)[0]
      const recipe = suggestTargets(row.name, recipes, 1, 0.5)[0]
      const resale: ProductHint | null = item
        ? { kind: 'resale', itemId: item.target.id, name: item.name }
        : null
      const copy: ProductHint | null = recipe
        ? { kind: 'copy', recipeId: recipe.target.id, name: recipe.name }
        : null
      // Una bebida suele ser lo que se compra; un plato, una variante de otro.
      const hint = row.kind === 'drink' ? (resale ?? copy) : (copy ?? resale)
      if (hint) map.set(row.menuItemId, hint)
    }
    return map
  }, [rows, options])

  const visible = useMemo(() => {
    const q = labelKey(query)
    return rows.filter((row) => {
      if (q !== '' && !labelKey(`${row.name} ${row.category ?? ''} ${row.group ?? ''}`).includes(q))
        return false
      if (filter === 'all') return true
      if (filter === 'none') return row.costTotalCents === null
      return row.kind === filter
    })
  }, [rows, filter, query])

  const title = periodTitle(period)
  const subtitle = period.single ? null : rangeWords(period.from, period.to)
  const when = periodPhrase(period)

  const pills: Array<[Filter, string, number, string?]> = [
    ['all', 'Todo', counts.all],
    ['food', KIND_NAME.food, counts.food],
    ['drink', KIND_NAME.drink, counts.drink],
    ['other', otherName, counts.other],
    [
      'none',
      'Sin costo',
      counts.none,
      'Productos vendidos que todavía no tienen su ficha con costo',
    ],
  ]
  const kindSlice =
    filter === 'food' || filter === 'drink' || filter === 'other' ? byKind[filter] : null

  return (
    <AdmPage width="default" className="pb-16">
      <header className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <div className="flex min-w-0 items-center gap-2">
          {period.single ? (
            <DayStepper slug={slug} day={period.from} today={today} side="prev" />
          ) : null}
          <div className="min-w-0">
            <h1 className="font-serif text-2xl font-semibold tracking-tight text-balance xl:text-3xl">
              {title}
            </h1>
            {subtitle ? <p className="mt-0.5 text-sm text-muted-foreground">{subtitle}</p> : null}
          </div>
          {period.single ? (
            <DayStepper slug={slug} day={period.from} today={today} side="next" />
          ) : null}
        </div>
        <div className="min-w-0 sm:ms-auto">
          <PeriodNav slug={slug} period={period} today={today} />
        </div>
      </header>

      {salesIssue ? (
        <EmptyTeach title={ISSUE_TEXT[salesIssue].title}>{ISSUE_TEXT[salesIssue].body}</EmptyTeach>
      ) : (
        <>
          <ProfitHero
            totals={totals}
            period={period}
            branchName={branchName}
            onPending={() => setPendingOpen(true)}
          />

          {recipeCount === 0 ? (
            <EmptyTeach
              title="Para saber cuánto ganás faltan las fichas técnicas"
              action={
                <Button asChild className="h-11 md:h-9">
                  <Link href={costRoutes.recipes(slug)}>Ir a Fichas técnicas</Link>
                </Button>
              }
              secondary={
                <Link
                  href={costRoutes.prices(slug)}
                  className="text-sm font-medium underline underline-offset-4"
                >
                  Cargar precios
                </Link>
              }
            >
              Una ficha dice qué lleva cada plato y cuánto de cada cosa. Con eso y el precio de
              compra de los insumos, acá aparece cuánto costó hacer lo que se vendió y cuánto quedó.
              Se cargan en Compras, de a una o todas juntas con un Excel.
            </EmptyTeach>
          ) : null}

          {period.single ? null : (
            <ProfitDays
              days={report.days}
              today={today}
              hrefOf={(day) => profitHref(slug, { dia: day })}
            />
          )}

          <Panel
            title="Producto por producto"
            description={
              rows.length === 0
                ? period.live
                  ? 'Cuando salgan las primeras comandas, acá aparece cada producto con lo que vendió, lo que costó y lo que dejó.'
                  : 'No se vendió nada en este período.'
                : 'Lo que vendió cada uno, lo que costó hacerlo y lo que dejó. Tocá un título para ordenar y un producto para abrir su ficha.'
            }
            action={
              <div className="flex items-center gap-2">
                {pending.total > 0 ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-9 gap-2"
                    onClick={() => setPendingOpen(true)}
                  >
                    <ListChecks className="size-4" aria-hidden />
                    <span className="hidden sm:inline">Para completar</span>
                    <span className="rounded-full bg-warning/20 px-1.5 py-px text-xs font-semibold tabular-nums text-warning-text">
                      {pending.total}
                    </span>
                  </Button>
                ) : null}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-9 gap-2"
                  onClick={() => setSimOpen(true)}
                  disabled={recipeCount === 0}
                  title="Probar qué pasa con la ganancia si un proveedor o un insumo aumenta"
                >
                  <TrendingUp className="size-4" aria-hidden />
                  <span className="hidden sm:inline">¿Y si aumenta…?</span>
                </Button>
              </div>
            }
            footer={
              <>
                El techo de mercadería del bar es <TargetButton slug={slug} settings={settings} />:
                la rayita de cada barra. Los costos son los de hoy.
              </>
            }
          >
            {rows.length === 0 ? null : (
              <>
                <div className="mb-4 flex flex-col gap-3 lg:flex-row lg:items-center">
                  {view === 'map' ? (
                    <p className="min-w-0 flex-1 text-sm text-muted-foreground text-pretty">
                      Cada punto es un producto con ficha: hacia la derecha, lo que más se vende;
                      hacia arriba, lo que más deja por unidad.
                    </p>
                  ) : null}
                  <div className={cn('relative lg:w-48', view === 'map' && 'hidden')}>
                    <Search
                      className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
                      aria-hidden
                    />
                    <Input
                      value={query}
                      onChange={(event) => setQuery(event.target.value)}
                      placeholder="Buscar un producto…"
                      aria-label="Buscar un producto"
                      className="h-11 pl-9 md:h-9"
                    />
                  </div>
                  <fieldset
                    className={cn(
                      '-mx-1 flex min-w-0 flex-1 gap-2 overflow-x-auto px-1 pb-1 [scrollbar-width:none]',
                      view === 'map' && 'hidden',
                    )}
                  >
                    <legend className="sr-only">Qué productos ver</legend>
                    {pills
                      .filter(([key, , count]) => key === 'all' || count > 0)
                      .map(([key, label, count, hint]) => (
                        <Pill
                          key={key}
                          active={filter === key}
                          onClick={() => setFilter(key)}
                          count={count}
                          title={hint}
                          className="shrink-0"
                        >
                          {label}
                        </Pill>
                      ))}
                  </fieldset>
                  <fieldset className="inline-flex shrink-0 self-start rounded-full border bg-card p-0.5 lg:self-auto">
                    <legend className="sr-only">Cómo verlo</legend>
                    {(
                      [
                        ['list', 'Lista', LayoutList],
                        ['map', 'Mapa', ScatterChart],
                      ] as const
                    ).map(([key, label, Icon]) => (
                      <button
                        key={key}
                        type="button"
                        aria-pressed={view === key}
                        onClick={() => setView(key)}
                        className={cn(
                          'inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[13px] font-medium outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/40 pointer-coarse:h-10',
                          view === key
                            ? 'bg-primary text-primary-foreground shadow-xs'
                            : 'text-muted-foreground hover:text-foreground',
                        )}
                      >
                        <Icon className="size-4" aria-hidden />
                        <span className="lg:max-xl:sr-only">{label}</span>
                      </button>
                    ))}
                  </fieldset>
                </div>

                {view === 'map' ? null : filter === 'none' ? (
                  <p className="mb-3 text-sm text-muted-foreground text-pretty">
                    Estos productos se vendieron {when} y todavía no tienen su ficha con costo: lo
                    que vendieron no entra en la ganancia de arriba. Conviene empezar por los que
                    más venden.
                  </p>
                ) : kindSlice && kindSlice.revenueCents > 0 ? (
                  <p className="mb-3 text-sm text-muted-foreground text-pretty">
                    {filter === 'other' ? otherName : KIND_NAME[filter as SaleKind]}: vendió{' '}
                    <span className="font-semibold text-foreground">
                      {formatCentsShort(Math.round(kindSlice.revenueCents))}
                    </span>
                    {kindSlice.covered > 0 ? (
                      <>
                        ; lo que tiene ficha costó{' '}
                        <span className="font-semibold text-foreground">
                          {formatCentsShort(Math.round(kindSlice.costCents))}
                        </span>{' '}
                        y dejó{' '}
                        <span className="font-semibold text-foreground">
                          {formatCentsShort(
                            Math.round(kindSlice.coveredCents - kindSlice.costCents),
                          )}
                        </span>
                      </>
                    ) : (
                      ', y nada de eso tiene ficha todavía'
                    )}
                    .
                  </p>
                ) : null}

                {view === 'map' ? (
                  <MenuMap slug={slug} rows={rows} cut={report.cut} when={when} />
                ) : (
                  <ProfitProducts
                    key={`${filter}:${period.from}:${period.to}`}
                    slug={slug}
                    rows={
                      filter === 'none'
                        ? [...visible].sort((a, b) => b.revenueCents - a.revenueCents)
                        : visible
                    }
                    targetCostPct={settings.targetCostPct}
                    hints={hints}
                  />
                )}
              </>
            )}
          </Panel>
        </>
      )}

      <PendingSheet
        slug={slug}
        open={pendingOpen}
        onOpenChange={setPendingOpen}
        pending={pending}
        options={options}
      />
      <SimulatorSheet
        slug={slug}
        open={simOpen}
        onOpenChange={setSimOpen}
        branchId={branchId}
        // La cuenta de «cuánto se deja de ganar» mira siempre un mes entero, se esté mirando el día que sea.
        from={addDays(today, -29)}
        to={today}
        days={30}
        targetCostPct={settings.targetCostPct}
      />
    </AdmPage>
  )
}
