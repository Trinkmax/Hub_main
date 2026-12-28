'use client'

import { useState } from 'react'
import { ChartMark } from '@/components/administracion/charts/chart-parts'
import { ChartTip } from '@/components/administracion/charts/chart-tip'
import { Panel } from '@/components/administracion/kit/panel'
import { Pill } from '@/components/administracion/kit/pill'
import { formatCents, formatCentsShort } from '@/lib/money'
import {
  type KindTotals,
  kindShares,
  type LiveReport,
  type RankBy,
  type RankRow,
  type RankShift,
  rankProducts,
  SHIFT_MEALS,
  SHIFT_NAME,
} from '@/lib/pos/today/live'
import type { LineKind } from '@/lib/pos/today/types'
import { cn } from '@/lib/utils'
import { KIND_SWATCH } from './hour-rhythm'
import { count } from './words'

/** Cuántos renglones se ven antes de «Ver todos». */
const SHOWN = 8

const KIND_NAME: Record<LineKind, string> = {
  food: 'Comida',
  drink: 'Bebida',
  other: 'Sin estación',
}

const SHIFT_OPTIONS: Array<{ key: RankShift; label: string }> = [
  { key: 'all', label: 'Todo el día' },
  { key: 'am', label: SHIFT_NAME.am },
  { key: 'pm', label: SHIFT_NAME.pm },
]

/**
 * Lo que más salió: la comida por un lado y la bebida por el otro, en todo el día o en un turno
 * (mañana y mediodía: desayuno y almuerzo; tarde y noche: merienda y cena). Se ordena por unidades o
 * por plata. Con «todo el día», la barra de cada producto se parte en sus dos turnos: el tono claro es
 * la mañana y el mediodía, el lleno la tarde y la noche.
 */
export function ProductRanking({ report }: { report: LiveReport }) {
  const [shift, setShift] = useState<RankShift>('all')
  const [by, setBy] = useState<RankBy>('units')
  const totals: KindTotals = report.kinds[shift]
  const shares = kindShares(totals)
  const kinds: LineKind[] = totals.other.units > 0 ? ['food', 'drink', 'other'] : ['food', 'drink']
  const shiftCents = (key: RankShift) => {
    const t = report.kinds[key]
    return t.food.cents + t.drink.cents + t.other.cents
  }
  const bothShifts = shiftCents('am') > 0 && shiftCents('pm') > 0
  const empty = report.products.length === 0

  return (
    <Panel
      title="Lo que más salió"
      description="Comida por un lado y bebida por el otro, en todo el día o en cada turno. La plata, ya sin los descuentos."
    >
      <div className="mb-5 flex flex-wrap items-center gap-x-4 gap-y-3">
        <fieldset className="-mx-1 flex min-w-0 flex-1 gap-2 overflow-x-auto px-1 pb-1 [scrollbar-width:none]">
          <legend className="sr-only">Turno</legend>
          {SHIFT_OPTIONS.map((option) => {
            const cents = shiftCents(option.key)
            return (
              <Pill
                key={option.key}
                active={shift === option.key}
                onClick={() => setShift(option.key)}
                count={cents > 0 ? formatCentsShort(cents) : undefined}
                className="shrink-0"
              >
                {option.label}
              </Pill>
            )
          })}
        </fieldset>
        <fieldset className="flex shrink-0 items-center gap-1">
          <legend className="sr-only">Ordenar por</legend>
          <Pill active={by === 'units'} onClick={() => setBy('units')}>
            Unidades
          </Pill>
          <Pill active={by === 'cents'} onClick={() => setBy('cents')}>
            Plata
          </Pill>
        </fieldset>
      </div>

      {empty ? (
        <p className="text-sm text-muted-foreground">
          {report.isToday
            ? 'Cuando salgan las primeras comandas, acá aparece lo que más se pide.'
            : 'Ese día no salió nada.'}
        </p>
      ) : (
        <>
          <KindSplit totals={totals} shares={shares} kinds={kinds} shift={shift} />
          {shift === 'all' && bothShifts ? (
            <p className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1.5">
                <span aria-hidden className="h-2 w-4 rounded-[3px] bg-foreground/30" />
                Tono claro: {SHIFT_NAME.am.toLowerCase()}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span aria-hidden className="h-2 w-4 rounded-[3px] bg-foreground/80" />
                Tono lleno: {SHIFT_NAME.pm.toLowerCase()}
              </span>
            </p>
          ) : null}
          <div className="mt-5 grid grid-cols-1 gap-x-10 gap-y-8 lg:grid-cols-2">
            {kinds.map((kind) => (
              <KindList
                key={`${kind}-${shift}-${by}`}
                kind={kind}
                rows={rankProducts(report.products, { kind, shift, by })}
                total={totals[kind]}
                by={by}
                shift={shift}
                className={kind === 'other' ? 'lg:col-span-2' : undefined}
              />
            ))}
          </div>
        </>
      )}
    </Panel>
  )
}

/** Cuánto pesa la comida y cuánto la bebida en lo comandado del turno elegido. */
function KindSplit({
  totals,
  shares,
  kinds,
  shift,
}: {
  totals: KindTotals
  shares: Record<LineKind, number>
  kinds: LineKind[]
  shift: RankShift
}) {
  const all = kinds.reduce((sum, kind) => sum + totals[kind].cents, 0)
  if (all <= 0) {
    return (
      <p className="text-sm text-muted-foreground">
        {shift === 'all'
          ? 'Todavía no salió nada.'
          : `En ${SHIFT_NAME[shift].toLowerCase()} (${SHIFT_MEALS[shift].toLowerCase()}) no salió nada.`}
      </p>
    )
  }
  return (
    <div>
      <div
        role="img"
        aria-label={kinds
          .map(
            (kind) => `${KIND_NAME[kind]}: ${shares[kind]} %, ${formatCents(totals[kind].cents)}`,
          )
          .join('. ')}
        className="flex h-2.5 w-full gap-0.5"
      >
        {kinds.map((kind) =>
          totals[kind].cents > 0 ? (
            <span
              key={kind}
              className={cn(
                'block min-w-1.5 rounded-full transition-[flex-grow] duration-500 motion-reduce:transition-none',
                KIND_SWATCH[kind],
              )}
              style={{ flexGrow: totals[kind].cents, flexBasis: 0 }}
            />
          ) : null,
        )}
      </div>
    </div>
  )
}

