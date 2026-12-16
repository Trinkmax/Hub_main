import { UtensilsCrossed } from 'lucide-react'
import { Fragment } from 'react'
import {
  describeMenuReading,
  type MenuReading,
  parseEventMenu,
  parseMenuChoices,
  progressSentence,
  readReservationMenu,
} from '@/lib/salon/event-menu'
import { cn } from '@/lib/utils'
import { dishTone } from './dish-tone'

/**
 * Qué come la mesa (el menú a elegir de su evento: Navidad, Año Nuevo), en todas las pantallas donde se lee una reserva.
 * La familia de `CakeChip`: sin estado, sin pedir nada al servidor.
 *
 * Se arma con el menú del evento si vino en el join (nombres al día y lo que falta en cada paso) o, si no, con lo que la
 * reserva guardó (el panel del salón se pone al día por Realtime y ese aviso no trae los joins).
 *
 *   · `lines`: un renglón por paso, «Entrada · 3 Vitel toné, 2 Pincho de tofu». Lo que falta, en ámbar.
 *   · `pill`: una sola pastilla («Menú elegido» o «Faltan 2 principales»), con todo en el título.
 *
 * Una reserva de un evento sin menú (o sin evento) no dibuja nada.
 */

export function readMenuOf(r: {
  menu_choices?: unknown
  estimated_guests: number
  scheduled_event?: { template?: { menu?: unknown } | null } | null
}): MenuReading {
  return readReservationMenu({
    menu: parseEventMenu(r.scheduled_event?.template?.menu ?? null),
    picks: parseMenuChoices(r.menu_choices),
    guests: r.estimated_guests,
  })
}

export function MenuChip({
  reading,
  variant = 'lines',
  wrap = false,
  className,
}: {
  reading: MenuReading
  variant?: 'lines' | 'pill'
  /** En las vistas de detalle (panel, ficha, mozos): los platos bajan de renglón en vez de cortarse. */
  wrap?: boolean
  className?: string
}) {
  if (!reading.has) return null
  const pending = reading.state !== 'complete'
  const over = reading.state === 'over'
  const title = describeMenuReading(reading)

  if (variant === 'pill') {
    const label = over
      ? sentenceFor(reading)
      : reading.state === 'complete'
        ? 'Menú elegido'
        : reading.state === 'empty'
          ? 'Falta elegir el menú'
          : sentenceFor(reading)
    return (
      <span
        title={title}
        className={cn(
          'inline-flex max-w-full items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium leading-tight text-foreground',
          over
            ? 'border-destructive/50 bg-destructive/10'
            : pending
              ? 'border-warning/50 bg-warning/10'
              : 'border-primary/30 bg-primary/10',
          className,
        )}
      >
        <UtensilsCrossed
          className={cn(
            'size-3 shrink-0',
            over ? 'text-destructive' : pending ? 'text-warning' : 'text-primary',
          )}
          aria-hidden
        />
        <span className="min-w-0 truncate">{label}</span>
      </span>
    )
  }

  return (
    <span
      title={title}
      className={cn(
        'inline-flex max-w-full flex-col gap-0.5 rounded-lg border px-2 py-1 text-[11px] leading-snug text-foreground',
        over
          ? 'border-destructive/50 bg-destructive/5'
          : pending
            ? 'border-warning/50 bg-warning/10'
            : 'border-border/70 bg-background/60',
        className,
      )}
    >
      {reading.state === 'empty' ? (
        <span className="inline-flex items-center gap-1.5 font-medium">
          <UtensilsCrossed className="size-3 shrink-0 text-warning" aria-hidden />
          Falta elegir el menú
        </span>
      ) : (
        reading.courses.map((course, ci) => (
          <span key={course.id} className="flex min-w-0 items-baseline gap-1.5">
            {ci === 0 ? (
              <UtensilsCrossed
                className={cn(
                  'size-3 shrink-0 self-center',
                  over ? 'text-destructive' : pending ? 'text-warning' : 'text-primary',
                )}
                aria-hidden
              />
            ) : (
              <span aria-hidden className="size-3 shrink-0" />
            )}
            <span className="shrink-0 text-muted-foreground">{course.name}</span>
            <span className={cn('min-w-0', wrap ? 'whitespace-normal' : 'truncate')}>
              {course.dishes.length > 0
                ? course.dishes.map((dish, di) => (
                    // La coma va AFUERA del «no cortar»: si queda adentro, la lista entera es un solo renglón y en el
                    // celular ensancha la pantalla.
                    <Fragment key={dish.id}>
                      {di > 0 ? ', ' : null}
                      <span className="whitespace-nowrap">
                        <span
                          aria-hidden
                          className="mr-1 inline-block size-1.5 -translate-y-px rounded-full align-middle"
                          style={{ backgroundColor: dishTone(dish.index) }}
                        />
                        <span className="font-mono font-semibold tabular-nums">{dish.qty}</span>{' '}
                        {dish.name}
                      </span>
                    </Fragment>
                  ))
                : null}
              {course.extra > 0 ? (
                <span className="font-medium text-destructive">
                  {course.dishes.length > 0 ? ' · ' : ''}
                  {course.extra === 1 ? 'sobra 1' : `sobran ${course.extra}`}
                </span>
              ) : course.missing > 0 ? (
                <span className="font-medium text-warning-text">
                  {course.dishes.length > 0 ? ' · ' : ''}
                  {course.dishes.length > 0
                    ? course.missing === 1
                      ? 'falta 1'
                      : `faltan ${course.missing}`
                    : 'falta elegir'}
                </span>
              ) : null}
            </span>
          </span>
        ))
      )}
    </span>
  )
}

function sentenceFor(reading: MenuReading): string {
  const sentence = progressSentence({
    state: reading.state,
    courses: reading.courses.map((c) => ({
      course: { id: c.id, name: c.name, options: [] },
      chosen: c.chosen,
      missing: c.missing,
      extra: c.extra,
    })),
    missing: reading.missing,
    extra: reading.extra,
  })
  return (sentence ?? 'Menú').replace(/\.$/, '')
}
