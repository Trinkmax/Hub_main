'use client'

import { useRouter } from 'next/navigation'
import { type ReactNode, useMemo, useOptimistic, useState, useTransition } from 'react'
import { MoneyTicker } from '@/components/administracion/kit/money-ticker'
import {
  accountDatePicks,
  accountSentence,
  type DebtPoint,
  debtOn,
  debtTimeline,
} from '@/lib/accounting/supplier-accounts'
import { formatCents } from '@/lib/money'
import { cn } from '@/lib/utils'
import { type AccountMove, AccountNavigationContext } from './account-context'
import { AccountDate } from './account-date'
import { DebtTimelineStrip } from './debt-timeline'

/** Lo que tarda el número en llegar al nuevo cuando se salta de fecha. Arrastrando, nada: sigue al dedo. */
const JUMP_MS = 500

/**
 * Cuánto se les debía ese día: la oración con la fecha adentro, el número grande y la línea de tiempo que la mueve.
 * Abajo (`children`), la planilla que explica cómo se llega a ese número.
 *
 * La fecha vive en la URL (se comparte y «atrás» funciona). Al elegir otra, la tarjeta ya la muestra (el dato de cada
 * día está en el navegador) y la planilla de antes queda atenuada hasta que llega la nueva: nunca una pantalla vacía.
 */
export function AccountBoard({
  today,
  to,
  desde,
  days,
  firstOn,
  countText,
  children,
}: {
  today: string
  /** La fecha de la planilla que está en pantalla. */
  to: string
  /** `?desde=` tal cual, o `null`. */
  desde: string | null
  days: readonly DebtPoint[]
  firstOn: string | null
  /** «a 27 proveedores · 52 en cero», de esa fecha. */
  countText: string
  children: ReactNode
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [view, setView] = useOptimistic({ to, desde })
  const [drag, setDrag] = useState<string | null>(null)

  const day = drag ?? view.to
  const cents = debtOn(days, day)
  const timeline = useMemo(
    () => debtTimeline({ days, firstOn, today, to }),
    [days, firstOn, today, to],
  )
  const picks = useMemo(() => accountDatePicks({ days, firstOn, today }), [days, firstOn, today])
  const sentence = accountSentence({ to: day, today, balanceCents: cents })

  const go = (move: AccountMove) => {
    setDrag(null)
    const next = {
      to: move.hasta === undefined ? view.to : (move.hasta ?? today),
      desde: move.desde === undefined ? view.desde : move.desde,
    }
    if (next.to === view.to && next.desde === view.desde) return
    // Lo demás de la URL queda como estaba (el proveedor abierto, la sucursal de un link).
    const params = new URLSearchParams(window.location.search)
    if (next.to === today) params.delete('hasta')
    else params.set('hasta', next.to)
    if (next.desde) params.set('desde', next.desde)
    else params.delete('desde')
    const query = params.toString()
    startTransition(() => {
      setView(next)
      router.replace(`${window.location.pathname}${query ? `?${query}` : ''}`, { scroll: false })
    })
  }

  const caption =
    drag !== null && drag !== view.to
      ? 'Soltá para ver la cuenta de ese día'
      : pending
        ? 'Trayendo la cuenta de ese día…'
        : countText

  return (
    <AccountNavigationContext value={{ go, desde: view.desde }}>
      <section
        aria-label="Cuánto les debés a los proveedores"
        className="rounded-xl border border-border/70 bg-card px-4 py-3.5 shadow-xs"
      >
        <div
          className={cn(
            'grid items-end gap-x-8 gap-y-3',
            // Ancho fijo: si la oración cambia de largo al arrastrar, la línea no se corre abajo del dedo.
            timeline && 'md:grid-cols-[19.5rem_minmax(0,1fr)]',
          )}
        >
          <div className="min-w-0">
            <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-sm text-muted-foreground">
              <span>{sentence.lead}</span>
              <AccountDate
                day={day}
                today={today}
                firstOn={firstOn}
                picks={picks}
                onPick={(iso) => go({ hasta: iso })}
              />
              <span>{sentence.tail}</span>
            </p>
            <p className="mt-2 flex items-baseline font-serif text-4xl leading-none font-semibold tracking-tight whitespace-nowrap">
              <span className="mr-[0.16em] font-sans text-[0.42em] font-medium text-muted-foreground">
                $
              </span>
              <MoneyTicker
                cents={Math.abs(cents)}
                currency={false}
                durationMs={drag === null ? JUMP_MS : 0}
              />
            </p>
            <p
              className={cn(
                'mt-2 text-[13px] text-muted-foreground tabular-nums',
                caption === '' && 'invisible',
              )}
            >
              {caption || '·'}
            </p>
          </div>
          {timeline ? (
            <DebtTimelineStrip
              timeline={timeline}
              day={day}
              today={today}
              dragging={drag !== null}
              onDrag={setDrag}
              onPick={(iso) => go({ hasta: iso })}
            />
          ) : null}
        </div>
        {/* El número de arriba cambia muchas veces por segundo al arrastrar: a un lector se le dice una vez, al llegar. */}
        <p aria-live="polite" className="sr-only">
          {pending || drag !== null
            ? ''
            : `${sentence.lead} ${sentence.day} ${sentence.tail} ${formatCents(Math.abs(cents))} ${countText}.`}
        </p>
      </section>
      <div
        aria-busy={pending}
        data-pending={pending || undefined}
        className="transition-opacity data-pending:pointer-events-none data-pending:opacity-45 data-pending:delay-100 motion-reduce:transition-none"
      >
        {children}
      </div>
    </AccountNavigationContext>
  )
}
