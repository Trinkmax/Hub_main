'use client'

import {
  BadgeCheck,
  CookingPot,
  FileSpreadsheet,
  NotebookPen,
  PartyPopper,
  Plus,
  Search,
  UtensilsCrossed,
} from 'lucide-react'
import Link from 'next/link'
import { useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { Input } from '@/components/ui/input'
import { formatCost, formatPct, formatUnitCost } from '@/lib/costs/format'
import { costRoutes } from '@/lib/costs/routes'
import { labelKey } from '@/lib/costs/suggest'
import type { CostSettings } from '@/lib/costs/types'
import type { RecipeCard } from '@/lib/costs/view'
import { formatCentsShort } from '@/lib/money'
import { cn } from '@/lib/utils'
import { Pill, PillCount } from '../../purchasing/catalog/form-bits'
import { CostBar, Notice } from '../shared'
import { TargetButton } from '../target-button'

type Filter = 'all' | 'dish' | 'event' | 'issues' | 'unreviewed' | 'over' | 'unsold'
type Order = 'group' | 'margin'

/** Lo que se ve de una ficha que se vende: su precio, su costo y lo que deja. */
type Sold = {
  card: RecipeCard
  /** El precio del producto de la carta con el que se vende (el primero). `null`: sin producto. */
  priceCents: number | null
  /** Lo que cuesta la mercadería de ese producto (la ficha × las porciones que lleva). */
  costCents: number | null
  profitCents: number | null
  /** Qué parte del precio queda (0 a 1). */
  marginPct: number | null
  costPct: number | null
}

function soldOf(card: RecipeCard): Sold {
  const first = card.products[0]
  const priceCents = first ? first.priceCents : null
  const costCents = card.unitCents === null ? null : card.unitCents * (first?.portions ?? 1)
  const profitCents = priceCents !== null && costCents !== null ? priceCents - costCents : null
  const known = priceCents !== null && priceCents > 0 && costCents !== null
  return {
    card,
    priceCents,
    costCents,
    profitCents,
    marginPct: known && profitCents !== null ? profitCents / priceCents : null,
    costPct: known ? costCents / priceCents : null,
  }
}

/**
 * El fichero, en sus dos pestañas de Compras. «Fichas técnicas» (lo que se vende): a cuánto se vende cada una, cuánto
 * cuesta, cuánto deja y qué margen tiene, todas juntas y con buscador. «Preparaciones»: lo que rinde cada lote, lo que
 * cuesta y en cuántas fichas va. Tocar una la abre.
 */
export function RecipesBoard({
  slug,
  scope,
  cards,
  settings,
  branchName,
  hasPrices,
}: {
  slug: string
  scope: 'sold' | 'prep'
  cards: ReadonlyArray<RecipeCard>
  settings: CostSettings
  /** En un bar con varias sucursales, de cuál es el precio de venta que se muestra. */
  branchName: string | null
  /** Hay al menos un insumo con precio cargado. */
  hasPrices: boolean
}) {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [order, setOrder] = useState<Order>('group')
  const target = settings.targetCostPct
  const isPrep = scope === 'prep'

  const sold = useMemo(() => cards.map(soldOf), [cards])
  const over = (row: Sold) => row.costPct !== null && row.costPct * 100 > target + 1e-9

  const counts = useMemo(
    () => ({
      all: sold.length,
      dish: sold.filter((r) => r.card.kind === 'dish').length,
      event: sold.filter((r) => r.card.kind === 'event').length,
      issues: sold.filter((r) => !r.card.complete).length,
      unreviewed: sold.filter((r) => !r.card.reviewed).length,
      over: sold.filter((r) => r.costPct !== null && r.costPct * 100 > target + 1e-9).length,
      unsold: sold.filter((r) => r.card.kind !== 'prep' && r.card.products.length === 0).length,
    }),
    [sold, target],
  )

  const visible = useMemo(() => {
    const q = labelKey(query)
    return sold.filter((row) => {
      const { card } = row
      if (filter === 'dish' && card.kind !== 'dish') return false
      if (filter === 'event' && card.kind !== 'event') return false
      if (filter === 'issues' && card.complete) return false
      if (filter === 'unreviewed' && card.reviewed) return false
      if (filter === 'over' && !(row.costPct !== null && row.costPct * 100 > target + 1e-9))
        return false
      if (filter === 'unsold' && (card.kind === 'prep' || card.products.length > 0)) return false
      if (q === '') return true
      return labelKey(
        `${card.name} ${card.category ?? ''} ${card.products.map((p) => p.name).join(' ')}`,
      ).includes(q)
    })
  }, [sold, query, filter, target])

  const groups = useMemo((): Array<[string, Sold[]]> => {
    if (order === 'margin') {
      // Las que menos dejan, primero; las que no tienen el dato, al final.
      const sorted = [...visible].sort((a, b) => {
        if (a.marginPct === null && b.marginPct === null)
          return a.card.name.localeCompare(b.card.name, 'es')
        if (a.marginPct === null) return 1
        if (b.marginPct === null) return -1
        return a.marginPct - b.marginPct
      })
      return sorted.length > 0 ? [['De la que menos deja a la que más', sorted]] : []
    }
    const map = new Map<string, Sold[]>()
    for (const row of visible) {
      const key =
        row.card.category ??
        (row.card.kind === 'event' ? 'Eventos' : isPrep ? 'Preparaciones' : 'Sin grupo')
      const list = map.get(key) ?? []
      list.push(row)
      map.set(key, list)
    }
    // Los grupos de platos por nombre; los eventos al final.
    return [...map.entries()].sort((a, b) => {
      const eventA = a[1].every((r) => r.card.kind === 'event') ? 1 : 0
      const eventB = b[1].every((r) => r.card.kind === 'event') ? 1 : 0
      return eventA - eventB || a[0].localeCompare(b[0], 'es')
    })
  }, [visible, order, isPrep])

  // De las fichas con precio y costo completo: cuánto deja, en promedio, cada peso de precio.
  const average = useMemo(() => {
    const complete = sold.filter((r) => r.marginPct !== null && r.card.complete)
    if (complete.length === 0) return null
    return complete.reduce((sum, r) => sum + (r.marginPct ?? 0), 0) / complete.length
  }, [sold])

  if (cards.length === 0) {
    return (
      <EmptyState
        icon={isPrep ? CookingPot : NotebookPen}
        title={isPrep ? 'Todavía no hay preparaciones' : 'Todavía no hay fichas técnicas'}
        description={
          isPrep
            ? 'Una preparación es algo que se hace en la casa y va adentro de otros platos: el aderezo, la salsa, la masa. Se carga lo que lleva el lote y cuánto rinde, y su costo queda listo para usarla como un insumo más.'
            : 'Una ficha dice qué lleva un plato y cuánto de cada cosa. Con eso y el precio de compra de los insumos, el costo, la ganancia y el margen se calculan solos.'
        }
        action={
          <div className="flex flex-wrap justify-center gap-2">
            <Button asChild className="h-11 gap-2 md:h-9">
              <Link href={costRoutes.newRecipe(slug, isPrep ? 'prep' : 'dish')}>
                <Plus className="size-4" aria-hidden />
                {isPrep ? 'Cargar la primera' : 'Armar la primera'}
              </Link>
            </Button>
            <Button asChild variant="outline" className="h-11 gap-2 md:h-9">
              <Link href={costRoutes.sheet(slug)}>
                <FileSpreadsheet className="size-4" aria-hidden />
                Subirlas con un Excel
              </Link>
            </Button>
          </div>
        }
      />
    )
  }

  const pills: Array<[Filter, string, string?]> = isPrep
    ? [
        ['all', 'Todas'],
        [
          'issues',
          'Les falta algo',
          'Tienen un ingrediente sin precio, sin cantidad o sin vincular',
        ],
        ['unreviewed', 'Sin revisar', 'Nadie de la cocina las dio por buenas todavía'],
      ]
    : [
        ['all', 'Todas'],
        ['event', 'Eventos', 'Lo que lleva un evento entero, por persona'],
        ['over', 'Pasan el techo', 'La mercadería es más del techo que se puso el bar'],
        [
          'issues',
          'Les falta algo',
          'Tienen un ingrediente sin precio, sin cantidad o sin vincular',
        ],
        ['unsold', 'Sin producto', 'No están unidas a ningún producto de la carta'],
        ['unreviewed', 'Sin revisar', 'Nadie de la cocina las dio por buenas todavía'],
      ]

  return (
    <div className="space-y-4">
      <div className="sticky top-14 z-10 -mx-4 flex flex-col gap-3 border-b border-border/60 bg-background/90 px-4 py-3 backdrop-blur-md supports-[backdrop-filter]:bg-background/75 sm:-mx-6 sm:px-6 lg:-mx-8 lg:flex-row lg:items-center lg:px-8">
        <div className="relative lg:w-52">
          <Search
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden
          />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={isPrep ? 'Buscar una preparación…' : 'Buscar una ficha…'}
            aria-label={isPrep ? 'Buscar una preparación' : 'Buscar una ficha'}
            className="h-11 pl-9 md:h-9"
          />
        </div>
        {/* Los filtros corren de costado; el borde se desvanece para avisar que hay más. */}
        <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-0.5 [scrollbar-width:none] lg:mx-0 lg:flex-1 lg:px-0 lg:pr-6 lg:[mask-image:linear-gradient(to_right,black_calc(100%-2.5rem),transparent)]">
          {pills
            .filter(([key]) => key === 'all' || counts[key] > 0)
            .map(([key, label, title]) => (
              <Pill key={key} pressed={filter === key} onClick={() => setFilter(key)} title={title}>
                {label}
                <PillCount value={counts[key]} pressed={filter === key} />
              </Pill>
            ))}
        </div>
        <div className="flex gap-2">
          <Button asChild variant="outline" className="h-11 flex-1 gap-2 md:h-9 lg:flex-none">
            <Link href={costRoutes.sheet(slug)} title="Bajar o subir las fichas con un Excel">
              <FileSpreadsheet className="size-4" aria-hidden />
              Planilla
            </Link>
          </Button>
          <Button asChild className="h-11 flex-1 gap-2 md:h-9 lg:flex-none">
            <Link href={costRoutes.newRecipe(slug, isPrep ? 'prep' : 'dish')}>
              <Plus className="size-4" aria-hidden />
              {isPrep ? 'Nueva preparación' : 'Nueva ficha'}
            </Link>
          </Button>
        </div>
      </div>

      {hasPrices ? null : (
        <Notice>
          Todavía no hay ningún precio de compra cargado, así que las fichas no tienen costo.{' '}
          <Link
            href={costRoutes.prices(slug)}
            className="font-semibold underline underline-offset-4"
          >
            Cargalos en Precios
          </Link>
          .
        </Notice>
      )}

      {isPrep ? null : (
        <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2 px-1">
          <p className="min-w-0 flex-1 basis-80 text-sm text-pretty text-muted-foreground">
            {average === null ? (
              'Cuando una ficha tenga su producto de la carta y todos sus precios, acá vas a ver cuánto deja.'
            ) : (
              <>
                Con los precios de hoy, de cada{' '}
                <span className="font-semibold text-foreground">$ 100</span> de precio quedan en
                promedio{' '}
                <span className="font-semibold text-foreground">$ {Math.round(average * 100)}</span>{' '}
                después de la mercadería.
              </>
            )}{' '}
            El techo de mercadería es <TargetButton slug={slug} settings={settings} />
            {branchName ? ` · Precios de venta de ${branchName}` : ''}.
          </p>
          <fieldset className="inline-flex shrink-0 rounded-full border bg-card p-0.5">
            <legend className="sr-only">Cómo ordenarlas</legend>
            {(
              [
                ['group', 'Por grupo'],
                ['margin', 'Por margen'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                aria-pressed={order === key}
                onClick={() => setOrder(key)}
                className={cn(
                  'inline-flex h-8 items-center rounded-full px-3 text-[13px] font-medium outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/40 pointer-coarse:h-10',
                  order === key
                    ? 'bg-primary text-primary-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {label}
              </button>
            ))}
          </fieldset>
        </div>
      )}

      {groups.length === 0 ? (
        <p className="py-10 text-center text-sm text-muted-foreground">
          No hay {isPrep ? 'preparaciones' : 'fichas'} con eso. Probá con otra palabra o sacá el
          filtro.
        </p>
      ) : (
        groups.map(([name, list], index) => (
          <section key={name} aria-label={name} className="space-y-2">
            <h2 className="flex items-baseline gap-2 px-1 font-display text-lg font-semibold tracking-tight">
              {name}
              <span className="font-sans text-xs font-normal text-muted-foreground tabular-nums">
                {list.length}
              </span>
            </h2>
            <div className="card-hairline overflow-hidden rounded-2xl border bg-card shadow-xs">
              {/* Los títulos de las columnas van una sola vez, en el primer grupo: abajo se repite el mismo orden. */}
              {index === 0 ? (
                <div
                  aria-hidden
                  className={cn(
                    'hidden items-center gap-3 border-b border-border/70 bg-secondary/40 px-4 py-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-muted-foreground md:grid',
                    isPrep ? PREP_GRID : SOLD_GRID,
                  )}
                >
                  {isPrep ? (
                    <>
                      <span>Preparación</span>
                      <span className="text-right">Rinde</span>
                      <span className="text-right">Cuesta el lote</span>
                      <span className="text-right">Por medida</span>
                      <span className="text-right">Va en</span>
                    </>
                  ) : (
                    <>
                      <span>Ficha</span>
                      <span className="text-right">Se vende a</span>
                      <span className="text-right">Cuesta</span>
                      <span className="text-right">Ganancia</span>
                      <span className="text-right">Margen</span>
                      <span>Mercadería</span>
                    </>
                  )}
                </div>
              ) : null}
              <ul className="divide-y divide-border/60">
                {list.map((row) => (
                  <li key={row.card.id}>
                    {isPrep ? (
                      <PrepRow slug={slug} card={row.card} />
                    ) : (
                      <SoldRow slug={slug} row={row} targetCostPct={target} over={over(row)} />
                    )}
                  </li>
                ))}
              </ul>
            </div>
          </section>
        ))
      )}
    </div>
  )
}

const SOLD_GRID = 'md:grid-cols-[minmax(0,1.7fr)_5.5rem_5.5rem_5.5rem_4rem_minmax(6rem,0.9fr)]'
const PREP_GRID = 'md:grid-cols-[minmax(0,1.5fr)_9rem_7rem_8rem_5.5rem]'

const ROW =
  'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-4 py-3 outline-none transition-colors hover:bg-cream-tint focus-visible:bg-cream-tint md:py-2.5'

/** Lo que le falta a una ficha, en dos palabras. */
function Missing({ card }: { card: RecipeCard }) {
  if (card.empty) return <span className="text-warning-text">sin receta todavía</span>
  if (card.complete) return null
  return (
    <span className="font-medium text-warning-text">
      {card.issues === 1 ? 'le falta 1 dato' : `le faltan ${card.issues} datos`}
    </span>
  )
}

function SoldRow({
  slug,
  row,
  targetCostPct,
  over,
}: {
  slug: string
  row: Sold
  targetCostPct: number
  over: boolean
}) {
  const { card } = row
  const first = card.products[0]
  const more = card.products.length - 1
  const Icon = card.kind === 'event' ? PartyPopper : UtensilsCrossed
  const approx = card.complete ? '' : '≥ '
  return (
    <Link href={costRoutes.recipe(slug, card.id, card.kind)} className={cn(ROW, SOLD_GRID)}>
      <div className="min-w-0">
        <p className="flex items-center gap-1.5 font-medium">
          <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <span className="truncate">{card.name}</span>
          {card.reviewed ? (
            <BadgeCheck className="size-4 shrink-0 text-success" aria-label="Revisada" />
          ) : null}
        </p>
        <p className="truncate pl-[1.375rem] text-xs text-muted-foreground">
          {first ? (
            <>
              {first.name === card.name ? 'En la carta' : first.name}
              {first.portions !== 1 ? ` (${first.portions.toLocaleString('es-AR')} porciones)` : ''}
              {more > 0 ? ` y ${more} más` : ''}
            </>
          ) : (
            <span className="text-warning-text">Sin producto de la carta</span>
          )}
          {card.kind === 'event' ? ` · para ${card.yieldText}` : ''}
          {card.complete && !card.empty ? null : (
            <>
              {' · '}
              <Missing card={card} />
            </>
          )}
        </p>
      </div>

      {/* En el celular, a la derecha del nombre va el margen; el resto, en una línea abajo. */}
      <p
        className={cn(
          'text-right text-sm font-semibold tabular-nums md:hidden',
          over ? 'text-destructive' : '',
        )}
      >
        {row.marginPct === null ? '—' : formatPct(row.marginPct)}
      </p>
      <p className="col-span-2 truncate pl-[1.375rem] text-xs tabular-nums text-muted-foreground md:hidden">
        {row.priceCents === null
          ? 'Sin precio de venta'
          : `Se vende ${formatCentsShort(row.priceCents)}`}
        {row.costCents === null ? '' : ` · cuesta ${approx}${formatCost(row.costCents)}`}
        {row.profitCents === null ? '' : ` · deja ${formatCost(row.profitCents)}`}
      </p>

      <p className="hidden text-right text-sm tabular-nums text-muted-foreground md:block">
        {row.priceCents === null ? '—' : formatCentsShort(row.priceCents)}
      </p>
      <p className="hidden text-right text-sm tabular-nums md:block">
        {row.costCents === null ? (
          <span className="text-muted-foreground">—</span>
        ) : (
          <>
            {approx ? <span className="text-muted-foreground">{approx}</span> : null}
            {formatCost(row.costCents)}
          </>
        )}
      </p>
      <p className="hidden text-right text-sm font-semibold tabular-nums md:block">
        {formatCost(row.profitCents)}
      </p>
      <p
        className={cn(
          'hidden text-right text-sm tabular-nums md:block',
          over ? 'font-semibold text-destructive' : '',
        )}
      >
        {formatPct(row.marginPct)}
      </p>
      <div className="hidden items-center gap-2 md:flex">
        {row.costPct === null ? null : (
          <>
            <CostBar costPct={row.costPct} targetPct={targetCostPct} incomplete={!card.complete} />
            <span
              className={cn(
                'w-9 shrink-0 text-right text-xs tabular-nums',
                over ? 'font-semibold text-destructive' : 'text-muted-foreground',
              )}
            >
              {formatPct(row.costPct)}
            </span>
          </>
        )}
      </div>
    </Link>
  )
}

function PrepRow({ slug, card }: { slug: string; card: RecipeCard }) {
  const approx = card.complete ? '' : '≥ '
  return (
    <Link href={costRoutes.recipe(slug, card.id, 'prep')} className={cn(ROW, PREP_GRID)}>
      <div className="min-w-0">
        <p className="flex items-center gap-1.5 font-medium">
          <CookingPot className="size-4 shrink-0 text-primary" aria-hidden />
          <span className="truncate">{card.name}</span>
          {card.reviewed ? (
            <BadgeCheck className="size-4 shrink-0 text-success" aria-label="Revisada" />
          ) : null}
        </p>
        <p className="truncate pl-[1.375rem] text-xs text-muted-foreground md:hidden">
          Rinde {card.yieldText}
          {card.usedIn > 0 ? ` · en ${card.usedIn} ${card.usedIn === 1 ? 'ficha' : 'fichas'}` : ''}
          {card.complete && !card.empty ? null : (
            <>
              {' · '}
              <Missing card={card} />
            </>
          )}
        </p>
        {card.complete && !card.empty ? null : (
          <p className="hidden truncate pl-[1.375rem] text-xs md:block">
            <Missing card={card} />
          </p>
        )}
      </div>

      <p className="text-right text-sm font-semibold tabular-nums md:hidden">
        {card.unitCents === null ? '—' : formatUnitCost(card.unitCents, card.base)}
      </p>

      <p
        className="hidden truncate text-right text-sm tabular-nums text-muted-foreground md:block"
        title={card.yieldText}
      >
        {card.yieldText}
      </p>
      <p className="hidden text-right text-sm tabular-nums md:block">
        {card.totalCents === null ? (
          <span className="text-muted-foreground">—</span>
        ) : (
          <>
            {approx ? <span className="text-muted-foreground">{approx}</span> : null}
            {formatCost(card.totalCents)}
          </>
        )}
      </p>
      <p className="hidden text-right text-sm font-semibold tabular-nums md:block">
        {card.unitCents === null ? '—' : formatUnitCost(card.unitCents, card.base)}
      </p>
      <p className="hidden text-right text-sm tabular-nums text-muted-foreground md:block">
        {card.usedIn === 0 ? (
          <span title="Ninguna ficha la lleva todavía">—</span>
        ) : (
          `${card.usedIn} ${card.usedIn === 1 ? 'ficha' : 'fichas'}`
        )}
      </p>
    </Link>
  )
}