function KindList({
  kind,
  rows,
  total,
  by,
  shift,
  className,
}: {
  kind: LineKind
  rows: RankRow[]
  total: KindTotals[LineKind]
  by: RankBy
  shift: RankShift
  className?: string
}) {
  const [open, setOpen] = useState(false)
  const shown = open ? rows : rows.slice(0, SHOWN)
  const top = Math.max(1, ...rows.map((row) => row.value))
  const value = (row: RankRow) =>
    by === 'units' ? `${row.units.toLocaleString('es-AR')} u.` : formatCentsShort(row.cents)
  const other = (row: RankRow) =>
    by === 'units' ? formatCentsShort(row.cents) : `${row.units.toLocaleString('es-AR')} u.`

  return (
    <section
      aria-label={KIND_NAME[kind]}
      className={cn('min-w-0', className)}
      data-testid={`hoy-ranking-${kind}`}
    >
      <header className="mb-2 flex items-baseline gap-2.5">
        <span aria-hidden className={cn('size-2.5 self-center rounded-[3px]', KIND_SWATCH[kind])} />
        <h3 className="font-serif text-lg font-semibold tracking-tight">{KIND_NAME[kind]}</h3>
        <p className="ms-auto text-sm text-muted-foreground tabular-nums">
          <span className="font-semibold text-foreground">{formatCentsShort(total.cents)}</span>
          {' · '}
          {count(total.units, 'unidad', 'unidades')}
        </p>
      </header>

      {rows.length === 0 ? (
        <p className="py-2 text-sm text-muted-foreground">
          {shift === 'all' ? 'No salió nada.' : 'En este turno no salió nada.'}
        </p>
      ) : (
        <ChartTip scrub={false}>
          <ol className="-mx-2">
            {shown.map((row, index) => {
              const amWidth = (row.am / top) * 100
              const pmWidth = (row.pm / top) * 100
              const split = shift === 'all' && row.am > 0 && row.pm > 0
              const sub = [
                `${row.units.toLocaleString('es-AR')} ${row.units === 1 ? 'unidad' : 'unidades'} · ${formatCentsShort(row.cents)}`,
                shift === 'all' && (row.am > 0 || row.pm > 0)
                  ? `${SHIFT_NAME.am}: ${by === 'units' ? row.am : formatCentsShort(row.am)}\n${SHIFT_NAME.pm}: ${by === 'units' ? row.pm : formatCentsShort(row.pm)}`
                  : null,
              ]
                .filter(Boolean)
                .join('\n')
              return (
                <li key={row.key}>
                  <ChartMark
                    label={`${index + 1}. ${row.name}: ${row.units} ${row.units === 1 ? 'unidad' : 'unidades'}, ${formatCents(row.cents)}`}
                    tipTitle={row.name}
                    tipValue={value(row)}
                    tipSub={sub}
                    className="grid grid-cols-[1.5rem_minmax(0,1fr)_auto] items-baseline gap-x-2 gap-y-1 rounded-lg px-2 py-1.5 transition-colors duration-(--duration-fast) data-[tip-active]:bg-secondary/60 motion-reduce:transition-none"
                  >
                    <span
                      className={cn(
                        'text-right text-xs tabular-nums',
                        index < 3 ? 'font-semibold text-foreground' : 'text-muted-foreground',
                      )}
                    >
                      {index + 1}
                    </span>
                    <span className="min-w-0 truncate text-sm">{row.name}</span>
                    <span className="text-right text-sm whitespace-nowrap tabular-nums">
                      <span className="me-2 text-xs text-muted-foreground">{other(row)}</span>
                      <span className="font-semibold">{value(row)}</span>
                    </span>
                    <span aria-hidden className="col-start-2 col-end-4 flex h-1.5 gap-0.5">
                      {shift !== 'pm' && row.am > 0 ? (
                        <span
                          data-tip-anchor={split ? undefined : ''}
                          className={cn(
                            'block h-full',
                            KIND_SWATCH[kind],
                            shift === 'all' && 'opacity-45',
                            !(shift === 'all' && row.pm > 0) && 'rounded-r-[3px]',
                          )}
                          style={{ width: `${amWidth}%` }}
                        />
                      ) : null}
                      {shift !== 'am' && row.pm > 0 ? (
                        <span
                          data-tip-anchor=""
                          className={cn('block h-full rounded-r-[3px]', KIND_SWATCH[kind])}
                          style={{ width: `${pmWidth}%` }}
                        />
                      ) : null}
                    </span>
                  </ChartMark>
                </li>
              )
            })}
          </ol>
        </ChartTip>
      )}

      {rows.length > SHOWN ? (
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          className="mt-2 rounded-md text-sm font-medium underline underline-offset-4 outline-none hover:no-underline focus-visible:ring-2 focus-visible:ring-ring"
        >
          {open
            ? 'Ver menos'
            : `Ver los ${total.products > rows.length ? `${rows.length} más vendidos` : rows.length}`}
        </button>
      ) : null}
    </section>
  )
}
