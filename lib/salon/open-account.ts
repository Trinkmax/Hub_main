import 'server-only'
import { logAudit } from '@/lib/audit'
import { toPosError } from '@/lib/pos/errors'
import { accountTarget, type PlanTable } from './open-account-target'

/**
 * La reserva y su cuenta abierta van siempre a la misma mesa.
 *
 * El viernes 04/12/2026 marcaron «Llegó» en la 60, el mozo abrió la 60 y después, desde la reserva, los pasaron a la 65: la
 * reserva decía 65 y la cuenta seguía en la 60, así que en el salón la 65 se veía vacía con ocho personas sentadas. Y
 * buscándolos, abrieron y liberaron la 65 con otras dos reservas, que quedaron «Sentada» sin haber llegado.
 */

// biome-ignore lint/suspicious/noExplicitAny: mismo cliente sin tipos que el resto de lib/salon
type SBAny = any

type One<T> = T | T[] | null
const one = <T>(value: One<T>): T | null => (Array.isArray(value) ? (value[0] ?? null) : value)

type SessionRow = {
  id: string
  branch_id: string
  physical_table_id: string | null
  physical_tables: One<{ label: string }>
}
type ElementRow = { physical_tables: One<{ id: string; label: string; active: boolean }> }

/**
 * Pasa la cuenta abierta de una reserva a la mesa que se le acaba de poner. Sin cuenta abierta, o si la etiqueta no es una
 * mesa del plano («Barra»), no hace nada. Si la mesa nueva tiene otra cuenta, no cambia nada y lo dice: hay que resolverlo
 * antes de guardar, para que la reserva no diga una cosa y el salón otra.
 */
export async function moveOpenAccount(
  supabase: SBAny,
  who: { tenantId: string; userId: string },
  reservationId: string,
  label: string | null,
): Promise<{ ok: true } | { ok: false; message: string }> {
  if (!label) return { ok: true }
  const failed = { ok: false, message: 'No pudimos cambiar la mesa. Probá de nuevo.' } as const
  const { data: found, error: sessionError } = await supabase
    .from('table_sessions')
    .select('id, branch_id, physical_table_id, physical_tables(label)')
    .eq('tenant_id', who.tenantId)
    .eq('reservation_id', reservationId)
    .eq('status', 'open')
    .limit(1)
    .maybeSingle()
  if (sessionError) return failed
  const session = found as SessionRow | null
  if (!session) return { ok: true }

  const { data: elements, error: planError } = await supabase
    .from('floor_plan_elements')
    .select('physical_tables!inner(id, label, active, branch_id)')
    .eq('tenant_id', who.tenantId)
    .eq('kind', 'table')
    .eq('physical_tables.branch_id', session.branch_id)
    .eq('physical_tables.active', true)
  if (planError) return failed
  const tables = ((elements ?? []) as ElementRow[]).flatMap((e): PlanTable[] => {
    const table = one(e.physical_tables)
    return table ? [{ id: table.id, label: table.label }] : []
  })
  const target = accountTarget(label, one(session.physical_tables)?.label ?? null, tables)
  if (!target) return { ok: true }

  const { error } = await supabase.rpc('pos_move_table', {
    p_session_id: session.id,
    p_table_id: target.id,
  })
  if (error) {
    const { code } = toPosError(error)
    if (code === 'table_busy') {
      return {
        ok: false,
        message: `La ${target.label} tiene otra cuenta abierta. Elegí otra mesa, o cobrala o liberala primero.`,
      }
    }
    // La cobraron justo ahora: ya no hay cuenta que pasar.
    return code === 'session_not_open' ? { ok: true } : failed
  }
  await logAudit({
    tenantId: who.tenantId,
    userId: who.userId,
    action: 'pos.table_moved',
    entity: 'table_session',
    entityId: session.id,
    payload: { to_table_id: target.id, from: 'reservation' },
  })
  return { ok: true }
}

type ReservationStamp = { status: string; arrived_at: string | null; seated_at: string | null }

/**
 * Liberar una mesa abierta por error deja a su reserva como estaba antes de abrirla: «por llegar» si la apertura fue lo que
 * la marcó llegada, o «Llegó» (con su mesa) si ya la habían recibido en la puerta. La base marca la llegada y la sentada con
 * la misma hora de la apertura, y por eso se sabe cuál de las dos es.
 *
 * No frena nada: la mesa ya quedó libre. Si no se puede (quien la libera no maneja reservas), la reserva queda como estaba.
 */
export async function restoreReleasedReservation(
  supabase: SBAny,
  tenantId: string,
  session: { reservation_id: string; opened_at: string },
): Promise<void> {
  const { data, error } = await supabase
    .from('salon_reservations')
    .select('status, arrived_at, seated_at')
    .eq('tenant_id', tenantId)
    .eq('id', session.reservation_id)
    .maybeSingle()
  const reservation = data as ReservationStamp | null
  if (error || !reservation) return
  // La sentó esta apertura y no otra.
  if (reservation.status !== 'seated' || reservation.seated_at !== session.opened_at) return

  const step = (to: 'arrived' | 'pending') =>
    supabase.rpc('transition_reservation_status', {
      p_reservation_id: session.reservation_id,
      p_to: to,
      p_actual_guests: null,
    })
  const back = await step('arrived')
  if (back.error) {
    console.error('[salon.release] la reserva quedó sentada', back.error.code)
    return
  }
  const neverArrived = reservation.arrived_at === session.opened_at
  if (neverArrived) {
    const pending = await step('pending')
    if (pending.error) console.error('[salon.release] quedó en «Llegó»', pending.error.code)
  }
  const { error: cleanError } = await supabase
    .from('salon_reservations')
    .update(
      neverArrived
        ? {
            table_label: null,
            actual_guests: null,
            arrived_at: null,
            arrived_by: null,
            seated_at: null,
            seated_by: null,
          }
        : { seated_at: null, seated_by: null },
    )
    .eq('tenant_id', tenantId)
    .eq('id', session.reservation_id)
  if (cleanError) console.error('[salon.release] no se limpiaron las horas', cleanError.code)
}
