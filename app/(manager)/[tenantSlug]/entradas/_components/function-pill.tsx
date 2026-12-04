import type { CSSProperties } from 'react'
import { eventInk } from '@/lib/salon/event-ink'
import { monthShort, weekdayShort } from '@/lib/ticketing/dates'
import type { AdminFunction } from '@/lib/ticketing/queries'
import { cn } from '@/lib/utils'
import { occupancyPercent, seatsText } from '../_lib/overview'

/** «dom 6 dic» */
function pillDate(date: string): string {
  return `${weekdayShort(date).toLowerCase()} ${Number(date.slice(8, 10))} ${monthShort(date)}`
}

/** Lo que dice el lector de pantalla y el globo: «dom 6 dic, 21:00: Quedan 3 de 92». */
function pillDetail(fn: AdminFunction): string {
  const state = fn.state === 'paused' ? ' (venta frenada)' : ''
  return `${pillDate(fn.date)}, ${fn.time}: ${seatsText(fn)}${state}`
}

/**
 * Una fecha en chiquito: el día, y en el borde de abajo cuánto se llenó. Para la lista de películas, que así entra de un
 * vistazo y se puede arrastrar (antes cada película ocupaba media pantalla). Los números de cada fecha están en «Cupos».
 */
function FunctionPill({ fn }: { fn: AdminFunction }) {
  const soldOut = fn.state === 'sold_out'
  const paused = fn.state === 'paused'
  return (
    <span
      title={pillDetail(fn)}
      className={cn(
        'relative inline-flex h-7 items-center overflow-hidden rounded-md border px-2 pb-[3px] text-[11px] font-medium whitespace-nowrap tabular-nums',
        soldOut
          ? 'border-destructive/30 bg-destructive/5 text-destructive'
          : paused
            ? 'border-dashed border-border bg-muted/40 text-muted-foreground'
            : 'border-border/70 bg-background/60',
      )}
    >
      <span aria-hidden>{pillDate(fn.date)}</span>
      <span className="sr-only">{pillDetail(fn)}</span>
      <span aria-hidden className="absolute inset-x-0 bottom-0 h-[3px] bg-muted">
        <span
          className={cn(
            'block h-full',
            soldOut ? 'bg-destructive' : 'bg-(--ev)',
            paused && 'opacity-45',
          )}
          style={{ width: `${occupancyPercent(fn)}%` }}
        />
      </span>
    </span>
  )
}

/** Las fechas de una película, en una o dos filas. Con muchas, las primeras y «y N más». */
export function FunctionPills({
  functions,
  color,
  label,
  limit = 8,
}: {
  functions: AdminFunction[]
  /** Hex del formato: la tinta de lo que se llenó. */
  color: string | null
  /** «Fechas de Shrek 2» */
  label: string
  limit?: number
}) {
  const ink = eventInk(color)
  const shown = functions.slice(0, limit)
  const rest = functions.length - shown.length
  return (
    <ul
      aria-label={label}
      style={ink ? ({ '--ev-l': ink.light, '--ev-d': ink.dark } as CSSProperties) : undefined}
      className="ev-ink flex flex-wrap items-center gap-1.5"
    >
      {shown.map((fn) => (
        <li key={fn.eventId} className="flex">
          <FunctionPill fn={fn} />
        </li>
      ))}
      {rest > 0 ? (
        <li className="px-0.5 text-[11px] text-muted-foreground tabular-nums">y {rest} más</li>
      ) : null}
    </ul>
  )
}
