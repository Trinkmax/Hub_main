'use client'

import { Check, Loader2 } from 'lucide-react'
import { useState } from 'react'
import { SeatPicker } from '@/components/reservations/seat-picker'
import { useSeatDraft, useSeatingPlan } from '@/components/reservations/use-seating-plan'
import { Button } from '@/components/ui/button'
import {
  cleanTableLabel,
  type SeatChange,
  type SeatingReservation,
  seatChange,
} from '@/lib/salon/seating'
import type { ReservationWithJoins } from '@/lib/salon/types'

/** Cambiar dónde está sentada una reserva que ya llegó: el mismo elegidor que «Llegó», sin contar gente. */
export function TableForm({
  tenantSlug,
  reservation: r,
  reservations,
  onSave,
  onCancel,
}: {
  tenantSlug: string
  reservation: ReservationWithJoins
  reservations: readonly SeatingReservation[]
  onSave: (seat: SeatChange) => Promise<boolean>
  onCancel: () => void
}) {
  const plan = useSeatingPlan(tenantSlug, r.branch_id)
  const { draft, setDraft } = useSeatDraft(r, plan)
  const [busy, setBusy] = useState(false)
  const change = seatChange(draft, r, plan)
  const label = cleanTableLabel(draft.label)
  const sector = change.area?.name ?? null

  const save = async () => {
    if (busy) return
    if (change.tableLabel === undefined && !change.area) {
      onCancel()
      return
    }
    setBusy(true)
    const ok = await onSave(change)
    if (!ok) setBusy(false)
  }

  return (
    <div className="space-y-4 px-4 sm:px-5">
      <SeatPicker
        plan={plan}
        value={draft}
        onChange={setDraft}
        reservations={reservations}
        reservationId={r.id}
        guests={r.actual_guests ?? r.estimated_guests}
        disabled={busy}
        onSubmit={save}
      />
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
          className="h-14 flex-1 gap-2 rounded-2xl text-base"
          onClick={save}
          disabled={busy}
        >
          {busy ? (
            <Loader2 className="size-5 animate-spin" aria-hidden />
          ) : (
            <Check className="size-5" strokeWidth={2.5} aria-hidden />
          )}
          <span className="truncate">
            {label
              ? `Guardar mesa ${label}`
              : sector
                ? `Guardar en ${sector}`
                : r.table_label
                  ? 'Quitar la mesa'
                  : 'Guardar'}
          </span>
        </Button>
      </div>
    </div>
  )
}
