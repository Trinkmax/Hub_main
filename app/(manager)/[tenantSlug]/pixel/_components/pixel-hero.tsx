import type { ReactNode } from 'react'
import { Explain, MathRow } from '@/components/administracion/kit/explain'
import { HeroPanel } from '@/components/administracion/kit/hero'
import { count, type DayBar, type PixelView } from '@/lib/ticketing/visit-report-view'
import { cn } from '@/lib/utils'
import { PixelMosaic } from './pixel-mosaic'

/**
 * La pizarra de arriba: cuántas compras trajo la cartelera en el período, la oración que lo explica y, al lado, el mosaico de
 * las visitas. Abajo, día por día (en 7 y 30 días).
 */
export function PixelHero({ view }: { view: PixelView }) {
  return (
    <HeroPanel
      tone="bosque"
      className="grid gap-x-10 gap-y-7 lg:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)] lg:items-start"
    >
      <section aria-label="Las compras del período" className="min-w-0">
        <p className="text-[11px] font-medium uppercase tracking-[0.18em] text-adm-hero-muted">
          Compras · {view.periodWords}
        </p>
        <p className="mt-1.5 flex items-baseline gap-3 font-serif font-semibold leading-none tracking-tight text-adm-hero-fg">
          <span className="text-6xl sm:text-7xl" data-testid="pixel-orders">
            {count(view.orders)}
          </span>
          {view.per100 ? (
            <span className="font-sans text-base font-medium tracking-normal text-adm-hero-muted">
              <span className="font-semibold text-adm-gold">{view.per100}</span> de cada 100
            </span>
          ) : null}
        </p>
        <p className="mt-3 max-w-prose text-sm leading-relaxed text-adm-hero-muted text-pretty">
          {view.sentence}
        </p>

        <ul className="mt-4 flex flex-wrap gap-2 text-sm text-adm-hero-fg">
          {view.tickets > 0 ? (
            <Chip>
              <strong className="font-semibold tabular-nums">{count(view.tickets)}</strong>{' '}
              {view.tickets === 1 ? 'entrada' : 'entradas'}
            </Chip>
          ) : null}
          {view.mobilePct ? (
            <Chip>
              <strong className="font-semibold tabular-nums">{view.mobilePct} %</strong> desde el
              celular
            </Chip>
          ) : null}
          {view.last ? <Chip>Última visita: {view.last}</Chip> : null}
        </ul>

        <Explain label="¿Cómo se cuenta?" className="mt-4">
          <MathRow label="Visitas a la cartelera" value={count(view.visits)} />
          <MathRow label="Compras que salieron de esas visitas" value={count(view.orders)} />
          <MathRow label="De cada 100 visitas, compraron" value={view.per100 ?? '—'} op="=" />
          <p className="pt-2 text-xs leading-relaxed text-muted-foreground text-pretty">
            Una visita es una pestaña hasta 30 minutos sin moverse: si mira tres películas, es una.
            Las compras son las aprobadas (también la transferencia que se confirma a mano) y valen
            la entrada entera, aunque ese día se haya pagado solo la seña: es lo mismo que recibe
            Meta. No se cuenta a nadie con sesión del equipo.
          </p>
        </Explain>
      </section>

      <PixelMosaic mosaic={view.mosaic} />

      {view.days.length > 1 ? <DayStrip days={view.days} className="lg:col-span-2" /> : null}
    </HeroPanel>
  )
}

function Chip({ children }: { children: ReactNode }) {
  return <li className="rounded-full bg-white/8 px-3 py-1.5 text-pretty">{children}</li>
}

/** Una columna por día: la altura son las visitas, el número dorado las compras. */
function DayStrip({ days, className }: { days: DayBar[]; className?: string }) {
  const max = Math.max(1, ...days.map((day) => day.visits))
  const few = days.length <= 10
  return (
    <section aria-label="Día por día" className={cn('min-w-0', className)}>
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 className="text-[11px] font-medium uppercase tracking-[0.18em] text-adm-hero-muted">
          Día por día
        </h3>
        <p aria-hidden className="flex items-center gap-3 text-[11px] text-adm-hero-muted">
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2.5 rounded-[2px] bg-adm-hero-fg/30" />
            las visitas
          </span>
          <span>
            <span className="font-semibold text-adm-gold">en dorado</span>, las compras
          </span>
        </p>
      </div>
      <ol
        className="flex h-24 items-end gap-[3px] sm:gap-1.5"
        aria-label="Visitas y compras por día"
      >
        {days.map((day) => (
          <li
            key={day.day}
            className="group relative flex h-full min-w-0 flex-1 flex-col items-center justify-end"
            title={`${day.label}: ${count(day.visits)} ${day.visits === 1 ? 'visita' : 'visitas'}, ${count(day.orders)} ${day.orders === 1 ? 'compra' : 'compras'}`}
          >
            <span className="sr-only">
              {day.label}: {count(day.visits)} visitas y {count(day.orders)} compras
            </span>
            {day.orders > 0 ? (
              <span
                aria-hidden
                className={cn(
                  'mb-1 font-semibold tabular-nums text-adm-gold',
                  few ? 'text-xs' : 'text-[10px] max-sm:hidden',
                )}
              >
                {count(day.orders)}
              </span>
            ) : null}
            <span
              aria-hidden
              style={{ height: `${Math.max(day.visits > 0 ? 4 : 1, (day.visits / max) * 100)}%` }}
              className={cn(
                'w-full max-w-10 rounded-t-[3px] transition-colors',
                day.today ? 'bg-adm-hero-fg/55' : 'bg-adm-hero-fg/25 group-hover:bg-adm-hero-fg/40',
                day.visits === 0 && 'bg-adm-hero-fg/10',
              )}
            />
          </li>
        ))}
      </ol>
      <ol aria-hidden className="mt-1.5 flex gap-[3px] sm:gap-1.5">
        {days.map((day, index) => (
          <li
            key={day.day}
            className="flex min-w-0 flex-1 justify-center whitespace-nowrap text-[10px] tabular-nums text-adm-hero-muted"
          >
            {day.today ? (
              'Hoy'
            ) : few ? (
              <>
                <span className="sm:hidden">{day.label.split(' ')[0]}</span>
                <span className="max-sm:hidden">{day.label}</span>
              </>
            ) : index % 5 === 0 ? (
              day.label.split(' ')[1]
            ) : null}
          </li>
        ))}
      </ol>
    </section>
  )
}
