'use client'

import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useRef } from 'react'
import { PillLink } from '@/components/administracion/kit/pill'
import { type ProfitPeriod, type ProfitShortcut, profitSearch } from '@/lib/costs/profit'
import { costRoutes } from '@/lib/costs/routes'
import { addDays } from '@/lib/dates'
import { cn } from '@/lib/utils'

// «30 días» sigue valiendo en la dirección (`?ver=30`), pero no ocupa lugar: el mes es lo que se pide.
const SHORTCUTS: ReadonlyArray<[ProfitShortcut, string]> = [
  ['hoy', 'Hoy'],
  ['ayer', 'Ayer'],
  ['7', '7 días'],
  ['mes', 'Este mes'],
  ['mes-pasado', 'Mes pasado'],
]

const ARROW =
  'inline-flex size-9 items-center justify-center rounded-full border bg-card text-foreground outline-none transition-colors hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:size-11'

/** La dirección de «Ganancia» para un período. */
export function profitHref(slug: string, target: Parameters<typeof profitSearch>[0]): string {
  const search = profitSearch(target)
  return search ? `${costRoutes.profit(slug)}?${search}` : costRoutes.profit(slug)
}

/** Las flechas para ir al día de al lado, pegadas a la fecha que cambian (como en «En vivo»). */
export function DayStepper({
  slug,
  day,
  today,
  side,
}: {
  slug: string
  day: string
  today: string
  side: 'prev' | 'next'
}) {
  const target = addDays(day, side === 'prev' ? -1 : 1)
  const label = side === 'prev' ? 'Día anterior' : 'Día siguiente'
  const Icon = side === 'prev' ? ChevronLeft : ChevronRight
  if (target > today) {
    return (
      <span aria-disabled="true" className={cn(ARROW, 'shrink-0 opacity-40')}>
        <span className="sr-only">{label}</span>
        <Icon aria-hidden className="size-4" />
      </span>
    )
  }
  return (
    <Link
      href={profitHref(slug, { dia: target })}
      scroll={false}
      aria-label={label}
      title={label}
      className={cn(ARROW, 'shrink-0')}
    >
      <Icon aria-hidden className="size-4" />
    </Link>
  )
}

/**
 * Qué período se mira: los atajos de siempre y un día cualquiera con el calendario. La elección vive en la dirección:
 * se puede compartir y volver.
 */
export function PeriodNav({
  slug,
  period,
  today,
}: {
  slug: string
  period: ProfitPeriod
  today: string
}) {
  const router = useRouter()
  const dateRef = useRef<HTMLInputElement | null>(null)

  return (
    <nav
      aria-label="Período"
      className="-mx-4 flex items-center gap-1.5 overflow-x-auto px-4 pb-1 [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:px-0 sm:pb-0"
    >
      {SHORTCUTS.map(([key, label]) => (
        <PillLink
          key={key}
          href={profitHref(slug, key)}
          active={period.view === key}
          scroll={false}
          className="shrink-0"
        >
          {label}
        </PillLink>
      ))}
      {period.view === '30' ? (
        <PillLink href={profitHref(slug, '30')} active scroll={false} className="shrink-0">
          30 días
        </PillLink>
      ) : null}
      <span className="relative shrink-0">
        <button
          type="button"
          onClick={() => {
            const input = dateRef.current
            if (!input) return
            // El calendario del sistema: en el celular es la rueda de fechas de siempre.
            if (typeof input.showPicker === 'function') input.showPicker()
            else input.focus()
          }}
          aria-label="Elegir otro día"
          title="Elegir otro día"
          className={cn(
            'inline-flex h-9 items-center gap-1.5 rounded-full border px-3 text-[13px] font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-11',
            period.view === 'dia' || period.view === 'rango'
              ? 'border-foreground bg-foreground text-background'
              : 'border-border bg-card/70 hover:bg-secondary',
          )}
        >
          <CalendarDays aria-hidden className="size-4" />
          <span className="lg:max-xl:sr-only">Otro día</span>
        </button>
        <input
          ref={dateRef}
          type="date"
          tabIndex={-1}
          aria-hidden
          max={today}
          defaultValue={period.single ? period.from : today}
          onChange={(event) => {
            const value = event.target.value
            if (/^\d{4}-\d{2}-\d{2}$/.test(value) && value <= today) {
              router.push(profitHref(slug, { dia: value }), { scroll: false })
            }
          }}
          className="pointer-events-none absolute inset-0 size-full opacity-0"
        />
      </span>
    </nav>
  )
}
