'use client'

import { ArrowRight } from 'lucide-react'
import Link from 'next/link'
import { urgencyBannerText } from '@/lib/ticketing/availability'
import { formatLongDate } from '@/lib/ticketing/dates'
import { cn } from '@/lib/utils'
import { FunctionStub } from '../../../_components/function-stub'
import { useExperience } from './experience-context'

/**
 * Los talones de todas las funciones. `compact` es la versión de la entrada
 * (sin hora, más chicos); la grande del primer acto muestra la hora y dice
 * en una línea qué noche quedó elegida. Con funciones en más de una sucursal,
 * cada talón dice dónde es, y la línea también.
 */
export function FunctionPicker({
  compact = false,
  className,
  hiddenSoldOut = 0,
  allDatesHref,
}: {
  compact?: boolean
  className?: string
  /** Fechas agotadas que no se muestran (llegó filtrando «Disponibles»). */
  hiddenSoldOut?: number
  /** La misma película con todas sus fechas. */
  allDatesHref?: string
}) {
  const { functions, selected, select, branchLabelOf } = useExperience()
  const where = selected ? branchLabelOf(selected) : null
  const urgencyText = !compact && selected ? urgencyBannerText(selected) : null
  const allHref = allDatesHref
    ? selected
      ? `${allDatesHref}?fecha=${selected.date}${where && selected.branch ? `&sucursal=${encodeURIComponent(selected.branch)}` : ''}`
      : allDatesHref
    : null

  return (
    <div className={className}>
      <ul
        className={cn(
          'flex gap-2.5',
          compact
            ? 'flex-wrap'
            : '-mx-5 snap-x snap-mandatory overflow-x-auto px-5 pt-1 pb-3 [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0',
        )}
      >
        {functions.map((fn) => (
          <li key={fn.eventId} className="snap-start">
            <FunctionStub
              fn={fn}
              showTime={!compact}
              selected={selected?.eventId === fn.eventId}
              onSelect={() => select(fn.eventId)}
              compact={compact}
              branchLabel={branchLabelOf(fn)}
            />
          </li>
        ))}
      </ul>
      {!compact ? (
        <p className="mt-3 min-h-6 text-sm text-(--ent-cream-2)" aria-live="polite">
          {selected ? (
            <>
              Elegiste el{' '}
              <strong className="text-(--ent-cream)">{formatLongDate(selected.date)}</strong> a las{' '}
              {selected.time} hs
              {where ? (
                <>
                  {' '}
                  en <strong className="text-(--ent-cream)">{where}</strong>
                </>
              ) : null}
              .
            </>
          ) : (
            'Elegí una fecha.'
          )}
        </p>
      ) : null}
      {urgencyText ? (
        <div className="mt-3">
          <a href="#entrada" className="ent-urgency-btn ent-press group">
            <span className="ent-pulse shrink-0 text-(--ent-gold)" aria-hidden />
            <span className="min-w-0 flex-1">{urgencyText}</span>
            <ArrowRight
              className="size-4 shrink-0 text-(--ent-gold) transition-transform duration-200 group-hover:translate-x-0.5"
              aria-hidden
            />
          </a>
        </div>
      ) : null}
      {!compact && hiddenSoldOut > 0 ? (
        <p className="mt-1 text-xs text-(--ent-muted)">
          Te mostramos solo las fechas con lugar.{' '}
          {allHref ? (
            <Link
              href={allHref}
              className="font-semibold text-(--ent-cream-2) underline underline-offset-4 hover:text-(--ent-cream)"
            >
              Ver todas
            </Link>
          ) : null}
        </p>
      ) : null}
    </div>
  )
}
