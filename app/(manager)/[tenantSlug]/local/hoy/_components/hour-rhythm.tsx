import { ChartMark } from '@/components/administracion/charts/chart-parts'
import { ChartTip } from '@/components/administracion/charts/chart-tip'
import { compactCents, ticks } from '@/components/administracion/charts/scale'
import { Panel } from '@/components/administracion/kit/panel'
import { formatCents, formatCentsShort } from '@/lib/money'
import {
  type LiveHour,
  type LiveReport,
  MEAL_NAME,
  SHIFT_KEYS,
  SHIFT_NAME,
  type ShiftKey,
} from '@/lib/pos/today/live'
import type { SegmentKey } from '@/lib/salon/segments'
import { cn } from '@/lib/utils'
import { weekdayWords } from './words'

/** Los colores de comida y bebida, los mismos en toda la pantalla (la cosa, no su lugar). */
export const KIND_SWATCH = {
  food: 'bg-adm-s5',
  drink: 'bg-adm-s6',
  other: 'bg-adm-neutral',
} as const

const MEAL_SHORT: Record<SegmentKey, string> = {
  breakfast: 'Des.',
  lunch: 'Alm.',
  tea_time: 'Mer.',
  dinner: 'Cena',
}

const total = (hour: LiveHour) => hour.foodCents + hour.drinkCents + hour.otherCents

/** «22 h», «0 h». */
const hourWords = (hour: number) => `${hour} h`

/**
 * El ritmo del día: una columna por hora, de las 5 a las 5, con la comida abajo y la bebida arriba.
 * Detrás, los dos turnos (mañana y mediodía / tarde y noche) y, debajo del eje, las cuatro comidas
 * (desayuno, almuerzo, merienda y cena). Una raya fina por hora marca lo del mismo día de la semana
 * anterior, si hay.
 *
 * Cada columna es una marca: se toca (o se recorre con el dedo) y dice cuánto fue de cada cosa.
 */
