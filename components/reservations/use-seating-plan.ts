'use client'

import { useCallback, useEffect, useState } from 'react'
import { useVisibleInterval } from '@/lib/realtime/use-visible-interval'
import { fetchSeatingPlan } from '@/lib/salon/client-actions'
import {
  initialDraft,
  type SeatDraft,
  type SeatedWhere,
  type SeatingPlan,
} from '@/lib/salon/seating'
import type { ReservationWithJoins } from '@/lib/salon/types'

/** Con la ventana abierta, cada cuánto se vuelve a mirar qué mesas se abrieron o se cobraron. */
const REFRESH_MS = 15_000

const plans = new Map<string, SeatingPlan>()
const loading = new Map<string, Promise<SeatingPlan | null>>()

const keyOf = (slug: string, branchId: string | null) => `${slug}:${branchId ?? 'principal'}`

/** Lee el plano de una sucursal. Dos pedidos a la vez son uno solo. `null` si no se pudo. */
export function loadSeatingPlan(
  slug: string,
  branchId: string | null,
): Promise<SeatingPlan | null> {
  const key = keyOf(slug, branchId)
  const current = loading.get(key)
  if (current) return current
  const request = fetchSeatingPlan(slug, branchId)
    .then((res) => {
      if (!res.ok) return null
      plans.set(key, res.plan)
      return res.plan
    })
    .catch(() => null)
    .finally(() => loading.delete(key))
  loading.set(key, request)
  return request
}

/**
 * Los sectores y las mesas de la sucursal de la reserva. Abre con lo último que se leyó (la lista lo pide de antemano,
 * así «Llegó» no espera) y se pone al día mientras la ventana está abierta.
 *
 * `plan` es `undefined` mientras llega la primera vez y `null` si no se pudo leer: ahí la mesa se escribe a mano.
 */
export function useSeatingPlan(
  slug: string,
  branchId: string | null,
): SeatingPlan | null | undefined {
  const [plan, setPlan] = useState<SeatingPlan | null | undefined>(() =>
    plans.get(keyOf(slug, branchId)),
  )
  const refresh = useCallback(async () => {
    const next = await loadSeatingPlan(slug, branchId)
    // Un corte no borra lo que ya se está mirando.
    setPlan((prev) => next ?? prev ?? null)
  }, [slug, branchId])
  useEffect(() => {
    void refresh()
  }, [refresh])
  useVisibleInterval(refresh, REFRESH_MS)
  return plan
}

/** Pide de antemano las mesas de las sucursales de la lista: al tocar «Llegó» ya están. */
export function usePrefetchSeating(
  slug: string,
  reservations: ReadonlyArray<Pick<ReservationWithJoins, 'branch_id'>>,
  enabled: boolean,
): void {
  const key =
    enabled && reservations.length > 0
      ? [...new Set(reservations.map((r) => r.branch_id ?? ''))].sort().slice(0, 4).join(',')
      : null
  useEffect(() => {
    if (key === null) return
    for (const id of key.split(',')) void loadSeatingPlan(slug, id || null)
  }, [slug, key])
}

/** Lo elegido para una reserva: hasta que se toca algo, lo que ya tiene (aunque las mesas lleguen después). */
export function useSeatDraft(
  reservation: SeatedWhere,
  plan: SeatingPlan | null | undefined,
): { draft: SeatDraft; setDraft: (next: SeatDraft) => void } {
  const [touched, setDraft] = useState<SeatDraft | null>(null)
  return { draft: touched ?? initialDraft(plan, reservation), setDraft }
}
