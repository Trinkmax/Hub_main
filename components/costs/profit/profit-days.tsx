'use client'

import Link from 'next/link'
import { Panel } from '@/components/administracion/kit/panel'
import { formatPct } from '@/lib/costs/format'
import type { ProfitDay } from '@/lib/costs/profit'
import { capitalizeFirst, weekdayName } from '@/lib/dates'
import { formatCentsShort } from '@/lib/money'
import { cn } from '@/lib/utils'

const money = (cents: number) => formatCentsShort(Math.round(cents))

const HATCH = {
  backgroundImage:
    'repeating-linear-gradient(135deg, transparent 0 3px, color-mix(in oklch, var(--foreground) 22%, transparent) 3px 5px)',
} as const

function dayTitle(day: ProfitDay): string {
  const name = `${capitalizeFirst(weekdayName(day.day))} ${Number(day.day.slice(8, 10))}`
  if (day.revenueCents <= 0) return `${name}: sin ventas`
  const parts = [`vendido ${money(day.revenueCents)}`]
  if (day.coveredCents > 0) {
    parts.push(`mercadería ${money(day.costCents)}`)
    parts.push(`ganancia ${money(day.profitCents)}`)
  }
  if (day.uncoveredCents > 0) parts.push(`sin costo ${money(day.uncoveredCents)}`)
  return `${name}: ${parts.join(' · ')}`
}

/**
 * Día por día: cada barra es lo vendido en un día, partida en lo que quedó (lleno), lo que se fue en mercadería
 * (claro) y lo que todavía no tiene costo (rayado). Tocar un día lo abre solo.
 */
export function ProfitDays({
  days,
  today,
  hrefOf,
}: {
  days: ReadonlyArray<ProfitDay>
  today: string
  hrefOf: (day: string) => string
}) {
  const top = Math.max(1, ...days.map((day) => day.revenueCents))
  const active = days.filter((day) => day.revenueCents > 0)
  const best = active.reduce<ProfitDay | null>(
    (winner, day) => (winner === null || day.profitCents > winner.profitCents ? day : winner),
    null,
  )
  const covered = active.reduce((sum, day) => sum + day.coveredCents, 0)
  const profit = active.reduce((sum, day) => sum + day.profitCents, 0)
  // Con muchos días, el número va cada tantos para que no se encimen.
  const every = days.length > 45 ? 7 : days.length > 16 ? 2 : 1

  return (
    <Panel
      title="Día por día"
      description={
        active.length === 0
          ? 'No hubo ventas en estos días.'
          : `${active.length === 1 ? 'Un día con ventas' : `${active.length} días con ventas`}${
              covered > 0
                ? `: en promedio quedaron ${money(profit / active.length)} por día${best && best.profitCents > 0 ? `. El mejor fue el ${weekdayName(best.day)} ${Number(best.day.slice(8, 10))}, con ${money(best.profitCents)}` : ''}`
                : ''
            }. Tocá un día para verlo solo.`
      }
      action={
        <ul className="hidden items-center gap-3 text-xs text-muted-foreground sm:flex">
          <li className="inline-flex items-center gap-1.5">
            <span aria-hidden className="size-2.5 rounded-[3px] bg-primary" />
            Ganancia
          </li>
          <li className="inline-flex items-center gap-1.5">
            <span aria-hidden className="size-2.5 rounded-[3px] bg-warning/70" />
            Mercadería
          </li>
          <li className="inline-flex items-center gap-1.5">
            <span aria-hidden className="size-2.5 rounded-[3px] bg-secondary" style={HATCH} />
            Sin costo
          </li>
        </ul>
      }
    >
      <ol className="flex h-36 items-end gap-0.5 sm:gap-1" data-testid="ganancia-dias">
        {days.map((day, index) => {
          const height =
            day.revenueCents > 0 ? Math.max(5, Math.round((day.revenueCents / top) * 100)) : 0
          const shown = Math.max(day.profitCents, 0)
          const total = shown + day.costCents + day.uncoveredCents || 1
          const margin = day.coveredCents > 0 ? day.profitCents / day.coveredCents : null
          const words = dayTitle(day)
          return (
            <li key={day.day} className="flex h-full min-w-0 flex-1 flex-col justify-end">
              <Link
                href={hrefOf(day.day)}
                scroll={false}
                aria-label={words}
                title={`${words}${margin === null ? '' : ` (${formatPct(margin)})`}`}
                className="group flex h-full flex-col justify-end gap-1 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {height === 0 ? (
                  <span aria-hidden className="block h-px w-full bg-border" />
                ) : (
                  <span
                    aria-hidden
                    className="flex w-full flex-col-reverse overflow-hidden rounded-t-[4px] opacity-90 transition-opacity duration-(--duration-fast) group-hover:opacity-100"
                    style={{ height: `${height}%` }}
                  >
                    <span className="block w-full bg-primary" style={{ flexGrow: shown }} />
                    <span
                      className="block w-full bg-warning/70"
                      style={{ flexGrow: day.costCents }}
                    />
                    <span
                      className="block w-full bg-secondary"
                      style={{ flexGrow: day.uncoveredCents, ...HATCH }}
                    />
                    {total === 1 ? <span className="block w-full grow bg-secondary" /> : null}
                  </span>
                )}
                <span
                  aria-hidden
                  className={cn(
                    'h-3 text-center text-[10px] leading-none tabular-nums text-muted-foreground',
                    day.day === today &&
                      'font-semibold text-foreground underline underline-offset-2',
                  )}
                >
                  {index % every === 0 || day.day === today ? Number(day.day.slice(8, 10)) : ''}
                </span>
              </Link>
            </li>
          )
        })}
      </ol>
    </Panel>
  )
}