export function HourRhythm({ report, className }: { report: LiveReport; className?: string }) {
  const hours = report.hours
  const peak = hours.reduce<LiveHour | null>(
    (best, hour) => (total(hour) > 0 && (best === null || total(hour) > total(best)) ? hour : best),
    null,
  )
  const hasCompare = hours.some((hour) => (hour.compareCents ?? 0) > 0)
  const hasOther = hours.some((hour) => hour.otherCents > 0)
  const max = Math.max(0, ...hours.map((hour) => Math.max(total(hour), hour.compareCents ?? 0)))
  const axis = ticks(max, 3)
  const top = axis[axis.length - 1] ?? 1
  const shiftCents: Record<ShiftKey, number> = { am: 0, pm: 0 }
  for (const hour of hours) shiftCents[hour.shift] += total(hour)
  const compareWords = report.pace ? weekdayWords(report.pace.compareDay) : 'la semana anterior'

  const title = peak
    ? report.isToday
      ? `La hora más fuerte, por ahora: las ${peak.hour}, con ${formatCentsShort(total(peak))}`
      : `La hora más fuerte fue la de las ${peak.hour}: ${formatCentsShort(total(peak))}`
    : 'El ritmo del día'

  // Las comidas como tramos seguidos de casilleros (desayuno 7, almuerzo 3, merienda 4, cena 10).
  const meals: Array<{ meal: SegmentKey; from: number; span: number }> = []
  hours.forEach((hour, index) => {
    const last = meals[meals.length - 1]
    if (last && last.meal === hour.meal) last.span += 1
    else meals.push({ meal: hour.meal, from: index, span: 1 })
  })
  const amSlots = hours.filter((hour) => hour.shift === 'am').length

  return (
    <Panel
      title={title}
      description="Lo comandado en cada hora, separado en comida y bebida."
      className={className}
    >
      <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-muted-foreground">
        <LegendSwatch swatch={KIND_SWATCH.food} label="Comida" />
        <LegendSwatch swatch={KIND_SWATCH.drink} label="Bebida" />
        {hasOther ? <LegendSwatch swatch={KIND_SWATCH.other} label="Sin estación" /> : null}
        {hasCompare ? (
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden className="h-0.5 w-3.5 rounded-full bg-foreground/70" />
            {compareWords.charAt(0).toUpperCase() + compareWords.slice(1)}
          </span>
        ) : null}
      </div>

      <div className="grid grid-cols-[2.75rem_minmax(0,1fr)] gap-x-1.5">
        {/* Arriba de las columnas: los dos turnos, con lo comandado en cada uno. */}
        <span aria-hidden />
        <div className="flex text-[11px] leading-tight text-muted-foreground">
          {SHIFT_KEYS.map((shift) => (
            <div
              key={shift}
              className={cn(
                'min-w-0 truncate px-1.5 pb-1.5',
                shift === 'pm' && 'border-s border-border',
              )}
              style={{ flexGrow: shift === 'am' ? amSlots : hours.length - amSlots, flexBasis: 0 }}
            >
              <span className="font-medium text-foreground">{SHIFT_NAME[shift]}</span>
              {shiftCents[shift] > 0 ? (
                <span className="tabular-nums"> · {formatCentsShort(shiftCents[shift])}</span>
              ) : null}
            </div>
          ))}
        </div>

        {/* El eje de la plata. */}
        <div className="relative h-44 lg:h-60" aria-hidden>
          {axis.map((value) => (
            <span
              key={value}
              className="absolute right-0 -translate-y-1/2 text-[10px] tabular-nums text-muted-foreground"
              style={{ bottom: `calc(${(value / top) * 100}% - 0px)` }}
            >
              {value === 0 ? '0' : compactCents(value)}
            </span>
          ))}
        </div>

        <ChartTip className="relative h-44 lg:h-60">
          {/* La franja de la mañana, apenas teñida, y las rayas del eje. */}
          <span
            aria-hidden
            className="absolute inset-y-0 left-0 rounded-s-md bg-secondary/55"
            style={{ width: `${(amSlots / hours.length) * 100}%` }}
          />
          {axis.map((value) => (
            <span
              key={value}
              aria-hidden
              className="absolute inset-x-0 border-t border-border/70"
              style={{ bottom: `${(value / top) * 100}%` }}
            />
          ))}
          <ol
            className="relative flex h-full items-stretch"
            aria-label="Lo comandado, hora por hora"
          >
            {hours.map((hour) => {
              const sum = total(hour)
              const parts = [
                { key: 'food', cents: hour.foodCents, swatch: KIND_SWATCH.food, label: 'Comida' },
                {
                  key: 'drink',
                  cents: hour.drinkCents,
                  swatch: KIND_SWATCH.drink,
                  label: 'Bebida',
                },
                {
                  key: 'other',
                  cents: hour.otherCents,
                  swatch: KIND_SWATCH.other,
                  label: 'Sin estación',
                },
              ].filter((part) => part.cents > 0)
              const compare = hour.compareCents ?? 0
              const sub = [
                hour.foodCents > 0 ? `Comida ${formatCentsShort(hour.foodCents)}` : null,
                hour.drinkCents > 0 ? `Bebida ${formatCentsShort(hour.drinkCents)}` : null,
                hour.otherCents > 0 ? `Sin estación ${formatCentsShort(hour.otherCents)}` : null,
                hour.compareCents !== null
                  ? `${compareWords.charAt(0).toUpperCase() + compareWords.slice(1)}: ${formatCentsShort(compare)}`
                  : null,
                hour.current ? 'La hora en curso: se sigue llenando' : null,
              ]
                .filter(Boolean)
                .join('\n')
              return (
                <li key={hour.hour} className="relative min-w-0 flex-1">
                  {hour.current ? (
                    <span
                      aria-hidden
                      className="absolute inset-y-0 inset-x-px rounded-md bg-adm-gold/15 ring-1 ring-adm-gold/40 ring-inset"
                    />
                  ) : null}
                  <ChartMark
                    label={`${hourWords(hour.hour)}, ${MEAL_NAME[hour.meal].toLowerCase()}: ${sum > 0 ? formatCents(sum) : 'nada'}${sub ? `. ${sub.replaceAll('\n', '. ')}` : ''}`}
                    tipTitle={`${hourWords(hour.hour)} · ${MEAL_NAME[hour.meal]}`}
                    tipValue={sum > 0 ? formatCentsShort(sum) : 'Nada comandado'}
                    tipSub={sub || undefined}
                    className="flex h-full flex-col items-center justify-end"
                  >
                    <span
                      data-tip-anchor
                      className="flex w-[min(1.125rem,72%)] flex-col-reverse gap-0.5"
                      style={{ height: `${(sum / top) * 100}%` }}
                    >
                      {parts.map((part, index) => (
                        <span
                          key={part.key}
                          className={cn(
                            'block w-full transition-[height] duration-500 ease-out group-data-[tip-active]/mark:brightness-110 motion-reduce:transition-none',
                            part.swatch,
                            index === parts.length - 1 && 'rounded-t-[4px]',
                          )}
                          style={{ height: `${(part.cents / sum) * 100}%`, minHeight: 2 }}
                        />
                      ))}
                    </span>
                    {compare > 0 ? (
                      <span
                        aria-hidden
                        className="absolute left-1/2 h-0.5 w-[min(1.6rem,92%)] -translate-x-1/2 rounded-full bg-foreground/70 shadow-[0_0_0_1.5px_var(--card)]"
                        style={{ bottom: `calc(${(compare / top) * 100}% - 1px)` }}
                      />
                    ) : null}
                  </ChartMark>
                </li>
              )
            })}
          </ol>
        </ChartTip>

        {/* Las horas, y debajo las cuatro comidas. */}
        <span aria-hidden />
        <div aria-hidden>
          <div className="flex pt-1.5">
            {hours.map((hour, index) => (
              <span
                key={hour.hour}
                className={cn(
                  'min-w-0 flex-1 text-center text-[10px] tabular-nums leading-none',
                  hour.current ? 'font-semibold text-foreground' : 'text-muted-foreground',
                  hour.future && 'opacity-50',
                  // En el celular, una cada tres horas; en la compu, una cada dos. La de ahora, siempre.
                  !hour.current && index % 3 !== 0 && 'max-sm:invisible',
                  !hour.current && index % 2 !== 0 && 'sm:invisible',
                )}
              >
                {hour.current ? 'ahora' : hour.hour}
              </span>
            ))}
          </div>
          <div className="mt-2 flex gap-0.5">
            {meals.map((segment) => (
              <span
                key={`${segment.meal}-${segment.from}`}
                className="min-w-0 truncate rounded-[4px] bg-secondary px-1 py-0.5 text-center text-[10px] font-medium text-muted-foreground"
                style={{ flexGrow: segment.span, flexBasis: 0 }}
              >
                <span className="sm:hidden">{MEAL_SHORT[segment.meal]}</span>
                <span className="max-sm:hidden">{MEAL_NAME[segment.meal]}</span>
              </span>
            ))}
          </div>
        </div>
      </div>

      {max === 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">
          {report.isToday
            ? 'Cuando salga la primera comanda, acá se ve cómo va cada hora.'
            : 'Ese día no hubo comandas.'}
        </p>
      ) : null}
    </Panel>
  )
}

function LegendSwatch({ swatch, label }: { swatch: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span aria-hidden className={cn('size-2.5 rounded-[3px]', swatch)} />
      {label}
    </span>
  )
}
