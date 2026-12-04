'use client'

import { Check, Loader2 } from 'lucide-react'
import { useState } from 'react'
import { GuestCountStepper } from '@/components/reservations/guest-count-stepper'
import { SeatPicker } from '@/components/reservations/seat-picker'
import { ServiceAlertChips } from '@/components/reservations/service-alert-chips'
import { useSeatDraft, useSeatingPlan } from '@/components/reservations/use-seating-plan'
import { Button } from '@/components/ui/button'
import { resolveReservationAlerts } from '@/lib/salon/alerts'
import {
  type SeatChange,
  type SeatingReservation,
  seatChange,
  seatSummary,
} from '@/lib/salon/seating'
import type { ReservationWithJoins } from '@/lib/salon/types'
import { cn } from '@/lib/utils'

/**
 * "Llegó": cuántos vinieron y dónde se sientan, en un solo paso.
 *
 * Es el único momento en que alguien tiene a la gente adelante, así que el
 * número arranca en lo reservado (confirmar es un toque) y el lugar es
 * opcional (se puede asignar después). El botón dice exactamente qué va a
 * guardar para que no haga falta releer, y queda siempre a la vista: con 40
 * mesas en un sector la lista es larga.
 */
export function ArrivalForm({
  tenantSlug,
  reservation: r,
  reservations,
  onConfirm,
  onCancel,
  variant = 'arrive',
}: {
  tenantSlug: string
  reservation: ReservationWithJoins
  /** Las de la noche, en vivo: quién está sentado en cada mesa. */
  reservations: readonly SeatingReservation[]
  onConfirm: (guests: number, seat: SeatChange) => Promise<boolean>
  onCancel: () => void
  /** `close` reutiliza el conteo para cerrar la mesa con la cantidad real. */
  variant?: 'arrive' | 'close'
}) {
  const [guests, setGuests] = useState(r.actual_guests ?? r.estimated_guests)
  const [busy, setBusy] = useState(false)
  const alerts = resolveReservationAlerts(r.service_alerts, r.customer?.service_alerts)
  const closing = variant === 'close'
  const plan = useSeatingPlan(tenantSlug, r.branch_id)
  const { draft, setDraft } = useSeatDraft(r, plan)
  const sectorName = plan?.sectors.find((s) => s.id === draft.sectorId)?.name ?? null
  const delta = guests - r.estimated_guests

  const submit = async () => {
    if (busy) return
    setBusy(true)
    const ok = await onConfirm(guests, closing ? {} : seatChange(draft, r, plan))
    // Si falló, el form se queda: la anfitriona no tiene que volver a contar.
    if (!ok) setBusy(false)
  }

  return (
    <div className="space-y-5 px-4 pt-1 sm:px-5">
      {alerts.length > 0 ? <ServiceAlertChips alerts={alerts} /> : null}

      <section aria-label="Cantidad de personas">
        <p className="text-[11px] font-medium uppercase tracking-[0.18em] text-muted-foreground">
          {closing ? '¿Cuántos fueron al final?' : '¿Cuántos llegaron?'}
        </p>
        <GuestCountStepper value={guests} onChange={setGuests} size="lg" className="py-3" />
        <p className="text-center text-xs text-muted-foreground" aria-live="polite">
          Reservaron {r.estimated_guests}
          {delta !== 0 ? (
            <span
              className={cn('font-medium', delta > 0 ? 'text-foreground' : 'text-warning-text')}
            >
              {' · '}
              {delta > 0 ? `vinieron ${delta} más` : `faltaron ${Math.abs(delta)}`}
            </span>
          ) : null}
        </p>
      </section>

      {!closing ? (
        <SeatPicker
          plan={plan}
          value={draft}
          onChange={setDraft}
          reservations={reservations}
          reservationId={r.id}
          guests={guests}
          disabled={busy}
          onSubmit={submit}
        />
      ) : null}

      <div className="sticky bottom-0 z-10 -mx-4 flex gap-2 border-t border-border/60 bg-background px-4 py-3 sm:-mx-5 sm:px-5 lg:rounded-b-2xl lg:bg-card">
        <Button
          type="button"
          variant="outline"
          className="h-14 rounded-2xl px-5"
          onClick={onCancel}
          disabled={busy}
        >
          Volver
        </Button>
        <Button
          type="button"
          variant={closing ? 'default' : 'success'}
          className="h-14 flex-1 gap-2 rounded-2xl text-base"
          disabled={busy}
          onClick={submit}
        >
          {busy ? (
            <Loader2 className="size-5 animate-spin" aria-hidden />
          ) : (
            <Check className="size-5" strokeWidth={2.5} aria-hidden />
          )}
          <span className="truncate">
            {closing
              ? `Cerrar · ${seatSummary(guests, { sectorId: null, label: '' }, null)}`
              : `Confirmar · ${seatSummary(guests, draft, sectorName)}`}
          </span>
        </Button>
      </div>
    </div>
  )
}
