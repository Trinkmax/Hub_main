import { Check, Printer } from 'lucide-react'
import Link from 'next/link'
import { dishTone } from '@/components/reservations/dish-tone'
import { MenuChip } from '@/components/reservations/menu-chip'
import { Button } from '@/components/ui/button'
import { editReservationHref } from '@/lib/salon/calendar-links'
import type { EventMenu, KitchenTotals } from '@/lib/salon/event-menu'
import { cn } from '@/lib/utils'
import { EventMenuEditButton } from './event-menu-edit-button'

/**
 * «Lo que hay que preparar»: el total de la noche, plato por plato, para un evento con menú a elegir (Navidad, Año Nuevo).
 * Es el «podés sacar el total» del pedido: suma lo que eligió cada reserva de ESTA fecha (la cocina de esta sucursal),
 * dice cuánta gente todavía no eligió y lleva a completar esas reservas. «Imprimir para la cocina» abre la hoja mesa por
 * mesa.
 */
export function EventMenuSection({
  tenantSlug,
  eventId,
  templateId,
  templateName,
  menu,
  totals,
  canEdit,
}: {
  tenantSlug: string
  eventId: string
  templateId: string
  templateName: string
  menu: EventMenu
  totals: KitchenTotals
  canEdit: boolean
}) {
  const pendingPeople = totals.pending.reduce(
    (acc, r) =>
      acc +
      (r.reading.state === 'over' ? 0 : Math.max(...r.reading.courses.map((c) => c.missing), 0)),
    0,
  )
  return (
    <section id="menu" className="scroll-mt-20 rounded-xl border bg-card/60 p-4 sm:p-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
            Menú de la noche
          </p>
          <h2 className="font-serif text-lg font-semibold">Lo que hay que preparar</h2>
          <p className="mt-0.5 text-[13px] text-muted-foreground">
            {totals.people === 0
              ? 'Todavía no hay reservas.'
              : `${totals.people} ${totals.people === 1 ? 'persona' : 'personas'} en ${totals.reservations} ${
                  totals.reservations === 1 ? 'reserva' : 'reservas'
                }`}
            {totals.people > 0 && totals.pending.length === 0 ? ' · todas eligieron' : null}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline" size="sm" className="gap-1.5">
            <Link
              href={`/print/menu-evento/${encodeURIComponent(tenantSlug)}/${encodeURIComponent(eventId)}`}
              target="_blank"
              rel="noopener"
            >
              <Printer className="size-3.5" aria-hidden />
              Imprimir para la cocina
            </Link>
          </Button>
          {canEdit ? (
            <EventMenuEditButton
              tenantSlug={tenantSlug}
              templateId={templateId}
              templateName={templateName}
              menu={menu}
              label="Editar el menú"
            />
          ) : null}
        </div>
      </header>

      <div className={cn('mt-4 grid gap-3', totals.courses.length > 1 ? 'sm:grid-cols-2' : null)}>
        {totals.courses.map((course) => {
          const chosen = course.dishes.reduce((acc, d) => acc + d.qty, 0)
          const base = Math.max(totals.people, chosen + course.missing, 1)
          return (
            <div
              key={course.id}
              className="rounded-lg border border-border/70 bg-background/60 p-3"
            >
              <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                {course.name}
              </p>
              {/* La barra es la tabla: cada plato con su color, y en ámbar lo que falta saber. */}
              <div
                aria-hidden
                className="mt-2 flex h-2 overflow-hidden rounded-full bg-muted ring-1 ring-border/60"
              >
                {course.dishes.map((dish) =>
                  dish.qty > 0 ? (
                    <span
                      key={dish.id}
                      className="h-full"
                      style={{
                        width: `${(dish.qty / base) * 100}%`,
                        backgroundColor: dishTone(dish.index),
                      }}
                    />
                  ) : null,
                )}
                {course.missing > 0 ? (
                  <span
                    className="h-full bg-warning/60"
                    style={{ width: `${(course.missing / base) * 100}%` }}
                  />
                ) : null}
              </div>
              <ul className="mt-2.5 space-y-1">
                {course.dishes.map((dish) => (
                  <li key={dish.id} className="flex items-baseline justify-between gap-3">
                    <span className="flex min-w-0 items-center gap-2 text-sm">
                      <span
                        aria-hidden
                        className="size-2 shrink-0 rounded-full"
                        style={{ backgroundColor: dishTone(dish.index) }}
                      />
                      <span className="truncate">{dish.name}</span>
                    </span>
                    <span
                      className={cn(
                        'font-serif text-2xl font-semibold tabular-nums leading-none',
                        dish.qty === 0 ? 'text-muted-foreground/50' : null,
                      )}
                    >
                      {dish.qty}
                    </span>
                  </li>
                ))}
                {course.missing > 0 ? (
                  <li className="flex items-baseline justify-between gap-3 border-t border-dashed border-border/70 pt-1">
                    <span className="flex items-center gap-2 text-sm text-warning-text">
                      <span aria-hidden className="size-2 shrink-0 rounded-full bg-warning/60" />
                      Sin elegir
                    </span>
                    <span className="font-serif text-2xl font-semibold tabular-nums leading-none text-warning-text">
                      {course.missing}
                    </span>
                  </li>
                ) : null}
              </ul>
            </div>
          )
        })}
      </div>

      {totals.included.length > 0 ? (
        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
            Para todos
          </span>
          {totals.included.map((item) => (
            <span
              key={item.id}
              className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-border/70 bg-background/60 px-2.5 py-1 text-[12px] leading-tight"
            >
              <Check className="size-3 shrink-0 text-success" aria-hidden />
              <span className="font-medium">{item.name}</span>
              {item.detail ? (
                <span className="hidden truncate text-muted-foreground sm:inline">
                  · {item.detail}
                </span>
              ) : null}
              <span className="font-mono font-semibold tabular-nums">{item.qty}</span>
            </span>
          ))}
        </div>
      ) : null}

      {totals.pending.length > 0 ? (
        <div className="mt-4 rounded-lg border border-warning/50 bg-warning/10 p-3">
          <p className="text-[13px] font-medium text-foreground">
            {pendingPeople > 0
              ? `Falta saber qué comen ${pendingPeople} ${pendingPeople === 1 ? 'persona' : 'personas'}`
              : 'Hay reservas para revisar'}{' '}
            <span className="font-normal text-muted-foreground">
              · {totals.pending.length} {totals.pending.length === 1 ? 'reserva' : 'reservas'}
            </span>
          </p>
          <ul className="mt-2 divide-y divide-warning/30">
            {totals.pending.map((row) => (
              <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
                <span className="flex min-w-0 flex-col gap-1">
                  <span className="truncate text-sm font-medium">
                    {row.guest_name}{' '}
                    <span className="font-normal text-muted-foreground">
                      · {row.guests} {row.guests === 1 ? 'persona' : 'personas'}
                      {row.table_label ? ` · mesa ${row.table_label}` : ''}
                    </span>
                  </span>
                  <MenuChip reading={row.reading} variant="pill" className="self-start" />
                </span>
                <Button asChild size="sm" variant="outline" className="h-8">
                  <Link
                    href={`${editReservationHref(tenantSlug, row.id, { from: 'calendario' })}#reserva-menu`}
                  >
                    Completar
                  </Link>
                </Button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  )
}
