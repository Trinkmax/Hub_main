'use client'

import { Banknote, ClipboardList } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Panel } from '@/components/administracion/kit/panel'
import { formatCentsShort } from '@/lib/money'
import { clockAt } from '@/lib/pos/order/clock'
import { spotWords } from '@/lib/pos/place'
import type { LiveReport } from '@/lib/pos/today/live'
import { branchLabel } from '@/lib/pos/today/summary'
import { cn } from '@/lib/utils'
import { agoWords } from './words'

/** Cuántas cosas se ven (la pantalla trae algunas más). */
const FEED_SHOWN = 6

/**
 * Lo último que pasó en el salón: cada comanda (qué pidió la mesa y quién la mandó) y cada cobro. Lo
 * nuevo entra arriba con un brillo corto, así se nota que la pantalla está viva sin tener que leerla.
 */
export function LiveFeed({
  report,
  many,
  className,
}: {
  report: LiveReport
  /** Hay más de una sucursal a la vista: cada renglón dice de cuál es. */
  many: boolean
  className?: string
}) {
  const [now, setNow] = useState<number | null>(null)
  useEffect(() => {
    setNow(Date.now())
    if (!report.isToday) return
    const timer = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [report.isToday])

  // Lo que ya estaba en pantalla no vuelve a brillar; lo que llega en una lectura nueva, sí.
  const seen = useRef<Set<string> | null>(null)
  const fresh = new Set<string>()
  if (seen.current !== null) {
    for (const event of report.feed) if (!seen.current.has(event.id)) fresh.add(event.id)
  }
  useEffect(() => {
    seen.current = new Set(report.feed.map((event) => event.id))
  }, [report.feed])

  const branchName = (branchId: string) => {
    const branch = report.branches.find((item) => item.id === branchId)
    return branch ? branchLabel(branch) : null
  }

  return (
    <Panel
      title="Lo último"
      description={
        report.isToday ? 'Comandas y cobros, a medida que pasan.' : 'Lo último de ese día.'
      }
      className={className}
    >
      {report.feed.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {report.isToday ? 'Todavía no pasó nada en el salón.' : 'Ese día no hubo movimiento.'}
        </p>
      ) : (
        <ol className="-my-1 divide-y divide-border/60" aria-live="off" data-testid="hoy-lo-ultimo">
          {report.feed.slice(0, FEED_SHOWN).map((event) => {
            const Icon = event.kind === 'order' ? ClipboardList : Banknote
            const ago = now === null ? null : now - Date.parse(event.at)
            return (
              <li
                key={event.id}
                className={cn(
                  'flex items-start gap-3 py-2.5',
                  fresh.has(event.id) &&
                    'animate-in fade-in-0 slide-in-from-top-2 duration-500 motion-reduce:animate-none',
                )}
              >
                <span
                  aria-hidden
                  className={cn(
                    'mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full',
                    event.kind === 'order'
                      ? 'bg-secondary text-foreground'
                      : 'bg-adm-s1/12 text-adm-s1',
                  )}
                >
                  <Icon className="size-3.5" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="flex items-baseline gap-2 text-sm">
                    <span className="min-w-0 truncate font-medium">
                      {spotWords(event.table)}
                      {many && branchName(event.branchId) ? (
                        <span className="font-normal text-muted-foreground">
                          {' '}
                          · {branchName(event.branchId)}
                        </span>
                      ) : null}
                    </span>
                    <span className="ms-auto shrink-0 font-semibold tabular-nums">
                      {formatCentsShort(event.cents)}
                    </span>
                  </p>
                  <p className="flex items-baseline gap-2 text-xs text-muted-foreground">
                    <span className="min-w-0 truncate">
                      {event.kind === 'order'
                        ? `${event.detail}${event.who ? ` · ${event.who}` : ''}`
                        : `Cobró con ${event.detail === event.detail.toUpperCase() ? event.detail : event.detail.toLowerCase()}`}
                    </span>
                    <time
                      dateTime={event.at}
                      title={clockAt(event.at, report.timeZone)}
                      className="ms-auto shrink-0 tabular-nums"
                    >
                      {/* Hoy, lo de la última hora va en «hace»; lo demás, con la hora del reloj. */}
                      {report.isToday && ago !== null && ago < 3_600_000
                        ? agoWords(ago)
                        : clockAt(event.at, report.timeZone)}
                    </time>
                  </p>
                </div>
              </li>
            )
          })}
        </ol>
      )}
    </Panel>
  )
}
