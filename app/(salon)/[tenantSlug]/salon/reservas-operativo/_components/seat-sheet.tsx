'use client'

import { Check, Loader2 } from 'lucide-react'
import { useState } from 'react'
import { GuestCountStepper } from '@/components/reservations/guest-count-stepper'
import { SeatPicker } from '@/components/reservations/seat-picker'
import { ServiceAlertChips } from '@/components/reservations/service-alert-chips'
import { useSeatDraft, useSeatingPlan } from '@/components/reservations/use-seating-plan'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { resolveReservationAlerts } from '@/lib/salon/alerts'
import { cleanTableLabel, type SeatChange, seatChange, seatSummary } from '@/lib/salon/seating'
import type { ReservationWithJoins } from '@/lib/salon/types'

type Props = {
  tenantSlug: string
  reservation: ReservationWithJoins
  reservations: readonly ReservationWithJoins[]
  /** `arrive` cuenta a la gente y la ubica; `table` solo cambia el lugar. `null` = cerrada. */
  mode: 'arrive' | 'table' | null
  onClose: () => void
  onArrive: (guests: number, seat: SeatChange) => Promise<boolean>
  onSeat: (seat: SeatChange) => Promise<boolean>
}

/**
 * La ventana de «Llegó» y la de cambiar de mesa, en el celular de quien atiende. El elegidor de sector y mesa es el
 * mismo del Operativo (`SeatPicker`); el botón queda siempre a la vista aunque el sector tenga 40 mesas.
 */
export function SeatSheet(props: Props) {
  const { mode, onClose } = props
  // Mientras se cierra sigue mostrando lo último: si no, se vacía a mitad de la animación.
  const [shown, setShown] = useState<'arrive' | 'table'>('arrive')
  if (mode && mode !== shown) setShown(mode)
  return (
    <Sheet open={mode !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <SheetContent side="bottom" className="max-h-[92dvh] gap-0">
        <SeatForm key={shown} {...props} mode={shown} />
      </SheetContent>
    </Sheet>
  )
}

function SeatForm({
  tenantSlug,
  reservation: r,
  reservations,
  mode,
  onClose,
  onArrive,
  onSeat,
}: Omit<Props, 'mode'> & { mode: 'arrive' | 'table' }) {
  const arriving = mode === 'arrive'
  // `actual_guests` primero: si ya contaron desde la agenda, arrancar en lo reservado les pisaría el dato.
  const [guests, setGuests] = useState(r.actual_guests ?? r.estimated_guests)
  const [busy, setBusy] = useState(false)
  const plan = useSeatingPlan(tenantSlug, r.branch_id)
  const { draft, setDraft } = useSeatDraft(r, plan)
  const sectorName = plan?.sectors.find((s) => s.id === draft.sectorId)?.name ?? null
  const change = seatChange(draft, r, plan)
  const label = cleanTableLabel(draft.label)
  const delta = guests - r.estimated_guests

  const submit = async () => {
    if (busy) return
    if (!arriving && change.tableLabel === undefined && !change.area) {
      onClose()
      return
    }
    setBusy(true)
    const ok = arriving ? await onArrive(guests, change) : await onSeat(change)
    // Si falló queda abierta: con la gente adelante no hay que volver a contar.
    if (ok) onClose()
    setBusy(false)
  }

  return (
    <>
      <div className="px-4 pb-2 pt-4 pr-14">
        <SheetTitle className="flex items-center gap-2.5">
          <span className="font-mono text-lg tabular-nums">
            {r.reservation_time_local.slice(0, 5)}
          </span>
          <span className="truncate">{r.guest_name}</span>
        </SheetTitle>
        <SheetDescription>{arriving ? '¿Cuántos llegaron?' : 'Cambiar de lugar'}</SheetDescription>
      </div>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-4 pb-4">
        {arriving ? (
          <>
            {/* Los avisos también acá: es el momento en que la sientan. */}
            <ServiceAlertChips
              alerts={resolveReservationAlerts(r.service_alerts, r.customer?.service_alerts)}
            />
            <div>
              <GuestCountStepper
                value={guests}
                onChange={setGuests}
                size="lg"
                disabled={busy}
                className="py-1"
              />
              <p className="text-center text-xs text-muted-foreground" aria-live="polite">
                Reservó {r.estimated_guests} {r.estimated_guests === 1 ? 'persona' : 'personas'}
                {delta !== 0 ? ` · ${delta > 0 ? 'vinieron' : 'faltaron'} ${Math.abs(delta)}` : ''}
              </p>
            </div>
          </>
        ) : null}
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
      </div>

      <div className="border-t border-border/60 px-4 py-3">
        <Button
          size="xl"
          disabled={busy}
          className="h-14 w-full justify-center gap-3"
          onClick={submit}
        >
          {busy ? (
            <Loader2 className="size-5 animate-spin" aria-hidden />
          ) : (
            <Check className="size-5" aria-hidden />
          )}
          <span className="truncate">
            {arriving
              ? `Confirmar · ${seatSummary(guests, draft, sectorName)}`
              : label
                ? `Guardar mesa ${label}`
                : change.area
                  ? `Guardar en ${change.area.name}`
                  : r.table_label
                    ? 'Quitar la mesa'
                    : 'Guardar'}
          </span>
        </Button>
      </div>
    </>
  )
}
